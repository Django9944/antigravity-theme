#!/usr/bin/env node
'use strict';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
    parseElectronUpdaterYaml,
    syncManifestHostVersion,
    verifyAsarFile
} from '../scripts/check-antigravity-upstream.mjs';
import {
    bumpPatchVersion,
    createPatchChangesetContent,
    isReleasableCommit
} from '../scripts/prepare-auto-patch-changeset.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PATCHER = path.join(ROOT, 'core', 'asar-patcher.js');
const UPDATER = path.join(ROOT, 'core', 'updater.js');
const MANIFEST_PATH = path.join(ROOT, 'manifest.json');

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildIntegrity(buf, blockSize = 4194304) {
    const blocks = [];
    for (let i = 0; i < buf.length; i += blockSize) {
        blocks.push(sha256(buf.subarray(i, Math.min(i + blockSize, buf.length))));
    }
    return {
        algorithm: 'SHA256',
        hash: sha256(buf),
        blockSize,
        blocks
    };
}

/**
 * Build a spec-compliant Electron ASAR archive with files before and after dist/utils.js
 * so offset shifting and integrity verification are thoroughly exercised.
 */
function createSyntheticAsar(utilsContent, blockSize = 4194304) {
    const preBuf = Buffer.from('{"name":"antigravity-synthetic","version":"2.34.0"}\n', 'utf8');
    const utilsBuf = Buffer.from(utilsContent, 'utf8');
    const postBuf = Buffer.from('console.log("neighbor-after-utils");\n', 'utf8');

    const tree = {
        files: {
            'package.json': {
                size: preBuf.length,
                offset: '0',
                integrity: buildIntegrity(preBuf, blockSize)
            },
            dist: {
                files: {
                    'utils.js': {
                        size: utilsBuf.length,
                        offset: String(preBuf.length),
                        integrity: buildIntegrity(utilsBuf, blockSize)
                    },
                    'after.js': {
                        size: postBuf.length,
                        offset: String(preBuf.length + utilsBuf.length),
                        integrity: buildIntegrity(postBuf, blockSize)
                    }
                }
            }
        }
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

function runPatcher(args) {
    return spawnSync(process.execPath, [PATCHER, ...args], {
        encoding: 'utf8',
        env: { ...process.env, ELECTRON_NO_ASAR: '1' }
    });
}

function verifyNeighborIntact(asarPath) {
    const buf = fs.readFileSync(asarPath);
    const H = buf.readUInt32LE(4);
    const jsonLen = buf.readUInt32LE(12);
    const dataStart = 8 + H;
    const tree = JSON.parse(buf.toString('utf8', 16, 16 + jsonLen));
    const afterNode = tree.files.dist.files['after.js'];
    const off = Number(afterNode.offset);
    const sz = Number(afterNode.size);
    const content = buf.toString('utf8', dataStart + off, dataStart + off + sz);
    assert.equal(content, 'console.log("neighbor-after-utils");\n', 'neighbor file after.js must remain intact after offset shift');
}

// INS-01 fixtures: a stock host, a host update that moved the anchor, and a truncated hook that strip cannot remove.
const INS01_MANIFEST = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const INS01_STOCK_UTILS = 'function openHub(win, url, skipBootstrapMint) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
const INS01_ANCHORLESS_UTILS = 'function openHub(win, url) {\n    void openHubWindowNext(win, url);\n    return win;\n}\n';
const INS01_UNSTRIPPABLE_UTILS = INS01_STOCK_UTILS.replace(
    '{ skipBootstrapMint });\n',
    `{ skipBootstrapMint });\n${INS01_MANIFEST.hookStartMarker}\n    console.log("hook block without end marker");\n`
);
const INSPECT_JSON_KEYS = ['status', 'hasCurrentHook', 'hasOutdatedHook', 'hasLegacyHook', 'hasAnchor'];
const STOCK_META_KEYS = ['hostVersion', 'asarSha256', 'sizeBytes', 'createdAt', 'themeVersion', 'hookVersion'];

function python3Available() {
    const res = spawnSync('python3', ['--version'], { encoding: 'utf8' });
    return !res.error && res.status === 0;
}

function extractPythonEngine(destPath) {
    const shText = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
    const pyMatch = shText.match(/<<'PY_EOF'\r?\n([\s\S]*?)\r?\nPY_EOF/);
    assert.ok(pyMatch, 'install.sh must contain Python fallback block');
    fs.writeFileSync(destPath, pyMatch[1], 'utf8');
    return destPath;
}

function writeFakeInfoPlist(appDir, shortVersion) {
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
            ''
        ].join('\n'),
        'utf8'
    );
}

function assertStockBackupMetadata(metaPath, stockBuf, expectedHostVersion) {
    assert.ok(fs.existsSync(metaPath), `install must write backup metadata next to app.asar.stock: ${metaPath}`);
    const raw = fs.readFileSync(metaPath, 'utf8');
    const meta = JSON.parse(raw);
    assert.deepEqual(Object.keys(meta), STOCK_META_KEYS, 'app.asar.stock.json keys must keep a fixed order');
    assert.equal(raw, `${JSON.stringify(meta, null, 2)}\n`, 'app.asar.stock.json must be one key per line with 2-space indent');
    assert.equal(meta.hostVersion, expectedHostVersion);
    assert.equal(meta.asarSha256, sha256(stockBuf), 'asarSha256 must be the SHA-256 of app.asar.stock');
    assert.equal(meta.sizeBytes, stockBuf.length);
    assert.match(meta.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, 'createdAt must be ISO 8601 UTC');
    assert.ok(Math.abs(Date.parse(meta.createdAt) - Date.now()) < 10 * 60 * 1000, 'createdAt must be the current UTC time');
    assert.equal(meta.themeVersion, INS01_MANIFEST.version);
    assert.equal(meta.hookVersion, INS01_MANIFEST.hookVersion);
}

let passed = 0;
function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`[PASS] ${name}`);
    } catch (err) {
        console.error(`[FAIL] ${name}`);
        console.error(err);
        process.exitCode = 1;
    }
}

async function testAsync(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`[PASS] ${name}`);
    } catch (err) {
        console.error(`[FAIL] ${name}`);
        console.error(err);
        process.exitCode = 1;
    }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-theme-test-'));

try {
    test('manifest.json schema, repository identity, and compiled runtime payloads', () => {
        const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
        assert.match(manifest.version, /^v\d+\.\d+\.\d+/, 'version must be semver-like vX.Y.Z');
        assert.equal(manifest.repo, 'Django9944/antigravity-theme');
        assert.equal(manifest.payloadDir, 'dist/runtime');
        assert.match(manifest.hostUpdaterUrl, /^https:\/\/antigravity-hub-auto-updater-/, 'hostUpdaterUrl must point to official Antigravity updater');
        assert.match(manifest.verifiedHostVersion, /^\d+\.\d+\.\d+/, 'verifiedHostVersion must be defined');
        assert.ok(Array.isArray(manifest.anchors) && manifest.anchors.length >= 2);
        assert.ok(Array.isArray(manifest.payloads) && manifest.payloads.includes('current.css') && manifest.payloads.includes('current.js'));
        for (const p of manifest.payloads) {
            assert.ok(fs.existsSync(path.join(ROOT, manifest.payloadDir, p)), `payload ${manifest.payloadDir}/${p} must exist`);
        }
    });

    test('desktop JS modules and scripts pass node --check', () => {
        for (const rel of [
            path.join('dist', 'runtime', 'current.js'),
            path.join('core', 'asar-patcher.js'),
            path.join('core', 'updater.js'),
            path.join('scripts', 'check-host-compat.mjs'),
            path.join('scripts', 'check-antigravity-upstream.mjs'),
            path.join('preview', 'app.js')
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

    test('core/updater.js semver, SHA256SUMS, update mode, resolvePayloadSource, and resolveStagingRoot', () => {
        const updater = require(UPDATER);
        assert.equal(updater.compareSemver('v0.2.0', 'v0.1.0'), 1);
        assert.equal(updater.compareSemver('v0.2.0', 'v0.2.0'), 0);
        assert.equal(updater.compareSemver('v0.1.9', 'v0.2.0'), -1);

        const sampleZip = path.join(tmpDir, 'sample-macos.zip');
        fs.writeFileSync(sampleZip, Buffer.from('synthetic-zip-payload'));
        const goodHash = sha256(fs.readFileSync(sampleZip));
        const sumsText = `${goodHash}  sample-macos.zip\n0000000000000000000000000000000000000000000000000000000000000000  other.zip\n`;
        assert.equal(updater.verifyFileSha256(sampleZip, sumsText, 'sample-macos.zip').ok, true);
        assert.equal(updater.verifyFileSha256(sampleZip, sumsText, 'other.zip').ok, false);
        assert.equal(updater.verifyFileSha256(sampleZip, sumsText, 'missing.zip').ok, false);

        assert.equal(updater.decideUpdateMode({ oldHookVersion: 'v1', newHookVersion: 'v1', asarState: 'PATCHED_V1' }), 'hot');
        assert.equal(updater.decideUpdateMode({ oldHookVersion: 'v2', newHookVersion: 'v2', asarState: 'PATCHED_V2' }), 'hot');
        assert.equal(updater.decideUpdateMode({ oldHookVersion: 'v1', newHookVersion: 'v2', asarState: 'PATCHED_V1' }), 'full');
        assert.equal(updater.decideUpdateMode({ oldHookVersion: 'v2', newHookVersion: 'v2', asarState: 'CLEAN' }), 'full');
        assert.equal(updater.decideUpdateMode({ oldHookVersion: 'v2', newHookVersion: 'v2', asarState: 'PATCHED_LEGACY' }), 'full');

        assert.throws(
            () => updater.assertChecksumPresent({ tag: 'v0.2.1', checksumUrl: null }),
            /缺少 SHA256SUMS\.txt/,
            'missing checksumUrl must fail closed'
        );

        const atomicDir = fs.mkdtempSync(path.join(tmpDir, 'atomic-'));
        const srcExec = path.join(atomicDir, 'sample.sh');
        const dstExec = path.join(atomicDir, 'target.sh');
        fs.writeFileSync(srcExec, '#!/bin/sh\necho new\n', 'utf8');
        fs.writeFileSync(dstExec, '#!/bin/sh\necho old\n', 'utf8');
        updater.atomicCopyFile(srcExec, dstExec, { executableOnUnix: true });
        assert.equal(fs.readFileSync(dstExec, 'utf8'), '#!/bin/sh\necho new\n');
        assert.equal(fs.readdirSync(atomicDir).some((f) => f.includes('.tmp.')), false, 'atomicCopyFile must leave no temp files');
        if (process.platform !== 'win32') {
            assert.ok((fs.statSync(dstExec).mode & 0o111) !== 0, 'atomicCopyFile must preserve executable bit for .sh');
        }

        const resolvedCss = updater.resolvePayloadSource(ROOT, { payloadDir: 'dist/runtime' }, 'current.css');
        assert.equal(resolvedCss, path.join(ROOT, 'dist', 'runtime', 'current.css'));

        const wrappedDir = path.join(tmpDir, 'wrapped-staging');
        const innerDir = path.join(wrappedDir, 'bundle-root');
        fs.mkdirSync(innerDir, { recursive: true });
        fs.writeFileSync(path.join(innerDir, 'manifest.json'), '{}');
        assert.equal(updater.resolveStagingRoot(wrappedDir), innerDir);

        const flatDir = path.join(tmpDir, 'flat-staging');
        fs.mkdirSync(flatDir, { recursive: true });
        fs.writeFileSync(path.join(flatDir, 'manifest.json'), '{}');
        assert.equal(updater.resolveStagingRoot(flatDir), flatDir);
    });

    test('core/updater.js enforces HTTPS redirect allowlist, payload caps, filename sanitization, and symlink-free staging (P0-2)', () => {
        const updater = require(UPDATER);

        assert.equal(
            updater.assertTrustedHttpsUrl('https://api.github.com/repos/Django9944/antigravity-theme/releases/latest').hostname,
            'api.github.com'
        );
        assert.equal(
            updater.assertTrustedHttpsUrl('https://objects.githubusercontent.com/pkg.zip').hostname,
            'objects.githubusercontent.com'
        );
        for (const badUrl of [
            'http://github.com/Django9944/antigravity-theme',
            'https://evil.example.com/pkg.zip',
            'https://github.com.evil.example/pkg.zip',
            'https://user:pass@github.com/Django9944/antigravity-theme'
        ]) {
            assert.throws(() => updater.assertTrustedHttpsUrl(badUrl), `must reject untrusted URL: ${badUrl}`);
        }

        assert.equal(updater.sanitizeAssetFileName('antigravity-theme-v0.2.4-macos.zip'), 'antigravity-theme-v0.2.4-macos.zip');
        for (const badName of ['../evil.zip', 'dir/evil.zip', 'dir\\evil.zip', '..', '.', '', 'bad\0.zip']) {
            assert.throws(() => updater.sanitizeAssetFileName(badName), `must reject unsafe asset name: ${badName}`);
        }

        const cleanStage = path.join(tmpDir, 'upd-clean-stage');
        const cleanRuntime = path.join(cleanStage, 'dist', 'runtime');
        fs.mkdirSync(cleanRuntime, { recursive: true });
        fs.writeFileSync(path.join(cleanStage, 'manifest.json'), JSON.stringify({ payloadDir: 'dist/runtime', payloads: ['current.css', 'current.js'] }));
        fs.writeFileSync(path.join(cleanRuntime, 'current.css'), '/* css */');
        fs.writeFileSync(path.join(cleanRuntime, 'current.js'), '/* js */');
        updater.assertSafeStagingTree(cleanStage);

        const fakeRepo = path.join(tmpDir, 'upd-repo-apply');
        const fakeTheme = path.join(tmpDir, 'upd-theme-apply');
        const applyOk = spawnSync(process.execPath, [UPDATER, 'apply', cleanStage, fakeRepo, fakeTheme], { encoding: 'utf8' });
        assert.equal(applyOk.status, 0, applyOk.stderr);
        assert.equal(applyOk.stdout.trim(), 'APPLY_OK');
        assert.equal(fs.readFileSync(path.join(fakeTheme, 'current.css'), 'utf8'), '/* css */');
        assert.equal(fs.readFileSync(path.join(fakeTheme, 'current.js'), 'utf8'), '/* js */');

        const symStage = path.join(tmpDir, 'upd-sym-stage');
        fs.mkdirSync(symStage, { recursive: true });
        const outsideSecret = path.join(tmpDir, 'upd-outside-secret.txt');
        fs.writeFileSync(outsideSecret, 'secret');
        let symlinkCreated = false;
        try {
            fs.symlinkSync(outsideSecret, path.join(symStage, 'leak.txt'));
            symlinkCreated = true;
        } catch (err) {
            if (process.platform !== 'win32' || err?.code !== 'EPERM') throw err;
            console.log('[SKIP] symlink creation requires elevated privilege on this Windows host');
        }
        if (symlinkCreated) {
            assert.throws(() => updater.assertSafeStagingTree(symStage), /符号链接/);
            const blockedDst = path.join(tmpDir, 'upd-blocked-dst');
            assert.throws(() => updater.copyDirContents(symStage, blockedDst), /符号链接/);
            assert.equal(fs.existsSync(path.join(blockedDst, 'leak.txt')), false);

            const applyFail = spawnSync(process.execPath, [UPDATER, 'apply', symStage, path.join(tmpDir, 'upd-blocked-repo')], { encoding: 'utf8' });
            assert.notEqual(applyFail.status, 0);
            assert.ok(applyFail.stderr.includes('符号链接'));
        }
    });

    test('scripts/check-antigravity-upstream.mjs parses official Electron updater YAML and verifies ASAR', () => {
        const sampleYaml = [
            'version: 2.34.0',
            'files:',
            '  - url: https://storage.googleapis.com/antigravity-public/antigravity-hub/2.34.0-5887025308631040/darwin-arm/Antigravity.zip',
            '    sha512: 4mY3QkbpWxuru5gPvJrabdr3tMH/mnQDtallcA5m6bZQ6g3AClqU5N6gryt0eml7mrLtm7Vkb+iIQdDRB3wCFw==',
            '    size: 211599326',
            'path: Antigravity.zip',
            'sha512: 4mY3QkbpWxuru5gPvJrabdr3tMH/mnQDtallcA5m6bZQ6g3AClqU5N6gryt0eml7mrLtm7Vkb+iIQdDRB3wCFw=='
        ].join('\n');
        const parsed = parseElectronUpdaterYaml(sampleYaml);
        assert.equal(parsed.version, '2.34.0');
        assert.equal(parsed.buildId, '2.34.0-5887025308631040');
        assert.equal(parsed.fileName, 'Antigravity.zip');
        assert.equal(parsed.size, 211599326);

        const okAsar = path.join(tmpDir, 'host-ok.asar');
        fs.writeFileSync(okAsar, createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n'));
        const okRes = verifyAsarFile(okAsar);
        assert.equal(okRes.compatible, true);
        assert.equal(okRes.byteExact, true);

        const badAsar = path.join(tmpDir, 'host-bad.asar');
        fs.writeFileSync(badAsar, createSyntheticAsar('void futureLoadWindowUrl(win, url);\n'));
        const badRes = verifyAsarFile(badAsar);
        assert.equal(badRes.compatible, false);
        assert.ok(badRes.candidateHints.some((l) => l.includes('futureLoadWindowUrl')), 'should extract candidate anchor hints on failure');
    });

    test('dist/runtime/current.css has balanced braces and theme scoping', () => {
        const css = fs.readFileSync(path.join(ROOT, 'dist', 'runtime', 'current.css'), 'utf8');
        const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
        const opens = (clean.match(/\{/g) || []).length;
        const closes = (clean.match(/\}/g) || []).length;
        assert.equal(opens, closes, `current.css unbalanced braces: {=${opens}, }=${closes}`);
        assert.ok(css.includes('html[data-ag-custom-theme]'), 'current.css must scope styles under html[data-ag-custom-theme]');
    });

    test('installers preserve platform encodings, auto-heal labels, and legacy cleanup hooks', () => {
        const sh = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
        assert.ok(!sh.includes('\r\n'), 'install.sh must use LF line endings');
        assert.ok(sh.includes('core/asar-patcher.js'));
        assert.ok(sh.includes('Django9944/antigravity-theme'));
        assert.ok(sh.includes('com.django9944.antigravity-theme.autoheal'));
        assert.ok(sh.includes('com.django9944.antigravity-custom-themes.autoheal'));

        const ps1Raw = fs.readFileSync(path.join(ROOT, 'install.ps1'));
        assert.equal(ps1Raw[0], 0xef, 'install.ps1 must begin with UTF-8 BOM');
        assert.equal(ps1Raw[1], 0xbb, 'install.ps1 must begin with UTF-8 BOM');
        assert.equal(ps1Raw[2], 0xbf, 'install.ps1 must begin with UTF-8 BOM');
        const ps1 = ps1Raw.toString('utf8');
        assert.ok(ps1.includes('AntigravityTheme-AutoHeal'));
        assert.ok(ps1.includes('AntigravityTheme-AutoHeal-Periodic'));
        assert.ok(ps1.includes("'HOURLY'"));
        assert.ok(ps1.includes('AntigravityCustomThemes-AutoHeal'));

        for (const bat of ['install.bat', 'uninstall.bat', '检查更新.bat']) {
            const raw = fs.readFileSync(path.join(ROOT, bat), 'utf8');
            assert.ok(raw.includes('\r\n'), `${bat} must use CRLF line endings`);
        }
    });

    const anchorFixtures = [
        {
            name: 'Antigravity < 2.34 (win.loadURL)',
            code: 'function openHub(win, url) {\n    void win.loadURL(url);\n    return win;\n}\n'
        },
        {
            name: 'Antigravity 2.34+ (loadHubWindowUrl)',
            code: 'function openHub(win, url, skipBootstrapMint) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n'
        },
        {
            name: 'Future fallback regex variant',
            code: 'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint: true, extra: 1 });\n    return win;\n}\n'
        }
    ];

    for (const fx of anchorFixtures) {
        test(`Full ASAR lifecycle (inspect -> inject -> idempotent -> doctor -> strip -> byte-exact): ${fx.name}`, () => {
            const stockBuf = createSyntheticAsar(fx.code);
            const stockHash = sha256(stockBuf);
            const stockPath = path.join(tmpDir, `stock-${passed}.asar`);
            const patched1 = path.join(tmpDir, `patched1-${passed}.asar`);
            const patched2 = path.join(tmpDir, `patched2-${passed}.asar`);
            const stripped = path.join(tmpDir, `stripped-${passed}.asar`);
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
            assert.equal(r.stdout.trim(), 'PATCHED_V2');

            r = runPatcher(['verify-patched', patched1]);
            assert.equal(r.status, 0, r.stderr);
            assert.equal(r.stdout.trim(), 'VERIFY_OK');

            r = runPatcher(['inject', patched1, patched2]);
            assert.equal(r.status, 0, r.stderr);
            assert.equal(sha256(fs.readFileSync(patched1)), sha256(fs.readFileSync(patched2)), 're-inject must be byte-idempotent');

            r = runPatcher(['doctor', patched1, '--json']);
            assert.equal(r.status, 0, r.stderr);
            const doc = JSON.parse(r.stdout);
            assert.equal(doc.status, 'PATCHED_V2');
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
        const legacyCode = stockCode.replace('void win.loadURL(url);\n', 'void win.loadURL(url);\n' + legacyHook);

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
        const stockCode = 'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
        const v1Hook =
            '\n/* === Antigravity Custom Theme Hook v1 === */\n' +
            'console.log("v1");\n' +
            '/* === End Antigravity Custom Theme Hook === */';
        const v1Code = stockCode.replace(
            'void loadHubWindowUrl(win, url, { skipBootstrapMint });',
            'void loadHubWindowUrl(win, url, { skipBootstrapMint });' + v1Hook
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
        assert.equal(r.stdout.trim(), 'PATCHED_V2');

        const v2Text = fs.readFileSync(v2Path, 'utf8');
        assert.ok(v2Text.includes("win.webContents.on('dom-ready'"), 'v2 hook must listen on dom-ready');
        assert.ok(!v2Text.includes('did-finish-load'), 'v2 hook must not register duplicate did-finish-load');

        // Exercise v2 HOOK_BLOCK runtime behavior: deduplicated dom-ready + mtime cache invalidation on Cmd+R
        const hookMatch = v2Text.match(/(\/\* === Antigravity Custom Theme Hook v2 === \*\/[\s\S]*?\/\* === End Antigravity Custom Theme Hook === \*\/)/);
        assert.ok(hookMatch, 'v2 hook block must be extractable');
        const hookThemeDir = path.join(tmpDir, 'hook-res', 'custom-theme');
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
                on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
                insertCSS: (css) => { insertedCss.push(css); return Promise.resolve(`key-${insertedCss.length}`); },
                removeInsertedCSS: (k) => { removedKeys.push(k); return Promise.resolve(); },
                executeJavaScript: (js) => { executedJs.push(js); return Promise.resolve(); }
            }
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
        assert.ok(patchedRaw.includes(`${anchorLine}\n/* === Antigravity Custom Theme Hook v2 === */`));
        assert.equal(runPatcher(['verify-patched', patchedPath]).status, 0);
    });

    test('F13: fuse inspection gates inject and reports ElectronAsarIntegrity match/mismatch', () => {
        const stockCode = 'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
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
                Buffer.from('-padding-suffix')
            ]);
            fs.writeFileSync(path.join(fwDir, 'Electron Framework'), wire);
            fs.writeFileSync(
                path.join(appDir, 'Contents', 'Info.plist'),
                `<?xml version="1.0"?><plist><dict><key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict><key>algorithm</key><string>SHA256</string><key>hash</key><string>${stockHeaderSha}</string></dict></dict></dict></plist>`,
                'utf8'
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
    });

    test('Multi-block (>4MB) utils.js integrity calculation and round-trip', () => {
        const bigPad = '// ' + 'x'.repeat(4 * 1024 * 1024 + 1024) + '\n';
        const bigCode = bigPad + 'void loadHubWindowUrl(win, url, { skipBootstrapMint });\n';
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
        const v1Hook = '\n/* === Antigravity Custom Theme Hook v1 === */\nconsole.log("v1");\n/* === End Antigravity Custom Theme Hook === */';
        const hookedNoAnchor = INS01_ANCHORLESS_UTILS.replace(
            'void openHubWindowNext(win, url);\n',
            `void openHubWindowNext(win, url);\n${INS01_MANIFEST.hookStartMarker}\nconsole.log("hook");\n${INS01_MANIFEST.hookEndMarker}\n`
        );

        const cleanPath = path.join(tmpDir, 'ij-clean.asar');
        fs.writeFileSync(cleanPath, createSyntheticAsar(INS01_STOCK_UTILS));
        const patchedPath = path.join(tmpDir, 'ij-patched.asar');
        const injected = runPatcher(['inject', cleanPath, patchedPath]);
        assert.equal(injected.status, 0, injected.stderr);

        const fixtures = [
            { name: 'clean', file: cleanPath, expected: { status: 'CLEAN', hasCurrentHook: false, hasOutdatedHook: false, hasLegacyHook: false, hasAnchor: true } },
            { name: 'patched', file: patchedPath, expected: { status: currentStatus, hasCurrentHook: true, hasOutdatedHook: false, hasLegacyHook: false, hasAnchor: true } },
            {
                name: 'legacy-patched',
                code: INS01_STOCK_UTILS.replace('{ skipBootstrapMint });\n', `{ skipBootstrapMint });\n${legacyHook}`),
                expected: { status: 'PATCHED_LEGACY', hasCurrentHook: false, hasOutdatedHook: false, hasLegacyHook: true, hasAnchor: true }
            },
            {
                name: 'outdated-v1',
                code: INS01_STOCK_UTILS.replace('{ skipBootstrapMint });', `{ skipBootstrapMint });${v1Hook}`),
                expected: { status: 'PATCHED_LEGACY', hasCurrentHook: false, hasOutdatedHook: true, hasLegacyHook: false, hasAnchor: true }
            },
            {
                name: 'unstrippable',
                code: INS01_UNSTRIPPABLE_UTILS,
                expected: { status: 'PATCHED_LEGACY', hasCurrentHook: false, hasOutdatedHook: true, hasLegacyHook: false, hasAnchor: true }
            },
            {
                name: 'anchor-less',
                code: INS01_ANCHORLESS_UTILS,
                expected: { status: 'ANCHOR_MISSING', hasCurrentHook: false, hasOutdatedHook: false, hasLegacyHook: false, hasAnchor: false }
            },
            {
                name: 'anchor-less-with-hook',
                code: hookedNoAnchor,
                expected: { status: 'ANCHOR_MISSING', hasCurrentHook: true, hasOutdatedHook: false, hasLegacyHook: false, hasAnchor: false }
            }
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
            assert.equal(res.stdout, `${JSON.stringify(fx.expected)}\n`, `${fx.name}: inspect --json must print one compact JSON line`);
            jsOutputs.set(fx.name, { plain, res });
        }
        const jsGarbage = runPatcher(['inspect', garbagePath, '--json']);
        assert.equal(jsGarbage.status, 1, 'inspect --json must exit 1 when the ASAR cannot be parsed');
        assert.equal(jsGarbage.stdout, '');

        if (!python3Available()) {
            console.log('[SKIP] python3 unavailable: Python fallback inspect --json parity');
            return;
        }
        const pyScript = extractPythonEngine(path.join(tmpDir, 'ij-fallback.py'));
        // Windows text-mode stdout turns \n into \r\n; the Python engine only ever runs from install.sh on macOS.
        const normalizeEol = (s) => (process.platform === 'win32' ? s.replace(/\r\n/g, '\n') : s);
        const runPy = (args) => spawnSync('python3', [pyScript, MANIFEST_PATH, ...args], { encoding: 'utf8' });
        for (const fx of fixtures) {
            const js = jsOutputs.get(fx.name);
            const pyPlain = runPy(['inspect', fx.file]);
            assert.equal(pyPlain.status, js.plain.status, `${fx.name}: Python plain inspect exit code must match JS: ${pyPlain.stderr}`);
            assert.equal(normalizeEol(pyPlain.stdout), js.plain.stdout, `${fx.name}: Python plain inspect output must match JS`);
            const pyJson = runPy(['inspect', fx.file, '--json']);
            assert.equal(pyJson.status, 0, `${fx.name}: Python inspect --json must exit 0: ${pyJson.stderr}`);
            assert.equal(normalizeEol(pyJson.stdout), js.res.stdout, `${fx.name}: Python inspect --json must match JS byte-for-byte`);
        }
        const pyGarbage = runPy(['inspect', garbagePath, '--json']);
        assert.equal(pyGarbage.status, 1, 'Python inspect --json must exit 1 when the ASAR cannot be parsed');
        assert.equal(pyGarbage.stdout, '');
    });

    if (process.platform === 'win32') {
        test('Windows install.ps1 end-to-end sandbox install -> doctor -> uninstall -> auto-heal', () => {
            const fakeApp = path.join(tmpDir, 'FakeAntigravity');
            const fakeRes = path.join(fakeApp, 'resources');
            fs.mkdirSync(fakeRes, { recursive: true });
            const stockBuf = createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n');
            const fakeAsar = path.join(fakeRes, 'app.asar');
            fs.writeFileSync(fakeAsar, stockBuf);

            const psExe = 'powershell.exe';
            const psBase = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'install.ps1'), '-AppPath', fakeApp, '-NonInteractive'];
            const fakeUserData = path.join(tmpDir, 'WinUserData');
            const winEnv = { ...process.env, AG_USER_DATA_DIR: fakeUserData };

            let r = spawnSync(psExe, psBase, { encoding: 'utf8', env: winEnv });
            assert.equal(r.status, 0, `install.ps1 failed:\n${r.stdout}\n${r.stderr}`);
            const unifiedBackup = path.join(fakeUserData, 'custom-theme-backup', 'app.asar.stock');
            assert.ok(fs.existsSync(unifiedBackup), 'Windows backup must live under custom-theme-backup/app.asar.stock');
            assert.ok(!fs.existsSync(path.join(fakeRes, 'app.asar.stock-backup')));
            assert.ok(fs.existsSync(path.join(fakeRes, 'custom-theme', 'current.css')));
            assert.ok(fs.existsSync(path.join(fakeRes, 'custom-theme', 'current.js')));
            assert.ok(fs.existsSync(path.join(fakeUserData, 'custom-theme', 'current.css')));

            r = spawnSync(psExe, [...psBase, '-Doctor'], { encoding: 'utf8', env: winEnv });
            assert.equal(r.status, 0, `install.ps1 -Doctor failed:\n${r.stdout}\n${r.stderr}`);
            assert.ok(r.stdout.includes('PATCHED_V2'));

            // Seed a legacy backup to confirm -Uninstall cleans up both unified and legacy paths
            fs.writeFileSync(path.join(fakeRes, 'app.asar.stock-backup'), 'legacy');
            r = spawnSync(psExe, [...psBase, '-Uninstall'], { encoding: 'utf8', env: winEnv });
            assert.equal(r.status, 0, `install.ps1 -Uninstall failed:\n${r.stdout}\n${r.stderr}`);
            assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(stockBuf));
            assert.ok(!fs.existsSync(unifiedBackup));
            assert.ok(!fs.existsSync(path.join(fakeRes, 'app.asar.stock-backup')));
            assert.ok(!fs.existsSync(path.join(fakeUserData, 'custom-theme')));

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

            const psExe = 'powershell.exe';
            const psBase = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'install.ps1'), '-AppPath', fakeApp, '-NonInteractive'];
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
            assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(stockBuf), 'strip must restore the current host byte-for-byte');
            assert.ok(!fs.existsSync(backup), 'app.asar.stock must be deleted after a successful strip');
            assert.ok(!fs.existsSync(backupMeta), 'app.asar.stock.json must be deleted after a successful strip');

            // Host auto-update replaced app.asar and moved the anchor: uninstall must not write app.asar.
            r = spawnSync(psExe, psBase, { encoding: 'utf8', env: winEnv });
            assert.equal(r.status, 0, `install.ps1 reinstall failed:\n${r.stdout}\n${r.stderr}`);
            const updatedBuf = createSyntheticAsar(INS01_ANCHORLESS_UTILS);
            fs.writeFileSync(fakeAsar, updatedBuf);
            r = spawnSync(psExe, [...psBase, '-Uninstall'], { encoding: 'utf8', env: winEnv });
            assert.equal(r.status, 0, `install.ps1 -Uninstall (anchor-less host) failed:\n${r.stdout}\n${r.stderr}`);
            assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(updatedBuf), 'anchor-less updated host must stay byte-identical');
            assert.ok(!fs.existsSync(backup), 'stale app.asar.stock must be deleted');
            assert.ok(!fs.existsSync(backupMeta), 'stale app.asar.stock.json must be deleted');
            assert.ok(!fs.existsSync(path.join(fakeUserData, 'custom-theme')), 'theme cleanup must still run');

            // Strip fails and the backup version is unconfirmed: leave app.asar untouched and exit non-zero.
            fs.writeFileSync(fakeAsar, stockBuf);
            r = spawnSync(psExe, psBase, { encoding: 'utf8', env: winEnv });
            assert.equal(r.status, 0, `install.ps1 reinstall failed:\n${r.stdout}\n${r.stderr}`);
            const brokenBuf = createSyntheticAsar(INS01_UNSTRIPPABLE_UTILS);
            fs.writeFileSync(fakeAsar, brokenBuf);
            r = spawnSync(psExe, [...psBase, '-Uninstall'], { encoding: 'utf8', env: winEnv });
            assert.notEqual(r.status, 0, `install.ps1 -Uninstall must fail when strip fails without a same-version backup:\n${r.stdout}\n${r.stderr}`);
            assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(brokenBuf), 'app.asar must stay untouched');
            assert.ok(fs.existsSync(backup), 'backup must be kept when uninstall refuses');
        });
    }

    if (process.platform === 'darwin' || process.platform === 'linux') {
        test('Unix install.sh end-to-end sandbox install -> doctor -> uninstall -> auto-heal', () => {
            const fakeApp = path.join(tmpDir, 'FakeAntigravity.app');
            const fakeRes = path.join(fakeApp, 'Contents', 'Resources');
            const fakeUserData = path.join(tmpDir, 'UserData');
            fs.mkdirSync(fakeRes, { recursive: true });
            const stockBuf = createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n');
            const fakeAsar = path.join(fakeRes, 'app.asar');
            fs.writeFileSync(fakeAsar, stockBuf);

            const env = { ...process.env, AG_USER_DATA_DIR: fakeUserData };
            const baseArgs = [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive'];

            let r = spawnSync('bash', [...baseArgs, '--install'], { encoding: 'utf8', env });
            assert.equal(r.status, 0, `install.sh --install failed:\n${r.stdout}\n${r.stderr}`);
            assert.ok(fs.existsSync(path.join(fakeRes, 'custom-theme', 'current.css')));
            assert.ok(fs.existsSync(path.join(fakeRes, 'custom-theme', 'current.js')));
            assert.ok(fs.existsSync(path.join(fakeUserData, 'custom-theme', 'current.css')));

            // Idempotent reinstall succeeds cleanly
            r = spawnSync('bash', [...baseArgs, '--install'], { encoding: 'utf8', env });
            assert.equal(r.status, 0, `install.sh idempotent reinstall failed:\n${r.stdout}\n${r.stderr}`);

            r = spawnSync('bash', [...baseArgs, '--doctor'], { encoding: 'utf8', env });
            assert.equal(r.status, 0, `install.sh --doctor failed:\n${r.stdout}\n${r.stderr}`);
            assert.ok(r.stdout.includes('PATCHED_V2'));

            r = spawnSync('bash', [...baseArgs, '--uninstall'], { encoding: 'utf8', env });
            assert.equal(r.status, 0, `install.sh --uninstall failed:\n${r.stdout}\n${r.stderr}`);
            assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(stockBuf), 'uninstalled ASAR must match stock byte-for-byte');
            assert.ok(!fs.existsSync(path.join(fakeRes, 'custom-theme')), 'app Contents/Resources/custom-theme should be removed on uninstall');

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
            assert.ok(shText.includes('ORIG_ARGS=("$@")'), 'install.sh must capture ORIG_ARGS before shift loop');
            assert.ok(shText.includes('${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}'), 'install.sh must guard empty ORIG_ARGS for macOS Bash 3.2');

            // F19: Python fallback matches JS patcher lifecycle, bounds checks, and read-back verify
            const pyMatch = shText.match(/<<'PY_EOF'\r?\n([\s\S]*?)\r?\nPY_EOF/);
            assert.ok(pyMatch, 'install.sh must contain Python fallback block');
            const pyScriptPath = path.join(tmpDir, 'fallback.py');
            fs.writeFileSync(pyScriptPath, pyMatch[1], 'utf8');
            const pyClean = path.join(tmpDir, 'py-clean.asar');
            const pyPatched = path.join(tmpDir, 'py-patched.asar');
            const pyStripped = path.join(tmpDir, 'py-stripped.asar');
            fs.writeFileSync(pyClean, stockBuf);

            let pyRes = spawnSync('python3', [pyScriptPath, MANIFEST_PATH, 'inspect', pyClean], { encoding: 'utf8' });
            if (pyRes.status === 0) {
                assert.equal(pyRes.stdout.trim(), 'CLEAN');
                pyRes = spawnSync('python3', [pyScriptPath, MANIFEST_PATH, 'inject', pyClean, pyPatched], { encoding: 'utf8' });
                assert.equal(pyRes.status, 0, pyRes.stderr);
                assert.equal(spawnSync('python3', [pyScriptPath, MANIFEST_PATH, 'verify-patched', pyPatched], { encoding: 'utf8' }).status, 0);
                const pyDoc = spawnSync('python3', [pyScriptPath, MANIFEST_PATH, 'doctor', pyPatched], { encoding: 'utf8' });
                assert.equal(pyDoc.status, 0, pyDoc.stderr);
                assert.ok(pyDoc.stdout.includes('Bounds OK      : True'));
                pyRes = spawnSync('python3', [pyScriptPath, MANIFEST_PATH, 'strip', pyPatched, pyStripped], { encoding: 'utf8' });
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
                backup,
                backupMeta: `${backup}.json`,
                run: (...args) => spawnSync('bash', [...baseArgs, ...args], { encoding: 'utf8', env })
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
            assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(updatedBuf), 'strip must restore the current host byte-for-byte');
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
            assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(anchorlessBuf), 'anchor-less updated host must stay byte-identical');
            assert.ok(!fs.existsSync(sb.backup), 'stale app.asar.stock must be deleted');
            assert.ok(!fs.existsSync(sb.backupMeta), 'stale app.asar.stock.json must be deleted');
            assert.ok(!fs.existsSync(path.join(sb.fakeRes, 'custom-theme')), 'theme cleanup must still run');

            // Host auto-update that kept the anchor (CLEAN): same rule.
            fs.writeFileSync(sb.fakeAsar, stockBuf);
            r = sb.run('--install');
            assert.equal(r.status, 0, `install.sh reinstall failed:\n${output(r)}`);
            const cleanUpdateBuf = createSyntheticAsar(`${INS01_STOCK_UTILS}// host 2.37.0 build\n`);
            fs.writeFileSync(sb.fakeAsar, cleanUpdateBuf);
            r = sb.run('--uninstall');
            assert.equal(r.status, 0, `install.sh --uninstall (CLEAN host) failed:\n${output(r)}`);
            assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(cleanUpdateBuf), 'CLEAN updated host must stay byte-identical');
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
                assert.ok(fs.existsSync(path.join(sb.fakeRes, 'custom-theme')), `${label}: no further cleanup after a refusal`);
            };

            // (b) The host version changed since the backup was taken.
            writeFakeInfoPlist(sb.fakeApp, '2.37.0');
            expectRefusal('host version mismatch');
            writeFakeInfoPlist(sb.fakeApp, '2.36.0');

            assert.ok(fs.existsSync(sb.backupMeta), 'install must have written app.asar.stock.json');
            const metaRaw = fs.readFileSync(sb.backupMeta, 'utf8');
            const meta = JSON.parse(metaRaw);
            const writeMeta = (patch) => fs.writeFileSync(sb.backupMeta, `${JSON.stringify({ ...meta, ...patch }, null, 2)}\n`);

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
                assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(stockBuf), 'app.asar must be restored byte-identical to the stock backup');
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
            assert.ok(fs.existsSync(path.join(sb.fakeRes, 'custom-theme')), 'no further cleanup after an unparseable app.asar');
        });
    }

    test('Host manifest sync & auto-patch changeset helpers work deterministically', () => {

        const testManifest = path.join(tmpDir, 'manifest.json');
        fs.copyFileSync(MANIFEST_PATH, testManifest);
        const first = syncManifestHostVersion(testManifest, '2.99.1');
        assert.equal(first.updated, true);
        assert.equal(first.verifiedHostVersion, '2.99.1');

        const parsed = JSON.parse(fs.readFileSync(testManifest, 'utf8'));
        assert.equal(parsed.verifiedHostVersion, '2.99.1');
        assert.equal(parsed.hookVersion, 'v2');

        const second = syncManifestHostVersion(testManifest, '2.99.1');
        assert.equal(second.updated, false);
        assert.throws(() => syncManifestHostVersion(testManifest, 'invalid'), /Invalid host version/);

        assert.equal(bumpPatchVersion('0.2.0'), '0.2.1');
        assert.equal(bumpPatchVersion('0.2.9'), '0.2.10');
        assert.throws(() => bumpPatchVersion('bad'), /Invalid SemVer/);

        assert.equal(isReleasableCommit('fix(runtime): polish popup shadow', ['src/runtime/styles/host-surfaces.css']), true);
        assert.equal(isReleasableCommit('chore(host): sync verifiedHostVersion to 2.35.2', ['manifest.json']), true);
        assert.equal(isReleasableCommit('chore(release): release v0.2.1', ['package.json']), false);
        assert.equal(isReleasableCommit('docs: typo fix [skip release]', ['src/build.ts']), false);
        assert.equal(isReleasableCommit('ci: update workflow schedule', ['.github/workflows/ci.yml']), false);
        assert.equal(isReleasableCommit('chore(upstream): sync baseline', ['.upstream-baseline.json']), false);

        const md = createPatchChangesetContent('@django9944/antigravity-theme', [
            { shortSha: 'abc1234', subject: 'fix(runtime): improve popup blur' }
        ]);
        assert.ok(md.includes('"@django9944/antigravity-theme": patch'));
        assert.ok(md.includes('fix(runtime): improve popup blur (`abc1234`)'));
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
        const pyMatch = shText.match(/<<'PY_EOF'\r?\n([\s\S]*?)\r?\nPY_EOF/);
        assert.ok(pyMatch, 'install.sh must contain Python fallback block');

        const pyCheck = spawnSync('python3', ['--version'], { encoding: 'utf8' });
        if (pyCheck.status === 0) {
            const pyScriptPath = path.join(tmpDir, 'b3-fallback.py');
            fs.writeFileSync(pyScriptPath, pyMatch[1], 'utf8');

            const stockCode = 'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
            const stockBuf = createSyntheticAsar(stockCode);
            const stockPath = path.join(tmpDir, 'b3-stock.asar');
            const jsPatched = path.join(tmpDir, 'b3-js-patched.asar');
            const pyPatched = path.join(tmpDir, 'b3-py-patched.asar');
            fs.writeFileSync(stockPath, stockBuf);

            assert.equal(runPatcher(['inject', stockPath, jsPatched]).status, 0);
            const pyInj = spawnSync('python3', [pyScriptPath, MANIFEST_PATH, 'inject', stockPath, pyPatched], { encoding: 'utf8' });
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
            assert.equal(readUtils(pyPatched), readUtils(jsPatched), 'Python fallback HOOK_BLOCK must match core/asar-patcher.js byte-for-byte');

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
                Buffer.from('-end')
            ]);
            fs.writeFileSync(path.join(fwDir, 'Electron Framework'), wire);
            fs.writeFileSync(
                path.join(appDir, 'Contents', 'Info.plist'),
                `<?xml version="1.0"?><plist><dict><key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict><key>algorithm</key><string>SHA256</string><key>hash</key><string>${stockHeaderSha}</string></dict></dict></dict></plist>`,
                'utf8'
            );

            const pyDoc = spawnSync('python3', [pyScriptPath, MANIFEST_PATH, 'doctor', blockedAsar], { encoding: 'utf8' });
            assert.equal(pyDoc.status, 2, 'Python fallback doctor must exit 2 when Fuse is enabled');
            assert.ok(pyDoc.stdout.includes('Enabled (BLOCKED)'), pyDoc.stdout);

            const pyRefused = spawnSync('python3', [pyScriptPath, MANIFEST_PATH, 'inject', blockedAsar, path.join(tmpDir, 'b3-refused.asar')], { encoding: 'utf8' });
            assert.notEqual(pyRefused.status, 0, 'Python fallback inject must refuse when Fuse is enabled');
            assert.ok(pyRefused.stderr.includes('EnableEmbeddedAsarIntegrityValidation'), pyRefused.stderr);
        }
    });

    test('Batch 5: streamed ASAR header/slice inspection, >8MB multi-block round-trip, and cross-platform stock backup parity (P2-2, P3-2)', () => {
        const patcherSrc = fs.readFileSync(PATCHER, 'utf8');
        assert.ok(!patcherSrc.includes('fs.readFileSync(filePath)'), 'core/asar-patcher.js must stream-parse headers/slices instead of readFileSync whole ASAR');

        const ps1Src = fs.readFileSync(path.join(ROOT, 'install.ps1'), 'utf8');
        assert.ok(ps1Src.includes('custom-theme-backup'), 'install.ps1 must store stock backup in custom-theme-backup');
        assert.ok(ps1Src.includes("'app.asar.stock'"), 'install.ps1 must name unified backup app.asar.stock');
        assert.ok(ps1Src.includes('app.asar.stock-backup'), 'install.ps1 must migrate/clean legacy app.asar.stock-backup');
        assert.ok(ps1Src.includes('custom-theme-autoheal.log'), 'install.ps1 must log and rotate auto-heal status');
        assert.ok(ps1Src.includes('Write-AutoHealLog'), 'install.ps1 must define Write-AutoHealLog');

        const shSrc = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
        assert.ok(shSrc.includes('rotate_autoheal_log'), 'install.sh must rotate custom-theme-autoheal.log');
        assert.ok(shSrc.includes('262144'), 'install.sh must cap auto-heal log at 262144 bytes');

        const bigPad = '// ' + 'z'.repeat(8 * 1024 * 1024 + 524288) + '\n';
        const bigCode = bigPad + 'void loadHubWindowUrl(win, url, { skipBootstrapMint });\n';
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

    await testAsync('core/updater.js httpGetBuffer validates redirect targets and enforces maxBytes caps', async () => {
        const updater = require(UPDATER);

        const makeMockRequest = (routes) => (targetUrl, _opts, onResponse) => {
            const req = new EventEmitter();
            req.destroy = (err) => {
                if (err) queueMicrotask(() => req.emit('error', err));
            };
            queueMicrotask(() => {
                const handler = routes[targetUrl];
                if (!handler) {
                    req.emit('error', new Error(`unexpected URL: ${targetUrl}`));
                    return;
                }
                const res = new EventEmitter();
                res.statusCode = handler.statusCode;
                res.headers = handler.headers || {};
                res.resume = () => {};
                onResponse(res);
                if (Array.isArray(handler.chunks)) {
                    for (const chunk of handler.chunks) {
                        res.emit('data', Buffer.from(chunk));
                    }
                    res.emit('end');
                }
            });
            return req;
        };

        const okMock = makeMockRequest({
            'https://github.com/a': { statusCode: 302, headers: { location: 'https://objects.githubusercontent.com/b' } },
            'https://objects.githubusercontent.com/b': { statusCode: 200, chunks: ['ok-payload'] }
        });
        const okBuf = await updater.httpGetBuffer('https://github.com/a', 5, 5000, 1024, okMock);
        assert.equal(okBuf.toString('utf8'), 'ok-payload');

        const downgradeMock = makeMockRequest({
            'https://github.com/a': { statusCode: 302, headers: { location: 'http://objects.githubusercontent.com/b' } }
        });
        await assert.rejects(() => updater.httpGetBuffer('https://github.com/a', 5, 5000, 1024, downgradeMock));

        const untrustedHostMock = makeMockRequest({
            'https://github.com/a': { statusCode: 302, headers: { location: 'https://evil.example.com/b' } }
        });
        await assert.rejects(() => updater.httpGetBuffer('https://github.com/a', 5, 5000, 1024, untrustedHostMock));

        const headerOverflowMock = makeMockRequest({
            'https://github.com/big-hdr': { statusCode: 200, headers: { 'content-length': '2048' }, chunks: [] }
        });
        await assert.rejects(() => updater.httpGetBuffer('https://github.com/big-hdr', 5, 5000, 1024, headerOverflowMock));

        const streamOverflowMock = makeMockRequest({
            'https://github.com/big-stream': { statusCode: 200, headers: {}, chunks: ['x'.repeat(600), 'y'.repeat(600)] }
        });
        await assert.rejects(() => updater.httpGetBuffer('https://github.com/big-stream', 5, 5000, 1024, streamOverflowMock));
    });
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
}

if (process.exitCode && process.exitCode !== 0) {
    console.error('\nSome tests failed.');
    process.exit(process.exitCode);
} else {
    console.log(`\nAll ${passed} tests passed!`);
}
