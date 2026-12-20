#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const JS_PATCHER = path.join(ROOT, 'core', 'asar-patcher.js');
const PY_PATCHER = path.join(ROOT, 'core', 'asar_patcher.py');
const MANIFEST_PATH = path.join(ROOT, 'manifest.json');
const { getEngineConfig } = require(JS_PATCHER);

function buildSyntheticAsar(utilsText) {
  const buf = Buffer.from(utilsText, 'utf8');
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  const tree = {
    files: {
      dist: {
        files: {
          'utils.js': {
            offset: '0',
            size: buf.length,
            integrity: {
              algorithm: 'SHA256',
              hash,
              blockSize: 4194304,
              blocks: buf.length === 0 ? [] : [hash],
            },
          },
        },
      },
    },
  };
  const jsonBuf = Buffer.from(JSON.stringify(tree), 'utf8');
  const pad = (4 - (jsonBuf.length % 4)) % 4;
  const payloadSize = 4 + jsonBuf.length + pad;
  const headerSize = 8 + jsonBuf.length + pad;
  const headerBuf = Buffer.alloc(16 + jsonBuf.length + pad, 0);
  headerBuf.writeUInt32LE(4, 0);
  headerBuf.writeUInt32LE(headerSize, 4);
  headerBuf.writeUInt32LE(payloadSize, 8);
  headerBuf.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(headerBuf, 16);
  return Buffer.concat([headerBuf, buf]);
}

function sha256Hex(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function runJs(args) {
  return spawnSync(process.execPath, [JS_PATCHER, ...args], { encoding: 'utf8' });
}

function runPy(args) {
  return spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, ...args], { encoding: 'utf8' });
}

function normalizePlatform(raw) {
  const v = String(raw || '').toLowerCase();
  if (v === 'win32' || v === 'windows') return 'windows';
  return v;
}

function normalizeArch(raw) {
  const v = String(raw || '').toLowerCase();
  if (v === 'x64' || v === 'amd64' || v === 'x86_64') return 'x64';
  if (v === 'arm64' || v === 'aarch64') return 'arm64';
  return v;
}

function normalizeDoctorSubset(rawJson) {
  const parsed = JSON.parse(rawJson);
  const out = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (k === 'nodeVersion' || k === 'pythonVersion') continue;
    if (k === 'platform') {
      out[k] = normalizePlatform(v);
    } else if (k === 'arch') {
      out[k] = normalizeArch(v);
    } else if (k === 'injectionSurface' && v && typeof v === 'object') {
      const sf = { ...v, platform: normalizePlatform(v.platform) };
      out[k] = sf;
    } else {
      out[k] = v;
    }
  }
  return JSON.stringify(out);
}

const pyCheck = spawnSync('python3', ['--version'], { encoding: 'utf8' });
if (pyCheck.error || pyCheck.status !== 0) {
  if (process.platform === 'win32') {
    console.log('[SKIP] python3 not available on Windows; cross-implementation parity checks skipped.');
    process.exit(0);
  }
  console.error('python3 is required to run ASAR parity tests on POSIX platforms.');
  process.exit(1);
}

let passed = 0;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-asar-parity-'));

try {
  const cfg = getEngineConfig(MANIFEST_PATH);
  const cleanStock = path.join(tmpDir, 'clean.asar');
  const legacyV3 = path.join(tmpDir, 'v3.asar');
  const noAnchor = path.join(tmpDir, 'no-anchor.asar');
  const proto99 = path.join(tmpDir, 'proto99.asar');
  const proto99NoAnchor = path.join(tmpDir, 'proto99-no-anchor.asar');

  fs.writeFileSync(cleanStock, buildSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n'));
  fs.writeFileSync(
    legacyV3,
    buildSyntheticAsar(
      `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook v3 === */\n// old\n${cfg.hookEndMarker}\n`,
    ),
  );
  fs.writeFileSync(noAnchor, buildSyntheticAsar('console.log("no anchor here");\n'));
  fs.writeFileSync(
    proto99,
    buildSyntheticAsar(
      `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook v99 (proto=99) === */\n// future\n${cfg.hookEndMarker}\n`,
    ),
  );
  fs.writeFileSync(
    proto99NoAnchor,
    buildSyntheticAsar(
      `console.log("no anchor");\n/* === Antigravity Custom Theme Hook v99 (proto=99) === */\n// future\n${cfg.hookEndMarker}\n`,
    ),
  );

  // Prepare injected v4 fixture for parity checks
  const patchedV4 = path.join(tmpDir, 'v4-js.asar');
  const patchedV4Py = path.join(tmpDir, 'v4-py.asar');
  const injJs = runJs(['inject', cleanStock, patchedV4]);
  const injPy = runPy(['inject', cleanStock, patchedV4Py]);
  assert.equal(injJs.status, 0, injJs.stderr);
  assert.equal(injPy.status, 0, injPy.stderr);
  assert.equal(injJs.stdout.trim(), injPy.stdout.trim());
  assert.equal(sha256Hex(patchedV4), sha256Hex(patchedV4Py));
  console.log('[PASS] Parity: inject produces byte-identical ASAR and output across JS and Python');
  passed += 1;

  // Verify strip + verify-patched + verify-clean output and ASAR bytes match
  const vpJs = runJs(['verify-patched', patchedV4]);
  const vpPy = runPy(['verify-patched', patchedV4]);
  assert.equal(vpJs.status, 0);
  assert.equal(vpPy.status, 0);
  assert.equal(vpJs.stdout, vpPy.stdout);

  const strippedJs = path.join(tmpDir, 'stripped-js.asar');
  const strippedPy = path.join(tmpDir, 'stripped-py.asar');
  const stJs = runJs(['strip', patchedV4, strippedJs]);
  const stPy = runPy(['strip', patchedV4, strippedPy]);
  assert.equal(stJs.status, 0);
  assert.equal(stPy.status, 0);
  assert.equal(stJs.stdout, stPy.stdout);
  assert.equal(sha256Hex(strippedJs), sha256Hex(strippedPy));
  assert.equal(sha256Hex(strippedJs), sha256Hex(cleanStock));

  const vcJs = runJs(['verify-clean', strippedJs]);
  const vcPy = runPy(['verify-clean', strippedPy]);
  assert.equal(vcJs.status, 0);
  assert.equal(vcPy.status, 0);
  assert.equal(vcJs.stdout, vcPy.stdout);
  console.log('[PASS] Parity: verify-patched, strip, and verify-clean match byte-for-byte across JS and Python');
  passed += 1;

  // inspect --json across all fixtures
  for (const [label, target] of [
    ['CLEAN', cleanStock],
    ['PATCHED_V4', patchedV4],
    ['PATCHED_LEGACY_V3', legacyV3],
    ['ANCHOR_MISSING', noAnchor],
    ['PROTO_99', proto99],
  ]) {
    const rJs = runJs(['inspect', target, '--json']);
    const rPy = runPy(['inspect', target, '--json']);
    assert.equal(rJs.status, rPy.status, `${label} inspect exit mismatch`);
    assert.equal(rJs.stdout, rPy.stdout, `${label} inspect --json stdout must match byte-for-byte`);
    assert.equal(rJs.stderr, rPy.stderr, `${label} inspect --json stderr must match`);
    assert.equal(rJs.stdout.trim().includes('\n'), false, `${label} inspect --json must be compact single-line JSON`);
  }
  console.log('[PASS] Parity: inspect --json matches byte-for-byte across CLEAN/V4/V3/ANCHOR_MISSING/PROTO_99');
  passed += 1;

  // doctor --json normalized subset across CLEAN, PATCHED_V4, PATCHED_V4+userDataDir, ANCHOR_MISSING
  const userDataDir = path.join(tmpDir, 'userdata');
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
      files: {
        'current.css': `sha256:${crypto.createHash('sha256').update(cssBuf).digest('hex')}`,
        'current.js': `sha256:${crypto.createHash('sha256').update(jsBuf).digest('hex')}`,
      },
    }),
  );

  for (const [label, args] of [
    ['CLEAN', ['doctor', cleanStock, '--json']],
    ['PATCHED_V4', ['doctor', patchedV4, '--json']],
    ['PATCHED_V4_USERDATA', ['doctor', patchedV4, '--json', '--user-data-dir', userDataDir]],
    ['ANCHOR_MISSING', ['doctor', noAnchor, '--json']],
  ]) {
    const rJs = runJs(args);
    const rPy = runPy(args);
    assert.equal(rJs.status, rPy.status, `${label} doctor exit mismatch`);
    assert.equal(rJs.stdout.trim().includes('\n'), false, `${label} doctor --json must be compact single-line JSON`);
    assert.equal(
      rPy.stdout.trim().includes('\n'),
      false,
      `${label} Python doctor --json must be compact single-line JSON`,
    );
    assert.equal(
      normalizeDoctorSubset(rJs.stdout),
      normalizeDoctorSubset(rPy.stdout),
      `${label} normalized doctor --json subset mismatch`,
    );
  }
  console.log('[PASS] Parity: doctor --json compact canonical JSON & normalized diagnostic subset match byte-for-byte');
  passed += 1;

  // Protocol mismatch (proto=99 > SUPPORTED_PROTOCOL=4): write actions exit 5, read-only actions fail-open
  const expectedMismatch = 'PROTOCOL_MISMATCH expected=4 actual=99 resolution=run-install-from-newer-release';
  for (const writeAction of ['inject', 'strip']) {
    const jsOut = path.join(tmpDir, `${writeAction}-js-blocked.asar`);
    const pyOut = path.join(tmpDir, `${writeAction}-py-blocked.asar`);
    const rJs = runJs([writeAction, proto99, jsOut]);
    const rPy = runPy([writeAction, proto99, pyOut]);
    assert.equal(rJs.status, 5, `JS ${writeAction} must exit 5 on proto mismatch`);
    assert.equal(rPy.status, 5, `Py ${writeAction} must exit 5 on proto mismatch`);
    assert.equal(rJs.stderr.trim(), expectedMismatch);
    assert.equal(rPy.stderr.trim(), expectedMismatch);
    assert.equal(fs.existsSync(jsOut), false, `JS ${writeAction} must not write output on proto mismatch`);
    assert.equal(fs.existsSync(pyOut), false, `Py ${writeAction} must not write output on proto mismatch`);
  }

  for (const [label, args, expectedExit] of [
    ['inspect-proto99', ['inspect', proto99, '--json'], 0],
    ['doctor-proto99', ['doctor', proto99, '--json'], 0],
    ['doctor-proto99-no-anchor', ['doctor', proto99NoAnchor, '--json'], 2],
  ]) {
    const rJs = runJs(args);
    const rPy = runPy(args);
    assert.equal(rJs.status, expectedExit, `${label} JS exit mismatch`);
    assert.equal(rPy.status, expectedExit, `${label} Py exit mismatch`);
    assert.equal(rJs.stderr.trim(), expectedMismatch, `${label} JS stderr mismatch`);
    assert.equal(rPy.stderr.trim(), expectedMismatch, `${label} Py stderr mismatch`);
    assert.equal(
      label.startsWith('doctor') ? normalizeDoctorSubset(rJs.stdout) : rJs.stdout,
      label.startsWith('doctor') ? normalizeDoctorSubset(rPy.stdout) : rPy.stdout,
      `${label} stdout parity mismatch`,
    );
  }
  console.log(
    '[PASS] Parity: proto > SUPPORTED_PROTOCOL fails closed (exit 5) on writes and fails open with diagnostic on reads',
  );
  passed += 1;

  // OPT-28: Python fallback streams multi-block (>5 MiB) ASARs in 4 MiB chunks and writes atomically via os.replace
  const pySource = fs.readFileSync(PY_PATCHER, 'utf8');
  assert.ok(
    !/with open\(path,\s*"rb"\)\s*as\s*\w+:\s*\r?\n\s*\w+\s*=\s*\w+\.read\(\)/.test(pySource),
    'asar_patcher.py must not slurp full ASAR into RAM',
  );
  assert.ok(pySource.includes('os.replace('), 'asar_patcher.py must commit output atomically via os.replace');

  const headPayload = crypto.randomBytes(2_600_000);
  const tailPayload = crypto.randomBytes(2_600_000);
  const utilsBuf = Buffer.from('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n', 'utf8');
  const blockIntegrity = (buf) => {
    const bs = 4194304;
    const blocks = [];
    for (let off = 0; off < buf.length; off += bs) {
      blocks.push(
        crypto
          .createHash('sha256')
          .update(buf.subarray(off, off + bs))
          .digest('hex'),
      );
    }
    return {
      algorithm: 'SHA256',
      hash: crypto.createHash('sha256').update(buf).digest('hex'),
      blockSize: bs,
      blocks,
    };
  };
  const multiTree = {
    files: {
      'head.bin': { offset: '0', size: headPayload.length, integrity: blockIntegrity(headPayload) },
      dist: {
        files: {
          'utils.js': {
            offset: String(headPayload.length),
            size: utilsBuf.length,
            integrity: blockIntegrity(utilsBuf),
          },
        },
      },
      'tail.bin': {
        offset: String(headPayload.length + utilsBuf.length),
        size: tailPayload.length,
        integrity: blockIntegrity(tailPayload),
      },
    },
  };
  const multiJson = Buffer.from(JSON.stringify(multiTree), 'utf8');
  const multiPad = (4 - (multiJson.length % 4)) % 4;
  const multiHdr = Buffer.alloc(16 + multiJson.length + multiPad, 0);
  multiHdr.writeUInt32LE(4, 0);
  multiHdr.writeUInt32LE(8 + multiJson.length + multiPad, 4);
  multiHdr.writeUInt32LE(4 + multiJson.length + multiPad, 8);
  multiHdr.writeUInt32LE(multiJson.length, 12);
  multiJson.copy(multiHdr, 16);
  const multiStockBuf = Buffer.concat([multiHdr, headPayload, utilsBuf, tailPayload]);
  const multiStockHash = crypto.createHash('sha256').update(multiStockBuf).digest('hex');

  const inPlaceJs = path.join(tmpDir, 'inplace-multi-js.asar');
  const inPlacePy = path.join(tmpDir, 'inplace-multi-py.asar');
  fs.writeFileSync(inPlaceJs, multiStockBuf);
  fs.writeFileSync(inPlacePy, multiStockBuf);

  const ipInjJs = runJs(['inject', inPlaceJs, inPlaceJs]);
  const ipInjPy = runPy(['inject', inPlacePy, inPlacePy]);
  assert.equal(ipInjJs.status, 0, ipInjJs.stderr);
  assert.equal(ipInjPy.status, 0, ipInjPy.stderr);
  assert.equal(ipInjJs.stdout.trim(), ipInjPy.stdout.trim());
  assert.equal(sha256Hex(inPlaceJs), sha256Hex(inPlacePy));

  const ipStrJs = runJs(['strip', inPlaceJs, inPlaceJs]);
  const ipStrPy = runPy(['strip', inPlacePy, inPlacePy]);
  assert.equal(ipStrJs.status, 0, ipStrJs.stderr);
  assert.equal(ipStrPy.status, 0, ipStrPy.stderr);
  assert.equal(sha256Hex(inPlacePy), multiStockHash);
  assert.equal(sha256Hex(inPlaceJs), multiStockHash);
  console.log(
    '[PASS] Parity: >5 MiB multi-entry in-place streamed inject & strip match byte-for-byte across JS and Python',
  );
  passed += 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nAll ${passed} tests passed!`);
