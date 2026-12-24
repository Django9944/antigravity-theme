import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyUpstreamBaselineUpdate,
  diffUpstreamState,
  extractAntigravityAppEntries,
  extractHostCssVariables,
  type UpstreamBaseline,
} from '../scripts/check-upstream-app.js';
import { packRelease, resolveSourceDateEpoch } from '../scripts/pack-release.js';
import { createPreviewServer, parsePort } from '../scripts/serve-preview.js';
import {
  generateReleaseNotes,
  normalizeChangelogPreamble,
  parseChangelogReleases,
  syncReadmeReleaseHistory,
} from '../scripts/sync-release-readme.js';
import { buildAllThemes } from '../src/build.js';
import { blendOver, oklch } from '../src/core/color.js';
import { apcaContrast, wcagContrast, worstCaseGlassContrast } from '../src/core/contrast.js';
import { assertDefined } from './helpers/assert.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Color & Contrast Error Guards', () => {
  it('rejects out-of-range OKLCH inputs and translucent backgrounds', () => {
    expect(() => oklch(Number.NaN, 0.1, 250)).toThrow();
    expect(() => oklch(1.2, 0.1, 250)).toThrow();
    expect(() => oklch(0.5, -0.01, 250)).toThrow();
    expect(() => blendOver('#ffffff80', '#00000080')).toThrow(/opaque background/i);
    expect(() => apcaContrast('#ffffff', '#00000080')).toThrow(/opaque background/i);
    expect(() => wcagContrast('#ffffff', '#00000080')).toThrow(/opaque background/i);
  });

  it('detects polarity zero-crossing in worstCaseGlassContrast', () => {
    const res = worstCaseGlassContrast('#808080', '#80808040');
    expect(res.polarityCrossesZero).toBe(true);
    expect(res.minAbsApca).toBe(0);
    expect(res.minWcag).toBe(1.0);
  });
});

describe('Upstream Antigravity App Parser, Diff & Auto-Baseline Update', () => {
  const baseline: UpstreamBaseline = {
    sourceUrl: 'https://antigravity.google/docs/changelog.md',
    lastSeenHeading: '2026-11-15 — v2.1.0',
    knownHostCssVariables: ['--color-background-primary', '--color-text-primary'],
  };

  it('ignores fenced code blocks containing ## and ### headings', () => {
    const md = [
      '## Antigravity App',
      '### 2026-11-21 — v2.2.0',
      '```markdown',
      '## Fake Section That Must Not Break',
      '### Fake Heading Inside Fence',
      '```',
      '### 2026-11-15 — v2.1.0',
      '## Antigravity CLI',
      '### 2026-11-20 — CLI Only',
    ].join('\n');

    const entries = extractAntigravityAppEntries(md);
    expect(entries).toEqual(['2026-11-21 — v2.2.0', '2026-11-15 — v2.1.0']);

    const report = diffUpstreamState(baseline, entries);
    expect(report.hasChanges).toBe(true);
    expect(report.addedEntries).toEqual(['2026-11-21 — v2.2.0']);
  });

  it('detects newly introduced --color-* host CSS variables and updates baseline deterministically', () => {
    const md = [
      '## Antigravity App',
      '### 2026-11-22 — v2.3.0',
      'Added `--color-ring-accent` and `--color-background-primary`.',
    ].join('\n');

    const entries = extractAntigravityAppEntries(md);
    const hostVars = extractHostCssVariables(md);
    const report = diffUpstreamState(baseline, entries, hostVars, 'online');
    expect(report.hasChanges).toBe(true);
    expect(report.addedEntries).toEqual(['2026-11-22 — v2.3.0']);
    expect(report.addedHostVariables).toEqual(['--color-ring-accent']);

    const updated = applyUpstreamBaselineUpdate(baseline, report);
    expect(updated.lastSeenHeading).toBe('2026-11-22 — v2.3.0');
    expect(updated.knownHostCssVariables).toEqual([
      '--color-background-primary',
      '--color-text-primary',
      '--color-ring-accent',
    ]);
  });
});

describe('Release Notes & README Iteration Sync', () => {
  it('parses CHANGELOG.md releases, synchronizes README.md / README.zh-CN.md, and generates release notes with project description', () => {
    const dir = makeTempDir('agy-readme-sync-');
    for (const file of ['package.json', 'manifest.json', 'CHANGELOG.md', 'README.md', 'README.zh-CN.md']) {
      cpSync(resolve(ROOT_DIR, file), resolve(dir, file));
    }

    const pkg = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')) as { version: string };
    const currentVer = pkg.version;
    const currentTag = `v${currentVer}`;

    const releases = parseChangelogReleases(readFileSync(resolve(dir, 'CHANGELOG.md'), 'utf8'));
    expect(releases.length).toBeGreaterThanOrEqual(2);
    expect(releases[0]?.version).toBe(currentVer);
    expect(releases.some((r) => r.version === '0.1.0')).toBe(true);
    expect(releases[0]?.bullets.length).toBeGreaterThan(0);

    const syncRes = syncReadmeReleaseHistory(dir);
    expect(syncRes.version).toBe(currentVer);
    expect(syncRes.releaseCount).toBe(releases.length);

    const enReadme = readFileSync(resolve(dir, 'README.md'), 'utf8');
    const zhReadme = readFileSync(resolve(dir, 'README.zh-CN.md'), 'utf8');
    expect(enReadme).toContain(
      `### [${currentTag}](https://github.com/Django9944/antigravity-theme/releases/tag/${currentTag}) (Latest Release)`,
    );
    expect(zhReadme).toContain(
      `### [${currentTag}](https://github.com/Django9944/antigravity-theme/releases/tag/${currentTag}) （当前最新版本 / Latest）`,
    );
    expect(enReadme).toContain(`antigravity-theme-${currentTag}-macos.zip`);
    expect(zhReadme).toContain(`antigravity-theme-${currentTag}-windows.zip`);
    expect(zhReadme).toContain('7 大主题色系 × Dark / Light');

    const notes = generateReleaseNotes(dir, currentVer);
    expect(notes).toContain('## Project Overview');
    expect(notes).toContain('OKLCH matte & aurora glass theme system');
    expect(notes).toContain('zero-resign ASAR Hook `v4`');
    expect(notes).toContain(`## What's Changed in \`${currentTag}\` (Iteration Notes)`);
    expect(notes).toContain(`antigravity-theme-${currentTag}.zip`);
    expect(notes).toContain(`antigravity-theme-${currentTag}-macos.zip`);
    expect(notes).toContain(`antigravity-theme-${currentTag}-windows.zip`);
    expect(notes).toContain('SHA256SUMS.txt');

    const rootChangelog = readFileSync(resolve(ROOT_DIR, 'CHANGELOG.md'), 'utf8');
    const firstHeadingIdx = rootChangelog.search(/^##\s+/m);
    const preambleIdx = rootChangelog.indexOf('All notable changes to');
    expect(firstHeadingIdx).toBeGreaterThan(-1);
    expect(preambleIdx).toBeGreaterThan(-1);
    expect(preambleIdx).toBeLessThan(firstHeadingIdx);
  });

  it('restores displaced CHANGELOG.md preamble above Changesets-prepended releases idempotently', () => {
    const dir = makeTempDir('agy-changelog-normalize-');
    for (const file of ['package.json', 'manifest.json', 'README.md', 'README.zh-CN.md']) {
      cpSync(resolve(ROOT_DIR, file), resolve(dir, file));
    }

    const originalChangelog = readFileSync(resolve(ROOT_DIR, 'CHANGELOG.md'), 'utf8');
    const mutatedChangelog = originalChangelog
      .replace(
        'All notable changes to `@django9944/antigravity-theme` will be documented in this file.\nThis project adheres to [Semantic Versioning](https://semver.org/) and is managed with [Changesets](https://github.com/changesets/changesets).\n\n',
        '',
      )
      .replace(
        '# Changelog\n\n',
        '# Changelog\n\n## 0.2.5\n\n### Patch Changes\n\n- Automated patch release: example fix (`abc1234`)\n\nAll notable changes to `@django9944/antigravity-theme` will be documented in this file.\nThis project adheres to [Semantic Versioning](https://semver.org/) and is managed with [Changesets](https://github.com/changesets/changesets).\n\n',
      );
    writeFileSync(resolve(dir, 'CHANGELOG.md'), mutatedChangelog, 'utf8');

    const firstSync = syncReadmeReleaseHistory(dir);
    expect(firstSync.releaseCount).toBeGreaterThanOrEqual(3);

    const normalizedChangelog = readFileSync(resolve(dir, 'CHANGELOG.md'), 'utf8');
    const firstHeadingIdx = normalizedChangelog.search(/^##\s+/m);
    const preambleIdx = normalizedChangelog.indexOf('All notable changes to');
    expect(firstHeadingIdx).toBeGreaterThan(-1);
    expect(preambleIdx).toBeGreaterThan(-1);
    expect(preambleIdx).toBeLessThan(firstHeadingIdx);

    const parsed = parseChangelogReleases(normalizeChangelogPreamble(mutatedChangelog));
    expect(parsed[0]?.version).toBe('0.2.5');
    expect(parsed[0]?.body).not.toContain('All notable changes to');

    const snapshotChangelog = normalizedChangelog;
    const snapshotEn = readFileSync(resolve(dir, 'README.md'), 'utf8');
    const snapshotZh = readFileSync(resolve(dir, 'README.zh-CN.md'), 'utf8');

    syncReadmeReleaseHistory(dir);
    expect(readFileSync(resolve(dir, 'CHANGELOG.md'), 'utf8')).toBe(snapshotChangelog);
    expect(readFileSync(resolve(dir, 'README.md'), 'utf8')).toBe(snapshotEn);
    expect(readFileSync(resolve(dir, 'README.zh-CN.md'), 'utf8')).toBe(snapshotZh);
  });

  it('sanitizes HTML comments in release history/notes, enforces a single marker pair, and fails on unknown targetVersion (Task 35)', () => {
    const dir = makeTempDir('agy-readme-sanitize-');
    for (const file of ['package.json', 'manifest.json', 'README.md', 'README.zh-CN.md']) {
      cpSync(resolve(ROOT_DIR, file), resolve(dir, file));
    }
    writeFileSync(
      resolve(dir, 'CHANGELOG.md'),
      [
        '# Changelog',
        '',
        '## 0.2.8',
        '',
        '### Patch Changes',
        '',
        '- Automated patch release: fix marker <!-- RELEASE_HISTORY:END --> bypass <!-- note --> (`abc1234`)',
        '',
      ].join('\n'),
      'utf8',
    );

    syncReadmeReleaseHistory(dir);
    for (const readmeName of ['README.md', 'README.zh-CN.md']) {
      const content = readFileSync(resolve(dir, readmeName), 'utf8');
      expect(content.match(/<!--\s*RELEASE_HISTORY:START\s*-->/g)).toHaveLength(1);
      expect(content.match(/<!--\s*RELEASE_HISTORY:END\s*-->/g)).toHaveLength(1);
      expect(content).not.toContain('<!-- note -->');
      expect(content).toContain('fix marker');
    }

    const notes = generateReleaseNotes(dir, '0.2.8');
    expect(notes).not.toContain('RELEASE_HISTORY:END');
    expect(notes).not.toContain('<!--');
    expect(notes).not.toContain('-->');

    expect(() => generateReleaseNotes(dir, '9.9.9')).toThrow(/9\.9\.9/);

    const dupEnDir = makeTempDir('agy-readme-dup-');
    cpSync(dir, dupEnDir, { recursive: true });
    const dupReadme = readFileSync(resolve(dupEnDir, 'README.md'), 'utf8').replace(
      '<!-- RELEASE_HISTORY:END -->',
      '<!-- RELEASE_HISTORY:END -->\n<!-- RELEASE_HISTORY:END -->',
    );
    writeFileSync(resolve(dupEnDir, 'README.md'), dupReadme, 'utf8');
    expect(() => syncReadmeReleaseHistory(dupEnDir)).toThrow(/marker/i);
  });
});

interface PrepareAutoPatchModule {
  isReleasableCommit(
    subject: string,
    files: string[],
    options?: { packageJsonDiff?: { before: string; after: string } },
  ): boolean;
  createPatchChangesetContent(packageName: string, commits: Array<{ shortSha: string; subject: string }>): string;
  collectPendingPatchInfo(rootDir?: string): {
    shouldRelease: boolean;
    reason: string;
    commits: Array<{ sha: string; shortSha: string; subject: string; files: string[] }>;
  };
}

const PREPARE_AUTO_PATCH_SCRIPT = resolve(ROOT_DIR, 'scripts/prepare-auto-patch-changeset.mjs');

async function loadPrepareAutoPatch(): Promise<PrepareAutoPatchModule> {
  return (await import(pathToFileURL(PREPARE_AUTO_PATCH_SCRIPT).href)) as PrepareAutoPatchModule;
}

describe('Auto-Patch Releasable Scope & Package Diff Filtering (Task 35)', () => {
  it('only treats shipped files and exports/files/dependencies package.json changes as releasable', async () => {
    const mod = await loadPrepareAutoPatch();

    expect(mod.isReleasableCommit('refactor(scripts): clean helper', ['scripts/pack-release.ts'])).toBe(false);
    expect(mod.isReleasableCommit('style(preview): tweak grid', ['preview/app.js'])).toBe(false);
    expect(mod.isReleasableCommit('refactor(src): helper only', ['src/core/color.ts'])).toBe(false);
    expect(mod.isReleasableCommit('fix(runtime): shipped css', ['dist/runtime/current.css'])).toBe(true);
    expect(mod.isReleasableCommit('fix(core): atomic manifest', ['core/updater.js'])).toBe(true);
    expect(mod.isReleasableCommit('feat(installer): add engine-files manifest', ['engine-files.json'])).toBe(true);
    expect(mod.isReleasableCommit('fix(installer): fix macOS lib helper', ['lib/i18n.sh'])).toBe(true);
    expect(mod.isReleasableCommit('fix(installer): fix macOS i18n copy', ['i18n/en.sh'])).toBe(true);
    expect(mod.isReleasableCommit('fix(installer): fix Windows lib helper', ['lib/i18n.ps1'])).toBe(true);
    expect(mod.isReleasableCommit('fix(installer): fix Windows i18n copy', ['i18n/en.ps1'])).toBe(true);

    const basePkg = JSON.stringify({
      name: '@django9944/antigravity-theme',
      version: '0.2.8',
      exports: { './manifest.json': './dist/manifest.json' },
      files: ['dist'],
      dependencies: {},
      devDependencies: { typescript: '^7.0.2' },
    });
    const devDepBumpPkg = JSON.stringify({
      name: '@django9944/antigravity-theme',
      version: '0.2.8',
      exports: { './manifest.json': './dist/manifest.json' },
      files: ['dist'],
      dependencies: {},
      devDependencies: { typescript: '^7.0.3' },
    });
    const prodDepBumpPkg = JSON.stringify({
      name: '@django9944/antigravity-theme',
      version: '0.2.8',
      exports: { './manifest.json': './dist/manifest.json' },
      files: ['dist'],
      dependencies: { foo: '^1.0.0' },
      devDependencies: { typescript: '^7.0.2' },
    });

    expect(
      mod.isReleasableCommit('chore(deps): bump devDep', ['package.json'], {
        packageJsonDiff: { before: basePkg, after: devDepBumpPkg },
      }),
    ).toBe(false);
    expect(
      mod.isReleasableCommit('feat(pkg): add runtime dependency', ['package.json'], {
        packageJsonDiff: { before: basePkg, after: prodDepBumpPkg },
      }),
    ).toBe(true);

    const cs = mod.createPatchChangesetContent('@django9944/antigravity-theme', [
      { shortSha: 'abc1234', subject: 'fix: test <!-- RELEASE_HISTORY:END --> injection' },
    ]);
    expect(cs).not.toContain('<!--');
    expect(cs).not.toContain('RELEASE_HISTORY:END');

    // End-to-end git history check via collectPendingPatchInfo
    const repoDir = makeTempDir('agy-auto-patch-git-');
    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', ...args], {
        cwd: repoDir,
        encoding: 'utf8',
      }).trim();
    git('init');
    git('config', 'user.name', 'Test User');
    git('config', 'user.email', 'test@example.com');
    mkdirSync(join(repoDir, 'scripts'), { recursive: true });
    writeFileSync(join(repoDir, 'package.json'), basePkg, 'utf8');
    writeFileSync(join(repoDir, 'scripts', 'helper.mjs'), '// v1\n', 'utf8');
    git('add', '.');
    git('commit', '-m', 'chore(release): v0.2.8');
    git('tag', '-m', 'v0.2.8', 'v0.2.8');

    writeFileSync(join(repoDir, 'package.json'), devDepBumpPkg, 'utf8');
    writeFileSync(join(repoDir, 'scripts', 'helper.mjs'), '// v2\n', 'utf8');
    git('add', '.');
    git('commit', '-m', 'build(deps): update devDependency and script');

    const skipRes = mod.collectPendingPatchInfo(repoDir);
    expect(skipRes.shouldRelease).toBe(false);
    expect(skipRes.reason).toBe('no_releasable_commits');

    const exportsPkg = JSON.stringify({
      ...JSON.parse(devDepBumpPkg),
      exports: { './manifest.json': './dist/manifest.json', './extra/*': './dist/extra/*' },
    });
    writeFileSync(join(repoDir, 'package.json'), exportsPkg, 'utf8');
    git('add', 'package.json');
    git('commit', '-m', 'feat(pkg): add new package export');

    const releaseRes = mod.collectPendingPatchInfo(repoDir);
    expect(releaseRes.shouldRelease).toBe(true);
    expect(releaseRes.commits.map((c) => c.subject)).toEqual(['feat(pkg): add new package export']);
  });
});

const ZIP_AVAILABLE = !spawnSync('zip', ['-v'], { stdio: 'ignore' }).error;
/** 2026-01-01T00:00:00Z: an even second, so the 2-second MS-DOS clock in ZIP stores it exactly. */
const FIXED_SOURCE_DATE_EPOCH = 1767225600;
const ENGINE_FILES_MANIFEST = JSON.parse(readFileSync(resolve(ROOT_DIR, 'engine-files.json'), 'utf8')) as {
  entries: Array<{ path: string; role: string; platform: string }>;
};
const MACOS_ARCHIVE_ENTRIES = ENGINE_FILES_MANIFEST.entries
  .filter((entry) => entry.platform === 'all' || entry.platform === 'macos')
  .map((entry) => entry.path);
const WINDOWS_ARCHIVE_ENTRIES = ENGINE_FILES_MANIFEST.entries
  .filter((entry) => entry.platform === 'all' || entry.platform === 'windows')
  .map((entry) => entry.path);

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function listFilesPosix(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isFile() && (entry.name === '.DS_Store' || entry.name === 'Thumbs.db')) {
      return [];
    }
    return entry.isDirectory()
      ? listFilesPosix(join(dir, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`];
  });
}

interface ZipCentralEntry {
  readonly name: string;
  readonly flags: number;
  readonly dosDate: number;
  readonly dosTime: number;
  readonly extraLength: number;
  readonly mode: number;
}

/** Reads the ZIP central directory directly, so the checks do not depend on the local unzip build. */
function readZipEntries(zipPath: string): ZipCentralEntry[] {
  const buf = readFileSync(zipPath);
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error(`No end of central directory record in ${zipPath}`);
  const entries: ZipCentralEntry[] = [];
  let offset = buf.readUInt32LE(eocd + 16);
  for (let remaining = buf.readUInt16LE(eocd + 10); remaining > 0; remaining--) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(`Bad central directory header at ${offset} in ${zipPath}`);
    }
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    entries.push({
      name: buf.toString('utf8', offset + 46, offset + 46 + nameLength),
      flags: buf.readUInt16LE(offset + 8),
      dosTime: buf.readUInt16LE(offset + 12),
      dosDate: buf.readUInt16LE(offset + 14),
      extraLength,
      mode: buf.readUInt32LE(offset + 38) >>> 16,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function toDosDateTime(epochSeconds: number): { dosDate: number; dosTime: number } {
  const d = new Date(epochSeconds * 1000);
  return {
    dosDate: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
    dosTime: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
  };
}

/** Environment for fixture git commands: drops inherited GIT_* variables so they never touch another repo. */
function gitFixtureEnv(commitTime: number): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  return {
    ...inherited,
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_AUTHOR_DATE: `${commitTime} +0000`,
    GIT_COMMITTER_DATE: `${commitTime} +0000`,
  };
}

describe('packRelease Purity & Version Enforcement', () => {
  beforeEach(() => {
    // Staged workspaces are not git checkouts, so pin the archive timestamp explicitly.
    vi.stubEnv('SOURCE_DATE_EPOCH', String(FIXED_SOURCE_DATE_EPOCH));
  });

  function stageValidWorkspace(): string {
    const dir = makeTempDir('agy-pack-');
    cpSync(resolve(ROOT_DIR, 'dist'), resolve(dir, 'dist'), {
      recursive: true,
      filter: (src) => basename(src) !== '.DS_Store' && basename(src) !== 'Thumbs.db',
    });
    cpSync(resolve(ROOT_DIR, 'core'), resolve(dir, 'core'), { recursive: true });
    cpSync(resolve(ROOT_DIR, 'lib'), resolve(dir, 'lib'), { recursive: true });
    cpSync(resolve(ROOT_DIR, 'i18n'), resolve(dir, 'i18n'), { recursive: true });
    for (const file of [
      'package.json',
      'manifest.json',
      'engine-files.json',
      'LICENSE',
      'README.md',
      'README.zh-CN.md',
      'CHANGELOG.md',
      'install.sh',
      'install.command',
      'uninstall.command',
      '检查更新.command',
      'check-update.command',
      'install.ps1',
      'install.bat',
      'uninstall.bat',
      '检查更新.bat',
      'check-update.bat',
    ]) {
      cpSync(resolve(ROOT_DIR, file), resolve(dir, file));
    }
    return dir;
  }

  it('rejects .js in variant dirs, invalid runtime files, dotfiles, and symlinks inside dist/', () => {
    const dir = stageValidWorkspace();
    writeFileSync(resolve(dir, 'dist', 'evil-script'), '#!/bin/sh\n', 'utf8');
    expect(() => packRelease(dir)).toThrow(/Unauthorized file extension/i);

    const dirVariantJs = stageValidWorkspace();
    writeFileSync(resolve(dirVariantJs, 'dist', 'antigravity-dark', 'evil.js'), 'alert(1);\n', 'utf8');
    expect(() => packRelease(dirVariantJs)).toThrow(/Unauthorized file extension/i);

    const dirRuntimeEvil = stageValidWorkspace();
    writeFileSync(resolve(dirRuntimeEvil, 'dist', 'runtime', 'evil.sh'), '#!/bin/sh\n', 'utf8');
    expect(() => packRelease(dirRuntimeEvil)).toThrow(/Unauthorized runtime file/i);

    const dirOsJunk = stageValidWorkspace();
    writeFileSync(resolve(dirOsJunk, 'dist', '.DS_Store'), 'junk', 'utf8');
    writeFileSync(resolve(dirOsJunk, 'dist', 'antigravity-dark', 'Thumbs.db'), 'junk', 'utf8');
    expect(() => packRelease(dirOsJunk)).not.toThrow();

    const dir2 = stageValidWorkspace();
    writeFileSync(resolve(dir2, 'dist', '.env'), 'SECRET=1\n', 'utf8');
    expect(() => packRelease(dir2)).toThrow(/Hidden dotfile forbidden/i);

    const dir3 = stageValidWorkspace();
    mkdirSync(resolve(dir3, 'outside'), { recursive: true });
    writeFileSync(resolve(dir3, 'outside', 'secret.json'), '{}', 'utf8');
    symlinkSync(resolve(dir3, 'outside', 'secret.json'), resolve(dir3, 'dist', 'leak.json'));
    expect(() => packRelease(dir3)).toThrow(/Symlink forbidden/i);
  });

  it('rejects stale dist/manifest.json version mismatch', () => {
    const dir = stageValidWorkspace();
    const pkgPath = resolve(dir, 'package.json');
    const pkg = JSON.parse(`{"name":"@django9944/antigravity-theme","version":"9.9.9"}`) as Record<string, string>;
    writeFileSync(pkgPath, JSON.stringify(pkg), 'utf8');
    expect(() => packRelease(dir)).toThrow(/Stale dist\/manifest\.json version/i);
  });

  it.skipIf(!ZIP_AVAILABLE)('packs standard, macOS, and Windows archives with matching unified SHA256SUMS.txt', () => {
    const dir = stageValidWorkspace();
    const res = packRelease(dir);
    expect(res.archives.length).toBe(3);
    expect(existsSync(res.archivePath)).toBe(true);
    expect(existsSync(res.checksumsPath)).toBe(true);
    expect(res.checksum).toMatch(/^[0-9a-f]{64}$/);

    for (const entry of res.archives) {
      expect(existsSync(entry.archivePath)).toBe(true);
      expect(entry.checksum).toMatch(/^[0-9a-f]{64}$/);
      const stageBase = entry.name.replace(/\.zip$/, '');
      expect(existsSync(resolve(dir, 'release', stageBase))).toBe(false);
      expect(existsSync(resolve(dir, 'release', `.stage-${stageBase}`))).toBe(false);
    }

    const expectedSums = `${res.archives.map((entry) => `${entry.checksum}  ${entry.name}`).join('\n')}\n`;
    expect(readFileSync(res.checksumsPath, 'utf8')).toBe(expectedSums);
    const pkgVer = (JSON.parse(readFileSync(resolve(ROOT_DIR, 'package.json'), 'utf8')) as { version: string }).version;
    const escapedVer = pkgVer.replace(/\./g, '\\.');
    expect(basename(assertDefined(res.archives[0]).archivePath)).toMatch(
      new RegExp(`^antigravity-theme-v${escapedVer}\\.zip$`),
    );
    expect(basename(assertDefined(res.archives[1]).archivePath)).toMatch(
      new RegExp(`^antigravity-theme-v${escapedVer}-macos\\.zip$`),
    );
    expect(basename(assertDefined(res.archives[2]).archivePath)).toMatch(
      new RegExp(`^antigravity-theme-v${escapedVer}-windows\\.zip$`),
    );
  });

  it.skipIf(!ZIP_AVAILABLE)(
    'packs byte-identical ZIP archives twice for one SOURCE_DATE_EPOCH despite different source mtimes and modes',
    () => {
      const dir = stageValidWorkspace();
      const first = packRelease(dir);
      const firstSums = readFileSync(first.checksumsPath, 'utf8');
      const firstListings = first.archives.map((archive) =>
        readZipEntries(archive.archivePath).map((entry) => entry.name),
      );

      // The second run sees newer source mtimes and different source modes.
      const later = Math.floor(Date.now() / 1000) + 3600;
      for (const file of [
        'install.sh',
        '检查更新.command',
        'check-update.command',
        'README.md',
        'core/updater.js',
        'dist/runtime/current.js',
        'dist/antigravity-dark/theme.json',
      ]) {
        utimesSync(resolve(dir, file), later, later);
      }
      chmodSync(resolve(dir, 'install.sh'), 0o700);
      chmodSync(resolve(dir, 'README.md'), 0o600);

      const second = packRelease(dir);
      expect(readFileSync(second.checksumsPath, 'utf8')).toBe(firstSums);
      expect(second.archives.map((archive) => readZipEntries(archive.archivePath).map((entry) => entry.name))).toEqual(
        firstListings,
      );

      // Only the three ZIP archives and their checksums: no .tar.gz alternative, no staging leftovers.
      const bundle = basename(second.archivePath, '.zip');
      expect(readdirSync(resolve(dir, 'release')).sort(byCodeUnit)).toEqual(
        ['SHA256SUMS.txt', `${bundle}-macos.zip`, `${bundle}-windows.zip`, `${bundle}.zip`].sort(byCodeUnit),
      );
      expect(
        firstSums
          .trimEnd()
          .split('\n')
          .map((line) => line.split('  ')[1]),
      ).toEqual([`${bundle}.zip`, `${bundle}-macos.zip`, `${bundle}-windows.zip`]);

      // Same files and top-level layout as before; entries sorted, no directory entries,
      // no uid/gid or extended-timestamp extra fields, fixed timestamps and modes.
      const expectedNames = [
        [
          ...listFilesPosix(resolve(dir, 'dist'), 'dist/'),
          'CHANGELOG.md',
          'LICENSE',
          'README.md',
          'README.zh-CN.md',
        ].map((file) => `${bundle}/${file}`),
        MACOS_ARCHIVE_ENTRIES,
        WINDOWS_ARCHIVE_ENTRIES,
      ];
      const { dosDate, dosTime } = toDosDateTime(FIXED_SOURCE_DATE_EPOCH);
      second.archives.forEach((archive, index) => {
        const entries = readZipEntries(archive.archivePath);
        expect(entries.map((entry) => entry.name)).toEqual([...assertDefined(expectedNames[index])].sort(byCodeUnit));
        for (const entry of entries) {
          expect(entry.extraLength, entry.name).toBe(0);
          expect([entry.dosDate, entry.dosTime], entry.name).toEqual([dosDate, dosTime]);
          expect(entry.mode, entry.name).toBe(/\.(sh|command)$/.test(entry.name) ? 0o100755 : 0o100644);
          // Bit 11 marks UTF-8 names; without it Expand-Archive decodes 检查更新.bat in the OEM code page.
          const hasNonAscii = [...entry.name].some((ch) => (ch.codePointAt(0) ?? 0) > 0x7f);
          expect(entry.flags & 0x0800, entry.name).toBe(hasNonAscii ? 0x0800 : 0);
        }
      });
    },
  );

  it('fails with an install hint instead of writing a .tar.gz when zip is unavailable', () => {
    const dir = stageValidWorkspace();
    const binDir = makeTempDir('agy-no-zip-bin-');
    // A tar stand-in, so a tar.gz fallback would succeed if one still existed.
    writeFileSync(join(binDir, 'tar'), '#!/bin/sh\n: > "$2"\n', { mode: 0o755 });
    vi.stubEnv('PATH', binDir);

    expect(() => packRelease(dir)).toThrow(/install .*zip/i);
    expect(readdirSync(resolve(dir, 'release')).filter((name) => /\.(zip|tar\.gz)$/.test(name))).toEqual([]);
  });

  it('takes SOURCE_DATE_EPOCH when it is a non-negative integer, clamped to the ZIP date range', () => {
    const notRepo = makeTempDir('agy-epoch-env-');
    for (const [raw, expected] of [
      ['1767225600', 1767225600],
      ['0', 315532800],
      ['315532799', 315532800],
      ['99999999999', 4354819198],
    ] as const) {
      vi.stubEnv('SOURCE_DATE_EPOCH', raw);
      expect(resolveSourceDateEpoch(notRepo), raw).toBe(expected);
    }
  });

  it('defaults to the HEAD commit time and fails clearly when git cannot provide it', () => {
    const repo = makeTempDir('agy-epoch-git-');
    const fixtureEnv = gitFixtureEnv(1700000123);
    execFileSync('git', ['init', '-q'], { cwd: repo, env: fixtureEnv });
    execFileSync(
      'git',
      ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '--no-verify', '-m', 'fixture'],
      { cwd: repo, env: fixtureEnv },
    );
    vi.stubEnv('GIT_DIR', undefined);
    vi.stubEnv('GIT_WORK_TREE', undefined);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const raw of [undefined, '', '-1', '1.5', 'later']) {
      vi.stubEnv('SOURCE_DATE_EPOCH', raw);
      expect(resolveSourceDateEpoch(repo), String(raw)).toBe(1700000123);
    }
    expect(warn).toHaveBeenCalledTimes(3);

    vi.stubEnv('SOURCE_DATE_EPOCH', undefined);
    const notRepo = makeTempDir('agy-epoch-nogit-');
    vi.stubEnv('GIT_CEILING_DIRECTORIES', dirname(notRepo));
    expect(() => resolveSourceDateEpoch(notRepo)).toThrow(/Cannot determine SOURCE_DATE_EPOCH/);

    vi.stubEnv('PATH', makeTempDir('agy-epoch-no-git-bin-'));
    expect(() => resolveSourceDateEpoch(repo)).toThrow(/Cannot determine SOURCE_DATE_EPOCH.*git .*PATH/s);
  });
});

const SIGN_RELEASE_SCRIPT = resolve(ROOT_DIR, 'scripts/sign-release.mjs');

describe('sign-release.mjs Ed25519 checksum signatures', () => {
  function publicKeyEntry(id: string, publicKey: KeyObject): { id: string; algorithm: string; publicKey: string } {
    return {
      id,
      algorithm: 'ed25519',
      publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    };
  }

  function stageSigningFixture(): {
    dir: string;
    sums: string;
    manifest: string;
    privatePem: string;
  } {
    const dir = makeTempDir('agy-sign-');
    const signing = generateKeyPairSync('ed25519');
    const other = generateKeyPairSync('ed25519');
    const sums = join(dir, 'SHA256SUMS.txt');
    writeFileSync(sums, `${'a'.repeat(64)}  antigravity-theme-v9.9.9-macos.zip\n`);
    const manifest = join(dir, 'manifest.json');
    writeFileSync(
      manifest,
      JSON.stringify({
        releaseSigningKeys: [publicKeyEntry('other', other.publicKey), publicKeyEntry('test-key', signing.publicKey)],
      }),
    );
    return {
      dir,
      sums,
      manifest,
      privatePem: signing.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    };
  }

  function runSignRelease(args: string[], env: NodeJS.ProcessEnv = {}) {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'RELEASE_SIGNING_KEY'));
    return spawnSync(process.execPath, [SIGN_RELEASE_SCRIPT, ...args], {
      encoding: 'utf8',
      env: { ...inherited, ...env },
    });
  }

  it('signs SHA256SUMS.txt so the manifest public key verifies it, and rejects a one-byte change', () => {
    const { sums, manifest, privatePem } = stageSigningFixture();
    const signed = runSignRelease(['sign', sums, '--manifest', manifest], { RELEASE_SIGNING_KEY: privatePem });
    expect(signed.status, signed.stderr).toBe(0);
    expect(signed.stdout).toContain('test-key');
    expect(signed.stdout + signed.stderr).not.toContain('PRIVATE KEY');

    const sigText = readFileSync(`${sums}.sig`, 'utf8');
    expect(sigText).toMatch(/^[A-Za-z0-9+/]+={0,2}\n$/);
    expect(Buffer.from(sigText.trim(), 'base64').length).toBe(64);

    const ok = runSignRelease(['verify', sums, '--manifest', manifest]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout.trim()).toBe('OK test-key');

    const tampered = readFileSync(sums);
    tampered[0] = tampered[0] === 0x61 ? 0x62 : 0x61;
    writeFileSync(sums, tampered);
    const bad = runSignRelease(['verify', sums, '--manifest', manifest]);
    expect(bad.status).toBe(4);
    expect(bad.stderr).toMatch(/BAD/);
  });

  it('writes no signature when the signing key is not in releaseSigningKeys', () => {
    const { sums, manifest } = stageSigningFixture();
    const stranger = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const res = runSignRelease(['sign', sums, '--manifest', manifest], { RELEASE_SIGNING_KEY: stranger });
    expect(res.status).toBe(4);
    expect(res.stderr).toMatch(/Self-check failed/);
    expect(existsSync(`${sums}.sig`)).toBe(false);
    expect(readdirSync(dirname(sums)).sort(byCodeUnit)).toEqual(['SHA256SUMS.txt', 'manifest.json']);
  });

  it('fails clearly, without echoing key material, on a missing or malformed key', () => {
    const { sums, manifest } = stageSigningFixture();
    expect(runSignRelease(['sign', sums, '--manifest', manifest]).stderr).toMatch(
      /RELEASE_SIGNING_KEY is empty or not set/,
    );

    const garbage = '-----BEGIN PRIVATE KEY-----\nc2VjcmV0LW1hdGVyaWFs\n-----END PRIVATE KEY-----\n';
    const res = runSignRelease(['sign', sums, '--manifest', manifest], { RELEASE_SIGNING_KEY: garbage });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/not a valid PEM private key/);
    expect(res.stdout + res.stderr).not.toContain('c2VjcmV0LW1hdGVyaWFs');

    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    expect(runSignRelease(['sign', sums, '--manifest', manifest], { RELEASE_SIGNING_KEY: rsa }).stderr).toMatch(
      /not an Ed25519 key/,
    );
    expect(existsSync(`${sums}.sig`)).toBe(false);
  });

  it('rejects malformed signatures and manifests without usable keys', () => {
    const { dir, sums, manifest, privatePem } = stageSigningFixture();
    writeFileSync(`${sums}.sig`, `${Buffer.alloc(63).toString('base64')}\n`);
    expect(runSignRelease(['verify', sums, '--manifest', manifest]).status).toBe(4);
    writeFileSync(`${sums}.sig`, 'not base64!\n');
    expect(runSignRelease(['verify', sums, '--manifest', manifest]).status).toBe(4);
    rmSync(`${sums}.sig`);
    expect(runSignRelease(['verify', sums, '--manifest', manifest]).status).toBe(4);

    for (const [label, body] of [
      ['no keys', {}],
      ['empty keys', { releaseSigningKeys: [] }],
      ['wrong algorithm', { releaseSigningKeys: [{ id: 'x', algorithm: 'rsa', publicKey: 'AAAA' }] }],
      ['not a key', { releaseSigningKeys: [{ id: 'x', algorithm: 'ed25519', publicKey: 'AAAA' }] }],
    ] as const) {
      const badManifest = join(dir, `bad-${label.replace(/ /g, '-')}.json`);
      writeFileSync(badManifest, JSON.stringify(body));
      const res = runSignRelease(['sign', sums, '--manifest', badManifest], { RELEASE_SIGNING_KEY: privatePem });
      expect(res.status, label).toBe(1);
      expect(res.stderr, label).toMatch(/releaseSigningKeys/);
      expect(existsSync(`${sums}.sig`), label).toBe(false);
    }
  });

  it('verifies with the repository manifest keys only (no key in the repo signs for a stranger)', () => {
    const { sums, privatePem } = stageSigningFixture();
    const res = runSignRelease(['sign', sums, '--manifest', resolve(ROOT_DIR, 'manifest.json')], {
      RELEASE_SIGNING_KEY: privatePem,
    });
    expect(res.status).toBe(4);
    expect(existsSync(`${sums}.sig`)).toBe(false);
  });
});

describe('Preview HTTP Server Security & Routing (P2-4)', () => {
  it('validates PORT parsing bounds', () => {
    expect(parsePort(undefined)).toBe(4173);
    expect(parsePort('8080')).toBe(8080);
    expect(() => parsePort('0')).toThrow();
    expect(() => parsePort('70000')).toThrow();
    expect(() => parsePort('abc')).toThrow();
  });

  it('serves /preview/ and /dist/ safely while blocking traversal, dotfiles, symlinks, and non-GET/HEAD', async () => {
    const dir = makeTempDir('agy-preview-srv-');
    mkdirSync(resolve(dir, 'preview'), { recursive: true });
    mkdirSync(resolve(dir, 'dist'), { recursive: true });
    writeFileSync(resolve(dir, 'preview', 'index.html'), '<h1>Preview</h1>', 'utf8');
    writeFileSync(resolve(dir, 'preview', '.secret'), 'top-secret', 'utf8');
    writeFileSync(resolve(dir, 'dist', 'manifest.json'), '{"ok":true}', 'utf8');
    writeFileSync(resolve(dir, 'package.json'), '{"private":true}', 'utf8');

    let symlinkCreated = false;
    try {
      symlinkSync(resolve(dir, 'package.json'), resolve(dir, 'preview', 'evil-link.html'));
      symlinkCreated = true;
    } catch {
      // Skip symlink sub-case on restricted Windows environments
    }

    const server = createPreviewServer(dir);
    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', () => resolveListen());
    });

    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Unexpected server address');
      const base = `http://127.0.0.1:${addr.port}`;

      const rootRedir = await fetch(`${base}/`, { redirect: 'manual' });
      expect(rootRedir.status).toBe(302);
      expect(rootRedir.headers.get('location')).toBe('/preview/');

      const okHtml = await fetch(`${base}/preview/`);
      expect(okHtml.status).toBe(200);
      expect(await okHtml.text()).toContain('Preview');

      const okJson = await fetch(`${base}/dist/manifest.json`);
      expect(okJson.status).toBe(200);
      expect(await okJson.text()).toBe('{"ok":true}');

      const headRes = await fetch(`${base}/preview/index.html`, { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      expect(await headRes.text()).toBe('');

      const postRes = await fetch(`${base}/preview/index.html`, { method: 'POST' });
      expect(postRes.status).toBe(405);

      const badUriRes = await fetch(`${base}/%E0%A4%A`);
      expect(badUriRes.status).toBe(400);

      const nullRes = await fetch(`${base}/preview/bad%00.html`);
      expect(nullRes.status).toBe(400);

      for (const forbidden of ['/package.json', '/../package.json', '/preview/.secret']) {
        const res = await fetch(`${base}${forbidden}`);
        expect(res.status, forbidden).toBe(403);
      }

      if (symlinkCreated) {
        const symRes = await fetch(`${base}/preview/evil-link.html`);
        expect(symRes.status).toBe(403);
      }
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });

  it('prevents protocol-relative open redirects and blocks raw encoded traversal, backslashes, and directory symlinks (Task 36)', async () => {
    const dir = makeTempDir('agy-preview-raw-');
    const outsideDir = join(dir, 'outside');
    mkdirSync(resolve(dir, 'preview', 'sub'), { recursive: true });
    mkdirSync(resolve(dir, 'dist'), { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(resolve(dir, 'preview', 'index.html'), '<h1>Preview</h1>', 'utf8');
    writeFileSync(resolve(dir, 'preview', 'sub', 'file.txt'), 'ok', 'utf8');
    writeFileSync(resolve(dir, 'dist', 'index.html'), '<h1>Dist</h1>', 'utf8');
    writeFileSync(resolve(dir, 'package.json'), '{"private":true}', 'utf8');
    writeFileSync(resolve(outsideDir, 'secret.txt'), 'secret', 'utf8');

    let dirSymlinkCreated = false;
    try {
      symlinkSync(outsideDir, resolve(dir, 'preview', 'ext-dir'), 'dir');
      dirSymlinkCreated = true;
    } catch {
      // Skip directory symlink check on restricted Windows environments
    }

    const rawGet = (port: number, rawPath: string): Promise<{ status: number; location?: string; body: string }> =>
      new Promise((resolveReq, rejectReq) => {
        const req = httpRequest({ hostname: '127.0.0.1', port, path: rawPath, method: 'GET' }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            resolveReq({
              status: res.statusCode ?? 0,
              location: typeof res.headers.location === 'string' ? res.headers.location : undefined,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        });
        req.on('error', rejectReq);
        req.end();
      });

    const server = createPreviewServer(dir);
    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', () => resolveListen());
    });

    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Unexpected server address');

      const redirRes = await rawGet(addr.port, '/%2fevil.example.com%2f..%2fdist');
      expect(redirRes.status).toBe(302);
      expect(redirRes.location).toBe('/dist/');
      expect(redirRes.location?.startsWith('//')).toBe(false);

      const encTrav = await rawGet(addr.port, '/preview/..%2fpackage.json');
      expect(encTrav.status).toBe(403);

      const bsTrav = await rawGet(addr.port, '/preview%5c..%5cpackage.json');
      expect(bsTrav.status).toBe(403);

      const bsNested = await rawGet(addr.port, '/preview/sub%5cfile.txt');
      expect(bsNested.status).toBe(403);

      if (dirSymlinkCreated) {
        const dirSymRoot = await rawGet(addr.port, '/preview/ext-dir');
        expect(dirSymRoot.status).toBe(403);
        const dirSymFile = await rawGet(addr.port, '/preview/ext-dir/secret.txt');
        expect(dirSymFile.status).toBe(403);
      }
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});

interface RemoteCommitInfo {
  readonly sha: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly subject: string;
}

interface PushDecision {
  readonly action: 'push' | 'skip';
  readonly reason:
    | 'automation_skip_label'
    | 'stale_workflow_base'
    | 'new_branch'
    | 'unchanged_tree'
    | 'non_bot_commits'
    | 'update_bot_branch';
  readonly nonBotCommits: readonly RemoteCommitInfo[];
  readonly staleWorkflowFiles?: readonly string[];
}

interface BotBranchGuardModule {
  isBotCommit(commit: RemoteCommitInfo): boolean;
  decideBotBranchPush(input: {
    remoteExists: boolean;
    localTree: string;
    remoteTree: string | null;
    remoteCommits: readonly RemoteCommitInfo[];
    prLabels: readonly string[];
    staleWorkflowFiles?: readonly string[];
  }): PushDecision;
  buildForceWithLeaseArgs(branch: string, remoteSha: string | null): string;
  formatBotSkipComment(input: { branch: string; nonBotCommits: readonly RemoteCommitInfo[] }): string;
}

interface AlertIssueSpec {
  readonly title: string;
  readonly body: string;
  readonly marker: string;
  readonly label: string;
}

interface GitHubIssueSummary {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly pull_request?: unknown;
  readonly user?: {
    readonly login?: string;
    readonly type?: string;
  };
}

interface WorkflowFailureAlertModule {
  buildFailureAlertTitle(workflowName: string): string;
  buildFailureAlertIssue(input: {
    workflowName: string;
    runUrl: string;
    runId: string | number;
    refName: string;
    sha: string;
    eventName: string;
    failedJobs: readonly string[];
  }): AlertIssueSpec;
  findExistingAlertIssue(issues: readonly GitHubIssueSummary[], title: string): GitHubIssueSummary | null;
  resolveFailureAlert(params: {
    github: {
      paginate: (fn: unknown, opts: Record<string, unknown>) => Promise<readonly GitHubIssueSummary[]>;
      rest: {
        issues: {
          listForRepo: unknown;
          createComment: (args: {
            owner: string;
            repo: string;
            issue_number: number;
            body: string;
          }) => Promise<unknown>;
          update: (args: {
            owner: string;
            repo: string;
            issue_number: number;
            state: string;
            state_reason: string;
          }) => Promise<unknown>;
        };
      };
    };
    context: {
      repo: { owner: string; repo: string };
      runId: number;
      ref?: string;
    };
    workflowName: string;
  }): Promise<{ action: 'none' | 'closed'; issueNumber: number | null }>;
}

interface ParsedIssueCommand {
  readonly command: 'close';
  readonly stateReason: 'completed' | 'not_planned';
  readonly note: string;
}

interface IssueCommandsModule {
  parseIssueCommand(commentBody: string): ParsedIssueCommand | null;
  isAuthorizedAssociation(authorAssociation: string | undefined | null): boolean;
  handleIssueCommentCommand(params: {
    github: {
      rest: {
        repos: {
          getCollaboratorPermissionLevel: (args: {
            owner: string;
            repo: string;
            username: string;
          }) => Promise<{ data: { permission: string } }>;
        };
        reactions: {
          createForIssueComment: (args: {
            owner: string;
            repo: string;
            comment_id: number;
            content: string;
          }) => Promise<unknown>;
        };
        issues: {
          update: (args: {
            owner: string;
            repo: string;
            issue_number: number;
            state: string;
            state_reason: string;
          }) => Promise<unknown>;
        };
      };
    };
    context: {
      repo: { owner: string; repo: string };
      payload: {
        issue?: { number: number; state: string; pull_request?: unknown };
        comment?: { id?: number; body?: string; author_association?: string };
        sender?: { login?: string; type?: string };
      };
    };
  }): Promise<{
    action: 'ignored' | 'denied' | 'closed';
    reason?: string;
    issueNumber?: number;
    stateReason?: 'completed' | 'not_planned';
  }>;
}

const BOT_GUARD_SCRIPT = resolve(ROOT_DIR, '.github/scripts/bot-branch-guard.mjs');
const FAILURE_ALERT_SCRIPT = resolve(ROOT_DIR, '.github/scripts/workflow-failure-alert.mjs');
const ISSUE_COMMANDS_SCRIPT = resolve(ROOT_DIR, '.github/scripts/issue-commands.mjs');

async function loadBotGuard(): Promise<BotBranchGuardModule> {
  return (await import(pathToFileURL(BOT_GUARD_SCRIPT).href)) as BotBranchGuardModule;
}

async function loadFailureAlert(): Promise<WorkflowFailureAlertModule> {
  return (await import(pathToFileURL(FAILURE_ALERT_SCRIPT).href)) as WorkflowFailureAlertModule;
}

async function loadIssueCommands(): Promise<IssueCommandsModule> {
  return (await import(pathToFileURL(ISSUE_COMMANDS_SCRIPT).href)) as IssueCommandsModule;
}

describe('CI Automation Bot Branch Guard & Failure Alerts', () => {
  it('skips pushing when automation:skip label is present, remote tree matches, or non-bot commits exist', async () => {
    const guard = await loadBotGuard();

    expect(
      guard.decideBotBranchPush({
        remoteExists: false,
        localTree: 'treeA',
        remoteTree: null,
        remoteCommits: [],
        prLabels: ['upstream-sync', 'automation:skip'],
      }),
    ).toEqual({
      action: 'skip',
      reason: 'automation_skip_label',
      nonBotCommits: [],
    });

    expect(
      guard.decideBotBranchPush({
        remoteExists: false,
        localTree: 'treeA',
        remoteTree: null,
        remoteCommits: [],
        prLabels: [],
        staleWorkflowFiles: ['.github/workflows/antigravity-watch.yml'],
      }),
    ).toEqual({
      action: 'skip',
      reason: 'stale_workflow_base',
      nonBotCommits: [],
      staleWorkflowFiles: ['.github/workflows/antigravity-watch.yml'],
    });

    expect(
      guard.decideBotBranchPush({
        remoteExists: false,
        localTree: 'treeA',
        remoteTree: null,
        remoteCommits: [],
        prLabels: [],
      }),
    ).toEqual({
      action: 'push',
      reason: 'new_branch',
      nonBotCommits: [],
    });

    expect(
      guard.decideBotBranchPush({
        remoteExists: true,
        localTree: 'treeA',
        remoteTree: 'treeA',
        remoteCommits: [
          {
            sha: '1111111111111111111111111111111111111111',
            authorName: 'github-actions[bot]',
            authorEmail: '41898282+github-actions[bot]@users.noreply.github.com',
            subject: 'chore(host): sync verifiedHostVersion to 2.36.0',
          },
        ],
        prLabels: [],
      }),
    ).toEqual({
      action: 'skip',
      reason: 'unchanged_tree',
      nonBotCommits: [],
    });

    const humanCommit: RemoteCommitInfo = {
      sha: '2222222222222222222222222222222222222222',
      authorName: 'Django9944',
      authorEmail: 'django@example.com',
      subject: 'fix(tokens): map new host CSS var',
    };
    expect(
      guard.decideBotBranchPush({
        remoteExists: true,
        localTree: 'treeB',
        remoteTree: 'treeA',
        remoteCommits: [
          humanCommit,
          {
            sha: '1111111111111111111111111111111111111111',
            authorName: 'github-actions[bot]',
            authorEmail: '41898282+github-actions[bot]@users.noreply.github.com',
            subject: 'chore(upstream): sync baseline',
          },
        ],
        prLabels: [],
      }),
    ).toEqual({
      action: 'skip',
      reason: 'non_bot_commits',
      nonBotCommits: [humanCommit],
    });

    expect(
      guard.decideBotBranchPush({
        remoteExists: true,
        localTree: 'treeB',
        remoteTree: 'treeA',
        remoteCommits: [
          {
            sha: '1111111111111111111111111111111111111111',
            authorName: 'github-actions[bot]',
            authorEmail: '41898282+github-actions[bot]@users.noreply.github.com',
            subject: 'chore(upstream): sync baseline',
          },
        ],
        prLabels: [],
      }),
    ).toEqual({
      action: 'push',
      reason: 'update_bot_branch',
      nonBotCommits: [],
    });

    expect(guard.buildForceWithLeaseArgs('chore/host-version-sync', 'abcdef123456')).toBe(
      '--force-with-lease=refs/heads/chore/host-version-sync:abcdef123456',
    );
    expect(guard.buildForceWithLeaseArgs('chore/host-version-sync', null)).toBe(
      '--force-with-lease=refs/heads/chore/host-version-sync:',
    );

    const comment = guard.formatBotSkipComment({
      branch: 'chore/upstream-antigravity-sync',
      nonBotCommits: [humanCommit],
    });
    expect(comment).toContain('2222222');
    expect(comment).toContain('fix(tokens): map new host CSS var');
    expect(comment).toContain('chore/upstream-antigravity-sync');
  });

  it('guards live git pushes via --force-with-lease, tree equality check, and human commit detection', () => {
    const dir = makeTempDir('agy-bot-guard-');
    const remoteDir = join(dir, 'remote.git');
    const devDir = join(dir, 'dev');
    const botDir = join(dir, 'bot');
    const env = gitFixtureEnv(1767225600);
    const git = (cwd: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}) =>
      execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
        cwd,
        env: { ...env, ...extraEnv },
        encoding: 'utf8',
      }).trim();

    execFileSync('git', ['init', '--bare', '-q', remoteDir], { env });
    execFileSync('git', ['clone', '-q', remoteDir, devDir], { env });
    git(devDir, ['checkout', '-b', 'main']);
    writeFileSync(join(devDir, 'manifest.json'), '{"verifiedHostVersion":"2.36.0"}\n', 'utf8');
    git(devDir, ['add', 'manifest.json']);
    git(devDir, ['commit', '-q', '-m', 'chore: initial main']);
    git(devDir, ['push', '-q', '-u', 'origin', 'main']);
    git(remoteDir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);

    const branch = 'chore/host-version-sync';
    const runGuard = (cwd: string, prLabels: string[] = []) => {
      const res = spawnSync(
        process.execPath,
        [
          BOT_GUARD_SCRIPT,
          '--branch',
          branch,
          '--base-ref',
          'HEAD~1',
          '--remote-url',
          remoteDir,
          '--pr-labels-json',
          JSON.stringify(prLabels),
          '--push',
        ],
        { cwd, env, encoding: 'utf8' },
      );
      expect(res.status, res.stderr).toBe(0);
      return JSON.parse(res.stdout) as PushDecision & {
        readonly remoteExists: boolean;
        readonly remoteSha: string | null;
      };
    };

    // 1. Fresh bot commit pushes to new branch.
    execFileSync('git', ['clone', '-q', '--branch', 'main', remoteDir, botDir], { env });
    writeFileSync(join(botDir, 'manifest.json'), '{"verifiedHostVersion":"2.37.0"}\n', 'utf8');
    git(botDir, ['add', 'manifest.json']);
    git(
      botDir,
      [
        '-c',
        'user.name=github-actions[bot]',
        '-c',
        'user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit',
        '-q',
        '-m',
        'chore(host): sync 2.37.0',
      ],
      {
        GIT_AUTHOR_NAME: 'github-actions[bot]',
        GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
        GIT_COMMITTER_NAME: 'github-actions[bot]',
        GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
      },
    );
    const firstPush = runGuard(botDir);
    expect(firstPush.action).toBe('push');
    expect(firstPush.reason).toBe('new_branch');
    const shaAfterFirst = git(remoteDir, ['rev-parse', `refs/heads/${branch}`]);

    // 2. Identical tree on a subsequent run does not rewrite remote branch SHA.
    const secondRun = runGuard(botDir);
    expect(secondRun.action).toBe('skip');
    expect(secondRun.reason).toBe('unchanged_tree');
    expect(git(remoteDir, ['rev-parse', `refs/heads/${branch}`])).toBe(shaAfterFirst);

    // 3. Updated bot commit with no human commits overwrites bot branch via --force-with-lease.
    writeFileSync(join(botDir, 'manifest.json'), '{"verifiedHostVersion":"2.38.0"}\n', 'utf8');
    git(botDir, ['add', 'manifest.json']);
    git(
      botDir,
      [
        '-c',
        'user.name=github-actions[bot]',
        '-c',
        'user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit',
        '-q',
        '--amend',
        '-m',
        'chore(host): sync 2.38.0',
      ],
      {
        GIT_AUTHOR_NAME: 'github-actions[bot]',
        GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
        GIT_COMMITTER_NAME: 'github-actions[bot]',
        GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
      },
    );
    const botUpdate = runGuard(botDir);
    expect(botUpdate.action).toBe('push');
    expect(botUpdate.reason).toBe('update_bot_branch');
    const shaAfterBotUpdate = git(remoteDir, ['rev-parse', `refs/heads/${branch}`]);
    expect(shaAfterBotUpdate).not.toBe(shaAfterFirst);

    // 4. A human pushes a manual commit onto the bot branch; next bot run refuses to overwrite.
    git(devDir, ['fetch', '-q', 'origin', `${branch}:refs/remotes/origin/${branch}`]);
    git(devDir, ['checkout', '-q', '-b', branch, `origin/${branch}`]);
    writeFileSync(join(devDir, 'manual-fix.txt'), 'human edit\n', 'utf8');
    git(devDir, ['add', 'manual-fix.txt']);
    git(devDir, ['commit', '-q', '-m', 'fix: human follow-up']);
    git(devDir, ['push', '-q', 'origin', branch]);
    const shaWithHuman = git(remoteDir, ['rev-parse', `refs/heads/${branch}`]);

    writeFileSync(join(botDir, 'manifest.json'), '{"verifiedHostVersion":"2.39.0"}\n', 'utf8');
    git(botDir, ['add', 'manifest.json']);
    git(botDir, ['commit', '-q', '--amend', '-m', 'chore(host): sync 2.39.0']);
    const guarded = runGuard(botDir);
    expect(guarded.action).toBe('skip');
    expect(guarded.reason).toBe('non_bot_commits');
    expect(guarded.nonBotCommits[0]?.subject).toBe('fix: human follow-up');
    expect(git(remoteDir, ['rev-parse', `refs/heads/${branch}`])).toBe(shaWithHuman);

    // 5. Stale workflow base: origin/main moved ahead with a workflow edit while botDir is based on an older commit.
    const staleBotDir = join(dir, 'stale-bot');
    const staleBranch = 'chore/host-version-sync-stale';
    execFileSync('git', ['clone', '-q', '--branch', 'main', remoteDir, staleBotDir], { env });
    git(devDir, ['checkout', '-q', 'main']);
    const wfDir = join(devDir, '.github', 'workflows');
    mkdirSync(wfDir, { recursive: true });
    writeFileSync(join(wfDir, 'antigravity-watch.yml'), 'name: Watch v2\n', 'utf8');
    git(devDir, ['add', '.github/workflows/antigravity-watch.yml']);
    git(devDir, ['commit', '-q', '-m', 'ci(watch): update workflow on main']);
    git(devDir, ['push', '-q', 'origin', 'main']);

    writeFileSync(join(staleBotDir, 'manifest.json'), '{"verifiedHostVersion":"2.41.1"}\n', 'utf8');
    git(staleBotDir, ['add', 'manifest.json']);
    git(
      staleBotDir,
      [
        '-c',
        'user.name=github-actions[bot]',
        '-c',
        'user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit',
        '-q',
        '-m',
        'chore(host): sync 2.41.1 from stale base',
      ],
      {
        GIT_AUTHOR_NAME: 'github-actions[bot]',
        GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
        GIT_COMMITTER_NAME: 'github-actions[bot]',
        GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
      },
    );
    const staleRes = spawnSync(
      process.execPath,
      [
        BOT_GUARD_SCRIPT,
        '--branch',
        staleBranch,
        '--base-ref',
        'HEAD~1',
        '--default-branch',
        'main',
        '--remote-url',
        remoteDir,
        '--push',
      ],
      { cwd: staleBotDir, env, encoding: 'utf8' },
    );
    expect(staleRes.status, staleRes.stderr).toBe(0);
    const staleDecision = JSON.parse(staleRes.stdout) as PushDecision;
    expect(staleDecision.action).toBe('skip');
    expect(staleDecision.reason).toBe('stale_workflow_base');
    expect(staleDecision.staleWorkflowFiles).toEqual(['.github/workflows/antigravity-watch.yml']);
    expect(git(remoteDir, ['ls-remote', '--heads', remoteDir, `refs/heads/${staleBranch}`])).toBe('');
  });

  it('upserts automated bot PRs with default-branch=main guard, deduplicated skip comments, labels, and fallback dispatches (OPT-28)', async () => {
    const mod = (await import(pathToFileURL(resolve(ROOT_DIR, '.github/scripts/upsert-bot-pr.mjs')).href)) as {
      upsertBotPullRequest: (opts: Record<string, unknown>) => Promise<{
        pushAction: string;
        pushReason: string;
        prNumber: string;
        prUrl: string;
      }>;
    };

    const guardCalls: Array<Record<string, unknown>> = [];
    const comments: string[] = [];
    const addedLabels: Array<{ issue_number: number; labels: string[] }> = [];
    const dispatches: Array<{ workflow_id: string; ref: string; inputs?: Record<string, string> }> = [];
    const outputs: Record<string, string> = {};
    let openPrs: Array<{ number: number; html_url: string; labels: Array<{ name: string }> }> = [];

    const github = {
      rest: {
        pulls: {
          list: async () => ({ data: openPrs }),
          create: async ({ title, head }: { title: string; head: string }) => {
            const created = { number: 101, html_url: `https://example.test/pull/101#${head}:${title}`, labels: [] };
            openPrs = [created];
            return { data: created };
          },
          update: async ({ pull_number, title }: { pull_number: number; title: string }) => ({
            data: { number: pull_number, html_url: `https://example.test/pull/${pull_number}#${title}` },
          }),
        },
        issues: {
          listComments: async () => ({ data: comments.map((body) => ({ body })) }),
          createComment: async ({ body }: { body: string }) => {
            comments.push(body);
            return {};
          },
          addLabels: async (arg: { issue_number: number; labels: string[] }) => {
            addedLabels.push(arg);
            return {};
          },
        },
        actions: {
          createWorkflowDispatch: async (arg: {
            workflow_id: string;
            ref: string;
            inputs?: Record<string, string>;
          }) => {
            dispatches.push(arg);
            return {};
          },
        },
      },
    };
    const context = { repo: { owner: 'Django9944', repo: 'antigravity-theme' } };
    const core = {
      setOutput: (k: string, v: string) => {
        outputs[k] = v;
      },
      warning: vi.fn(),
    };

    // 1. Fresh branch push without AUTO_PR_TOKEN creates PR, adds labels, and dispatches ci + pr-title
    const res1 = await mod.upsertBotPullRequest({
      github,
      context,
      core,
      branch: 'chore/upstream-antigravity-sync',
      hasAutoPrToken: false,
      title: 'chore(upstream): sync baseline',
      body: 'Body v1',
      labels: ['upstream-sync'],
      runGuard: (opts: Record<string, unknown>) => {
        guardCalls.push(opts);
        return { action: 'push', reason: 'new_branch', nonBotCommits: [] };
      },
    });
    expect(guardCalls[0]?.defaultBranch).toBe('main');
    expect(res1).toEqual({
      pushAction: 'push',
      pushReason: 'new_branch',
      prNumber: '101',
      prUrl: 'https://example.test/pull/101#chore/upstream-antigravity-sync:chore(upstream): sync baseline',
    });
    expect(addedLabels).toEqual([
      {
        owner: 'Django9944',
        repo: 'antigravity-theme',
        issue_number: 101,
        labels: ['upstream-sync'],
      },
    ]);
    expect(dispatches.map((d) => d.workflow_id)).toEqual(['ci.yml', 'pr-title.yml']);
    expect(outputs.pr_number).toBe('101');

    // 2. Non-bot commits on open PR posts deduplicated skip comment once and skips PR update
    openPrs = [{ number: 101, html_url: 'https://example.test/pull/101', labels: [{ name: 'upstream-sync' }] }];
    const nonBotDecision = {
      action: 'skip',
      reason: 'non_bot_commits',
      nonBotCommits: [{ sha: 'abcdef123456', authorName: 'Human', subject: 'fix: manual tweak' }],
    };
    const res2 = await mod.upsertBotPullRequest({
      github,
      context,
      core,
      branch: 'chore/upstream-antigravity-sync',
      hasAutoPrToken: true,
      title: 'chore(upstream): sync baseline v2',
      body: 'Body v2',
      runGuard: (opts: Record<string, unknown>) => {
        guardCalls.push(opts);
        return nonBotDecision;
      },
    });
    expect(guardCalls[1]?.prLabels).toEqual(['upstream-sync']);
    expect(res2.pushAction).toBe('skip');
    expect(res2.prNumber).toBe('101');
    expect(comments.length).toBe(1);

    // Second identical skip does not post a duplicate comment
    await mod.upsertBotPullRequest({
      github,
      context,
      core,
      branch: 'chore/upstream-antigravity-sync',
      hasAutoPrToken: true,
      title: 'chore(upstream): sync baseline v2',
      body: 'Body v2',
      runGuard: () => nonBotDecision,
    });
    expect(comments.length).toBe(1);
  });

  it('builds deterministic failure alert issues and finds only bot-authored open trackers', async () => {
    const alert = await loadFailureAlert();

    const spec = alert.buildFailureAlertIssue({
      workflowName: 'Release',
      runUrl: 'https://github.com/Django9944/antigravity-theme/actions/runs/12345',
      runId: 12345,
      refName: 'main',
      sha: 'abcdef1234567890',
      eventName: 'push',
      failedJobs: ['build_release', 'publish_release'],
    });
    expect(spec.title).toBe('[Workflow Alert] Release');
    expect(spec.label).toBe('automation-alert');
    expect(spec.marker).toBe('<!-- workflow-alert:Release -->');
    expect(spec.body).toContain(spec.marker);
    expect(spec.body).toContain('https://github.com/Django9944/antigravity-theme/actions/runs/12345');
    expect(spec.body).toContain('`build_release`');
    expect(spec.body).toContain('`publish_release`');

    const match = alert.findExistingAlertIssue(
      [
        {
          number: 10,
          title: '[Workflow Alert] Release',
          state: 'open',
          pull_request: { url: 'https://api.github.com/...' },
          user: { login: 'github-actions[bot]', type: 'Bot' },
        },
        {
          number: 11,
          title: '[Workflow Alert] Release',
          state: 'open',
          user: { login: 'stranger', type: 'User' },
        },
        {
          number: 12,
          title: '[Workflow Alert] Release',
          state: 'open',
          user: { login: 'github-actions[bot]', type: 'Bot' },
        },
      ],
      spec.title,
    );
    expect(match?.number).toBe(12);
  });

  it('auto-resolves open bot-authored failure alert issues on recovery and skips when none match', async () => {
    const alert = await loadFailureAlert();
    expect(alert.buildFailureAlertTitle('Release\nExtra')).toBe('[Workflow Alert] Release Extra');

    const emptyComments: Array<{ issue_number: number; body: string }> = [];
    const emptyUpdates: Array<{ issue_number: number; state: string; state_reason: string }> = [];
    const noMatch = await alert.resolveFailureAlert({
      github: {
        paginate: async () => [
          {
            number: 101,
            title: '[Workflow Alert] Release',
            state: 'open',
            user: { login: 'stranger', type: 'User' },
          },
          {
            number: 102,
            title: '[Workflow Alert] Release',
            state: 'open',
            pull_request: { url: 'https://api.github.com/...' },
            user: { login: 'github-actions[bot]', type: 'Bot' },
          },
        ],
        rest: {
          issues: {
            listForRepo: {},
            createComment: async (args) => {
              emptyComments.push({ issue_number: args.issue_number, body: args.body });
            },
            update: async (args) => {
              emptyUpdates.push({
                issue_number: args.issue_number,
                state: args.state,
                state_reason: args.state_reason,
              });
            },
          },
        },
      },
      context: {
        repo: { owner: 'Django9944', repo: 'antigravity-theme' },
        runId: 999,
        ref: 'refs/heads/main',
      },
      workflowName: 'Release',
    });
    expect(noMatch).toEqual({ action: 'none', issueNumber: null });
    expect(emptyComments).toHaveLength(0);
    expect(emptyUpdates).toHaveLength(0);

    const comments: Array<{ issue_number: number; body: string }> = [];
    const updates: Array<{ issue_number: number; state: string; state_reason: string }> = [];
    const closed = await alert.resolveFailureAlert({
      github: {
        paginate: async () => [
          {
            number: 11,
            title: '[Workflow Alert] Release',
            state: 'open',
            user: { login: 'stranger', type: 'User' },
          },
          {
            number: 125,
            title: '[Workflow Alert] Release',
            state: 'open',
            user: { login: 'github-actions[bot]', type: 'Bot' },
          },
        ],
        rest: {
          issues: {
            listForRepo: {},
            createComment: async (args) => {
              comments.push({ issue_number: args.issue_number, body: args.body });
            },
            update: async (args) => {
              updates.push({
                issue_number: args.issue_number,
                state: args.state,
                state_reason: args.state_reason,
              });
            },
          },
        },
      },
      context: {
        repo: { owner: 'Django9944', repo: 'antigravity-theme' },
        runId: 49479066058,
        ref: 'refs/heads/main',
      },
      workflowName: 'Release',
    });
    expect(closed).toEqual({ action: 'closed', issueNumber: 125 });
    expect(comments).toHaveLength(1);
    expect(comments[0]?.issue_number).toBe(125);
    expect(comments[0]?.body).toContain('49479066058');
    expect(updates).toEqual([{ issue_number: 125, state: 'closed', state_reason: 'completed' }]);
  });

  it('parses /close issue commands and enforces maintainer authorization before closing', async () => {
    const cmd = await loadIssueCommands();

    expect(cmd.parseIssueCommand('/close')).toEqual({
      command: 'close',
      stateReason: 'completed',
      note: '',
    });
    expect(cmd.parseIssueCommand('/close fixed in v0.5.4')).toEqual({
      command: 'close',
      stateReason: 'completed',
      note: 'fixed in v0.5.4',
    });
    expect(cmd.parseIssueCommand('/close not-planned duplicate')).toEqual({
      command: 'close',
      stateReason: 'not_planned',
      note: 'duplicate',
    });
    expect(cmd.parseIssueCommand('/close not_planned')).toEqual({
      command: 'close',
      stateReason: 'not_planned',
      note: '',
    });
    expect(cmd.parseIssueCommand('hello world\n/close')).toBeNull();
    expect(cmd.parseIssueCommand('not a command')).toBeNull();

    expect(cmd.isAuthorizedAssociation('OWNER')).toBe(true);
    expect(cmd.isAuthorizedAssociation('MEMBER')).toBe(true);
    expect(cmd.isAuthorizedAssociation('COLLABORATOR')).toBe(true);
    expect(cmd.isAuthorizedAssociation('NONE')).toBe(false);

    const reactions: Array<{ comment_id: number; content: string }> = [];
    const issueUpdates: Array<{ issue_number: number; state: string; state_reason: string }> = [];
    const makeGithub = (permission: string) => ({
      rest: {
        repos: {
          getCollaboratorPermissionLevel: async () => ({ data: { permission } }),
        },
        reactions: {
          createForIssueComment: async (args: { comment_id: number; content: string }) => {
            reactions.push({ comment_id: args.comment_id, content: args.content });
          },
        },
        issues: {
          update: async (args: { issue_number: number; state: string; state_reason: string }) => {
            issueUpdates.push({
              issue_number: args.issue_number,
              state: args.state,
              state_reason: args.state_reason,
            });
          },
        },
      },
    });

    // Ignores PRs, closed issues, bots, and prose.
    expect(
      await cmd.handleIssueCommentCommand({
        github: makeGithub('admin'),
        context: {
          repo: { owner: 'Django9944', repo: 'antigravity-theme' },
          payload: {
            issue: { number: 10, state: 'open', pull_request: {} },
            comment: { id: 1, body: '/close', author_association: 'OWNER' },
            sender: { login: 'Django9944', type: 'User' },
          },
        },
      }),
    ).toEqual({ action: 'ignored', reason: 'is_pull_request' });

    expect(
      await cmd.handleIssueCommentCommand({
        github: makeGithub('admin'),
        context: {
          repo: { owner: 'Django9944', repo: 'antigravity-theme' },
          payload: {
            issue: { number: 11, state: 'closed' },
            comment: { id: 2, body: '/close', author_association: 'OWNER' },
            sender: { login: 'Django9944', type: 'User' },
          },
        },
      }),
    ).toEqual({ action: 'ignored', reason: 'not_open' });

    expect(
      await cmd.handleIssueCommentCommand({
        github: makeGithub('admin'),
        context: {
          repo: { owner: 'Django9944', repo: 'antigravity-theme' },
          payload: {
            issue: { number: 12, state: 'open' },
            comment: { id: 3, body: '/close', author_association: 'COLLABORATOR' },
            sender: { login: 'github-actions[bot]', type: 'Bot' },
          },
        },
      }),
    ).toEqual({ action: 'ignored', reason: 'bot_sender' });

    expect(
      await cmd.handleIssueCommentCommand({
        github: makeGithub('admin'),
        context: {
          repo: { owner: 'Django9944', repo: 'antigravity-theme' },
          payload: {
            issue: { number: 13, state: 'open' },
            comment: { id: 4, body: 'line 1\n/close', author_association: 'OWNER' },
            sender: { login: 'Django9944', type: 'User' },
          },
        },
      }),
    ).toEqual({ action: 'ignored', reason: 'no_command' });

    // Denies unauthorized association or read-only permission.
    expect(
      await cmd.handleIssueCommentCommand({
        github: makeGithub('admin'),
        context: {
          repo: { owner: 'Django9944', repo: 'antigravity-theme' },
          payload: {
            issue: { number: 14, state: 'open' },
            comment: { id: 5, body: '/close', author_association: 'NONE' },
            sender: { login: 'stranger', type: 'User' },
          },
        },
      }),
    ).toEqual({ action: 'denied', reason: 'unauthorized' });

    expect(
      await cmd.handleIssueCommentCommand({
        github: makeGithub('read'),
        context: {
          repo: { owner: 'Django9944', repo: 'antigravity-theme' },
          payload: {
            issue: { number: 15, state: 'open' },
            comment: { id: 6, body: '/close', author_association: 'COLLABORATOR' },
            sender: { login: 'former-collab', type: 'User' },
          },
        },
      }),
    ).toEqual({ action: 'denied', reason: 'unauthorized' });

    expect(reactions).toHaveLength(0);
    expect(issueUpdates).toHaveLength(0);

    // Authorized OWNER closes open issues cleanly (both completed and not_planned).
    expect(
      await cmd.handleIssueCommentCommand({
        github: makeGithub('admin'),
        context: {
          repo: { owner: 'Django9944', repo: 'antigravity-theme' },
          payload: {
            issue: { number: 125, state: 'open' },
            comment: { id: 701, body: '/close fixed in v0.5.4', author_association: 'OWNER' },
            sender: { login: 'Django9944', type: 'User' },
          },
        },
      }),
    ).toEqual({ action: 'closed', issueNumber: 125, stateReason: 'completed' });

    expect(
      await cmd.handleIssueCommentCommand({
        github: makeGithub('admin'),
        context: {
          repo: { owner: 'Django9944', repo: 'antigravity-theme' },
          payload: {
            issue: { number: 127, state: 'open' },
            comment: { id: 702, body: '/close not-planned', author_association: 'OWNER' },
            sender: { login: 'Django9944', type: 'User' },
          },
        },
      }),
    ).toEqual({ action: 'closed', issueNumber: 127, stateReason: 'not_planned' });

    expect(reactions).toEqual([
      { comment_id: 701, content: '+1' },
      { comment_id: 702, content: '+1' },
    ]);
    expect(issueUpdates).toEqual([
      { issue_number: 125, state: 'closed', state_reason: 'completed' },
      { issue_number: 127, state: 'closed', state_reason: 'not_planned' },
    ]);
  });
});

interface CheckReleaseStateModule {
  checkGitHubReleaseState(input: {
    repo: string;
    tag: string;
    token?: string;
    fetchFn?: (
      url: string,
      init?: RequestInit,
    ) => Promise<{
      status: number;
      statusText?: string;
      json(): Promise<unknown>;
      text?(): Promise<string>;
    }>;
  }): Promise<'published' | 'draft' | 'missing'>;
  checkNpmPackageVersion(input: {
    pkgName: string;
    version: string;
    fetchFn?: (
      url: string,
      init?: RequestInit,
    ) => Promise<{
      status: number;
      statusText?: string;
      text?(): Promise<string>;
    }>;
  }): Promise<'published' | 'missing'>;
}

const RELEASE_STATE_SCRIPT = resolve(ROOT_DIR, '.github/scripts/check-release-state.mjs');

async function loadReleaseStateChecker(): Promise<CheckReleaseStateModule> {
  return (await import(pathToFileURL(RELEASE_STATE_SCRIPT).href)) as CheckReleaseStateModule;
}

describe('CI Release State API Checks & Pages Symlink Guard', () => {
  it('distinguishes 200 published, 404+draft, 404 missing, and explicit GitHub API errors', async () => {
    const checker = await loadReleaseStateChecker();

    await expect(
      checker.checkGitHubReleaseState({
        repo: 'Django9944/antigravity-theme',
        tag: 'v0.3.0',
        fetchFn: async (url) => {
          expect(url).toBe('https://api.github.com/repos/Django9944/antigravity-theme/releases/tags/v0.3.0');
          return { status: 200, json: async () => ({ draft: false, tag_name: 'v0.3.0' }) };
        },
      }),
    ).resolves.toBe('published');

    await expect(
      checker.checkGitHubReleaseState({
        repo: 'Django9944/antigravity-theme',
        tag: 'v0.3.0',
        fetchFn: async (url) => {
          if (url.endsWith('/releases/tags/v0.3.0')) {
            return { status: 404, json: async () => ({ message: 'Not Found' }) };
          }
          expect(url).toBe('https://api.github.com/repos/Django9944/antigravity-theme/releases?per_page=100');
          return {
            status: 200,
            json: async () => [
              { draft: true, tag_name: 'v0.3.0' },
              { draft: false, tag_name: 'v0.2.8' },
            ],
          };
        },
      }),
    ).resolves.toBe('draft');

    await expect(
      checker.checkGitHubReleaseState({
        repo: 'Django9944/antigravity-theme',
        tag: 'v0.3.0',
        fetchFn: async (url) => {
          if (url.endsWith('/releases/tags/v0.3.0')) {
            return { status: 404, json: async () => ({ message: 'Not Found' }) };
          }
          return { status: 200, json: async () => [{ draft: false, tag_name: 'v0.2.8' }] };
        },
      }),
    ).resolves.toBe('missing');

    await expect(
      checker.checkGitHubReleaseState({
        repo: 'Django9944/antigravity-theme',
        tag: 'v0.3.0',
        fetchFn: async () => ({
          status: 403,
          statusText: 'Forbidden',
          json: async () => ({ message: 'API rate limit exceeded' }),
          text: async () => 'API rate limit exceeded',
        }),
      }),
    ).rejects.toThrow(/403/);

    await expect(
      checker.checkGitHubReleaseState({
        repo: 'Django9944/antigravity-theme',
        tag: 'v0.3.0',
        fetchFn: async () => {
          throw new Error('ECONNRESET');
        },
      }),
    ).rejects.toThrow(/ECONNRESET/);
  });

  it('distinguishes npm 200 published, 404 missing, and explicit registry errors', async () => {
    const checker = await loadReleaseStateChecker();

    await expect(
      checker.checkNpmPackageVersion({
        pkgName: '@django9944/antigravity-theme',
        version: '0.3.0',
        fetchFn: async (url) => {
          expect(url).toBe('https://registry.npmjs.org/%40django9944%2Fantigravity-theme/0.3.0');
          return { status: 200 };
        },
      }),
    ).resolves.toBe('published');

    await expect(
      checker.checkNpmPackageVersion({
        pkgName: '@django9944/antigravity-theme',
        version: '0.3.0',
        fetchFn: async () => ({ status: 404 }),
      }),
    ).resolves.toBe('missing');

    for (const status of [429, 500, 503]) {
      await expect(
        checker.checkNpmPackageVersion({
          pkgName: '@django9944/antigravity-theme',
          version: '0.3.0',
          fetchFn: async () => ({
            status,
            statusText: 'Registry Error',
            text: async () => 'upstream error',
          }),
        }),
      ).rejects.toThrow(new RegExp(String(status)));
    }
  });

  it('rejects any symlink inside a staged Pages bundle pointing outside _site', () => {
    const root = makeTempDir('agy-pages-sym-');
    const siteDir = join(root, '_site');
    const externalFile = join(root, 'outside-secret.txt');
    mkdirSync(join(siteDir, 'preview'), { recursive: true });
    writeFileSync(externalFile, 'secret', 'utf8');
    writeFileSync(join(siteDir, 'index.html'), '<h1>OK</h1>', 'utf8');

    let symOk = false;
    try {
      symlinkSync(externalFile, join(siteDir, 'preview', 'leak.txt'));
      symOk = true;
    } catch {
      // Skip on restricted Windows filesystems without symlink privilege.
    }
    if (!symOk) return;

    const res = spawnSync('bash', ['-c', 'test -z "$(find "$1" -type l)"', '_', siteDir], { encoding: 'utf8' });
    expect(res.status).not.toBe(0);
  });
});

describe('Build Manifest Integrity & Atomic dist/ Swap (Task 34)', () => {
  function createBuildSandbox(manifestBody: string | null): {
    rootDir: string;
    distSentinel: string;
    manifestPath: string;
  } {
    const rootDir = makeTempDir('agy-build-');
    writeFileSync(join(rootDir, 'package.json'), readFileSync(resolve(ROOT_DIR, 'package.json'), 'utf8'), 'utf8');
    const distDir = join(rootDir, 'dist');
    mkdirSync(distDir, { recursive: true });
    const distSentinel = join(distDir, 'sentinel.txt');
    writeFileSync(distSentinel, 'previous-dist', 'utf8');
    const manifestPath = join(rootDir, 'manifest.json');
    if (manifestBody !== null) {
      writeFileSync(manifestPath, manifestBody, 'utf8');
    }
    return { rootDir, distSentinel, manifestPath };
  }

  it('throws on corrupted or missing root manifest.json and preserves existing dist/', () => {
    const corrupt = createBuildSandbox('{invalid json');
    expect(() => buildAllThemes({ rootDir: corrupt.rootDir })).toThrow(/manifest\.json/i);
    expect(readFileSync(corrupt.distSentinel, 'utf8')).toBe('previous-dist');

    const badShape = createBuildSandbox(JSON.stringify({ name: 'antigravity-theme', verifiedHostVersion: '' }));
    expect(() => buildAllThemes({ rootDir: badShape.rootDir })).toThrow(/verifiedHostVersion/);
    expect(readFileSync(badShape.distSentinel, 'utf8')).toBe('previous-dist');

    const missing = createBuildSandbox(null);
    expect(() => buildAllThemes({ rootDir: missing.rootDir })).toThrow(/manifest\.json/i);
    expect(readFileSync(missing.distSentinel, 'utf8')).toBe('previous-dist');
  });

  it('restores previous dist/, cleans temp dirs, and leaves root manifest.json untouched when dist swap fails', () => {
    const originalManifest = readFileSync(resolve(ROOT_DIR, 'manifest.json'), 'utf8');
    const sb = createBuildSandbox(originalManifest);

    const failingRename: typeof renameSync = (fromPath, toPath) => {
      if (basename(String(toPath)) === 'dist' && basename(String(fromPath)) === '.dist-staging') {
        throw new Error('simulated EBUSY during dist swap');
      }
      return renameSync(fromPath, toPath);
    };

    expect(() => buildAllThemes({ rootDir: sb.rootDir, renameImpl: failingRename })).toThrow(
      /simulated EBUSY during dist swap/,
    );
    expect(readFileSync(sb.distSentinel, 'utf8')).toBe('previous-dist');
    expect(readFileSync(sb.manifestPath, 'utf8')).toBe(originalManifest);
    expect(existsSync(join(sb.rootDir, '.dist-staging'))).toBe(false);
    expect(existsSync(join(sb.rootDir, '.dist-backup'))).toBe(false);
    expect(existsSync(join(sb.rootDir, 'manifest.json.tmp'))).toBe(false);
  });

  it('deterministically generates lib/engine-files.{sh,ps1} when engine-files.json is present', () => {
    const sb = createBuildSandbox(readFileSync(resolve(ROOT_DIR, 'manifest.json'), 'utf8'));
    cpSync(resolve(ROOT_DIR, 'engine-files.json'), join(sb.rootDir, 'engine-files.json'));
    buildAllThemes({ rootDir: sb.rootDir });
    expect(readFileSync(join(sb.rootDir, 'lib', 'engine-files.sh'), 'utf8')).toBe(
      readFileSync(resolve(ROOT_DIR, 'lib', 'engine-files.sh'), 'utf8'),
    );
    expect(
      readFileSync(join(sb.rootDir, 'lib', 'engine-files.ps1')).equals(
        readFileSync(resolve(ROOT_DIR, 'lib', 'engine-files.ps1')),
      ),
    ).toBe(true);
  });
});

describe('Governance & Signature Claims Checker (OPT-01 / OPT-10)', () => {
  async function loadDocClaimsChecker(): Promise<{
    checkDocClaims: (rootDir?: string) => { ok: boolean; errors: string[] };
  }> {
    return (await import(pathToFileURL(resolve(ROOT_DIR, 'scripts/check-doc-claims.mjs')).href)) as {
      checkDocClaims: (rootDir?: string) => { ok: boolean; errors: string[] };
    };
  }

  function createDocSandbox(): string {
    const dir = makeTempDir('agy-doc-claims-');
    mkdirSync(join(dir, 'docs'), { recursive: true });
    mkdirSync(join(dir, '.github/ISSUE_TEMPLATE'), { recursive: true });
    for (const rel of [
      'docs/disallowed-terms.json',
      'manifest.json',
      'README.md',
      'README.zh-CN.md',
      'SECURITY.md',
      'VISION.md',
      'MAINTAINERS.md',
      'package.json',
      '.github/ISSUE_TEMPLATE/visual-bug.yml',
    ]) {
      cpSync(resolve(ROOT_DIR, rel), resolve(dir, rel));
    }
    return dir;
  }

  it('passes against the repository root governance docs', async () => {
    const { checkDocClaims } = await loadDocClaimsChecker();
    const res = checkDocClaims(ROOT_DIR);
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it('rejects disallowed terms without requiredContext, unqualified TCC claims, stale SECURITY refs, and naked package description', async () => {
    const { checkDocClaims } = await loadDocClaimsChecker();

    const dir = createDocSandbox();
    const readme = readFileSync(resolve(dir, 'README.md'), 'utf8');
    writeFileSync(
      resolve(dir, 'README.md'),
      `${readme}\n\nThis paragraph falsely claims zero-resign keeps everything valid.\n`,
      'utf8',
    );
    const termRes = checkDocClaims(dir);
    expect(termRes.ok).toBe(false);
    expect(termRes.errors.some((e) => e.includes('zero-resign') && e.includes('requiredContext'))).toBe(true);

    const tccDir = createDocSandbox();
    const vision = readFileSync(resolve(tccDir, 'VISION.md'), 'utf8');
    writeFileSync(
      resolve(tccDir, 'VISION.md'),
      `${vision}\n\nPatching leaves macOS TCC permissions stay intact automatically.\n`,
      'utf8',
    );
    const tccRes = checkDocClaims(tccDir);
    expect(tccRes.ok).toBe(false);
    expect(tccRes.errors.some((e) => e.includes('designated requirement'))).toBe(true);

    const secDir = createDocSandbox();
    const sec = readFileSync(resolve(secDir, 'SECURITY.md'), 'utf8')
      .replace('## Trust boundary', '## Removed heading')
      .replace('0.5.x', '0.3.x')
      .replace(/Hook v\d+/, 'Hook v2')
      .replace(/Hook v4/, 'Hook v3');
    writeFileSync(resolve(secDir, 'SECURITY.md'), sec, 'utf8');
    const secRes = checkDocClaims(secDir);
    expect(secRes.ok).toBe(false);
    expect(secRes.errors.some((e) => e.includes('## Trust boundary'))).toBe(true);
    expect(secRes.errors.some((e) => e.includes('0.3.x'))).toBe(true);
    expect(secRes.errors.some((e) => e.includes('Hook v2'))).toBe(true);
    expect(secRes.errors.some((e) => e.includes('Hook v3'))).toBe(true);

    const readmeHookDir = createDocSandbox();
    for (const rel of ['README.md', 'README.zh-CN.md'] as const) {
      const text = readFileSync(resolve(readmeHookDir, rel), 'utf8').replace(/Hook v4/, 'Hook v3');
      writeFileSync(resolve(readmeHookDir, rel), text, 'utf8');
    }
    const readmeHookRes = checkDocClaims(readmeHookDir);
    expect(readmeHookRes.ok).toBe(false);
    expect(readmeHookRes.errors.some((e) => e.includes('README.md') && e.includes('Hook v3'))).toBe(true);
    expect(readmeHookRes.errors.some((e) => e.includes('README.zh-CN.md') && e.includes('Hook v3'))).toBe(true);

    const pkgDir = createDocSandbox();
    const pkg = JSON.parse(readFileSync(resolve(pkgDir, 'package.json'), 'utf8')) as { description: string };
    pkg.description = 'Theme system + zero-resign patcher';
    writeFileSync(resolve(pkgDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    const pkgRes = checkDocClaims(pkgDir);
    expect(pkgRes.ok).toBe(false);
    expect(pkgRes.errors.some((e) => e.includes('package.json description'))).toBe(true);
  });
});

describe('Biome Suppression Count & New-File Gate (OPT-06)', () => {
  const SUPPRESS_COMMENT_PREFIX = `// ${['biome', 'ignore'].join('-')}`;

  async function loadSuppressionChecker(): Promise<{
    checkBiomeSuppressions: (opts?: { rootDir?: string; baseSha?: string }) => {
      ok: boolean;
      errors: string[];
      actual: { total: number; files: Record<string, number> };
    };
  }> {
    return (await import(pathToFileURL(resolve(ROOT_DIR, 'scripts/check-biome-suppressions.mjs')).href)) as {
      checkBiomeSuppressions: (opts?: { rootDir?: string; baseSha?: string }) => {
        ok: boolean;
        errors: string[];
        actual: { total: number; files: Record<string, number> };
      };
    };
  }

  function createGitSuppressionRepo(initialFiles: Record<string, string>): string {
    const repo = makeTempDir('agy-suppression-');
    const env = gitFixtureEnv(1700000456);
    execFileSync('git', ['init', '-q'], { cwd: repo, env });
    for (const [rel, body] of Object.entries(initialFiles)) {
      const full = resolve(repo, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, body, 'utf8');
    }
    execFileSync('git', ['add', '.'], { cwd: repo, env });
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', 'base'], {
      cwd: repo,
      env,
    });
    return repo;
  }

  it('passes against the repository root when working tree matches suppression-count.json', async () => {
    const { checkBiomeSuppressions } = await loadSuppressionChecker();
    const res = checkBiomeSuppressions({ rootDir: ROOT_DIR, baseSha: 'HEAD~0' });
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it('enforces working-tree match, first-introduction exception, base budget, and new-file zero-suppression ban', async () => {
    const { checkBiomeSuppressions } = await loadSuppressionChecker();
    const env = gitFixtureEnv(1700000500);

    // 1) First-introduction exception: base commit has no suppression-count.json -> allowed
    const firstRepo = createGitSuppressionRepo({
      'src/existing.ts': 'export const a = 1;\n',
    });
    writeFileSync(
      resolve(firstRepo, 'src/existing.ts'),
      `${SUPPRESS_COMMENT_PREFIX} lint/style/useConst: baseline\nexport const a = 1;\n`,
      'utf8',
    );
    writeFileSync(
      resolve(firstRepo, 'suppression-count.json'),
      `${JSON.stringify({ schema: 1, total: 1, files: { 'src/existing.ts': 1 } }, null, 2)}\n`,
      'utf8',
    );
    const firstRes = checkBiomeSuppressions({ rootDir: firstRepo, baseSha: 'HEAD' });
    expect(firstRes.errors).toEqual([]);
    expect(firstRes.ok).toBe(true);

    // Commit baseline, then mismatch suppression-count.json vs tree -> fails
    execFileSync('git', ['add', '.'], { cwd: firstRepo, env });
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', 'baseline'], {
      cwd: firstRepo,
      env,
    });
    writeFileSync(
      resolve(firstRepo, 'suppression-count.json'),
      `${JSON.stringify({ schema: 1, total: 0, files: {} }, null, 2)}\n`,
      'utf8',
    );
    const mismatchRes = checkBiomeSuppressions({ rootDir: firstRepo, baseSha: 'HEAD' });
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.errors.some((e) => e.includes('does not match'))).toBe(true);

    // 2) Increasing suppression count in existing file above base -> fails (AC-06.5)
    writeFileSync(
      resolve(firstRepo, 'src/existing.ts'),
      `${SUPPRESS_COMMENT_PREFIX} lint/style/useConst: one\n${SUPPRESS_COMMENT_PREFIX} lint/style/useConst: two\nexport const a = 1;\n`,
      'utf8',
    );
    writeFileSync(
      resolve(firstRepo, 'suppression-count.json'),
      `${JSON.stringify({ schema: 1, total: 2, files: { 'src/existing.ts': 2 } }, null, 2)}\n`,
      'utf8',
    );
    const incRes = checkBiomeSuppressions({ rootDir: firstRepo, baseSha: 'HEAD' });
    expect(incRes.ok).toBe(false);
    expect(incRes.errors.some((e) => e.includes('increased'))).toBe(true);

    // 3) Newly added file with a suppression even if another file decreased -> fails (AC-06.6)
    writeFileSync(resolve(firstRepo, 'src/existing.ts'), 'export const a = 1;\n', 'utf8');
    writeFileSync(
      resolve(firstRepo, 'src/brand-new.ts'),
      `${SUPPRESS_COMMENT_PREFIX} lint/style/useConst: forbidden-in-new\nexport const b = 2;\n`,
      'utf8',
    );
    writeFileSync(
      resolve(firstRepo, 'suppression-count.json'),
      `${JSON.stringify({ schema: 1, total: 1, files: { 'src/brand-new.ts': 1 } }, null, 2)}\n`,
      'utf8',
    );
    execFileSync('git', ['add', '.'], { cwd: firstRepo, env });
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', 'new-file-suppress'], {
      cwd: firstRepo,
      env,
    });
    const newFileRes = checkBiomeSuppressions({ rootDir: firstRepo, baseSha: 'HEAD~1' });
    expect(newFileRes.ok).toBe(false);
    expect(newFileRes.errors.some((e) => e.includes('Newly added file'))).toBe(true);
  });
});

describe('Dual-Line Test Summary Formatter (OPT-07 / TS-23)', () => {
  it('parses Vitest & ASAR counts and formats two separate summary lines', async () => {
    const mod = (await import(pathToFileURL(resolve(ROOT_DIR, 'scripts/test-summary.mjs')).href)) as {
      parseVitestCount: (out: string) => number;
      parseAsarCount: (out: string) => number;
      formatTestSummary: (counts: { vitestTests: number; asarChecks: number }) => string;
    };

    const sampleVitest = [' Test Files  5 passed (5)', '      Tests  465 passed (465)', '   Duration  1.52s'].join(
      '\n',
    );
    const sampleAsar = ['[PASS] check 1', 'All 53 tests passed!', '[PASS] neg 1', 'All 3 negative tests passed!'].join(
      '\n',
    );

    const vitestTests = mod.parseVitestCount(sampleVitest);
    const asarChecks = mod.parseAsarCount(sampleAsar);
    expect(vitestTests).toBe(465);
    expect(asarChecks).toBe(56);

    const rendered = mod.formatTestSummary({ vitestTests, asarChecks });
    expect(rendered).toBe('vitest: 465 tests\nasar-script: 56 checks');
    expect(rendered.split('\n')).toHaveLength(2);
  });
});

describe('Documentation Support Scope & Exit Codes (OPT-04 / OPT-08 / TS-28)', () => {
  it('documents Python fallback scope and exit codes 0-6 in both README.md and README.zh-CN.md', () => {
    for (const rel of ['README.md', 'README.zh-CN.md']) {
      const content = readFileSync(resolve(ROOT_DIR, rel), 'utf8');
      expect(content).toContain('core/asar_patcher.py');
      expect(content).toContain('PROTOCOL_MISMATCH');
      for (const code of ['`0`', '`1`', '`2`', '`3`', '`4`', '`5`', '`6`']) {
        expect(content).toContain(code);
      }
    }
  });

  it('documents all four auto-heal modes, trigger timings, risks, switching commands, and macOS Helper App authorization (OPT-08 / TS-28)', () => {
    for (const rel of ['README.md', 'README.zh-CN.md']) {
      const content = readFileSync(resolve(ROOT_DIR, rel), 'utf8');
      for (const modeLabel of ['notify', 'notify (on-demand)', 'auto', 'notify (legacy-off)']) {
        expect(content).toContain(modeLabel);
      }
      expect(content).toContain('event=autoheal.pending');
      expect(content).toContain('--enable-auto-heal');
      expect(content).toContain('--disable-auto-heal');
      expect(content).toContain('--rebuild-auto-heal-helper');
      expect(content).toContain('AntigravityThemeAutoHeal.app');
      expect(content).toContain('App Management');
      expect(content).toContain('com.django9944.antigravity-theme.autoheal-helper');
    }
  });
});

describe('Host CSS Selector Bidirectional Audit (OPT-12)', () => {
  it('passes real host CSS files against sanitized fixtures and transparent backdrop guards', async () => {
    const mod = (await import(pathToFileURL(resolve(ROOT_DIR, 'scripts/audit-css-selectors.mjs')).href)) as {
      auditCssSelectors: (opts?: Record<string, unknown>) => {
        ok: boolean;
        summary: {
          totalRules: number;
          hostTargetedRules: number;
          matchedHostRules: number;
          hitRatePercent: number;
          criticalMatched: number;
          criticalTotal: number;
          styledTargetsMatched: number;
          styledTargetsTotal: number;
          opaqueRulesChecked: number;
          negativeViolationCount: number;
          unparseableOpaqueCount: number;
          positiveOpaqueMissingCount: number;
        };
        negativeViolations: Array<{ file: string; selector: string; targetId: string }>;
        positiveOpaqueMissing: string[];
        missingCriticalAnchors: string[];
        missingStyledTargets: string[];
      };
    };

    const res = mod.auditCssSelectors({ rootDir: ROOT_DIR });
    expect(res.ok).toBe(true);
    expect(res.summary.hostTargetedRules).toBeGreaterThan(100);
    expect(res.summary.matchedHostRules).toBeGreaterThan(250);
    expect(res.summary.hitRatePercent).toBeGreaterThanOrEqual(95);
    expect(res.summary.criticalMatched).toBe(res.summary.criticalTotal);
    expect(res.summary.styledTargetsMatched).toBe(res.summary.styledTargetsTotal);
    expect(res.summary.opaqueRulesChecked).toBeGreaterThan(0);
    expect(res.negativeViolations).toEqual([]);
    expect(res.positiveOpaqueMissing).toEqual([]);
    expect(res.missingCriticalAnchors).toEqual([]);
    expect(res.missingStyledTargets).toEqual([]);
  });

  it('flags transparent backdrop/positioner mis-matches painted with --ag-surface-popover', async () => {
    const mod = (await import(pathToFileURL(resolve(ROOT_DIR, 'scripts/audit-css-selectors.mjs')).href)) as {
      auditCssSelectors: (opts?: Record<string, unknown>) => {
        ok: boolean;
        summary: { negativeViolationCount: number };
        negativeViolations: Array<{ file: string; selector: string; targetId: string }>;
      };
    };

    const badCss = `
      [data-base-ui-portal] > div[role="presentation"] > div {
        background-color: var(--ag-surface-popover) !important;
      }
      [role="listbox"], [role="menu"], [data-open][data-side], [data-floating-ui-portal] > div[data-open] {
        background-color: var(--ag-surface-popover) !important;
      }
    `;
    const res = mod.auditCssSelectors({
      rootDir: ROOT_DIR,
      cssSources: [{ file: 'synthetic-bad.css', css: badCss }],
      styledTargets: ['[role="listbox"]'],
    });
    expect(res.ok).toBe(false);
    expect(res.summary.negativeViolationCount).toBeGreaterThan(0);
    expect(res.negativeViolations.some((v) => v.targetId === 'baseui-select-backdrop')).toBe(true);
  });

  it('fails when required opaque popup surfaces or styled targets drift away', async () => {
    const mod = (await import(pathToFileURL(resolve(ROOT_DIR, 'scripts/audit-css-selectors.mjs')).href)) as {
      auditCssSelectors: (opts?: Record<string, unknown>) => {
        ok: boolean;
        summary: { positiveOpaqueMissingCount: number };
        missingStyledTargets: string[];
      };
    };

    const res = mod.auditCssSelectors({
      rootDir: ROOT_DIR,
      cssSources: [{ file: 'empty.css', css: ':root { --ag-test: 1; }' }],
    });
    expect(res.ok).toBe(false);
    expect(res.summary.positiveOpaqueMissingCount).toBeGreaterThan(0);
    expect(res.missingStyledTargets.length).toBeGreaterThan(0);
  });

  it('runs CLI --json mode cleanly with exit code 0', () => {
    const raw = execFileSync(process.execPath, [resolve(ROOT_DIR, 'scripts/audit-css-selectors.mjs'), '--json'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    const parsed = JSON.parse(raw) as { ok: boolean; summary: { negativeViolationCount: number } };
    expect(parsed.ok).toBe(true);
    expect(parsed.summary.negativeViolationCount).toBe(0);
  });
});

describe('scripts/classify-ci-changes.mjs platform CI scope classifier', () => {
  it('skips macOS and Windows jobs for release, host-watch, docs, and theme-only changes', async () => {
    const mod = (await import(pathToFileURL(resolve(ROOT_DIR, 'scripts/classify-ci-changes.mjs')).href)) as {
      hasManifestContractChange: (baseRaw: string, headRaw: string) => boolean;
      classifyChangedFiles: (
        files: string[],
        opts?: { manifestContractChanged?: boolean },
      ) => { macos: boolean; windows: boolean; reason: string };
    };

    const baseManifest = JSON.stringify({
      name: 'antigravity-theme',
      hookVersion: 'v4',
      anchors: ['void loadHubWindowUrl(win, url, { skipBootstrapMint });'],
      verifiedHostVersion: '2.43.0',
      version: 'v0.5.12',
    });
    const metadataOnlyManifest = JSON.stringify({
      name: 'antigravity-theme',
      hookVersion: 'v4',
      anchors: ['void loadHubWindowUrl(win, url, { skipBootstrapMint });'],
      verifiedHostVersion: '2.43.1',
      version: 'v0.5.13',
    });
    const hookChangedManifest = JSON.stringify({
      name: 'antigravity-theme',
      hookVersion: 'v5',
      anchors: ['void loadHubWindowUrl(win, url, { skipBootstrapMint });'],
      verifiedHostVersion: '2.43.1',
      version: 'v0.5.13',
    });

    expect(mod.hasManifestContractChange(baseManifest, metadataOnlyManifest)).toBe(false);
    expect(mod.hasManifestContractChange(baseManifest, hookChangedManifest)).toBe(true);
    expect(mod.hasManifestContractChange(baseManifest, '{broken')).toBe(true);

    expect(
      mod.classifyChangedFiles(['.github/verified-host/2.43.1.json', 'manifest.json'], {
        manifestContractChanged: false,
      }),
    ).toEqual({ macos: false, windows: false, reason: 'no_platform_asar_changes' });

    expect(
      mod.classifyChangedFiles(
        ['CHANGELOG.md', 'README.md', 'README.zh-CN.md', 'package.json', 'dist/runtime/current.js', 'manifest.json'],
        { manifestContractChanged: false },
      ),
    ).toEqual({ macos: false, windows: false, reason: 'no_platform_asar_changes' });

    expect(mod.classifyChangedFiles(['manifest.json'], { manifestContractChanged: true })).toEqual({
      macos: true,
      windows: true,
      reason: 'matched_paths',
    });
  });

  it('isolates macOS-only vs Windows-only vs shared ASAR/CI changes and fails open on empty diffs', async () => {
    const mod = (await import(pathToFileURL(resolve(ROOT_DIR, 'scripts/classify-ci-changes.mjs')).href)) as {
      classifyChangedFiles: (
        files: string[],
        opts?: { manifestContractChanged?: boolean },
      ) => { macos: boolean; windows: boolean; reason: string };
      detectCiChangesFromGit: (opts?: Record<string, unknown>) => {
        macos: boolean;
        windows: boolean;
        reason: string;
      };
    };

    expect(mod.classifyChangedFiles(['lib/maintenance-ops.ps1', 'tests/asar/installer-windows.test.mjs'])).toEqual({
      macos: false,
      windows: true,
      reason: 'matched_paths',
    });
    expect(mod.classifyChangedFiles(['lib/lock.sh', 'tests/asar/installer-macos.test.mjs'])).toEqual({
      macos: true,
      windows: false,
      reason: 'matched_paths',
    });
    expect(mod.classifyChangedFiles(['core/asar-patcher.js'])).toEqual({
      macos: true,
      windows: true,
      reason: 'matched_paths',
    });
    expect(mod.classifyChangedFiles(['.github/workflows/ci.yml'])).toEqual({
      macos: true,
      windows: true,
      reason: 'matched_paths',
    });
    expect(mod.classifyChangedFiles([])).toEqual({
      macos: true,
      windows: true,
      reason: 'empty_diff_fallback',
    });
    expect(mod.detectCiChangesFromGit({ eventName: 'workflow_dispatch', ref: 'refs/heads/main' })).toEqual({
      macos: true,
      windows: true,
      reason: 'manual_main_dispatch',
      files: [],
    });
  });
});
