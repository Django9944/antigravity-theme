import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { generateReleaseNotes } from '../scripts/sync-release-readme.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Pre-Release Drift Gate & Host Credentials (OPT-09 / TS-25)', () => {
  async function loadModules() {
    const drift = (await import(pathToFileURL(resolve(ROOT_DIR, 'scripts/check-release-drift.mjs')).href)) as {
      MAX_CREDENTIAL_AGE_DAYS: number;
      REFRESH_CREDENTIAL_AGE_DAYS: number;
      validateVerifiedHostCredential: (
        raw: unknown,
        expectedHostVersion: string,
        nowMs?: number,
      ) => { valid: boolean; reason: string; ageDays: number };
      evaluateDriftGate: (opts?: {
        rootDir?: string;
        fetchChannelFn?: (hostUpdaterUrl: string) => Promise<{ version: string; buildId?: string; url?: string }>;
        nowMs?: number;
        emergencyOverrideReason?: string;
        eventName?: string;
        actor?: string;
      }) => Promise<{ ok: boolean; overridden: boolean; code: string; message: string }>;
    };
    const upstream = (await import(
      pathToFileURL(resolve(ROOT_DIR, 'scripts/check-antigravity-upstream.mjs')).href
    )) as {
      compareSemver: (a: string, b: string) => number;
      parseUpstreamChannel: (yamlText: string, channel: string) => { version: string; buildId: string; url: string };
      UpstreamError: new (message?: string) => Error;
    };
    return { drift, upstream };
  }

  function createReleaseSandbox({
    verifiedHostVersion = '2.38.0',
    themeVersion = '0.3.6',
    credential = undefined as Record<string, unknown> | undefined,
  } = {}): string {
    const dir = makeTempDir('agy-drift-');
    writeFileSync(
      join(dir, 'package.json'),
      `${JSON.stringify({ name: '@django9944/antigravity-theme', version: themeVersion, description: 'Test' }, null, 2)}\n`,
      'utf8',
    );
    writeFileSync(
      join(dir, 'manifest.json'),
      `${JSON.stringify(
        {
          version: `v${themeVersion}`,
          hookVersion: 'v3',
          hostUpdaterUrl: 'https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest',
          verifiedHostVersion,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    writeFileSync(
      join(dir, 'CHANGELOG.md'),
      `# Changelog\n\n## ${themeVersion}\n\n### Patch Changes\n\n- Pre-release drift gate check.\n`,
      'utf8',
    );
    if (credential !== undefined) {
      const credDir = join(dir, '.github/verified-host');
      mkdirSync(credDir, { recursive: true });
      writeFileSync(join(credDir, `${verifiedHostVersion}.json`), `${JSON.stringify(credential, null, 2)}\n`, 'utf8');
    }
    return dir;
  }

  it('compares 3-part SemVer strictly (2.100.0 > 2.99.0), fails closed on invalid SemVer, and enforces two-hop URL allowlist', async () => {
    const { upstream } = await loadModules();
    expect(upstream.compareSemver('2.100.0', '2.99.0')).toBe(1);
    expect(() => upstream.compareSemver('2.99', '2.38.0')).toThrow(upstream.UpstreamError);
    expect(() => upstream.compareSemver('invalid', '2.38.0')).toThrow(upstream.UpstreamError);

    const badHostYaml = [
      'version: 2.38.0',
      'files:',
      '  - url: https://evil.example.com/antigravity-public/antigravity-hub/2.38.0-b1/Antigravity.zip',
      `    sha512: ${'A'.repeat(86)}==`,
      '    size: 1234',
    ].join('\n');
    expect(() => upstream.parseUpstreamChannel(badHostYaml, 'mac_arm64')).toThrow(upstream.UpstreamError);
  });

  it('passes when upstream <= verifiedHostVersion and credential is < 7 days old', async () => {
    const { drift } = await loadModules();
    const nowMs = Date.parse('2026-12-06T12:00:00Z');
    const dir = createReleaseSandbox({
      verifiedHostVersion: '2.38.0',
      credential: {
        schema: 1,
        hostVersion: '2.38.0',
        buildId: '2.38.0-1234',
        verifiedAt: '2026-12-02T12:00:00Z',
        watchRunId: '47600000001',
        status: 'passed',
      },
    });
    const res = await drift.evaluateDriftGate({
      rootDir: dir,
      nowMs,
      fetchChannelFn: async () => ({ version: '2.38.0', buildId: '2.38.0-1234' }),
    });
    expect(res.ok).toBe(true);
    expect(res.code).toBe('OK');

    const notes = generateReleaseNotes(dir, '0.3.6');
    expect(notes).toContain('2.38.0');
    expect(notes).toContain('47600000001');
    expect(notes).toContain('v0.2.8');

    const dir050 = createReleaseSandbox({
      verifiedHostVersion: '2.38.0',
      themeVersion: '0.5.0',
      credential: {
        schema: 1,
        hostVersion: '2.38.0',
        buildId: '2.38.0-1234',
        verifiedAt: '2026-12-02T12:00:00Z',
        watchRunId: '47600000002',
        status: 'passed',
      },
    });
    const notes050 = generateReleaseNotes(dir050, '0.5.0', {
      emergencyOverrideReason: 'Hotfix during upstream CDN outage',
      emergencyOverrideActor: 'Django9944',
    });
    expect(notes050).toContain('v0.3.5');
    expect(notes050).toContain('47600000002');
    expect(notes050).toContain('Django9944');
    expect(notes050).toContain('Hotfix during upstream CDN outage');
  });

  it('fails closed on higher upstream version, missing credential, stale >7d credential, and fetch failure unless emergency override is used', async () => {
    const { drift } = await loadModules();
    const nowMs = Date.parse('2026-12-06T12:00:00Z');
    const freshCred = {
      schema: 1,
      hostVersion: '2.38.0',
      buildId: '2.38.0-1234',
      verifiedAt: '2026-12-05T12:00:00Z',
      watchRunId: '47600000001',
      status: 'passed',
    };

    // 1) Upstream version higher -> VERIFICATION_MISSING resolution=run-watch-workflow
    const dirHigher = createReleaseSandbox({ verifiedHostVersion: '2.38.0', credential: freshCred });
    const resHigher = await drift.evaluateDriftGate({
      rootDir: dirHigher,
      nowMs,
      fetchChannelFn: async () => ({ version: '2.39.0', buildId: '2.39.0-1' }),
    });
    expect(resHigher.ok).toBe(false);
    expect(resHigher.message).toContain('VERIFICATION_MISSING resolution=run-watch-workflow');

    // 2) Credential missing -> VERIFICATION_MISSING resolution=run-watch-workflow
    const dirMissing = createReleaseSandbox({ verifiedHostVersion: '2.38.0' });
    const resMissing = await drift.evaluateDriftGate({
      rootDir: dirMissing,
      nowMs,
      fetchChannelFn: async () => ({ version: '2.38.0' }),
    });
    expect(resMissing.ok).toBe(false);
    expect(resMissing.message).toContain('VERIFICATION_MISSING resolution=run-watch-workflow');

    // 3) Stale > 7d -> VERIFICATION_STALE age=8d
    const staleCred = { ...freshCred, verifiedAt: '2026-11-28T10:00:00Z' };
    const dirStale = createReleaseSandbox({ verifiedHostVersion: '2.38.0', credential: staleCred });
    const resStale = await drift.evaluateDriftGate({
      rootDir: dirStale,
      nowMs,
      fetchChannelFn: async () => ({ version: '2.38.0' }),
    });
    expect(resStale.ok).toBe(false);
    expect(resStale.message).toMatch(/VERIFICATION_STALE age=\d+d/);

    // 4) Fetch error -> fail closed
    const resFetchErr = await drift.evaluateDriftGate({
      rootDir: dirHigher,
      nowMs,
      fetchChannelFn: async () => {
        throw new Error('upstream 503');
      },
    });
    expect(resFetchErr.ok).toBe(false);
    expect(resFetchErr.code).toBe('UPSTREAM_FETCH_FAILED');

    // 5) Emergency override via workflow_dispatch passes with audit record
    const resOverride = await drift.evaluateDriftGate({
      rootDir: dirHigher,
      nowMs,
      eventName: 'workflow_dispatch',
      emergencyOverrideReason: 'Emergency CVE patch while upstream endpoint is down',
      actor: 'Django9944',
      fetchChannelFn: async () => {
        throw new Error('upstream 503');
      },
    });
    expect(resOverride.ok).toBe(true);
    expect(resOverride.overridden).toBe(true);
    expect(readFileSync(join(dirHigher, 'manifest.json'), 'utf8')).toContain('2.38.0');
  });
});
