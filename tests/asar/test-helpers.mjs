#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT = path.resolve(__dirname, '../..');
export const PATCHER = path.join(ROOT, 'core', 'asar-patcher.js');
export const PY_PATCHER = path.join(ROOT, 'core', 'asar_patcher.py');
export const HOOK_BODY_PATH = path.join(ROOT, 'core', 'hook-body.js');
export const UPDATER = path.join(ROOT, 'core', 'updater.js');
export const MANIFEST_PATH = path.join(ROOT, 'manifest.json');

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function buildIntegrity(buf, blockSize = 4194304) {
  const blocks = [];
  for (let i = 0; i < buf.length; i += blockSize) {
    blocks.push(sha256(buf.subarray(i, Math.min(i + blockSize, buf.length))));
  }
  return {
    algorithm: 'SHA256',
    hash: sha256(buf),
    blockSize,
    blocks,
  };
}

/**
 * Build a spec-compliant Electron ASAR archive with files before and after dist/utils.js
 * so offset shifting and integrity verification are thoroughly exercised.
 */
export function createSyntheticAsar(utilsContent, blockSize = 4194304) {
  const preBuf = Buffer.from('{"name":"antigravity-synthetic","version":"2.34.0"}\n', 'utf8');
  const utilsBuf = Buffer.from(utilsContent, 'utf8');
  const postBuf = Buffer.from('console.log("neighbor-after-utils");\n', 'utf8');

  const tree = {
    files: {
      'package.json': {
        size: preBuf.length,
        offset: '0',
        integrity: buildIntegrity(preBuf, blockSize),
      },
      dist: {
        files: {
          'utils.js': {
            size: utilsBuf.length,
            offset: String(preBuf.length),
            integrity: buildIntegrity(utilsBuf, blockSize),
          },
          'after.js': {
            size: postBuf.length,
            offset: String(preBuf.length + utilsBuf.length),
            integrity: buildIntegrity(postBuf, blockSize),
          },
        },
      },
    },
  };

  const jsonBuf = Buffer.from(JSON.stringify(tree), 'utf8');
  const pad = (4 - (jsonBuf.length % 4)) % 4;
  const payloadSize = 4 + jsonBuf.length + pad;
  const H = 8 + jsonBuf.length + pad;
  const headerBuf = Buffer.alloc(16 + jsonBuf.length + pad, 0);
  headerBuf.writeUInt32LE(4, 0);
  headerBuf.writeUInt32LE(H, 4);
  headerBuf.writeUInt32LE(payloadSize, 8);
  headerBuf.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(headerBuf, 16);

  return Buffer.concat([headerBuf, preBuf, utilsBuf, postBuf]);
}

export function runPatcher(args) {
  return spawnSync(process.execPath, [PATCHER, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_NO_ASAR: '1' },
  });
}

export function verifyNeighborIntact(asarPath) {
  const buf = fs.readFileSync(asarPath);
  const H = buf.readUInt32LE(4);
  const jsonLen = buf.readUInt32LE(12);
  const dataStart = 8 + H;
  const tree = JSON.parse(buf.toString('utf8', 16, 16 + jsonLen));
  const afterNode = tree.files.dist.files['after.js'];
  const off = Number(afterNode.offset);
  const sz = Number(afterNode.size);
  const content = buf.toString('utf8', dataStart + off, dataStart + off + sz);
  assert.equal(
    content,
    'console.log("neighbor-after-utils");\n',
    'neighbor file after.js must remain intact after offset shift',
  );
}

// INS-01 fixtures: a stock host, a host update that moved the anchor, and a truncated hook that strip cannot remove.
export const INS01_MANIFEST = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
export const INS01_STOCK_UTILS =
  'function openHub(win, url, skipBootstrapMint) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
export const INS01_ANCHORLESS_UTILS =
  'function openHub(win, url) {\n    void openHubWindowNext(win, url);\n    return win;\n}\n';
export const INS01_UNSTRIPPABLE_UTILS = INS01_STOCK_UTILS.replace(
  '{ skipBootstrapMint });\n',
  `{ skipBootstrapMint });\n${INS01_MANIFEST.hookStartMarker}\n    console.log("hook block without end marker");\n`,
);
export const INSPECT_JSON_KEYS = ['status', 'hasCurrentHook', 'hasOutdatedHook', 'hasLegacyHook', 'hasAnchor'];
export const STOCK_META_KEYS = ['hostVersion', 'asarSha256', 'sizeBytes', 'createdAt', 'themeVersion', 'hookVersion'];

export function python3Available() {
  const res = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  return !res.error && res.status === 0;
}

export function writeFakeInfoPlist(appDir, shortVersion) {
  fs.mkdirSync(path.join(appDir, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(appDir, 'Contents', 'Info.plist'),
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      '    <key>CFBundleShortVersionString</key>',
      `    <string>${shortVersion}</string>`,
      '</dict>',
      '</plist>',
      '',
    ].join('\n'),
    'utf8',
  );
}

export function assertStockBackupMetadata(metaPath, stockBuf, expectedHostVersion) {
  assert.ok(fs.existsSync(metaPath), `install must write backup metadata next to app.asar.stock: ${metaPath}`);
  const raw = fs.readFileSync(metaPath, 'utf8');
  const meta = JSON.parse(raw);
  assert.deepEqual(Object.keys(meta), STOCK_META_KEYS, 'app.asar.stock.json keys must keep a fixed order');
  assert.equal(
    raw,
    `${JSON.stringify(meta, null, 2)}\n`,
    'app.asar.stock.json must be one key per line with 2-space indent',
  );
  assert.equal(meta.hostVersion, expectedHostVersion);
  assert.equal(meta.asarSha256, sha256(stockBuf), 'asarSha256 must be the SHA-256 of app.asar.stock');
  assert.equal(meta.sizeBytes, stockBuf.length);
  assert.match(meta.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, 'createdAt must be ISO 8601 UTC');
  assert.ok(
    Math.abs(Date.parse(meta.createdAt) - Date.now()) < 10 * 60 * 1000,
    'createdAt must be the current UTC time',
  );
  assert.equal(meta.themeVersion, INS01_MANIFEST.version);
  assert.equal(meta.hookVersion, INS01_MANIFEST.hookVersion);
}

// HEAL-01..04 / WIN-03 fixtures: the stable engine directory, auto-heal agents and the result log.
export const LAUNCH_AGENT_HELPER_LABEL = 'com.django9944.antigravity-theme.autoheal-helper';
export const LAUNCH_AGENT_LABEL = 'com.django9944.antigravity-theme.autoheal';
export const LEGACY_LAUNCH_AGENT_LABEL = 'com.django9944.antigravity-custom-themes.autoheal';
export const ENGINE_FILES_PATH = path.join(ROOT, 'engine-files.json');

export function loadEngineFilesManifest() {
  return JSON.parse(fs.readFileSync(ENGINE_FILES_PATH, 'utf8'));
}

export function getEngineSyncFilesForPlatform(platform) {
  const manifest = loadEngineFilesManifest();
  return manifest.entries
    .filter((e) => (e.role === 'engine' || e.role === 'dist') && (e.platform === 'all' || e.platform === platform))
    .map((e) => e.path);
}

export function copyInstallerSandboxBundle(destDir, installScript) {
  const platform = installScript === 'install.sh' ? 'macos' : 'windows';
  for (const rel of getEngineSyncFilesForPlatform(platform)) {
    const src = path.join(ROOT, ...rel.split('/'));
    const dst = path.join(destDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    if (rel.endsWith('.sh')) {
      try {
        fs.chmodSync(dst, 0o755);
      } catch {}
    }
  }
}

export const AUTOHEAL_RESULT_RE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([+-]\d{2}:\d{2})) (OK|HEALED|DEFERRED|ANCHOR_MISSING|PERMISSION_DENIED|ERROR) host=(\S+) hook=(\S+) theme=(\S+)$/;
export const INSPECT_ATTEMPT_RE = /inspect [1-3]\/3/g;

export function localUtcOffset() {
  const minutes = -new Date().getTimezoneOffset();
  const abs = Math.abs(minutes);
  return `${minutes >= 0 ? '+' : '-'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/**
 * Every timestamped line in the auto-heal log must be a well-formed result line; `expected` lists
 * "<RESULT> host=<version>" pairs in order, so a run that writes zero or two lines fails the comparison.
 */
export function assertAutoHealResults(logPath, expected) {
  const lines = fs.existsSync(logPath)
    ? fs
        .readFileSync(logPath, 'utf8')
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .filter((l) => /^\d{4}-\d{2}-\d{2}T/.test(l))
    : [];
  const pairs = lines.map((l) => {
    const m = l.match(AUTOHEAL_RESULT_RE);
    return m ? `${m[3]} host=${m[4]}` : `<malformed result line: ${l}>`;
  });
  assert.deepEqual(pairs, expected, `auto-heal result lines in ${logPath}`);
  for (const line of lines) {
    const m = line.match(AUTOHEAL_RESULT_RE);
    assert.equal(m[2], localUtcOffset(), `result timestamp must carry the local UTC offset: ${line}`);
    assert.ok(
      Math.abs(Date.parse(m[1]) - Date.now()) < 10 * 60 * 1000,
      `result timestamp must be the current time: ${line}`,
    );
    assert.equal(m[5], INS01_MANIFEST.hookVersion, `hook= must be the manifest hookVersion: ${line}`);
    assert.equal(m[6], INS01_MANIFEST.version, `theme= must be the manifest version: ${line}`);
  }
}

/** The engine dir holds byte-identical copies of the running bundle and the swap leaves no temp siblings. */
export function assertEngineDir(engineDir, installScript) {
  const platform = installScript === 'install.sh' ? 'macos' : 'windows';
  const files = getEngineSyncFilesForPlatform(platform);
  for (const rel of files) {
    const copy = path.join(engineDir, ...rel.split('/'));
    assert.ok(fs.existsSync(copy), `engine dir must contain ${rel}`);
    assert.equal(
      sha256(fs.readFileSync(copy)),
      sha256(fs.readFileSync(path.join(ROOT, ...rel.split('/')))),
      `engine copy of ${rel} must match the bundle`,
    );
  }
  const siblingEntries = fs
    .readdirSync(path.dirname(engineDir))
    .filter((name) => name !== 'AntigravityThemeAutoHeal.app');
  assert.deepEqual(
    siblingEntries,
    [path.basename(engineDir)],
    'engine sync must not leave temp or backup directories behind',
  );
}

export const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export const xmlUnescape = (s) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** launchctl test double: appends its argv (tab-separated) to a log and answers `print` like launchd. */
export function writeLaunchctlStub(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const logPath = path.join(dir, 'launchctl-calls.log');
  const stubPath = path.join(dir, 'launchctl-stub.sh');
  fs.writeFileSync(
    stubPath,
    [
      '#!/bin/sh',
      `printf '%s\\t' "$@" >> ${shQuote(logPath)}`,
      `printf '\\n' >> ${shQuote(logPath)}`,
      'if [ "$1" = "print" ]; then',
      `    printf '%s = {\\n\\tstate = not running\\n\\truns = 3\\n\\tlast exit code = 126\\n}\\n' "$2"`,
      'fi',
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  const calls = () =>
    fs.existsSync(logPath)
      ? fs
          .readFileSync(logPath, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => l.replace(/\t$/, '').split('\t'))
      : [];
  return { stubPath, logPath, calls };
}

/** Seed an agent plist the way pre-engine releases wrote it (script inside the extracted folder). */
export function writeAgentPlist(plistPath, label, scriptPath, appPath) {
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.writeFileSync(
    plistPath,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      '    <key>Label</key>',
      `    <string>${label}</string>`,
      '    <key>ProgramArguments</key>',
      '    <array>',
      '        <string>/bin/bash</string>',
      `        <string>${scriptPath}</string>`,
      '        <string>--auto-heal</string>',
      '        <string>--app-path</string>',
      `        <string>${appPath}</string>`,
      '    </array>',
      '</dict>',
      '</plist>',
      '',
    ].join('\n'),
    'utf8',
  );
}

/** Read a top-level plist string, integer or string array; plutil on macOS, a strict XML reader elsewhere. */
export function readPlistValue(plistPath, key) {
  if (process.platform === 'darwin') {
    const r = spawnSync('plutil', ['-convert', 'json', '-o', '-', plistPath], { encoding: 'utf8' });
    assert.equal(r.status, 0, `plutil -convert json failed for ${plistPath}: ${r.stderr}`);
    const dict = JSON.parse(r.stdout);
    assert.ok(Object.hasOwn(dict, key), `plist ${plistPath} must define ${key}`);
    return dict[key];
  }
  const xml = fs.readFileSync(plistPath, 'utf8');
  const m = xml.match(
    new RegExp(`<key>${key}</key>\\s*(<string>[^<]*</string>|<integer>\\d+</integer>|<array>[\\s\\S]*?</array>)`),
  );
  assert.ok(m, `plist ${plistPath} must define ${key}`);
  if (m[1].startsWith('<integer>')) return Number(m[1].replace(/<\/?integer>/g, ''));
  if (m[1].startsWith('<string>')) return xmlUnescape(m[1].replace(/<\/?string>/g, ''));
  return [...m[1].matchAll(/<string>([^<]*)<\/string>/g)].map((s) => xmlUnescape(s[1]));
}

/** Fake Electron Framework whose EnableEmbeddedAsarIntegrityValidation fuse is on: inject refuses to run. */
export function writeFuseBlockedFramework(appDir) {
  const fwDir = path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A');
  fs.mkdirSync(fwDir, { recursive: true });
  fs.writeFileSync(
    path.join(fwDir, 'Electron Framework'),
    Buffer.concat([
      Buffer.from('pad-'),
      Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii'),
      Buffer.from([1, 9]),
      Buffer.from('101110011', 'ascii'),
      Buffer.from('-end'),
    ]),
  );
}
