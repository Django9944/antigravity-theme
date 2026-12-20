#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAsarSuite } from './harness.mjs';
import {
  createSyntheticAsar,
  HOOK_BODY_PATH,
  INS01_ANCHORLESS_UTILS,
  INS01_MANIFEST,
  INS01_STOCK_UTILS,
  INS01_UNSTRIPPABLE_UTILS,
  INSPECT_JSON_KEYS,
  MANIFEST_PATH,
  PATCHER,
  PY_PATCHER,
  python3Available,
  ROOT,
  runPatcher,
  sha256,
  verifyNeighborIntact,
} from './test-helpers.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const { tmpDir, test, finish } = createAsarSuite('ag-asar-core-');
try {
  test('manifest.json schema, repository identity, and compiled runtime payloads', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    assert.match(manifest.version, /^v\d+\.\d+\.\d+/, 'version must be semver-like vX.Y.Z');
    assert.equal(manifest.repo, 'Django9944/antigravity-theme');
    assert.equal(manifest.payloadDir, 'dist/runtime');
    assert.match(
      manifest.hostUpdaterUrl,
      /^https:\/\/antigravity-hub-auto-updater-/,
      'hostUpdaterUrl must point to official Antigravity updater',
    );
    assert.match(manifest.verifiedHostVersion, /^\d+\.\d+\.\d+/, 'verifiedHostVersion must be defined');
    assert.ok(Array.isArray(manifest.anchors) && manifest.anchors.length >= 2);
    assert.ok(
      Array.isArray(manifest.payloads) &&
        manifest.payloads.includes('current.css') &&
        manifest.payloads.includes('current.js'),
    );
    for (const p of manifest.payloads) {
      assert.ok(
        fs.existsSync(path.join(ROOT, manifest.payloadDir, p)),
        `payload ${manifest.payloadDir}/${p} must exist`,
      );
    }
  });

  test('desktop JS modules and scripts pass node --check', () => {
    for (const rel of [
      path.join('dist', 'runtime', 'current.js'),
      path.join('core', 'asar-patcher.js'),
      path.join('core', 'hook-body.js'),
      path.join('core', 'updater.js'),
      path.join('scripts', 'check-host-compat.mjs'),
      path.join('scripts', 'check-antigravity-upstream.mjs'),
      path.join('preview', 'app.js'),
    ]) {
      const res = spawnSync(process.execPath, ['--check', path.join(ROOT, rel)], { encoding: 'utf8' });
      assert.equal(res.status, 0, `${rel} syntax check failed: ${res.stderr}`);
    }
  });

  test('dist/runtime/current.js THEME_PACK_VERSION matches manifest.json and defaults to orbital', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    const js = fs.readFileSync(path.join(ROOT, 'dist', 'runtime', 'current.js'), 'utf8');
    const m = js.match(/const\s+THEME_PACK_VERSION\s*=\s*['"]([^'"]+)['"]/);
    assert.ok(m, 'current.js must define THEME_PACK_VERSION');
    assert.equal(m[1], manifest.version, 'current.js THEME_PACK_VERSION must match manifest.json version');
    assert.match(js, /return\s+['"]orbital['"];/, 'default theme fallback must be orbital');
    assert.ok(js.includes('"id":"orbital"'), 'current.js must register orbital theme');
    assert.ok(js.includes('"id":"stock"'), 'current.js must register stock reset option');
  });

  test('dist/runtime/current.css has balanced braces and theme scoping', () => {
    const css = fs.readFileSync(path.join(ROOT, 'dist', 'runtime', 'current.css'), 'utf8');
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const opens = (clean.match(/\{/g) || []).length;
    const closes = (clean.match(/\}/g) || []).length;
    assert.equal(opens, closes, `current.css unbalanced braces: {=${opens}, }=${closes}`);
    assert.ok(
      css.includes('html[data-ag-custom-theme]'),
      'current.css must scope styles under html[data-ag-custom-theme]',
    );
  });

  const anchorFixtures = [
    {
      name: 'Antigravity < 2.34 (win.loadURL)',
      code: 'function openHub(win, url) {\n    void win.loadURL(url);\n    return win;\n}\n',
    },
    {
      name: 'Antigravity 2.34+ (loadHubWindowUrl)',
      code: 'function openHub(win, url, skipBootstrapMint) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n',
    },
    {
      name: 'Future fallback regex variant',
      code: 'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint: true, extra: 1 });\n    return win;\n}\n',
    },
  ];

  for (const [fxIdx, fx] of anchorFixtures.entries()) {
    test(`Full ASAR lifecycle (inspect -> inject -> idempotent -> doctor -> strip -> byte-exact): ${fx.name}`, () => {
      const stockBuf = createSyntheticAsar(fx.code);
      const stockHash = sha256(stockBuf);
      const stockPath = path.join(tmpDir, `stock-${fxIdx}.asar`);
      const patched1 = path.join(tmpDir, `patched1-${fxIdx}.asar`);
      const patched2 = path.join(tmpDir, `patched2-${fxIdx}.asar`);
      const stripped = path.join(tmpDir, `stripped-${fxIdx}.asar`);
      fs.writeFileSync(stockPath, stockBuf);

      let r = runPatcher(['inspect', stockPath]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), 'CLEAN');

      r = runPatcher(['inject', stockPath, patched1]);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout.trim(), /^INJECT_OK:\d+$/);
      verifyNeighborIntact(patched1);

      r = runPatcher(['inspect', patched1]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), 'PATCHED_V4');

      r = runPatcher(['verify-patched', patched1]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), 'VERIFY_OK');

      r = runPatcher(['inject', patched1, patched2]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(
        sha256(fs.readFileSync(patched1)),
        sha256(fs.readFileSync(patched2)),
        're-inject must be byte-idempotent',
      );

      r = runPatcher(['doctor', patched1, '--json']);
      assert.equal(r.status, 0, r.stderr);
      const doc = JSON.parse(r.stdout);
      assert.equal(doc.status, 'PATCHED_V4');
      assert.equal(doc.integrityOk, true);
      assert.equal(doc.boundsOk, true);

      r = runPatcher(['strip', patched1, stripped]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), 'STRIP_OK');
      verifyNeighborIntact(stripped);

      r = runPatcher(['verify-clean', stripped]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), 'CLEAN_OK');

      const strippedHash = sha256(fs.readFileSync(stripped));
      assert.equal(strippedHash, stockHash, 'stripped ASAR must match original stock ASAR byte-for-byte');
    });
  }

  test('Legacy hook upgrade to V1 and clean strip to stock', () => {
    const stockCode = 'function openHub(win, url) {\n    void win.loadURL(url);\n    return win;\n}\n';
    const legacyHook =
      '    // === Antigravity custom-theme injection hook (start) ===\n' +
      '    console.log("old");\n' +
      '    // === Antigravity custom-theme injection hook (end) ===\n';
    const legacyCode = stockCode.replace('void win.loadURL(url);\n', `void win.loadURL(url);\n${legacyHook}`);

    const stockBuf = createSyntheticAsar(stockCode);
    const legacyPath = path.join(tmpDir, 'legacy.asar');
    const upgradedPath = path.join(tmpDir, 'upgraded.asar');
    const strippedPath = path.join(tmpDir, 'legacy-stripped.asar');
    fs.writeFileSync(legacyPath, createSyntheticAsar(legacyCode));

    let r = runPatcher(['inspect', legacyPath]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'PATCHED_LEGACY');

    r = runPatcher(['inject', legacyPath, upgradedPath]);
    assert.equal(r.status, 0, r.stderr);

    r = runPatcher(['verify-patched', upgradedPath]);
    assert.equal(r.status, 0, r.stderr);

    r = runPatcher(['strip', upgradedPath, strippedPath]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(sha256(fs.readFileSync(strippedPath)), sha256(stockBuf));
  });

  test('V1 hook upgrades cleanly to V2 without duplicate did-finish-load listener', () => {
    const stockCode =
      'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
    const v1Hook =
      '\n/* === Antigravity Custom Theme Hook v1 === */\n' +
      'console.log("v1");\n' +
      '/* === End Antigravity Custom Theme Hook === */';
    const v1Code = stockCode.replace(
      'void loadHubWindowUrl(win, url, { skipBootstrapMint });',
      `void loadHubWindowUrl(win, url, { skipBootstrapMint });${v1Hook}`,
    );

    const stockBuf = createSyntheticAsar(stockCode);
    const v1Path = path.join(tmpDir, 'v1.asar');
    const v2Path = path.join(tmpDir, 'v2.asar');
    const strippedPath = path.join(tmpDir, 'v2-stripped.asar');
    fs.writeFileSync(v1Path, createSyntheticAsar(v1Code));

    let r = runPatcher(['inspect', v1Path]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'PATCHED_LEGACY');

    r = runPatcher(['inject', v1Path, v2Path]);
    assert.equal(r.status, 0, r.stderr);

    r = runPatcher(['inspect', v2Path]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'PATCHED_V4');

    const v2Text = fs.readFileSync(v2Path, 'utf8');
    assert.ok(v2Text.includes("win.webContents.on('dom-ready'"), 'hook must listen on dom-ready');
    assert.ok(!v2Text.includes('did-finish-load'), 'hook must not register duplicate did-finish-load');

    // Exercise HOOK_BLOCK runtime behavior: deduplicated dom-ready + mtime cache invalidation on Cmd+R (userData only)
    const hookMatch = v2Text.match(
      /(\/\* === Antigravity Custom Theme Hook v4 \(proto=4\) === \*\/[\s\S]*?\/\* === End Antigravity Custom Theme Hook === \*\/)/,
    );
    assert.ok(hookMatch, 'v4 hook block must be extractable');
    const hookThemeDir = path.join(tmpDir, 'hook-userdata', 'custom-theme');
    fs.mkdirSync(hookThemeDir, { recursive: true });
    const cssFile = path.join(hookThemeDir, 'current.css');
    const jsFile = path.join(hookThemeDir, 'current.js');
    fs.writeFileSync(cssFile, '/* css v1 */', 'utf8');
    fs.writeFileSync(jsFile, '/* js v1 */', 'utf8');

    const listeners = Object.create(null);
    const insertedCss = [];
    const removedKeys = [];
    const executedJs = [];
    const fakeWin = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        on: (ev, fn) => {
          if (!listeners[ev]) listeners[ev] = [];
          listeners[ev].push(fn);
        },
        insertCSS: (css) => {
          insertedCss.push(css);
          return Promise.resolve(`key-${insertedCss.length}`);
        },
        removeInsertedCSS: (k) => {
          removedKeys.push(k);
          return Promise.resolve();
        },
        executeJavaScript: (js) => {
          executedJs.push(js);
          return Promise.resolve();
        },
      },
    };
    const fakeElectron = { app: { getPath: () => path.join(tmpDir, 'hook-userdata') } };
    const origResourcesPath = process.resourcesPath;
    process.resourcesPath = path.join(tmpDir, 'hook-res');
    try {
      const runner = new Function('require', 'process', 'win', 'electron_1', hookMatch[1]);
      runner(require, process, fakeWin, fakeElectron);
    } finally {
      process.resourcesPath = origResourcesPath;
    }
    assert.equal((listeners['dom-ready'] || []).length, 1);
    assert.equal((listeners['did-finish-load'] || []).length, 0);

    listeners['dom-ready'][0]();
    listeners['dom-ready'][0]();
    assert.equal(insertedCss.length, 1, 'duplicate dom-ready within same navigation must be ignored');
    assert.equal(executedJs.length, 1);

    // Simulate in-page navigation (must NOT re-inject)
    listeners['did-start-navigation'][0]({ isMainFrame: true, isInPlace: true });
    listeners['dom-ready'][0]();
    assert.equal(insertedCss.length, 1);

    // Simulate hot-updated file + Cmd+R main-frame navigation (must pick up updated CSS)
    fs.writeFileSync(cssFile, '/* css v2-hot-updated */', 'utf8');
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(cssFile, futureTime, futureTime);
    listeners['did-start-navigation'][0]({ isMainFrame: true, isInPlace: false });
    listeners['dom-ready'][0]();
    assert.equal(insertedCss.length, 2);
    assert.equal(insertedCss[1], '/* css v2-hot-updated */');

    r = runPatcher(['strip', v2Path, strippedPath]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(sha256(fs.readFileSync(strippedPath)), sha256(stockBuf));
  });

  test('F18: fallback anchor containing $& does not corrupt injected hook', () => {
    const anchorLine = 'void loadHubWindowUrl(win, "$&");';
    const stockCode = `function openHub(win) {\n    ${anchorLine}\n    return win;\n}\n`;
    const stockPath = path.join(tmpDir, 'dollar-anchor.asar');
    const patchedPath = path.join(tmpDir, 'dollar-patched.asar');
    fs.writeFileSync(stockPath, createSyntheticAsar(stockCode));

    const r = runPatcher(['inject', stockPath, patchedPath]);
    assert.equal(r.status, 0, r.stderr);
    const patchedRaw = fs.readFileSync(patchedPath, 'utf8');
    assert.ok(patchedRaw.includes(`${anchorLine}\n${INS01_MANIFEST.hookStartMarker}`));
    assert.equal(runPatcher(['verify-patched', patchedPath]).status, 0);
  });

  test('F13: fuse inspection gates inject and reports ElectronAsarIntegrity match/mismatch', () => {
    const stockCode =
      'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
    const stockBuf = createSyntheticAsar(stockCode);
    const jsonLen = stockBuf.readUInt32LE(12);
    const stockHeaderSha = sha256(stockBuf.subarray(16, 16 + jsonLen));

    const buildFakeMacBundle = (name, integrityByte) => {
      const appDir = path.join(tmpDir, name);
      const resDir = path.join(appDir, 'Contents', 'Resources');
      const fwDir = path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A');
      fs.mkdirSync(resDir, { recursive: true });
      fs.mkdirSync(fwDir, { recursive: true });
      const asarPath = path.join(resDir, 'app.asar');
      fs.writeFileSync(asarPath, stockBuf);
      const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
      const wire = Buffer.concat([
        Buffer.from('padding-prefix-'),
        sentinel,
        Buffer.from([1, 9]),
        Buffer.from(`1011${integrityByte}0011`, 'ascii'),
        Buffer.from('-padding-suffix'),
      ]);
      fs.writeFileSync(path.join(fwDir, 'Electron Framework'), wire);
      fs.writeFileSync(
        path.join(appDir, 'Contents', 'Info.plist'),
        `<?xml version="1.0"?><plist><dict><key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict><key>algorithm</key><string>SHA256</string><key>hash</key><string>${stockHeaderSha}</string></dict></dict></dict></plist>`,
        'utf8',
      );
      return asarPath;
    };

    const blockedAsar = buildFakeMacBundle('FuseBlocked.app', '1');
    let r = runPatcher(['doctor', blockedAsar, '--json']);
    assert.equal(r.status, 2, 'doctor must exit 2 when EnableEmbeddedAsarIntegrityValidation is enabled');
    const blockedDoc = JSON.parse(r.stdout);
    assert.equal(blockedDoc.fuses.binaryFound, true);
    assert.equal(blockedDoc.fuses.asarIntegrityValidationEnabled, true);
    assert.equal(blockedDoc.fuses.plistHeaderMatch, true);

    const refusedOut = path.join(tmpDir, 'refused.asar');
    r = runPatcher(['inject', blockedAsar, refusedOut]);
    assert.notEqual(r.status, 0, 'inject must refuse when EnableEmbeddedAsarIntegrityValidation is enabled');
    assert.ok(r.stderr.includes('EnableEmbeddedAsarIntegrityValidation'));

    const safeAsar = buildFakeMacBundle('FuseSafe.app', '0');
    r = runPatcher(['doctor', safeAsar, '--json']);
    assert.equal(r.status, 0, r.stderr);
    const safeDoc = JSON.parse(r.stdout);
    assert.equal(safeDoc.fuses.asarIntegrityValidationEnabled, false);
    assert.equal(safeDoc.fuses.plistHeaderMatch, true);

    const patchedAsar = path.join(path.dirname(safeAsar), 'app.patched.asar');
    r = runPatcher(['inject', safeAsar, patchedAsar]);
    assert.equal(r.status, 0, r.stderr);
    fs.copyFileSync(patchedAsar, safeAsar);
    r = runPatcher(['doctor', safeAsar, '--json']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).fuses.plistHeaderMatch, false);
    const safePatchedTxt = runPatcher(['doctor', safeAsar]);
    assert.equal(safePatchedTxt.status, 0, safePatchedTxt.stderr);
    assert.match(safePatchedTxt.stdout, /Plist Hash\s+:\s+Mismatch \(expected when patched\)/);

    // RunAsNode (fuse 0) reporting in doctor --json and text output
    const buildFuseApp = (name, runAsNodeByte) => {
      const appDir = path.join(tmpDir, name);
      const resDir = path.join(appDir, 'Contents', 'Resources');
      const fwDir = path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A');
      fs.mkdirSync(resDir, { recursive: true });
      fs.mkdirSync(fwDir, { recursive: true });
      const asarPath = path.join(resDir, 'app.asar');
      fs.writeFileSync(asarPath, stockBuf);
      const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
      const wire = Buffer.concat([sentinel, Buffer.from([1, 9]), Buffer.from(`${runAsNodeByte}01100011`, 'ascii')]);
      fs.writeFileSync(path.join(fwDir, 'Electron Framework'), wire);
      return asarPath;
    };
    const rnOn = buildFuseApp('FuseRunAsNodeOn.app', '1');
    const rnOff = buildFuseApp('FuseRunAsNodeOff.app', '0');
    const rOn = runPatcher(['doctor', rnOn, '--json']);
    assert.equal(rOn.status, 0, rOn.stderr);
    assert.equal(JSON.parse(rOn.stdout).fuses.runAsNodeEnabled, true);
    const rOnTxt = runPatcher(['doctor', rnOn]);
    assert.equal(rOnTxt.status, 0, rOnTxt.stderr);
    assert.match(rOnTxt.stdout, /Fuse RunAsNode\s+:\s+Enabled/);
    const rOff = runPatcher(['doctor', rnOff, '--json']);
    assert.equal(rOff.status, 0, rOff.stderr);
    assert.equal(JSON.parse(rOff.stdout).fuses.runAsNodeEnabled, false);
    const rOffTxt = runPatcher(['doctor', rnOff]);
    assert.equal(rOffTxt.status, 0, rOffTxt.stderr);
    assert.match(rOffTxt.stdout, /Fuse RunAsNode\s+:\s+Disabled/);
  });

  test('Multi-block (>4MB) utils.js integrity calculation and round-trip', () => {
    const bigPad = `// ${'x'.repeat(4 * 1024 * 1024 + 1024)}\n`;
    const bigCode = `${bigPad}void loadHubWindowUrl(win, url, { skipBootstrapMint });\n`;
    const stockBuf = createSyntheticAsar(bigCode);
    const stockPath = path.join(tmpDir, 'big.asar');
    const patchedPath = path.join(tmpDir, 'big-patched.asar');
    const strippedPath = path.join(tmpDir, 'big-stripped.asar');
    fs.writeFileSync(stockPath, stockBuf);

    let r = runPatcher(['inject', stockPath, patchedPath]);
    assert.equal(r.status, 0, r.stderr);

    r = runPatcher(['verify-patched', patchedPath]);
    assert.equal(r.status, 0, r.stderr);

    r = runPatcher(['strip', patchedPath, strippedPath]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(sha256(fs.readFileSync(strippedPath)), sha256(stockBuf));
  });

  test('Missing anchor fails safely with exit code 2', () => {
    const badPath = path.join(tmpDir, 'no-anchor.asar');
    fs.writeFileSync(badPath, createSyntheticAsar('function unrelated() { return 42; }\n'));

    const r = runPatcher(['inspect', badPath]);
    assert.equal(r.status, 2);
    assert.ok(r.stderr.includes('ANCHOR_MISSING'));

    const d = runPatcher(['doctor', badPath, '--json']);
    assert.equal(d.status, 2);
    assert.equal(JSON.parse(d.stdout).status, 'ANCHOR_MISSING');
  });

  test('inspect --json reports hook markers and anchor state, exits non-zero only for unparseable ASARs, and JS/Python output match byte-for-byte (INS-01)', () => {
    const currentStatus = `PATCHED_${INS01_MANIFEST.hookVersion.toUpperCase()}`;
    const legacyHook =
      '    // === Antigravity custom-theme injection hook (start) ===\n' +
      '    console.log("old");\n' +
      '    // === Antigravity custom-theme injection hook (end) ===\n';
    const v1Hook =
      '\n/* === Antigravity Custom Theme Hook v1 === */\nconsole.log("v1");\n/* === End Antigravity Custom Theme Hook === */';
    const hookedNoAnchor = INS01_ANCHORLESS_UTILS.replace(
      'void openHubWindowNext(win, url);\n',
      `void openHubWindowNext(win, url);\n${INS01_MANIFEST.hookStartMarker}\nconsole.log("hook");\n${INS01_MANIFEST.hookEndMarker}\n`,
    );

    const cleanPath = path.join(tmpDir, 'ij-clean.asar');
    fs.writeFileSync(cleanPath, createSyntheticAsar(INS01_STOCK_UTILS));
    const patchedPath = path.join(tmpDir, 'ij-patched.asar');
    const injected = runPatcher(['inject', cleanPath, patchedPath]);
    assert.equal(injected.status, 0, injected.stderr);

    const fixtures = [
      {
        name: 'clean',
        file: cleanPath,
        expected: {
          status: 'CLEAN',
          hasCurrentHook: false,
          hasOutdatedHook: false,
          hasLegacyHook: false,
          hasAnchor: true,
        },
      },
      {
        name: 'patched',
        file: patchedPath,
        expected: {
          status: currentStatus,
          hasCurrentHook: true,
          hasOutdatedHook: false,
          hasLegacyHook: false,
          hasAnchor: true,
        },
      },
      {
        name: 'legacy-patched',
        code: INS01_STOCK_UTILS.replace('{ skipBootstrapMint });\n', `{ skipBootstrapMint });\n${legacyHook}`),
        expected: {
          status: 'PATCHED_LEGACY',
          hasCurrentHook: false,
          hasOutdatedHook: false,
          hasLegacyHook: true,
          hasAnchor: true,
        },
      },
      {
        name: 'outdated-v1',
        code: INS01_STOCK_UTILS.replace('{ skipBootstrapMint });', `{ skipBootstrapMint });${v1Hook}`),
        expected: {
          status: 'PATCHED_LEGACY',
          hasCurrentHook: false,
          hasOutdatedHook: true,
          hasLegacyHook: false,
          hasAnchor: true,
        },
      },
      {
        name: 'unstrippable',
        code: INS01_UNSTRIPPABLE_UTILS,
        expected: {
          status: 'PATCHED_LEGACY',
          hasCurrentHook: false,
          hasOutdatedHook: true,
          hasLegacyHook: false,
          hasAnchor: true,
        },
      },
      {
        name: 'anchor-less',
        code: INS01_ANCHORLESS_UTILS,
        expected: {
          status: 'ANCHOR_MISSING',
          hasCurrentHook: false,
          hasOutdatedHook: false,
          hasLegacyHook: false,
          hasAnchor: false,
        },
      },
      {
        name: 'anchor-less-with-hook',
        code: hookedNoAnchor,
        expected: {
          status: 'ANCHOR_MISSING',
          hasCurrentHook: true,
          hasOutdatedHook: false,
          hasLegacyHook: false,
          hasAnchor: false,
        },
      },
    ];
    for (const fx of fixtures) {
      if (!fx.file) {
        fx.file = path.join(tmpDir, `ij-${fx.name}.asar`);
        fs.writeFileSync(fx.file, createSyntheticAsar(fx.code));
      }
    }
    const garbagePath = path.join(tmpDir, 'ij-garbage.asar');
    fs.writeFileSync(garbagePath, Buffer.from('this is not an asar archive'));

    const jsOutputs = new Map();
    for (const fx of fixtures) {
      const plain = runPatcher(['inspect', fx.file]);
      if (fx.expected.hasAnchor) {
        assert.equal(plain.status, 0, `${fx.name}: plain inspect must keep exit 0: ${plain.stderr}`);
        assert.equal(plain.stdout.trim(), fx.expected.status, `${fx.name}: plain inspect output must stay unchanged`);
      } else {
        assert.equal(plain.status, 2, `${fx.name}: plain inspect must keep exit 2 for a missing anchor`);
        assert.equal(plain.stdout, '');
        assert.ok(plain.stderr.includes('ANCHOR_MISSING'));
      }

      const res = runPatcher(['inspect', fx.file, '--json']);
      assert.equal(res.status, 0, `${fx.name}: inspect --json must exit 0 whenever the ASAR parses: ${res.stderr}`);
      const parsed = JSON.parse(res.stdout);
      assert.deepEqual(Object.keys(parsed), INSPECT_JSON_KEYS, `${fx.name}: inspect --json key order`);
      assert.deepEqual(parsed, fx.expected, `${fx.name}: inspect --json fields`);
      assert.equal(
        res.stdout,
        `${JSON.stringify(fx.expected)}\n`,
        `${fx.name}: inspect --json must print one compact JSON line`,
      );
      jsOutputs.set(fx.name, { plain, res });
    }
    const jsGarbage = runPatcher(['inspect', garbagePath, '--json']);
    assert.equal(jsGarbage.status, 1, 'inspect --json must exit 1 when the ASAR cannot be parsed');
    assert.equal(jsGarbage.stdout, '');

    if (!python3Available()) {
      console.log('[SKIP] python3 unavailable: Python fallback inspect --json parity');
      return;
    }
    // Windows text-mode stdout turns \n into \r\n; the Python engine only ever runs from install.sh on macOS.
    const normalizeEol = (s) => (process.platform === 'win32' ? s.replace(/\r\n/g, '\n') : s);
    const runPy = (args) => spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, ...args], { encoding: 'utf8' });
    for (const fx of fixtures) {
      const js = jsOutputs.get(fx.name);
      const pyPlain = runPy(['inspect', fx.file]);
      assert.equal(
        pyPlain.status,
        js.plain.status,
        `${fx.name}: Python plain inspect exit code must match JS: ${pyPlain.stderr}`,
      );
      assert.equal(
        normalizeEol(pyPlain.stdout),
        js.plain.stdout,
        `${fx.name}: Python plain inspect output must match JS`,
      );
      const pyJson = runPy(['inspect', fx.file, '--json']);
      assert.equal(pyJson.status, 0, `${fx.name}: Python inspect --json must exit 0: ${pyJson.stderr}`);
      assert.equal(
        normalizeEol(pyJson.stdout),
        js.res.stdout,
        `${fx.name}: Python inspect --json must match JS byte-for-byte`,
      );
    }
    const pyGarbage = runPy(['inspect', garbagePath, '--json']);
    assert.equal(pyGarbage.status, 1, 'Python inspect --json must exit 1 when the ASAR cannot be parsed');
    assert.equal(pyGarbage.stdout, '');
  });

  test('Batch 3: editorconfig PS1 BOM guard, Python fallback HOOK_BLOCK parity, and FuseBlocked rejection (P1-1, P1-2)', () => {
    const editorConfig = fs.readFileSync(path.join(ROOT, '.editorconfig'), 'utf8');
    assert.ok(editorConfig.includes('[*.ps1]'), '.editorconfig must define [*.ps1]');
    assert.ok(editorConfig.includes('charset = utf-8-bom'), '.editorconfig [*.ps1] must protect utf-8-bom');
    assert.ok(editorConfig.includes('[*.bat]'), '.editorconfig must define [*.bat]');
    assert.ok(editorConfig.includes('end_of_line = crlf'), '.editorconfig [*.bat] must protect crlf');

    const gitAttributes = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
    assert.ok(gitAttributes.includes('*.ps1 text eol=lf'), '.gitattributes must protect *.ps1 LF');

    const shText = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
    assert.ok(!shText.includes("<<'PY_EOF'"), 'install.sh must not inline Python engine');
    assert.ok(fs.existsSync(PY_PATCHER), 'core/asar_patcher.py must exist');

    if (!python3Available()) {
      console.log('[SKIP] python3 unavailable: Batch 3 Python parity and FuseBlocked checks');
    } else {
      const stockCode =
        'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
      const stockBuf = createSyntheticAsar(stockCode);
      const stockPath = path.join(tmpDir, 'b3-stock.asar');
      const jsPatched = path.join(tmpDir, 'b3-js-patched.asar');
      const pyPatched = path.join(tmpDir, 'b3-py-patched.asar');
      fs.writeFileSync(stockPath, stockBuf);

      assert.equal(runPatcher(['inject', stockPath, jsPatched]).status, 0);
      const pyInj = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', stockPath, pyPatched], {
        encoding: 'utf8',
      });
      assert.equal(pyInj.status, 0, pyInj.stderr);

      const readUtils = (asarFile) => {
        const b = fs.readFileSync(asarFile);
        const H = b.readUInt32LE(4);
        const jsonLen = b.readUInt32LE(12);
        const ds = 8 + H;
        const tree = JSON.parse(b.toString('utf8', 16, 16 + jsonLen));
        const u = tree.files.dist.files['utils.js'];
        return b.toString('utf8', ds + Number(u.offset), ds + Number(u.offset) + Number(u.size));
      };
      assert.equal(
        readUtils(pyPatched),
        readUtils(jsPatched),
        'Python fallback HOOK_BLOCK must match core/asar-patcher.js byte-for-byte',
      );

      const jsonLen = stockBuf.readUInt32LE(12);
      const stockHeaderSha = sha256(stockBuf.subarray(16, 16 + jsonLen));
      const appDir = path.join(tmpDir, 'FuseBlockedPy.app');
      const resDir = path.join(appDir, 'Contents', 'Resources');
      const fwDir = path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A');
      fs.mkdirSync(resDir, { recursive: true });
      fs.mkdirSync(fwDir, { recursive: true });
      const blockedAsar = path.join(resDir, 'app.asar');
      fs.writeFileSync(blockedAsar, stockBuf);
      const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
      const wire = Buffer.concat([
        Buffer.from('pad-'),
        sentinel,
        Buffer.from([1, 9]),
        Buffer.from('101110011', 'ascii'),
        Buffer.from('-end'),
      ]);
      fs.writeFileSync(path.join(fwDir, 'Electron Framework'), wire);
      fs.writeFileSync(
        path.join(appDir, 'Contents', 'Info.plist'),
        `<?xml version="1.0"?><plist><dict><key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict><key>algorithm</key><string>SHA256</string><key>hash</key><string>${stockHeaderSha}</string></dict></dict></dict></plist>`,
        'utf8',
      );

      const pyDoc = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'doctor', blockedAsar], { encoding: 'utf8' });
      assert.equal(pyDoc.status, 2, 'Python fallback doctor must exit 2 when Fuse is enabled');
      assert.ok(pyDoc.stdout.includes('Enabled (BLOCKED)'), pyDoc.stdout);

      const pyRefused = spawnSync(
        'python3',
        [PY_PATCHER, MANIFEST_PATH, 'inject', blockedAsar, path.join(tmpDir, 'b3-refused.asar')],
        { encoding: 'utf8' },
      );
      assert.notEqual(pyRefused.status, 0, 'Python fallback inject must refuse when Fuse is enabled');
      assert.ok(pyRefused.stderr.includes('EnableEmbeddedAsarIntegrityValidation'), pyRefused.stderr);
    }
  });

  test('Batch 5: >8MB multi-block streamed ASAR round-trip (P2-2, P3-2)', () => {
    const bigPad = `// ${'z'.repeat(8 * 1024 * 1024 + 524288)}\n`;
    const bigCode = `${bigPad}void loadHubWindowUrl(win, url, { skipBootstrapMint });\n`;
    const stockBuf = createSyntheticAsar(bigCode);
    const stockHash = sha256(stockBuf);
    const stockPath = path.join(tmpDir, 'b5-big8m.asar');
    const patchedPath = path.join(tmpDir, 'b5-big8m-patched.asar');
    const strippedPath = path.join(tmpDir, 'b5-big8m-stripped.asar');
    fs.writeFileSync(stockPath, stockBuf);

    assert.equal(runPatcher(['inspect', stockPath]).stdout.trim(), 'CLEAN');
    const doc = JSON.parse(runPatcher(['doctor', stockPath, '--json']).stdout);
    assert.equal(doc.status, 'CLEAN');
    assert.equal(doc.integrityOk, true);
    assert.equal(doc.boundsOk, true);
    assert.equal(doc.asarSha256, stockHash.slice(0, 16));

    assert.equal(runPatcher(['inject', stockPath, patchedPath]).status, 0);
    verifyNeighborIntact(patchedPath);
    assert.equal(runPatcher(['verify-patched', patchedPath]).status, 0);
    assert.equal(runPatcher(['strip', patchedPath, strippedPath]).status, 0);
    verifyNeighborIntact(strippedPath);
    assert.equal(sha256(fs.readFileSync(strippedPath)), stockHash);
  });

  test('core/asar-patcher.js calls fs.fsyncSync before closing rebuilt ASAR archives (INS-05)', () => {
    const fsyncWork = fs.mkdtempSync(path.join(tmpDir, 'fsync-'));
    const stockPath = path.join(fsyncWork, 'stock.asar');
    const patchedPath = path.join(fsyncWork, 'patched.asar');
    const strippedPath = path.join(fsyncWork, 'stripped.asar');
    const logPath = path.join(fsyncWork, 'fsync.log');
    const preloadPath = path.join(fsyncWork, 'preload.cjs');
    fs.writeFileSync(stockPath, createSyntheticAsar(INS01_STOCK_UTILS));
    fs.writeFileSync(
      preloadPath,
      [
        `'use strict';`,
        `const fs = require('node:fs');`,
        `const orig = fs.fsyncSync.bind(fs);`,
        `let count = 0;`,
        `fs.fsyncSync = function patchedFsync(fd) { count++; return orig(fd); };`,
        `process.on('exit', () => {`,
        `  if (process.env.AGT_FSYNC_LOG) fs.appendFileSync(process.env.AGT_FSYNC_LOG, String(count) + '\\n');`,
        `});`,
      ].join('\n'),
      'utf8',
    );

    const runWithPreload = (args) =>
      spawnSync(process.execPath, ['-r', preloadPath, PATCHER, ...args], {
        encoding: 'utf8',
        env: { ...process.env, ELECTRON_NO_ASAR: '1', AGT_FSYNC_LOG: logPath },
      });

    const inj = runWithPreload(['inject', stockPath, patchedPath]);
    assert.equal(inj.status, 0, `inject with fsync preload failed:\n${inj.stderr}`);
    const str = runWithPreload(['strip', patchedPath, strippedPath]);
    assert.equal(str.status, 0, `strip with fsync preload failed:\n${str.stderr}`);

    const counts = fs
      .readFileSync(logPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((n) => Number(n));
    assert.equal(counts.length, 2, 'expected two fsync count entries (inject and strip)');
    assert.ok(counts[0] >= 1, `inject must call fs.fsyncSync before closing output archive (got ${counts[0]})`);
    assert.ok(counts[1] >= 1, `strip must call fs.fsyncSync before closing output archive (got ${counts[1]})`);
  });

  test('core/asar-patcher.js rejects truncated or corrupted ASAR headers cleanly', () => {
    const badDir = fs.mkdtempSync(path.join(tmpDir, 'bad-asar-'));
    const badCases = [
      ['truncated-8b', Buffer.alloc(8, 0)],
      [
        'bad-magic-u0',
        (() => {
          const b = Buffer.alloc(32, 0);
          b.writeUInt32LE(99, 0);
          return b;
        })(),
      ],
      [
        'oversized-header',
        (() => {
          const b = Buffer.alloc(32, 0);
          b.writeUInt32LE(4, 0);
          b.writeUInt32LE(99999, 4);
          b.writeUInt32LE(99995, 8);
          b.writeUInt32LE(50, 12);
          return b;
        })(),
      ],
      [
        'corrupt-json',
        (() => {
          const j = Buffer.from('{bad json');
          const b = Buffer.alloc(16 + j.length);
          b.writeUInt32LE(4, 0);
          b.writeUInt32LE(8 + j.length, 4);
          b.writeUInt32LE(4 + j.length, 8);
          b.writeUInt32LE(j.length, 12);
          j.copy(b, 16);
          return b;
        })(),
      ],
      [
        'oob-utils-entry',
        (() => {
          const j = Buffer.from(
            JSON.stringify({ files: { dist: { files: { 'utils.js': { size: 9999, offset: '5000' } } } } }),
          );
          const b = Buffer.alloc(16 + j.length);
          b.writeUInt32LE(4, 0);
          b.writeUInt32LE(8 + j.length, 4);
          b.writeUInt32LE(4 + j.length, 8);
          b.writeUInt32LE(j.length, 12);
          j.copy(b, 16);
          return b;
        })(),
      ],
    ];
    for (const [label, buf] of badCases) {
      const p = path.join(badDir, `${label}.asar`);
      fs.writeFileSync(p, buf);
      const before = sha256(buf);
      for (const args of [
        ['inspect', p],
        ['inspect', p, '--json'],
        ['doctor', p, '--json'],
        ['inject', p, path.join(badDir, `${label}.out`)],
        ['strip', p, path.join(badDir, `${label}.strip`)],
      ]) {
        const res = runPatcher(args);
        assert.notEqual(res.status, 0, `${label} ${args[0]} must exit non-zero`);
      }
      assert.equal(sha256(fs.readFileSync(p)), before, `${label} must remain unmodified`);
    }
  });

  test('core/asar-patcher.js exports pure helpers cleanly, loads shared core/hook-body.js without hardcoded marker defaults, and preserves exact HOOK_BLOCK bytes', () => {
    assert.ok(fs.existsSync(HOOK_BODY_PATH), 'core/hook-body.js must exist');
    assert.ok(fs.existsSync(PY_PATCHER), 'core/asar_patcher.py must exist');

    const patcherSrc = fs.readFileSync(PATCHER, 'utf8');
    assert.ok(
      !patcherSrc.includes('/* === Antigravity Custom Theme Hook'),
      'asar-patcher.js must not hardcode hook marker fallbacks',
    );
    assert.ok(
      !patcherSrc.includes('custom-theme injection hook'),
      'asar-patcher.js must not hardcode legacy marker fallbacks',
    );

    const shText = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
    const runtimeShText = fs.readFileSync(path.join(ROOT, 'lib', 'runtime.sh'), 'utf8');
    assert.ok(!shText.includes("<<'PY_EOF'"), 'install.sh must not inline Python fallback script');
    assert.ok(
      runtimeShText.includes('xcode-select -p'),
      'lib/runtime.sh must check xcode-select -p before using /usr/bin/python3 on macOS',
    );

    const patcher = require(PATCHER);
    for (const fn of [
      'loadManifest',
      'loadHookBody',
      'buildHookBlock',
      'getEngineConfig',
      'findAnchor',
      'stripHooksFromText',
      'parseAsar',
      'verifyNodeIntegrity',
      'verifyAllBounds',
      'writeRebuiltAsar',
      'inspectHostFuses',
      'runCli',
      'main',
    ]) {
      assert.equal(typeof patcher[fn], 'function', `core/asar-patcher.js must export ${fn}`);
    }

    const manifest = patcher.loadManifest(MANIFEST_PATH);
    const hookBody = patcher.loadHookBody(HOOK_BODY_PATH);
    const hookBlock = patcher.buildHookBlock(manifest, hookBody);
    assert.ok(!hookBody.includes('resourcesPath'), 'Hook v3 must not reference process.resourcesPath');
    assert.ok(hookBody.includes('isAbsolute'), 'Hook v3 must require absolute candidate directories');
    assert.equal(manifest.hookVersion, 'v4');
    assert.ok(hookBlock.includes(manifest.hookStartMarker) && hookBlock.includes(manifest.hookEndMarker));
  });

  test('Hook v3 inspect classifies v2 as PATCHED_LEGACY, upgrades v1/v2 cleanly, and strips v1/v2/v3 back to stock', () => {
    const stockCode =
      'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
    const stockBuf = createSyntheticAsar(stockCode);
    const stockHash = sha256(stockBuf);
    const work = fs.mkdtempSync(path.join(tmpDir, 'hook-v123-'));
    const stockAsar = path.join(work, 'stock.asar');
    fs.writeFileSync(stockAsar, stockBuf);

    for (const ver of ['v1', 'v2', 'v3']) {
      const oldCode = stockCode.replace(
        'void loadHubWindowUrl(win, url, { skipBootstrapMint });',
        `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook ${ver} === */\nconsole.log("${ver}");\n/* === End Antigravity Custom Theme Hook === */`,
      );
      const oldAsar = path.join(work, `${ver}.asar`);
      const upAsar = path.join(work, `${ver}-upgraded.asar`);
      const strOld = path.join(work, `${ver}-stripped.asar`);
      const strUp = path.join(work, `${ver}-up-stripped.asar`);
      fs.writeFileSync(oldAsar, createSyntheticAsar(oldCode));

      assert.equal(runPatcher(['inspect', oldAsar]).stdout.trim(), 'PATCHED_LEGACY');
      assert.equal(runPatcher(['inject', oldAsar, upAsar]).status, 0);
      assert.equal(runPatcher(['inspect', upAsar]).stdout.trim(), 'PATCHED_V4');
      assert.equal(runPatcher(['strip', oldAsar, strOld]).status, 0);
      assert.equal(sha256(fs.readFileSync(strOld)), stockHash, `${ver} direct strip must match stock`);
      assert.equal(runPatcher(['strip', upAsar, strUp]).status, 0);
      assert.equal(sha256(fs.readFileSync(strUp)), stockHash, `${ver}->v4 strip must match stock`);
    }

    if (python3Available()) {
      const v3Asar = path.join(work, 'v3.asar');
      const pyUp = path.join(work, 'py-v4.asar');
      const pyStr = path.join(work, 'py-str.asar');
      assert.equal(
        spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inspect', v3Asar], { encoding: 'utf8' }).stdout.trim(),
        'PATCHED_LEGACY',
      );
      assert.equal(
        spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', v3Asar, pyUp], { encoding: 'utf8' }).status,
        0,
      );
      assert.equal(
        spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inspect', pyUp], { encoding: 'utf8' }).stdout.trim(),
        'PATCHED_V4',
      );
      assert.equal(
        spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'strip', v3Asar, pyStr], { encoding: 'utf8' }).status,
        0,
      );
      assert.equal(sha256(fs.readFileSync(pyStr)), stockHash);
    }
  });

  test('JS and Python ASAR engines match byte-for-byte across 200 seeded utils.js variants and malformed ASAR fixtures', () => {
    if (!python3Available()) {
      console.log('[SKIP] python3 unavailable: JS/Python 200-seed parity suite');
      return;
    }
    const patcher = require(PATCHER);
    const normalizeEol = (s) => (process.platform === 'win32' ? s.replace(/\r\n/g, '\n') : s);

    // 1) Corrupted / malformed ASAR headers & bounds via real CLI processes
    const corruptDir = fs.mkdtempSync(path.join(tmpDir, 'parity-corrupt-'));
    const corruptCases = [
      ['truncated-8b', Buffer.alloc(8, 0)],
      [
        'bad-magic-u0',
        (() => {
          const b = Buffer.alloc(32, 0);
          b.writeUInt32LE(99, 0);
          return b;
        })(),
      ],
      [
        'zero-json-len',
        (() => {
          const b = Buffer.alloc(32, 0);
          b.writeUInt32LE(4, 0);
          return b;
        })(),
      ],
      [
        'oversized-header',
        (() => {
          const b = Buffer.alloc(32, 0);
          b.writeUInt32LE(4, 0);
          b.writeUInt32LE(99999, 4);
          b.writeUInt32LE(99995, 8);
          b.writeUInt32LE(50, 12);
          return b;
        })(),
      ],
      [
        'corrupt-json',
        (() => {
          const j = Buffer.from('{bad json');
          const b = Buffer.alloc(16 + j.length);
          b.writeUInt32LE(4, 0);
          b.writeUInt32LE(8 + j.length, 4);
          b.writeUInt32LE(4 + j.length, 8);
          b.writeUInt32LE(j.length, 12);
          j.copy(b, 16);
          return b;
        })(),
      ],
      [
        'missing-utils',
        (() => {
          const j = Buffer.from(JSON.stringify({ files: { 'package.json': { size: 2, offset: '0' } } }));
          const b = Buffer.alloc(16 + j.length + 2);
          b.writeUInt32LE(4, 0);
          b.writeUInt32LE(8 + j.length, 4);
          b.writeUInt32LE(4 + j.length, 8);
          b.writeUInt32LE(j.length, 12);
          j.copy(b, 16);
          Buffer.from('{}').copy(b, 16 + j.length);
          return b;
        })(),
      ],
      [
        'oob-utils',
        (() => {
          const j = Buffer.from(
            JSON.stringify({ files: { dist: { files: { 'utils.js': { size: 9999, offset: '5000' } } } } }),
          );
          const b = Buffer.alloc(16 + j.length);
          b.writeUInt32LE(4, 0);
          b.writeUInt32LE(8 + j.length, 4);
          b.writeUInt32LE(4 + j.length, 8);
          b.writeUInt32LE(j.length, 12);
          j.copy(b, 16);
          return b;
        })(),
      ],
    ];
    for (const [label, buf] of corruptCases) {
      const target = path.join(corruptDir, `${label}.asar`);
      fs.writeFileSync(target, buf);
      for (const sub of [
        ['inspect'],
        ['inspect', '--json'],
        ['verify-patched'],
        ['verify-clean'],
        ['inject', path.join(corruptDir, `${label}.js.inj`)],
        ['strip', path.join(corruptDir, `${label}.js.str`)],
      ]) {
        const jsArgs = sub;
        const pyArgs =
          sub.length === 2 && !sub[1].startsWith('--')
            ? [sub[0], target, `${sub[1]}.py`]
            : sub.length === 2
              ? [sub[0], target, sub[1]]
              : [sub[0], target];
        const jsFixed =
          sub.length === 2 && !sub[1].startsWith('--')
            ? [sub[0], target, sub[1]]
            : [sub[0], target, ...(sub[1] ? [sub[1]] : [])];
        const jsRes = runPatcher(jsFixed);
        const pyRes = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, ...pyArgs], { encoding: 'utf8' });
        assert.equal(
          pyRes.status,
          jsRes.status,
          `${label} ${jsArgs.join(' ')}: exit mismatch js=${jsRes.status} py=${pyRes.status}`,
        );
        assert.notEqual(jsRes.status, 0, `${label} ${jsArgs.join(' ')} must exit non-zero`);
        assert.equal(normalizeEol(pyRes.stdout), jsRes.stdout, `${label} ${jsArgs.join(' ')}: stdout mismatch`);
      }
    }

    // 2) 200 seeded utils.js variants across all 6 core operations
    let seed = 20261201;
    const nextRand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (arr) => arr[Math.floor(nextRand() * arr.length)];
    const anchors = [
      'void loadHubWindowUrl(win, url, { skipBootstrapMint });',
      'void win.loadURL(url);',
      'void loadHubWindowUrl(win, nextUrl, { extra: "$&" });',
      'void win.loadURL(buildUrl(target, "$$"));',
      '// anchor absent in this build',
    ];
    const hooks = [
      '',
      '\n/* === Antigravity Custom Theme Hook v1 === */\nconsole.log("v1");\n/* === End Antigravity Custom Theme Hook === */',
      `\n${INS01_MANIFEST.hookStartMarker}\nconsole.log("cur");\n${INS01_MANIFEST.hookEndMarker}`,
      '  // === Antigravity custom-theme injection hook (start) ===\nconsole.log("leg");\n// === Antigravity custom-theme injection hook (end) ===\n',
    ];
    const prefixes = ['// header-a\n', '/* 中文注释 */ "use strict";\n', 'function init() { return "$&$$"; }\n'];
    const suffixes = ['', '\n// footer\n', '\nmodule.exports = { ok: true };\n'];

    const seedWork = fs.mkdtempSync(path.join(tmpDir, 'parity-200-'));
    const manifestList = [];
    for (let i = 0; i < 200; i++) {
      const utilsStr = `${pick(prefixes)}function boot${i}(win, url, skipBootstrapMint) {\n    ${pick(anchors)}${pick(hooks)}\n    return ${i};\n}${pick(suffixes)}`;
      const target = path.join(seedWork, `case-${i}.asar`);
      fs.writeFileSync(target, createSyntheticAsar(utilsStr));
      manifestList.push({
        id: i,
        target,
        jsInj: path.join(seedWork, `case-${i}.js.inj`),
        jsStr: path.join(seedWork, `case-${i}.js.str`),
        pyInj: path.join(seedWork, `case-${i}.py.inj`),
        pyStr: path.join(seedWork, `case-${i}.py.str`),
      });
    }

    const runJsCli = (args) => {
      let out = '';
      let err = '';
      const io = {
        log: (m = '') => {
          out += `${String(m)}\n`;
        },
        error: (m = '') => {
          err += `${String(m)}\n`;
        },
      };
      const code = patcher.runCli(args, io);
      return { status: code, stdout: out, stderr: err };
    };

    const jsResults = manifestList.map((item) => {
      const inspectPlain = runJsCli(['inspect', item.target]);
      const inspectJson = runJsCli(['inspect', item.target, '--json']);
      const injectRes = runJsCli(['inject', item.target, item.jsInj]);
      const verifyPatched = fs.existsSync(item.jsInj) ? runJsCli(['verify-patched', item.jsInj]) : null;
      const stripRes = runJsCli(['strip', item.target, item.jsStr]);
      const verifyClean = fs.existsSync(item.jsStr) ? runJsCli(['verify-clean', item.jsStr]) : null;
      return {
        inspectPlain,
        inspectJson,
        injectRes,
        verifyPatched,
        stripRes,
        verifyClean,
        injSha: fs.existsSync(item.jsInj) ? sha256(fs.readFileSync(item.jsInj)) : null,
        strSha: fs.existsSync(item.jsStr) ? sha256(fs.readFileSync(item.jsStr)) : null,
      };
    });

    const pyDriver = path.join(seedWork, 'run_parity.py');
    const batchInput = path.join(seedWork, 'cases.json');
    fs.writeFileSync(batchInput, JSON.stringify(manifestList), 'utf8');
    fs.writeFileSync(
      pyDriver,
      [
        'import importlib.util, io, json, sys, contextlib',
        'spec = importlib.util.spec_from_file_location("asar_patcher", sys.argv[1])',
        'mod = importlib.util.module_from_spec(spec)',
        'spec.loader.exec_module(mod)',
        'cases = json.load(open(sys.argv[2], "r", encoding="utf-8"))',
        'manifest = sys.argv[3]',
        'def call(argv):',
        '    out, err = io.StringIO(), io.StringIO()',
        '    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):',
        '        code = mod.run_cli([manifest] + argv)',
        '    return {"status": code, "stdout": out.getvalue(), "stderr": err.getvalue()}',
        'results = []',
        'for c in cases:',
        '    import os, hashlib',
        '    ip = call(["inspect", c["target"]])',
        '    ij = call(["inspect", c["target"], "--json"])',
        '    inj = call(["inject", c["target"], c["pyInj"]])',
        '    vp = call(["verify-patched", c["pyInj"]]) if os.path.exists(c["pyInj"]) else None',
        '    st = call(["strip", c["target"], c["pyStr"]])',
        '    vc = call(["verify-clean", c["pyStr"]]) if os.path.exists(c["pyStr"]) else None',
        '    inj_sha = hashlib.sha256(open(c["pyInj"], "rb").read()).hexdigest() if os.path.exists(c["pyInj"]) else None',
        '    str_sha = hashlib.sha256(open(c["pyStr"], "rb").read()).hexdigest() if os.path.exists(c["pyStr"]) else None',
        '    results.append({"inspectPlain": ip, "inspectJson": ij, "injectRes": inj, "verifyPatched": vp, "stripRes": st, "verifyClean": vc, "injSha": inj_sha, "strSha": str_sha})',
        'sys.stdout.write(json.dumps(results))',
      ].join('\n'),
      'utf8',
    );
    const pyBatch = spawnSync('python3', [pyDriver, PY_PATCHER, batchInput, MANIFEST_PATH], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    assert.equal(pyBatch.status, 0, `Python 200-case parity driver failed:\n${pyBatch.stderr}`);
    const pyResults = JSON.parse(pyBatch.stdout);
    assert.equal(pyResults.length, 200);

    for (let i = 0; i < 200; i++) {
      const j = jsResults[i];
      const p = pyResults[i];
      for (const stepName of ['inspectPlain', 'inspectJson', 'injectRes', 'verifyPatched', 'stripRes', 'verifyClean']) {
        if (j[stepName] === null || p[stepName] === null) {
          assert.equal(p[stepName], j[stepName], `case ${i} ${stepName}: existence mismatch`);
        } else {
          assert.equal(
            p[stepName].status,
            j[stepName].status,
            `case ${i} ${stepName}: exit code mismatch (js=${j[stepName].status}, py=${p[stepName].status}, jsErr=${j[stepName].stderr}, pyErr=${p[stepName].stderr})`,
          );
          assert.equal(normalizeEol(p[stepName].stdout), j[stepName].stdout, `case ${i} ${stepName}: stdout mismatch`);
        }
      }
      assert.equal(p.injSha, j.injSha, `case ${i}: injected ASAR SHA-256 mismatch between JS and Python`);
      assert.equal(p.strSha, j.strSha, `case ${i}: stripped ASAR SHA-256 mismatch between JS and Python`);
    }
  });
} finally {
  finish();
}
