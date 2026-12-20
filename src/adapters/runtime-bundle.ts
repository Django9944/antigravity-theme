import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SemanticIR, ThemeFamilyId } from '../core/types.js';
import {
  compactEmbeddedCss,
  compactTemplateJs,
  compressEmbeddedCssPair,
  encodeJsTemplateLiteral,
} from './runtime-css-compress.js';
import {
  buildRuntimeTokenMap,
  collectReferencedPrefixedVars,
  FAMILY_ORDER,
  STOCK_ICON_SVG,
} from './runtime-theme-data.js';

export { compactEmbeddedCss };

const RUNTIME_SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../runtime');

export interface CompiledRuntimeBundle {
  readonly currentCss: string;
  readonly currentJs: string;
}

export const RUNTIME_ENGINE_MODULES = [
  '01-bootstrap-selectors.js',
  '02-update-badge.js',
  '03a-theme-prefs.js',
  '03b-color-and-xterm.js',
  '04-theme-styles-and-titlebar.js',
  '05a-modal-chrome-core.js',
  '05b-modal-chrome-sync.js',
  '06-switcher-ui.js',
  '07-switcher-mount.js',
  '08a-health-probe.js',
  '08b-lifecycle.js',
] as const;

const ENGINE_MODULES_PLACEHOLDER = '/* __ENGINE_MODULES__ */';

/** Strips ESM import/export wrappers so runtime modules evaluate inside the single compiled IIFE. */
function unwrapRuntimeModule(source: string): string {
  const normalized = source.replace(/\r\n/g, '\n');
  return normalized
    .replace(
      /^import\s+(?:\{[\s\S]*?\}|[A-Za-z_$][\w$]*|\*\s+as\s+[A-Za-z_$][\w$]*)\s+from\s+['"]\.\/[^'"]+['"];?\s*\n?/gm,
      '',
    )
    .replace(/^export\s+(?=(?:const|let|var|function)\b)/gm, '');
}

/** Assembles `engine-template.js` and ordered `src/runtime/modules/*.js` sources into a single runtime template string. */
export function assembleRuntimeEngineTemplate(): string {
  const normalizeLf = (s: string): string => s.replace(/\r\n/g, '\n');
  const shell = normalizeLf(readFileSync(resolve(RUNTIME_SRC_DIR, 'engine-template.js'), 'utf8'));
  if (!shell.includes(ENGINE_MODULES_PLACEHOLDER)) {
    throw new Error(`Missing ${ENGINE_MODULES_PLACEHOLDER} placeholder in src/runtime/engine-template.js`);
  }
  const assembledModules = RUNTIME_ENGINE_MODULES.map((file) =>
    unwrapRuntimeModule(readFileSync(resolve(RUNTIME_SRC_DIR, 'modules', file), 'utf8')).trimEnd(),
  ).join('\n\n');
  return shell.replace(ENGINE_MODULES_PLACEHOLDER, () => assembledModules);
}

/**
 * Compiles all 14 OKLCH SemanticIRs and modular runtime sources into deterministic
 * desktop Electron injection payloads: `dist/runtime/current.css` and `dist/runtime/current.js`.
 */
export function emitDesktopRuntimeBundle(
  irs: readonly SemanticIR[],
  version: string,
  repoSlug = 'Django9944/antigravity-theme',
): CompiledRuntimeBundle {
  const normalizeLf = (s: string): string => s.replace(/\r\n/g, '\n');

  const companionCss = normalizeLf(readFileSync(resolve(RUNTIME_SRC_DIR, 'styles/companion.css'), 'utf8'));
  const hostSurfacesCss = normalizeLf(readFileSync(resolve(RUNTIME_SRC_DIR, 'styles/host-surfaces.css'), 'utf8'));
  const hostDarkCss = normalizeLf(readFileSync(resolve(RUNTIME_SRC_DIR, 'styles/host-dark-overrides.css'), 'utf8'));
  const templateJs = assembleRuntimeEngineTemplate();
  const referencedPrefixedVars = collectReferencedPrefixedVars([
    companionCss,
    hostSurfacesCss,
    hostDarkCss,
    templateJs,
  ]);

  const byFamily = new Map<ThemeFamilyId, { light?: SemanticIR; dark?: SemanticIR }>();
  for (const ir of irs) {
    const slot = byFamily.get(ir.meta.family) ?? {};
    if (ir.meta.mode === 'dark' || ir.meta.mode === 'hc-dark') slot.dark = ir;
    else slot.light = ir;
    byFamily.set(ir.meta.family, slot);
  }

  const rawPairs: Array<{
    family: ThemeFamilyId;
    light: SemanticIR;
    dark: SemanticIR;
    tokens: Record<string, string>;
    tokensDark: Record<string, string>;
  }> = [];
  const tokenKeySet = new Set<string>();

  for (const family of FAMILY_ORDER) {
    const pair = byFamily.get(family);
    if (!pair?.light || !pair.dark) {
      throw new Error(`Missing light/dark pair for runtime family "${family}"`);
    }
    const tokens = buildRuntimeTokenMap(pair.light, referencedPrefixedVars);
    const tokensDark = buildRuntimeTokenMap(pair.dark, referencedPrefixedVars);
    for (const k of Object.keys(tokens)) tokenKeySet.add(k);
    for (const k of Object.keys(tokensDark)) tokenKeySet.add(k);
    rawPairs.push({ family, light: pair.light, dark: pair.dark, tokens, tokensDark });
  }

  const allKeys = [...tokenKeySet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const sharedAll: Record<string, string> = {};
  const sharedLight: Record<string, string> = {};
  const sharedDark: Record<string, string> = {};
  const tokenKeys: string[] = [];

  for (const key of allKeys) {
    const lightVals = rawPairs.map((p) => p.tokens[key] ?? '');
    const darkVals = rawPairs.map((p) => p.tokensDark[key] ?? '');
    const firstLight = lightVals[0] ?? '';
    const firstDark = darkVals[0] ?? '';
    const lightConst = lightVals.every((v) => v === firstLight);
    const darkConst = darkVals.every((v) => v === firstDark);

    if (lightConst && darkConst && firstLight === firstDark) {
      if (firstLight) sharedAll[key] = firstLight;
    } else {
      if (lightConst && firstLight) sharedLight[key] = firstLight;
      if (darkConst && firstDark) sharedDark[key] = firstDark;
      if (!lightConst || !darkConst) {
        tokenKeys.push(key);
      }
    }
  }

  const sharedTokens = {
    all: sharedAll,
    light: sharedLight,
    dark: sharedDark,
  };

  const runtimeThemes: Array<Record<string, unknown>> = rawPairs.map(({ family, light, dark, tokens, tokensDark }) => ({
    id: family,
    variantIdLight: light.meta.id,
    variantIdDark: dark.meta.id,
    name: light.meta.nameZh,
    nameDark: dark.meta.nameZh,
    nameEn: `${light.meta.familyName} Light`,
    nameEnDark: `${dark.meta.familyName} Dark`,
    titlebarColor: light.runtime.titlebarColor,
    titlebarColorDark: dark.runtime.titlebarColor,
    symbolColor: light.runtime.titlebarSymbolColor,
    symbolColorDark: dark.runtime.titlebarSymbolColor,
    icon: light.meta.iconSvg,
    t: tokenKeys.map((k) => (Object.hasOwn(sharedLight, k) ? '' : (tokens[k] ?? ''))),
    td: tokenKeys.map((k) => (Object.hasOwn(sharedDark, k) ? '' : (tokensDark[k] ?? ''))),
  }));

  runtimeThemes.push({
    id: 'stock',
    name: '官方原版',
    nameDark: '官方原版',
    nameEn: 'Official Stock',
    nameEnDark: 'Official Stock',
    icon: STOCK_ICON_SVG,
  });

  const embeddedBaseCss = compactEmbeddedCss(hostSurfacesCss);
  const embeddedDarkCss = compactEmbeddedCss(hostDarkCss);
  const { dict: cssDict, baseEncoded, darkEncoded } = compressEmbeddedCssPair(embeddedBaseCss, embeddedDarkCss);
  const compactedTemplateJs = compactTemplateJs(templateJs);
  const versionTag = version.startsWith('v') ? version : `v${version}`;
  const currentJs = compactedTemplateJs
    .replace('__THEME_PACK_VERSION__', () => JSON.stringify(versionTag))
    .replace('__THEME_PACK_REPO__', () => JSON.stringify(repoSlug))
    .replace('__CSS_DICT_JSON__', () => JSON.stringify(cssDict))
    .replace('__BASE_CSS__', () => encodeJsTemplateLiteral(baseEncoded))
    .replace('__DARK_DELTA_CSS__', () => encodeJsTemplateLiteral(darkEncoded))
    .replace('__SHARED_TOKENS_JSON__', () => JSON.stringify(sharedTokens))
    .replace('__TOKEN_KEYS_JSON__', () => JSON.stringify(tokenKeys))
    .replace('__THEMES_JSON__', () => JSON.stringify(runtimeThemes));

  return {
    currentCss: companionCss,
    currentJs,
  };
}
