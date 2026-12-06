import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGET_DIRS = ['src', 'core', 'scripts', 'tests'];
const EXCLUDED_PREFIXES = ['src/runtime/styles/', 'tests/fixtures/'];
const TARGET_EXT_RE = /\.(?:[cm]?[jt]s|[jt]sx|json|jsonc|css)$/i;
const SUPPRESSION_RE = /(?:\/\/|\/\*)\s*biome-ignore(?:-all|-start|-end)?\b/g;

/**
 * Recursively collect Biome suppression comment counts across target directories.
 * @param {string} rootDir
 * @returns {{ total: number; files: Record<string, number> }}
 */
export function scanBiomeSuppressions(rootDir) {
  /** @type {Record<string, number>} */
  const files = {};
  let total = 0;

  /** @param {string} dir */
  function walk(dir) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = resolve(dir, entry.name);
      const relPosix = relative(rootDir, fullPath).split('\\').join('/');
      if (EXCLUDED_PREFIXES.some((prefix) => relPosix.startsWith(prefix))) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && TARGET_EXT_RE.test(entry.name)) {
        const text = readFileSync(fullPath, 'utf8');
        const matches = text.match(SUPPRESSION_RE);
        const count = matches ? matches.length : 0;
        if (count > 0) {
          files[relPosix] = count;
          total += count;
        }
      }
    }
  }

  for (const dirName of TARGET_DIRS) {
    walk(resolve(rootDir, dirName));
  }

  const sortedFiles = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { total, files: sortedFiles };
}

/**
 * Validate `suppression-count.json` shape and internal sum consistency.
 * @param {unknown} raw
 * @param {string} label
 * @returns {{ total: number; files: Record<string, number>; errors: string[] }}
 */
function parseSuppressionManifest(raw, label) {
  /** @type {string[]} */
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { total: 0, files: {}, errors: [`${label} must be a JSON object`] };
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  if (obj.schema !== 1) {
    errors.push(`${label} must set schema: 1`);
  }
  if (typeof obj.total !== 'number' || !Number.isInteger(obj.total) || obj.total < 0) {
    errors.push(`${label} total must be a non-negative integer`);
  }
  if (!obj.files || typeof obj.files !== 'object' || Array.isArray(obj.files)) {
    errors.push(`${label} files must be an object map`);
  }
  /** @type {Record<string, number>} */
  const normalized = {};
  let sum = 0;
  if (obj.files && typeof obj.files === 'object' && !Array.isArray(obj.files)) {
    for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (obj.files))) {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
        errors.push(`${label} count for "${k}" must be a non-negative integer`);
      } else {
        if (v > 0) normalized[k] = v;
        sum += v;
      }
    }
  }
  if (typeof obj.total === 'number' && obj.total !== sum) {
    errors.push(`${label} total (${obj.total}) does not equal sum of files (${sum})`);
  }
  return {
    total: typeof obj.total === 'number' ? obj.total : 0,
    files: normalized,
    errors,
  };
}

/**
 * Run a git command inside `rootDir` returning trimmed stdout or `null` when unavailable.
 * @param {string} rootDir
 * @param {string[]} args
 * @returns {string | null}
 */
function tryGit(rootDir, args) {
  try {
    return execFileSync('git', args, {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd();
  } catch {
    return null;
  }
}

/**
 * Resolve base ref/SHA from option, env `BASE_SHA`, or `HEAD~1`.
 * @param {string} rootDir
 * @param {string | undefined} explicitBaseSha
 * @returns {string | null}
 */
function resolveBaseRef(rootDir, explicitBaseSha) {
  const candidates = [explicitBaseSha, process.env.BASE_SHA, 'HEAD~1']
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter((v) => v.length > 0 && !/^0+$/.test(v));
  for (const ref of candidates) {
    if (tryGit(rootDir, ['rev-parse', '--verify', `${ref}^{commit}`]) !== null) {
      return ref;
    }
  }
  return null;
}

/**
 * Verify working-tree `biome-ignore` counts against `suppression-count.json`, base budget, and new-file ban.
 * @param {{ rootDir?: string; baseSha?: string }} [options]
 * @returns {{ ok: boolean; errors: string[]; actual: { total: number; files: Record<string, number> } }}
 */
export function checkBiomeSuppressions({ rootDir = resolve(fileURLToPath(import.meta.url), '../..'), baseSha } = {}) {
  /** @type {string[]} */
  const errors = [];
  const actual = scanBiomeSuppressions(rootDir);
  const countPath = resolve(rootDir, 'suppression-count.json');

  if (!existsSync(countPath)) {
    return { ok: false, errors: ['Missing suppression-count.json'], actual };
  }

  let parsedRaw;
  try {
    parsedRaw = JSON.parse(readFileSync(countPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      errors: [`Invalid JSON in suppression-count.json: ${err instanceof Error ? err.message : String(err)}`],
      actual,
    };
  }

  const manifest = parseSuppressionManifest(parsedRaw, 'suppression-count.json');
  errors.push(...manifest.errors);

  if (manifest.total !== actual.total) {
    errors.push(
      `suppression-count.json total (${manifest.total}) does not match working-tree biome-ignore count (${actual.total})`,
    );
  }
  const allKeys = new Set([...Object.keys(manifest.files), ...Object.keys(actual.files)]);
  for (const file of allKeys) {
    const expectedCount = manifest.files[file] ?? 0;
    const actualCount = actual.files[file] ?? 0;
    if (expectedCount !== actualCount) {
      errors.push(
        `suppression-count.json mismatch for ${file}: expected ${expectedCount}, found ${actualCount} in working tree`,
      );
    }
  }

  const baseRef = resolveBaseRef(rootDir, baseSha);
  if (baseRef) {
    const baseRawText = tryGit(rootDir, ['show', `${baseRef}:suppression-count.json`]);
    if (baseRawText !== null) {
      try {
        const baseParsed = parseSuppressionManifest(
          JSON.parse(baseRawText),
          `base (${baseRef}) suppression-count.json`,
        );
        errors.push(...baseParsed.errors);
        if (actual.total > baseParsed.total) {
          errors.push(
            `Total biome-ignore suppressions increased from ${baseParsed.total} (${baseRef}) to ${actual.total}`,
          );
        }
        for (const [file, count] of Object.entries(actual.files)) {
          const prev = baseParsed.files[file] ?? 0;
          if (count > prev) {
            errors.push(`biome-ignore suppressions increased in ${file}: ${prev} -> ${count}`);
          }
        }
      } catch (err) {
        errors.push(
          `Unable to parse base (${baseRef}) suppression-count.json: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const addedOut = tryGit(rootDir, ['diff', '--name-only', '--diff-filter=A', baseRef, 'HEAD']);
      const untrackedOut = tryGit(rootDir, ['ls-files', '--others', '--exclude-standard']);
      const candidateAdded = new Set([
        ...(addedOut ? addedOut.split(/\r?\n/).filter(Boolean) : []),
        ...(untrackedOut ? untrackedOut.split(/\r?\n/).filter(Boolean) : []),
      ]);
      for (const file of candidateAdded) {
        const relPosix = file.split('\\').join('/');
        if (
          tryGit(rootDir, ['cat-file', '-e', `${baseRef}:${relPosix}`]) === null &&
          (actual.files[relPosix] ?? 0) > 0
        ) {
          errors.push(
            `Newly added file ${relPosix} must contain 0 biome-ignore suppressions (found ${actual.files[relPosix]})`,
          );
        }
      }
    }
    // First-introduction exception (AC-06.5): if base lacks suppression-count.json, JSON + tree consistency suffices.
  }

  return { ok: errors.length === 0, errors, actual };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkBiomeSuppressions();
  if (!result.ok) {
    console.error(`check-biome-suppressions failed with ${result.errors.length} issue(s):`);
    for (const msg of result.errors) {
      console.error(`  - ${msg}`);
    }
    process.exitCode = 1;
  } else {
    console.log(`check-biome-suppressions: OK (total biome-ignore suppressions: ${result.actual.total}).`);
  }
}
