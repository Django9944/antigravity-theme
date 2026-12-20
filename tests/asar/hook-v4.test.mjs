#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createAsarSuite, resolveWindowsPowerShellExe } from './harness.mjs';
import {
  createSyntheticAsar,
  HOOK_BODY_PATH,
  MANIFEST_PATH,
  PATCHER,
  PY_PATCHER,
  python3Available,
  ROOT,
  runPatcher,
  sha256,
  UPDATER,
  writeLaunchctlStub,
} from './test-helpers.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const { tmpDir, test, testAsync, finish } = createAsarSuite('ag-asar-hook-');
try {
  test('Hook v4 node:vm execution resolves only absolute userData/platform paths in order and ignores resourcesPath/relative/empty env vars', () => {
    const patcher = require(PATCHER);
    const manifest = patcher.loadManifest(MANIFEST_PATH);
    const hookBody = patcher.loadHookBody(HOOK_BODY_PATH);
    const hookBlock = patcher.buildHookBlock(manifest, hookBody);
    assert.equal(manifest.hookVersion, 'v4');

    const runVmHook = ({ platformName, resourcesPath, env, userDataValue, userDataThrows = false }) => {
      const pathImpl = platformName === 'win32' ? path.win32 : path.posix;
      const probedFiles = [];
      const listeners = Object.create(null);
      const mockWin = {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          on: (ev, fn) => {
            if (!listeners[ev]) listeners[ev] = [];
            listeners[ev].push(fn);
          },
          insertCSS: () => Promise.resolve('css-1'),
          removeInsertedCSS: () => Promise.resolve(),
          executeJavaScript: () => Promise.resolve(),
        },
      };
      const mockFs = {
        statSync: (p) => {
          probedFiles.push(p);
          throw new Error('ENOENT');
        },
        readFileSync: () => {
          throw new Error('ENOENT');
        },
      };
      const mockElectron = {
        app: {
          getPath: (key) => {
            if (key !== 'userData') throw new Error(`unexpected key: ${key}`);
            if (userDataThrows) throw new Error('app not ready');
            return userDataValue;
          },
        },
      };
      const sandbox = {
        require: (mod) =>
          mod === 'path' || mod === 'node:path'
            ? pathImpl
            : mod === 'fs' || mod === 'node:fs'
              ? mockFs
              : (() => {
                  throw new Error(`unexpected require: ${mod}`);
                })(),
        process: { platform: platformName, resourcesPath, env },
        win: mockWin,
        electron_1: mockElectron,
      };
      vm.runInNewContext(hookBlock, sandbox);
      assert.equal((listeners['dom-ready'] || []).length, 1, 'dom-ready listener must register');
      listeners['dom-ready'][0]();
      const probedDirs = probedFiles
        .filter((f) => f.endsWith(`${pathImpl.sep}current.css`))
        .map((f) => pathImpl.dirname(f));
      for (const dir of probedDirs) {
        assert.equal(pathImpl.isAbsolute(dir), true, `Hook v3 candidate must be absolute: ${dir}`);
        assert.ok(!resourcesPath || !dir.startsWith(resourcesPath), `Hook v3 must never read resourcesPath: ${dir}`);
      }
      return probedDirs;
    };

    // macOS: userData first, then $HOME/Library/Application Support/Antigravity/custom-theme, never resourcesPath
    assert.deepEqual(
      runVmHook({
        platformName: 'darwin',
        resourcesPath: '/Applications/Antigravity.app/Contents/Resources',
        env: { HOME: '/Users/alice', APPDATA: 'C:\\Users\\alice\\AppData\\Roaming' },
        userDataValue: '/tmp/custom-userdata',
      }),
      ['/tmp/custom-userdata/custom-theme', '/Users/alice/Library/Application Support/Antigravity/custom-theme'],
    );

    // macOS deduplicates userData == default HOME path
    assert.deepEqual(
      runVmHook({
        platformName: 'darwin',
        resourcesPath: '/Applications/Antigravity.app/Contents/Resources',
        env: { HOME: '/Users/alice', APPDATA: '' },
        userDataValue: '/Users/alice/Library/Application Support/Antigravity',
      }),
      ['/Users/alice/Library/Application Support/Antigravity/custom-theme'],
    );

    // Windows: userData first, then %APPDATA%\Antigravity\custom-theme
    assert.deepEqual(
      runVmHook({
        platformName: 'win32',
        resourcesPath: 'C:\\Apps\\Antigravity\\resources',
        env: { HOME: '/Users/ignored', APPDATA: 'C:\\Users\\alice\\AppData\\Roaming' },
        userDataValue: 'D:\\Portable\\AntigravityData',
      }),
      ['D:\\Portable\\AntigravityData\\custom-theme', 'C:\\Users\\alice\\AppData\\Roaming\\Antigravity\\custom-theme'],
    );

    // Empty or relative HOME / APPDATA / userData must be skipped; throwing getPath falls back cleanly
    assert.deepEqual(
      runVmHook({
        platformName: 'darwin',
        resourcesPath: '/Applications/Antigravity.app/Contents/Resources',
        env: { HOME: '' },
        userDataValue: 'relative/user-data',
      }),
      [],
    );
    assert.deepEqual(
      runVmHook({
        platformName: 'darwin',
        resourcesPath: '/Applications/Antigravity.app/Contents/Resources',
        env: { HOME: 'relative/home' },
        userDataThrows: true,
      }),
      [],
    );
    assert.deepEqual(
      runVmHook({
        platformName: 'darwin',
        resourcesPath: '/Applications/Antigravity.app/Contents/Resources',
        env: { HOME: '/Users/alice' },
        userDataThrows: true,
      }),
      ['/Users/alice/Library/Application Support/Antigravity/custom-theme'],
    );
    assert.deepEqual(
      runVmHook({
        platformName: 'win32',
        resourcesPath: 'C:\\Apps\\Antigravity\\resources',
        env: { APPDATA: 'relative\\appdata' },
        userDataValue: '',
        userDataThrows: true,
      }),
      [],
    );
  });

  test('TS-16 (M3 slice): Hook v4 wildcard strip removes v3 and proto=N hooks cleanly with zero double injection', () => {
    const stockCode =
      'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
    const stockBuf = createSyntheticAsar(stockCode);
    const stockHash = sha256(stockBuf);
    const work = fs.mkdtempSync(path.join(tmpDir, 'ts16-'));

    for (const markerVer of ['v2', 'v3', 'v4 (proto=3)', 'v4 (proto=4)']) {
      const oldCode = stockCode.replace(
        'void loadHubWindowUrl(win, url, { skipBootstrapMint });',
        `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook ${markerVer} === */\nconsole.log("${markerVer}");\n/* === End Antigravity Custom Theme Hook === */`,
      );
      const oldAsar = path.join(work, `${markerVer.replace(/[^a-z0-9]/gi, '_')}.asar`);
      const upAsar = `${oldAsar}.up.asar`;
      const strAsar = `${oldAsar}.str.asar`;
      fs.writeFileSync(oldAsar, createSyntheticAsar(oldCode));

      const expectedInspect = markerVer === 'v4 (proto=4)' ? 'PATCHED_V4' : 'PATCHED_LEGACY';
      assert.equal(runPatcher(['inspect', oldAsar]).stdout.trim(), expectedInspect);
      assert.equal(runPatcher(['inject', oldAsar, upAsar]).status, 0);
      const upText = fs.readFileSync(upAsar, 'utf8');
      assert.equal(upText.split('/* === Antigravity Custom Theme Hook').length - 1, 1, 'must never double-inject');
      assert.equal(
        upText.split("win.webContents.on('dom-ready'").length - 1,
        1,
        'must contain exactly one dom-ready hook',
      );
      assert.equal(runPatcher(['strip', upAsar, strAsar]).status, 0);
      assert.equal(
        sha256(fs.readFileSync(strAsar)),
        stockHash,
        `stripping upgraded ${markerVer} must restore exact stock bytes`,
      );
    }
    // Future v5 (proto=5) matches wildcard strip pattern but rejects CLI writes under SUPPORTED_PROTOCOL=4 (OPT-04)
    const patcher = require(PATCHER);
    const cfg = patcher.getEngineConfig(MANIFEST_PATH);
    const v5Code = stockCode.replace(
      'void loadHubWindowUrl(win, url, { skipBootstrapMint });',
      `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook v5 (proto=5) === */\nconsole.log("v5");\n/* === End Antigravity Custom Theme Hook === */`,
    );
    assert.equal(patcher.stripHooksFromText(v5Code, cfg), stockCode);
    const v5Asar = path.join(work, 'v5_proto5.asar');
    fs.writeFileSync(v5Asar, createSyntheticAsar(v5Code));
    assert.equal(runPatcher(['inject', v5Asar, `${v5Asar}.up.asar`]).status, 5);

    if (python3Available()) {
      const v3Asar = path.join(work, 'v3.asar');
      const pyUp = path.join(work, 'py-v4.asar');
      const pyStr = path.join(work, 'py-str.asar');
      assert.equal(
        spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', v3Asar, pyUp], { encoding: 'utf8' }).status,
        0,
      );
      assert.equal(fs.readFileSync(pyUp, 'utf8').split('/* === Antigravity Custom Theme Hook').length - 1, 1);
      assert.equal(
        spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'strip', pyUp, pyStr], { encoding: 'utf8' }).status,
        0,
      );
      assert.equal(sha256(fs.readFileSync(pyStr)), stockHash);
    }
  });

  test('TS-02 & TS-03: Hook v4 verifies integrity.json, caches hashes, handles record/block mismatch & absent states', () => {
    const patcher = require(PATCHER);
    const manifest = patcher.loadManifest(MANIFEST_PATH);
    const hookBlock = patcher.buildHookBlock(manifest, patcher.loadHookBody(HOOK_BODY_PATH));
    const work = fs.mkdtempSync(path.join(tmpDir, 'ts02-'));
    const userDataDir = path.join(work, 'userdata');
    const themeDir = path.join(userDataDir, 'custom-theme');
    fs.mkdirSync(themeDir, { recursive: true });
    const cssFile = path.join(themeDir, 'current.css');
    const jsFile = path.join(themeDir, 'current.js');
    const integFile = path.join(themeDir, 'integrity.json');
    const prefsFile = path.join(themeDir, 'prefs.json');
    const logFile = path.join(userDataDir, 'custom-theme-runtime.log');

    const writePayloads = (css, js) => {
      fs.writeFileSync(cssFile, css, 'utf8');
      fs.writeFileSync(jsFile, js, 'utf8');
      fs.writeFileSync(
        integFile,
        JSON.stringify({
          schema: 1,
          themeVersion: '0.4.0',
          writtenAt: new Date().toISOString(),
          files: {
            'current.css': `sha256:${sha256(Buffer.from(css, 'utf8'))}`,
            'current.js': `sha256:${sha256(Buffer.from(js, 'utf8'))}`,
          },
        }),
      );
    };

    const runLifecycle = ({ dialogThrows = false } = {}) => {
      const listeners = Object.create(null);
      const insertedCss = [];
      const executedJs = [];
      let dialogCount = 0;
      let hashCount = 0;
      const origCreateHash = crypto.createHash;
      const countingCrypto = {
        ...crypto,
        createHash: (...a) => {
          hashCount += 1;
          return origCreateHash(...a);
        },
      };
      const fakeWin = {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          on: (ev, fn) => {
            if (!listeners[ev]) listeners[ev] = [];
            listeners[ev].push(fn);
          },
          insertCSS: (c) => {
            insertedCss.push(c);
            return Promise.resolve(`css-${insertedCss.length}`);
          },
          removeInsertedCSS: () => Promise.resolve(),
          executeJavaScript: (j) => {
            executedJs.push(j);
            return Promise.resolve();
          },
        },
      };
      const fakeElectron = {
        app: { getPath: () => userDataDir },
        dialog: {
          showMessageBox: () => {
            dialogCount += 1;
            if (dialogThrows) throw new Error('dialog unavailable');
            return Promise.resolve({ response: 0 });
          },
        },
      };
      const sandbox = {
        require: (mod) =>
          mod === 'path' || mod === 'node:path'
            ? path
            : mod === 'fs' || mod === 'node:fs'
              ? fs
              : mod === 'crypto' || mod === 'node:crypto'
                ? countingCrypto
                : require(mod),
        process: { platform: process.platform, env: { HOME: work, APPDATA: work } },
        Buffer,
        win: fakeWin,
        electron_1: fakeElectron,
      };
      vm.runInNewContext(hookBlock, sandbox);
      return {
        fireReady: () => listeners['dom-ready'][0](),
        navReload: () => {
          listeners['did-start-navigation'][0]({ isMainFrame: true, isInPlace: false });
          listeners['dom-ready'][0]();
        },
        insertedCss,
        executedJs,
        getDialogCount: () => dialogCount,
        getHashCount: () => hashCount,
      };
    };

    // 1. Valid integrity + metadata cache reuse across reload
    writePayloads('/* css ok */', '/* js ok */');
    let h = runLifecycle();
    h.fireReady();
    assert.equal(h.insertedCss.length, 1);
    assert.equal(h.executedJs.length, 1);
    assert.equal(h.getDialogCount(), 0);
    const initialHashes = h.getHashCount();
    assert.equal(initialHashes, 2);
    h.navReload();
    assert.equal(h.getHashCount(), initialHashes, 'unchanged mtime/size must reuse cached SHA-256 without rehashing');
    assert.equal(h.insertedCss.length, 2);

    // 2. Mismatch + record policy -> logs continue, notifies at most once per webContents lifecycle, still injects
    fs.writeFileSync(jsFile, '/* js tampered */', 'utf8');
    const fut = new Date(Date.now() + 2000);
    fs.utimesSync(jsFile, fut, fut);
    fs.writeFileSync(prefsFile, JSON.stringify({ schema: 1, payload: { policy: 'record' } }));
    h = runLifecycle();
    h.fireReady();
    h.navReload();
    assert.equal(h.insertedCss.length, 2, 'record policy must continue injection');
    assert.equal(h.executedJs.length, 2, 'record policy must execute JS');
    assert.equal(h.getDialogCount(), 1, 'dialog must notify at most once per webContents lifecycle');
    assert.match(
      fs.readFileSync(logFile, 'utf8'),
      /event=payload\.integrity\.mismatch file=current\.js .* action=continue/,
    );

    // 3. Mismatch + block policy -> logs skip-inject, notifies at most once even if dialog throws, skips CSS & JS
    fs.writeFileSync(prefsFile, JSON.stringify({ schema: 1, payload: { policy: 'block' } }));
    h = runLifecycle({ dialogThrows: true });
    h.fireReady();
    h.navReload();
    assert.equal(h.insertedCss.length, 0, 'block policy mismatch must skip CSS injection');
    assert.equal(h.executedJs.length, 0, 'block policy mismatch must skip JS execution');
    assert.equal(h.getDialogCount(), 1);
    assert.match(
      fs.readFileSync(logFile, 'utf8'),
      /event=payload\.integrity\.mismatch file=current\.js .* action=skip-inject/,
    );

    // 4. TS-03: Missing integrity.json under record vs block
    fs.rmSync(integFile);
    fs.writeFileSync(prefsFile, JSON.stringify({ schema: 1, payload: { policy: 'record' } }));
    h = runLifecycle();
    h.fireReady();
    assert.equal(h.insertedCss.length, 1);
    assert.match(fs.readFileSync(logFile, 'utf8'), /event=payload\.integrity\.absent action=continue/);

    fs.writeFileSync(prefsFile, JSON.stringify({ schema: 1, payload: { policy: 'block' } }));
    h = runLifecycle();
    h.fireReady();
    assert.equal(h.insertedCss.length, 0, 'block policy must refuse injection when integrity.json is deleted');
    assert.equal(h.executedJs.length, 0);
    assert.match(fs.readFileSync(logFile, 'utf8'), /event=payload\.integrity\.absent action=skip-inject/);
  });

  test('TS-05: doctor --user-data-dir renders 3 read-only blocks across JS/Python & preserves omitted compatibility', () => {
    const work = fs.mkdtempSync(path.join(tmpDir, 'ts05-'));
    const asarPath = path.join(work, 'patched.asar');
    const stockAsar = path.join(work, 'stock.asar');
    fs.writeFileSync(stockAsar, createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n'));
    assert.equal(runPatcher(['inject', stockAsar, asarPath]).status, 0);

    const userDataDir = path.join(work, 'userdata');
    const themeDir = path.join(userDataDir, 'custom-theme');
    fs.mkdirSync(themeDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fs.chmodSync(themeDir, 0o700);
    const cssBuf = Buffer.from('/* css */', 'utf8');
    const jsBuf = Buffer.from('/* js */', 'utf8');
    fs.writeFileSync(path.join(themeDir, 'current.css'), cssBuf);
    fs.writeFileSync(path.join(themeDir, 'current.js'), jsBuf);
    fs.writeFileSync(
      path.join(themeDir, 'integrity.json'),
      JSON.stringify({
        schema: 1,
        themeVersion: '0.4.0',
        writtenAt: new Date().toISOString(),
        files: { 'current.css': `sha256:${sha256(cssBuf)}`, 'current.js': `sha256:${sha256(jsBuf)}` },
      }),
    );
    const healthPath = path.join(userDataDir, 'custom-theme-health.json');
    // Missing health -> Mode: unknown, Static Matched: n/a
    const omittedRes = runPatcher(['doctor', asarPath]);
    assert.equal(omittedRes.status, 0);
    assert.ok(
      !omittedRes.stdout.includes('--- Runtime Health ---'),
      'omitted --user-data-dir must stay backward compatible',
    );

    const missingHealthRes = runPatcher(['doctor', asarPath, '--user-data-dir', userDataDir]);
    assert.equal(missingHealthRes.status, 0);
    assert.ok(missingHealthRes.stdout.includes('--- Runtime Health ---'));
    assert.ok(missingHealthRes.stdout.includes('Static Matched : n/a'));
    assert.ok(missingHealthRes.stdout.includes('Mode           : unknown'));
    assert.ok(missingHealthRes.stdout.includes('--- Injection Surface ---'));
    assert.ok(
      missingHealthRes.stdout.includes('Payload SHA256 :') &&
        missingHealthRes.stdout.includes('(integrity.json: match)'),
    );

    // Stale > 24h snapshot -> Mode appends (stale) & read-only preserves mtimes
    const staleAt = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    fs.writeFileSync(
      healthPath,
      JSON.stringify({
        schema: 1,
        themeVersion: '0.4.0',
        registryVersion: 2,
        hostVersion: '2.38.0',
        anchorSource: 'exact',
        total: 7,
        staticTotal: 2,
        staticMatched: 2,
        staticRatio: 1,
        staticMissing: [],
        ondemandMissing: [],
        mode: 'full',
        measuredAt: staleAt,
      }),
    );
    const oldTime = new Date(Date.now() - 60000);
    fs.utimesSync(healthPath, oldTime, oldTime);
    fs.utimesSync(asarPath, oldTime, oldTime);
    const beforeHealthMtime = fs.statSync(healthPath).mtimeMs;
    const beforeAsarMtime = fs.statSync(asarPath).mtimeMs;

    const staleRes = runPatcher(['doctor', asarPath, '--user-data-dir', userDataDir]);
    assert.equal(staleRes.status, 0);
    assert.ok(staleRes.stdout.includes('Registry       : v2 (7 selectors: 2 static, 5 on-demand)'));
    assert.ok(staleRes.stdout.includes('Static Matched : 2/2 (100%)'));
    assert.ok(staleRes.stdout.includes('Mode           : full (stale)'));
    assert.equal(fs.statSync(healthPath).mtimeMs, beforeHealthMtime, 'doctor must never modify snapshot mtime');
    assert.equal(fs.statSync(asarPath).mtimeMs, beforeAsarMtime, 'doctor must never modify app.asar mtime');

    if (python3Available()) {
      const pyRes = spawnSync(
        'python3',
        [PY_PATCHER, MANIFEST_PATH, 'doctor', asarPath, '--user-data-dir', userDataDir],
        {
          encoding: 'utf8',
        },
      );
      assert.equal(pyRes.status, 0, pyRes.stderr);
      assert.ok(pyRes.stdout.includes('--- Runtime Health ---'));
      assert.ok(pyRes.stdout.includes('Mode           : full (stale)'));
      assert.ok(pyRes.stdout.includes('--- Injection Surface ---'));
      assert.ok(pyRes.stdout.includes('(integrity.json: match)'));
    }
  });

  test('TS-06 & TS-07 & TS-27 (core/updater.js): atomic integrity.json, stale health cleanup, block rollback (exit 6), & write locks', () => {
    const updater = require(UPDATER);
    const work = fs.mkdtempSync(path.join(tmpDir, 'ts06-upd-'));
    const staging = path.join(work, 'staging');
    const repo = path.join(work, 'repo');
    const userData = path.join(work, 'userdata');
    const themeDir = path.join(userData, 'custom-theme');
    const healthPath = path.join(userData, 'custom-theme-health.json');
    fs.mkdirSync(path.join(staging, 'dist', 'runtime'), { recursive: true });
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(themeDir, { recursive: true });

    fs.writeFileSync(path.join(staging, 'dist', 'runtime', 'current.css'), '/* new css */');
    fs.writeFileSync(path.join(staging, 'dist', 'runtime', 'current.js'), '/* new js */');
    fs.writeFileSync(
      path.join(staging, 'manifest.json'),
      JSON.stringify({
        version: 'v0.4.0',
        hookVersion: 'v4',
        payloadDir: 'dist/runtime',
        payloads: ['current.css', 'current.js'],
      }),
    );
    fs.writeFileSync(path.join(themeDir, 'current.css'), '/* old css */');
    fs.writeFileSync(path.join(themeDir, 'current.js'), '/* old js */');
    fs.writeFileSync(path.join(themeDir, 'integrity.json'), '{"old":true}');
    fs.writeFileSync(
      path.join(themeDir, 'prefs.json'),
      JSON.stringify({ schema: 1, keepMe: 42, payload: { policy: 'block' } }),
    );
    fs.writeFileSync(healthPath, '{"stale":true}');

    // Simulated block tamper throws PayloadIntegrityError (exitCode 6) and rolls back all 3 files without losing prefs.json
    assert.throws(
      () =>
        updater.applyUpdate(staging, repo, [themeDir], {
          payloadPolicy: 'block',
          onBeforeVerifyPayload: (dir) => {
            fs.writeFileSync(path.join(dir, 'current.js'), '/* tampered during verify */');
          },
        }),
      (err) => err && err.exitCode === 6,
    );
    assert.equal(fs.readFileSync(path.join(themeDir, 'current.css'), 'utf8'), '/* old css */');
    assert.equal(fs.readFileSync(path.join(themeDir, 'current.js'), 'utf8'), '/* old js */');
    assert.equal(fs.readFileSync(path.join(themeDir, 'integrity.json'), 'utf8'), '{"old":true}');
    assert.equal(JSON.parse(fs.readFileSync(path.join(themeDir, 'prefs.json'), 'utf8')).keepMe, 42);
    assert.ok(fs.existsSync(healthPath), 'failed update must not delete existing health snapshot');

    // Successful commit writes integrity.json and deletes stale health snapshot
    updater.applyUpdate(staging, repo, [themeDir], { payloadPolicy: 'block' });
    assert.equal(fs.readFileSync(path.join(themeDir, 'current.css'), 'utf8'), '/* new css */');
    assert.ok(!fs.existsSync(healthPath), 'successful applyUpdate must clear stale custom-theme-health.json');
    const integ = JSON.parse(fs.readFileSync(path.join(themeDir, 'integrity.json'), 'utf8'));
    assert.equal(integ.themeVersion, '0.4.0');
    assert.ok(
      fs.statSync(path.join(themeDir, 'integrity.json')).mtimeMs >=
        fs.statSync(path.join(themeDir, 'current.js')).mtimeMs,
    );

    // TS-27 lock helpers: re-entrant child via AGT_LOCK_TOKEN & stale dead-PID lock reclamation
    const lockUser = path.join(work, 'lock-user');
    const lockDir = path.join(lockUser, 'custom-theme.lock');
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(
      path.join(lockDir, 'owner.json'),
      JSON.stringify({ pid: 999999, token: 'dead', createdAt: '2020-01-01T00:00:00Z' }),
    );
    const reclaimed = updater.acquireWriteLock(lockUser, { entry: 'ts27-reclaim', timeoutMs: 2000 });
    assert.equal(reclaimed.isOwner, true);
    assert.match(
      fs.readFileSync(path.join(lockUser, 'custom-theme-runtime.log'), 'utf8'),
      /event=lock\.stale\.reclaimed pid=999999/,
    );

    const childRes = spawnSync(
      process.execPath,
      [UPDATER, 'apply', '--platform', process.platform === 'win32' ? 'windows' : 'macos', staging, repo, themeDir],
      {
        encoding: 'utf8',
        env: { ...process.env, AGT_LOCK_TOKEN: reclaimed.token },
      },
    );
    // Note: lockUser != dirname(themeDir); verify same-dir reentrancy cleanly:
    updater.releaseWriteLock(reclaimed);
    assert.equal(fs.existsSync(lockDir), false);
    assert.equal(childRes.status, 0, childRes.stderr);

    const sharedLock = updater.acquireWriteLock(path.dirname(themeDir), { entry: 'parent', timeoutMs: 2000 });
    const reentrantChild = spawnSync(
      process.execPath,
      [UPDATER, 'apply', '--platform', process.platform === 'win32' ? 'windows' : 'macos', staging, repo, themeDir],
      {
        encoding: 'utf8',
        env: { ...process.env, AGT_LOCK_TOKEN: sharedLock.token },
      },
    );
    assert.equal(reentrantChild.status, 0, reentrantChild.stderr);
    assert.ok(fs.existsSync(sharedLock.lockDir), 're-entrant child must NOT release parent lock');
    updater.releaseWriteLock(sharedLock);
    assert.ok(!fs.existsSync(sharedLock.lockDir));

    // OPT-23: Stale lock older than 10 minutes is reclaimed even when PID is alive
    const staleLiveDir = path.join(lockUser, 'custom-theme.lock');
    fs.mkdirSync(staleLiveDir, { recursive: true });
    fs.writeFileSync(
      path.join(staleLiveDir, 'owner.json'),
      JSON.stringify({ pid: process.pid, token: 'stale-live', createdAt: '2020-01-01T00:00:00Z' }),
    );
    const reclaimedLive = updater.acquireWriteLock(lockUser, { entry: 'opt23-stale-age', timeoutMs: 2000 });
    assert.equal(reclaimedLive.isOwner, true);
    assert.match(
      fs.readFileSync(path.join(lockUser, 'custom-theme-runtime.log'), 'utf8'),
      /event=lock\.stale\.reclaimed/,
    );
    updater.releaseWriteLock(reclaimedLive);
  });

  if (process.platform !== 'win32') {
    test('TS-04, TS-06, TS-07 & TS-27 (install.sh): permissions 0700/0600, atomic rollback, prefs RMW, block exit 6, write lock & uninstall preservation', () => {
      const work = fs.mkdtempSync(path.join(tmpDir, 'ts-sh-'));
      const fakeApp = path.join(work, 'Antigravity.app');
      const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
      const fakeUserData = path.join(work, 'UserData');
      const fakeEngineDir = path.join(work, 'Engine');
      const fakeHome = path.join(work, 'Home');
      fs.mkdirSync(fakeRes, { recursive: true });
      fs.mkdirSync(fakeHome, { recursive: true });
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n'));

      const env = {
        ...process.env,
        HOME: fakeHome,
        AG_USER_DATA_DIR: fakeUserData,
        AG_ENGINE_DIR: fakeEngineDir,
        AG_LAUNCHCTL_BIN: writeLaunchctlStub(path.join(work, 'launchctl')).stubPath,
        AG_AUTOHEAL_RETRY_DELAY: '0',
        AG_NO_NOTIFY: '1',
      };
      const baseArgs = [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive'];

      // 1. Install with --strict-payload & preserve unknown fields in prefs.json
      const themeDir = path.join(fakeUserData, 'custom-theme');
      fs.mkdirSync(themeDir, { recursive: true });
      fs.writeFileSync(
        path.join(themeDir, 'prefs.json'),
        JSON.stringify({
          schema: 1,
          customExtra: 'keep-me',
          autoheal: { mode: 'notify' },
          payload: { policy: 'record' },
          appearance: { followSystemColorScheme: true, glassIntensity: 'subtle' },
        }),
      );

      let r = spawnSync('bash', [...baseArgs, '--strict-payload'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, `install.sh --strict-payload failed:\n${r.stdout}\n${r.stderr}`);
      // TS-04 permissions: 0700 on themeDir & engineDir, 0600 on integrity.json & prefs.json
      assert.equal(fs.statSync(themeDir).mode & 0o777, 0o700, 'themeDir must be 0700');
      assert.equal(fs.statSync(fakeEngineDir).mode & 0o777, 0o700, 'ENGINE_DIR must be 0700');
      assert.equal(
        fs.statSync(path.join(themeDir, 'integrity.json')).mode & 0o777,
        0o600,
        'integrity.json must be 0600',
      );
      assert.equal(fs.statSync(path.join(themeDir, 'prefs.json')).mode & 0o777, 0o600, 'prefs.json must be 0600');
      const prefs = JSON.parse(fs.readFileSync(path.join(themeDir, 'prefs.json'), 'utf8'));
      assert.equal(prefs.payload.policy, 'block');
      assert.equal(prefs.customExtra, 'keep-me');
      assert.deepEqual(prefs.autoheal, { mode: 'notify' });
      assert.deepEqual(prefs.appearance, { followSystemColorScheme: true, glassIntensity: 'subtle' });

      // Toggle back to record and back to block via --payload-policy
      r = spawnSync('bash', [...baseArgs, '--payload-policy=record', '--install'], { encoding: 'utf8', env });
      assert.equal(r.status, 0);
      assert.equal(JSON.parse(fs.readFileSync(path.join(themeDir, 'prefs.json'), 'utf8')).payload.policy, 'record');

      // 2. TS-06: mid-commit failure rolls back all 3 files byte-for-byte, keeps prefs.json intact, cleans .staging
      const cssFile = path.join(themeDir, 'current.css');
      const jsFile = path.join(themeDir, 'current.js');
      const integFile = path.join(themeDir, 'integrity.json');
      fs.writeFileSync(cssFile, '/* sentinel css */');
      fs.writeFileSync(jsFile, '/* sentinel js */');
      fs.writeFileSync(integFile, '{"sentinel":true}');
      const oldCssHash = sha256(fs.readFileSync(cssFile));
      const oldJsHash = sha256(fs.readFileSync(jsFile));
      const oldIntegHash = sha256(fs.readFileSync(integFile));

      r = spawnSync('bash', [...baseArgs, '--install'], {
        encoding: 'utf8',
        env: { ...env, AG_SIMULATE_COMMIT_FAIL: 'current.js' },
      });
      assert.notEqual(r.status, 0, 'simulated commit failure must abort');
      assert.equal(sha256(fs.readFileSync(cssFile)), oldCssHash);
      assert.equal(sha256(fs.readFileSync(jsFile)), oldJsHash);
      assert.equal(sha256(fs.readFileSync(integFile)), oldIntegHash);
      assert.equal(JSON.parse(fs.readFileSync(path.join(themeDir, 'prefs.json'), 'utf8')).customExtra, 'keep-me');
      assert.equal(
        fs.readdirSync(themeDir).filter((n) => n.startsWith('.staging.') || n.startsWith('.rollback.')).length,
        0,
      );

      // 3. TS-07: block policy post-write tamper fails BEFORE app.asar injection with exit code 6
      const asarBeforeTamper = fs.statSync(fakeAsar).mtimeMs;
      const asarHashBeforeTamper = sha256(fs.readFileSync(fakeAsar));
      r = spawnSync('bash', [...baseArgs, '--payload-policy=block', '--install'], {
        encoding: 'utf8',
        env: { ...env, AG_TEST_SIMULATE_TAMPER: '1' },
      });
      assert.equal(r.status, 6, `block post-write tamper must return exit 6, got ${r.status}:\n${r.stderr}`);
      assert.equal(fs.statSync(fakeAsar).mtimeMs, asarBeforeTamper, 'app.asar mtime must remain untouched on exit 6');
      assert.equal(sha256(fs.readFileSync(fakeAsar)), asarHashBeforeTamper);

      // 4. TS-27: active lock blocks install (exit 1), doctor bypasses lock (exit 0), uninstall preserves prefs.json & logs
      const lockDir = path.join(fakeUserData, 'custom-theme.lock');
      fs.mkdirSync(lockDir, { recursive: true });
      fs.writeFileSync(
        path.join(lockDir, 'owner.json'),
        JSON.stringify({
          pid: process.pid,
          token: 'live-parent-lock',
          createdAt: new Date().toISOString(),
          entry: 'test',
        }),
      );
      const asarLockedBefore = fs.statSync(fakeAsar).mtimeMs;
      const lockedInstall = spawnSync('bash', [...baseArgs, '--install'], {
        encoding: 'utf8',
        env: { ...env, AG_LOCK_TIMEOUT_SEC: '0.2' },
      });
      assert.equal(lockedInstall.status, 1, 'active lock must reject concurrent install with exit 1');
      assert.equal(fs.statSync(fakeAsar).mtimeMs, asarLockedBefore);

      const lockedDoctor = spawnSync('bash', [...baseArgs, '--doctor'], { encoding: 'utf8', env });
      assert.equal(lockedDoctor.status, 0, '--doctor must bypass write lock');
      assert.ok(lockedDoctor.stdout.includes('--- Injection Surface ---'));
      assert.match(lockedDoctor.stdout, /(?:followSystem|跟随系统)=true \| (?:glass|毛玻璃)=subtle/);
      fs.rmSync(lockDir, { recursive: true, force: true });

      // Uninstall deletes integrity.json & custom-theme-health.json while keeping prefs.json & logs
      const healthFile = path.join(fakeUserData, 'custom-theme-health.json');
      const runtimeLog = path.join(fakeUserData, 'custom-theme-runtime.log');
      fs.writeFileSync(healthFile, '{}');
      fs.writeFileSync(runtimeLog, 'keep-log\n');
      r = spawnSync('bash', [...baseArgs, '--uninstall'], { encoding: 'utf8', env });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!fs.existsSync(path.join(themeDir, 'current.css')));
      assert.ok(!fs.existsSync(path.join(themeDir, 'current.js')));
      assert.ok(!fs.existsSync(path.join(themeDir, 'integrity.json')));
      assert.ok(!fs.existsSync(healthFile));
      assert.ok(fs.existsSync(path.join(themeDir, 'prefs.json')), 'uninstall must preserve prefs.json');
      assert.ok(fs.existsSync(runtimeLog), 'uninstall must preserve logs');
    });
  } else {
    test('TS-04, TS-06, TS-07 & TS-27 (install.ps1): icacls owner ACL, atomic rollback, prefs RMW, block exit 6, write lock & uninstall preservation', () => {
      const work = fs.mkdtempSync(path.join(tmpDir, 'ts-ps-'));
      const fakeApp = path.join(work, 'Antigravity');
      const fakeRes = path.join(fakeApp, 'resources');
      const fakeUserData = path.join(work, 'WinUserData');
      fs.mkdirSync(fakeRes, { recursive: true });
      const fakeAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(fakeAsar, createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n'));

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
      const winEnv = { ...process.env, AG_USER_DATA_DIR: fakeUserData, AG_AUTOHEAL_RETRY_DELAY: '0' };
      const themeDir = path.join(fakeUserData, 'custom-theme');
      fs.mkdirSync(themeDir, { recursive: true });
      fs.writeFileSync(
        path.join(themeDir, 'prefs.json'),
        JSON.stringify({
          schema: 1,
          customExtra: 'keep-win',
          payload: { policy: 'record' },
          appearance: { followSystemColorScheme: true, glassIntensity: 'subtle' },
        }),
      );

      let r = spawnSync(psExe, [...psBase, '-StrictPayload'], { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, `install.ps1 -StrictPayload failed:\n${r.stdout}\n${r.stderr}`);
      const icaclsOut = spawnSync('icacls', [themeDir], { encoding: 'utf8' });
      assert.equal(icaclsOut.status, 0);
      assert.match(icaclsOut.stdout, /\(OI\)\(CI\)\(F\)/);
      const winPrefs = JSON.parse(fs.readFileSync(path.join(themeDir, 'prefs.json'), 'utf8'));
      assert.equal(winPrefs.payload.policy, 'block');
      assert.equal(winPrefs.customExtra, 'keep-win');
      assert.deepEqual(winPrefs.appearance, { followSystemColorScheme: true, glassIntensity: 'subtle' });

      const asarBeforeTamper = fs.statSync(fakeAsar).mtimeMs;
      r = spawnSync(psExe, [...psBase, '-PayloadPolicy', 'block'], {
        encoding: 'utf8',
        env: { ...winEnv, AG_TEST_SIMULATE_TAMPER: '1' },
      });
      assert.equal(r.status, 6, `install.ps1 block tamper must exit 6, got ${r.status}:\n${r.stderr}`);
      assert.equal(fs.statSync(fakeAsar).mtimeMs, asarBeforeTamper);

      const docRes = spawnSync(psExe, [...psBase, '-Doctor'], { encoding: 'utf8', env: winEnv });
      assert.equal(docRes.status, 0);
      assert.ok(docRes.stdout.includes('--- Injection Surface ---'));
      assert.ok(docRes.stdout.includes('Theme Dir ACL  :'));
      assert.match(docRes.stdout, /(?:followSystem|跟随系统)=true \| (?:glass|毛玻璃)=subtle/);

      r = spawnSync(psExe, [...psBase, '-Uninstall'], { encoding: 'utf8', env: winEnv });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(fs.existsSync(path.join(themeDir, 'prefs.json')), 'Windows uninstall must preserve prefs.json');
    });
  }

  test('T-03-05: inject writes __AGT_ANCHOR_SOURCE__ (exact vs fallback-regex) identically across JS and Python', () => {
    const patcher = require(PATCHER);
    const work = fs.mkdtempSync(path.join(tmpDir, 't0305-'));
    const exactStock = path.join(work, 'exact-stock.asar');
    const exactJsOut = path.join(work, 'exact-js.asar');
    const fallbackStock = path.join(work, 'fallback-stock.asar');
    const fallbackJsOut = path.join(work, 'fallback-js.asar');

    fs.writeFileSync(exactStock, createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n'));
    fs.writeFileSync(fallbackStock, createSyntheticAsar('void loadHubWindowUrl(win, targetUrl, customOpts);\n'));

    assert.equal(runPatcher(['inject', exactStock, exactJsOut]).status, 0);
    assert.equal(runPatcher(['inject', fallbackStock, fallbackJsOut]).status, 0);

    const exactUtils = patcher.parseAsar(exactJsOut).content;
    const fallbackUtils = patcher.parseAsar(fallbackJsOut).content;
    assert.ok(!exactUtils.includes('__AGT_ANCHOR_SOURCE__'), 'placeholder must be replaced on exact inject');
    assert.ok(!fallbackUtils.includes('__AGT_ANCHOR_SOURCE__'), 'placeholder must be replaced on fallback inject');
    assert.ok(exactUtils.includes("const _ctAnchorSourceRaw = 'exact'"), 'exact inject must embed exact anchorSource');
    assert.ok(
      fallbackUtils.includes("const _ctAnchorSourceRaw = 'fallback-regex'"),
      'fallback inject must embed fallback-regex anchorSource',
    );

    if (python3Available()) {
      const exactPyOut = path.join(work, 'exact-py.asar');
      const fallbackPyOut = path.join(work, 'fallback-py.asar');
      const py1 = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', exactStock, exactPyOut], {
        encoding: 'utf8',
      });
      const py2 = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', fallbackStock, fallbackPyOut], {
        encoding: 'utf8',
      });
      assert.equal(py1.status, 0, py1.stderr);
      assert.equal(py2.status, 0, py2.stderr);
      assert.equal(
        sha256(fs.readFileSync(exactJsOut)),
        sha256(fs.readFileSync(exactPyOut)),
        'JS/Python exact inject byte parity',
      );
      assert.equal(
        sha256(fs.readFileSync(fallbackJsOut)),
        sha256(fs.readFileSync(fallbackPyOut)),
        'JS/Python fallback inject byte parity',
      );
    }
  });

  await testAsync(
    'TS-10: HOOK persists 13-field custom-theme-health.json, appends event=engine.health log, and preserves snapshot on undefined',
    async () => {
      const patcher = require(PATCHER);
      const work = fs.mkdtempSync(path.join(tmpDir, 'ts10-'));
      const userDataDir = path.join(work, 'userdata');
      const themeDir = path.join(userDataDir, 'custom-theme');
      fs.mkdirSync(themeDir, { recursive: true });
      const cssFile = path.join(themeDir, 'current.css');
      const jsFile = path.join(themeDir, 'current.js');
      const healthFile = path.join(userDataDir, 'custom-theme-health.json');
      const logFile = path.join(userDataDir, 'custom-theme-runtime.log');
      fs.writeFileSync(cssFile, '/* css */');
      fs.writeFileSync(jsFile, '/* js */');

      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      const hookBody = fs.readFileSync(path.join(ROOT, 'core', 'hook-body.js'), 'utf8');

      const invokeHook = ({ anchorSource, hostVersionValue, throwVersion, engineResult }) => {
        const hookBlock = patcher.buildHookBlock(manifest, hookBody, anchorSource);
        const listeners = {};
        const fakeWin = {
          isDestroyed: () => false,
          webContents: {
            isDestroyed: () => false,
            on: (ev, fn) => {
              listeners[ev] = fn;
            },
            insertCSS: () => Promise.resolve('css-1'),
            removeInsertedCSS: () => Promise.resolve(),
            executeJavaScript: () => Promise.resolve(engineResult),
          },
        };
        const sandbox = {
          require: (mod) =>
            mod === 'path' || mod === 'node:path' ? path : mod === 'fs' || mod === 'node:fs' ? fs : require(mod),
          process: { pid: process.pid, platform: process.platform, env: { HOME: work, APPDATA: work } },
          Buffer,
          setTimeout,
          clearTimeout,
          win: fakeWin,
          electron_1: {
            app: {
              getPath: () => userDataDir,
              getVersion: () => {
                if (throwVersion) throw new Error('no version');
                return hostVersionValue;
              },
            },
            dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) },
          },
        };
        vm.runInNewContext(hookBlock, sandbox);
        listeners['dom-ready']();
      };

      const enginePayload11 = {
        schema: 1,
        themeVersion: '0.4.0',
        registryVersion: 2,
        total: 7,
        staticTotal: 2,
        staticMatched: 2,
        staticRatio: 1,
        staticMissing: [],
        ondemandMissing: ['media.modal', 'mermaid.viewport', 'settings.dialog', 'settings.wrap', 'mermaid.backdrop'],
        mode: 'full',
        measuredAt: '2026-12-06T12:00:00.000Z',
      };

      invokeHook({ anchorSource: 'exact', hostVersionValue: '2.38.0', engineResult: enginePayload11 });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(fs.existsSync(healthFile), 'HOOK must write custom-theme-health.json');
      const snap1 = JSON.parse(fs.readFileSync(healthFile, 'utf8'));
      assert.equal(Object.keys(snap1).length, 13);
      assert.equal(snap1.hostVersion, '2.38.0');
      assert.equal(snap1.anchorSource, 'exact');
      assert.equal(snap1.mode, 'full');
      const logText = fs.readFileSync(logFile, 'utf8');
      assert.match(
        logText,
        /event=engine\.health version=0\.4\.0 registry=2 host=2\.38\.0 anchor=exact static=2\/2 ratio=1\.00 mode=full missing=-/,
      );

      // Same-version re-injection resolving undefined preserves existing health snapshot
      invokeHook({ anchorSource: 'exact', hostVersionValue: '2.38.0', engineResult: undefined });
      await new Promise((r) => setTimeout(r, 20));
      const snapAfterUndef = JSON.parse(fs.readFileSync(healthFile, 'utf8'));
      assert.deepEqual(snapAfterUndef, snap1, 'undefined engine return must preserve existing health snapshot');

      // fallback-regex + throwing app.getVersion -> hostVersion='unknown', anchorSource='fallback-regex'
      invokeHook({
        anchorSource: 'fallback-regex',
        throwVersion: true,
        engineResult: {
          ...enginePayload11,
          staticMatched: 1,
          staticRatio: 0.5,
          staticMissing: ['pane.maximize'],
          mode: 'degraded',
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      const snap2 = JSON.parse(fs.readFileSync(healthFile, 'utf8'));
      assert.equal(snap2.hostVersion, 'unknown');
      assert.equal(snap2.anchorSource, 'fallback-regex');
      assert.equal(snap2.mode, 'degraded');
    },
  );

  test('TS-14 & T-03-00: doctor --user-data-dir corrupt health fallback & --dump-dom-outline CLI', () => {
    const work = fs.mkdtempSync(path.join(tmpDir, 'ts14-'));
    const stockAsar = path.join(work, 'stock.asar');
    const patchedAsar = path.join(work, 'patched.asar');
    const userDataDir = path.join(work, 'userdata');
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(stockAsar, createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n'));
    assert.equal(runPatcher(['inject', stockAsar, patchedAsar]).status, 0);

    fs.writeFileSync(path.join(userDataDir, 'custom-theme-health.json'), '{corrupt json!!!');
    const docRes = runPatcher(['doctor', patchedAsar, '--user-data-dir', userDataDir]);
    assert.equal(docRes.status, 0);
    assert.ok(docRes.stdout.includes('Static Matched : n/a'));
    assert.ok(docRes.stdout.includes('Mode           : unknown'));

    const helpRes = runPatcher(['--dump-dom-outline', '--help']);
    assert.equal(helpRes.status, 0);
    const rawHtmlPath = path.join(work, 'raw.html');
    const outPath = path.join(work, 'outline.html');
    fs.writeFileSync(
      rawHtmlPath,
      '<div data-testid="pane-titlebar-toolbar" data-secret="x@y.com">User Secret Text</div>',
    );
    const dumpRes = runPatcher(['--dump-dom-outline', '--input', rawHtmlPath, '--output', outPath]);
    assert.equal(dumpRes.status, 0);
    const outline = fs.readFileSync(outPath, 'utf8');
    assert.ok(outline.includes('data-testid="pane-titlebar-toolbar"'));
    assert.ok(!outline.includes('User Secret Text'));
    assert.ok(!outline.includes('data-secret'));
  });

  test('TS-16 (OPT-04): SUPPORTED_PROTOCOL & detectHookProtocol reject proto>4 writes (exit 5) and keep reads open', () => {
    const patcher = require(PATCHER);
    assert.equal(patcher.SUPPORTED_PROTOCOL, 4);
    assert.equal(patcher.detectHookProtocol('clean js'), null);
    assert.equal(patcher.detectHookProtocol('/* === Antigravity Custom Theme Hook v3 === */'), 3);
    assert.equal(patcher.detectHookProtocol('/* === Antigravity Custom Theme Hook v4 (proto=4) === */'), 4);
    assert.equal(patcher.detectHookProtocol('/* === Antigravity Custom Theme Hook v9 (proto=99) === */'), 99);

    const work = fs.mkdtempSync(path.join(tmpDir, 'ts16-proto-'));
    const protoAsar = path.join(work, 'proto99.asar');
    const outAsar = path.join(work, 'out.asar');
    const cfg = patcher.getEngineConfig(MANIFEST_PATH);
    fs.writeFileSync(
      protoAsar,
      createSyntheticAsar(
        `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook v99 (proto=99) === */\n// future\n${cfg.hookEndMarker}\n`,
      ),
    );
    for (const wAct of ['inject', 'strip']) {
      const res = runPatcher([wAct, protoAsar, outAsar]);
      assert.equal(res.status, 5, `${wAct} must fail with exit 5 on proto mismatch`);
      assert.match(res.stderr, /PROTOCOL_MISMATCH expected=4 actual=99 resolution=run-install-from-newer-release/);
      assert.ok(!fs.existsSync(outAsar));
    }
    const docRes = runPatcher(['doctor', protoAsar, '--json']);
    assert.equal(docRes.status, 0);
    assert.match(docRes.stderr, /PROTOCOL_MISMATCH expected=4 actual=99 resolution=run-install-from-newer-release/);
    assert.ok(!docRes.stdout.trim().includes('\n'), 'doctor --json must emit compact JSON');
  });

  if (process.platform !== 'win32') {
    test('TS-18 (Unix): install.sh propagates engine exit code 5 untouched on protocol mismatch', () => {
      const patcher = require(PATCHER);
      const work = fs.mkdtempSync(path.join(tmpDir, 'ts18-unix-'));
      const fakeApp = path.join(work, 'Antigravity.app');
      const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
      const fakeUserData = path.join(work, 'UserData');
      const backupDir = path.join(work, 'Backups');
      const cfg = patcher.getEngineConfig(MANIFEST_PATH);
      fs.mkdirSync(fakeRes, { recursive: true });
      fs.mkdirSync(fakeUserData, { recursive: true });
      fs.mkdirSync(backupDir, { recursive: true });
      const protoAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(
        protoAsar,
        createSyntheticAsar(
          `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook v99 (proto=99) === */\n// future\n${cfg.hookEndMarker}\n`,
        ),
      );
      const protoSha = sha256(fs.readFileSync(protoAsar));
      const res = spawnSync(
        'bash',
        [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive', '--install'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            AG_USER_DATA_DIR: fakeUserData,
            AG_BACKUP_DIR: backupDir,
          },
        },
      );
      assert.equal(res.status, 5, `install.sh must propagate exit 5, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
      assert.equal(sha256(fs.readFileSync(protoAsar)), protoSha, 'app.asar must remain untouched on exit 5');
    });
  } else {
    test('TS-18 (Windows): install.ps1 propagates engine exit code 5 untouched on protocol mismatch', () => {
      const patcher = require(PATCHER);
      const work = fs.mkdtempSync(path.join(tmpDir, 'ts18-win-'));
      const fakeApp = path.join(work, 'Antigravity');
      const fakeRes = path.join(fakeApp, 'resources');
      const fakeUserData = path.join(work, 'WinUserData');
      const cfg = patcher.getEngineConfig(MANIFEST_PATH);
      fs.mkdirSync(fakeRes, { recursive: true });
      fs.mkdirSync(fakeUserData, { recursive: true });
      const protoAsar = path.join(fakeRes, 'app.asar');
      fs.writeFileSync(
        protoAsar,
        createSyntheticAsar(
          `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook v99 (proto=99) === */\n// future\n${cfg.hookEndMarker}\n`,
        ),
      );
      const protoSha = sha256(fs.readFileSync(protoAsar));
      const psExe = resolveWindowsPowerShellExe();
      const res = spawnSync(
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
        ],
        {
          encoding: 'utf8',
          env: { ...process.env, AG_USER_DATA_DIR: fakeUserData, AG_AUTOHEAL_RETRY_DELAY: '0' },
        },
      );
      assert.equal(
        res.status,
        5,
        `install.ps1 must propagate exit 5, got ${res.status}:\n${res.stdout}\n${res.stderr}`,
      );
      assert.equal(sha256(fs.readFileSync(protoAsar)), protoSha, 'app.asar must remain untouched on exit 5');
    });
  }
} finally {
  finish();
}
