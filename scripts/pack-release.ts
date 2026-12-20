import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const updaterAllowlists = require('../core/updater.js') as {
  readonly MACOS_DESKTOP_FILES: readonly string[];
  readonly WINDOWS_DESKTOP_FILES: readonly string[];
};

const DEFAULT_ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const ALLOWLIST_ROOT_FILES = ['LICENSE', 'README.md', 'README.zh-CN.md', 'CHANGELOG.md'] as const;
const MACOS_DESKTOP_FILES = updaterAllowlists.MACOS_DESKTOP_FILES;
const WINDOWS_DESKTOP_FILES = updaterAllowlists.WINDOWS_DESKTOP_FILES;

const ALLOWED_DIST_EXTS = new Set(['.json', '.css']);
const ALLOWED_RUNTIME_EXTS = new Set(['.css', '.js']);
const OS_METADATA_JUNK_FILES = new Set(['.DS_Store', 'Thumbs.db']);
const SEMVER_RE = /^\d+\.\d+\.\d+([+-][0-9A-Za-z.-]+)?$/;

export interface PackedArchiveEntry {
  readonly name: string;
  readonly archivePath: string;
  readonly checksum: string;
}

function assertNoSymlinksAndCollect(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      throw new Error(`Symlink forbidden in release bundle: ${full}`);
    }
    if (stat.isFile() && OS_METADATA_JUNK_FILES.has(entry)) {
      continue;
    }
    if (stat.isDirectory()) {
      results.push(...assertNoSymlinksAndCollect(full));
    } else if (stat.isFile()) {
      results.push(full);
    } else {
      throw new Error(`Unsupported non-regular file in release bundle: ${full}`);
    }
  }
  return results;
}

function validateDistRelativePath(relPosix: string): void {
  const base = basename(relPosix);
  if (base.startsWith('.')) {
    throw new Error(`Hidden dotfile forbidden in dist/: ${relPosix}`);
  }
  if (relPosix.startsWith('runtime/')) {
    const sub = relPosix.slice('runtime/'.length);
    if (!sub || sub.includes('/') || !ALLOWED_RUNTIME_EXTS.has(extname(base))) {
      throw new Error(`Unauthorized runtime file in dist/: ${relPosix}`);
    }
    return;
  }
  if (!ALLOWED_DIST_EXTS.has(extname(base))) {
    throw new Error(`Unauthorized file extension in dist/: ${relPosix}`);
  }
}

function sha256File(path: string): string {
  const data = readFileSync(path);
  return createHash('sha256').update(data).digest('hex');
}

function copyCheckedRelativeFile(rootDir: string, stageDir: string, relPosix: string): void {
  const src = resolve(rootDir, relPosix);
  if (!existsSync(src)) {
    throw new Error(`Missing required release file: ${relPosix}`);
  }
  const stat = lstatSync(src);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Release file must be a regular non-symlink file: ${relPosix}`);
  }
  const dst = resolve(stageDir, relPosix);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { dereference: false });
}

/** 1980-01-01T00:00:00Z, the earliest time an MS-DOS ZIP timestamp can hold. */
const ZIP_MIN_EPOCH = 315532800;
/** 2107-12-31T23:59:58Z, the latest time an MS-DOS ZIP timestamp can hold. */
const ZIP_MAX_EPOCH = 4354819198;

/**
 * Archive timestamp in seconds: SOURCE_DATE_EPOCH when it is a non-negative integer,
 * otherwise the HEAD commit time. Clamped to the MS-DOS date range that ZIP stores.
 */
export function resolveSourceDateEpoch(rootDir = DEFAULT_ROOT_DIR): number {
  const raw = process.env.SOURCE_DATE_EPOCH;
  let epoch: number | undefined;
  if (raw !== undefined && raw !== '') {
    if (/^\d+$/.test(raw)) {
      epoch = Number(raw);
    } else {
      console.warn(`Ignoring invalid SOURCE_DATE_EPOCH=${JSON.stringify(raw)}; using the HEAD commit time.`);
    }
  }
  if (epoch === undefined) {
    let output: string;
    try {
      output = execFileSync('git', ['log', '-1', '--format=%ct'], {
        cwd: rootDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err: unknown) {
      const error = err as NodeJS.ErrnoException & { stderr?: string | Buffer };
      if (error.code === 'ENOENT') {
        throw new Error(
          'Cannot determine SOURCE_DATE_EPOCH: git is not on PATH. Install git or set SOURCE_DATE_EPOCH.',
        );
      }
      const detail = String(error.stderr ?? error.message).trim();
      throw new Error(
        `Cannot determine SOURCE_DATE_EPOCH from "git log" in ${rootDir}: ${detail}. Set SOURCE_DATE_EPOCH.`,
      );
    }
    const trimmed = output.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new Error(
        `Cannot determine SOURCE_DATE_EPOCH: "git log" printed ${JSON.stringify(trimmed)}. Set SOURCE_DATE_EPOCH.`,
      );
    }
    epoch = Number(trimmed);
  }
  return Math.min(Math.max(epoch, ZIP_MIN_EPOCH), ZIP_MAX_EPOCH);
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isExecutableScript(relPosix: string): boolean {
  return relPosix.endsWith('.sh') || relPosix.endsWith('.command');
}

/**
 * Gives every staged entry a fixed mode and mtime, and returns the staged files as sorted
 * POSIX paths relative to stageDir. Directories and scripts get 0755, other files 0644.
 */
function normalizeStage(stageDir: string, epoch: number, prefix = ''): string[] {
  const files: string[] = [];
  const names = readdirSync(stageDir).sort(compareCodeUnits);
  for (const name of names) {
    const full = resolve(stageDir, name);
    const rel = `${prefix}${name}`;
    const stat = lstatSync(full);
    if (stat.isDirectory()) {
      files.push(...normalizeStage(full, epoch, `${rel}/`));
      chmodSync(full, 0o755);
    } else if (stat.isFile()) {
      chmodSync(full, isExecutableScript(rel) ? 0o755 : 0o644);
      files.push(rel);
    } else {
      throw new Error(`Unsupported staged entry in release bundle: ${full}`);
    }
    utimesSync(full, epoch, epoch);
  }
  return files.sort(compareCodeUnits);
}

function createArchive(
  stageDir: string,
  archiveBaseName: string,
  releaseDir: string,
  options: { flattenRoot: boolean; epoch: number },
): PackedArchiveEntry {
  const zipName = `${archiveBaseName}.zip`;
  const zipPath = resolve(releaseDir, zipName);
  const packCwd = options.flattenRoot ? stageDir : releaseDir;
  const prefix = options.flattenRoot ? '' : `${archiveBaseName}/`;
  const entries = normalizeStage(stageDir, options.epoch).map((rel) => `${prefix}${rel}`);
  rmSync(zipPath, { force: true });

  try {
    // -X: no uid/gid or extended-timestamp extra fields. -D: no directory entries.
    // -@: take the sorted file list from stdin, so the entry order is fixed.
    // TZ=UTC: the MS-DOS timestamp is written in local time, so pin the zone.
    // LC_ALL=C.UTF-8 on Linux: Info-ZIP reads the locale to decide whether names are UTF-8.
    execFileSync('zip', ['-X', '-D', '-q', zipPath, '-@'], {
      cwd: packCwd,
      input: `${entries.join('\n')}\n`,
      env: { ...process.env, TZ: 'UTC', ...(process.platform === 'linux' ? { LC_ALL: 'C.UTF-8' } : {}) },
      stdio: ['pipe', 'inherit', 'inherit'],
    });
  } catch (err: unknown) {
    rmSync(zipPath, { force: true });
    if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      throw new Error(
        'The "zip" command was not found on PATH. Install zip (for example "apt-get install zip" or "brew install zip") and run pnpm pack:release again.',
      );
    }
    throw err;
  }
  markUtf8EntryNames(zipPath);

  return {
    name: zipName,
    archivePath: zipPath,
    checksum: sha256File(zipPath),
  };
}

/**
 * Sets the "language encoding" flag (general purpose bit 11) on entries with non-ASCII UTF-8
 * names. Windows Expand-Archive decodes unflagged names in the OEM code page, and some zip
 * builds (Apple's) never set the flag. The flag is outside the CRC, so only headers change.
 */
function markUtf8EntryNames(zipPath: string): void {
  const buf = readFileSync(zipPath);
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error(`No end of central directory record in ${zipPath}`);
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let changed = false;
  let offset = buf.readUInt32LE(eocd + 16);
  for (let remaining = buf.readUInt16LE(eocd + 10); remaining > 0; remaining--) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(`Bad central directory header at ${offset} in ${zipPath}`);
    }
    const nameLength = buf.readUInt16LE(offset + 28);
    const name = buf.subarray(offset + 46, offset + 46 + nameLength);
    if (name.some((byte) => byte >= 0x80)) {
      utf8.decode(name); // throws on names that are not valid UTF-8
      const localOffset = buf.readUInt32LE(offset + 42);
      if (buf.readUInt32LE(localOffset) !== 0x04034b50) {
        throw new Error(`Bad local file header at ${localOffset} in ${zipPath}`);
      }
      buf.writeUInt16LE(buf.readUInt16LE(offset + 8) | 0x0800, offset + 8);
      buf.writeUInt16LE(buf.readUInt16LE(localOffset + 6) | 0x0800, localOffset + 6);
      changed = true;
    }
    offset += 46 + nameLength + buf.readUInt16LE(offset + 30) + buf.readUInt16LE(offset + 32);
  }
  if (changed) writeFileSync(zipPath, buf);
}

export function packRelease(
  rootDir = DEFAULT_ROOT_DIR,
  releaseDir = resolve(rootDir, 'release'),
): {
  archivePath: string;
  checksumsPath: string;
  checksum: string;
  archives: readonly PackedArchiveEntry[];
} {
  const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')) as {
    version?: unknown;
  };
  if (typeof pkg.version !== 'string' || !SEMVER_RE.test(pkg.version)) {
    throw new Error(`Invalid package.json version: ${String(pkg.version)}`);
  }

  const distDir = resolve(rootDir, 'dist');
  if (!existsSync(distDir)) {
    throw new Error('dist/ does not exist. Run "pnpm build" before packing.');
  }

  const manifestPath = resolve(distDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error('dist/manifest.json is missing. Run "pnpm build" before packing.');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown };
  if (manifest.version !== pkg.version) {
    throw new Error(
      `Stale dist/manifest.json version (${String(manifest.version)}) != package.json (${pkg.version}). Run "pnpm build".`,
    );
  }

  // Validate source dist/ before copying
  for (const file of assertNoSymlinksAndCollect(distDir)) {
    const rel = relative(distDir, file).replace(/\\/g, '/');
    validateDistRelativePath(rel);
  }

  const epoch = resolveSourceDateEpoch(rootDir);
  const bundleName = `antigravity-theme-v${pkg.version}`;
  rmSync(releaseDir, { recursive: true, force: true });
  mkdirSync(releaseDir, { recursive: true });

  // 1. Standard W3C DTCG + CSS Variables Theme Pack (wrapped under bundleName/)
  const standardStageDir = resolve(releaseDir, bundleName);
  mkdirSync(standardStageDir, { recursive: true });
  cpSync(distDir, resolve(standardStageDir, 'dist'), {
    recursive: true,
    dereference: false,
    filter: (src) => lstatSync(src).isSymbolicLink() || !OS_METADATA_JUNK_FILES.has(basename(src)),
  });
  for (const file of ALLOWLIST_ROOT_FILES) {
    copyCheckedRelativeFile(rootDir, standardStageDir, file);
  }
  const allowRootSet = new Set<string>(ALLOWLIST_ROOT_FILES);
  for (const file of assertNoSymlinksAndCollect(standardStageDir)) {
    const rel = relative(standardStageDir, file).replace(/\\/g, '/');
    if (rel.startsWith('dist/')) {
      validateDistRelativePath(rel.slice('dist/'.length));
    } else if (!allowRootSet.has(rel)) {
      throw new Error(`Unauthorized root file in staged bundle: ${rel}`);
    }
  }
  const standardEntry = createArchive(standardStageDir, bundleName, releaseDir, { flattenRoot: false, epoch });
  rmSync(standardStageDir, { recursive: true, force: true });

  // 2. macOS Desktop Installer & Auto-Heal Bundle (flattened root with manifest.json at top level)
  const macStageDir = resolve(releaseDir, `.stage-${bundleName}-macos`);
  mkdirSync(macStageDir, { recursive: true });
  for (const file of MACOS_DESKTOP_FILES) {
    copyCheckedRelativeFile(rootDir, macStageDir, file);
  }
  const macAllowSet = new Set<string>(MACOS_DESKTOP_FILES);
  for (const file of assertNoSymlinksAndCollect(macStageDir)) {
    const rel = relative(macStageDir, file).replace(/\\/g, '/');
    if (basename(file).startsWith('.') || !macAllowSet.has(rel)) {
      throw new Error(`Unauthorized file in macOS staged bundle: ${rel}`);
    }
  }
  const macEntry = createArchive(macStageDir, `${bundleName}-macos`, releaseDir, { flattenRoot: true, epoch });
  rmSync(macStageDir, { recursive: true, force: true });

  // 3. Windows Desktop Installer & Auto-Heal Bundle (flattened root with manifest.json at top level)
  const winStageDir = resolve(releaseDir, `.stage-${bundleName}-windows`);
  mkdirSync(winStageDir, { recursive: true });
  for (const file of WINDOWS_DESKTOP_FILES) {
    copyCheckedRelativeFile(rootDir, winStageDir, file);
  }
  const winAllowSet = new Set<string>(WINDOWS_DESKTOP_FILES);
  for (const file of assertNoSymlinksAndCollect(winStageDir)) {
    const rel = relative(winStageDir, file).replace(/\\/g, '/');
    if (basename(file).startsWith('.') || !winAllowSet.has(rel)) {
      throw new Error(`Unauthorized file in Windows staged bundle: ${rel}`);
    }
  }
  const winEntry = createArchive(winStageDir, `${bundleName}-windows`, releaseDir, { flattenRoot: true, epoch });
  rmSync(winStageDir, { recursive: true, force: true });

  const archives = [standardEntry, macEntry, winEntry] as const;
  const checksumsPath = resolve(releaseDir, 'SHA256SUMS.txt');
  writeFileSync(checksumsPath, `${archives.map((entry) => `${entry.checksum}  ${entry.name}`).join('\n')}\n`, 'utf8');

  for (const entry of archives) {
    console.log(`Packed ${entry.name} (${entry.checksum})`);
  }

  return {
    archivePath: standardEntry.archivePath,
    checksumsPath,
    checksum: standardEntry.checksum,
    archives,
  };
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
  packRelease();
}
