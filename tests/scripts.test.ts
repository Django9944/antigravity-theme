import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyUpstreamBaselineUpdate,
  diffUpstreamState,
  extractAntigravityAppEntries,
  extractHostCssVariables,
  type UpstreamBaseline,
} from '../scripts/check-upstream-app.js';
import { packRelease } from '../scripts/pack-release.js';
import { createPreviewServer, parsePort } from '../scripts/serve-preview.js';
import {
  generateReleaseNotes,
  normalizeChangelogPreamble,
  parseChangelogReleases,
  syncReadmeReleaseHistory,
} from '../scripts/sync-release-readme.js';
import { blendOver, oklch } from '../src/core/color.js';
import { apcaContrast, wcagContrast, worstCaseGlassContrast } from '../src/core/contrast.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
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
    expect(notes).toContain('zero-resign ASAR Hook `v2`');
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
    const mutatedChangelog = originalChangelog.replace(
      'All notable changes to `@django9944/antigravity-theme` will be documented in this file.\nThis project adheres to [Semantic Versioning](https://semver.org/) and is managed with [Changesets](https://github.com/changesets/changesets).\n\n',
      '',
    ).replace(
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
});

describe('packRelease Purity & Version Enforcement', () => {
  function stageValidWorkspace(): string {
    const dir = makeTempDir('agy-pack-');
    cpSync(resolve(ROOT_DIR, 'dist'), resolve(dir, 'dist'), { recursive: true });
    cpSync(resolve(ROOT_DIR, 'core'), resolve(dir, 'core'), { recursive: true });
    for (const file of [
      'package.json',
      'manifest.json',
      'LICENSE',
      'README.md',
      'README.zh-CN.md',
      'CHANGELOG.md',
      'install.sh',
      'install.command',
      'uninstall.command',
      '检查更新.command',
      'install.ps1',
      'install.bat',
      'uninstall.bat',
      '检查更新.bat',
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

    const dir2 = stageValidWorkspace();
    writeFileSync(resolve(dir2, 'dist', '.DS_Store'), 'junk', 'utf8');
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
    const pkg = JSON.parse(
      `{"name":"@django9944/antigravity-theme","version":"9.9.9"}`,
    ) as Record<string, string>;
    writeFileSync(pkgPath, JSON.stringify(pkg), 'utf8');
    expect(() => packRelease(dir)).toThrow(/Stale dist\/manifest\.json version/i);
  });

  it('packs standard, macOS, and Windows archives with matching unified SHA256SUMS.txt', () => {
    const dir = stageValidWorkspace();
    const res = packRelease(dir);
    expect(res.archives.length).toBe(3);
    expect(existsSync(res.archivePath)).toBe(true);
    expect(existsSync(res.checksumsPath)).toBe(true);
    expect(res.checksum).toMatch(/^[0-9a-f]{64}$/);

    for (const entry of res.archives) {
      expect(existsSync(entry.archivePath)).toBe(true);
      expect(entry.checksum).toMatch(/^[0-9a-f]{64}$/);
      const stageBase = entry.name.replace(/\.(zip|tar\.gz)$/, '');
      expect(existsSync(resolve(dir, 'release', stageBase))).toBe(false);
      expect(existsSync(resolve(dir, 'release', `.stage-${stageBase}`))).toBe(false);
    }

    const expectedSums =
      res.archives.map((entry) => `${entry.checksum}  ${entry.name}`).join('\n') + '\n';
    expect(readFileSync(res.checksumsPath, 'utf8')).toBe(expectedSums);
    const pkgVer = (JSON.parse(readFileSync(resolve(ROOT_DIR, 'package.json'), 'utf8')) as { version: string })
      .version;
    const escapedVer = pkgVer.replace(/\./g, '\\.');
    expect(basename(res.archives[0]!.archivePath)).toMatch(new RegExp(`^antigravity-theme-v${escapedVer}\\.(zip|tar\\.gz)$`));
    expect(basename(res.archives[1]!.archivePath)).toMatch(new RegExp(`^antigravity-theme-v${escapedVer}-macos\\.(zip|tar\\.gz)$`));
    expect(basename(res.archives[2]!.archivePath)).toMatch(new RegExp(`^antigravity-theme-v${escapedVer}-windows\\.(zip|tar\\.gz)$`));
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
});
