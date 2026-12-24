#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAsarSuite, resolveWindowsPowerShellExe } from './harness.mjs';
import {
  assertAutoHealResults,
  assertEngineDir,
  assertStockBackupMetadata,
  copyInstallerSandboxBundle,
  createSyntheticAsar,
  INS01_ANCHORLESS_UTILS,
  INS01_MANIFEST,
  INS01_STOCK_UTILS,
  INS01_UNSTRIPPABLE_UTILS,
  INSPECT_ATTEMPT_RE,
  loadEngineFilesManifest,
  ROOT,
  runPatcher,
  sha256,
} from './test-helpers.mjs';

const _require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const { tmpDir, test, testAsync, finish } = createAsarSuite('ag-asar-win-');
try {
  test('install.sh and install.ps1 maintain matching en/zh message tables and switch CLI language by AGT_LANG / LANG (Task 39)', () => {
    const extractRegion = (text, startMarker, endMarker, label) => {
      const re = new RegExp(`${startMarker}\\r?\\n([\\s\\S]*?)\\r?\\n${endMarker}`);
      const m = text.match(re);
      assert.ok(m, `missing ${startMarker}..${endMarker} in ${label}`);
      return m[1];
    };

    const shEnText = fs.readFileSync(path.join(ROOT, 'i18n', 'en.sh'), 'utf8');
    const shZhText = fs.readFileSync(path.join(ROOT, 'i18n', 'zh.sh'), 'utf8');
    const shEnRegion = extractRegion(shEnText, '#region I18nEn', '#endregion I18nEn', 'i18n/en.sh');
    const shZhRegion = extractRegion(shZhText, '#region I18nZh', '#endregion I18nZh', 'i18n/zh.sh');
    const parseShKeys = (block) => [...block.matchAll(/^\s*([a-z0-9_]+)\)\s*printf/gm)].map((m) => m[1]).sort();
    const shEnKeys = parseShKeys(shEnRegion);
    const shZhKeys = parseShKeys(shZhRegion);
    assert.ok(shEnKeys.length >= 20, `expected >= 20 i18n keys in i18n/*.sh, got ${shEnKeys.length}`);
    assert.deepEqual(shEnKeys, shZhKeys, 'i18n/en.sh and i18n/zh.sh message tables must have identical keys');

    const psEnText = fs.readFileSync(path.join(ROOT, 'i18n', 'en.ps1'), 'utf8');
    const psZhText = fs.readFileSync(path.join(ROOT, 'i18n', 'zh.ps1'), 'utf8');
    const psEnRegion = extractRegion(psEnText, '#region I18nEn', '#endregion I18nEn', 'i18n/en.ps1');
    const psZhRegion = extractRegion(psZhText, '#region I18nZh', '#endregion I18nZh', 'i18n/zh.ps1');
    const parsePsKeys = (block) => [...block.matchAll(/^\s*([a-z0-9_]+)\s*=/gm)].map((m) => m[1]).sort();
    const psEnKeys = parsePsKeys(psEnRegion);
    const psZhKeys = parsePsKeys(psZhRegion);
    assert.ok(psEnKeys.length >= 20, `expected >= 20 i18n keys in i18n/*.ps1, got ${psEnKeys.length}`);
    assert.deepEqual(psEnKeys, psZhKeys, 'i18n/en.ps1 and i18n/zh.ps1 message tables must have identical keys');

    if (process.platform === 'darwin' || process.platform === 'linux') {
      const cleanLocaleEnv = { ...process.env };
      for (const k of ['AGT_LANG', 'LC_ALL', 'LC_MESSAGES', 'LANG']) delete cleanLocaleEnv[k];
      const shHelp = (extraEnv) =>
        spawnSync('bash', [path.join(ROOT, 'install.sh'), '--help'], {
          encoding: 'utf8',
          env: { ...cleanLocaleEnv, ...extraEnv },
        });

      const enExplicit = shHelp({ AGT_LANG: 'en', LANG: 'zh_CN.UTF-8' });
      assert.equal(enExplicit.status, 0);
      assert.match(enExplicit.stdout, /Usage:/);
      assert.doesNotMatch(enExplicit.stdout, /用法:/);

      const zhExplicit = shHelp({ AGT_LANG: 'zh', LANG: 'en_US.UTF-8' });
      assert.equal(zhExplicit.status, 0);
      assert.match(zhExplicit.stdout, /用法:/);

      const zhLang = shHelp({ LANG: 'zh_CN.UTF-8' });
      assert.equal(zhLang.status, 0);
      assert.match(zhLang.stdout, /用法:/);

      const enLang = shHelp({ LANG: 'en_US.UTF-8' });
      assert.equal(enLang.status, 0);
      assert.match(enLang.stdout, /Usage:/);
    }

    if (process.platform === 'win32') {
      const psExe = resolveWindowsPowerShellExe(true);
      const fakeApp = path.join(tmpDir, 'WinI18nApp');
      const fakeRes = path.join(fakeApp, 'resources');
      const userData = path.join(tmpDir, 'WinI18nUserData');
      fs.mkdirSync(fakeRes, { recursive: true });
      fs.writeFileSync(path.join(fakeRes, 'app.asar'), createSyntheticAsar(INS01_STOCK_UTILS));

      const cleanLocaleEnv = { ...process.env, AG_USER_DATA_DIR: userData };
      for (const k of ['AGT_LANG', 'LC_ALL', 'LANG']) delete cleanLocaleEnv[k];
      const runPsDoc = (extraEnv) =>
        spawnSync(
          psExe,
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            path.join(ROOT, 'install.ps1'),
            '-Doctor',
            '-AppPath',
            fakeApp,
            '-NonInteractive',
          ],
          { encoding: 'utf8', env: { ...cleanLocaleEnv, ...extraEnv } },
        );

      const psEn = runPsDoc({ AGT_LANG: 'en', LANG: 'zh_CN.UTF-8' });
      assert.equal(psEn.status, 0, `${psEn.stdout}\n${psEn.stderr}`);
      assert.match(psEn.stdout, /Located client/i);
      assert.doesNotMatch(psEn.stdout, /已定位客户端/);

      const psZh = runPsDoc({ AGT_LANG: 'zh', LANG: 'en_US.UTF-8' });
      assert.equal(psZh.status, 0, `${psZh.stdout}\n${psZh.stderr}`);
      assert.match(psZh.stdout, /已定位客户端/);

      const psLangZh = runPsDoc({ LANG: 'zh_CN.UTF-8' });
      assert.equal(psLangZh.status, 0, `${psLangZh.stdout}\n${psLangZh.stderr}`);
      assert.match(psLangZh.stdout, /已定位客户端/);
    }
  });

  test('install.ps1 enforces StrictMode, current PowerShell relaunch, Y-default close prompt, and safe uninstall order (Task 40)', () => {
    const ps1Text = fs.readFileSync(path.join(ROOT, 'install.ps1'), 'utf8');
    const psPathsText = fs.readFileSync(path.join(ROOT, 'lib', 'paths.ps1'), 'utf8');
    const psRuntimeText = fs.readFileSync(path.join(ROOT, 'lib', 'runtime.ps1'), 'utf8');
    const psUpdateOpsText = fs.readFileSync(path.join(ROOT, 'lib', 'update-ops.ps1'), 'utf8');
    const shRuntimeText = fs.readFileSync(path.join(ROOT, 'lib', 'runtime.sh'), 'utf8');
    assert.match(
      ps1Text,
      /^\s*Set-StrictMode\s+-Version\s+Latest\b/m,
      'install.ps1 must enable Set-StrictMode -Version Latest',
    );
    assert.match(
      psPathsText,
      /function\s+Get-CurrentPowerShellExe\b/,
      'lib/paths.ps1 must define Get-CurrentPowerShellExe',
    );
    assert.doesNotMatch(
      `${ps1Text}\n${psUpdateOpsText}`,
      /&\s+powershell\.exe\s+@reArgs/,
      'self-relaunches must use Get-CurrentPowerShellExe rather than hardcoded powershell.exe',
    );
    assert.match(
      shRuntimeText,
      /\[\s+-z\s+"\$quit_ans"\s+\]\s*\|\|\s*\[\[\s+"\$quit_ans"\s*=~\s*\^\[Yy\]\s*\]\]/,
      'lib/runtime.sh must default quit prompt to Y',
    );
    assert.match(
      psRuntimeText,
      /\[string\]::IsNullOrWhiteSpace\(\$ans\)\s*-or\s*\(\$ans\s*-match\s*'\^\[Yy\]'\)/,
      'lib/runtime.ps1 must also default quit prompt to Y',
    );
  });

  test('installers preserve platform encodings, auto-heal labels, and legacy cleanup hooks', () => {
    const manifest = loadEngineFilesManifest();
    for (const entry of manifest.entries) {
      if (entry.path.endsWith('.sh')) {
        const sh = fs.readFileSync(path.join(ROOT, ...entry.path.split('/')), 'utf8');
        assert.ok(!sh.includes('\r\n'), `${entry.path} must use LF line endings`);
      } else if (entry.path.endsWith('.ps1')) {
        const psRaw = fs.readFileSync(path.join(ROOT, ...entry.path.split('/')));
        assert.equal(psRaw[0], 0xef, `${entry.path} must begin with UTF-8 BOM`);
        assert.equal(psRaw[1], 0xbb, `${entry.path} must begin with UTF-8 BOM`);
        assert.equal(psRaw[2], 0xbf, `${entry.path} must begin with UTF-8 BOM`);
      }
    }
    const sh = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
    assert.ok(sh.includes('core/asar-patcher.js'));
    assert.ok(sh.includes('Django9944/antigravity-theme'));
    assert.ok(sh.includes('com.django9944.antigravity-theme.autoheal'));
    assert.ok(sh.includes('com.django9944.antigravity-custom-themes.autoheal'));

    const ps1 = fs.readFileSync(path.join(ROOT, 'install.ps1'), 'utf8');
    const psAutoHeal = fs.readFileSync(path.join(ROOT, 'lib', 'autoheal.ps1'), 'utf8');
    assert.ok(ps1.includes('AntigravityTheme-AutoHeal'));
    assert.ok(ps1.includes('AntigravityTheme-AutoHeal-Periodic'));
    assert.ok(psAutoHeal.includes('-RepetitionInterval (New-TimeSpan -Hours 4)'));
    assert.ok(ps1.includes('AntigravityCustomThemes-AutoHeal'));

    for (const bat of ['install.bat', 'uninstall.bat', '检查更新.bat', 'check-update.bat']) {
      const raw = fs.readFileSync(path.join(ROOT, bat), 'utf8');
      assert.ok(raw.includes('\r\n'), `${bat} must use CRLF line endings`);
    }
    for (const cmd of ['install.command', 'uninstall.command', '检查更新.command', 'check-update.command']) {
      const raw = fs.readFileSync(path.join(ROOT, cmd), 'utf8');
      assert.ok(!raw.includes('\r\n'), `${cmd} must use LF line endings`);
    }
  });

  if (process.platform === 'win32') {
    test('Windows install.ps1 end-to-end sandbox install -> doctor -> uninstall -> auto-heal', () => {
      const fakeApp = path.join(tmpDir, 'FakeAntigravity');
      const fakeRes = path.join(fakeApp, 'resources');
      fs.mkdirSync(fakeRes, { recursive: true });
      const stockBuf = createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n');
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, stockBuf);

      const psExe = resolveWindowsPowerShellExe();
      const psBase = [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(ROOT, 'install.ps1'),
        '-AppPath',
        fakeApp,
        '-NonInteractive',
      ];
      const fakeUserData = path.join(tmpDir, 'WinUserData');
      const winEnv = { ...process.env, AG_USER_DATA_DIR: fakeUserData, AG_AUTOHEAL_RETRY_DELAY: '0' };

      const staleAppTheme = path.join(fakeRes, 'custom-theme');
      fs.mkdirSync(staleAppTheme, { recursive: true });
      fs.writeFileSync(path.join(staleAppTheme, 'stale.txt'), 'old v2 payload');

      let r = spawnSync(psExe, psBase, { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 failed:\n${r.stdout}\n${r.stderr}`);
      const unifiedBackup = path.join(fakeUserData, 'custom-theme-backup', 'app.asar.stock');
      assert.ok(fs.existsSync(unifiedBackup), 'Windows backup must live under custom-theme-backup/app.asar.stock');
      assert.ok(!fs.existsSync(path.join(fakeRes, 'app.asar.stock-backup')));
      assert.ok(
        !fs.existsSync(staleAppTheme),
        'Hook v3 install must remove legacy resources/custom-theme and never recreate it',
      );
      assert.ok(fs.existsSync(path.join(fakeUserData, 'custom-theme', 'current.css')));
      assert.ok(fs.existsSync(path.join(fakeUserData, 'custom-theme', 'current.js')));

      r = spawnSync(psExe, [...psBase, '-Doctor'], { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 -Doctor failed:\n${r.stdout}\n${r.stderr}`);
      assert.ok(r.stdout.includes('PATCHED_V4'));

      // Seed a legacy backup to confirm -Uninstall cleans up both unified and legacy paths
      fs.writeFileSync(path.join(fakeRes, 'app.asar.stock-backup'), 'legacy');
      r = spawnSync(psExe, [...psBase, '-Uninstall'], { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 -Uninstall failed:\n${r.stdout}\n${r.stderr}`);
      assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(stockBuf));
      assert.ok(!fs.existsSync(unifiedBackup));
      assert.ok(!fs.existsSync(path.join(fakeRes, 'app.asar.stock-backup')));
      const winE2ETheme = path.join(fakeUserData, 'custom-theme');
      assert.ok(!fs.existsSync(path.join(winE2ETheme, 'current.css')));
      assert.ok(!fs.existsSync(path.join(winE2ETheme, 'current.js')));
      assert.ok(!fs.existsSync(path.join(winE2ETheme, 'integrity.json')));
      assert.ok(fs.existsSync(path.join(winE2ETheme, 'prefs.json')), 'Windows uninstall must preserve prefs.json');

      r = spawnSync(psExe, [...psBase, '-EnableAutoHeal'], { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 -EnableAutoHeal failed:\n${r.stdout}\n${r.stderr}`);
      r = spawnSync(psExe, [...psBase, '-AutoHeal'], { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 -AutoHeal (CLEAN) failed:\n${r.stdout}\n${r.stderr}`);
      const healedHash = sha256(fs.readFileSync(fakeAsar));
      assert.notEqual(healedHash, sha256(stockBuf));

      r = spawnSync(psExe, [...psBase, '-AutoHeal'], { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0);
      assert.equal(sha256(fs.readFileSync(fakeAsar)), healedHash);

      const badBuf = createSyntheticAsar('function noAnchor() {}\n');
      fs.writeFileSync(fakeAsar, badBuf);
      r = spawnSync(psExe, [...psBase, '-AutoHeal'], { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 2);
      assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(badBuf));
    });

    test('Windows install.ps1 uninstall never restores a stale stock backup over an updated host (INS-01)', () => {
      const fakeApp = path.join(tmpDir, 'FakeAntigravityIns01');
      const fakeRes = path.join(fakeApp, 'resources');
      fs.mkdirSync(fakeRes, { recursive: true });
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, stockBuf);

      const psExe = resolveWindowsPowerShellExe();
      const psBase = [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(ROOT, 'install.ps1'),
        '-AppPath',
        fakeApp,
        '-NonInteractive',
      ];
      const fakeUserData = path.join(tmpDir, 'WinUserDataIns01');
      const winEnv = { ...process.env, AG_USER_DATA_DIR: fakeUserData };
      const backup = path.join(fakeUserData, 'custom-theme-backup', 'app.asar.stock');
      const backupMeta = `${backup}.json`;

      let r = spawnSync(psExe, psBase, { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 failed:\n${r.stdout}\n${r.stderr}`);
      // The sandbox has no Antigravity.exe, so the host version cannot be confirmed.
      assertStockBackupMetadata(backupMeta, stockBuf, 'unknown');

      // Strip succeeds: app.asar is rebuilt from the current file and backup + metadata are removed.
      r = spawnSync(psExe, [...psBase, '-Uninstall'], { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 -Uninstall (strip) failed:\n${r.stdout}\n${r.stderr}`);
      assert.equal(
        sha256(fs.readFileSync(fakeAsar)),
        sha256(stockBuf),
        'strip must restore the current host byte-for-byte',
      );
      assert.ok(!fs.existsSync(backup), 'app.asar.stock must be deleted after a successful strip');
      assert.ok(!fs.existsSync(backupMeta), 'app.asar.stock.json must be deleted after a successful strip');

      // Host auto-update replaced app.asar and moved the anchor: uninstall must not write app.asar.
      r = spawnSync(psExe, psBase, { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 reinstall failed:\n${r.stdout}\n${r.stderr}`);
      const updatedBuf = createSyntheticAsar(INS01_ANCHORLESS_UTILS);
      fs.writeFileSync(fakeAsar, updatedBuf);
      r = spawnSync(psExe, [...psBase, '-Uninstall'], { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 -Uninstall (anchor-less host) failed:\n${r.stdout}\n${r.stderr}`);
      assert.equal(
        sha256(fs.readFileSync(fakeAsar)),
        sha256(updatedBuf),
        'anchor-less updated host must stay byte-identical',
      );
      assert.ok(!fs.existsSync(backup), 'stale app.asar.stock must be deleted');
      assert.ok(!fs.existsSync(backupMeta), 'stale app.asar.stock.json must be deleted');
      const winInsTheme = path.join(fakeUserData, 'custom-theme');
      assert.ok(!fs.existsSync(path.join(winInsTheme, 'current.css')), 'theme cleanup must remove current.css');
      assert.ok(!fs.existsSync(path.join(winInsTheme, 'current.js')), 'theme cleanup must remove current.js');
      assert.ok(!fs.existsSync(path.join(winInsTheme, 'integrity.json')), 'theme cleanup must remove integrity.json');

      // Strip fails and the backup version is unconfirmed: leave app.asar untouched and exit non-zero.
      fs.writeFileSync(fakeAsar, stockBuf);
      r = spawnSync(psExe, psBase, { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 reinstall failed:\n${r.stdout}\n${r.stderr}`);
      const brokenBuf = createSyntheticAsar(INS01_UNSTRIPPABLE_UTILS);
      fs.writeFileSync(fakeAsar, brokenBuf);
      r = spawnSync(psExe, [...psBase, '-Uninstall'], { encoding: 'utf8', env: winEnv });
      assert.notEqual(
        r.status,
        0,
        `install.ps1 -Uninstall must fail when strip fails without a same-version backup:\n${r.stdout}\n${r.stderr}`,
      );
      assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(brokenBuf), 'app.asar must stay untouched');
      assert.ok(fs.existsSync(backup), 'backup must be kept when uninstall refuses');
    });

    test('Windows install.ps1 syncs the engine dir, logs one timestamped auto-heal result per run and writes ERROR from Die (HEAL-02, WIN-03)', () => {
      const fakeApp = path.join(tmpDir, 'FakeAntigravityHeal');
      const fakeRes = path.join(fakeApp, 'resources');
      fs.mkdirSync(fakeRes, { recursive: true });
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, stockBuf);

      const psExe = resolveWindowsPowerShellExe();
      const psScript = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'install.ps1')];
      const psBase = [...psScript, '-AppPath', fakeApp, '-NonInteractive'];
      const fakeUserData = path.join(tmpDir, 'WinUserDataHeal');
      const engineDir = path.join(tmpDir, 'WinEngineHeal', 'engine');
      const log = path.join(fakeUserData, 'custom-theme-autoheal.log');
      const winEnv = {
        ...process.env,
        AG_USER_DATA_DIR: fakeUserData,
        AG_ENGINE_DIR: engineDir,
        AG_AUTOHEAL_RETRY_DELAY: '0',
        AG_NO_NOTIFY: '1',
      };
      const runPs = (args) => spawnSync(psExe, args, { encoding: 'utf8', env: winEnv });
      const winOutput = (res) => `${res.stdout}\n${res.stderr}`;

      // Install persists default notify mode and syncs the engine dir (AG_ENGINE_DIR enables it inside the sandbox).
      let r = runPs(psBase);
      assert.equal(r.status, 0, `install.ps1 failed:\n${winOutput(r)}`);
      assertEngineDir(engineDir, 'install.ps1');
      r = runPs([...psBase, '-EnableAutoHeal']);
      assert.equal(r.status, 0, `install.ps1 -EnableAutoHeal failed:\n${winOutput(r)}`);

      const winLockDir = path.join(fakeUserData, 'custom-theme.lock');
      r = runPs([...psBase, '-AutoHeal']);
      assert.equal(r.status, 0, `install.ps1 -AutoHeal (patched) failed:\n${winOutput(r)}`);
      assert.ok(!fs.existsSync(winLockDir), 'install.ps1 -AutoHeal (patched) must release custom-theme.lock');
      fs.writeFileSync(fakeAsar, stockBuf);
      r = runPs([...psBase, '-AutoHeal']);
      assert.equal(r.status, 0, `install.ps1 -AutoHeal (CLEAN) failed:\n${winOutput(r)}`);
      assert.ok(!fs.existsSync(winLockDir), 'install.ps1 -AutoHeal (CLEAN) must release custom-theme.lock');
      assert.equal(
        runPatcher(['inspect', fakeAsar]).stdout.trim(),
        `PATCHED_${INS01_MANIFEST.hookVersion.toUpperCase()}`,
      );

      const anchorlessBuf = createSyntheticAsar(INS01_ANCHORLESS_UTILS);
      fs.writeFileSync(fakeAsar, anchorlessBuf);
      r = runPs([...psBase, '-AutoHeal']);
      assert.equal(r.status, 2, `install.ps1 -AutoHeal (anchor-less) must exit 2:\n${winOutput(r)}`);
      assert.ok(!fs.existsSync(winLockDir), 'install.ps1 -AutoHeal (anchor-less) must release custom-theme.lock');
      assert.equal(
        (winOutput(r).match(INSPECT_ATTEMPT_RE) || []).length,
        3,
        `a missing anchor must be inspected 3 times:\n${winOutput(r)}`,
      );
      assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(anchorlessBuf));
      const winNotifyState = path.join(fakeUserData, 'autoheal-notify.state');
      assert.equal(fs.readFileSync(winNotifyState, 'utf8'), 'ANCHOR_MISSING host=unknown\n');

      // Doctor keeps its exit code (2 for a missing anchor) and appends the auto-heal status and log tail.
      r = runPs([...psBase, '-Doctor']);
      assert.equal(r.status, 2, `install.ps1 -Doctor must keep the engine exit code:\n${winOutput(r)}`);
      assert.match(r.stdout, /Auto-Heal Log/, 'doctor must print the auto-heal log tail');
      assert.match(r.stdout, /ANCHOR_MISSING host=unknown/, 'doctor must show the latest result lines');
      assert.match(
        r.stdout,
        /localStorage \/ nativeStorage/,
        'doctor without prefs.json appearance must cite host storage',
      );

      // Re-installing after an auto-heal failure clears autoheal-notify.state, and >600s live-PID lock is reclaimed.
      fs.writeFileSync(fakeAsar, stockBuf);
      fs.mkdirSync(winLockDir, { recursive: true });
      const winStaleIso = new Date(Date.now() - 15 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      fs.writeFileSync(
        path.join(winLockDir, 'owner.json'),
        JSON.stringify({ pid: process.pid, token: 'win-stale-live', createdAt: winStaleIso, entry: 'hung-win' }),
      );
      r = spawnSync(psExe, psBase, { encoding: 'utf8', env: { ...winEnv, AG_LOCK_TIMEOUT_SEC: '1' } });
      assert.equal(r.status, 0, `Windows >600s stale lock must reclaim and install:\n${winOutput(r)}`);
      assert.ok(!fs.existsSync(winNotifyState), 'Windows install must clear autoheal-notify.state');

      // Die before the client is even located still ends with exactly one ERROR line.
      r = runPs([...psScript, '-AppPath', path.join(tmpDir, 'MissingAntigravityHeal'), '-NonInteractive', '-AutoHeal']);
      assert.equal(r.status, 1, `install.ps1 -AutoHeal with a missing client must exit 1:\n${winOutput(r)}`);
      // The sandbox has no Antigravity.exe, so the host version is always "unknown".
      assertAutoHealResults(log, [
        'OK host=unknown',
        'HEALED host=unknown',
        'ANCHOR_MISSING host=unknown',
        'ERROR host=unknown',
      ]);

      // The task-target decision runs on the XML that `schtasks /Query /XML` prints.
      const ps1Text = fs.readFileSync(path.join(ROOT, 'lib', 'autoheal.ps1'), 'utf8');
      const region = ps1Text.match(/#region AutoHealTaskTarget\r?\n([\s\S]*?)\r?\n#endregion AutoHealTaskTarget/);
      assert.ok(region, 'lib/autoheal.ps1 must keep the self-contained AutoHealTaskTarget region');
      const enginePs1 = 'C:\\Users\\Example User\\AppData\\Local\\antigravity-theme\\engine\\install.ps1';
      const taskXml = (args) =>
        [
          '<?xml version="1.0" encoding="UTF-16"?>',
          '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
          '  <Actions Context="Author">',
          '    <Exec>',
          '      <Command>powershell.exe</Command>',
          `      <Arguments>${args}</Arguments>`,
          '    </Exec>',
          '  </Actions>',
          '</Task>',
        ].join('\r\n');
      const cases = [
        {
          xml: taskXml(`-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${enginePs1}" -AutoHeal`),
          expected: 'True',
        },
        {
          xml: taskXml(
            `-NoProfile -File &quot;${enginePs1.toUpperCase()}&quot; -AutoHeal -AppPath &quot;C:\\Apps\\Antigravity&quot;`,
          ),
          expected: 'True',
        },
        { xml: taskXml(`-NoProfile -File "${enginePs1.replace(/\\/g, '/')}" -AutoHeal`), expected: 'True' },
        {
          xml: taskXml(
            '-NoProfile -File "C:\\Users\\Example User\\Downloads\\antigravity-theme-v0.2.5-windows\\install.ps1" -AutoHeal',
          ),
          expected: 'False',
        },
        { xml: taskXml(`-NoProfile -File "${enginePs1}.bak" -AutoHeal`), expected: 'False' },
        { xml: taskXml('-NoProfile -Command "Write-Host hi"'), expected: 'False' },
        { xml: 'ERROR: The system cannot find the file specified.', expected: 'False' },
        { xml: '', expected: 'False' },
      ];
      const casesPath = path.join(tmpDir, 'task-xml-cases.json');
      fs.writeFileSync(casesPath, JSON.stringify(cases.map(({ xml }) => ({ xml, engine: enginePs1 }))), 'utf8');
      const harness = path.join(tmpDir, 'task-xml-harness.ps1');
      fs.writeFileSync(
        harness,
        [
          "\uFEFF$ErrorActionPreference = 'Stop'",
          region[1],
          `$cases = Get-Content -LiteralPath '${casesPath}' -Raw -Encoding UTF8 | ConvertFrom-Json`,
          'foreach ($c in $cases) { Write-Output ([string](Test-AutoHealTaskTargetsEngine -TaskXml ([string]$c.xml) -EngineScript ([string]$c.engine))) }',
          '',
        ].join('\r\n'),
        'utf8',
      );
      const h = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8' });
      assert.equal(h.status, 0, `task XML harness failed:\n${h.stdout}\n${h.stderr}`);
      assert.deepEqual(
        h.stdout
          .trim()
          .split(/\r?\n/)
          .map((s) => s.trim()),
        cases.map((c) => c.expected),
        'Test-AutoHealTaskTargetsEngine decisions',
      );

      r = runPs([...psBase, '-Uninstall']);
      assert.equal(r.status, 0, `install.ps1 -Uninstall failed:\n${winOutput(r)}`);
      assert.ok(!fs.existsSync(engineDir), 'uninstall must remove the engine dir');
    });

    test('Windows install.ps1 -AutoHeal rotates custom-theme-autoheal.log when over 256 KiB', () => {
      const psExe = resolveWindowsPowerShellExe();
      const winOutput = (res) => `${res.stdout}\n${res.stderr}`;
      const fakeApp = path.join(tmpDir, 'WinRotateApp');
      const fakeRes = path.join(fakeApp, 'resources');
      const userData = path.join(tmpDir, 'WinRotateUserData');
      const engineDir = path.join(tmpDir, 'WinRotateEngine');
      fs.mkdirSync(fakeRes, { recursive: true });
      fs.mkdirSync(userData, { recursive: true });
      const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, stockBuf);

      const env = {
        ...process.env,
        AG_USER_DATA_DIR: userData,
        AG_ENGINE_DIR: engineDir,
        AG_AUTOHEAL_RETRY_DELAY: '0',
      };
      const psBase = [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(ROOT, 'install.ps1'),
        '-AppPath',
        fakeApp,
        '-NonInteractive',
      ];
      assert.equal(spawnSync(psExe, psBase, { encoding: 'utf8', env }).status, 0);

      const logPath = path.join(userData, 'custom-theme-autoheal.log');
      const line = `2026-01-01T00:00:00+00:00 OK host=2.36.0 hook=v3 theme=v0.2.8 ${'x'.repeat(40)}\n`;
      const oversized = line.repeat(Math.ceil((300 * 1024) / Buffer.byteLength(line)));
      fs.writeFileSync(logPath, oversized, 'utf8');
      assert.ok(fs.statSync(logPath).size >= 300 * 1024, 'pre-seeded log must exceed 300 KiB');

      const r = spawnSync(psExe, [...psBase, '-AutoHeal'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, `install.ps1 -AutoHeal (log rotation) failed:\n${winOutput(r)}`);
      const rotatedSize = fs.statSync(logPath).size;
      assert.ok(rotatedSize < 262144, `rotated log (${rotatedSize} bytes) must stay below 262144 bytes`);
      const lines = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/);
      assert.ok(lines.length <= 201, `rotated log must keep at most 200 prior lines + 1 new line, got ${lines.length}`);
      assert.match(lines[lines.length - 1], / OK host=/);
    });

    test('Windows install.ps1 builds Register-ScheduledTask specs with user logon + 4h triggers, battery/timeout settings, and conhost headless support (HEAL-02, Task 17)', () => {
      const psExe = resolveWindowsPowerShellExe(true);
      const ps1Text = fs.readFileSync(path.join(ROOT, 'lib', 'autoheal.ps1'), 'utf8');
      const targetRegion = ps1Text.match(/#region AutoHealTaskTarget\r?\n([\s\S]*?)\r?\n#endregion AutoHealTaskTarget/);
      const regRegion = ps1Text.match(
        /#region AutoHealTaskRegistration\r?\n([\s\S]*?)\r?\n#endregion AutoHealTaskRegistration/,
      );
      assert.ok(targetRegion, 'lib/autoheal.ps1 must keep AutoHealTaskTarget region');
      assert.ok(regRegion, 'lib/autoheal.ps1 must define self-contained AutoHealTaskRegistration region');

      const enginePs1 = 'C:\\Users\\Example User\\AppData\\Local\\antigravity-theme\\engine\\install.ps1';
      const appDir = 'C:\\Users\\Example User\\AppData\\Local\\Programs\\Antigravity';
      const harness = path.join(tmpDir, 'task-register-harness.ps1');
      fs.writeFileSync(
        harness,
        [
          '\uFEFF$ErrorActionPreference = "Stop"',
          targetRegion[1],
          regRegion[1],
          `$engine = '${enginePs1}'`,
          `$app = '${appDir}'`,
          '$captured = @()',
          '$registerStub = { param($spec) $script:captured += $spec }',
          '',
          '# Case 1: legacy console fallback (powershell.exe directly)',
          '$specLegacy = New-AutoHealTaskSpec -EngineScript $engine -AppPath $app -UserId $env:USERNAME -TaskName "AntigravityTheme-AutoHeal" -UseConhostHeadless:$false',
          'Register-AutoHealScheduledTask -TaskSpec $specLegacy -RegisterFn $registerStub',
          '$s1 = $captured[0]',
          'if ($s1.TaskName -ne "AntigravityTheme-AutoHeal") { throw "Unexpected TaskName: $($s1.TaskName)" }',
          'if ($s1.Triggers.Count -ne 2) { throw "Expected 2 triggers (logon + periodic), got $($s1.Triggers.Count)" }',
          'if ($s1.Triggers[0].UserId -ne $env:USERNAME) { throw "Logon trigger UserId mismatch: $($s1.Triggers[0].UserId)" }',
          'if ($s1.Triggers[1].Repetition.Interval -ne "PT4H") { throw "Periodic trigger Interval mismatch: $($s1.Triggers[1].Repetition.Interval)" }',
          'if ($s1.Settings.DisallowStartIfOnBatteries -ne $false) { throw "AllowStartIfOnBatteries must be true (Disallow=false)" }',
          'if ($s1.Settings.StopIfGoingOnBatteries -ne $false) { throw "DontStopIfGoingOnBatteries must be true (Stop=false)" }',
          'if ($s1.Settings.ExecutionTimeLimit -ne "PT10M") { throw "ExecutionTimeLimit mismatch: $($s1.Settings.ExecutionTimeLimit)" }',
          'if ($s1.Action.Execute -ne "powershell.exe") { throw "Legacy Action.Execute mismatch: $($s1.Action.Execute)" }',
          'if ($s1.Principal.UserId -ne $env:USERNAME) { throw "Principal.UserId mismatch: $($s1.Principal.UserId)" }',
          'if (($s1.Principal.RunLevel -ne "Limited") -and ($s1.Principal.RunLevel -ne 0)) { throw "Principal.RunLevel mismatch: $($s1.Principal.RunLevel)" }',
          '$xml1 = "<Task><Actions><Exec><Command>$($s1.Action.Execute)</Command><Arguments>$([System.Security.SecurityElement]::Escape($s1.Action.Arguments))</Arguments></Exec></Actions></Task>"',
          'if (-not (Test-AutoHealTaskTargetsEngine -TaskXml $xml1 -EngineScript $engine)) { throw "Legacy action did not target engine script" }',
          '',
          '# Case 2: conhost.exe --headless support on Win11 22H2+',
          '$specHeadless = New-AutoHealTaskSpec -EngineScript $engine -AppPath $app -UserId $env:USERNAME -TaskName "AntigravityTheme-AutoHeal" -UseConhostHeadless:$true',
          'Register-AutoHealScheduledTask -TaskSpec $specHeadless -RegisterFn $registerStub',
          '$s2 = $captured[1]',
          'if ($s2.Action.Execute -ne "conhost.exe") { throw "Headless Action.Execute mismatch: $($s2.Action.Execute)" }',
          'if (-not $s2.Action.Arguments.StartsWith("--headless powershell.exe ")) { throw "Headless Arguments mismatch: $($s2.Action.Arguments)" }',
          '$xml2 = "<Task><Actions><Exec><Command>$($s2.Action.Execute)</Command><Arguments>$([System.Security.SecurityElement]::Escape($s2.Action.Arguments))</Arguments></Exec></Actions></Task>"',
          'if (-not (Test-AutoHealTaskTargetsEngine -TaskXml $xml2 -EngineScript $engine)) { throw "Headless action did not target engine script" }',
          '',
          '# Case 3: migration detection for schtasks defaults vs modern settings',
          '$oldXml = "<Task><Settings><DisallowStartIfOnBatteries>true</DisallowStartIfOnBatteries></Settings><Actions><Exec><Arguments>-NoProfile -File `"$engine`" -AutoHeal</Arguments></Exec></Actions></Task>"',
          'if (-not (Test-AutoHealTaskNeedsMigration -TaskXml $oldXml -EngineScript $engine)) { throw "Old schtasks task with DisallowStartIfOnBatteries=true must migrate" }',
          '$modernXml = "<Task><Settings><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries></Settings><Actions><Exec><Arguments>--headless powershell.exe -NoProfile -File `"$engine`" -AutoHeal</Arguments></Exec></Actions></Task>"',
          'if (Test-AutoHealTaskNeedsMigration -TaskXml $modernXml -EngineScript $engine) { throw "Modern task must not require migration" }',
          'Write-Output "WIN_TASK_REG_OK"',
        ].join('\r\n'),
        'utf8',
      );
      const r = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8' });
      assert.equal(r.status, 0, `Windows task registration harness failed:\n${r.stdout}\n${r.stderr}`);
      assert.ok(r.stdout.includes('WIN_TASK_REG_OK'));
    });

    test('Windows install.ps1 checks target write permissions before downloading during -Update (UPD-04)', () => {
      const lockText = fs.readFileSync(path.join(ROOT, 'lib', 'lock.ps1'), 'utf8');
      const updOpsText = fs.readFileSync(path.join(ROOT, 'lib', 'update-ops.ps1'), 'utf8');
      const region = lockText.match(
        /#region UpdatePermissionHelpers\r?\n([\s\S]*?)\r?\n#endregion UpdatePermissionHelpers/,
      );
      assert.ok(region, 'lib/lock.ps1 must define self-contained UpdatePermissionHelpers region');
      const checkIdx = updOpsText.indexOf('Test-DirectoryWritable');
      const dlIdx = updOpsText.indexOf("'download'");
      assert.ok(
        checkIdx > -1 && dlIdx > -1 && checkIdx < dlIdx,
        'lib/update-ops.ps1 must run pre-download write check before updater download',
      );

      const permBox = path.join(tmpDir, 'WinUpdatePerm');
      fs.mkdirSync(permBox, { recursive: true });
      const harness = path.join(permBox, 'perm-harness.ps1');
      fs.writeFileSync(
        harness,
        [
          '\uFEFF$ErrorActionPreference = "Stop"',
          region[1],
          `if (-not (Test-DirectoryWritable -DirPath '${permBox.replace(/'/g, "''")}')) { throw "Expected existing temp dir to be writable" }`,
          `if (-not (Test-DirectoryWritable -DirPath '${path.join(permBox, 'nested', 'newdir').replace(/'/g, "''")}')) { throw "Expected creatable nested dir to be writable" }`,
          'Write-Output "WIN_PERM_OK"',
        ].join('\r\n'),
        'utf8',
      );
      const psExe = resolveWindowsPowerShellExe(true);
      const r = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8' });
      assert.equal(r.status, 0, `Windows UpdatePermissionHelpers harness failed:\n${r.stdout}\n${r.stderr}`);
      assert.ok(r.stdout.includes('WIN_PERM_OK'));
    });

    test('Windows Get-ClientResources tolerates missing Uninstall registry properties under StrictMode (WIN-REG-01)', () => {
      const box = path.join(tmpDir, 'WinRegStrictBox');
      const fakeLocalAppData = path.join(box, 'LocalAppData');
      const appFromIcon = path.join(box, 'AppFromIcon');
      const appFromLoc = path.join(box, 'AppFromLoc');
      const appIde = path.join(box, 'AppIde');
      for (const dir of [appFromIcon, appFromLoc, appIde]) {
        const resDir = path.join(dir, 'resources');
        fs.mkdirSync(resDir, { recursive: true });
        fs.writeFileSync(
          path.join(resDir, 'app.asar'),
          createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n'),
        );
      }
      const iconExe = path.join(appFromIcon, 'Antigravity.exe');
      fs.writeFileSync(iconExe, '');
      const psSafe = (v) => v.replace(/'/g, "''");
      const pathsPs1 = psSafe(path.join(ROOT, 'lib', 'paths.ps1'));
      const harness = path.join(box, 'reg-strict-harness.ps1');
      fs.writeFileSync(
        harness,
        [
          '\uFEFF$ErrorActionPreference = "Stop"',
          'Set-StrictMode -Version Latest',
          `$Script:AppPath = ''`,
          `function Die([string]$m) { throw $m }`,
          `. '${pathsPs1}'`,
          'function Get-ItemProperty {',
          '    param([string[]]$Path, [string]$ErrorAction)',
          '    return @(',
          '        $null,',
          '        [pscustomobject]@{ PSChildName = "NoDisplayName" },',
          `        [pscustomobject]@{ DisplayName = "Antigravity IDE"; InstallLocation = '${psSafe(appIde)}' },`,
          `        [pscustomobject]@{ DisplayName = "Antigravity"; DisplayIcon = '"${psSafe(iconExe)}",0' },`,
          `        [pscustomobject]@{ DisplayName = "Antigravity Secondary"; InstallLocation = '${psSafe(appFromLoc)}' }`,
          '    )',
          '}',
          '$res = @(Get-ClientResources)',
          'if ($res.Count -ne 2) { throw "Expected 2 resources, got $($res.Count): $($res -join ",")" }',
          `if ($res -notcontains '${psSafe(path.join(appFromIcon, 'resources'))}') { throw "Missing icon resource" }`,
          `if ($res -notcontains '${psSafe(path.join(appFromLoc, 'resources'))}') { throw "Missing loc resource" }`,
          'Write-Output "WIN_REG_STRICT_OK"',
        ].join('\r\n'),
        'utf8',
      );
      const psExe = resolveWindowsPowerShellExe(true);
      const r = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], {
        encoding: 'utf8',
        env: { ...process.env, LOCALAPPDATA: fakeLocalAppData },
      });
      assert.equal(r.status, 0, `Windows Get-ClientResources strict harness failed:\n${r.stdout}\n${r.stderr}`);
      assert.ok(r.stdout.includes('WIN_REG_STRICT_OK'));
    });
  }

  if (process.platform === 'win32') {
    test('Windows install.ps1 verifies AGT_NODE_OK probe token, enforces timeout, and skips probing in non-engine modes (INS-02)', () => {
      const psExe = resolveWindowsPowerShellExe();
      const probeDir = path.join(tmpDir, 'WinProbeSandbox');
      const appDir = path.join(probeDir, 'FakeApp');
      const resDir = path.join(appDir, 'resources');
      fs.mkdirSync(resDir, { recursive: true });
      fs.writeFileSync(
        path.join(resDir, 'app.asar'),
        createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n'),
      );

      const silentCmd = path.join(probeDir, 'silent-node.cmd');
      fs.writeFileSync(silentCmd, '@echo off\r\nexit /b 0\r\n', 'utf8');

      const ps1Path = path.join(ROOT, 'install.ps1');
      const runtimePsText = fs.readFileSync(path.join(ROOT, 'lib', 'runtime.ps1'), 'utf8');
      const region = runtimePsText.match(
        /#region RuntimeProbeHelpers\r?\n([\s\S]*?)\r?\n#endregion RuntimeProbeHelpers/,
      );
      assert.ok(region, 'lib/runtime.ps1 must keep the self-contained RuntimeProbeHelpers region');

      const probeHarness = path.join(probeDir, 'probe-harness.ps1');
      fs.writeFileSync(
        probeHarness,
        [
          '$ErrorActionPreference = "Stop"',
          region[1],
          '$sw = [System.Diagnostics.Stopwatch]::StartNew()',
          `$slow = Invoke-ProcessCaptured -FilePath '${psExe}' -Arguments @("-NoProfile", "-Command", "Start-Sleep -Seconds 30") -TimeoutMs 1000`,
          '$sw.Stop()',
          'if (-not $slow.TimedOut) { throw "Expected timeout" }',
          'if ($sw.ElapsedMilliseconds -ge 8000) { throw "Timeout took too long: $($sw.ElapsedMilliseconds)" }',
          `$realOk = Test-JsRuntimeBinary -FilePath '${process.execPath.replace(/'/g, "''")}' -Environment @{ 'ELECTRON_NO_ASAR' = '1' } -TimeoutMs 5000`,
          'if (-not $realOk) { throw "Expected real node to pass AGT_NODE_OK probe" }',
          `$silentFail = Test-JsRuntimeBinary -FilePath '${silentCmd.replace(/'/g, "''")}' -Environment @{} -TimeoutMs 3000`,
          'if ($silentFail) { throw "Expected exit-0 script without AGT_NODE_OK to fail probe" }',
          'Write-Output "WIN_PROBE_OK"',
        ].join('\r\n'),
        'utf8',
      );
      const hr = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', probeHarness], {
        encoding: 'utf8',
      });
      assert.equal(hr.status, 0, `Windows probe harness failed:\n${hr.stdout}\n${hr.stderr}`);
      assert.ok(hr.stdout.includes('WIN_PROBE_OK'));

      // Non-engine mode (-DisableAutoHeal) must succeed even with no node on PATH
      const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
      const psDir = path.join(sys32, 'WindowsPowerShell', 'v1.0');
      const noNodeEnv = { ...process.env };
      for (const key of Object.keys(noNodeEnv)) {
        if (key.toLowerCase() === 'path') delete noNodeEnv[key];
      }
      noNodeEnv.Path = `${sys32};${psDir}`;
      const sandboxUserData = path.join(probeDir, 'UserData');
      noNodeEnv.AG_USER_DATA_DIR = sandboxUserData;
      noNodeEnv.AG_ENGINE_DIR = path.join(probeDir, 'Engine');
      noNodeEnv.APPDATA = path.join(probeDir, 'AppData');
      noNodeEnv.LOCALAPPDATA = path.join(probeDir, 'LocalAppData');
      const disRes = spawnSync(
        resolveWindowsPowerShellExe(true),
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          ps1Path,
          '-AppPath',
          appDir,
          '-DisableAutoHeal',
          '-NonInteractive',
        ],
        { encoding: 'utf8', env: noNodeEnv },
      );
      assert.equal(disRes.error, undefined, `Windows -DisableAutoHeal spawn error: ${disRes.error?.message}`);
      assert.equal(
        disRes.status,
        0,
        `Windows -DisableAutoHeal without node failed:\n${disRes.stdout}\n${disRes.stderr}`,
      );
      assert.ok(
        fs.existsSync(path.join(sandboxUserData, 'custom-theme', 'prefs.json')),
        'Windows -DisableAutoHeal probe test must write prefs.json inside sandboxUserData',
      );
    });

    const withReadLock = async (targetPath, fn) => {
      const lockPsExe = resolveWindowsPowerShellExe(true);
      const lockScript = [
        '$ErrorActionPreference = "Stop"',
        '$stream = [System.IO.File]::Open($env:AGT_LOCK_TARGET, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)',
        'try {',
        '  Write-Output "LOCKED"',
        '  [Console]::Out.Flush()',
        '  [void][Console]::In.ReadLine()',
        '} finally {',
        '  $stream.Dispose()',
        '}',
      ].join('; ');
      const locker = spawn(lockPsExe, ['-NoProfile', '-Command', lockScript], {
        env: { ...process.env, AGT_LOCK_TARGET: targetPath },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      await new Promise((resolve, reject) => {
        let out = '';
        let err = '';
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for Windows lock on ${targetPath}: out=${out} err=${err}`)),
          10000,
        );
        locker.stdout.on('data', (d) => {
          out += d.toString('utf8');
          if (out.includes('LOCKED')) {
            clearTimeout(timer);
            resolve();
          }
        });
        locker.stderr.on('data', (d) => {
          err += d.toString('utf8');
        });
        locker.on('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`Lock helper exited early (${code}): out=${out} err=${err}`));
        });
      });
      try {
        return await fn();
      } finally {
        await new Promise((resolve) => {
          let killTimer = null;
          const done = () => {
            if (killTimer !== null) {
              clearTimeout(killTimer);
              killTimer = null;
            }
            resolve();
          };
          locker.once('close', done);
          killTimer = setTimeout(() => {
            try {
              locker.kill();
            } catch {}
            done();
          }, 3000);
          killTimer.unref();
          try {
            locker.stdin.write('unlock\n');
            locker.stdin.end();
          } catch {
            locker.kill();
            done();
          }
        });
      }
    };

    await testAsync(
      'Windows install.ps1 writes stock backup atomically, backfills missing metadata, and reports "无需回滚" when locked (INS-05, WIN-02, INS-01)',
      async () => {
        const psExe = resolveWindowsPowerShellExe(true);
        const ps1Path = path.join(ROOT, 'install.ps1');
        const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);

        const makeWinSandbox = (name, asarBuf) => {
          const appDir = path.join(tmpDir, `${name}-App`);
          const resDir = path.join(appDir, 'resources');
          const userData = path.join(tmpDir, `${name}-UserData`);
          fs.mkdirSync(resDir, { recursive: true });
          fs.mkdirSync(userData, { recursive: true });
          const asarPath = path.join(resDir, 'app.asar');
          fs.writeFileSync(asarPath, asarBuf);
          const backupPath = path.join(userData, 'custom-theme-backup', 'app.asar.stock');
          const env = { ...process.env, AG_USER_DATA_DIR: userData, AG_AUTOHEAL_RETRY_DELAY: '0' };
          const baseArgs = [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            ps1Path,
            '-AppPath',
            appDir,
            '-NonInteractive',
          ];
          return {
            appDir,
            resDir,
            asarPath,
            userData,
            backupPath,
            backupMeta: `${backupPath}.json`,
            run: () => spawnSync(psExe, baseArgs, { encoding: 'utf8', env }),
            runAsync: () =>
              new Promise((resolve, reject) => {
                const child = spawn(psExe, baseArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] });
                let stdout = '';
                let stderr = '';
                child.stdout.on('data', (d) => {
                  stdout += d.toString('utf8');
                });
                child.stderr.on('data', (d) => {
                  stderr += d.toString('utf8');
                });
                child.on('error', reject);
                child.on('close', (status) => resolve({ status, stdout, stderr }));
              }),
          };
        };

        // 1) Metadata backfill for pre-0.2.6 CLEAN app.asar.stock missing app.asar.stock.json.
        const sbMeta = makeWinSandbox('WinBackfill', stockBuf);
        let r = sbMeta.run();
        assert.equal(r.status, 0, `initial Windows install failed:\n${r.stdout}\n${r.stderr}`);
        fs.rmSync(sbMeta.backupMeta);
        r = sbMeta.run();
        assert.equal(r.status, 0, `Windows backfill (PATCHED_V2) failed:\n${r.stdout}\n${r.stderr}`);
        assertStockBackupMetadata(sbMeta.backupMeta, stockBuf, 'unknown');

        fs.writeFileSync(sbMeta.asarPath, stockBuf);
        fs.rmSync(sbMeta.backupMeta);
        r = sbMeta.run();
        assert.equal(r.status, 0, `Windows backfill (CLEAN same hash) failed:\n${r.stdout}\n${r.stderr}`);
        assertStockBackupMetadata(sbMeta.backupMeta, stockBuf, 'unknown');

        // 2) Locked app.asar cannot be replaced -> must NOT roll back untouched app.asar and must report "无需回滚".
        const sbLock = makeWinSandbox('WinAsarLock', stockBuf);
        r = sbLock.run();
        assert.equal(r.status, 0, `initial Windows install for lock test failed:\n${r.stdout}\n${r.stderr}`);
        const patchedSha = sha256(fs.readFileSync(sbLock.asarPath));
        const cleanBackupSha = sha256(fs.readFileSync(sbLock.backupPath));
        assert.notEqual(patchedSha, cleanBackupSha);

        const lockRes = await withReadLock(sbLock.asarPath, () => sbLock.runAsync());
        const lockOut = `${lockRes.stdout}\n${lockRes.stderr}`;
        assert.notEqual(lockRes.status, 0, `install.ps1 must fail when app.asar is locked:\n${lockOut}`);
        assert.match(
          lockOut,
          /(无需回滚|no rollback needed)/i,
          `locked app.asar failure must report no rollback needed:\n${lockOut}`,
        );
        assert.equal(
          sha256(fs.readFileSync(sbLock.asarPath)),
          patchedSha,
          'locked app.asar must remain untouched (not overwritten by backup)',
        );
        assert.ok(
          !fs.readdirSync(sbLock.resDir).some((n) => n.includes('.tmp')),
          'failed replace must clean up temp files',
        );

        // 3) Locked app.asar.stock backup write failure leaves existing backup untouched with no leftover .tmp files.
        const updatedBuf = createSyntheticAsar(`${INS01_STOCK_UTILS}// host 2.38.0\n`);
        const sbBakLock = makeWinSandbox('WinBackupLock', updatedBuf);
        fs.mkdirSync(path.dirname(sbBakLock.backupPath), { recursive: true });
        fs.writeFileSync(sbBakLock.backupPath, stockBuf);
        const prevBakSha = sha256(stockBuf);

        const bakRes = await withReadLock(sbBakLock.backupPath, () => sbBakLock.runAsync());
        const bakOut = `${bakRes.stdout}\n${bakRes.stderr}`;
        assert.notEqual(bakRes.status, 0, `install.ps1 must fail when app.asar.stock is locked:\n${bakOut}`);
        assert.equal(
          sha256(fs.readFileSync(sbBakLock.backupPath)),
          prevBakSha,
          'existing app.asar.stock must stay untouched when backup write fails',
        );
        assert.ok(
          !fs.readdirSync(path.dirname(sbBakLock.backupPath)).some((n) => n.includes('.tmp')),
          'failed backup must clean up temp files',
        );
      },
    );

    await testAsync(
      'Windows Task 40: Format-CmdArg empty arg, UseOemEncoding, StrictMode (ps5/ps7), uninstall task-before-dir order under lock, and honest rollback failure reporting',
      async () => {
        const psExe = resolveWindowsPowerShellExe(true);
        const ps1Path = path.join(ROOT, 'install.ps1');
        const runtimePsText = fs.readFileSync(path.join(ROOT, 'lib', 'runtime.ps1'), 'utf8');
        const uninstOpsText = fs.readFileSync(path.join(ROOT, 'lib', 'install-ops.ps1'), 'utf8');
        const probeRegion = runtimePsText.match(
          /#region RuntimeProbeHelpers\r?\n([\s\S]*?)\r?\n#endregion RuntimeProbeHelpers/,
        );
        assert.ok(probeRegion, 'lib/runtime.ps1 must keep RuntimeProbeHelpers region');
        const uninstRegion = uninstOpsText.match(
          /#region UninstallCleanup\r?\n([\s\S]*?)\r?\n#endregion UninstallCleanup/,
        );
        assert.ok(uninstRegion, 'lib/install-ops.ps1 must keep UninstallCleanup region');

        const engines = [psExe];
        if (!/(?:^|[\\/])pwsh(?:\.exe)?$/i.test(psExe)) {
          const pwshCheck = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], {
            encoding: 'utf8',
          });
          if (pwshCheck.status === 0) engines.push('pwsh');
        }

        for (const exe of engines) {
          const unitPs1 = path.join(tmpDir, `t40-unit-${engines.indexOf(exe)}.ps1`);
          fs.writeFileSync(
            unitPs1,
            [
              '$ErrorActionPreference = "Stop"',
              'Set-StrictMode -Version Latest',
              probeRegion[1],
              'if ((Format-CmdArg "") -cne \'""\') { throw ("Expected empty arg to quote as empty quotes, got: [" + (Format-CmdArg "") + "]") }',
              'if ((Format-CmdArg "a b") -cne \'"a b"\') { throw "Unexpected space quoting" }',
              'if ((Format-CmdArg "plain") -cne "plain") { throw "Unexpected plain quoting" }',
              `$oemRes = Invoke-ProcessCaptured -FilePath '${process.execPath.replace(/'/g, "''")}' -Arguments @('-e', 'console.log("OEM_OK")') -UseOemEncoding`,
              'if ($oemRes.ExitCode -ne 0 -or $oemRes.Stdout -cne "OEM_OK") { throw "Invoke-ProcessCaptured -UseOemEncoding failed" }',
              '$script:UninstallOrder = @()',
              'function Remove-ScheduledTaskIfExists([string]$TaskName) { $script:UninstallOrder += ("task:" + $TaskName); return $true }',
              'function Remove-EngineDir { $script:UninstallOrder += "engine"; return $true }',
              'function Get-Msg { param([string]$Key, [Parameter(ValueFromRemainingArguments = $true)][object[]]$Values) return ($Key + ":" + (@($Values) -join "|")) }',
              'function Ok([string]$m) { $script:UninstallOrder += ("ok:" + $m) }',
              'function Warn([string]$m) { $script:UninstallOrder += ("warn:" + $m) }',
              '$Script:IsSandbox = $false',
              '$Script:EngineOpsAllowed = $true',
              '$Script:AutoHealTaskName = "T1"; $Script:AutoHealPeriodicTask = "T2"; $Script:LegacyAutoHealTask = "T3"',
              uninstRegion[1],
              '$lockedDir = Join-Path $env:TEMP ("t40-locked-" + [guid]::NewGuid().ToString("N"))',
              'New-Item -ItemType Directory -Path $lockedDir -Force | Out-Null',
              '$lockedFile = Join-Path $lockedDir "current.js"',
              '[System.IO.File]::WriteAllText($lockedFile, "x")',
              '$stream = [System.IO.File]::Open($lockedFile, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)',
              'try {',
              '    Invoke-UninstallCleanup -LegacyAppDir (Join-Path $lockedDir "missing") -UserThemeDirs @($lockedDir) -AutoHealEngineDir $lockedDir',
              '} finally {',
              '    $stream.Dispose()',
              '    Remove-Item -LiteralPath $lockedDir -Recurse -Force -ErrorAction SilentlyContinue',
              '}',
              '$firstTaskIdx = $script:UninstallOrder.IndexOf("task:T1")',
              '$engineIdx = $script:UninstallOrder.IndexOf("engine")',
              '$warnIdx = ($script:UninstallOrder | ForEach-Object -Begin { $i = 0 } -Process { if ($_ -like "warn:warn_delete_dir_failed*") { $i }; $i++ } | Select-Object -First 1)',
              'if ($firstTaskIdx -lt 0 -or $engineIdx -le $firstTaskIdx -or $null -eq $warnIdx -or $warnIdx -le $engineIdx) {',
              '    throw ("Unexpected uninstall cleanup order: " + ($script:UninstallOrder -join ", "))',
              '}',
              'Write-Output "TASK40_UNIT_OK"',
            ].join('\r\n'),
            'utf8',
          );
          const ur = spawnSync(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', unitPs1], {
            encoding: 'utf8',
          });
          assert.equal(ur.status, 0, `Task 40 unit harness failed under ${exe}:\n${ur.stdout}\n${ur.stderr}`);
          assert.ok(ur.stdout.includes('TASK40_UNIT_OK'));
        }

        // Real-script locked custom-theme dir during -Uninstall: must warn and still remove EngineDir cleanly.
        const stockBuf = createSyntheticAsar(INS01_STOCK_UTILS);
        const sbDir = path.join(tmpDir, 'WinT40UninstallLock');
        const appDir = path.join(sbDir, 'App');
        const resDir = path.join(appDir, 'resources');
        const userData = path.join(sbDir, 'UserData');
        const engineDir = path.join(sbDir, 'Engine');
        fs.mkdirSync(resDir, { recursive: true });
        fs.mkdirSync(userData, { recursive: true });
        fs.writeFileSync(path.join(resDir, 'app.asar'), stockBuf);
        const sbEnv = { ...process.env, AG_USER_DATA_DIR: userData, AG_ENGINE_DIR: engineDir, AGT_LANG: 'en' };
        const baseArgs = [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          ps1Path,
          '-AppPath',
          appDir,
          '-NonInteractive',
        ];

        const r = spawnSync(psExe, baseArgs, { encoding: 'utf8', env: sbEnv });
        assert.equal(r.status, 0, `Task 40 initial install failed:\n${r.stdout}\n${r.stderr}`);
        assert.ok(fs.existsSync(engineDir), 'engine dir must exist after install');

        const lockedPayload = path.join(userData, 'custom-theme', 'current.js');
        const uninstRes = await withReadLock(
          lockedPayload,
          () =>
            new Promise((resolve) => {
              const child = spawn(psExe, [...baseArgs, '-Uninstall'], { env: sbEnv });
              let out = '';
              let err = '';
              child.stdout.on('data', (d) => {
                out += d;
              });
              child.stderr.on('data', (d) => {
                err += d;
              });
              child.on('close', (status) => resolve({ status, stdout: out, stderr: err }));
            }),
        );
        assert.equal(
          uninstRes.status,
          0,
          `Task 40 locked -Uninstall must warn cleanly instead of aborting:\n${uninstRes.stdout}\n${uninstRes.stderr}`,
        );
        assert.ok(!fs.existsSync(engineDir), 'EngineDir must be removed even when custom-theme contains a locked file');

        // Real-script final-verify rollback failure reporting (live verify-patched fails while read-only target blocks restore).
        const pkgCopy = path.join(tmpDir, 'WinT40RollbackPkg');
        copyInstallerSandboxBundle(pkgCopy, 'install.ps1');
        fs.writeFileSync(
          path.join(pkgCopy, 'core', 'asar-patcher.js'),
          [
            '"use strict";',
            'const fs = require("node:fs");',
            'const { spawnSync } = require("node:child_process");',
            'const action = process.argv[2];',
            'const target = process.argv[3] || "";',
            'if (action === "verify-patched" && !target.includes(".tmp.")) {',
            '    const req = process.env.AG_LOCK_REQ_FILE;',
            '    const ready = process.env.AG_LOCK_READY_FILE;',
            '    if (req && ready) {',
            '        fs.writeFileSync(req, "1");',
            '        const deadline = Date.now() + 10000;',
            '        while (!fs.existsSync(ready) && Date.now() < deadline) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }',
            '        if (!fs.existsSync(ready)) { console.error("LOCK_HELPER_FAILED"); }',
            '    }',
            '    console.error("SYNTHETIC_FINAL_VERIFY_FAIL");',
            '    process.exit(1);',
            '}',
            `const res = spawnSync(process.execPath, [${JSON.stringify(path.join(ROOT, 'core', 'asar-patcher.js'))}, ...process.argv.slice(2)], { stdio: "inherit", env: process.env });`,
            'process.exit(res.status ?? 1);',
          ].join('\n'),
          'utf8',
        );
        for (const [idx, exe] of engines.entries()) {
          const rbApp = path.join(tmpDir, `WinT40RollbackApp-${idx}`);
          const rbRes = path.join(rbApp, 'resources');
          const rbUser = path.join(tmpDir, `WinT40RollbackUser-${idx}`);
          const rbAsar = path.join(rbRes, 'app.asar');
          fs.mkdirSync(rbRes, { recursive: true });
          fs.mkdirSync(rbUser, { recursive: true });
          fs.writeFileSync(rbAsar, stockBuf);
          const reqFile = path.join(tmpDir, `rb-req-${idx}.flag`);
          const readyFile = path.join(tmpDir, `rb-ready-${idx}.flag`);
          const lockScript =
            "while (-not (Test-Path -LiteralPath $env:AGT_REQ)) { Start-Sleep -Milliseconds 25 }; $s = [System.IO.File]::Open($env:AGT_TARGET, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read); try { [System.IO.File]::WriteAllText($env:AGT_READY, 'OK'); [void][Console]::In.ReadLine() } finally { $s.Dispose() }";
          const locker = spawn(psExe, ['-NoProfile', '-Command', lockScript], {
            env: { ...process.env, AGT_TARGET: rbAsar, AGT_REQ: reqFile, AGT_READY: readyFile },
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          let lockerErr = '';
          locker.stderr.on('data', (d) => {
            lockerErr += d.toString('utf8');
          });
          try {
            const rbEnv = {
              ...process.env,
              AG_USER_DATA_DIR: rbUser,
              AG_LOCK_REQ_FILE: reqFile,
              AG_LOCK_READY_FILE: readyFile,
              AGT_LANG: 'en',
            };
            const rbRun = await new Promise((resolve, reject) => {
              const child = spawn(
                exe,
                [
                  '-NoProfile',
                  '-ExecutionPolicy',
                  'Bypass',
                  '-File',
                  path.join(pkgCopy, 'install.ps1'),
                  '-AppPath',
                  rbApp,
                  '-NonInteractive',
                ],
                { env: rbEnv, stdio: ['ignore', 'pipe', 'pipe'] },
              );
              let stdout = '';
              let stderr = '';
              child.stdout.on('data', (d) => {
                stdout += d.toString('utf8');
              });
              child.stderr.on('data', (d) => {
                stderr += d.toString('utf8');
              });
              child.on('error', reject);
              child.on('close', (status) => resolve({ status, stdout, stderr }));
            });
            const rbOut = `${rbRun.stdout}\n${rbRun.stderr}`;
            assert.notEqual(rbRun.status, 0, `final verify failure must exit non-zero under ${exe}`);
            assert.doesNotMatch(
              rbOut,
              /LOCK_HELPER_FAILED/,
              `lock helper failed under ${exe} (${lockerErr}):\n${rbOut}`,
            );
            assert.doesNotMatch(
              rbOut,
              /rolled back to stock backup/i,
              `must not claim rollback succeeded when backup restore fails under ${exe}:\n${rbOut}`,
            );
            assert.match(
              rbOut,
              /auto-rollback failed/i,
              `must explicitly report auto-rollback failure under ${exe}:\n${rbOut}`,
            );
          } finally {
            await new Promise((resolve) => {
              let killTimer = null;
              const done = () => {
                if (killTimer !== null) {
                  clearTimeout(killTimer);
                  killTimer = null;
                }
                resolve();
              };
              locker.once('close', done);
              killTimer = setTimeout(() => {
                try {
                  locker.kill();
                } catch {}
                done();
              }, 3000);
              killTimer.unref();
              try {
                locker.stdin.write('unlock\n');
                locker.stdin.end();
              } catch {
                locker.kill();
                done();
              }
            });
            try {
              fs.rmSync(reqFile, { force: true });
            } catch {}
            try {
              fs.rmSync(readyFile, { force: true });
            } catch {}
          }
        }
      },
    );
  }
} finally {
  finish();
}
