import { createPublicKey } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { Ajv } from 'ajv';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { assembleRuntimeEngineTemplate, RUNTIME_ENGINE_MODULES } from '../src/adapters/runtime-bundle.js';
import { RELEASE_SIGNING_KEYS } from '../src/release-signing-keys.js';
import { THEME_FAMILIES, VARIANTS } from '../src/variants.js';
import { assertDefined } from './helpers/assert.js';
import { parseCssVariableBlocks } from './helpers/css-blocks.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = resolve(ROOT_DIR, 'dist');

const PKG_JSON = JSON.parse(readFileSync(resolve(ROOT_DIR, 'package.json'), 'utf8')) as {
  version: string;
  exports: Record<string, string>;
};

const EXPECTED_HOST_VARS = [
  '--color-background-danger',
  '--color-background-disabled',
  '--color-background-info',
  '--color-background-inverse',
  '--color-background-primary',
  '--color-background-secondary',
  '--color-background-success',
  '--color-background-tertiary',
  '--color-background-warning',
  '--color-border-danger',
  '--color-border-info',
  '--color-border-inverse',
  '--color-border-primary',
  '--color-border-secondary',
  '--color-border-success',
  '--color-border-warning',
  '--color-ring-danger',
  '--color-ring-info',
  '--color-ring-primary',
  '--color-ring-success',
  '--color-ring-warning',
  '--color-text-danger',
  '--color-text-disabled',
  '--color-text-info',
  '--color-text-inverse',
  '--color-text-primary',
  '--color-text-secondary',
  '--color-text-success',
  '--color-text-tertiary',
  '--color-text-warning',
  '--font-mono',
  '--font-sans',
] as const;

const EXPECTED_GLASS_VARS = [
  '--agy-glass-backdrop-canvas',
  '--agy-glass-backdrop-popover',
  '--agy-glass-backdrop-shell',
  '--agy-glass-bg-canvas',
  '--agy-glass-bg-card',
  '--agy-glass-bg-popover',
  '--agy-glass-bg-shell',
  '--agy-glass-blur-lg',
  '--agy-glass-blur-md',
  '--agy-glass-blur-shell',
  '--agy-glass-blur-sm',
  '--agy-glass-rim-border',
  '--agy-glass-rim-top',
  '--agy-glass-saturate-canvas',
  '--agy-glass-saturate-popover',
  '--agy-glass-saturate-shell',
  '--agy-glass-shadow-card',
  '--agy-glass-shadow-popover',
] as const;

const EXPECTED_REDUCED_TRANSPARENCY_VARS = [
  '--agy-glass-backdrop-canvas',
  '--agy-glass-backdrop-popover',
  '--agy-glass-backdrop-shell',
  '--agy-glass-bg-canvas',
  '--agy-glass-bg-card',
  '--agy-glass-bg-popover',
  '--agy-glass-bg-shell',
  '--agy-glass-blur-lg',
  '--agy-glass-blur-md',
  '--agy-glass-blur-shell',
  '--agy-glass-blur-sm',
  '--agy-glass-saturate-canvas',
  '--agy-glass-saturate-popover',
  '--agy-glass-saturate-shell',
] as const;

const EXPECTED_AGENT_PREFIXES = [
  '--agy-alert-',
  '--agy-approval-',
  '--agy-approve-btn-',
  '--agy-blockquote-',
  '--agy-border-strong',
  '--agy-carousel-control-',
  '--agy-code-',
  '--agy-diff-',
  '--agy-done-accent',
  '--agy-error-accent',
  '--agy-fg-',
  '--agy-inline-code-',
  '--agy-katex-fg',
  '--agy-mermaid-',
  '--agy-running-accent',
  '--agy-status-',
  '--agy-subagent-',
  '--agy-surface-',
  '--agy-table-',
  '--agy-terminal-',
  '--agy-thinking-',
  '--agy-tool-card-',
  '--agy-user-bubble-',
] as const;

const EXPECTED_MERMAID_VAR_KEYS = [
  'darkMode',
  'background',
  'fontFamily',
  'primaryColor',
  'primaryTextColor',
  'primaryBorderColor',
  'secondaryColor',
  'secondaryTextColor',
  'secondaryBorderColor',
  'tertiaryColor',
  'tertiaryTextColor',
  'tertiaryBorderColor',
  'lineColor',
  'textColor',
  'mainBkg',
  'nodeBorder',
  'clusterBkg',
  'clusterBorder',
  'defaultLinkColor',
  'edgeLabelBackground',
  'actorBkg',
  'actorBorder',
  'actorTextColor',
  'signalColor',
  'signalTextColor',
  'noteBkgColor',
  'noteBorderColor',
  'noteTextColor',
] as const;

const MANIFEST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['families', 'license', 'material', 'name', 'runtime', 'targetSoftware', 'variants', 'version'],
  properties: {
    name: { const: '@django9944/antigravity-theme' },
    version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+([+-][0-9A-Za-z.-]+)?$' },
    license: { const: 'MIT' },
    targetSoftware: { const: 'Antigravity 2.0 Agent Desktop App' },
    material: { const: 'high-opacity-matte-glass' },
    runtime: {
      type: 'object',
      additionalProperties: false,
      required: ['css', 'js'],
      properties: {
        css: { const: './runtime/current.css' },
        js: { const: './runtime/current.js' },
      },
    },
    families: {
      type: 'array',
      minItems: 7,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'darkId', 'lightId', 'nameZhDark', 'nameZhLight'],
        properties: {
          id: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1 },
          darkId: { type: 'string', minLength: 1 },
          lightId: { type: 'string', minLength: 1 },
          nameZhDark: { type: 'string', minLength: 1 },
          nameZhLight: { type: 'string', minLength: 1 },
        },
      },
    },
    variants: {
      type: 'array',
      minItems: 14,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'displayName', 'description', 'mode', 'family', 'familyName', 'files'],
        properties: {
          id: { type: 'string', pattern: '^[a-z0-9-]+$' },
          displayName: { type: 'string', minLength: 1 },
          description: { type: 'string', minLength: 1 },
          mode: { enum: ['dark', 'light', 'hc-dark', 'hc-light'] },
          family: { type: 'string', minLength: 1 },
          familyName: { type: 'string', minLength: 1 },
          files: {
            type: 'object',
            additionalProperties: false,
            required: ['theme', 'cssVariables', 'codeTheme', 'mermaid'],
            properties: {
              theme: { type: 'string' },
              cssVariables: { type: 'string' },
              codeTheme: { type: 'string' },
              mermaid: { type: 'string' },
            },
          },
        },
      },
    },
  },
};

const DTCG_THEME_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    '$extensions',
    'surface',
    'glass',
    'fg',
    'border',
    'status',
    'agent',
    'artifact',
    'diff',
    'code',
    'terminal',
  ],
  properties: {
    $extensions: {
      type: 'object',
      required: ['com.antigravity-theme'],
      properties: {
        'com.antigravity-theme': {
          type: 'object',
          required: ['id', 'displayName', 'description', 'mode', 'version', 'targetSoftware'],
          properties: {
            id: { type: 'string' },
            displayName: { type: 'string' },
            description: { type: 'string' },
            mode: { enum: ['dark', 'light', 'hc-dark', 'hc-light'] },
            version: { type: 'string' },
            targetSoftware: { const: 'Antigravity 2.0 Agent Desktop App' },
          },
        },
      },
    },
    surface: { type: 'object' },
    glass: { type: 'object' },
    fg: { type: 'object' },
    border: { type: 'object' },
    status: { type: 'object' },
    agent: { type: 'object' },
    artifact: {
      type: 'object',
      required: ['alerts', 'mermaid'],
    },
    diff: { type: 'object' },
    code: { type: 'object' },
    terminal: { type: 'object' },
  },
};

function collectAllFilesSafe(dir: string): string[] {
  const entries = readdirSync(dir);
  const files: string[] = [];
  for (const entry of entries) {
    const full = resolve(dir, entry);
    const stat = lstatSync(full);
    expect(stat.isSymbolicLink(), `Symlink forbidden in dist/: ${full}`).toBe(false);
    if (stat.isFile() && (entry === '.DS_Store' || entry === 'Thumbs.db')) {
      continue;
    }
    if (stat.isDirectory()) {
      files.push(...collectAllFilesSafe(full));
    } else {
      expect(stat.isFile(), `Non-regular file forbidden in dist/: ${full}`).toBe(true);
      files.push(full);
    }
  }
  return files;
}

function assertDtcgTokens(node: unknown, path = 'root'): number {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) {
    throw new Error(`Unexpected non-object DTCG node at ${path}`);
  }
  const obj = node as Record<string, unknown>;
  if ('$value' in obj) {
    const tokenType = obj.$type;
    expect(['color', 'dimension', 'number', 'shadow'], `${path}.$type`).toContain(tokenType);
    if (tokenType === 'color') {
      expect(String(obj.$value)).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/);
    } else if (tokenType === 'dimension') {
      expect(String(obj.$value)).toMatch(/^\d+(px|rem|em)$/);
    } else if (tokenType === 'number') {
      expect(typeof obj.$value).toBe('number');
      expect(Number.isFinite(obj.$value)).toBe(true);
    } else if (tokenType === 'shadow') {
      const sh = obj.$value as Record<string, unknown>;
      expect(typeof sh).toBe('object');
      expect(String(sh.color)).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/);
      expect(String(sh.offsetX)).toMatch(/^-?\d+px$/);
      expect(String(sh.offsetY)).toMatch(/^-?\d+px$/);
      expect(String(sh.blur)).toMatch(/^\d+px$/);
      expect(String(sh.spread)).toMatch(/^-?\d+px$/);
    }
    return 1;
  }
  const childKeys = Object.keys(obj).filter((k) => !k.startsWith('$'));
  expect(childKeys.length, `Empty DTCG group forbidden at ${path}`).toBeGreaterThan(0);
  let count = 0;
  for (const key of childKeys) {
    count += assertDtcgTokens(obj[key], `${path}.${key}`);
  }
  return count;
}

describe('Distributable Theme Pack Schema & Purity (Layer 1)', () => {
  const ajv = new Ajv();

  it('contains strictly static variant assets + desktop runtime bundle in dist/ with zero symlinks or unexpected files', () => {
    expect(existsSync(DIST_DIR)).toBe(true);
    const files = collectAllFilesSafe(DIST_DIR).map((f) => relative(DIST_DIR, f).replace(/\\/g, '/'));
    const expected = [
      'manifest.json',
      'runtime/current.css',
      'runtime/current.js',
      ...VARIANTS.flatMap((v) => [
        `${v.id}/code-theme.json`,
        `${v.id}/mermaid.json`,
        `${v.id}/theme.json`,
        `${v.id}/variables.css`,
      ]),
    ].sort();
    expect(files.sort()).toEqual(expected);
    for (const file of files) {
      if (file === 'runtime/current.js') {
        expect(extname(file)).toBe('.js');
      } else {
        expect(['.json', '.css']).toContain(extname(file));
      }
    }
  });

  it('validates dist/manifest.json, root manifest.json, and package.json#exports parity', () => {
    const manifest = JSON.parse(readFileSync(resolve(DIST_DIR, 'manifest.json'), 'utf8')) as {
      version: string;
      families: Array<{ id: string }>;
      runtime: { css: string; js: string };
      variants: Array<{ id: string; files: Record<string, string> }>;
    };
    const validate = ajv.compile(MANIFEST_SCHEMA);
    const valid = validate(manifest);
    expect(validate.errors).toBeNull();
    expect(valid).toBe(true);
    expect(manifest.version).toBe(PKG_JSON.version);

    const manifestIds = manifest.variants.map((v) => v.id).sort();
    const sourceIds = VARIANTS.map((v) => v.id).sort();
    expect(manifestIds).toEqual(sourceIds);
    expect(manifest.families.map((f) => f.id)).toEqual(THEME_FAMILIES.map((f) => f.family));

    expect(PKG_JSON.exports['./package.json']).toBe('./package.json');
    expect(PKG_JSON.exports['./manifest.json']).toBe('./dist/manifest.json');
    expect(PKG_JSON.exports['./runtime/*']).toBe('./dist/runtime/*');
    expect(existsSync(resolve(DIST_DIR, manifest.runtime.css))).toBe(true);
    expect(existsSync(resolve(DIST_DIR, manifest.runtime.js))).toBe(true);

    for (const v of manifest.variants) {
      expect(PKG_JSON.exports[`./${v.id}/*`]).toBe(`./dist/${v.id}/*`);
      for (const relPath of Object.values(v.files)) {
        expect(existsSync(resolve(DIST_DIR, relPath)), `Missing manifest file ${relPath}`).toBe(true);
      }
    }

    const rootManifest = JSON.parse(readFileSync(resolve(ROOT_DIR, 'manifest.json'), 'utf8')) as {
      version: string;
      repo: string;
      payloadDir: string;
      payloads: string[];
      anchors: string[];
      hookVersion: string;
      hookStartMarker: string;
      protocolVersion: number;
      runtimeHealthSchema: number;
      autohealModeDefault: string;
      releaseSigningKeys: Array<{ id: string; algorithm: string; publicKey: string }>;
    };
    expect(rootManifest.version).toBe(`v${PKG_JSON.version}`);
    expect(rootManifest.repo).toBe('Django9944/antigravity-theme');
    expect(rootManifest.payloadDir).toBe('dist/runtime');
    expect(rootManifest.payloads).toEqual(['current.css', 'current.js']);
    expect(rootManifest.hookVersion).toBe('v4');
    expect(rootManifest.hookStartMarker).toContain('(proto=4)');
    expect(rootManifest.protocolVersion).toBe(4);
    expect(rootManifest.runtimeHealthSchema).toBe(1);
    expect(rootManifest.autohealModeDefault).toBe('notify');
    expect(rootManifest.anchors.length).toBeGreaterThanOrEqual(2);
    expect(rootManifest.releaseSigningKeys).toEqual(RELEASE_SIGNING_KEYS);
    expect(rootManifest.releaseSigningKeys.length).toBeGreaterThan(0);
    const securityDoc = readFileSync(resolve(ROOT_DIR, 'SECURITY.md'), 'utf8');
    const documentedKeys = [...securityDoc.matchAll(/^\| `([^`]+)` \| Ed25519 \| `([A-Za-z0-9+/=]+)` \|$/gm)].map(
      (m) => `${m[1]} ${m[2]}`,
    );
    expect(documentedKeys, 'SECURITY.md "Release Signing Keys" table must list exactly RELEASE_SIGNING_KEYS').toEqual(
      RELEASE_SIGNING_KEYS.map((entry) => `${entry.id} ${entry.publicKey}`),
    );
    const ids = rootManifest.releaseSigningKeys.map((entry) => entry.id);
    expect(new Set(ids).size, 'releaseSigningKeys ids must be unique').toBe(ids.length);
    for (const entry of rootManifest.releaseSigningKeys) {
      expect(entry.algorithm).toBe('ed25519');
      const key = createPublicKey({ key: Buffer.from(entry.publicKey, 'base64'), format: 'der', type: 'spki' });
      expect(key.asymmetricKeyType, entry.id).toBe('ed25519');
    }
  });

  it('compiles syntactically valid dist/runtime/current.{css,js} with all 7 families and stock reset', () => {
    const runtimeCss = readFileSync(resolve(DIST_DIR, 'runtime/current.css'), 'utf8');
    const cleanCss = runtimeCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const opens = (cleanCss.match(/\{/g) || []).length;
    const closes = (cleanCss.match(/\}/g) || []).length;
    expect(opens).toBe(closes);
    expect(runtimeCss).toContain('html[data-ag-custom-theme]');
    expect(runtimeCss).toContain('html[data-ag-custom-theme] ::selection');
    expect(runtimeCss).toContain('html[data-ag-custom-theme] :is(.xterm, .monaco-editor) ::selection');
    expect(runtimeCss).not.toContain(':not(.xterm):not(.xterm *):not(.monaco-editor):not(.monaco-editor *)::selection');

    const runtimeJs = readFileSync(resolve(DIST_DIR, 'runtime/current.js'), 'utf8');
    expect(() => new vm.Script(runtimeJs, { filename: 'dist/runtime/current.js' })).not.toThrow();
    expect(Buffer.byteLength(runtimeJs, 'utf8')).toBeLessThan(Math.floor(280 * 1024 * 0.9));
    expect(runtimeJs).toContain(`const THEME_PACK_VERSION = "v${PKG_JSON.version}"`);
    expect(runtimeJs).toMatch(/return\s+['"]orbital['"];/);
    expect(runtimeJs).toContain('"id":"stock"');
    for (const family of THEME_FAMILIES) {
      expect(runtimeJs).toContain(`"id":"${family.family}"`);
    }
  });

  it('uses neutral black shadows on floating popups, tooltips, and menus without bright accent halos', () => {
    const runtimeJs = readFileSync(resolve(DIST_DIR, 'runtime/current.js'), 'utf8');
    const keysMatch = runtimeJs.match(/const TOKEN_KEYS = (\[[\s\S]*?\]);/);
    const sharedMatch = runtimeJs.match(/const SHARED_TOKENS = (\{[\s\S]*?\});/);
    const match = runtimeJs.match(/const THEMES = (\[[\s\S]*?\]);/);
    const tokenKeysRaw = keysMatch?.[1];
    const sharedRaw = sharedMatch?.[1];
    const themesRaw = match?.[1];
    expect(tokenKeysRaw).toBeDefined();
    expect(sharedRaw).toBeDefined();
    expect(themesRaw).toBeDefined();
    const tokenKeys = JSON.parse(assertDefined(tokenKeysRaw, 'tokenKeysRaw')) as string[];
    const sharedTokens = JSON.parse(assertDefined(sharedRaw, 'sharedRaw')) as {
      all: Record<string, string>;
      light: Record<string, string>;
      dark: Record<string, string>;
    };
    const themes = JSON.parse(assertDefined(themesRaw, 'themesRaw')) as Array<{
      id: string;
      t?: string[];
      td?: string[];
      tokens?: Record<string, string>;
      tokensDark?: Record<string, string>;
    }>;

    const toTokenMap = (
      mode: 'light' | 'dark',
      vals?: string[],
      legacy?: Record<string, string>,
    ): Record<string, string> => {
      if (legacy) return legacy;
      const checkedVals = assertDefined(vals, 'theme token array');
      expect(checkedVals.length).toBe(tokenKeys.length);
      return {
        ...sharedTokens.all,
        ...sharedTokens[mode],
        ...Object.fromEntries(tokenKeys.map((k, idx) => [k, checkedVals[idx] ?? ''])),
      };
    };

    const requiredShadowVars = ['--ag-shadow-popover', '--ag-shadow-tooltip', '--ag-shadow-floating'] as const;
    const requiredPopoverBridgeVars = ['--popover', '--color-popover', '--menu', '--color-menu'] as const;
    const darkOpaquePopovers: string[] = [];
    const darkModalSurfaces: string[] = [];

    for (const theme of themes) {
      if (theme.id === 'stock') continue;
      const lightMap = toTokenMap('light', theme.t, theme.tokens);
      const darkMap = toTokenMap('dark', theme.td, theme.tokensDark);
      for (const tokenSet of [lightMap, darkMap]) {
        expect(tokenSet['--ag-popover-border']).toBeTruthy();
        expect(tokenSet['--ag-surface-popover']).toMatch(/^rgba\(/);
        const modalSurface = assertDefined(tokenSet['--ag-surface-modal'], `${theme.id} --ag-surface-modal`);
        expect(modalSurface, `${theme.id} missing --ag-surface-modal`).toMatch(/^rgba\(/);
        const alphaMatch = /^rgba\(\d+,\s*\d+,\s*\d+,\s*([0-9.]+)\)$/.exec(modalSurface);
        expect(alphaMatch, `Invalid rgba format for --ag-surface-modal: ${modalSurface}`).not.toBeNull();
        expect(Number(assertDefined(alphaMatch, 'alphaMatch')[1])).toBeGreaterThanOrEqual(0.9);
        expect(tokenSet['--ag-surface-popover-opaque']).toMatch(/^#[0-9a-f]{6}$/);
        expect(tokenSet['--ag-popover-backdrop']).toMatch(/^blur\(/);
        for (const bridgeKey of requiredPopoverBridgeVars) {
          expect(tokenSet[bridgeKey], `${theme.id} missing ${bridgeKey}`).toContain('rgba(');
        }
        expect(tokenSet['--shell'], `${theme.id} missing --shell`).toMatch(/^#[0-9a-f]{6}\s*!important$/i);
        for (const shadowKey of requiredShadowVars) {
          const val = tokenSet[shadowKey];
          expect(val, `${theme.id} missing ${shadowKey}`).toBeTruthy();
          expect(val).toContain('rgba(0, 0, 0,');
          expect(val).not.toContain('--ag-accent-rgb');
          expect(val).not.toContain('rgba(255, 255, 255');
        }
      }
      darkOpaquePopovers.push(
        assertDefined(darkMap['--ag-surface-popover-opaque'], 'darkMap.--ag-surface-popover-opaque'),
      );
      darkModalSurfaces.push(assertDefined(darkMap['--ag-surface-modal'], 'darkMap.--ag-surface-modal'));
    }
    expect(new Set(darkOpaquePopovers).size).toBe(7);
    expect(new Set(darkModalSurfaces).size).toBe(7);

    const baseCss = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/host-surfaces.css'), 'utf8');
    const darkCss = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/host-dark-overrides.css'), 'utf8');
    const companionCss = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/companion.css'), 'utf8');
    for (const [label, css] of [
      ['host-surfaces.css', baseCss],
      ['host-dark-overrides.css', darkCss],
    ] as const) {
      const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
      expect((clean.match(/\{/g) || []).length, `${label} unbalanced braces`).toBe((clean.match(/\}/g) || []).length);
      expect(css, `${label} must apply --ag-popover-backdrop`).toContain('var(--ag-popover-backdrop)');
      expect(css, `${label} must style [role="alertdialog"]`).toContain('[role="alertdialog"]');
      expect(css, `${label} must style [data-alert-dialog-popup]`).toContain('[data-alert-dialog-popup]');
      expect(css, `${label} must style [aria-modal="true"]`).toContain('[aria-modal="true"]');
      expect(css, `${label} must apply --ag-surface-modal`).toContain('var(--ag-surface-modal)');
      expect(css, `${label} must not use accent RGB in large floating box-shadows`).not.toMatch(
        /box-shadow:\s*0\s+(?:8|10|12|14)px\b[^;]*var\(--ag-accent-rgb\)/,
      );
      expect(css, `${label} must not use accent RGB in --voice-*-shadow elevation tokens`).not.toMatch(
        /--voice-(?:pill|chip|panel|card)-shadow:\s*[^;]*var\(--ag-accent-rgb\)/,
      );
      expect(
        css,
        `${label} must not lock overview-panel-host or popup menus at opacity: 1 !important during exit transitions`,
      ).not.toMatch(/\[data-testid\^="overview-panel-host-"[^\]{]*\{[^}]*opacity:\s*1\s*!important/);
    }
    expect(baseCss).toContain('--ag-surface-modal: var(--ag-surface-popover-opaque);');
    expect(companionCss).toContain(':not([role="alertdialog"])');
    expect(companionCss).toContain(':not([aria-modal="true"])');
    expect(companionCss).toContain(':not([data-alert-dialog-popup])');
    expect(companionCss).toContain(':not([class*="fixed"][class*="inset-0"] *)');
    expect(baseCss).toContain('[data-testid^="overview-panel-host-"]:is([data-starting-style], [data-ending-style])');
    expect(baseCss).toContain('will-change: transform, opacity;');
  });

  it('protects all 7 real-host desktop UI smoke surfaces across base, dark, and companion runtime CSS', () => {
    const baseCss = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/host-surfaces.css'), 'utf8');
    const darkCss = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/host-dark-overrides.css'), 'utf8');
    const companionCss = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/companion.css'), 'utf8');
    const distCss = readFileSync(resolve(DIST_DIR, 'runtime/current.css'), 'utf8');

    const sharedHostSelectors = [
      // 1. Model selector & dropdown menus
      '[role="menu"]',
      '[role="listbox"]',
      '[data-popover-popup]',
      '[data-menu-popup]',
      '[data-select-popup]',
      // 2. Top-right / title menu bar dropdown
      '[data-testid="title-menu-bar"] [role="menu"]',
      '[data-testid="title-menu-bar-option"]',
      // 3. Settings modal isolation
      '.settings-modal-container',
      '[role="dialog"][aria-label="Settings"]',
      ':not(.settings-modal-container)',
      // 5. Confirmation & modal dialogs
      'dialog[open]',
      '[data-dialog-popup]',
      '[data-alert-dialog-popup]',
      '[data-radix-dialog-content]',
      '[data-radix-alert-dialog-content]',
    ] as const;

    for (const [label, css] of [
      ['host-surfaces.css', baseCss],
      ['host-dark-overrides.css', darkCss],
    ] as const) {
      for (const selector of sharedHostSelectors) {
        expect(css, `${label} missing real-host selector ${selector}`).toContain(selector);
      }
    }

    // 4. Overview & portal exit transition hygiene
    expect(baseCss).toContain('[data-base-ui-portal] [data-ending-style]');
    expect(baseCss).toContain('[data-base-ui-portal] [data-closed]');
    expect(baseCss).not.toMatch(/\[data-ending-style\][^{]*\{[^}]*opacity:\s*1\s*!important/);
    expect(darkCss).not.toMatch(/\[data-ending-style\][^{]*\{[^}]*opacity:\s*1\s*!important/);

    // Companion generic card rules must stay isolated from host menus/popovers/settings/overview
    const companionExclusions = [
      ':not(.settings-modal-container *)',
      ':not([role="menu"])',
      ':not([role="listbox"])',
      ':not([data-popover-popup])',
      ':not([data-menu-popup])',
      ':not([data-select-popup])',
      ':not([data-testid^="overview-panel-host-"])',
    ] as const;
    for (const exclusion of companionExclusions) {
      expect(companionCss, `companion.css missing exclusion ${exclusion}`).toContain(exclusion);
      expect(distCss, `dist/runtime/current.css missing exclusion ${exclusion}`).toContain(exclusion);
    }

    // 7. Reduced Transparency fallbacks in both host base and companion stylesheets
    expect(baseCss).toContain('@media (prefers-reduced-transparency: reduce)');
    expect(companionCss).toContain('@media (prefers-reduced-transparency: reduce)');
    expect(distCss).toContain('@media (prefers-reduced-transparency: reduce)');

    // F16: voice-breathe animation must use compositor-only properties (no box-shadow repaint) and not duplicate in dark overrides
    const voiceKeyframes = /@keyframes\s+ag-voice-breathe\s*\{([\s\S]*?)\n\}/.exec(baseCss);
    const voiceBody = assertDefined(voiceKeyframes, 'host-surfaces.css missing @keyframes ag-voice-breathe')[1];
    expect(voiceBody).toContain('transform:');
    expect(voiceBody).toContain('opacity:');
    expect(voiceBody).not.toContain('box-shadow');
    expect(darkCss).not.toContain('@keyframes ag-voice-breathe');

    // Browser-hole (WCV side panel) Aurora Mesh and omnibox specificity guards
    expect(baseCss).toContain(
      'body[data-has-browser-hole="true"] .browser-hole-opaque:not([data-has-browser-hole="true"])',
    );
    expect(baseCss).toContain('html:has(> body[data-has-browser-hole="true"])');
    expect(baseCss).toContain(':not([data-testid="browser-omnibox-pill"])');
    expect(darkCss).toContain('html:not([data-has-browser-hole="true"])');
    expect(darkCss).toContain('[data-testid="browser-omnibox-pill"],');

    // Reduced Motion fallbacks & strict Stock isolation for companion media lightbox (P1-4, P2-1)
    expect(baseCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(companionCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(distCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(companionCss).not.toContain('html:not([data-ag-custom-theme])');
    expect(distCss).not.toContain('html:not([data-ag-custom-theme])');
    expect(companionCss).toContain('html[data-ag-custom-theme] [data-testid="media-modal"]');
    expect(companionCss).toContain('html[data-ag-custom-theme] [data-testid="media-modal-zoom-controls"]');
  });

  for (const variant of VARIANTS) {
    describe(`Variant: ${variant.displayName} (${variant.id})`, () => {
      const variantDir = resolve(DIST_DIR, variant.id);
      const isLight = variant.mode === 'light' || variant.mode === 'hc-light';

      it('passes W3C DTCG theme.json schema, metadata parity, and token type validation', () => {
        const themeJson = JSON.parse(readFileSync(resolve(variantDir, 'theme.json'), 'utf8')) as {
          $extensions: { 'com.antigravity-theme': Record<string, string> };
          artifact: { mermaid: Record<string, unknown> };
        };
        const validate = ajv.compile(DTCG_THEME_SCHEMA);
        const valid = validate(themeJson);
        expect(validate.errors).toBeNull();
        expect(valid).toBe(true);

        const meta = themeJson.$extensions['com.antigravity-theme'];
        expect(meta.id).toBe(variant.id);
        expect(meta.mode).toBe(variant.mode);
        expect(meta.version).toBe(PKG_JSON.version);
        expect(Object.keys(themeJson.artifact.mermaid).length).toBe(7);

        const leafCount = assertDtcgTokens(themeJson);
        expect(leafCount).toBeGreaterThan(100);
      });

      it('contains 100% of host --color-*, glass, and --agy-* CSS variables plus opaque reduced-transparency fallbacks', () => {
        const css = readFileSync(resolve(variantDir, 'variables.css'), 'utf8');
        const { baseVars, reducedVars } = parseCssVariableBlocks(css, variant.id);

        for (const varName of [...EXPECTED_HOST_VARS, ...EXPECTED_GLASS_VARS]) {
          const val = assertDefined(baseVars.get(varName), `Missing base CSS variable ${varName}`);
          expect(val.length).toBeGreaterThan(0);
          expect(val).not.toMatch(/\b(undefined|NaN|null)\b/i);
        }

        // Validate host color variables and glass rgba values specifically
        for (const varName of EXPECTED_HOST_VARS) {
          if (varName.startsWith('--color-')) {
            expect(baseVars.get(varName), varName).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/);
          }
        }
        for (const bgVar of [
          '--agy-glass-bg-shell',
          '--agy-glass-bg-canvas',
          '--agy-glass-bg-card',
          '--agy-glass-bg-popover',
        ]) {
          expect(baseVars.get(bgVar), bgVar).toMatch(/^rgba\(\d+, \d+, \d+, 0?\.\d+\)$/);
        }

        // Verify all expected --agy-* agent & code groups are populated
        const allKeys = [...baseVars.keys()];
        for (const prefix of EXPECTED_AGENT_PREFIXES) {
          expect(
            allKeys.some((k) => k.startsWith(prefix)),
            `Expected CSS variables matching ${prefix}`,
          ).toBe(true);
        }
        expect(baseVars.size).toBeGreaterThanOrEqual(125);

        // Verify reduced-transparency fallback enforces opaque 6-digit hex, 0px blur, 100% saturate, backdrop: none
        for (const varName of EXPECTED_REDUCED_TRANSPARENCY_VARS) {
          expect(reducedVars.get(varName), `Missing reduced-transparency ${varName}`).toBeDefined();
        }
        for (const bgVar of [
          '--agy-glass-bg-shell',
          '--agy-glass-bg-canvas',
          '--agy-glass-bg-card',
          '--agy-glass-bg-popover',
        ]) {
          expect(reducedVars.get(bgVar), `Reduced fallback ${bgVar} must be opaque hex`).toMatch(/^#[0-9a-f]{6}$/);
        }
        for (const blurVar of [
          '--agy-glass-blur-sm',
          '--agy-glass-blur-md',
          '--agy-glass-blur-shell',
          '--agy-glass-blur-lg',
        ]) {
          expect(reducedVars.get(blurVar)).toBe('0px');
        }
        for (const satVar of [
          '--agy-glass-saturate-shell',
          '--agy-glass-saturate-canvas',
          '--agy-glass-saturate-popover',
        ]) {
          expect(reducedVars.get(satVar)).toBe('100%');
        }
        for (const bdVar of [
          '--agy-glass-backdrop-shell',
          '--agy-glass-backdrop-canvas',
          '--agy-glass-backdrop-popover',
        ]) {
          expect(reducedVars.get(bdVar)).toBe('none');
        }
      });

      it('emits valid Shiki code-theme.json and opaque-note mermaid.json', () => {
        const codeTheme = JSON.parse(readFileSync(resolve(variantDir, 'code-theme.json'), 'utf8')) as {
          name: string;
          type: string;
          fg: string;
          bg: string;
          colors: Record<string, string>;
          tokenColors: Array<{
            name: string;
            scope: string | string[];
            settings: { foreground?: string; fontStyle?: string };
          }>;
        };
        expect(codeTheme.name).toBe(variant.id);
        expect(codeTheme.type).toBe(isLight ? 'light' : 'dark');
        expect(codeTheme.fg).toMatch(/^#[0-9a-f]{6}$/);
        expect(codeTheme.bg).toMatch(/^#[0-9a-f]{6}$/);
        for (const [key, hex] of Object.entries(codeTheme.colors)) {
          expect(hex, `codeTheme.colors[${key}]`).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/);
        }
        expect(codeTheme.tokenColors.length).toBeGreaterThan(20);
        for (const rule of codeTheme.tokenColors) {
          expect(rule.name.length).toBeGreaterThan(0);
          expect(typeof rule.scope === 'string' ? rule.scope.length : rule.scope.length).toBeGreaterThan(0);
          if (rule.settings.foreground !== undefined) {
            expect(rule.settings.foreground).toMatch(/^#[0-9a-f]{6}$/);
          }
        }

        const mermaid = JSON.parse(readFileSync(resolve(variantDir, 'mermaid.json'), 'utf8')) as Record<
          string,
          unknown
        > & {
          theme: string;
          themeVariables: Record<string, unknown>;
        };
        expect(mermaid.theme).toBe('base');
        expect(mermaid.darkMode).toBeUndefined();
        expect(mermaid.themeVariables.darkMode).toBe(!isLight);
        for (const key of EXPECTED_MERMAID_VAR_KEYS) {
          expect(mermaid.themeVariables[key], `mermaid.themeVariables.${key}`).toBeDefined();
        }
        expect(mermaid.themeVariables.noteBkgColor).toMatch(/^#[0-9a-f]{6}$/);
        expect(mermaid.themeVariables.noteBorderColor).toMatch(/^#[0-9a-f]{6}$/);
      });
    });
  }

  it('maintains preview/ workbench parity across all 14 variants, 7 families, and reduced-transparency simulation (P2-3)', () => {
    const previewHtml = readFileSync(resolve(ROOT_DIR, 'preview/index.html'), 'utf8');
    const previewApp = readFileSync(resolve(ROOT_DIR, 'preview/app.js'), 'utf8');
    const previewCss = readFileSync(resolve(ROOT_DIR, 'preview/styles.css'), 'utf8');

    const linkedVariants = [...previewHtml.matchAll(/href="\.\.\/dist\/([a-z0-9-]+)\/variables\.css"/g)].map((m) =>
      assertDefined(m[1], 'variant match'),
    );
    expect(linkedVariants.sort()).toEqual(VARIANTS.map((v) => v.id).sort());

    const selectMatch = assertDefined(
      /<select id="family-select"[^>]*>([\s\S]*?)<\/select>/.exec(previewHtml),
      'family-select',
    );
    const selectBody = assertDefined(selectMatch[1], 'select body');
    const selectFamilies = [...selectBody.matchAll(/<option value="([a-z0-9-]+)"/g)].map((m) =>
      assertDefined(m[1], 'option value'),
    );
    const expectedFamilies = [...THEME_FAMILIES.map((f) => f.family), 'stock'];
    expect(selectFamilies).toEqual(expectedFamilies);

    const labelsMatch = assertDefined(/const FAMILY_LABELS = \{([\s\S]*?)\};/.exec(previewApp), 'FAMILY_LABELS');
    const labelsBody = assertDefined(labelsMatch[1], 'labels body');
    const labelKeys = [...labelsBody.matchAll(/^\s*([a-z0-9-]+)\s*:/gm)].map((m) => assertDefined(m[1], 'label key'));
    expect(labelKeys).toEqual(expectedFamilies);

    const reducedBlockMatch = assertDefined(
      /body\.reduced-transparency\s*\{([^}]*)\}/.exec(previewCss),
      'reduced-transparency block',
    );
    const reducedBody = assertDefined(reducedBlockMatch[1], 'reducedBody');
    for (const token of [
      '--agy-glass-backdrop-shell: none',
      '--agy-glass-backdrop-canvas: none',
      '--agy-glass-backdrop-popover: none',
      '--agy-glass-blur-sm: 0px',
      '--agy-glass-blur-md: 0px',
      '--agy-glass-blur-shell: 0px',
      '--agy-glass-blur-lg: 0px',
    ]) {
      expect(reducedBody).toContain(token);
    }
  });

  it('simulates real host modals, Base UI portals, nested submenus, alertdialog, and browser-hole in preview/ (OPT-16)', async () => {
    const previewHtml = readFileSync(resolve(ROOT_DIR, 'preview/index.html'), 'utf8');
    const previewApp = readFileSync(resolve(ROOT_DIR, 'preview/app.js'), 'utf8');
    const previewCss = readFileSync(resolve(ROOT_DIR, 'preview/styles.css'), 'utf8');

    for (const token of [
      'class="settings-modal-backdrop',
      'aria-label="Settings"',
      'data-base-ui-portal',
      'data-select-backdrop',
      'role="listbox"',
      'data-submenu="true"',
      'role="alertdialog"',
      'aria-modal="true"',
      'data-testid="browser-omnibox-pill"',
      'data-testid="pane-titlebar-toolbar"',
      'data-testid="toggle-maximize-pane"',
      'id="browser-hole-toggle"',
      'id="glass-intensity-select"',
      'id="backdrop-white-btn"',
      'id="backdrop-black-btn"',
    ]) {
      expect(previewHtml, `preview/index.html missing ${token}`).toContain(token);
    }
    expect(previewCss).toMatch(/\.portal-transparent-backdrop\s*\{[^}]*background:\s*transparent\s*!important/);

    const bodyMatch = assertDefined(/<body[^>]*>([\s\S]*?)<\/body>/i.exec(previewHtml), 'preview body');
    const bodyHtml = assertDefined(bodyMatch[1], 'preview body html').replace(/<script[\s\S]*?<\/script>/gi, '');

    const win = new Window({ url: 'https://127.0.0.1/preview/' });
    try {
      win.document.body.className = 'backdrop-aurora';
      win.document.body.innerHTML = bodyHtml;
      win.eval(previewApp);

      const clickById = (id: string) => {
        const el = win.document.getElementById(id) as unknown as { click(): void } | null;
        assertDefined(el, `missing #${id}`).click();
      };

      // Quick #FFFFFF / #000000 backdrop buttons sync body classes
      clickById('backdrop-white-btn');
      expect(win.document.body.classList.contains('backdrop-white')).toBe(true);
      clickById('backdrop-black-btn');
      expect(win.document.body.classList.contains('backdrop-black')).toBe(true);

      // Browser hole toggle sets data-has-browser-hole="true" and reveals omnibox pane
      const holeToggle = win.document.getElementById('browser-hole-toggle') as unknown as {
        checked: boolean;
        dispatchEvent(ev: unknown): boolean;
      };
      const holePane = assertDefined(win.document.getElementById('browser-hole-pane'), 'browser-hole-pane');
      expect(holePane.hasAttribute('hidden')).toBe(true);
      holeToggle.checked = true;
      holeToggle.dispatchEvent(new win.Event('change', { bubbles: true }));
      expect(win.document.documentElement.getAttribute('data-has-browser-hole')).toBe('true');
      expect(win.document.body.getAttribute('data-has-browser-hole')).toBe('true');
      expect(holePane.hasAttribute('hidden')).toBe(false);

      // Glass intensity selector toggles data-ag-glass attribute on html root
      const glassSelect = assertDefined(
        win.document.getElementById('glass-intensity-select'),
        'glass-intensity-select',
      ) as unknown as {
        value: string;
        dispatchEvent(ev: unknown): boolean;
      };
      glassSelect.value = 'subtle';
      glassSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
      expect(win.document.documentElement.getAttribute('data-ag-glass')).toBe('subtle');
      glassSelect.value = 'default';
      glassSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
      expect(win.document.documentElement.hasAttribute('data-ag-glass')).toBe(false);

      // Settings modal + Base UI portal model listbox
      const settingsOverlay = assertDefined(
        win.document.getElementById('preview-settings-overlay'),
        'preview-settings-overlay',
      );
      const selectPortal = assertDefined(win.document.getElementById('preview-select-portal'), 'preview-select-portal');
      clickById('open-settings-btn');
      expect(settingsOverlay.hasAttribute('hidden')).toBe(false);
      clickById('settings-model-trigger');
      expect(selectPortal.hasAttribute('hidden')).toBe(false);
      const flashOpt = win.document.querySelector('[data-model-opt="Gemini 4 Flash"]') as unknown as { click(): void };
      flashOpt.click();
      expect(win.document.getElementById('settings-model-value')?.textContent).toBe('Gemini 4 Flash');
      expect(selectPortal.hasAttribute('hidden')).toBe(true);
      clickById('close-settings-btn');
      expect(settingsOverlay.hasAttribute('hidden')).toBe(true);

      // Base UI nested submenu
      const nestedPortal = assertDefined(
        win.document.getElementById('preview-nested-menu-portal'),
        'preview-nested-menu-portal',
      );
      const nestedSub = assertDefined(win.document.getElementById('preview-nested-submenu'), 'preview-nested-submenu');
      clickById('open-nested-menu-btn');
      expect(nestedPortal.hasAttribute('hidden')).toBe(false);
      clickById('open-submenu-btn');
      expect(nestedSub.hasAttribute('hidden')).toBe(false);
      win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(nestedPortal.hasAttribute('hidden')).toBe(true);

      // AlertDialog confirmation modal
      const alertBackdrop = assertDefined(
        win.document.getElementById('preview-alertdialog-backdrop'),
        'preview-alertdialog-backdrop',
      );
      clickById('open-alertdialog-btn');
      expect(alertBackdrop.hasAttribute('hidden')).toBe(false);
      clickById('alertdialog-cancel-btn');
      expect(alertBackdrop.hasAttribute('hidden')).toBe(true);
    } finally {
      await win.happyDOM.close();
    }
  });

  it('routes every non-none backdrop-filter through blur variables cleared under prefers-reduced-transparency (Task 26)', () => {
    const extractMediaBlock = (css: string, mediaNeedle: string): string => {
      const idx = css.indexOf(mediaNeedle);
      if (idx < 0) return '';
      const start = css.indexOf('{', idx);
      if (start < 0) return '';
      let depth = 0;
      for (let i = start; i < css.length; i += 1) {
        if (css[i] === '{') depth += 1;
        else if (css[i] === '}') {
          depth -= 1;
          if (depth === 0) return css.slice(start + 1, i);
        }
      }
      return '';
    };

    const files = [
      'src/runtime/styles/host-surfaces.css',
      'src/runtime/styles/host-dark-overrides.css',
      'src/runtime/styles/companion.css',
      'src/runtime/engine-template.js',
      ...RUNTIME_ENGINE_MODULES.map((m) => `src/runtime/modules/${m}`),
    ] as const;

    const usedBlurVars = new Set<string>();
    const rawBlurViolations: string[] = [];

    for (const rel of files) {
      const raw = readFileSync(resolve(ROOT_DIR, rel), 'utf8');
      const text = rel.endsWith('.css') ? raw.replace(/\/\*[\s\S]*?\*\//g, '') : raw;
      const declRe = /(?:^|[;{\s])((?:-webkit-)?backdrop-filter)\s*:\s*([^;\n}]+)/gi;
      for (const m of text.matchAll(declRe)) {
        const prop = assertDefined(m[1], 'backdrop property');
        const rawVal = assertDefined(m[2], 'backdrop value');
        const val = rawVal.replace(/\s*!important\s*$/i, '').trim();
        if (val === 'none') continue;
        const varMatch = /^var\((--ag-(?:popover-backdrop|(?:backdrop|blur)-[a-z0-9-]+))(?:,\s*[^)]+)?\)$/.exec(val);
        if (!varMatch) {
          rawBlurViolations.push(`${rel}: ${prop}: ${rawVal.trim()}`);
        } else {
          usedBlurVars.add(assertDefined(varMatch[1], 'blur var name'));
        }
      }
    }

    expect(rawBlurViolations, 'Every non-none backdrop-filter must reference a blur custom property').toEqual([]);
    expect(usedBlurVars.size).toBeGreaterThanOrEqual(2);

    const companionCss = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/companion.css'), 'utf8');
    const hostSurfacesCss = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/host-surfaces.css'), 'utf8');
    const companionReduced = extractMediaBlock(companionCss, '@media (prefers-reduced-transparency: reduce)');
    const hostReduced = extractMediaBlock(hostSurfacesCss, '@media (prefers-reduced-transparency: reduce)');

    expect(companionReduced).toBeTruthy();
    expect(hostReduced).toBeTruthy();
    expect(companionReduced).toContain('#antigravity-theme-dropdown');

    for (const varName of usedBlurVars) {
      expect(companionReduced, `companion.css reduced-transparency must clear ${varName}`).toMatch(
        new RegExp(`${varName}\\s*:\\s*none\\b`),
      );
      expect(hostReduced, `host-surfaces.css reduced-transparency must clear ${varName}`).toMatch(
        new RegExp(`${varName}\\s*:\\s*none\\b`),
      );
    }
  });

  it('provides visible :focus-visible outline for #antigravity-theme-btn without inline outline:none (Task 27)', () => {
    const companionCss = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/companion.css'), 'utf8');
    const engineJs = assembleRuntimeEngineTemplate();

    const focusRuleMatch = assertDefined(
      /#antigravity-theme-btn:focus-visible\s*\{([^}]*)\}/.exec(companionCss),
      'companion.css must define #antigravity-theme-btn:focus-visible',
    );
    const outlineMatch = assertDefined(
      /outline\s*:\s*([^;\n}]+)/i.exec(assertDefined(focusRuleMatch[1], 'focus rule body')),
      '#antigravity-theme-btn:focus-visible must set an outline',
    );
    expect(
      assertDefined(outlineMatch[1], 'outline value')
        .replace(/\s*!important\s*$/i, '')
        .trim(),
    ).not.toBe('none');

    const btnBaseMatch = assertDefined(
      /#antigravity-theme-btn\s*\{([^}]*)\}/.exec(companionCss),
      'companion.css must define #antigravity-theme-btn',
    );
    expect(assertDefined(btnBaseMatch[1], 'btn rule body')).not.toMatch(/outline\s*:\s*none/i);
    expect(engineJs).not.toMatch(/btn\.style\.cssText\s*=[\s\S]*outline\s*:\s*none/i);
  });

  it('excludes dialog popups from [data-base-ui-portal] popover rules and keeps modal/popover opacity high', () => {
    const requiredExclusions = [
      ':not([role="dialog"])',
      ':not([role="alertdialog"])',
      ':not([aria-modal="true"])',
      ':not([data-dialog-popup])',
      ':not([data-alert-dialog-popup])',
    ];

    for (const rel of ['src/runtime/styles/host-surfaces.css', 'src/runtime/styles/host-dark-overrides.css']) {
      const css = readFileSync(resolve(ROOT_DIR, rel), 'utf8');
      const blockMatch = assertDefined(
        /(\[data-base-ui-portal\]\s+\[data-base-ui-focusable\][\s\S]*?)\{([^}]*background-color:\s*var\(--ag-surface-popover\)[^}]*)\}/.exec(
          css,
        ),
        `${rel} must contain the floating [data-base-ui-portal] popover block`,
      );

      const portalLines = assertDefined(blockMatch[1], 'portal selector header')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.includes('[data-base-ui-portal]'));
      expect(portalLines.length).toBe(4);

      for (const selectorLine of portalLines) {
        for (const exclusion of requiredExclusions) {
          expect(selectorLine, `${rel} selector "${selectorLine}" must exclude ${exclusion}`).toContain(exclusion);
        }
      }
    }

    const bundleTs = readFileSync(resolve(ROOT_DIR, 'src/adapters/runtime-theme-data.ts'), 'utf8');
    expect(bundleTs).toContain("const popoverGlassBg = `rgba(\x24{popoverRgb.join(', ')}, 1)`;");
    expect(bundleTs).toContain("const modalGlassBg = `rgba(\x24{popoverRgb.join(', ')}, 1)`;");

    const currentJs = readFileSync(resolve(ROOT_DIR, 'dist/runtime/current.js'), 'utf8');
    const tokenKeysMatch = assertDefined(
      /const TOKEN_KEYS = (\[[^\n]+\]);/.exec(currentJs),
      'current.js must embed TOKEN_KEYS',
    );
    const themesMatch = assertDefined(/const THEMES = (\[[^\n]+\]);/.exec(currentJs), 'current.js must embed THEMES');

    const tokenKeys = JSON.parse(assertDefined(tokenKeysMatch[1], 'TOKEN_KEYS array')) as string[];
    const themes = JSON.parse(assertDefined(themesMatch[1], 'THEMES array')) as Array<{
      id: string;
      t?: string[];
      td?: string[];
    }>;
    const modalIdx = tokenKeys.indexOf('--ag-surface-modal');
    const popoverIdx = tokenKeys.indexOf('--ag-surface-popover');
    expect(modalIdx).toBeGreaterThanOrEqual(0);
    expect(popoverIdx).toBeGreaterThanOrEqual(0);

    const parseRgbaAlpha = (value: string | undefined): number => {
      const m = /^rgba\(\d+,\s*\d+,\s*\d+,\s*([0-9.]+)\)$/.exec(value ?? '');
      return m ? Number(m[1]) : NaN;
    };
    const nonStockFamilies = themes.filter((t) => Array.isArray(t.t) && Array.isArray(t.td));
    expect(nonStockFamilies.length).toBe(7);
    for (const family of nonStockFamilies) {
      const tArr = assertDefined(family.t, `${family.id}.t`);
      const tdArr = assertDefined(family.td, `${family.id}.td`);
      expect(parseRgbaAlpha(tArr[modalIdx]), `${family.id} light --ag-surface-modal alpha`).toBe(1);
      expect(parseRgbaAlpha(tArr[popoverIdx]), `${family.id} light --ag-surface-popover alpha`).toBe(1);
      expect(parseRgbaAlpha(tdArr[modalIdx]), `${family.id} dark --ag-surface-modal alpha`).toBe(1);
      expect(parseRgbaAlpha(tdArr[popoverIdx]), `${family.id} dark --ag-surface-popover alpha`).toBe(1);
    }

    const companionCss = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/companion.css'), 'utf8');
    expect(companionCss).toContain('var(--ag-surface-popover, rgba(248, 251, 255, 1))');
    expect(companionCss).toContain('var(--ag-surface-popover, rgba(18, 24, 34, 1))');
    expect(companionCss).toContain('background: rgba(24, 24, 27, 1);');
    expect(companionCss).toContain('background: rgba(255, 255, 255, 1);');

    for (const rel of ['src/runtime/styles/host-surfaces.css', 'src/runtime/styles/host-dark-overrides.css']) {
      const css = readFileSync(resolve(ROOT_DIR, rel), 'utf8');
      expect(css, `${rel} must define modal button :hover/:focus-visible feedback`).toMatch(
        /\[role="alertdialog"\][\s\S]*?button[\s\S]*?:is\(:hover,\s*:focus-visible\)\s*\{[^}]*background-color:/,
      );
    }
  });

  it('prevents floating portal rules from painting transparent Settings dropdown backdrops/positioners opaque while keeping menus opaque (TS-30)', () => {
    function collectOpaqueFloatingSelectors(css: string): string[] {
      const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
      const selectors: string[] = [];
      const blockRe = /([^{}@]+)\{([^{}]+)\}/g;
      for (const match of stripped.matchAll(blockRe)) {
        const selectorText = match[1]?.trim() ?? '';
        const body = match[2] ?? '';
        if (!/background(?:-color)?\s*:\s*var\(--ag-surface-(?:popover|modal)\)/i.test(body)) {
          continue;
        }
        // Split top-level comma-separated selectors (respecting parentheses)
        let depth = 0;
        let current = '';
        for (const ch of selectorText) {
          if (ch === '(') depth++;
          else if (ch === ')') depth = Math.max(0, depth - 1);
          if (ch === ',' && depth === 0) {
            const s = current.trim();
            if (s) selectors.push(s);
            current = '';
          } else {
            current += ch;
          }
        }
        const last = current.trim();
        if (last) selectors.push(last);
      }
      return selectors;
    }

    const win = new Window();
    try {
      win.document.body.innerHTML = `
        <div data-base-ui-portal>
          <div id="settings-backdrop-inline" class="settings-modal-backdrop" style="position: fixed; inset: 0px;"></div>
          <div role="dialog" aria-label="Settings" class="settings-modal-container">
            <div class="relative">
              <button role="combobox" aria-expanded="true" data-popup-open>Gemini 4 Neon High</button>
              <div role="presentation">
                <div id="settings-inner-inline-overlay" style="position: fixed; top: 0px; right: 0px; bottom: 0px; left: 0px;"></div>
              </div>
              <div id="settings-inner-focusable-overlay" data-base-ui-focusable class="fixed top-0 left-0 right-0 bottom-0"></div>
              <div id="settings-inline-listbox" role="listbox" data-select-popup data-open>Model option</div>
            </div>
          </div>
        </div>

        <div data-base-ui-portal>
          <div role="presentation">
            <div id="baseui-select-backdrop" data-select-backdrop style="position: fixed; inset: 0px;"></div>
            <div id="baseui-menu-backdrop" data-menu-backdrop style="position: fixed; inset: 0px;"></div>
            <div id="baseui-popover-backdrop" data-popover-backdrop style="position: fixed; inset: 0px;"></div>
            <div id="baseui-combobox-backdrop" data-combobox-backdrop style="position: fixed; inset: 0px;"></div>
            <div id="baseui-generic-backdrop" data-backdrop style="position: fixed; inset: 0px;"></div>
            <div id="baseui-internal-backdrop" role="presentation" data-base-ui-inert style="position: fixed; inset: 0px; user-select: none;"></div>
            <div id="baseui-aria-hidden-scrim" aria-hidden="true" style="position: fixed; inset: 0px;"></div>
          </div>
          <div id="baseui-focusable-fullscreen" data-base-ui-focusable style="position: fixed; inset: 0px;"></div>
          <div id="baseui-viewport-focusable" data-base-ui-focusable data-viewport></div>
          <div>
            <div id="baseui-positioner-wrapper" data-select-positioner style="position: fixed; top: 0px; left: 0px; transform: translate3d(600px, 350px, 0px);">
              <div id="baseui-select-popup" role="listbox" data-select-popup data-open data-side="bottom">Select menu</div>
            </div>
            <div id="baseui-unmarked-menu-wrapper" style="position: fixed; top: 0px; left: 0px;">
              <div id="baseui-menu-popup" role="menu" data-menu-popup data-open>
                <div id="baseui-submenu-popup" role="menu">Effort submenu</div>
              </div>
            </div>
          </div>
          <div role="presentation" style="position: fixed; top: 0px; left: 0px; transform: translate3d(120px, 40px, 0px);">
            <div id="baseui-tooltip-popup" data-open data-side="top" class="rounded-md px-2 py-1">Copy message</div>
          </div>
        </div>

        <div data-floating-ui-portal>
          <div id="floating-ui-overlay" style="position: fixed; overflow: auto; inset: 0px;"></div>
          <div id="floating-ui-menu-wrapper" style="position: fixed; top: 0px; left: 0px;">
            <div role="menu">Floating menu</div>
          </div>
          <div id="floating-ui-popover" data-open style="position: fixed; left: 0px; top: 0px; transform: translate(100px, 80px);">Floating popover</div>
        </div>

        <div data-radix-popper-content-wrapper>
          <div id="radix-wrapper-backdrop" data-backdrop style="position: fixed; inset: 0px;"></div>
        </div>

        <div id="inline-fullscreen-dialog-backdrop" role="dialog" style="position: fixed; inset: 0px;"></div>
        <div id="inline-fullscreen-aria-modal-backdrop" aria-modal="true" style="position: fixed; inset: 0px;"></div>
      `;

      const mustStayTransparentIds = [
        'settings-backdrop-inline',
        'settings-inner-inline-overlay',
        'settings-inner-focusable-overlay',
        'baseui-select-backdrop',
        'baseui-menu-backdrop',
        'baseui-popover-backdrop',
        'baseui-combobox-backdrop',
        'baseui-generic-backdrop',
        'baseui-internal-backdrop',
        'baseui-aria-hidden-scrim',
        'baseui-focusable-fullscreen',
        'baseui-viewport-focusable',
        'baseui-positioner-wrapper',
        'baseui-unmarked-menu-wrapper',
        'floating-ui-overlay',
        'floating-ui-menu-wrapper',
        'radix-wrapper-backdrop',
        'inline-fullscreen-dialog-backdrop',
        'inline-fullscreen-aria-modal-backdrop',
      ];

      const mustStayOpaqueIds = [
        'settings-inline-listbox',
        'baseui-select-popup',
        'baseui-menu-popup',
        'baseui-submenu-popup',
        'baseui-tooltip-popup',
        'floating-ui-popover',
      ];

      for (const rel of ['src/runtime/styles/host-surfaces.css', 'src/runtime/styles/host-dark-overrides.css']) {
        const css = readFileSync(resolve(ROOT_DIR, rel), 'utf8');
        const selectors = collectOpaqueFloatingSelectors(css);
        expect(selectors.length, `${rel} should expose opaque floating surface selectors`).toBeGreaterThan(0);

        const matchedBy = new Map<string, string[]>();
        const invalidSelectors: string[] = [];
        for (const selector of selectors) {
          // Skip pseudo-classes unsupported by static DOM query (:popover-open, :hover, :focus-visible, :focus-within)
          if (/:(?:popover-open|hover|focus-visible|focus-within|focus)\b/.test(selector)) {
            if (selector.includes('[popover]:popover-open')) {
              expect(selector, `${rel} [popover]:popover-open must exclude backdrops and inline inset-0`).toContain(
                '[data-backdrop]',
              );
              expect(selector, `${rel} [popover]:popover-open must exclude backdrops and inline inset-0`).toContain(
                '[style*="inset: 0"]',
              );
            }
            continue;
          }
          let nodes: Iterable<{ id: string }>;
          try {
            nodes = win.document.querySelectorAll(selector);
          } catch {
            invalidSelectors.push(selector);
            continue;
          }
          for (const el of nodes) {
            if (!el.id) continue;
            const list = matchedBy.get(el.id) ?? [];
            list.push(selector);
            matchedBy.set(el.id, list);
          }
        }
        expect(invalidSelectors, `${rel} must not contain unparseable floating surface selectors`).toEqual([]);

        for (const id of mustStayTransparentIds) {
          expect(
            matchedBy.get(id) ?? [],
            `${rel} must NOT paint transparent backdrop/positioner #${id} opaque`,
          ).toEqual([]);
        }
        for (const id of mustStayOpaqueIds) {
          expect((matchedBy.get(id) ?? []).length, `${rel} must keep popup surface #${id} opaque`).toBeGreaterThan(0);
        }
      }

      const contributing = readFileSync(resolve(ROOT_DIR, 'CONTRIBUTING.md'), 'utf8');
      expect(contributing, 'CONTRIBUTING.md smoke checklist must cover Settings modal dropdowns').toMatch(
        /Settings modal[\s\S]{0,260}dropdown/i,
      );
    } finally {
      win.close();
    }
  });
});
