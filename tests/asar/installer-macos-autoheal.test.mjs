#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createAsarSuite } from './harness.mjs';
import {
  assertAutoHealResults,
  assertEngineDir,
  copyInstallerSandboxBundle,
  createSyntheticAsar,
  HOOK_BODY_PATH,
  INS01_ANCHORLESS_UTILS,
  INS01_MANIFEST,
  INS01_STOCK_UTILS,
  INSPECT_ATTEMPT_RE,
  LAUNCH_AGENT_HELPER_LABEL,
  LAUNCH_AGENT_LABEL,
  LEGACY_LAUNCH_AGENT_LABEL,
  MANIFEST_PATH,
  PATCHER,
  ROOT,
  readPlistValue,
  runPatcher,
  sha256,
  UPDATER,
  writeAgentPlist,
  writeFakeInfoPlist,
  writeFuseBlockedFramework,
  writeLaunchctlStub,
} from './test-helpers.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const { tmpDir, test, finish } = createAsarSuite('ag-asar-mac-ah-');
try {
  if (process.platform === 'darwin' || process.platform === 'linux') {
    const plistHostVersion = (version) => (process.platform === 'darwin' ? version : 'unknown');
    const output = (r) => `${r.stdout}
${r.stderr}`;
    // HEAL-01..04 / CP-9: every path below is a sandbox; AG_LAUNCH_AGENTS_DIR + AG_LAUNCHCTL_BIN opt the
    // sandbox into agent handling against a launchctl stub, AG_ENGINE_DIR redirects the engine directory.
    const makeAutoHealSandbox = (
      name,
      asarBuf,
      { appParent = 'Applications', engineParent = 'Application Support' } = {},
    ) => {
      const base = path.join(tmpDir, name);
      const fakeApp = path.join(base, appParent, 'Antigravity.app');
      const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
      const fakeHome = path.join(base, 'Home');
      const userData = path.join(base, 'UserData');
      const engineDir = path.join(base, engineParent, 'antigravity-theme', 'engine');
      const launchAgentsDir = path.join(fakeHome, 'Library', 'LaunchAgents');
      fs.mkdirSync(fakeRes, { recursive: true });
      fs.mkdirSync(fakeHome, { recursive: true });
      writeFakeInfoPlist(fakeApp, '2.36.0');
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, asarBuf);
      const stub = writeLaunchctlStub(path.join(base, 'launchctl'));
      const env = {
        ...process.env,
        HOME: fakeHome,
        AG_USER_DATA_DIR: userData,
        AG_ENGINE_DIR: engineDir,
        AG_LAUNCH_AGENTS_DIR: launchAgentsDir,
        AG_LAUNCHCTL_BIN: stub.stubPath,
        AG_AUTOHEAL_RETRY_DELAY: '0',
        AG_NO_NOTIFY: '1',
      };
      delete env.SUDO_UID;
      delete env.SUDO_USER;
      const run = (extraEnv, args) =>
        spawnSync('bash', [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive', ...args], {
          encoding: 'utf8',
          env: { ...env, ...extraEnv },
        });
      return {
        base,
        fakeApp,
        fakeRes,
        fakeAsar,
        fakeHome,
        userData,
        engineDir,
        helperApp: path.join(path.dirname(engineDir), 'AntigravityThemeAutoHeal.app'),
        helperPlist: path.join(launchAgentsDir, `${LAUNCH_AGENT_HELPER_LABEL}.plist`),
        agentPlist: path.join(launchAgentsDir, `${LAUNCH_AGENT_LABEL}.plist`),
        legacyPlist: path.join(launchAgentsDir, `${LEGACY_LAUNCH_AGENT_LABEL}.plist`),
        log: path.join(userData, 'custom-theme-autoheal.log'),
        state: path.join(userData, 'autoheal-notify.state'),
        legacyState: path.join(userData, 'custom-theme-autoheal.state'),
        host: plistHostVersion('2.36.0'),
        stubLog: stub.logPath,
        launchctlCalls: stub.calls,
        run: (...args) => run({}, args),
        runWith: (extraEnv, ...args) => run(extraEnv, args),
      };
    };
    const uid = String(process.getuid());
    const helperExecutable = (helperAppPath) => {
      const plistPath = path.join(helperAppPath, 'Contents', 'Info.plist');
      const execName = readPlistValue(plistPath, 'CFBundleExecutable');
      return path.join(helperAppPath, 'Contents', 'MacOS', execName);
    };
    const assertAgentLoadedViaBootstrap = (calls, sb, label) => {
      const bootout = calls.findIndex((c) => c[0] === 'bootout' && c[1] === `gui/${uid}/${LAUNCH_AGENT_HELPER_LABEL}`);
      const enable = calls.findIndex(
        (c, i) => i > bootout && c[0] === 'enable' && c[1] === `gui/${uid}/${LAUNCH_AGENT_HELPER_LABEL}`,
      );
      const bootstrap = calls.findIndex(
        (c, i) => i > enable && c[0] === 'bootstrap' && c[1] === `gui/${uid}` && c[2] === sb.helperPlist,
      );
      assert.ok(
        bootout >= 0 && enable > bootout && bootstrap > enable,
        `${label}: launchctl must run bootout -> enable -> bootstrap in gui/${uid}:\n${JSON.stringify(calls)}`,
      );
      assert.ok(
        !calls.some((c) => c[0] === 'load' || c[0] === 'unload'),
        `${label}: deprecated launchctl load/unload must not be used`,
      );
    };

    test('install.sh --install preserves auto mode, migrates legacy LaunchAgents to autoheal-helper, and uninstall removes them (HEAL-01, HEAL-02, CP-9)', () => {
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const sb = makeAutoHealSandbox('HealMigrate', stockBuf);
      // Agents left behind by earlier releases point into an extracted folder under ~/Documents.
      const oldScript = path.join(sb.base, 'Documents', 'antigravity-theme', 'install.sh');
      writeAgentPlist(sb.agentPlist, LAUNCH_AGENT_LABEL, oldScript, sb.fakeApp);
      writeAgentPlist(sb.legacyPlist, LEGACY_LAUNCH_AGENT_LABEL, oldScript, sb.fakeApp);

      let r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh --install failed:\n${output(r)}`);
      assertEngineDir(sb.engineDir, 'install.sh');
      assert.ok(fs.existsSync(sb.helperApp), 'existing auto-mode upgrade must create Helper App');
      assert.ok(fs.existsSync(sb.helperPlist), 'existing auto-mode upgrade must create autoheal-helper.plist');
      assert.deepEqual(
        readPlistValue(sb.helperPlist, 'ProgramArguments'),
        [helperExecutable(sb.helperApp)],
        'autoheal-helper.plist must invoke Helper App executable directly',
      );
      assert.deepEqual(readPlistValue(sb.helperPlist, 'WatchPaths'), [sb.fakeAsar]);
      assert.equal(readPlistValue(sb.helperPlist, 'ThrottleInterval'), 10);
      assert.equal(readPlistValue(sb.helperPlist, 'StandardOutPath'), sb.log);
      assert.equal(readPlistValue(sb.helperPlist, 'StandardErrorPath'), sb.log);
      assert.ok(!fs.existsSync(sb.agentPlist), 'old autoheal.plist must be migrated and removed');
      assert.ok(!fs.existsSync(sb.legacyPlist), 'the legacy-label agent must be removed');
      const calls = sb.launchctlCalls();
      assertAgentLoadedViaBootstrap(calls, sb, 'migration');
      assert.ok(
        calls.some((c) => c[0] === 'bootout' && c[1] === `gui/${uid}/${LEGACY_LAUNCH_AGENT_LABEL}`),
        'the legacy agent must be booted out',
      );

      // An agent that already points at the valid Helper App executable is left alone.
      r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh reinstall failed:\n${output(r)}`);
      assert.deepEqual(sb.launchctlCalls(), calls, 'reinstall must not reload an up-to-date helper agent');
      assertEngineDir(sb.engineDir, 'install.sh');

      r = sb.run('--uninstall');
      assert.equal(r.status, 0, `install.sh --uninstall failed:\n${output(r)}`);
      assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(stockBuf));
      assert.ok(!fs.existsSync(sb.engineDir), 'uninstall must remove the engine dir');
      assert.ok(!fs.existsSync(sb.helperApp), 'uninstall must remove AntigravityThemeAutoHeal.app');
      assert.ok(!fs.existsSync(sb.helperPlist), 'uninstall must remove autoheal-helper.plist');
      const uninstallCalls = sb.launchctlCalls().slice(calls.length);
      assert.ok(
        uninstallCalls.some((c) => c[0] === 'bootout' && c[1] === `gui/${uid}/${LAUNCH_AGENT_HELPER_LABEL}`),
        `uninstall must boot out the helper agent:\n${JSON.stringify(uninstallCalls)}`,
      );
      assert.ok(
        !uninstallCalls.some((c) => c[0] === 'load' || c[0] === 'unload'),
        'uninstall must not use launchctl unload',
      );
    });

    test('install.sh --enable-auto-heal XML-escapes helper plist, doctor reports ProgramArguments[0], and disable keeps Helper App (HEAL-03, HEAL-01)', () => {
      const sb = makeAutoHealSandbox('HealEscape', createSyntheticAsar(INS01_STOCK_UTILS), {
        appParent: 'Apps & <Test> Dir',
        engineParent: 'Support & <Engine> Dir',
      });
      let r = sb.run('--enable-auto-heal');
      assert.equal(r.status, 0, `install.sh --enable-auto-heal failed:\n${output(r)}`);
      assertEngineDir(sb.engineDir, 'install.sh');
      const raw = fs.readFileSync(sb.helperPlist, 'utf8');
      assert.ok(
        raw.includes('Apps &amp; &lt;Test&gt; Dir') && raw.includes('Support &amp; &lt;Engine&gt; Dir'),
        `plist values must be XML-escaped:\n${raw}`,
      );
      assert.ok(!raw.includes('<Test>') && !raw.includes('<Engine>'), 'raw < must never reach the plist');
      const expectedHelperBin = helperExecutable(sb.helperApp);
      if (process.platform === 'darwin') {
        const lint = spawnSync('plutil', ['-lint', sb.helperPlist], { encoding: 'utf8' });
        assert.equal(lint.status, 0, `plutil -lint must accept the plist:\n${lint.stdout}${lint.stderr}`);
        const extract = (keyPath) => {
          const res = spawnSync('plutil', ['-extract', keyPath, 'raw', '-o', '-', sb.helperPlist], {
            encoding: 'utf8',
          });
          assert.equal(res.status, 0, `plutil -extract ${keyPath} failed: ${res.stderr}`);
          return res.stdout.replace(/\n$/, '');
        };
        assert.equal(extract('ProgramArguments.0'), expectedHelperBin);
        assert.equal(extract('WatchPaths.0'), sb.fakeAsar);
      }
      assert.deepEqual(readPlistValue(sb.helperPlist, 'ProgramArguments'), [expectedHelperBin]);
      assertAgentLoadedViaBootstrap(sb.launchctlCalls(), sb, 'enable');

      // Under sudo the agent still goes into the invoking user's gui/<SUDO_UID> domain, never root's.
      const callsBeforeSudo = sb.launchctlCalls().length;
      r = sb.runWith({ SUDO_UID: '4242' }, '--enable-auto-heal');
      assert.equal(r.status, 0, `install.sh --enable-auto-heal (SUDO_UID) failed:\n${output(r)}`);
      const sudoCalls = sb.launchctlCalls().slice(callsBeforeSudo);
      assert.ok(
        sudoCalls.some((c) => c[0] === 'bootstrap' && c[1] === 'gui/4242' && c[2] === sb.helperPlist),
        `bootstrap must target gui/$SUDO_UID:\n${JSON.stringify(sudoCalls)}`,
      );
      assert.ok(
        !sudoCalls.some((c) => c.some((arg) => arg === `gui/${uid}` || arg.startsWith(`gui/${uid}/`))),
        'no launchctl call may target the effective uid under sudo',
      );

      // doctor: helper binary target + existence, last exit code via `launchctl print`, last 5 log lines; writes nothing.
      fs.mkdirSync(sb.userData, { recursive: true });
      fs.writeFileSync(sb.log, `${Array.from({ length: 7 }, (_, i) => `doctor-tail-line-${i + 1}`).join('\n')}\n`);
      const snapshot = () => {
        const entries = [];
        const walk = (dir) => {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, entry.name);
            if (p === sb.stubLog) continue;
            if (entry.isDirectory()) walk(p);
            else entries.push(`${p}:${sha256(fs.readFileSync(p))}:${fs.statSync(p).mtimeMs}`);
          }
        };
        walk(sb.base);
        return entries.sort();
      };
      const before = snapshot();
      const callsBefore = sb.launchctlCalls().length;
      r = sb.run('--doctor');
      assert.equal(r.status, 0, `install.sh --doctor failed:\n${output(r)}`);
      assert.deepEqual(snapshot(), before, 'doctor must not write anything');
      assert.ok(
        sb
          .launchctlCalls()
          .slice(callsBefore)
          .every((c) => c[0] === 'print'),
        'doctor may only run launchctl print',
      );
      const helperLine = r.stdout.match(/Helper Binary\s*:\s*(.*) \((exists|missing)\)/);
      assert.ok(helperLine, `doctor must print Helper Binary via ProgramArguments[0]:\n${r.stdout}`);
      assert.equal(helperLine[1], expectedHelperBin);
      assert.equal(helperLine[2], 'exists');
      assert.doesNotMatch(
        r.stdout,
        /<unreadable ProgramArguments>/,
        'autoheal-helper.plist must not report unreadable ProgramArguments',
      );
      assert.match(r.stdout, /Auto-Heal Mode\s*:\s*auto/, 'doctor must report Auto-Heal Mode : auto');
      assert.match(r.stdout, /Helper Exit\s*:\s*126/, 'doctor must parse "last exit code" for Helper Agent');
      for (let i = 3; i <= 7; i++)
        assert.ok(r.stdout.includes(`doctor-tail-line-${i}`), `doctor must print log line ${i}`);
      for (const i of [1, 2])
        assert.doesNotMatch(
          r.stdout,
          new RegExp(`doctor-tail-line-${i}(?!\\d)`),
          `doctor must print only the last 5 log lines (saw line ${i})`,
        );

      const callsBeforeDisable = sb.launchctlCalls().length;
      r = sb.run('--disable-auto-heal');
      assert.equal(r.status, 0, `install.sh --disable-auto-heal failed:\n${output(r)}`);
      assert.ok(!fs.existsSync(sb.helperPlist), 'disable must remove the helper plist');
      assert.ok(fs.existsSync(sb.helperApp), 'disable must preserve AntigravityThemeAutoHeal.app for TCC persistence');
      const disableCalls = sb.launchctlCalls().slice(callsBeforeDisable);
      assert.ok(
        disableCalls.some((c) => c[0] === 'bootout' && c[1] === `gui/${uid}/${LAUNCH_AGENT_HELPER_LABEL}`),
        `disable must boot out the helper agent:\n${JSON.stringify(disableCalls)}`,
      );
      assert.ok(
        !disableCalls.some((c) => c[0] === 'load' || c[0] === 'unload'),
        'disable must not use launchctl unload',
      );
    });

    test('install.sh --auto-heal retries a missing anchor 3 times, logs one timestamped ANCHOR_MISSING line per run and notifies once per result and host (HEAL-03, WIN-03)', () => {
      const anchorlessBuf = createSyntheticAsar(INS01_ANCHORLESS_UTILS);
      const sb = makeAutoHealSandbox('HealAnchor', anchorlessBuf);
      const pair = `ANCHOR_MISSING host=${sb.host}`;

      let r = sb.run('--auto-heal');
      assert.equal(r.status, 2, `anchor-less auto-heal must exit 2:\n${output(r)}`);
      assert.equal(
        (output(r).match(INSPECT_ATTEMPT_RE) || []).length,
        3,
        `a missing anchor must be inspected 3 times:\n${output(r)}`,
      );
      assertAutoHealResults(sb.log, [pair]);
      assert.equal(fs.readFileSync(sb.state, 'utf8'), `${pair}\n`, 'the first failure must be notified and recorded');

      // Same result and host version: a new log line, but no second notification (state file untouched).
      const past = new Date('2001-01-01T00:00:00Z');
      fs.utimesSync(sb.state, past, past);
      r = sb.run('--auto-heal');
      assert.equal(r.status, 2, `repeated anchor-less auto-heal must exit 2:\n${output(r)}`);
      assertAutoHealResults(sb.log, [pair, pair]);
      assert.equal(fs.statSync(sb.state).mtimeMs, past.getTime(), 'an identical failure must not notify again');
      assert.equal(fs.readFileSync(sb.state, 'utf8'), `${pair}\n`);

      if (process.platform === 'darwin') {
        // A new host version is a new failure and is notified again.
        writeFakeInfoPlist(sb.fakeApp, '2.37.0');
        r = sb.run('--auto-heal');
        assert.equal(r.status, 2);
        assertAutoHealResults(sb.log, [pair, pair, 'ANCHOR_MISSING host=2.37.0']);
        assert.equal(fs.readFileSync(sb.state, 'utf8'), 'ANCHOR_MISSING host=2.37.0\n');
      }
      assert.equal(
        sha256(fs.readFileSync(sb.fakeAsar)),
        sha256(anchorlessBuf),
        'auto-heal must never write an anchor-less app.asar',
      );

      // doctor keeps its exit code (2 for a missing anchor) and still reports the auto-heal state.
      r = sb.run('--doctor');
      assert.equal(r.status, 2, `doctor must keep the engine exit code:\n${output(r)}`);
      assert.match(r.stdout, /Auto-Heal Log/, 'doctor must print the auto-heal log tail');
      assert.match(r.stdout, /LaunchAgent\s*:.*not installed/, 'doctor must report a missing agent');
    });

    test('install.sh --auto-heal writes exactly one OK, HEALED, PERMISSION_DENIED or ERROR line per run (HEAL-01, CP-9)', () => {
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const sb = makeAutoHealSandbox('HealResults', stockBuf);
      const currentState = `PATCHED_${INS01_MANIFEST.hookVersion.toUpperCase()}`;

      // A plain install defaults to notify mode and never creates an agent or Helper App nobody asked for.
      let r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh --install failed:\n${output(r)}`);
      assertEngineDir(sb.engineDir, 'install.sh');
      assert.ok(
        !fs.existsSync(sb.helperApp) &&
          !fs.existsSync(sb.helperPlist) &&
          !fs.existsSync(sb.agentPlist) &&
          !fs.existsSync(sb.legacyPlist),
        'install must default to notify mode without creating Helper App or LaunchAgents',
      );
      assert.deepEqual(sb.launchctlCalls(), [], 'install must not touch launchd when no agent exists');

      r = sb.run('--enable-auto-heal');
      assert.equal(r.status, 0, `install.sh --enable-auto-heal failed:\n${output(r)}`);

      r = sb.run('--auto-heal');
      assert.equal(r.status, 0, `auto-heal (already patched) failed:\n${output(r)}`);
      assertAutoHealResults(sb.log, [`OK host=${sb.host}`]);

      fs.writeFileSync(sb.fakeAsar, stockBuf);
      r = sb.run('--auto-heal');
      assert.equal(r.status, 0, `auto-heal (CLEAN) failed:\n${output(r)}`);
      assert.equal(
        runPatcher(['inspect', sb.fakeAsar]).stdout.trim(),
        currentState,
        'auto-heal must re-inject the hook',
      );
      assertAutoHealResults(sb.log, [`OK host=${sb.host}`, `HEALED host=${sb.host}`]);
      assert.ok(!fs.existsSync(sb.state), 'successful runs must not leave a notification state behind');
      const expected = [`OK host=${sb.host}`, `HEALED host=${sb.host}`];

      if (process.getuid() !== 0) {
        // A real write probe catches what `test -w` misses (e.g. macOS App Management denials).
        fs.writeFileSync(sb.fakeAsar, stockBuf);
        fs.chmodSync(sb.fakeRes, 0o555);
        try {
          r = sb.run('--auto-heal');
        } finally {
          fs.chmodSync(sb.fakeRes, 0o755);
        }
        assert.equal(r.status, 3, `auto-heal on a read-only Resources dir must exit 3:\n${output(r)}`);
        assert.equal(
          sha256(fs.readFileSync(sb.fakeAsar)),
          sha256(stockBuf),
          'PERMISSION_DENIED must leave app.asar untouched',
        );
        assert.deepEqual(fs.readdirSync(sb.fakeRes).sort(), ['app.asar'], 'the write probe must clean up after itself');
        expected.push(`PERMISSION_DENIED host=${sb.host}`);
        assertAutoHealResults(sb.log, expected);
        assert.equal(fs.readFileSync(sb.state, 'utf8'), `PERMISSION_DENIED host=${sb.host}\n`);
        const docPerm = sb.run('--doctor');
        assert.match(docPerm.stdout, /TCC Action\s+:.*App Management/);
      } else {
        console.log('[SKIP] running as root: a read-only Resources dir cannot deny writes');
      }

      // die() deep inside the heal (inject refused by the integrity fuse) still writes exactly one ERROR line.
      fs.writeFileSync(sb.fakeAsar, stockBuf);
      writeFuseBlockedFramework(sb.fakeApp);
      r = sb.run('--auto-heal');
      assert.equal(r.status, 1, `auto-heal must exit 1 when inject dies:\n${output(r)}`);
      assert.equal(
        sha256(fs.readFileSync(sb.fakeAsar)),
        sha256(stockBuf),
        'a failed heal must leave app.asar untouched',
      );
      expected.push(`ERROR host=${sb.host}`);
      assertAutoHealResults(sb.log, expected);
      assert.equal(fs.readFileSync(sb.state, 'utf8'), `ERROR host=${sb.host}\n`);
    });

    test('install.sh --auto-heal rotates custom-theme-autoheal.log when over 256 KiB', () => {
      const sb = makeAutoHealSandbox('HealLogRotate', createSyntheticAsar(INS01_STOCK_UTILS));
      assert.equal(sb.run('--install').status, 0);
      fs.mkdirSync(sb.userData, { recursive: true });
      const line = `2026-01-01T00:00:00+00:00 OK host=${sb.host} hook=v3 theme=v0.2.8 ${'x'.repeat(40)}\n`;
      const oversized = line.repeat(Math.ceil((300 * 1024) / Buffer.byteLength(line)));
      fs.writeFileSync(sb.log, oversized, 'utf8');
      assert.ok(fs.statSync(sb.log).size >= 300 * 1024, 'pre-seeded log must exceed 300 KiB');

      const r = sb.run('--auto-heal');
      assert.equal(r.status, 0, `install.sh --auto-heal (log rotation) failed:\n${output(r)}`);
      const rotatedSize = fs.statSync(sb.log).size;
      assert.ok(rotatedSize < 262144, `rotated log (${rotatedSize} bytes) must stay below 262144 bytes`);
      const lines = fs.readFileSync(sb.log, 'utf8').trim().split('\n');
      assert.ok(lines.length <= 201, `rotated log must keep at most 200 prior lines + 1 new line, got ${lines.length}`);
      assert.match(lines[lines.length - 1], new RegExp(` OK host=${sb.host.replace(/\./g, '\\.')}\\b`));
    });

    test('install.sh never replaces or deletes an engine dir it did not create (HEAL-02)', () => {
      const sb = makeAutoHealSandbox('HealForeignEngine', createSyntheticAsar(INS01_STOCK_UTILS));
      fs.mkdirSync(sb.engineDir, { recursive: true });
      fs.writeFileSync(path.join(sb.engineDir, 'unrelated.txt'), 'not an engine copy');
      writeAgentPlist(sb.agentPlist, LAUNCH_AGENT_LABEL, path.join(sb.base, 'Downloads', 'install.sh'), sb.fakeApp);

      let r = sb.run('--install');
      assert.equal(r.status, 0, `install.sh --install must still install the theme:\n${output(r)}`);
      assert.deepEqual(fs.readdirSync(sb.engineDir), ['unrelated.txt'], 'a foreign directory must never be replaced');
      assert.equal(
        readPlistValue(sb.agentPlist, 'ProgramArguments')[1],
        path.join(sb.base, 'Downloads', 'install.sh'),
        'agents must not be pointed at an engine that was not synced',
      );
      assert.deepEqual(sb.launchctlCalls(), []);

      r = sb.run('--uninstall');
      assert.equal(r.status, 0, `install.sh --uninstall failed:\n${output(r)}`);
      assert.deepEqual(fs.readdirSync(sb.engineDir), ['unrelated.txt'], 'a foreign directory must never be deleted');
    });

    test('OPT-26: autoheal state bridges end-to-end into Hook v4, install/uninstall clean state, hot --update reloads engine-files, and >600s live-PID lock reclaims', () => {
      const patcher = require(PATCHER);
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const sb = makeAutoHealSandbox('Opt26E2E', stockBuf);
      assert.equal(sb.run('--install').status, 0);
      assert.equal(sb.run('--enable-auto-heal').status, 0);

      // 1. Auto-heal failure writes autoheal-notify.state and Hook v4 reads it without hardcoding filenames in test
      const anchorlessBuf = createSyntheticAsar(INS01_ANCHORLESS_UTILS);
      fs.writeFileSync(sb.fakeAsar, anchorlessBuf);
      const ahFail = sb.run('--auto-heal');
      assert.equal(ahFail.status, 2);
      assert.ok(fs.existsSync(sb.state), 'auto-heal failure must write autoheal-notify.state');

      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      const hookBody = fs.readFileSync(HOOK_BODY_PATH, 'utf8');
      const runHookOnce = () => {
        const executed = [];
        const listeners = {};
        const sandbox = {
          require: (mod) =>
            mod === 'path' || mod === 'node:path' ? path : mod === 'fs' || mod === 'node:fs' ? fs : require(mod),
          process: { pid: process.pid, platform: process.platform, env: { HOME: sb.base, APPDATA: sb.base } },
          Buffer,
          setTimeout,
          clearTimeout,
          win: {
            isDestroyed: () => false,
            webContents: {
              isDestroyed: () => false,
              on: (ev, fn) => {
                listeners[ev] = fn;
              },
              insertCSS: () => Promise.resolve('css-1'),
              removeInsertedCSS: () => Promise.resolve(),
              executeJavaScript: (js) => {
                executed.push(js);
                return Promise.resolve();
              },
            },
          },
          electron_1: {
            app: { getPath: () => sb.userData, getVersion: () => sb.host },
            dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) },
          },
        };
        vm.runInNewContext(patcher.buildHookBlock(manifest, hookBody, 'exact'), sandbox);
        listeners['dom-ready']();
        return executed[0] || '';
      };
      assert.ok(
        runHookOnce().startsWith(
          `window.__antigravityThemeAutoHealAlert={"code":"ANCHOR_MISSING","host":${JSON.stringify(sb.host)}};\n`,
        ),
        'Hook v4 must consume state file written by install.sh --auto-heal',
      );

      // 2. Manual --install clears both autoheal-notify.state and legacy custom-theme-autoheal.state
      fs.writeFileSync(sb.fakeAsar, stockBuf);
      fs.writeFileSync(sb.legacyState, `PERMISSION_DENIED host=${sb.host}\n`, 'utf8');
      const manualHeal = sb.run('--install');
      assert.equal(manualHeal.status, 0, output(manualHeal));
      assert.ok(!fs.existsSync(sb.state), 'manual --install must clear autoheal-notify.state');
      assert.ok(!fs.existsSync(sb.legacyState), 'manual --install must clear legacy custom-theme-autoheal.state');
      assert.ok(runHookOnce().startsWith('window.__antigravityThemeAutoHealAlert=null;\n'));

      // 3. Doctor without prefs.json appearance reports host-managed localStorage / nativeStorage
      const docNoAp = sb.run('--doctor');
      assert.equal(docNoAp.status, 0, output(docNoAp));
      assert.match(docNoAp.stdout, /localStorage \/ nativeStorage/);

      // 4. Stale write-lock > 600s owned by a LIVE PID (process.pid) is reclaimed
      const lockDir = path.join(sb.userData, 'custom-theme.lock');
      fs.mkdirSync(lockDir, { recursive: true });
      const staleIso = new Date(Date.now() - 15 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      fs.writeFileSync(
        path.join(lockDir, 'owner.json'),
        JSON.stringify({ pid: process.pid, token: 'stale-live-pid', createdAt: staleIso, entry: 'hung-install' }),
      );
      const reclaimInstall = sb.runWith({ AG_LOCK_TIMEOUT_SEC: '1' }, '--install');
      assert.equal(reclaimInstall.status, 0, `stale >600s lock must be reclaimed:\n${output(reclaimInstall)}`);
      assert.match(
        fs.readFileSync(path.join(sb.userData, 'custom-theme-runtime.log'), 'utf8'),
        /event=lock\.stale\.reclaimed/,
      );

      // 5. Hot --update reloads updated lib/engine-files.sh and new version before syncing ENGINE_DIR
      const updBox = fs.mkdtempSync(path.join(tmpDir, 'opt26-upd-'));
      const updPkg = path.join(updBox, 'pkg');
      const updStage = path.join(updBox, 'stage');
      copyInstallerSandboxBundle(updPkg, 'install.sh');
      copyInstallerSandboxBundle(updStage, 'install.sh');
      fs.writeFileSync(path.join(updPkg, 'manifest.json'), JSON.stringify({ ...manifest, version: 'v0.5.9' }, null, 2));
      fs.writeFileSync(
        path.join(updStage, 'manifest.json'),
        JSON.stringify({ ...manifest, version: 'v0.5.10' }, null, 2),
      );
      fs.writeFileSync(path.join(updStage, 'lib', 'hot-added-mod.sh'), '#!/usr/bin/env bash\n# hot module\n', {
        mode: 0o755,
      });
      const origEngineFilesSh = fs.readFileSync(path.join(updStage, 'lib', 'engine-files.sh'), 'utf8');
      const updatedEngineFilesSh = origEngineFilesSh.replace(
        /engine_sync_files_list\(\) \{\n\s*cat <<'EOF'\n/,
        "engine_sync_files_list() {\n    cat <<'EOF'\nlib/hot-added-mod.sh\n",
      );
      fs.writeFileSync(path.join(updStage, 'lib', 'engine-files.sh'), updatedEngineFilesSh, 'utf8');
      fs.writeFileSync(
        path.join(updPkg, 'core', 'updater.js'),
        [
          `'use strict';`,
          `const fs = require('node:fs');`,
          `const path = require('node:path');`,
          `const realUpdater = require(${JSON.stringify(UPDATER)});`,
          `const args = process.argv.slice(2);`,
          `const flagIdx = args[0] === '--policy' ? 2 : 0;`,
          `const cmd = args[flagIdx];`,
          `if (cmd === 'check') {`,
          `  process.stdout.write(realUpdater.formatEnvLines({ REPO: 'Django9944/antigravity-theme', CURRENT_VERSION: 'v0.5.9', REMOTE_TAG: 'v0.5.10', HAS_UPDATE: true, PUBLISHED_AT: '2026-12-20', HTML_URL: 'https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.10', SUMMARY_LINE: ['Hot engine sync'] }));`,
          `} else if (cmd === 'download') {`,
          `  process.stdout.write(realUpdater.formatEnvLines({ REMOTE_TAG: 'v0.5.10', OLD_VERSION: 'v0.5.9', NEW_VERSION: 'v0.5.10', OLD_HOOK_VERSION: ${JSON.stringify(manifest.hookVersion)}, NEW_HOOK_VERSION: ${JSON.stringify(manifest.hookVersion)}, HOOK_CHANGED: false, SIGNATURE_VERIFIED: true, SIGNING_KEY_ID: '2026-11', CHECKSUM_VERIFIED: true, STAGING_DIR: ${JSON.stringify(updStage)} }));`,
          `} else if (cmd === 'apply') {`,
          `  const sdir = args[flagIdx + 4];`,
          `  fs.copyFileSync(path.join(${JSON.stringify(updStage)}, 'manifest.json'), path.join(sdir, 'manifest.json'));`,
          `  fs.copyFileSync(path.join(${JSON.stringify(updStage)}, 'lib', 'engine-files.sh'), path.join(sdir, 'lib', 'engine-files.sh'));`,
          `  fs.copyFileSync(path.join(${JSON.stringify(updStage)}, 'lib', 'hot-added-mod.sh'), path.join(sdir, 'lib', 'hot-added-mod.sh'));`,
          `  console.log('APPLY_OK');`,
          `} else { process.exit(1); }`,
        ].join('\n'),
        'utf8',
      );
      const hotUpdRes = spawnSync(
        'bash',
        [path.join(updPkg, 'install.sh'), '--update', '--app-path', sb.fakeApp, '--non-interactive'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: sb.base,
            AG_USER_DATA_DIR: sb.userData,
            AG_ENGINE_DIR: sb.engineDir,
            AG_LAUNCH_AGENTS_DIR: path.dirname(sb.helperPlist),
            AG_NO_NOTIFY: '1',
            LC_ALL: 'C',
          },
        },
      );
      assert.equal(hotUpdRes.status, 0, `hot --update failed:\n${output(hotUpdRes)}`);
      assert.equal(fs.readFileSync(path.join(sb.engineDir, '.antigravity-theme-engine'), 'utf8').trim(), 'v0.5.10');
      assert.ok(
        fs.existsSync(path.join(sb.engineDir, 'lib', 'hot-added-mod.sh')),
        'ENGINE_DIR must receive newly added module',
      );
    });
  }
} finally {
  finish();
}
