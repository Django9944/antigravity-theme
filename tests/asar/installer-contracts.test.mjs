#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createAsarSuite, resolveWindowsPowerShellExe } from './harness.mjs';
import {
  assertEngineDir,
  copyInstallerSandboxBundle,
  createSyntheticAsar,
  HOOK_BODY_PATH,
  INS01_MANIFEST,
  INS01_STOCK_UTILS,
  LAUNCH_AGENT_HELPER_LABEL,
  loadEngineFilesManifest,
  MANIFEST_PATH,
  PATCHER,
  ROOT,
  readPlistValue,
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
const { tmpDir, test, testAsync, finish } = createAsarSuite('ag-asar-contracts-');
try {
  test('TS-19 (OPT-05): Modular installers obey line bounds, no direct shell commands or literals, --help exits 0, and pre-runtime submodule check fails early', () => {
    const shText = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
    const psText = fs.readFileSync(path.join(ROOT, 'install.ps1'), 'utf8').replace(/^\uFEFF/, '');
    const shLines = shText.split(/\r?\n/).length - (shText.endsWith('\n') ? 1 : 0);
    const psLines = psText.split(/\r?\n/).length - (psText.endsWith('\n') ? 1 : 0);
    assert.ok(shLines <= 250, `install.sh line count must be <= 250, got ${shLines}`);
    assert.ok(psLines <= 250, `install.ps1 line count must be <= 250, got ${psLines}`);

    for (const f of fs.readdirSync(path.join(ROOT, 'lib'))) {
      if (!f.endsWith('.sh') && !f.endsWith('.ps1')) continue;
      const raw = fs.readFileSync(path.join(ROOT, 'lib', f), 'utf8');
      const lines = raw.split(/\r?\n/).length - (raw.endsWith('\n') ? 1 : 0);
      assert.ok(lines <= 300, `lib/${f} line count must be <= 300, got ${lines}`);
      if (f.endsWith('.sh')) {
        assert.doesNotMatch(raw, /#\s*shellcheck\s+disable=/i, `lib/${f} must not use inline shellcheck disable=`);
        if (process.platform === 'darwin' || process.platform === 'linux') {
          const h = spawnSync('bash', [path.join(ROOT, 'lib', f), '--help'], { encoding: 'utf8' });
          assert.equal(h.status, 0, `lib/${f} --help must exit 0, got ${h.status}:\n${h.stderr}`);
          assert.match(h.stdout, /Usage:/i, `lib/${f} --help must print Usage`);
        }
      }
    }
    assert.doesNotMatch(shText, /#\s*shellcheck\s+disable=/i, 'install.sh must not use inline shellcheck disable=');
    for (const cmdRe of [/^\s*cp\s/m, /^\s*chmod\s/m, /\bplutil\b/, /\blaunchctl\b/, /^\s*rm\s+-rf\b/m]) {
      assert.doesNotMatch(shText, cmdRe, `install.sh must not invoke ${cmdRe} directly`);
    }
    assert.doesNotMatch(shText, /[\u4e00-\u9fff]/, 'install.sh must not contain Chinese output literals');
    assert.doesNotMatch(psText, /[\u4e00-\u9fff]/, 'install.ps1 must not contain Chinese output literals');
    assert.doesNotMatch(shText, /parseAsar|readUInt32LE/, 'install.sh must not parse ASAR headers');
    assert.doesNotMatch(psText, /BitConverter|ReadUInt32/, 'install.ps1 must not parse ASAR headers');

    if (process.platform === 'darwin' || process.platform === 'linux') {
      const subBox = path.join(tmpDir, 'ts19-submod-unix');
      fs.mkdirSync(subBox, { recursive: true });
      copyInstallerSandboxBundle(subBox, 'install.sh');
      fs.rmSync(path.join(subBox, 'lib', 'paths.sh'));
      const r1 = spawnSync('bash', [path.join(subBox, 'install.sh'), '--install'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: '/usr/bin:/bin' },
      });
      assert.equal(r1.status, 1, `missing lib/paths.sh must exit 1, got ${r1.status}`);
      assert.ok(r1.stderr.includes('lib/paths.sh'), `stderr must identify missing lib/paths.sh:\n${r1.stderr}`);

      fs.rmSync(path.join(subBox, 'lib', 'engine-files.sh'));
      const r2 = spawnSync('bash', [path.join(subBox, 'install.sh'), '--install'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: '/usr/bin:/bin' },
      });
      assert.equal(r2.status, 1);
      assert.ok(
        r2.stderr.includes('lib/engine-files.sh'),
        `stderr must identify missing lib/engine-files.sh:\n${r2.stderr}`,
      );

      // AC-05.6: unknown extra files in engine dir are moved to .orphaned/<timestamp>/ rather than deleted
      const orphanBase = path.join(tmpDir, 'ts19-orphan');
      const fakeApp = path.join(orphanBase, 'Antigravity.app');
      const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
      const fakeHome = path.join(orphanBase, 'Home');
      const userData = path.join(orphanBase, 'UserData');
      const engineDir = path.join(orphanBase, 'Application Support', 'antigravity-theme', 'engine');
      const launchAgentsDir = path.join(fakeHome, 'Library', 'LaunchAgents');
      fs.mkdirSync(fakeRes, { recursive: true });
      fs.mkdirSync(fakeHome, { recursive: true });
      fs.mkdirSync(path.join(engineDir, 'stale'), { recursive: true });
      fs.writeFileSync(path.join(fakeRes, 'app.asar'), createSyntheticAsar(INS01_STOCK_UTILS));
      fs.writeFileSync(path.join(engineDir, '.antigravity-theme-engine'), 'v0.4.0\n');
      fs.writeFileSync(path.join(engineDir, 'stale', 'extra-legacy.sh'), '#!/bin/sh\necho old\n');
      fs.writeFileSync(path.join(engineDir, '.DS_Store'), 'finder');
      const orphanRes = spawnSync(
        'bash',
        [path.join(ROOT, 'install.sh'), '--enable-auto-heal', '--app-path', fakeApp, '--non-interactive'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: fakeHome,
            AG_USER_DATA_DIR: userData,
            AG_ENGINE_DIR: engineDir,
            AG_LAUNCH_AGENTS_DIR: launchAgentsDir,
            AG_LAUNCHCTL_BIN: writeLaunchctlStub(path.join(orphanBase, 'launchctl')).stubPath,
          },
        },
      );
      assert.equal(orphanRes.status, 0, `enable-auto-heal failed:\n${orphanRes.stdout}\n${orphanRes.stderr}`);
      const orphanRoot = path.join(engineDir, '.orphaned');
      assert.ok(fs.existsSync(orphanRoot), 'engine/.orphaned/ must exist after quarantining unknown files');
      const stamps = fs.readdirSync(orphanRoot);
      assert.equal(stamps.length, 1, `expected 1 timestamp folder under .orphaned, got ${stamps.join(', ')}`);
      const quarantined = path.join(orphanRoot, stamps[0], 'stale', 'extra-legacy.sh');
      assert.ok(fs.existsSync(quarantined), `unknown extra file must be quarantined at ${quarantined}`);
      assert.ok(
        !fs.existsSync(path.join(engineDir, 'stale', 'extra-legacy.sh')),
        'original unknown file must be moved out of stale/',
      );
      assertEngineDir(engineDir, 'install.sh');
    } else {
      const subBox = path.join(tmpDir, 'ts19-submod-win');
      fs.mkdirSync(subBox, { recursive: true });
      copyInstallerSandboxBundle(subBox, 'install.ps1');
      fs.rmSync(path.join(subBox, 'lib', 'paths.ps1'));
      const psExe = resolveWindowsPowerShellExe();
      const r1 = spawnSync(
        psExe,
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(subBox, 'install.ps1'), '-NonInteractive'],
        {
          encoding: 'utf8',
        },
      );
      assert.equal(r1.status, 1, `missing lib/paths.ps1 must exit 1, got ${r1.status}`);
      assert.ok(r1.stderr.includes('lib/paths.ps1'), `stderr must identify missing lib/paths.ps1:\n${r1.stderr}`);
    }
  });

  await testAsync(
    'TS-20 (OPT-05): engine-files.json 28 baseline, bidirectional registration, derived views & 0.3.5->0.5.0 self-update',
    async () => {
      const manifest = loadEngineFilesManifest();
      assert.equal(manifest.schema, 1);
      assert.deepEqual(manifest.runtimeExempt, ['.antigravity-theme-engine', '.orphaned/', '.DS_Store', '._*']);

      const baseline28 = [
        'manifest.json',
        'engine-files.json',
        'core/package.json',
        'core/asar-patcher.js',
        'core/asar_patcher.py',
        'core/hook-body.js',
        'core/updater.js',
        'install.sh',
        'lib/engine-files.sh',
        'i18n/en.sh',
        'i18n/zh.sh',
        'install.ps1',
        'lib/engine-files.ps1',
        'i18n/en.ps1',
        'i18n/zh.ps1',
        'dist/runtime/current.css',
        'dist/runtime/current.js',
        'LICENSE',
        'README.md',
        'README.zh-CN.md',
        'install.command',
        'uninstall.command',
        'check-update.command',
        '检查更新.command',
        'install.bat',
        'uninstall.bat',
        'check-update.bat',
        '检查更新.bat',
      ];
      const declaredSet = new Set(manifest.entries.map((e) => e.path));
      assert.equal(declaredSet.size, manifest.entries.length, 'engine-files.json must not contain duplicate paths');
      for (const base of baseline28) {
        assert.ok(declaredSet.has(base), `engine-files.json missing frozen baseline entry: ${base}`);
      }
      for (const e of manifest.entries) {
        assert.ok(fs.existsSync(path.join(ROOT, ...e.path.split('/'))), `declared path missing on disk: ${e.path}`);
      }
      // Bidirectional check: every file in lib/ and i18n/ must be declared in engine-files.json
      for (const dirName of ['lib', 'i18n']) {
        for (const f of fs.readdirSync(path.join(ROOT, dirName))) {
          if (f.endsWith('.sh') || f.endsWith('.ps1')) {
            assert.ok(declaredSet.has(`${dirName}/${f}`), `disk file ${dirName}/${f} missing from engine-files.json`);
          }
        }
      }

      // Derived views in core/updater.js and generated lib/engine-files.{sh,ps1}
      const updater = require(UPDATER);
      const expectedMacBundle = manifest.entries
        .filter((e) => e.platform === 'all' || e.platform === 'macos')
        .map((e) => e.path);
      const expectedWinBundle = manifest.entries
        .filter((e) => e.platform === 'all' || e.platform === 'windows')
        .map((e) => e.path);
      assert.deepEqual([...updater.MACOS_DESKTOP_FILES], expectedMacBundle);
      assert.deepEqual([...updater.WINDOWS_DESKTOP_FILES], expectedWinBundle);

      if (process.platform === 'darwin' || process.platform === 'linux') {
        const expectedMacEngine = manifest.entries
          .filter((e) => e.role === 'engine' && (e.platform === 'all' || e.platform === 'macos'))
          .map((e) => e.path);
        const shOut = spawnSync(
          'bash',
          ['-c', `source ${shQuote(path.join(ROOT, 'lib', 'engine-files.sh'))}; engine_files_list`],
          {
            encoding: 'utf8',
          },
        );
        assert.equal(shOut.status, 0);
        assert.deepEqual(shOut.stdout.trim().split('\n'), expectedMacEngine);
      }
    },
  );

  test('TS-21 (OPT-06 / T-06-03): CI derives shellcheck and PSScriptAnalyzer targets from engine-files.json cleanly', () => {
    const ciText = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    assert.ok(
      ciText.includes('engine-files.json'),
      'ci.yml must derive shellcheck/PSScriptAnalyzer file sets from engine-files.json',
    );
    assert.doesNotMatch(ciText, /-e\s+SC2034|SC2034/, 'ci.yml should not globally ignore SC2034');
    const scCheck = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' });
    if ((process.platform === 'darwin' || process.platform === 'linux') && scCheck.status === 0) {
      const manifest = loadEngineFilesManifest();
      const shellFiles = manifest.entries.map((e) => e.path).filter((p) => p.endsWith('.sh') || p.endsWith('.command'));
      shellFiles.push('.github/scripts/apply-bot-change.sh');
      const scRes = spawnSync('shellcheck', ['-s', 'bash', '-x', '-e', 'SC1091', ...shellFiles], {
        cwd: ROOT,
        encoding: 'utf8',
      });
      assert.equal(scRes.status, 0, `local shellcheck failed:\n${scRes.stdout}\n${scRes.stderr}`);
    }
  });

  test('TS-24 (OPT-08): notify default mode, 4 display states, check-update/auto-heal pending logs, read-only doctor & reinstall preservation', () => {
    const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
    if (process.platform === 'darwin' || process.platform === 'linux') {
      const box = path.join(tmpDir, 'ts24-unix');
      const fakeApp = path.join(box, 'Antigravity.app');
      const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
      const fakeHome = path.join(box, 'Home');
      const userData = path.join(box, 'UserData');
      const engineDir = path.join(box, 'Support', 'antigravity-theme', 'engine');
      const launchAgentsDir = path.join(fakeHome, 'Library', 'LaunchAgents');
      const helperApp = path.join(path.dirname(engineDir), 'AntigravityThemeAutoHeal.app');
      const helperPlist = path.join(launchAgentsDir, `${LAUNCH_AGENT_HELPER_LABEL}.plist`);
      const logPath = path.join(userData, 'custom-theme-autoheal.log');
      const prefsPath = path.join(userData, 'custom-theme', 'prefs.json');
      fs.mkdirSync(fakeRes, { recursive: true });
      fs.mkdirSync(fakeHome, { recursive: true });
      writeFakeInfoPlist(fakeApp, '2.38.0');
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, stockBuf);
      const env = {
        ...process.env,
        HOME: fakeHome,
        AG_USER_DATA_DIR: userData,
        AG_ENGINE_DIR: engineDir,
        AG_LAUNCH_AGENTS_DIR: launchAgentsDir,
        AG_LAUNCHCTL_BIN: writeLaunchctlStub(path.join(box, 'launchctl')).stubPath,
        AG_NO_NOTIFY: '1',
        https_proxy: 'http://127.0.0.1:9',
        HTTPS_PROXY: 'http://127.0.0.1:9',
      };
      const runSh = (...args) =>
        spawnSync('bash', [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive', ...args], {
          encoding: 'utf8',
          env,
        });

      // 1. Before any prefs.json or agent: doctor reports notify (on-demand)
      let r = runSh('--doctor');
      assert.equal(r.status, 0, 'clean app.asar doctor with valid anchor/bounds exits 0');
      assert.match(r.stdout, /Auto-Heal Mode\s*:\s*notify \(on-demand\)/);
      assert.match(r.stdout, /Pending Heal\s*:\s*yes \(CLEAN;/);

      // 2. Fresh install -> notify, preserves unknown prefs fields, creates no LaunchAgent/Helper App
      fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
      fs.writeFileSync(prefsPath, JSON.stringify({ schema: 1, keepField: 'ts24-unix', payload: { policy: 'record' } }));
      r = runSh('--install');
      assert.equal(r.status, 0, `install failed:\n${r.stdout}\n${r.stderr}`);
      assert.ok(
        !fs.existsSync(helperPlist) && !fs.existsSync(helperApp),
        'fresh notify install must create no plist or Helper App',
      );
      const prefsAfterInstall = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
      assert.equal(prefsAfterInstall.autoheal.mode, 'notify');
      assert.equal(prefsAfterInstall.keepField, 'ts24-unix');
      r = runSh('--doctor');
      assert.equal(r.status, 0);
      assert.match(r.stdout, /Auto-Heal Mode\s*:\s*notify$/m);

      // 3. Host reset to CLEAN -> manual --check-update and --auto-heal write event=autoheal.pending without touching app.asar mtime
      fs.writeFileSync(fakeAsar, stockBuf);
      const past = new Date('2020-01-01T00:00:00Z');
      fs.utimesSync(fakeAsar, past, past);
      const mtimeBefore = fs.statSync(fakeAsar).mtimeMs;

      r = runSh('--check-update');
      assert.equal(r.status, 0, `check-update failed:\n${r.stdout}\n${r.stderr}`);
      assert.equal(fs.statSync(fakeAsar).mtimeMs, mtimeBefore, 'notify check-update must never modify app.asar');
      assert.ok(fs.readFileSync(logPath, 'utf8').includes('event=autoheal.pending state=CLEAN trigger=check-update'));

      r = runSh('--auto-heal');
      assert.equal(r.status, 0, `notify auto-heal failed:\n${r.stdout}\n${r.stderr}`);
      assert.equal(fs.statSync(fakeAsar).mtimeMs, mtimeBefore, 'notify --auto-heal must never modify app.asar');
      assert.ok(fs.readFileSync(logPath, 'utf8').includes('event=autoheal.pending state=CLEAN trigger=auto-heal'));

      // 4. --doctor in notify shows Pending Heal strictly read-only without changing log mtime
      fs.utimesSync(logPath, past, past);
      const logMtimeBefore = fs.statSync(logPath).mtimeMs;
      r = runSh('--doctor');
      assert.equal(r.status, 0);
      assert.match(r.stdout, /Pending Heal\s*:\s*yes \(CLEAN;/);
      assert.equal(fs.statSync(logPath).mtimeMs, logMtimeBefore, 'doctor must never write to autoheal log');

      // 5. Enable auto -> reinstall keeps auto + unknown fields -> disable -> notify (legacy-off) & preserves log + Helper App
      r = runSh('--enable-auto-heal');
      assert.equal(r.status, 0);
      r = runSh('--install');
      assert.equal(r.status, 0);
      const prefsAuto = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
      assert.equal(prefsAuto.autoheal.mode, 'auto');
      assert.equal(prefsAuto.keepField, 'ts24-unix');
      r = runSh('--disable-auto-heal');
      assert.equal(r.status, 0);
      assert.ok(fs.existsSync(logPath), 'disable must preserve autoheal log');
      assert.ok(fs.existsSync(helperApp), 'disable must preserve Helper App');
      r = runSh('--doctor');
      assert.equal(r.status, 0);
      assert.match(r.stdout, /Auto-Heal Mode\s*:\s*notify \(legacy-off\)/);
    } else {
      const box = path.join(tmpDir, 'ts24-win');
      const fakeApp = path.join(box, 'Antigravity');
      const fakeRes = path.join(fakeApp, 'resources');
      const userData = path.join(box, 'UserData');
      const engineDir = path.join(box, 'Engine', 'engine');
      const logPath = path.join(userData, 'custom-theme-autoheal.log');
      const prefsPath = path.join(userData, 'custom-theme', 'prefs.json');
      fs.mkdirSync(fakeRes, { recursive: true });
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, stockBuf);
      const psExe = resolveWindowsPowerShellExe();
      const env = {
        ...process.env,
        AG_USER_DATA_DIR: userData,
        AG_ENGINE_DIR: engineDir,
        http_proxy: 'http://127.0.0.1:9',
        https_proxy: 'http://127.0.0.1:9',
      };
      const runWin = (...args) =>
        spawnSync(
          psExe,
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            path.join(ROOT, 'install.ps1'),
            '-AppPath',
            fakeApp,
            '-NonInteractive',
            ...args,
          ],
          {
            encoding: 'utf8',
            env,
          },
        );

      let r = runWin('-Doctor');
      assert.equal(r.status, 0);
      assert.match(r.stdout, /Auto-Heal Mode\s*:\s*notify \(on-demand\)/);

      fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
      fs.writeFileSync(prefsPath, JSON.stringify({ schema: 1, keepWin: 'ts24-win' }));
      r = runWin();
      assert.equal(r.status, 0);
      const pObj = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
      assert.equal(pObj.autoheal.mode, 'notify');
      assert.equal(pObj.keepWin, 'ts24-win');

      fs.writeFileSync(fakeAsar, stockBuf);
      const past = new Date('2020-01-01T00:00:00Z');
      fs.utimesSync(fakeAsar, past, past);
      const mtimeBefore = fs.statSync(fakeAsar).mtimeMs;
      r = runWin('-CheckUpdate');
      assert.equal(r.status, 0);
      assert.equal(fs.statSync(fakeAsar).mtimeMs, mtimeBefore, 'Windows CheckUpdate in notify must not touch app.asar');
      assert.ok(fs.readFileSync(logPath, 'utf8').includes('event=autoheal.pending state=CLEAN trigger=check-update'));

      r = runWin('-AutoHeal');
      assert.equal(r.status, 0);
      assert.equal(fs.statSync(fakeAsar).mtimeMs, mtimeBefore, 'Windows -AutoHeal in notify must not touch app.asar');
      assert.ok(fs.readFileSync(logPath, 'utf8').includes('event=autoheal.pending state=CLEAN trigger=auto-heal'));

      fs.utimesSync(logPath, past, past);
      const logMtime = fs.statSync(logPath).mtimeMs;
      r = runWin('-Doctor');
      assert.equal(r.status, 0);
      assert.match(r.stdout, /Pending Heal\s*:\s*yes \(CLEAN;/);
      assert.equal(fs.statSync(logPath).mtimeMs, logMtime);

      r = runWin('-EnableAutoHeal');
      assert.equal(r.status, 0);
      r = runWin();
      assert.equal(r.status, 0);
      assert.equal(JSON.parse(fs.readFileSync(prefsPath, 'utf8')).autoheal.mode, 'auto');
      r = runWin('-DisableAutoHeal');
      assert.equal(r.status, 0);
      assert.ok(fs.existsSync(logPath));
      r = runWin('-Doctor');
      assert.equal(r.status, 0);
      assert.match(r.stdout, /Auto-Heal Mode\s*:\s*notify \(legacy-off\)/);
    }
  });

  test('TS-29 (OPT-08 / T-08-06): macOS Helper App clang + osacompile paths, CDHash reuse, 0700 security gate & lifecycle', () => {
    if (process.platform !== 'darwin') {
      console.log('[SKIP] TS-29 macOS Helper App checks require darwin');
      return;
    }
    const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
    const box = path.join(tmpDir, 'ts29-darwin');
    const fakeApp = path.join(box, 'CustomApps', 'Antigravity.app');
    const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
    const fakeHome = path.join(box, 'Home');
    const engineDir = path.join(fakeHome, 'Library', 'Application Support', 'antigravity-theme', 'engine');
    const helperApp = path.join(path.dirname(engineDir), 'AntigravityThemeAutoHeal.app');
    const userData = path.join(box, 'UserData');
    const launchAgentsDir = path.join(fakeHome, 'Library', 'LaunchAgents');
    const helperPlist = path.join(launchAgentsDir, `${LAUNCH_AGENT_HELPER_LABEL}.plist`);
    const prefsPath = path.join(userData, 'custom-theme', 'prefs.json');
    const logPath = path.join(userData, 'custom-theme-autoheal.log');
    fs.mkdirSync(fakeRes, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });
    writeFakeInfoPlist(fakeApp, '2.38.0');
    const fakeAsar = path.join(fakeRes, 'app.asar');
    fs.writeFileSync(fakeAsar, stockBuf);

    const stub = writeLaunchctlStub(path.join(box, 'launchctl'));
    const env = {
      ...process.env,
      HOME: fakeHome,
      AG_USER_DATA_DIR: userData,
      AG_ENGINE_DIR: engineDir,
      AG_LAUNCH_AGENTS_DIR: launchAgentsDir,
      AG_LAUNCHCTL_BIN: stub.stubPath,
      AG_NO_NOTIFY: '1',
      AG_AUTOHEAL_RETRY_DELAY: '0',
    };
    const runSh = (...args) =>
      spawnSync('bash', [path.join(ROOT, 'install.sh'), '--non-interactive', ...args], {
        encoding: 'utf8',
        env,
      });
    const cdhashOf = (appBundle) => {
      const r = spawnSync('codesign', ['-dvvv', appBundle], { encoding: 'utf8' });
      const txt = `${r.stdout}\n${r.stderr}`;
      const m = txt.match(/CDHash=([0-9a-f]+)/i);
      assert.ok(m, `codesign -dvvv must emit CDHash:\n${txt}`);
      return m[1];
    };

    // 1. clang path + non-default --app-path persisted to prefs.json autoheal.appPath
    let r = runSh('--app-path', fakeApp, '--enable-auto-heal');
    assert.equal(r.status, 0, `clang enable-auto-heal failed:\n${r.stdout}\n${r.stderr}`);
    assert.equal(
      spawnSync('codesign', ['--verify', '--deep', '--strict', helperApp], { encoding: 'utf8' }).status,
      0,
      'clang Helper App must pass strict codesign verification',
    );
    assert.equal(
      readPlistValue(path.join(helperApp, 'Contents', 'Info.plist'), 'CFBundleIdentifier'),
      LAUNCH_AGENT_HELPER_LABEL,
    );
    assert.equal(
      readPlistValue(path.join(helperApp, 'Contents', 'Info.plist'), 'CFBundleExecutable'),
      'AntigravityThemeAutoHeal',
    );
    const clangExec = path.join(helperApp, 'Contents', 'MacOS', 'AntigravityThemeAutoHeal');
    assert.deepEqual(readPlistValue(helperPlist, 'ProgramArguments'), [clangExec]);
    assert.equal(JSON.parse(fs.readFileSync(prefsPath, 'utf8')).autoheal.appPath, fakeApp);

    // 2. Regular reinstall preserves CDHash & inode (no unnecessary rebuild)
    const cdhashBefore = cdhashOf(helperApp);
    const inoBefore = fs.statSync(clangExec).ino;
    r = runSh('--app-path', fakeApp, '--install');
    assert.equal(r.status, 0);
    assert.equal(cdhashOf(helperApp), cdhashBefore, 'reinstall must preserve Helper App CDHash');
    assert.equal(fs.statSync(clangExec).ino, inoBefore, 'reinstall must reuse Helper App binary');

    // 3. Execute real clang Helper App binary directly (without --app-path, relying on prefs.json autoheal.appPath & ignoring env script overrides)
    fs.writeFileSync(fakeAsar, stockBuf);
    const execRes = spawnSync(clangExec, [], {
      encoding: 'utf8',
      env: {
        ...env,
        ENGINE_SCRIPT: '/tmp/malicious-override.sh',
        INSTALLER_SELF: '/tmp/malicious-override.sh',
        AG_HELPER_SCRIPT: '/tmp/malicious-override.sh',
      },
    });
    assert.equal(execRes.status, 0, `real clang Helper App execution failed:\n${execRes.stdout}\n${execRes.stderr}`);
    assert.equal(
      runPatcher(['inspect', fakeAsar]).stdout.trim(),
      `PATCHED_${INS01_MANIFEST.hookVersion.toUpperCase()}`,
    );
    assert.ok(fs.readFileSync(logPath, 'utf8').includes('HEALED host=2.38.0'));

    // 4. Explicit --rebuild-auto-heal-helper rebuilds and re-signs Helper App
    r = runSh('--app-path', fakeApp, '--rebuild-auto-heal-helper');
    assert.equal(r.status, 0, `--rebuild-auto-heal-helper failed:\n${r.stdout}\n${r.stderr}`);
    assert.notEqual(
      fs.statSync(clangExec).ino,
      inoBefore,
      '--rebuild-auto-heal-helper must replace the executable binary',
    );
    assert.equal(spawnSync('codesign', ['--verify', '--deep', '--strict', helperApp], { encoding: 'utf8' }).status, 0);

    // 5. Unsafe $ENGINE_DIR mode (0755) rejects --auto-heal with exit 3 and logs event=autoheal.unsafe_engine_dir
    fs.writeFileSync(fakeAsar, stockBuf);
    fs.chmodSync(engineDir, 0o755);
    try {
      r = runSh('--auto-heal');
      assert.equal(r.status, 3, `unsafe engine dir must exit 3:\n${r.stdout}\n${r.stderr}`);
      assert.equal(runPatcher(['inspect', fakeAsar]).stdout.trim(), 'CLEAN');
      assert.ok(fs.readFileSync(logPath, 'utf8').includes('event=autoheal.unsafe_engine_dir'));
    } finally {
      fs.chmodSync(engineDir, 0o700);
    }

    // 6. Doctor, --disable-auto-heal (keeps .app), and --uninstall (removes .app & plist)
    r = runSh('--app-path', fakeApp, '--doctor');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Engine Dir Mode\s*:\s*0700 \(expected 0700\)/);
    assert.match(r.stdout, /Helper App\s*:.*\(codesign valid\)/);
    r = runSh('--app-path', fakeApp, '--disable-auto-heal');
    assert.equal(r.status, 0);
    assert.ok(fs.existsSync(helperApp), 'disable must keep Helper App');
    assert.ok(!fs.existsSync(helperPlist), 'disable must remove helper plist');
    r = runSh('--app-path', fakeApp, '--uninstall');
    assert.equal(r.status, 0);
    assert.ok(!fs.existsSync(helperApp), 'uninstall must remove Helper App');
    assert.ok(!fs.existsSync(helperPlist), 'uninstall must remove helper plist');

    // 7. Forced osacompile fallback path (never launch GUI applet; inspect Universal archs, Info.plist, codesign & script)
    const osaRes = spawnSync(
      'bash',
      [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive', '--enable-auto-heal'],
      {
        encoding: 'utf8',
        env: { ...env, AG_HELPER_FORCE_OSACOMPILE: '1' },
      },
    );
    assert.equal(osaRes.status, 0, `osacompile fallback failed:\n${osaRes.stdout}\n${osaRes.stderr}`);
    assert.equal(
      spawnSync('codesign', ['--verify', '--deep', '--strict', helperApp], { encoding: 'utf8' }).status,
      0,
      'osacompile Helper App must pass strict codesign verification',
    );
    const osaInfo = path.join(helperApp, 'Contents', 'Info.plist');
    assert.equal(readPlistValue(osaInfo, 'CFBundleIdentifier'), LAUNCH_AGENT_HELPER_LABEL);
    assert.equal(readPlistValue(osaInfo, 'CFBundleExecutable'), 'applet');
    const appletBin = path.join(helperApp, 'Contents', 'MacOS', 'applet');
    assert.deepEqual(readPlistValue(helperPlist, 'ProgramArguments'), [appletBin]);
    const lipoOut = spawnSync('lipo', ['-archs', appletBin], { encoding: 'utf8' });
    assert.equal(lipoOut.status, 0);
    assert.ok(
      lipoOut.stdout.includes('arm64') && lipoOut.stdout.includes('x86_64'),
      `applet must be universal: ${lipoOut.stdout}`,
    );
    const osaDecomp = spawnSync('osadecompile', [helperApp], { encoding: 'utf8' });
    assert.equal(osaDecomp.status, 0);
    assert.ok(osaDecomp.stdout.includes('Library/Application Support/antigravity-theme/engine/install.sh'));
    assert.ok(osaDecomp.stdout.includes('--auto-heal'));
  });

  test('TS-30 (regression): legacy 1.0.0/.helper-deferred Helper App is flagged by doctor and upgraded on reinstall while keeping v0.5+ CDHash intact', () => {
    if (process.platform !== 'darwin') {
      console.log('[SKIP] TS-30 legacy Helper App upgrade check requires darwin');
      return;
    }
    const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
    const box = path.join(tmpDir, 'ts30-legacy-helper');
    const fakeApp = path.join(box, 'Antigravity.app');
    const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
    const fakeHome = path.join(box, 'Home');
    const engineDir = path.join(fakeHome, 'Library', 'Application Support', 'antigravity-theme', 'engine');
    const supportDir = path.join(fakeHome, 'Library', 'Application Support', 'antigravity-theme');
    const helperApp = path.join(supportDir, 'AntigravityThemeAutoHeal.app');
    const helperMacOs = path.join(helperApp, 'Contents', 'MacOS');
    const helperBin = path.join(helperMacOs, 'AntigravityThemeAutoHeal');
    const helperPlistPath = path.join(helperApp, 'Contents', 'Info.plist');
    const deferredMarker = path.join(supportDir, '.helper-deferred');
    const userData = path.join(box, 'UserData');
    const launchAgentsDir = path.join(fakeHome, 'Library', 'LaunchAgents');
    const helperAgentPlist = path.join(launchAgentsDir, `${LAUNCH_AGENT_HELPER_LABEL}.plist`);
    fs.mkdirSync(fakeRes, { recursive: true });
    fs.mkdirSync(helperMacOs, { recursive: true });
    fs.mkdirSync(launchAgentsDir, { recursive: true });
    writeFakeInfoPlist(fakeApp, '2.39.0');
    fs.writeFileSync(path.join(fakeRes, 'app.asar'), stockBuf);

    // Seed a valid-signed legacy Swift-style Helper App (1.0.0 / 1 with .helper-deferred) + LaunchAgent plist
    fs.writeFileSync(helperBin, '#!/usr/bin/env bash\n# .helper-deferred reason=host_running\nexit 0\n', {
      mode: 0o755,
    });
    fs.writeFileSync(
      helperPlistPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key>
    <string>AntigravityThemeAutoHeal</string>
    <key>CFBundleIdentifier</key>
    <string>${LAUNCH_AGENT_HELPER_LABEL}</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>1.0.0</string>
    <key>CFBundleVersion</key>
    <string>1</string>
</dict>
</plist>
`,
    );
    const signRes = spawnSync(
      'codesign',
      ['--force', '--deep', '--identifier', LAUNCH_AGENT_HELPER_LABEL, '-s', '-', helperApp],
      {
        encoding: 'utf8',
      },
    );
    assert.equal(signRes.status, 0, `legacy helper codesign failed:\n${signRes.stderr}`);
    fs.writeFileSync(deferredMarker, '2.39.0:deadbeef\n');
    fs.writeFileSync(
      helperAgentPlist,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${LAUNCH_AGENT_HELPER_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${helperBin}</string>
    </array>
</dict>
</plist>
`,
    );

    const stub = writeLaunchctlStub(path.join(box, 'launchctl'));
    const env = {
      ...process.env,
      HOME: fakeHome,
      AG_USER_DATA_DIR: userData,
      AG_ENGINE_DIR: engineDir,
      AG_LAUNCH_AGENTS_DIR: launchAgentsDir,
      AG_LAUNCHCTL_BIN: stub.stubPath,
      AG_NO_NOTIFY: '1',
      AG_AUTOHEAL_RETRY_DELAY: '0',
    };
    const runSh = (...args) =>
      spawnSync('bash', [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive', ...args], {
        encoding: 'utf8',
        env,
      });

    let r = runSh('--doctor');
    assert.equal(r.status, 0);
    assert.match(
      r.stdout,
      /Helper App\s*:.*\(legacy; rebuild needed\)/,
      'doctor must flag legacy 1.0.0/.helper-deferred Helper App',
    );

    r = runSh('--install');
    assert.equal(r.status, 0, `install over legacy helper failed:\n${r.stdout}\n${r.stderr}`);
    const expectedVer = String(INS01_MANIFEST.version || '').replace(/^v/i, '');
    assert.equal(readPlistValue(helperPlistPath, 'CFBundleShortVersionString'), expectedVer);
    assert.equal(readPlistValue(helperPlistPath, 'CFBundleVersion'), expectedVer);
    assert.ok(
      !fs.readFileSync(helperBin).includes('.helper-deferred'),
      'upgraded Helper App must not contain legacy deferral code',
    );
    assert.ok(!fs.existsSync(deferredMarker), 'upgrade must remove stale .helper-deferred marker');
    assert.equal(spawnSync('codesign', ['--verify', '--deep', '--strict', helperApp], { encoding: 'utf8' }).status, 0);

    r = runSh('--doctor');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Helper App\s*:.*\(codesign valid\)/);

    const inoUpgraded = fs.statSync(helperBin).ino;
    r = runSh('--install');
    assert.equal(r.status, 0);
    assert.equal(
      fs.statSync(helperBin).ino,
      inoUpgraded,
      'subsequent reinstall must preserve upgraded Helper App binary',
    );
  });

  await testAsync(
    'T-11-01 (DoD): byte-exact uninstall, v3->v4 full hook upgrade, and 0.3.5/0.4.0->0.5.0 self-update allowlist gate',
    async () => {
      // 1. 0.3.4 (Hook v3) -> 0.4.0/0.5.0 (Hook v4 proto=4) strips v3 cleanly and restores byte-exact stock
      const updater = require(UPDATER);
      assert.equal(
        updater.decideUpdateMode({ oldHookVersion: 'v3', newHookVersion: 'v4', asarState: 'PATCHED_LEGACY' }),
        'full',
      );
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const v3Hooked = path.join(tmpDir, 't1101-v3.asar');
      const upgradedV4 = path.join(tmpDir, 't1101-v4.asar');
      const restoredStock = path.join(tmpDir, 't1101-stock.asar');
      const v3Block =
        '\n/* === Antigravity Custom Theme Hook v3 === */\nconsole.log("v3");\n/* === End Antigravity Custom Theme Hook === */';
      const v3Buf = createSyntheticAsar(`${INS01_STOCK_UTILS}${v3Block}`);
      fs.writeFileSync(v3Hooked, v3Buf);
      assert.equal(runPatcher(['inspect', v3Hooked]).stdout.trim(), 'PATCHED_LEGACY');
      assert.equal(runPatcher(['inject', v3Hooked, upgradedV4]).status, 0);
      assert.equal(
        runPatcher(['inspect', upgradedV4]).stdout.trim(),
        `PATCHED_${INS01_MANIFEST.hookVersion.toUpperCase()}`,
      );
      assert.ok(!fs.readFileSync(upgradedV4, 'utf8').includes('Hook v3'), 'v3 hook must be stripped during v4 upgrade');
      assert.equal(runPatcher(['strip', upgradedV4, restoredStock]).status, 0);
      assert.equal(
        sha256(fs.readFileSync(restoredStock)),
        sha256(stockBuf),
        'stripped upgraded ASAR must equal stock byte-for-byte',
      );

      // 2. 0.3.5 / 0.4.0 -> 0.5.0 self-update allows lib/autoheal-helper.sh, lib/*, i18n/*, and engine-files.json across all 3 allowlists
      assert.equal(updater.isAllowedUpdateFile('lib/autoheal-helper.sh', 'macos'), true);
      assert.equal(updater.isAllowedUpdateFile('lib/autoheal-helper.sh', 'windows'), false);
      const relFiles = [
        'manifest.json',
        'engine-files.json',
        'core/asar-patcher.js',
        'core/hook-body.js',
        'core/updater.js',
        'core/package.json',
        'install.sh',
        'lib/autoheal-helper.sh',
        'i18n/en.sh',
        'dist/runtime/current.css',
        'dist/runtime/current.js',
      ];
      assert.ok(relFiles.every((f) => updater.isAllowedUpdateFile(f, 'macos')));
    },
  );

  test('Hook v4 forwards autoheal-notify.state alerts and null resets into executeJavaScript', () => {
    const patcher = require(PATCHER);
    const work = fs.mkdtempSync(path.join(tmpDir, 'ah-alert-'));
    const userDataDir = path.join(work, 'userdata');
    const themeDir = path.join(userDataDir, 'custom-theme');
    fs.mkdirSync(themeDir, { recursive: true });
    fs.writeFileSync(path.join(themeDir, 'current.css'), '/* css */');
    fs.writeFileSync(path.join(themeDir, 'current.js'), '/* engine */');

    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    const hookBody = fs.readFileSync(HOOK_BODY_PATH, 'utf8');
    const runOnce = () => {
      const executed = [];
      const listeners = {};
      const sandbox = {
        require: (mod) =>
          mod === 'path' || mod === 'node:path' ? path : mod === 'fs' || mod === 'node:fs' ? fs : require(mod),
        process: { pid: process.pid, platform: process.platform, env: { HOME: work, APPDATA: work } },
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
          app: { getPath: () => userDataDir, getVersion: () => '2.40.1' },
          dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) },
        },
      };
      vm.runInNewContext(patcher.buildHookBlock(manifest, hookBody, 'exact'), sandbox);
      listeners['dom-ready']();
      return executed[0] || '';
    };

    assert.ok(runOnce().startsWith('window.__antigravityThemeAutoHealAlert=null;\n/* engine */'));

    const stateFile = path.join(userDataDir, 'autoheal-notify.state');
    fs.writeFileSync(stateFile, 'PERMISSION_DENIED host=2.40.1\n', 'utf8');
    assert.ok(
      runOnce().startsWith(
        'window.__antigravityThemeAutoHealAlert={"code":"PERMISSION_DENIED","host":"2.40.1"};\n/* engine */',
      ),
    );

    fs.writeFileSync(stateFile, 'OK host=2.40.1\n', 'utf8');
    assert.ok(runOnce().startsWith('window.__antigravityThemeAutoHealAlert=null;\n/* engine */'));
  });

  await testAsync(
    'OPT-22: Hook v4 drops stale navigation health write, rotates log > 256 KiB, and refreshes alert cache',
    async () => {
      const patcher = require(PATCHER);
      const work = fs.mkdtempSync(path.join(tmpDir, 'opt22-hook-'));
      const userDataDir = path.join(work, 'userdata');
      const themeDir = path.join(userDataDir, 'custom-theme');
      fs.mkdirSync(themeDir, { recursive: true });
      fs.writeFileSync(path.join(themeDir, 'current.css'), '/* css */');
      fs.writeFileSync(path.join(themeDir, 'current.js'), '/* engine */');

      const logFile = path.join(userDataDir, 'custom-theme-runtime.log');
      const seedLines = Array.from(
        { length: 3000 },
        (_, idx) => `2026-12-19T00:00:00.000Z seed-line-${idx} ${'x'.repeat(80)}`,
      );
      fs.writeFileSync(logFile, `${seedLines.join('\n')}\n`, 'utf8');
      assert.ok(fs.statSync(logFile).size > 262144);

      const stateFile = path.join(userDataDir, 'autoheal-notify.state');
      fs.writeFileSync(stateFile, 'PERMISSION_DENIED host=2.41.3\n', 'utf8');

      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      const hookBody = fs.readFileSync(HOOK_BODY_PATH, 'utf8');
      const listeners = {};
      const executed = [];
      let resolveSlowExec = null;
      let execCount = 0;

      const sandbox = {
        require: (mod) =>
          mod === 'path' || mod === 'node:path' ? path : mod === 'fs' || mod === 'node:fs' ? fs : require(mod),
        process: { pid: process.pid, platform: process.platform, env: { HOME: work, APPDATA: work } },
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
              execCount++;
              executed.push(js);
              if (execCount === 1) {
                return new Promise((resolve) => {
                  resolveSlowExec = resolve;
                });
              }
              return Promise.resolve({
                schema: 1,
                themeVersion: '0.5.8',
                registryVersion: 2,
                total: 7,
                staticTotal: 2,
                staticMatched: 2,
                staticRatio: 1,
                staticMissing: [],
                ondemandMissing: [],
                mode: 'full',
                measuredAt: '2026-12-19T00:00:02.000Z',
              });
            },
          },
        },
        electron_1: {
          app: { getPath: () => userDataDir, getVersion: () => '2.41.3' },
          dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) },
        },
      };

      vm.runInNewContext(patcher.buildHookBlock(manifest, hookBody, 'exact'), sandbox);
      listeners['dom-ready']();
      assert.ok(
        executed[0].startsWith(
          'window.__antigravityThemeAutoHealAlert={"code":"PERMISSION_DENIED","host":"2.41.3"};\n',
        ),
      );

      fs.writeFileSync(stateFile, 'ANCHOR_MISSING host=2.41.4\n', 'utf8');
      listeners['did-start-navigation']({ isMainFrame: true, isInPlace: false });
      listeners['dom-ready']();
      assert.ok(
        executed[1].startsWith('window.__antigravityThemeAutoHealAlert={"code":"ANCHOR_MISSING","host":"2.41.4"};\n'),
      );

      await new Promise((r) => setTimeout(r, 20));
      resolveSlowExec({
        schema: 1,
        themeVersion: '0.5.8',
        registryVersion: 2,
        total: 7,
        staticTotal: 2,
        staticMatched: 0,
        staticRatio: 0,
        staticMissing: ['pane.toolbar'],
        ondemandMissing: [],
        mode: 'fallback',
        measuredAt: '2026-12-19T00:00:01.000Z',
      });
      await new Promise((r) => setTimeout(r, 20));

      const health = JSON.parse(fs.readFileSync(path.join(userDataDir, 'custom-theme-health.json'), 'utf8'));
      assert.equal(health.mode, 'full', 'stale navigation execution must not overwrite newer health snapshot');
      const logText = fs.readFileSync(logFile, 'utf8');
      const rotatedLines = logText.split(/\r?\n/).filter(Boolean);
      assert.ok(rotatedLines.length <= 205, `expected rotated log <= 205 lines, got ${rotatedLines.length}`);
      assert.ok(!logText.includes('seed-line-0 '), 'oldest log lines must be trimmed on rotation');
      assert.ok(logText.includes('seed-line-2999 '), 'most recent tail lines must be preserved on rotation');
      assert.match(logText, /event=engine\.health.*mode=full/);
    },
  );
} finally {
  finish();
}
