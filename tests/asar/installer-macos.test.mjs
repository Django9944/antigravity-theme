#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAsarSuite } from './harness.mjs';
import {
  assertStockBackupMetadata,
  copyInstallerSandboxBundle,
  createSyntheticAsar,
  INS01_ANCHORLESS_UTILS,
  INS01_STOCK_UTILS,
  INS01_UNSTRIPPABLE_UTILS,
  MANIFEST_PATH,
  PY_PATCHER,
  python3Available,
  ROOT,
  runPatcher,
  sha256,
  shQuote,
  UPDATER,
  writeFakeInfoPlist,
  writeLaunchctlStub,
} from './test-helpers.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const { tmpDir, test, finish } = createAsarSuite('ag-asar-mac-');
try {
  if (process.platform === 'darwin' || process.platform === 'linux') {
    test('Unix install.sh probes runtime with AGT_NODE_OK + timeout, skips probes for non-engine modes, and parses updater --format env in one shot (INS-02, INS-07)', () => {
      const updater = require(UPDATER);
      assert.equal(typeof updater.formatEnvLines, 'function', 'updater must export formatEnvLines');
      const envText = updater.formatEnvLines({
        REPO: 'Django9944/antigravity-theme',
        HAS_UPDATE: true,
        SUMMARY_LINE: ['line 1', 'line\n2'],
      });
      assert.ok(envText.includes('REPO=Django9944/antigravity-theme\n'));
      assert.ok(envText.includes('HAS_UPDATE=1\n'));
      assert.ok(envText.includes('SUMMARY_LINE=line 2\n'));

      const probeBox = path.join(tmpDir, 'UnixProbeBox');
      const fakeApp = path.join(probeBox, 'SleepApp.app');
      const fakeMac = path.join(fakeApp, 'Contents', 'MacOS');
      const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
      const fakeUserData = path.join(probeBox, 'UserData');
      const fakeHome = path.join(probeBox, 'Home');
      const badNodeDir = path.join(probeBox, 'bad-node');
      const realNodeDir = path.join(probeBox, 'real-node');
      fs.mkdirSync(fakeMac, { recursive: true });
      fs.mkdirSync(fakeRes, { recursive: true });
      fs.mkdirSync(fakeUserData, { recursive: true });
      fs.mkdirSync(fakeHome, { recursive: true });
      fs.mkdirSync(badNodeDir, { recursive: true });
      fs.mkdirSync(realNodeDir, { recursive: true });
      fs.writeFileSync(
        path.join(fakeRes, 'app.asar'),
        createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n'),
      );

      // Fake Antigravity binary ignores ELECTRON_RUN_AS_NODE and sleeps 60s
      const sleepBin = path.join(fakeMac, 'Antigravity');
      fs.writeFileSync(
        sleepBin,
        '#!/bin/sh\n[ -n "$AG_PROBE_HIT_FILE" ] && echo sleep-app >> "$AG_PROBE_HIT_FILE"\nsleep 60\n',
        { mode: 0o755 },
      );
      // First node on PATH exits 0 without emitting AGT_NODE_OK
      fs.writeFileSync(
        path.join(badNodeDir, 'node'),
        '#!/bin/sh\n[ -n "$AG_PROBE_HIT_FILE" ] && echo bad-node >> "$AG_PROBE_HIT_FILE"\nexit 0\n',
        { mode: 0o755 },
      );
      // Second node on PATH wraps real Node.js
      fs.writeFileSync(path.join(realNodeDir, 'node'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });

      const probeEnv = {
        ...process.env,
        HOME: fakeHome,
        AG_USER_DATA_DIR: fakeUserData,
        AG_LAUNCHCTL_BIN: writeLaunchctlStub(path.join(probeBox, 'launchctl')).stubPath,
        AG_PROBE_TIMEOUT_SEC: '1',
        PATH: `${badNodeDir}:${realNodeDir}:/usr/bin:/bin`,
      };

      const t0 = Date.now();
      const docRes = spawnSync(
        'bash',
        [path.join(ROOT, 'install.sh'), '--doctor', '--app-path', fakeApp, '--non-interactive'],
        {
          encoding: 'utf8',
          env: probeEnv,
          timeout: 15000,
        },
      );
      const elapsedMs = Date.now() - t0;
      assert.equal(docRes.status, 0, `doctor failed:\n${docRes.stdout}\n${docRes.stderr}`);
      assert.ok(elapsedMs < 12000, `probe must time out quickly instead of sleeping 60s (took ${elapsedMs}ms)`);
      assert.match(
        docRes.stdout,
        /Runtime:\s+.*real-node\/node/,
        'must skip silent fake node and fall back to real-node',
      );

      // Non-engine mode (--disable-auto-heal) must not probe the sleeping binary even with a 60s timeout
      const noProbeHitFile = path.join(probeBox, 'no-probe-hits.log');
      const noProbeEnv = {
        ...probeEnv,
        AG_PROBE_HIT_FILE: noProbeHitFile,
        AG_PROBE_TIMEOUT_SEC: '60',
        PATH: `${badNodeDir}:/usr/bin:/bin`,
      };
      const t1 = Date.now();
      const disRes = spawnSync(
        'bash',
        [path.join(ROOT, 'install.sh'), '--disable-auto-heal', '--app-path', fakeApp, '--non-interactive'],
        { encoding: 'utf8', env: noProbeEnv, timeout: 15000 },
      );
      const disElapsed = Date.now() - t1;
      assert.equal(disRes.status, 0, `disable-auto-heal failed:\n${disRes.stdout}\n${disRes.stderr}`);
      assert.ok(!fs.existsSync(noProbeHitFile), 'non-engine mode must never invoke runtime probe candidates');
      assert.ok(disElapsed < 12000, `non-engine mode must skip runtime probe (took ${disElapsed}ms)`);

      // --update parses updater output in one runtime invocation per command (check + download), no extra -e JSON.parse spawns
      const updPkg = path.join(probeBox, 'upd-pkg');
      const updCore = path.join(updPkg, 'core');
      const updRuntime = path.join(updPkg, 'dist', 'runtime');
      const updStage = path.join(probeBox, 'upd-stage');
      const updStageRuntime = path.join(updStage, 'dist', 'runtime');
      fs.mkdirSync(updCore, { recursive: true });
      fs.mkdirSync(updRuntime, { recursive: true });
      fs.mkdirSync(updStageRuntime, { recursive: true });
      copyInstallerSandboxBundle(updPkg, 'install.sh');
      fs.copyFileSync(path.join(ROOT, 'dist', 'runtime', 'current.css'), path.join(updStageRuntime, 'current.css'));
      fs.copyFileSync(path.join(ROOT, 'dist', 'runtime', 'current.js'), path.join(updStageRuntime, 'current.js'));
      const manifestObj = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      fs.writeFileSync(
        path.join(updPkg, 'manifest.json'),
        JSON.stringify({ ...manifestObj, version: 'v0.2.7' }, null, 2),
      );
      fs.writeFileSync(
        path.join(updStage, 'manifest.json'),
        JSON.stringify({ ...manifestObj, version: 'v0.2.8' }, null, 2),
      );

      // Inject the fake patched app.asar so --update takes the hot-update path
      const patchRes = runPatcher(['inject', path.join(fakeRes, 'app.asar'), path.join(fakeRes, 'app.patched.asar')]);
      assert.equal(patchRes.status, 0);
      fs.copyFileSync(path.join(fakeRes, 'app.patched.asar'), path.join(fakeRes, 'app.asar'));

      // Stub core/updater.js using the real formatEnvLines helper so --format env is exercised end-to-end
      fs.writeFileSync(
        path.join(updCore, 'updater.js'),
        [
          `'use strict';`,
          `const realUpdater = require(${JSON.stringify(UPDATER)});`,
          `const args = process.argv.slice(2);`,
          `const cmd = args[0];`,
          `if (!args.includes('--format') && cmd !== 'apply') { console.error('expected --format env'); process.exit(9); }`,
          `if (cmd === 'check') {`,
          `  process.stdout.write(realUpdater.formatEnvLines({`,
          `    REPO: 'Django9944/antigravity-theme',`,
          `    CURRENT_VERSION: 'v0.2.7',`,
          `    REMOTE_TAG: 'v0.2.8',`,
          `    HAS_UPDATE: true,`,
          `    PUBLISHED_AT: '2026-12-01',`,
          `    HTML_URL: 'https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.8',`,
          `    SUMMARY_LINE: ['Signed update test']`,
          `  }));`,
          `} else if (cmd === 'download') {`,
          `  process.stdout.write(realUpdater.formatEnvLines({`,
          `    REMOTE_TAG: 'v0.2.8',`,
          `    OLD_VERSION: 'v0.2.7',`,
          `    NEW_VERSION: 'v0.2.8',`,
          `    OLD_HOOK_VERSION: ${JSON.stringify(manifestObj.hookVersion)},`,
          `    NEW_HOOK_VERSION: ${JSON.stringify(manifestObj.hookVersion)},`,
          `    HOOK_CHANGED: false,`,
          `    SIGNATURE_VERIFIED: true,`,
          `    SIGNING_KEY_ID: '2026-11',`,
          `    CHECKSUM_VERIFIED: true,`,
          `    STAGING_DIR: ${JSON.stringify(updStage)}`,
          `  }));`,
          `} else if (cmd === 'apply') {`,
          `  console.log('APPLY_OK');`,
          `} else { process.exit(1); }`,
        ].join('\n'),
        'utf8',
      );

      // Count every node invocation (excluding the initial AGT_NODE_OK probe)
      const countFile = path.join(probeBox, 'node-calls.log');
      const countDir = path.join(probeBox, 'count-node');
      fs.mkdirSync(countDir, { recursive: true });
      fs.writeFileSync(
        path.join(countDir, 'node'),
        `#!/bin/sh\nif [ "\${1:-}" != "-e" ] || [ "\${2:-}" != "process.stdout.write('AGT_NODE_OK')" ]; then printf '%s\\n' "$*" >> "${countFile}"; fi\nexec "${process.execPath}" "$@"\n`,
        { mode: 0o755 },
      );
      const updRes = spawnSync(
        'bash',
        [path.join(updPkg, 'install.sh'), '--update', '--app-path', fakeApp, '--non-interactive'],
        {
          encoding: 'utf8',
          env: { ...probeEnv, PATH: `${countDir}:/usr/bin:/bin` },
        },
      );
      assert.equal(updRes.status, 0, `install.sh --update failed:\n${updRes.stdout}\n${updRes.stderr}`);
      const nodeCalls = fs.readFileSync(countFile, 'utf8').trim().split('\n').filter(Boolean);
      assert.equal(
        nodeCalls.length,
        4,
        `expected exactly 4 runtime calls (check, download, inspect, apply), got ${nodeCalls.length}:\n${nodeCalls.join('\n')}`,
      );
    });

    test('Unix install.sh --update checks target write permissions before downloading and hot-updates v3 with read-only app bundle (UPD-03, UPD-04)', () => {
      if (typeof process.getuid === 'function' && process.getuid() === 0) {
        console.log('[SKIP] running as root: read-only directory checks skipped');
        return;
      }
      const box = fs.mkdtempSync(path.join(tmpDir, 'upd-perm-'));
      const fakeApp = path.join(box, 'Antigravity.app');
      const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
      const fakeUserData = path.join(box, 'UserData');
      const userThemeDir = path.join(fakeUserData, 'custom-theme');
      const fakeHome = path.join(box, 'Home');
      const engineDir = path.join(box, 'Engine');
      const pkgDir = path.join(box, 'Pkg');
      const pkgCore = path.join(pkgDir, 'core');
      const pkgRuntime = path.join(pkgDir, 'dist', 'runtime');
      const stageDir = path.join(box, 'Stage');
      const stageCore = path.join(stageDir, 'core');
      const stageRuntime = path.join(stageDir, 'dist', 'runtime');
      for (const d of [fakeRes, userThemeDir, fakeHome, pkgCore, pkgRuntime, stageCore, stageRuntime]) {
        fs.mkdirSync(d, { recursive: true });
      }

      const cleanBuf = createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n');
      const cleanPath = path.join(box, 'clean.asar');
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(cleanPath, cleanBuf);
      assert.equal(runPatcher(['inject', cleanPath, fakeAsar]).status, 0);
      const patchedSha = sha256(fs.readFileSync(fakeAsar));

      copyInstallerSandboxBundle(pkgDir, 'install.sh');
      copyInstallerSandboxBundle(stageDir, 'install.sh');
      const manifestObj = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      fs.writeFileSync(
        path.join(pkgDir, 'manifest.json'),
        JSON.stringify({ ...manifestObj, version: 'v0.3.0', hookVersion: 'v3' }, null, 2),
      );
      fs.writeFileSync(
        path.join(stageDir, 'manifest.json'),
        JSON.stringify({ ...manifestObj, version: 'v0.3.1', hookVersion: 'v3' }, null, 2),
      );
      fs.writeFileSync(path.join(stageRuntime, 'current.css'), '/* v0.3.1 css */');
      fs.writeFileSync(path.join(stageRuntime, 'current.js'), '/* v0.3.1 js */');
      fs.writeFileSync(path.join(userThemeDir, 'current.css'), '/* v0.3.0 css */');
      fs.writeFileSync(path.join(userThemeDir, 'current.js'), '/* v0.3.0 js */');

      const downloadMarker = path.join(box, 'download-called');
      const stubUpdater = [
        `'use strict';`,
        `const fs = require('node:fs');`,
        `const realUpdater = require(${JSON.stringify(UPDATER)});`,
        `const args = process.argv.slice(2);`,
        `const cmd = args[0];`,
        `if (cmd === 'check') {`,
        `  process.stdout.write(realUpdater.formatEnvLines({ REPO: 'Django9944/antigravity-theme', CURRENT_VERSION: 'v0.3.0', REMOTE_TAG: 'v0.3.1', HAS_UPDATE: true, SUMMARY_LINE: 'hot update' }));`,
        `} else if (cmd === 'download') {`,
        `  fs.writeFileSync(${JSON.stringify(downloadMarker)}, 'called');`,
        `  process.stdout.write(realUpdater.formatEnvLines({ REMOTE_TAG: 'v0.3.1', OLD_VERSION: 'v0.3.0', NEW_VERSION: 'v0.3.1', OLD_HOOK_VERSION: 'v3', NEW_HOOK_VERSION: 'v3', HOOK_CHANGED: false, SIGNATURE_VERIFIED: true, SIGNING_KEY_ID: '2026-11', CHECKSUM_VERIFIED: true, STAGING_DIR: ${JSON.stringify(stageDir)} }));`,
        `} else if (cmd === 'apply') {`,
        `  const themeDirs = args.slice(5);`,
        `  realUpdater.applyUpdate(args[3], args[4], themeDirs, { platform: 'macos' });`,
        `  console.log('APPLY_OK');`,
        `} else { process.exit(1); }`,
      ].join('\n');
      fs.writeFileSync(path.join(pkgCore, 'updater.js'), stubUpdater);
      fs.writeFileSync(path.join(stageCore, 'updater.js'), stubUpdater);

      const runEnv = {
        ...process.env,
        HOME: fakeHome,
        AG_USER_DATA_DIR: fakeUserData,
        AG_ENGINE_DIR: engineDir,
        AG_LAUNCHCTL_BIN: writeLaunchctlStub(path.join(box, 'launchctl')).stubPath,
        AG_LAUNCH_AGENTS_DIR: path.join(fakeHome, 'Library', 'LaunchAgents'),
      };

      // A) Unwritable userThemeDir fails exit 3 BEFORE download runs
      fs.chmodSync(userThemeDir, 0o555);
      try {
        const blockedRes = spawnSync(
          'bash',
          [path.join(pkgDir, 'install.sh'), '--update', '--app-path', fakeApp, '--non-interactive'],
          {
            encoding: 'utf8',
            env: runEnv,
          },
        );
        assert.equal(
          blockedRes.status,
          3,
          `unwritable target must exit 3:\n${blockedRes.stdout}\n${blockedRes.stderr}`,
        );
        assert.equal(fs.existsSync(downloadMarker), false, 'download must not run when target dir is unwritable');
      } finally {
        fs.chmodSync(userThemeDir, 0o755);
      }

      // B) Read-only app bundle still lets v3 hot-update succeed without touching app.asar
      fs.chmodSync(fakeRes, 0o555);
      try {
        const hotRes = spawnSync(
          'bash',
          [path.join(pkgDir, 'install.sh'), '--update', '--app-path', fakeApp, '--non-interactive'],
          {
            encoding: 'utf8',
            env: runEnv,
          },
        );
        assert.equal(
          hotRes.status,
          0,
          `v3 hot update with read-only app bundle failed:\n${hotRes.stdout}\n${hotRes.stderr}`,
        );
        assert.equal(fs.existsSync(downloadMarker), true, 'download should run when writable targets pass precheck');
        assert.equal(fs.readFileSync(path.join(userThemeDir, 'current.css'), 'utf8'), '/* v0.3.1 css */');
        assert.equal(sha256(fs.readFileSync(fakeAsar)), patchedSha, 'v3 hot update must not modify app.asar');
      } finally {
        fs.chmodSync(fakeRes, 0o755);
      }
    });

    test('Unix install.sh end-to-end sandbox install -> doctor -> uninstall -> auto-heal', () => {
      const fakeApp = path.join(tmpDir, 'FakeAntigravity.app');
      const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
      const fakeUserData = path.join(tmpDir, 'UserData');
      fs.mkdirSync(fakeRes, { recursive: true });
      const stockBuf = createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n');
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, stockBuf);

      // Sandbox HOME + launchctl stub keep doctor/auto-heal away from the real LaunchAgents and launchd;
      // no retry delay and no osascript notification for the anchor-less auto-heal run below.
      const fakeHome = path.join(tmpDir, 'E2EHome');
      fs.mkdirSync(fakeHome, { recursive: true });
      const env = {
        ...process.env,
        HOME: fakeHome,
        AG_USER_DATA_DIR: fakeUserData,
        AG_LAUNCHCTL_BIN: writeLaunchctlStub(path.join(tmpDir, 'E2ELaunchctl')).stubPath,
        AG_AUTOHEAL_RETRY_DELAY: '0',
        AG_NO_NOTIFY: '1',
      };
      const baseArgs = [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive'];

      const staleAppTheme = path.join(fakeRes, 'custom-theme');
      fs.mkdirSync(staleAppTheme, { recursive: true });
      fs.writeFileSync(path.join(staleAppTheme, 'stale.txt'), 'old v2 payload');

      let r = spawnSync('bash', [...baseArgs, '--install'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, `install.sh --install failed:\n${r.stdout}\n${r.stderr}`);
      assert.ok(!fs.existsSync(staleAppTheme), 'Hook v3 install must delete legacy Contents/Resources/custom-theme');
      assert.ok(fs.existsSync(path.join(fakeUserData, 'custom-theme', 'current.css')));
      assert.ok(fs.existsSync(path.join(fakeUserData, 'custom-theme', 'current.js')));

      // Idempotent reinstall succeeds cleanly
      r = spawnSync('bash', [...baseArgs, '--install'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, `install.sh idempotent reinstall failed:\n${r.stdout}\n${r.stderr}`);

      r = spawnSync('bash', [...baseArgs, '--doctor'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, `install.sh --doctor failed:\n${r.stdout}\n${r.stderr}`);
      assert.ok(r.stdout.includes('PATCHED_V4'));

      r = spawnSync('bash', [...baseArgs, '--uninstall'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, `install.sh --uninstall failed:\n${r.stdout}\n${r.stderr}`);
      assert.equal(
        sha256(fs.readFileSync(fakeAsar)),
        sha256(stockBuf),
        'uninstalled ASAR must match stock byte-for-byte',
      );
      const unixE2ETheme = path.join(fakeUserData, 'custom-theme');
      assert.ok(!fs.existsSync(path.join(unixE2ETheme, 'current.css')), 'current.css should be removed on uninstall');
      assert.ok(!fs.existsSync(path.join(unixE2ETheme, 'current.js')), 'current.js should be removed on uninstall');
      assert.ok(
        !fs.existsSync(path.join(unixE2ETheme, 'integrity.json')),
        'integrity.json should be removed on uninstall',
      );
      assert.ok(fs.existsSync(path.join(unixE2ETheme, 'prefs.json')), 'uninstall must preserve prefs.json');

      r = spawnSync('bash', [...baseArgs, '--enable-auto-heal'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, `install.sh --enable-auto-heal failed:\n${r.stdout}\n${r.stderr}`);
      r = spawnSync('bash', [...baseArgs, '--auto-heal'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, `install.sh --auto-heal (CLEAN) failed:\n${r.stdout}\n${r.stderr}`);
      const healedHash = sha256(fs.readFileSync(fakeAsar));
      assert.notEqual(healedHash, sha256(stockBuf));

      r = spawnSync('bash', [...baseArgs, '--auto-heal'], { encoding: 'utf8', env });
      assert.equal(r.status, 0);
      assert.equal(sha256(fs.readFileSync(fakeAsar)), healedHash);

      const badBuf = createSyntheticAsar('function noAnchor() {}\n');
      fs.writeFileSync(fakeAsar, badBuf);
      r = spawnSync('bash', [...baseArgs, '--auto-heal'], { encoding: 'utf8', env });
      assert.equal(r.status, 2);
      assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(badBuf));

      // F12: install.sh must preserve ORIG_ARGS across sudo re-exec safely under set -u
      const shText = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
      const runtimeShText = fs.readFileSync(path.join(ROOT, 'lib', 'runtime.sh'), 'utf8');
      assert.ok(shText.includes('ORIG_ARGS=("$@")'), 'install.sh must capture ORIG_ARGS before shift loop');
      assert.ok(
        runtimeShText.includes('\x24{ORIG_ARGS[@]+"\x24{ORIG_ARGS[@]}"}'),
        'lib/runtime.sh must guard empty ORIG_ARGS for macOS Bash 3.2',
      );

      // F19: Python fallback matches JS patcher lifecycle, bounds checks, and read-back verify
      assert.ok(!shText.includes("<<'PY_EOF'"), 'install.sh must delegate Python fallback to core/asar_patcher.py');
      assert.ok(fs.existsSync(PY_PATCHER), 'core/asar_patcher.py must exist');
      if (!python3Available()) {
        console.log('[SKIP] python3 unavailable: F19 Python lifecycle check');
      } else {
        const pyClean = path.join(tmpDir, 'py-clean.asar');
        const pyPatched = path.join(tmpDir, 'py-patched.asar');
        const pyStripped = path.join(tmpDir, 'py-stripped.asar');
        fs.writeFileSync(pyClean, stockBuf);

        let pyRes = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inspect', pyClean], { encoding: 'utf8' });
        assert.equal(pyRes.status, 0, `Python inspect failed: ${pyRes.stderr}`);
        assert.equal(pyRes.stdout.trim(), 'CLEAN');
        pyRes = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', pyClean, pyPatched], { encoding: 'utf8' });
        assert.equal(pyRes.status, 0, pyRes.stderr);
        assert.equal(
          spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'verify-patched', pyPatched], { encoding: 'utf8' }).status,
          0,
        );
        const pyDoc = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'doctor', pyPatched], { encoding: 'utf8' });
        assert.equal(pyDoc.status, 0, pyDoc.stderr);
        assert.ok(pyDoc.stdout.includes('Bounds OK      : True'));
        pyRes = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'strip', pyPatched, pyStripped], { encoding: 'utf8' });
        assert.equal(pyRes.status, 0, pyRes.stderr);
        assert.equal(sha256(fs.readFileSync(pyStripped)), sha256(stockBuf));
      }
    });
  }

  if (process.platform === 'darwin' || process.platform === 'linux') {
    // plutil only exists on macOS; elsewhere install.sh records the host version as "unknown".
    const plistHostVersion = (version) => (process.platform === 'darwin' ? version : 'unknown');
    const makeUnixSandbox = (name, asarBuf, shortVersion) => {
      const fakeApp = path.join(tmpDir, `${name}.app`);
      const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
      const fakeUserData = path.join(tmpDir, `${name}-UserData`);
      const fakeHome = path.join(tmpDir, `${name}-Home`);
      fs.mkdirSync(fakeRes, { recursive: true });
      fs.mkdirSync(fakeHome, { recursive: true });
      writeFakeInfoPlist(fakeApp, shortVersion);
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, asarBuf);
      const env = { ...process.env, HOME: fakeHome, AG_USER_DATA_DIR: fakeUserData };
      const baseArgs = [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive'];
      const backup = path.join(fakeUserData, 'custom-theme-backup', 'app.asar.stock');
      return {
        fakeApp,
        fakeRes,
        fakeAsar,
        fakeUserData,
        userThemeDir: path.join(fakeUserData, 'custom-theme'),
        backup,
        backupMeta: `${backup}.json`,
        run: (...args) => spawnSync('bash', [...baseArgs, ...args], { encoding: 'utf8', env }),
      };
    };
    const output = (r) => `${r.stdout}\n${r.stderr}`;

    test('install.sh writes app.asar.stock.json whenever it creates, refreshes or heals app.asar.stock (INS-01)', () => {
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const sb = makeUnixSandbox('Ins01Meta', stockBuf, '2.36.0');

      let r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh --install failed:\n${output(r)}`);
      assert.equal(sha256(fs.readFileSync(sb.backup)), sha256(stockBuf));
      assertStockBackupMetadata(sb.backupMeta, stockBuf, plistHostVersion('2.36.0'));

      // Host update kept the anchor: the CLEAN app.asar refreshes the backup and its metadata.
      const updatedBuf = createSyntheticAsar(`${INS01_STOCK_UTILS}// host 2.37.0 build\n`);
      fs.writeFileSync(sb.fakeAsar, updatedBuf);
      writeFakeInfoPlist(sb.fakeApp, '2.37.0');
      r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh refresh failed:\n${output(r)}`);
      assert.equal(sha256(fs.readFileSync(sb.backup)), sha256(updatedBuf));
      assertStockBackupMetadata(sb.backupMeta, updatedBuf, plistHostVersion('2.37.0'));

      // Backup lost while patched: the strip-based heal rebuilds it and writes fresh metadata.
      fs.rmSync(sb.backup);
      fs.rmSync(sb.backupMeta);
      r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh heal failed:\n${output(r)}`);
      assert.equal(sha256(fs.readFileSync(sb.backup)), sha256(updatedBuf));
      assertStockBackupMetadata(sb.backupMeta, updatedBuf, plistHostVersion('2.37.0'));

      // Strip succeeds: app.asar is rebuilt from the current host file and backup + metadata are removed.
      r = sb.run('--uninstall');
      assert.equal(r.status, 0, `install.sh --uninstall failed:\n${output(r)}`);
      assert.equal(
        sha256(fs.readFileSync(sb.fakeAsar)),
        sha256(updatedBuf),
        'strip must restore the current host byte-for-byte',
      );
      assert.ok(!fs.existsSync(sb.backup), 'app.asar.stock must be deleted after a successful strip');
      assert.ok(!fs.existsSync(sb.backupMeta), 'app.asar.stock.json must be deleted after a successful strip');
    });

    test('install.sh uninstall never writes app.asar when it has no hook marker (CLEAN or anchor-less host update) (INS-01, CP-1)', () => {
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const sb = makeUnixSandbox('Ins01NoHook', stockBuf, '2.36.0');

      let r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh --install failed:\n${output(r)}`);
      assert.ok(fs.existsSync(sb.backup));

      // Host auto-update replaced app.asar and moved the anchor.
      const anchorlessBuf = createSyntheticAsar(INS01_ANCHORLESS_UTILS);
      fs.writeFileSync(sb.fakeAsar, anchorlessBuf);
      r = sb.run('--uninstall');
      assert.equal(r.status, 0, `install.sh --uninstall (anchor-less host) failed:\n${output(r)}`);
      assert.equal(
        sha256(fs.readFileSync(sb.fakeAsar)),
        sha256(anchorlessBuf),
        'anchor-less updated host must stay byte-identical',
      );
      assert.ok(!fs.existsSync(sb.backup), 'stale app.asar.stock must be deleted');
      assert.ok(!fs.existsSync(sb.backupMeta), 'stale app.asar.stock.json must be deleted');
      assert.ok(!fs.existsSync(path.join(sb.userThemeDir, 'current.css')), 'userData current.css cleanup must run');
      assert.ok(!fs.existsSync(path.join(sb.userThemeDir, 'current.js')), 'userData current.js cleanup must run');
      assert.ok(
        !fs.existsSync(path.join(sb.userThemeDir, 'integrity.json')),
        'userData integrity.json cleanup must run',
      );

      // Host auto-update that kept the anchor (CLEAN): same rule.
      fs.writeFileSync(sb.fakeAsar, stockBuf);
      r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh reinstall failed:\n${output(r)}`);
      const cleanUpdateBuf = createSyntheticAsar(`${INS01_STOCK_UTILS}// host 2.37.0 build\n`);
      fs.writeFileSync(sb.fakeAsar, cleanUpdateBuf);
      r = sb.run('--uninstall');
      assert.equal(r.status, 0, `install.sh --uninstall (CLEAN host) failed:\n${output(r)}`);
      assert.equal(
        sha256(fs.readFileSync(sb.fakeAsar)),
        sha256(cleanUpdateBuf),
        'CLEAN updated host must stay byte-identical',
      );
      assert.ok(!fs.existsSync(sb.backup));
      assert.ok(!fs.existsSync(sb.backupMeta));
    });

    test('install.sh uninstall falls back to app.asar.stock only when strip fails and the backup is confirmed for the current host (INS-01, CP-2)', () => {
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const sb = makeUnixSandbox('Ins01StripFail', stockBuf, '2.36.0');

      let r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh --install failed:\n${output(r)}`);
      const patchedBuf = fs.readFileSync(sb.fakeAsar);
      const brokenBuf = createSyntheticAsar(INS01_UNSTRIPPABLE_UTILS);
      fs.writeFileSync(sb.fakeAsar, brokenBuf);

      const expectRefusal = (label) => {
        const res = sb.run('--uninstall');
        assert.notEqual(res.status, 0, `${label}: uninstall must fail:\n${output(res)}`);
        assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(brokenBuf), `${label}: app.asar must stay untouched`);
        assert.ok(fs.existsSync(sb.backup), `${label}: backup must be kept`);
        assert.ok(fs.existsSync(sb.userThemeDir), `${label}: no further cleanup after a refusal`);
      };

      // (b) The host version changed since the backup was taken.
      writeFakeInfoPlist(sb.fakeApp, '2.37.0');
      expectRefusal('host version mismatch');
      writeFakeInfoPlist(sb.fakeApp, '2.36.0');

      assert.ok(fs.existsSync(sb.backupMeta), 'install must have written app.asar.stock.json');
      const metaRaw = fs.readFileSync(sb.backupMeta, 'utf8');
      const meta = JSON.parse(metaRaw);
      const writeMeta = (patch) =>
        fs.writeFileSync(sb.backupMeta, `${JSON.stringify({ ...meta, ...patch }, null, 2)}\n`);

      // A backup without metadata is "version unconfirmed".
      fs.rmSync(sb.backupMeta);
      expectRefusal('missing metadata');

      // Metadata SHA-256 does not describe the backup file.
      writeMeta({ asarSha256: '0'.repeat(64) });
      expectRefusal('SHA-256 mismatch');

      // "unknown" never counts as a confirmed version, even if both sides say so.
      writeMeta({ hostVersion: 'unknown' });
      writeFakeInfoPlist(sb.fakeApp, 'unknown');
      expectRefusal('unknown host version');
      writeFakeInfoPlist(sb.fakeApp, '2.36.0');

      // The backup itself must pass verify-clean.
      const stockBackup = fs.readFileSync(sb.backup);
      fs.writeFileSync(sb.backup, patchedBuf);
      writeMeta({ asarSha256: sha256(patchedBuf), sizeBytes: patchedBuf.length });
      expectRefusal('backup not clean');
      fs.writeFileSync(sb.backup, stockBackup);
      fs.writeFileSync(sb.backupMeta, metaRaw);

      // (a) Same host version, matching SHA-256 and a clean backup: restore it.
      r = sb.run('--uninstall');
      if (process.platform === 'darwin') {
        assert.equal(r.status, 0, `install.sh --uninstall (same-version backup) failed:\n${output(r)}`);
        assert.equal(
          sha256(fs.readFileSync(sb.fakeAsar)),
          sha256(stockBuf),
          'app.asar must be restored byte-identical to the stock backup',
        );
        assert.ok(!fs.existsSync(sb.backup));
        assert.ok(!fs.existsSync(sb.backupMeta));
      } else {
        assert.notEqual(r.status, 0, `without plutil the backup version stays unconfirmed:\n${output(r)}`);
        assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(brokenBuf));
      }
    });

    test('install.sh uninstall leaves an unparseable app.asar untouched and exits 1 without further cleanup (INS-01)', () => {
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const sb = makeUnixSandbox('Ins01Unparseable', stockBuf, '2.36.0');

      let r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh --install failed:\n${output(r)}`);
      const garbage = Buffer.from('this is not an asar archive');
      fs.writeFileSync(sb.fakeAsar, garbage);
      r = sb.run('--uninstall');
      assert.equal(r.status, 1, `uninstall must exit 1 for an unparseable app.asar:\n${output(r)}`);
      assert.ok(output(r).includes('--doctor'), 'uninstall must point to --doctor');
      assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(garbage), 'app.asar must stay untouched');
      assert.ok(fs.existsSync(sb.backup), 'backup must be kept');
      assert.ok(fs.existsSync(sb.userThemeDir), 'no further cleanup after an unparseable app.asar');
    });

    test('install.sh writes app.asar.stock atomically and backfills missing app.asar.stock.json for CLEAN backups (INS-05, INS-01)', () => {
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const sb = makeUnixSandbox('Ins05Atomic', stockBuf, '2.36.0');

      // 1) Initial install creates CLEAN backup + metadata.
      let r = sb.run('--install');
      assert.equal(r.status, 0, `initial install failed:\n${output(r)}`);
      assert.ok(fs.existsSync(sb.backupMeta));

      // 2) Pre-0.2.6 CLEAN backup missing app.asar.stock.json: backfill when already PATCHED_V2...
      fs.rmSync(sb.backupMeta);
      r = sb.run('--install');
      assert.equal(r.status, 0, `reinstall backfill (PATCHED_V2) failed:\n${output(r)}`);
      assertStockBackupMetadata(sb.backupMeta, stockBuf, plistHostVersion('2.36.0'));

      // ...and when app.asar is CLEAN with the same hash as app.asar.stock.
      fs.writeFileSync(sb.fakeAsar, stockBuf);
      fs.rmSync(sb.backupMeta);
      r = sb.run('--install');
      assert.equal(r.status, 0, `reinstall backfill (CLEAN same hash) failed:\n${output(r)}`);
      assertStockBackupMetadata(sb.backupMeta, stockBuf, plistHostVersion('2.36.0'));

      // 3) Backup copy failure must leave an existing app.asar.stock untouched with no leftover .tmp files.
      const updatedBuf = createSyntheticAsar(`${INS01_STOCK_UTILS}// host 2.38.0\n`);
      fs.writeFileSync(sb.fakeAsar, updatedBuf);
      const backupDir = path.dirname(sb.backup);
      const beforeBackupSha = sha256(fs.readFileSync(sb.backup));
      fs.chmodSync(backupDir, 0o555);
      try {
        r = sb.run('--install');
        // When running as root (uid 0) chmod 0555 does not block writes; only assert failure on non-root.
        if (typeof process.getuid === 'function' && process.getuid() !== 0) {
          assert.notEqual(r.status, 0, `install must fail when backup dir is read-only:\n${output(r)}`);
          assert.equal(
            sha256(fs.readFileSync(sb.backup)),
            beforeBackupSha,
            'existing app.asar.stock must stay untouched on backup failure',
          );
          assert.ok(
            !fs.readdirSync(backupDir).some((n) => n.includes('.tmp')),
            'failed backup must not leave .tmp files',
          );
        }
      } finally {
        fs.chmodSync(backupDir, 0o755);
      }
    });

    test('install.sh distinguishes EPERM, EACCES, EROFS with exit code 3 and covers full EACCES sandbox path (INS-04)', () => {
      const lockShText = fs.readFileSync(path.join(ROOT, 'lib', 'lock.sh'), 'utf8');
      assert.ok(
        !lockShText.includes('请检查 SIP 或文件系统只读状态'),
        'lib/lock.sh must replace the old generic permission error prompt',
      );
      const region = lockShText.match(/#region WritePermissionHelpers\n([\s\S]*?)\n#endregion WritePermissionHelpers/);
      assert.ok(region, 'lib/lock.sh must keep the self-contained WritePermissionHelpers region');

      const helperPath = path.join(tmpDir, 'write-perm-helpers.sh');
      fs.writeFileSync(helperPath, `${region[1]}\n`, 'utf8');
      const i18nLoad = [
        `source ${shQuote(path.join(ROOT, 'i18n', 'en.sh'))}`,
        `source ${shQuote(path.join(ROOT, 'i18n', 'zh.sh'))}`,
        `source ${shQuote(path.join(ROOT, 'lib', 'i18n.sh'))}`,
        `source ${shQuote(helperPath)}`,
      ].join('; ');

      const unitHarness = [
        i18nLoad,
        'e1="$(classify_write_error_code "mktemp: /Applications/Antigravity.app/Contents/Resources/.agt-write-probe.abc: Operation not permitted")"',
        'e2="$(classify_write_error_code "mktemp: /Applications/Antigravity.app/Contents/Resources/.agt-write-probe.abc: Permission denied")"',
        'e3="$(classify_write_error_code "mktemp: /Volumes/Antigravity/Antigravity.app/Contents/Resources/.agt-write-probe.abc: Read-only file system")"',
        '[ "$e1" = "EPERM" ] || { echo "expected EPERM got $e1" >&2; exit 91; }',
        '[ "$e2" = "EACCES" ] || { echo "expected EACCES got $e2" >&2; exit 92; }',
        '[ "$e3" = "EROFS" ] || { echo "expected EROFS got $e3" >&2; exit 93; }',
        'exit 0',
      ].join('\n');
      const classifyRes = spawnSync('bash', ['-c', unitHarness], { encoding: 'utf8' });
      assert.equal(classifyRes.status, 0, `classify_write_error_code harness failed:\n${output(classifyRes)}`);

      for (const [code, checks] of [
        ['EPERM', ['EPERM', '系统设置 → 隐私与安全性 → App 管理']],
        ['EROFS', ['EROFS', '只读卷', 'SIP']],
        ['EACCES', ['EACCES', 'sudo', '写权限']],
      ]) {
        const subRes = spawnSync(
          'bash',
          ['-c', `${i18nLoad}; die_permission ${code} "/Applications/Antigravity.app/Contents/Resources"`],
          { encoding: 'utf8', env: { ...process.env, AGT_LANG: 'zh' } },
        );
        assert.equal(
          subRes.status,
          3,
          `${code}: die_permission must exit 3 (got ${subRes.status}):\n${output(subRes)}`,
        );
        for (const substr of checks) {
          assert.ok(subRes.stderr.includes(substr), `${code}: stderr must mention "${substr}":\n${subRes.stderr}`);
        }
      }

      // Full sandbox EACCES path
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const sb = makeUnixSandbox('Ins04Perm', stockBuf, '2.36.0');
      const stockSha = sha256(fs.readFileSync(sb.fakeAsar));
      fs.chmodSync(sb.fakeRes, 0o555);
      try {
        if (typeof process.getuid === 'function' && process.getuid() !== 0) {
          const r = sb.run('--install');
          assert.equal(r.status, 3, `EACCES sandbox install must exit 3 (got ${r.status}):\n${output(r)}`);
          const txt = output(r);
          assert.ok(txt.includes('EACCES'), `EACCES sandbox stderr/stdout must mention EACCES:\n${txt}`);
          assert.ok(
            txt.includes('sudo') && /(写权限|directory permissions)/i.test(txt),
            `EACCES sandbox must explain sudo/permissions:\n${txt}`,
          );
          assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), stockSha, 'app.asar must remain untouched on EACCES');
        }
      } finally {
        fs.chmodSync(sb.fakeRes, 0o755);
      }
    });
  }
} finally {
  finish();
}
