import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitCodeFenceTheme } from './adapters/code-fence.js';
import { emitCssVariables } from './adapters/css-vars.js';
import { emitDtcgThemeJson } from './adapters/dtcg-json.js';
import { emitMermaidTheme } from './adapters/mermaid.js';
import { emitDesktopRuntimeBundle } from './adapters/runtime-bundle.js';
import { serializeDeterministicJson } from './core/json.js';
import type { SemanticIR } from './core/types.js';
import { RELEASE_SIGNING_KEYS } from './release-signing-keys.js';
import { resolveSemanticIR } from './tokens/semantic.js';
import { THEME_FAMILIES, VARIANTS } from './variants.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const HOOK_VERSION = 'v4';
const PROTOCOL_VERSION = 4;
const HOOK_START_MARKER = `/* === Antigravity Custom Theme Hook ${HOOK_VERSION} (proto=${PROTOCOL_VERSION}) === */`;
const HOOK_END_MARKER = '/* === End Antigravity Custom Theme Hook === */';
const LEGACY_MARKER = 'custom-theme injection hook';

function readPackageMeta(rootDir: string): { name: string; version: string } {
  const pkgRaw = readFileSync(resolve(rootDir, 'package.json'), 'utf8');
  const pkg = JSON.parse(pkgRaw) as { name?: unknown; version?: unknown };
  if (typeof pkg.name !== 'string' || pkg.name.trim().length === 0 || /\s/.test(pkg.name)) {
    throw new Error(`Invalid package.json name: ${String(pkg.name)}`);
  }
  if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+([+-][0-9A-Za-z.-]+)?$/.test(pkg.version)) {
    throw new Error(`Invalid package.json version: ${String(pkg.version)}`);
  }
  return { name: pkg.name, version: pkg.version };
}

function readVerifiedHostVersion(rootManifestPath: string): string {
  if (!existsSync(rootManifestPath)) {
    throw new Error(`Missing root manifest.json: ${rootManifestPath}`);
  }
  let parsed: { verifiedHostVersion?: unknown };
  try {
    parsed = JSON.parse(readFileSync(rootManifestPath, 'utf8')) as {
      verifiedHostVersion?: unknown;
    };
  } catch (err) {
    throw new Error(`Unreadable or invalid root manifest.json (${rootManifestPath}): ${(err as Error).message}`);
  }
  if (typeof parsed.verifiedHostVersion !== 'string' || !parsed.verifiedHostVersion.trim()) {
    throw new Error(`Missing or invalid verifiedHostVersion in root manifest.json (${rootManifestPath})`);
  }
  return parsed.verifiedHostVersion.trim();
}

export interface BuildThemesOptions {
  rootDir?: string;
  renameImpl?: typeof renameSync;
}

export function buildAllThemes(options: BuildThemesOptions = {}): void {
  const rootDir = options.rootDir ?? ROOT_DIR;
  const renameFn = options.renameImpl ?? renameSync;
  const distDir = resolve(rootDir, 'dist');
  const stageDir = resolve(rootDir, '.dist-staging');
  const backupDir = resolve(rootDir, '.dist-backup');
  const rootManifestPath = resolve(rootDir, 'manifest.json');
  const rootManifestTmpPath = resolve(rootDir, 'manifest.json.tmp');
  const { name, version } = readPackageMeta(rootDir);
  const existingVerifiedHostVersion = readVerifiedHostVersion(rootManifestPath);
  const seenIds = new Set<string>();

  rmSync(stageDir, { recursive: true, force: true });
  rmSync(backupDir, { recursive: true, force: true });
  rmSync(rootManifestTmpPath, { force: true });
  mkdirSync(stageDir, { recursive: true });

  const manifestVariants: Array<Record<string, unknown>> = [];
  const compiledIrs: SemanticIR[] = [];
  let movedExistingDist = false;

  try {
    for (const variant of VARIANTS) {
      if (!/^[a-z0-9-]+$/.test(variant.id)) {
        throw new Error(`Unsafe variant id "${variant.id}"; expected /^[a-z0-9-]+$/`);
      }
      if (seenIds.has(variant.id)) {
        throw new Error(`Duplicate variant id "${variant.id}" in src/variants.ts`);
      }
      seenIds.add(variant.id);

      const ir = resolveSemanticIR(variant, version);
      compiledIrs.push(ir);
      const variantDir = resolve(stageDir, variant.id);
      mkdirSync(variantDir, { recursive: true });

      const dtcgDoc = emitDtcgThemeJson(ir);
      const cssDoc = emitCssVariables(ir, name);
      const codeThemeDoc = emitCodeFenceTheme(ir);
      const mermaidDoc = emitMermaidTheme(ir);

      writeFileSync(resolve(variantDir, 'theme.json'), serializeDeterministicJson(dtcgDoc), 'utf8');
      writeFileSync(resolve(variantDir, 'variables.css'), cssDoc, 'utf8');
      writeFileSync(resolve(variantDir, 'code-theme.json'), serializeDeterministicJson(codeThemeDoc), 'utf8');
      writeFileSync(resolve(variantDir, 'mermaid.json'), serializeDeterministicJson(mermaidDoc), 'utf8');

      manifestVariants.push({
        id: variant.id,
        family: variant.family,
        familyName: variant.familyName,
        displayName: variant.displayName,
        description: variant.description,
        mode: variant.mode,
        files: {
          theme: `./${variant.id}/theme.json`,
          cssVariables: `./${variant.id}/variables.css`,
          codeTheme: `./${variant.id}/code-theme.json`,
          mermaid: `./${variant.id}/mermaid.json`,
        },
      });
    }

    const runtimeDir = resolve(stageDir, 'runtime');
    mkdirSync(runtimeDir, { recursive: true });
    const runtimeBundle = emitDesktopRuntimeBundle(compiledIrs, version);
    writeFileSync(resolve(runtimeDir, 'current.css'), runtimeBundle.currentCss, 'utf8');
    writeFileSync(resolve(runtimeDir, 'current.js'), runtimeBundle.currentJs, 'utf8');

    const manifest = {
      name,
      version,
      license: 'MIT',
      targetSoftware: 'Antigravity 2.0 Agent Desktop App',
      material: 'high-opacity-matte-glass',
      runtime: {
        css: './runtime/current.css',
        js: './runtime/current.js',
      },
      families: THEME_FAMILIES.map((f) => ({
        id: f.family,
        name: f.familyName,
        nameZhDark: f.nameZhDark,
        nameZhLight: f.nameZhLight,
        darkId: f.darkId,
        lightId: f.lightId,
      })),
      variants: manifestVariants,
    };

    writeFileSync(resolve(stageDir, 'manifest.json'), serializeDeterministicJson(manifest), 'utf8');

    const rootDesktopManifest = {
      name: 'antigravity-theme',
      version: `v${version}`,
      repo: 'Django9944/antigravity-theme',
      hostUpdaterUrl: 'https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest',
      verifiedHostVersion: existingVerifiedHostVersion,
      hookVersion: HOOK_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      runtimeHealthSchema: 1,
      autohealModeDefault: 'notify',
      hookStartMarker: HOOK_START_MARKER,
      hookEndMarker: HOOK_END_MARKER,
      legacyMarker: LEGACY_MARKER,
      anchors: ['void loadHubWindowUrl(win, url, { skipBootstrapMint });', 'void win.loadURL(url);'],
      anchorFallbackRegex: 'void\\s+(?:loadHubWindowUrl\\s*\\(\\s*win\\s*,[^;]*|win\\.loadURL\\s*\\([^;]*)\\)\\s*;',
      payloadDir: 'dist/runtime',
      payloads: ['current.css', 'current.js'],
      releaseSigningKeys: RELEASE_SIGNING_KEYS,
    };

    // Atomically swap dist/ first, then update root manifest.json last
    if (existsSync(distDir)) {
      renameFn(distDir, backupDir);
      movedExistingDist = true;
    }
    renameFn(stageDir, distDir);
    writeFileSync(rootManifestTmpPath, serializeDeterministicJson(rootDesktopManifest), 'utf8');
    renameFn(rootManifestTmpPath, rootManifestPath);
    if (movedExistingDist) {
      rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (err) {
    if (movedExistingDist && existsSync(backupDir)) {
      rmSync(distDir, { recursive: true, force: true });
      renameFn(backupDir, distDir);
    }
    rmSync(rootManifestTmpPath, { force: true });
    rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }

  console.log(`Built ${VARIANTS.length} Antigravity theme variants + desktop runtime into dist/ (v${version})`);
}

function isExecutedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  buildAllThemes();
}
