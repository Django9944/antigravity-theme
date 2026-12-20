#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
    classifyHostVersion,
    compareSemver,
    downloadVerified,
    extractZipEntry,
    fetchBuffer,
    findZipEntry,
    MAX_HOST_PACKAGE_BYTES,
    markdownCode,
    parseElectronUpdaterYaml,
    parseUpstreamChannel,
    renderTrackingIssueBody,
    syncManifestHostVersion,
    verifyAsarFile
} from '../scripts/check-antigravity-upstream.mjs';
import { bumpPatchVersion, createPatchChangesetContent, isReleasableCommit } from '../scripts/prepare-auto-patch-changeset.mjs';

import {
    assertAutoHealResults,
    assertEngineDir,
    assertStockBackupMetadata,
    copyInstallerSandboxBundle,
    createSyntheticAsar,
    HOOK_BODY_PATH,
    INS01_ANCHORLESS_UTILS,
    INS01_MANIFEST,
    INS01_STOCK_UTILS,
    INS01_UNSTRIPPABLE_UTILS,
    INSPECT_ATTEMPT_RE,
    INSPECT_JSON_KEYS,
    LAUNCH_AGENT_HELPER_LABEL,
    LAUNCH_AGENT_LABEL,
    LEGACY_LAUNCH_AGENT_LABEL,
    loadEngineFilesManifest,
    MANIFEST_PATH,
    PATCHER,
    PY_PATCHER,
    python3Available,
    ROOT,
    readPlistValue,
    runPatcher,
    sha256,
    shQuote,
    UPDATER,
    verifyNeighborIntact,
    writeAgentPlist,
    writeFakeInfoPlist,
    writeFuseBlockedFramework,
    writeLaunchctlStub
} from './asar/test-helpers.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TEST_SCOPE = process.env.AGT_ASAR_TEST_SCOPE || 'all';
const TEST_FILTER_RAW = process.env.AGT_ASAR_TEST_FILTER || '';
const TEST_FILTER_RE = TEST_FILTER_RAW ? new RegExp(TEST_FILTER_RAW) : null;
const WINDOWS_PS_TEST_RE =
    /^(?:Windows |install\.sh and install\.ps1 |TS-04, TS-06, TS-07 & TS-27 \(install\.ps1\)|TS-18 \(Windows\)|TS-19 \(OPT-05\)|TS-24 \(OPT-08\))/;

function shouldRunTest(name) {
    if (TEST_FILTER_RE && !TEST_FILTER_RE.test(name)) {
        return false;
    }
    if (TEST_SCOPE === 'windows-ps') {
        return WINDOWS_PS_TEST_RE.test(name);
    }
    return true;
}

let passed = 0;
function test(name, fn) {
    if (!shouldRunTest(name)) return;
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
    if (!shouldRunTest(name)) return;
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
        assert.match(
            manifest.hostUpdaterUrl,
            /^https:\/\/antigravity-hub-auto-updater-/,
            'hostUpdaterUrl must point to official Antigravity updater'
        );
        assert.match(manifest.verifiedHostVersion, /^\d+\.\d+\.\d+/, 'verifiedHostVersion must be defined');
        assert.ok(Array.isArray(manifest.anchors) && manifest.anchors.length >= 2);
        assert.ok(
            Array.isArray(manifest.payloads) && manifest.payloads.includes('current.css') && manifest.payloads.includes('current.js')
        );
        for (const p of manifest.payloads) {
            assert.ok(fs.existsSync(path.join(ROOT, manifest.payloadDir, p)), `payload ${manifest.payloadDir}/${p} must exist`);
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
        assert.equal(updater.decideUpdateMode({ oldHookVersion: 'v3', newHookVersion: 'v3', asarState: 'PATCHED_V3' }), 'hot');
        assert.equal(updater.decideUpdateMode({ oldHookVersion: 'v1', newHookVersion: 'v2', asarState: 'PATCHED_V1' }), 'full');
        assert.equal(updater.decideUpdateMode({ oldHookVersion: 'v2', newHookVersion: 'v3', asarState: 'PATCHED_V2' }), 'full');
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
        assert.equal(
            fs.readdirSync(atomicDir).some((f) => f.includes('.tmp.')),
            false,
            'atomicCopyFile must leave no temp files'
        );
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
        fs.writeFileSync(
            path.join(cleanStage, 'manifest.json'),
            JSON.stringify({ version: 'v0.2.8', hookVersion: 'v2', payloadDir: 'dist/runtime', payloads: ['current.css', 'current.js'] })
        );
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

            const applyFail = spawnSync(process.execPath, [UPDATER, 'apply', symStage, path.join(tmpDir, 'upd-blocked-repo')], {
                encoding: 'utf8'
            });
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
        assert.ok(
            badRes.candidateHints.some((l) => l.includes('futureLoadWindowUrl')),
            'should extract candidate anchor hints on failure'
        );
    });

    test('dist/runtime/current.css has balanced braces and theme scoping', () => {
        const css = fs.readFileSync(path.join(ROOT, 'dist', 'runtime', 'current.css'), 'utf8');
        const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
        const opens = (clean.match(/\{/g) || []).length;
        const closes = (clean.match(/\}/g) || []).length;
        assert.equal(opens, closes, `current.css unbalanced braces: {=${opens}, }=${closes}`);
        assert.ok(css.includes('html[data-ag-custom-theme]'), 'current.css must scope styles under html[data-ag-custom-theme]');
    });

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
                    env: { ...cleanLocaleEnv, ...extraEnv }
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
                        '-NonInteractive'
                    ],
                    { encoding: 'utf8', env: { ...cleanLocaleEnv, ...extraEnv } }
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
        assert.match(ps1Text, /^\s*Set-StrictMode\s+-Version\s+Latest\b/m, 'install.ps1 must enable Set-StrictMode -Version Latest');
        assert.match(psPathsText, /function\s+Get-CurrentPowerShellExe\b/, 'lib/paths.ps1 must define Get-CurrentPowerShellExe');
        assert.doesNotMatch(
            `${ps1Text}\n${psUpdateOpsText}`,
            /&\s+powershell\.exe\s+@reArgs/,
            'self-relaunches must use Get-CurrentPowerShellExe rather than hardcoded powershell.exe'
        );
        assert.match(
            shRuntimeText,
            /\[\s+-z\s+"\$quit_ans"\s+\]\s*\|\|\s*\[\[\s+"\$quit_ans"\s*=~\s*\^\[Yy\]\s*\]\]/,
            'lib/runtime.sh must default quit prompt to Y'
        );
        assert.match(
            psRuntimeText,
            /\[string\]::IsNullOrWhiteSpace\(\$ans\)\s*-or\s*\(\$ans\s*-match\s*'\^\[Yy\]'\)/,
            'lib/runtime.ps1 must also default quit prompt to Y'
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
            assert.equal(r.stdout.trim(), 'PATCHED_V4');

            r = runPatcher(['verify-patched', patched1]);
            assert.equal(r.status, 0, r.stderr);
            assert.equal(r.stdout.trim(), 'VERIFY_OK');

            r = runPatcher(['inject', patched1, patched2]);
            assert.equal(r.status, 0, r.stderr);
            assert.equal(sha256(fs.readFileSync(patched1)), sha256(fs.readFileSync(patched2)), 're-inject must be byte-idempotent');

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
        const stockCode = 'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
        const v1Hook =
            '\n/* === Antigravity Custom Theme Hook v1 === */\n' +
            'console.log("v1");\n' +
            '/* === End Antigravity Custom Theme Hook === */';
        const v1Code = stockCode.replace(
            'void loadHubWindowUrl(win, url, { skipBootstrapMint });',
            `void loadHubWindowUrl(win, url, { skipBootstrapMint });${v1Hook}`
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
            /(\/\* === Antigravity Custom Theme Hook v4 \(proto=4\) === \*\/[\s\S]*?\/\* === End Antigravity Custom Theme Hook === \*\/)/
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
                }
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
        assert.ok(patchedRaw.includes(`${anchorLine}\n${INS01_MANIFEST.hookStartMarker}`));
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
            `void openHubWindowNext(win, url);\n${INS01_MANIFEST.hookStartMarker}\nconsole.log("hook");\n${INS01_MANIFEST.hookEndMarker}\n`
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
                expected: { status: 'CLEAN', hasCurrentHook: false, hasOutdatedHook: false, hasLegacyHook: false, hasAnchor: true }
            },
            {
                name: 'patched',
                file: patchedPath,
                expected: { status: currentStatus, hasCurrentHook: true, hasOutdatedHook: false, hasLegacyHook: false, hasAnchor: true }
            },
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
                expected: {
                    status: 'ANCHOR_MISSING',
                    hasCurrentHook: false,
                    hasOutdatedHook: false,
                    hasLegacyHook: false,
                    hasAnchor: false
                }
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
        // Windows text-mode stdout turns \n into \r\n; the Python engine only ever runs from install.sh on macOS.
        const normalizeEol = (s) => (process.platform === 'win32' ? s.replace(/\r\n/g, '\n') : s);
        const runPy = (args) => spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, ...args], { encoding: 'utf8' });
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

    function resolveWindowsPowerShellExe(preferFullPath = false) {
        const custom = process.env.AGT_POWERSHELL_BIN;
        if (custom) {
            if (preferFullPath && !custom.includes('\\') && !custom.includes('/')) {
                const found = spawnSync('where.exe', [custom], { encoding: 'utf8' });
                if (found.status === 0 && found.stdout.trim()) {
                    return found.stdout.trim().split(/\r?\n/)[0].trim();
                }
            }
            return custom;
        }
        return preferFullPath
            ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
            : 'powershell.exe';
    }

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
                '-NonInteractive'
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
            assert.ok(!fs.existsSync(staleAppTheme), 'Hook v3 install must remove legacy resources/custom-theme and never recreate it');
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
                '-NonInteractive'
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
                `install.ps1 -Uninstall must fail when strip fails without a same-version backup:\n${r.stdout}\n${r.stderr}`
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
                AG_NO_NOTIFY: '1'
            };
            const runPs = (args) => spawnSync(psExe, args, { encoding: 'utf8', env: winEnv });
            const winOutput = (res) => `${res.stdout}\n${res.stderr}`;

            // Install persists default notify mode and syncs the engine dir (AG_ENGINE_DIR enables it inside the sandbox).
            let r = runPs(psBase);
            assert.equal(r.status, 0, `install.ps1 failed:\n${winOutput(r)}`);
            assertEngineDir(engineDir, 'install.ps1');
            r = runPs([...psBase, '-EnableAutoHeal']);
            assert.equal(r.status, 0, `install.ps1 -EnableAutoHeal failed:\n${winOutput(r)}`);

            r = runPs([...psBase, '-AutoHeal']);
            assert.equal(r.status, 0, `install.ps1 -AutoHeal (patched) failed:\n${winOutput(r)}`);
            fs.writeFileSync(fakeAsar, stockBuf);
            r = runPs([...psBase, '-AutoHeal']);
            assert.equal(r.status, 0, `install.ps1 -AutoHeal (CLEAN) failed:\n${winOutput(r)}`);
            assert.equal(runPatcher(['inspect', fakeAsar]).stdout.trim(), `PATCHED_${INS01_MANIFEST.hookVersion.toUpperCase()}`);

            const anchorlessBuf = createSyntheticAsar(INS01_ANCHORLESS_UTILS);
            fs.writeFileSync(fakeAsar, anchorlessBuf);
            r = runPs([...psBase, '-AutoHeal']);
            assert.equal(r.status, 2, `install.ps1 -AutoHeal (anchor-less) must exit 2:\n${winOutput(r)}`);
            assert.equal(
                (winOutput(r).match(INSPECT_ATTEMPT_RE) || []).length,
                3,
                `a missing anchor must be inspected 3 times:\n${winOutput(r)}`
            );
            assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(anchorlessBuf));
            const winNotifyState = path.join(fakeUserData, 'autoheal-notify.state');
            assert.equal(fs.readFileSync(winNotifyState, 'utf8'), 'ANCHOR_MISSING host=unknown\n');

            // Doctor keeps its exit code (2 for a missing anchor) and appends the auto-heal status and log tail.
            r = runPs([...psBase, '-Doctor']);
            assert.equal(r.status, 2, `install.ps1 -Doctor must keep the engine exit code:\n${winOutput(r)}`);
            assert.match(r.stdout, /Auto-Heal Log/, 'doctor must print the auto-heal log tail');
            assert.match(r.stdout, /ANCHOR_MISSING host=unknown/, 'doctor must show the latest result lines');
            assert.match(r.stdout, /localStorage \/ nativeStorage/, 'doctor without prefs.json appearance must cite host storage');

            // Re-installing after an auto-heal failure clears autoheal-notify.state, and >600s live-PID lock is reclaimed.
            fs.writeFileSync(fakeAsar, stockBuf);
            const winLockDir = path.join(fakeUserData, 'custom-theme.lock');
            fs.mkdirSync(winLockDir, { recursive: true });
            const winStaleIso = new Date(Date.now() - 15 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
            fs.writeFileSync(
                path.join(winLockDir, 'owner.json'),
                JSON.stringify({ pid: process.pid, token: 'win-stale-live', createdAt: winStaleIso, entry: 'hung-win' })
            );
            r = spawnSync(psExe, psBase, { encoding: 'utf8', env: { ...winEnv, AG_LOCK_TIMEOUT_SEC: '1' } });
            assert.equal(r.status, 0, `Windows >600s stale lock must reclaim and install:\n${winOutput(r)}`);
            assert.ok(!fs.existsSync(winNotifyState), 'Windows install must clear autoheal-notify.state');

            // Die before the client is even located still ends with exactly one ERROR line.
            r = runPs([...psScript, '-AppPath', path.join(tmpDir, 'MissingAntigravityHeal'), '-NonInteractive', '-AutoHeal']);
            assert.equal(r.status, 1, `install.ps1 -AutoHeal with a missing client must exit 1:\n${winOutput(r)}`);
            // The sandbox has no Antigravity.exe, so the host version is always "unknown".
            assertAutoHealResults(log, ['OK host=unknown', 'HEALED host=unknown', 'ANCHOR_MISSING host=unknown', 'ERROR host=unknown']);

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
                    '</Task>'
                ].join('\r\n');
            const cases = [
                { xml: taskXml(`-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${enginePs1}" -AutoHeal`), expected: 'True' },
                {
                    xml: taskXml(
                        `-NoProfile -File &quot;${enginePs1.toUpperCase()}&quot; -AutoHeal -AppPath &quot;C:\\Apps\\Antigravity&quot;`
                    ),
                    expected: 'True'
                },
                { xml: taskXml(`-NoProfile -File "${enginePs1.replace(/\\/g, '/')}" -AutoHeal`), expected: 'True' },
                {
                    xml: taskXml(
                        '-NoProfile -File "C:\\Users\\Example User\\Downloads\\antigravity-theme-v0.2.5-windows\\install.ps1" -AutoHeal'
                    ),
                    expected: 'False'
                },
                { xml: taskXml(`-NoProfile -File "${enginePs1}.bak" -AutoHeal`), expected: 'False' },
                { xml: taskXml('-NoProfile -Command "Write-Host hi"'), expected: 'False' },
                { xml: 'ERROR: The system cannot find the file specified.', expected: 'False' },
                { xml: '', expected: 'False' }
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
                    ''
                ].join('\r\n'),
                'utf8'
            );
            const h = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8' });
            assert.equal(h.status, 0, `task XML harness failed:\n${h.stdout}\n${h.stderr}`);
            assert.deepEqual(
                h.stdout
                    .trim()
                    .split(/\r?\n/)
                    .map((s) => s.trim()),
                cases.map((c) => c.expected),
                'Test-AutoHealTaskTargetsEngine decisions'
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

            const env = { ...process.env, AG_USER_DATA_DIR: userData, AG_ENGINE_DIR: engineDir, AG_AUTOHEAL_RETRY_DELAY: '0' };
            const psBase = [
                '-NoProfile',
                '-ExecutionPolicy',
                'Bypass',
                '-File',
                path.join(ROOT, 'install.ps1'),
                '-AppPath',
                fakeApp,
                '-NonInteractive'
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
            const regRegion = ps1Text.match(/#region AutoHealTaskRegistration\r?\n([\s\S]*?)\r?\n#endregion AutoHealTaskRegistration/);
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
                    'Write-Output "WIN_TASK_REG_OK"'
                ].join('\r\n'),
                'utf8'
            );
            const r = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8' });
            assert.equal(r.status, 0, `Windows task registration harness failed:\n${r.stdout}\n${r.stderr}`);
            assert.ok(r.stdout.includes('WIN_TASK_REG_OK'));
        });

        test('Windows install.ps1 checks target write permissions before downloading during -Update (UPD-04)', () => {
            const lockText = fs.readFileSync(path.join(ROOT, 'lib', 'lock.ps1'), 'utf8');
            const updOpsText = fs.readFileSync(path.join(ROOT, 'lib', 'update-ops.ps1'), 'utf8');
            const region = lockText.match(/#region UpdatePermissionHelpers\r?\n([\s\S]*?)\r?\n#endregion UpdatePermissionHelpers/);
            assert.ok(region, 'lib/lock.ps1 must define self-contained UpdatePermissionHelpers region');
            const checkIdx = updOpsText.indexOf('Test-DirectoryWritable');
            const dlIdx = updOpsText.indexOf("'download'");
            assert.ok(
                checkIdx > -1 && dlIdx > -1 && checkIdx < dlIdx,
                'lib/update-ops.ps1 must run pre-download write check before updater download'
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
                    'Write-Output "WIN_PERM_OK"'
                ].join('\r\n'),
                'utf8'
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
                    createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n')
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
                    'Write-Output "WIN_REG_STRICT_OK"'
                ].join('\r\n'),
                'utf8'
            );
            const psExe = resolveWindowsPowerShellExe(true);
            const r = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], {
                encoding: 'utf8',
                env: { ...process.env, LOCALAPPDATA: fakeLocalAppData }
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
                createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n')
            );

            const silentCmd = path.join(probeDir, 'silent-node.cmd');
            fs.writeFileSync(silentCmd, '@echo off\r\nexit /b 0\r\n', 'utf8');

            const ps1Path = path.join(ROOT, 'install.ps1');
            const runtimePsText = fs.readFileSync(path.join(ROOT, 'lib', 'runtime.ps1'), 'utf8');
            const region = runtimePsText.match(/#region RuntimeProbeHelpers\r?\n([\s\S]*?)\r?\n#endregion RuntimeProbeHelpers/);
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
                    'Write-Output "WIN_PROBE_OK"'
                ].join('\r\n'),
                'utf8'
            );
            const hr = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', probeHarness], { encoding: 'utf8' });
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
                ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Path, '-AppPath', appDir, '-DisableAutoHeal', '-NonInteractive'],
                { encoding: 'utf8', env: noNodeEnv }
            );
            assert.equal(disRes.error, undefined, `Windows -DisableAutoHeal spawn error: ${disRes.error?.message}`);
            assert.equal(disRes.status, 0, `Windows -DisableAutoHeal without node failed:\n${disRes.stdout}\n${disRes.stderr}`);
            assert.ok(
                fs.existsSync(path.join(sandboxUserData, 'custom-theme', 'prefs.json')),
                'Windows -DisableAutoHeal probe test must write prefs.json inside sandboxUserData'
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
                '}'
            ].join('; ');
            const locker = spawn(lockPsExe, ['-NoProfile', '-Command', lockScript], {
                env: { ...process.env, AGT_LOCK_TARGET: targetPath },
                stdio: ['pipe', 'pipe', 'pipe']
            });
            await new Promise((resolve, reject) => {
                let out = '';
                let err = '';
                const timer = setTimeout(
                    () => reject(new Error(`Timed out waiting for Windows lock on ${targetPath}: out=${out} err=${err}`)),
                    10000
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
                    locker.once('close', resolve);
                    try {
                        locker.stdin.write('unlock\n');
                        locker.stdin.end();
                    } catch {
                        locker.kill();
                        resolve();
                    }
                    setTimeout(() => {
                        try {
                            locker.kill();
                        } catch {}
                        resolve();
                    }, 3000);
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
                    const baseArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Path, '-AppPath', appDir, '-NonInteractive'];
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
                            })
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
                    `locked app.asar failure must report no rollback needed:\n${lockOut}`
                );
                assert.equal(
                    sha256(fs.readFileSync(sbLock.asarPath)),
                    patchedSha,
                    'locked app.asar must remain untouched (not overwritten by backup)'
                );
                assert.ok(!fs.readdirSync(sbLock.resDir).some((n) => n.includes('.tmp')), 'failed replace must clean up temp files');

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
                    'existing app.asar.stock must stay untouched when backup write fails'
                );
                assert.ok(
                    !fs.readdirSync(path.dirname(sbBakLock.backupPath)).some((n) => n.includes('.tmp')),
                    'failed backup must clean up temp files'
                );
            }
        );

        await testAsync(
            'Windows Task 40: Format-CmdArg empty arg, UseOemEncoding, StrictMode (ps5/ps7), uninstall task-before-dir order under lock, and honest rollback failure reporting',
            async () => {
                const psExe = resolveWindowsPowerShellExe(true);
                const ps1Path = path.join(ROOT, 'install.ps1');
                const runtimePsText = fs.readFileSync(path.join(ROOT, 'lib', 'runtime.ps1'), 'utf8');
                const uninstOpsText = fs.readFileSync(path.join(ROOT, 'lib', 'install-ops.ps1'), 'utf8');
                const probeRegion = runtimePsText.match(/#region RuntimeProbeHelpers\r?\n([\s\S]*?)\r?\n#endregion RuntimeProbeHelpers/);
                assert.ok(probeRegion, 'lib/runtime.ps1 must keep RuntimeProbeHelpers region');
                const uninstRegion = uninstOpsText.match(/#region UninstallCleanup\r?\n([\s\S]*?)\r?\n#endregion UninstallCleanup/);
                assert.ok(uninstRegion, 'lib/install-ops.ps1 must keep UninstallCleanup region');

                const engines = [psExe];
                const pwshCheck = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], {
                    encoding: 'utf8'
                });
                if (pwshCheck.status === 0) engines.push('pwsh');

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
                            'Write-Output "TASK40_UNIT_OK"'
                        ].join('\r\n'),
                        'utf8'
                    );
                    const ur = spawnSync(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', unitPs1], { encoding: 'utf8' });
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
                const baseArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Path, '-AppPath', appDir, '-NonInteractive'];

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
                        })
                );
                assert.equal(
                    uninstRes.status,
                    0,
                    `Task 40 locked -Uninstall must warn cleanly instead of aborting:\n${uninstRes.stdout}\n${uninstRes.stderr}`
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
                        'process.exit(res.status ?? 1);'
                    ].join('\n'),
                    'utf8'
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
                        stdio: ['pipe', 'pipe', 'pipe']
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
                            AGT_LANG: 'en'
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
                                    '-NonInteractive'
                                ],
                                { env: rbEnv, stdio: ['ignore', 'pipe', 'pipe'] }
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
                        assert.doesNotMatch(rbOut, /LOCK_HELPER_FAILED/, `lock helper failed under ${exe} (${lockerErr}):\n${rbOut}`);
                        assert.doesNotMatch(
                            rbOut,
                            /rolled back to stock backup/i,
                            `must not claim rollback succeeded when backup restore fails under ${exe}:\n${rbOut}`
                        );
                        assert.match(
                            rbOut,
                            /auto-rollback failed/i,
                            `must explicitly report auto-rollback failure under ${exe}:\n${rbOut}`
                        );
                    } finally {
                        await new Promise((resolve) => {
                            locker.once('close', resolve);
                            try {
                                locker.stdin.write('unlock\n');
                                locker.stdin.end();
                            } catch {
                                locker.kill();
                                resolve();
                            }
                            setTimeout(() => {
                                try {
                                    locker.kill();
                                } catch {}
                                resolve();
                            }, 3000);
                        });
                        try {
                            fs.rmSync(reqFile, { force: true });
                        } catch {}
                        try {
                            fs.rmSync(readyFile, { force: true });
                        } catch {}
                    }
                }
            }
        );
    }

    if (process.platform === 'darwin' || process.platform === 'linux') {
        test('Unix install.sh probes runtime with AGT_NODE_OK + timeout, skips probes for non-engine modes, and parses updater --format env in one shot (INS-02, INS-07)', () => {
            const updater = require(UPDATER);
            assert.equal(typeof updater.formatEnvLines, 'function', 'updater must export formatEnvLines');
            const envText = updater.formatEnvLines({
                REPO: 'Django9944/antigravity-theme',
                HAS_UPDATE: true,
                SUMMARY_LINE: ['line 1', 'line\n2']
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
                createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n')
            );

            // Fake Antigravity binary ignores ELECTRON_RUN_AS_NODE and sleeps 60s
            const sleepBin = path.join(fakeMac, 'Antigravity');
            fs.writeFileSync(sleepBin, '#!/bin/sh\nsleep 60\n', { mode: 0o755 });
            // First node on PATH exits 0 without emitting AGT_NODE_OK
            fs.writeFileSync(path.join(badNodeDir, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
            // Second node on PATH wraps real Node.js
            fs.writeFileSync(path.join(realNodeDir, 'node'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });

            const probeEnv = {
                ...process.env,
                HOME: fakeHome,
                AG_USER_DATA_DIR: fakeUserData,
                AG_LAUNCHCTL_BIN: writeLaunchctlStub(path.join(probeBox, 'launchctl')).stubPath,
                AG_PROBE_TIMEOUT_SEC: '1',
                PATH: `${badNodeDir}:${realNodeDir}:/usr/bin:/bin`
            };

            const t0 = Date.now();
            const docRes = spawnSync('bash', [path.join(ROOT, 'install.sh'), '--doctor', '--app-path', fakeApp, '--non-interactive'], {
                encoding: 'utf8',
                env: probeEnv,
                timeout: 15000
            });
            const elapsedMs = Date.now() - t0;
            assert.equal(docRes.status, 0, `doctor failed:\n${docRes.stdout}\n${docRes.stderr}`);
            assert.ok(elapsedMs < 8000, `probe must time out quickly instead of sleeping 60s (took ${elapsedMs}ms)`);
            assert.match(docRes.stdout, /Runtime:\s+.*real-node\/node/, 'must skip silent fake node and fall back to real-node');

            // Non-engine mode (--disable-auto-heal) must not probe the sleeping binary even with a 60s timeout
            const noProbeEnv = {
                ...probeEnv,
                AG_PROBE_TIMEOUT_SEC: '60',
                PATH: `${badNodeDir}:/usr/bin:/bin`
            };
            const t1 = Date.now();
            const disRes = spawnSync(
                'bash',
                [path.join(ROOT, 'install.sh'), '--disable-auto-heal', '--app-path', fakeApp, '--non-interactive'],
                { encoding: 'utf8', env: noProbeEnv, timeout: 15000 }
            );
            const disElapsed = Date.now() - t1;
            assert.equal(disRes.status, 0, `disable-auto-heal failed:\n${disRes.stdout}\n${disRes.stderr}`);
            assert.ok(disElapsed < 3000, `non-engine mode must skip runtime probe (took ${disElapsed}ms)`);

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
            fs.writeFileSync(path.join(updPkg, 'manifest.json'), JSON.stringify({ ...manifestObj, version: 'v0.2.7' }, null, 2));
            fs.writeFileSync(path.join(updStage, 'manifest.json'), JSON.stringify({ ...manifestObj, version: 'v0.2.8' }, null, 2));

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
                    `} else { process.exit(1); }`
                ].join('\n'),
                'utf8'
            );

            // Count every node invocation (excluding the initial AGT_NODE_OK probe)
            const countFile = path.join(probeBox, 'node-calls.log');
            const countDir = path.join(probeBox, 'count-node');
            fs.mkdirSync(countDir, { recursive: true });
            fs.writeFileSync(
                path.join(countDir, 'node'),
                `#!/bin/sh\nif [ "\${1:-}" != "-e" ] || [ "\${2:-}" != "process.stdout.write('AGT_NODE_OK')" ]; then printf '%s\\n' "$*" >> "${countFile}"; fi\nexec "${process.execPath}" "$@"\n`,
                { mode: 0o755 }
            );
            const updRes = spawnSync('bash', [path.join(updPkg, 'install.sh'), '--update', '--app-path', fakeApp, '--non-interactive'], {
                encoding: 'utf8',
                env: { ...probeEnv, PATH: `${countDir}:/usr/bin:/bin` }
            });
            assert.equal(updRes.status, 0, `install.sh --update failed:\n${updRes.stdout}\n${updRes.stderr}`);
            const nodeCalls = fs.readFileSync(countFile, 'utf8').trim().split('\n').filter(Boolean);
            assert.equal(
                nodeCalls.length,
                4,
                `expected exactly 4 runtime calls (check, download, inspect, apply), got ${nodeCalls.length}:\n${nodeCalls.join('\n')}`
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
                JSON.stringify({ ...manifestObj, version: 'v0.3.0', hookVersion: 'v3' }, null, 2)
            );
            fs.writeFileSync(
                path.join(stageDir, 'manifest.json'),
                JSON.stringify({ ...manifestObj, version: 'v0.3.1', hookVersion: 'v3' }, null, 2)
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
                `} else { process.exit(1); }`
            ].join('\n');
            fs.writeFileSync(path.join(pkgCore, 'updater.js'), stubUpdater);
            fs.writeFileSync(path.join(stageCore, 'updater.js'), stubUpdater);

            const runEnv = {
                ...process.env,
                HOME: fakeHome,
                AG_USER_DATA_DIR: fakeUserData,
                AG_ENGINE_DIR: engineDir,
                AG_LAUNCHCTL_BIN: writeLaunchctlStub(path.join(box, 'launchctl')).stubPath,
                AG_LAUNCH_AGENTS_DIR: path.join(fakeHome, 'Library', 'LaunchAgents')
            };

            // A) Unwritable userThemeDir fails exit 3 BEFORE download runs
            fs.chmodSync(userThemeDir, 0o555);
            try {
                const blockedRes = spawnSync(
                    'bash',
                    [path.join(pkgDir, 'install.sh'), '--update', '--app-path', fakeApp, '--non-interactive'],
                    {
                        encoding: 'utf8',
                        env: runEnv
                    }
                );
                assert.equal(blockedRes.status, 3, `unwritable target must exit 3:\n${blockedRes.stdout}\n${blockedRes.stderr}`);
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
                        env: runEnv
                    }
                );
                assert.equal(hotRes.status, 0, `v3 hot update with read-only app bundle failed:\n${hotRes.stdout}\n${hotRes.stderr}`);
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
                AG_NO_NOTIFY: '1'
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
            assert.equal(sha256(fs.readFileSync(fakeAsar)), sha256(stockBuf), 'uninstalled ASAR must match stock byte-for-byte');
            const unixE2ETheme = path.join(fakeUserData, 'custom-theme');
            assert.ok(!fs.existsSync(path.join(unixE2ETheme, 'current.css')), 'current.css should be removed on uninstall');
            assert.ok(!fs.existsSync(path.join(unixE2ETheme, 'current.js')), 'current.js should be removed on uninstall');
            assert.ok(!fs.existsSync(path.join(unixE2ETheme, 'integrity.json')), 'integrity.json should be removed on uninstall');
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
                'lib/runtime.sh must guard empty ORIG_ARGS for macOS Bash 3.2'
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
                    0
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
            assert.ok(!fs.existsSync(path.join(sb.userThemeDir, 'current.css')), 'userData current.css cleanup must run');
            assert.ok(!fs.existsSync(path.join(sb.userThemeDir, 'current.js')), 'userData current.js cleanup must run');
            assert.ok(!fs.existsSync(path.join(sb.userThemeDir, 'integrity.json')), 'userData integrity.json cleanup must run');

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
                assert.ok(fs.existsSync(sb.userThemeDir), `${label}: no further cleanup after a refusal`);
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
                assert.equal(
                    sha256(fs.readFileSync(sb.fakeAsar)),
                    sha256(stockBuf),
                    'app.asar must be restored byte-identical to the stock backup'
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
                        'existing app.asar.stock must stay untouched on backup failure'
                    );
                    assert.ok(!fs.readdirSync(backupDir).some((n) => n.includes('.tmp')), 'failed backup must not leave .tmp files');
                }
            } finally {
                fs.chmodSync(backupDir, 0o755);
            }
        });

        test('install.sh distinguishes EPERM, EACCES, EROFS with exit code 3 and covers full EACCES sandbox path (INS-04)', () => {
            const lockShText = fs.readFileSync(path.join(ROOT, 'lib', 'lock.sh'), 'utf8');
            assert.ok(
                !lockShText.includes('请检查 SIP 或文件系统只读状态'),
                'lib/lock.sh must replace the old generic permission error prompt'
            );
            const region = lockShText.match(/#region WritePermissionHelpers\n([\s\S]*?)\n#endregion WritePermissionHelpers/);
            assert.ok(region, 'lib/lock.sh must keep the self-contained WritePermissionHelpers region');

            const helperPath = path.join(tmpDir, 'write-perm-helpers.sh');
            fs.writeFileSync(helperPath, `${region[1]}\n`, 'utf8');
            const i18nLoad = [
                `source ${shQuote(path.join(ROOT, 'i18n', 'en.sh'))}`,
                `source ${shQuote(path.join(ROOT, 'i18n', 'zh.sh'))}`,
                `source ${shQuote(path.join(ROOT, 'lib', 'i18n.sh'))}`,
                `source ${shQuote(helperPath)}`
            ].join('; ');

            const unitHarness = [
                i18nLoad,
                'e1="$(classify_write_error_code "mktemp: /Applications/Antigravity.app/Contents/Resources/.agt-write-probe.abc: Operation not permitted")"',
                'e2="$(classify_write_error_code "mktemp: /Applications/Antigravity.app/Contents/Resources/.agt-write-probe.abc: Permission denied")"',
                'e3="$(classify_write_error_code "mktemp: /Volumes/Antigravity/Antigravity.app/Contents/Resources/.agt-write-probe.abc: Read-only file system")"',
                '[ "$e1" = "EPERM" ] || { echo "expected EPERM got $e1" >&2; exit 91; }',
                '[ "$e2" = "EACCES" ] || { echo "expected EACCES got $e2" >&2; exit 92; }',
                '[ "$e3" = "EROFS" ] || { echo "expected EROFS got $e3" >&2; exit 93; }',
                'exit 0'
            ].join('\n');
            const classifyRes = spawnSync('bash', ['-c', unitHarness], { encoding: 'utf8' });
            assert.equal(classifyRes.status, 0, `classify_write_error_code harness failed:\n${output(classifyRes)}`);

            for (const [code, checks] of [
                ['EPERM', ['EPERM', '系统设置 → 隐私与安全性 → App 管理']],
                ['EROFS', ['EROFS', '只读卷', 'SIP']],
                ['EACCES', ['EACCES', 'sudo', '写权限']]
            ]) {
                const subRes = spawnSync(
                    'bash',
                    ['-c', `${i18nLoad}; die_permission ${code} "/Applications/Antigravity.app/Contents/Resources"`],
                    { encoding: 'utf8', env: { ...process.env, AGT_LANG: 'zh' } }
                );
                assert.equal(subRes.status, 3, `${code}: die_permission must exit 3 (got ${subRes.status}):\n${output(subRes)}`);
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
                        `EACCES sandbox must explain sudo/permissions:\n${txt}`
                    );
                    assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), stockSha, 'app.asar must remain untouched on EACCES');
                }
            } finally {
                fs.chmodSync(sb.fakeRes, 0o755);
            }
        });

        // HEAL-01..04 / CP-9: every path below is a sandbox; AG_LAUNCH_AGENTS_DIR + AG_LAUNCHCTL_BIN opt the
        // sandbox into agent handling against a launchctl stub, AG_ENGINE_DIR redirects the engine directory.
        const makeAutoHealSandbox = (name, asarBuf, { appParent = 'Applications', engineParent = 'Application Support' } = {}) => {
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
                AG_NO_NOTIFY: '1'
            };
            delete env.SUDO_UID;
            delete env.SUDO_USER;
            const run = (extraEnv, args) =>
                spawnSync('bash', [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive', ...args], {
                    encoding: 'utf8',
                    env: { ...env, ...extraEnv }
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
                runWith: (extraEnv, ...args) => run(extraEnv, args)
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
                (c, i) => i > bootout && c[0] === 'enable' && c[1] === `gui/${uid}/${LAUNCH_AGENT_HELPER_LABEL}`
            );
            const bootstrap = calls.findIndex(
                (c, i) => i > enable && c[0] === 'bootstrap' && c[1] === `gui/${uid}` && c[2] === sb.helperPlist
            );
            assert.ok(
                bootout >= 0 && enable > bootout && bootstrap > enable,
                `${label}: launchctl must run bootout -> enable -> bootstrap in gui/${uid}:\n${JSON.stringify(calls)}`
            );
            assert.ok(
                !calls.some((c) => c[0] === 'load' || c[0] === 'unload'),
                `${label}: deprecated launchctl load/unload must not be used`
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
                'autoheal-helper.plist must invoke Helper App executable directly'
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
                'the legacy agent must be booted out'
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
                `uninstall must boot out the helper agent:\n${JSON.stringify(uninstallCalls)}`
            );
            assert.ok(!uninstallCalls.some((c) => c[0] === 'load' || c[0] === 'unload'), 'uninstall must not use launchctl unload');
        });

        test('install.sh --enable-auto-heal XML-escapes helper plist, doctor reports ProgramArguments[0], and disable keeps Helper App (HEAL-03, HEAL-01)', () => {
            const sb = makeAutoHealSandbox('HealEscape', createSyntheticAsar(INS01_STOCK_UTILS), {
                appParent: 'Apps & <Test> Dir',
                engineParent: 'Support & <Engine> Dir'
            });
            let r = sb.run('--enable-auto-heal');
            assert.equal(r.status, 0, `install.sh --enable-auto-heal failed:\n${output(r)}`);
            assertEngineDir(sb.engineDir, 'install.sh');
            const raw = fs.readFileSync(sb.helperPlist, 'utf8');
            assert.ok(
                raw.includes('Apps &amp; &lt;Test&gt; Dir') && raw.includes('Support &amp; &lt;Engine&gt; Dir'),
                `plist values must be XML-escaped:\n${raw}`
            );
            assert.ok(!raw.includes('<Test>') && !raw.includes('<Engine>'), 'raw < must never reach the plist');
            const expectedHelperBin = helperExecutable(sb.helperApp);
            if (process.platform === 'darwin') {
                const lint = spawnSync('plutil', ['-lint', sb.helperPlist], { encoding: 'utf8' });
                assert.equal(lint.status, 0, `plutil -lint must accept the plist:\n${lint.stdout}${lint.stderr}`);
                const extract = (keyPath) => {
                    const res = spawnSync('plutil', ['-extract', keyPath, 'raw', '-o', '-', sb.helperPlist], { encoding: 'utf8' });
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
                `bootstrap must target gui/$SUDO_UID:\n${JSON.stringify(sudoCalls)}`
            );
            assert.ok(
                !sudoCalls.some((c) => c.some((arg) => arg === `gui/${uid}` || arg.startsWith(`gui/${uid}/`))),
                'no launchctl call may target the effective uid under sudo'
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
                'doctor may only run launchctl print'
            );
            const helperLine = r.stdout.match(/Helper Binary\s*:\s*(.*) \((exists|missing)\)/);
            assert.ok(helperLine, `doctor must print Helper Binary via ProgramArguments[0]:\n${r.stdout}`);
            assert.equal(helperLine[1], expectedHelperBin);
            assert.equal(helperLine[2], 'exists');
            assert.doesNotMatch(
                r.stdout,
                /<unreadable ProgramArguments>/,
                'autoheal-helper.plist must not report unreadable ProgramArguments'
            );
            assert.match(r.stdout, /Auto-Heal Mode\s*:\s*auto/, 'doctor must report Auto-Heal Mode : auto');
            assert.match(r.stdout, /Helper Exit\s*:\s*126/, 'doctor must parse "last exit code" for Helper Agent');
            for (let i = 3; i <= 7; i++) assert.ok(r.stdout.includes(`doctor-tail-line-${i}`), `doctor must print log line ${i}`);
            for (const i of [1, 2])
                assert.doesNotMatch(
                    r.stdout,
                    new RegExp(`doctor-tail-line-${i}(?!\\d)`),
                    `doctor must print only the last 5 log lines (saw line ${i})`
                );

            const callsBeforeDisable = sb.launchctlCalls().length;
            r = sb.run('--disable-auto-heal');
            assert.equal(r.status, 0, `install.sh --disable-auto-heal failed:\n${output(r)}`);
            assert.ok(!fs.existsSync(sb.helperPlist), 'disable must remove the helper plist');
            assert.ok(fs.existsSync(sb.helperApp), 'disable must preserve AntigravityThemeAutoHeal.app for TCC persistence');
            const disableCalls = sb.launchctlCalls().slice(callsBeforeDisable);
            assert.ok(
                disableCalls.some((c) => c[0] === 'bootout' && c[1] === `gui/${uid}/${LAUNCH_AGENT_HELPER_LABEL}`),
                `disable must boot out the helper agent:\n${JSON.stringify(disableCalls)}`
            );
            assert.ok(!disableCalls.some((c) => c[0] === 'load' || c[0] === 'unload'), 'disable must not use launchctl unload');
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
                `a missing anchor must be inspected 3 times:\n${output(r)}`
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
            assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(anchorlessBuf), 'auto-heal must never write an anchor-less app.asar');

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
                'install must default to notify mode without creating Helper App or LaunchAgents'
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
            assert.equal(runPatcher(['inspect', sb.fakeAsar]).stdout.trim(), currentState, 'auto-heal must re-inject the hook');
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
                assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(stockBuf), 'PERMISSION_DENIED must leave app.asar untouched');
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
            assert.equal(sha256(fs.readFileSync(sb.fakeAsar)), sha256(stockBuf), 'a failed heal must leave app.asar untouched');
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
                'agents must not be pointed at an engine that was not synced'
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
                            }
                        }
                    },
                    electron_1: {
                        app: { getPath: () => sb.userData, getVersion: () => sb.host },
                        dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) }
                    }
                };
                vm.runInNewContext(patcher.buildHookBlock(manifest, hookBody, 'exact'), sandbox);
                listeners['dom-ready']();
                return executed[0] || '';
            };
            assert.ok(
                runHookOnce().startsWith(
                    `window.__antigravityThemeAutoHealAlert={"code":"ANCHOR_MISSING","host":${JSON.stringify(sb.host)}};\n`
                ),
                'Hook v4 must consume state file written by install.sh --auto-heal'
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
                JSON.stringify({ pid: process.pid, token: 'stale-live-pid', createdAt: staleIso, entry: 'hung-install' })
            );
            const reclaimInstall = sb.runWith({ AG_LOCK_TIMEOUT_SEC: '1' }, '--install');
            assert.equal(reclaimInstall.status, 0, `stale >600s lock must be reclaimed:\n${output(reclaimInstall)}`);
            assert.match(fs.readFileSync(path.join(sb.userData, 'custom-theme-runtime.log'), 'utf8'), /event=lock\.stale\.reclaimed/);

            // 5. Hot --update reloads updated lib/engine-files.sh and new version before syncing ENGINE_DIR
            const updBox = fs.mkdtempSync(path.join(tmpDir, 'opt26-upd-'));
            const updPkg = path.join(updBox, 'pkg');
            const updStage = path.join(updBox, 'stage');
            copyInstallerSandboxBundle(updPkg, 'install.sh');
            copyInstallerSandboxBundle(updStage, 'install.sh');
            fs.writeFileSync(path.join(updPkg, 'manifest.json'), JSON.stringify({ ...manifest, version: 'v0.5.9' }, null, 2));
            fs.writeFileSync(path.join(updStage, 'manifest.json'), JSON.stringify({ ...manifest, version: 'v0.5.10' }, null, 2));
            fs.writeFileSync(path.join(updStage, 'lib', 'hot-added-mod.sh'), '#!/usr/bin/env bash\n# hot module\n', { mode: 0o755 });
            const origEngineFilesSh = fs.readFileSync(path.join(updStage, 'lib', 'engine-files.sh'), 'utf8');
            const updatedEngineFilesSh = origEngineFilesSh.replace(
                /engine_sync_files_list\(\) \{\n\s*cat <<'EOF'\n/,
                "engine_sync_files_list() {\n    cat <<'EOF'\nlib/hot-added-mod.sh\n"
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
                    `} else { process.exit(1); }`
                ].join('\n'),
                'utf8'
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
                        LC_ALL: 'C'
                    }
                }
            );
            assert.equal(hotUpdRes.status, 0, `hot --update failed:\n${output(hotUpdRes)}`);
            assert.equal(fs.readFileSync(path.join(sb.engineDir, '.antigravity-theme-engine'), 'utf8').trim(), 'v0.5.10');
            assert.ok(fs.existsSync(path.join(sb.engineDir, 'lib', 'hot-added-mod.sh')), 'ENGINE_DIR must receive newly added module');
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
        assert.equal(parsed.hookVersion, 'v4');

        const second = syncManifestHostVersion(testManifest, '2.99.1');
        assert.equal(second.updated, false);
        assert.throws(() => syncManifestHostVersion(testManifest, 'invalid'), /Invalid host version/);

        assert.equal(bumpPatchVersion('0.2.0'), '0.2.1');
        assert.equal(bumpPatchVersion('0.2.9'), '0.2.10');
        assert.throws(() => bumpPatchVersion('bad'), /Invalid SemVer/);

        assert.equal(isReleasableCommit('fix(runtime): polish popup shadow', ['dist/runtime/current.css']), true);
        assert.equal(isReleasableCommit('chore(host): sync verifiedHostVersion to 2.35.2', ['manifest.json']), true);
        assert.equal(isReleasableCommit('fix(core): guard installer update', ['core/updater.js']), true);
        assert.equal(isReleasableCommit('refactor(src): internal helper only', ['src/runtime/styles/host-surfaces.css']), false);
        assert.equal(isReleasableCommit('chore(scripts): update helper', ['scripts/pack-release.ts']), false);
        assert.equal(isReleasableCommit('docs(preview): tweak preview UI', ['preview/app.js']), false);
        assert.equal(
            isReleasableCommit('chore(deps): devDependency only', ['package.json'], {
                packageJsonDiff: {
                    before: '{"exports":{},"files":["dist"],"dependencies":{},"devDependencies":{"a":"1"}}',
                    after: '{"exports":{},"files":["dist"],"dependencies":{},"devDependencies":{"a":"2"}}'
                }
            }),
            false
        );
        assert.equal(
            isReleasableCommit('feat(pkg): expose new export', ['package.json'], {
                packageJsonDiff: {
                    before: '{"exports":{},"files":["dist"],"dependencies":{}}',
                    after: '{"exports":{"./x":"./dist/x"},"files":["dist"],"dependencies":{}}'
                }
            }),
            true
        );
        assert.equal(isReleasableCommit('chore(release): release v0.2.1', ['package.json']), false);
        assert.equal(isReleasableCommit('docs: typo fix [skip release]', ['dist/runtime/current.js']), false);
        assert.equal(isReleasableCommit('ci: update workflow schedule', ['.github/workflows/ci.yml']), false);
        assert.equal(isReleasableCommit('chore(upstream): sync baseline', ['.upstream-baseline.json']), false);

        const md = createPatchChangesetContent('@django9944/antigravity-theme', [
            { shortSha: 'abc1234', subject: 'fix(runtime): improve popup blur <!-- RELEASE_HISTORY:END -->' }
        ]);
        assert.ok(md.includes('"@django9944/antigravity-theme": patch'));
        assert.ok(md.includes('fix(runtime): improve popup blur (`abc1234`)'));
        assert.ok(!md.includes('<!--') && !md.includes('RELEASE_HISTORY:END'));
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
            const pyInj = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', stockPath, pyPatched], { encoding: 'utf8' });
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
                'Python fallback HOOK_BLOCK must match core/asar-patcher.js byte-for-byte'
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
                Buffer.from('-end')
            ]);
            fs.writeFileSync(path.join(fwDir, 'Electron Framework'), wire);
            fs.writeFileSync(
                path.join(appDir, 'Contents', 'Info.plist'),
                `<?xml version="1.0"?><plist><dict><key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict><key>algorithm</key><string>SHA256</string><key>hash</key><string>${stockHeaderSha}</string></dict></dict></dict></plist>`,
                'utf8'
            );

            const pyDoc = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'doctor', blockedAsar], { encoding: 'utf8' });
            assert.equal(pyDoc.status, 2, 'Python fallback doctor must exit 2 when Fuse is enabled');
            assert.ok(pyDoc.stdout.includes('Enabled (BLOCKED)'), pyDoc.stdout);

            const pyRefused = spawnSync(
                'python3',
                [PY_PATCHER, MANIFEST_PATH, 'inject', blockedAsar, path.join(tmpDir, 'b3-refused.asar')],
                { encoding: 'utf8' }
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
                `});`
            ].join('\n'),
            'utf8'
        );

        const runWithPreload = (args) =>
            spawnSync(process.execPath, ['-r', preloadPath, PATCHER, ...args], {
                encoding: 'utf8',
                env: { ...process.env, ELECTRON_NO_ASAR: '1', AGT_FSYNC_LOG: logPath }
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

        // Exhausted redirects, timeout, and non-2xx responses
        const loopMock = makeMockRequest({
            'https://github.com/r1': { statusCode: 302, headers: { location: 'https://github.com/r2' } },
            'https://github.com/r2': { statusCode: 302, headers: { location: 'https://github.com/r1' } }
        });
        await assert.rejects(() => updater.httpGetBuffer('https://github.com/r1', 1, 5000, 1024, loopMock), /重定向/);

        const notFoundMock = makeMockRequest({
            'https://github.com/missing': { statusCode: 404, chunks: [] }
        });
        await assert.rejects(() => updater.httpGetBuffer('https://github.com/missing', 5, 5000, 1024, notFoundMock), /HTTP 404/);

        const timeoutMock = (_targetUrl, _opts, _onResponse) => {
            const req = new EventEmitter();
            req.destroy = (err) => {
                if (err) queueMicrotask(() => req.emit('error', err));
            };
            queueMicrotask(() => req.emit('timeout'));
            return req;
        };
        await assert.rejects(() => updater.httpGetBuffer('https://github.com/slow', 5, 50, 1024, timeoutMock), /超时/);
    });

    await testAsync(
        'core/updater.js enforces Ed25519 signature, exact asset names, manifest schema, allowlists, and fail-closed cleanup',
        async () => {
            const updater = require(UPDATER);

            const buildStoreZip = (entries) => {
                const crcTable = (() => {
                    const tbl = new Uint32Array(256);
                    for (let n = 0; n < 256; n++) {
                        let c = n;
                        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
                        tbl[n] = c >>> 0;
                    }
                    return tbl;
                })();
                const crc32 = (buf) => {
                    let c = 0xffffffff;
                    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
                    return (c ^ 0xffffffff) >>> 0;
                };
                const localParts = [];
                const centralParts = [];
                let offset = 0;
                for (const entry of entries) {
                    const nameBuf = Buffer.from(entry.name, 'utf8');
                    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '', 'utf8');
                    const crc = crc32(dataBuf);
                    const extAttr = entry.externalAttributes ?? 0o100644 << 16;

                    const local = Buffer.alloc(30 + nameBuf.length);
                    local.writeUInt32LE(0x04034b50, 0);
                    local.writeUInt16LE(20, 4);
                    local.writeUInt16LE(0x0800, 6);
                    local.writeUInt16LE(0, 8);
                    local.writeUInt32LE(crc, 14);
                    local.writeUInt32LE(dataBuf.length, 18);
                    local.writeUInt32LE(dataBuf.length, 22);
                    local.writeUInt16LE(nameBuf.length, 26);
                    nameBuf.copy(local, 30);
                    localParts.push(local, dataBuf);

                    const central = Buffer.alloc(46 + nameBuf.length);
                    central.writeUInt32LE(0x02014b50, 0);
                    central.writeUInt16LE(0x031e, 4);
                    central.writeUInt16LE(20, 6);
                    central.writeUInt16LE(0x0800, 8);
                    central.writeUInt16LE(0, 10);
                    central.writeUInt32LE(crc, 16);
                    central.writeUInt32LE(dataBuf.length, 20);
                    central.writeUInt32LE(dataBuf.length, 24);
                    central.writeUInt16LE(nameBuf.length, 28);
                    central.writeUInt32LE(extAttr >>> 0, 38);
                    central.writeUInt32LE(offset >>> 0, 42);
                    nameBuf.copy(central, 46);
                    centralParts.push(central);

                    offset += local.length + dataBuf.length;
                }
                const cdBuf = Buffer.concat(centralParts);
                const eocd = Buffer.alloc(22);
                eocd.writeUInt32LE(0x06054b50, 0);
                eocd.writeUInt16LE(entries.length, 8);
                eocd.writeUInt16LE(entries.length, 10);
                eocd.writeUInt32LE(cdBuf.length, 12);
                eocd.writeUInt32LE(offset >>> 0, 16);
                return Buffer.concat([...localParts, cdBuf, eocd]);
            };

            const makeMockRequest = (routes) => (targetUrl, _opts, onResponse) => {
                const req = new EventEmitter();
                req.destroy = (err) => {
                    if (err) queueMicrotask(() => req.emit('error', err));
                };
                queueMicrotask(() => {
                    const handler = routes[targetUrl];
                    if (!handler) {
                        const res = new EventEmitter();
                        res.statusCode = 404;
                        res.headers = {};
                        res.resume = () => {};
                        onResponse(res);
                        return;
                    }
                    const res = new EventEmitter();
                    res.statusCode = handler.statusCode ?? 200;
                    res.headers = handler.headers || {};
                    res.resume = () => {};
                    onResponse(res);
                    if (handler.body !== undefined) {
                        res.emit('data', Buffer.isBuffer(handler.body) ? handler.body : Buffer.from(handler.body));
                        res.emit('end');
                    }
                });
                return req;
            };

            const kpPrimary = crypto.generateKeyPairSync('ed25519');
            const kpBackup = crypto.generateKeyPairSync('ed25519');
            const kpRogue = crypto.generateKeyPairSync('ed25519');
            const spkiBase64 = (kp) => kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
            const signBytes = (kp, buf) => `${crypto.sign(null, buf, kp.privateKey).toString('base64')}\n`;

            const localManifest = {
                repo: 'Django9944/antigravity-theme',
                version: 'v0.2.7',
                hookVersion: 'v2',
                payloadDir: 'dist/runtime',
                payloads: ['current.css', 'current.js'],
                releaseSigningKeys: [
                    { id: 'key-1', algorithm: 'ed25519', publicKey: spkiBase64(kpPrimary) },
                    { id: 'key-2', algorithm: 'ed25519', publicKey: spkiBase64(kpBackup) }
                ]
            };

            // 1) Exact asset selection: rejects universal/wrong-platform/arbitrary ZIPs
            assert.equal(
                updater.selectReleaseAsset(
                    [
                        { name: 'antigravity-theme-v0.2.8.zip', browser_download_url: 'https://github.com/a.zip' },
                        { name: 'antigravity-theme-v0.2.8-universal.zip', browser_download_url: 'https://github.com/u.zip' },
                        { name: 'antigravity-theme-v0.2.8-windows.zip', browser_download_url: 'https://github.com/w.zip' }
                    ],
                    'v0.2.8',
                    'macos'
                ),
                null
            );
            assert.equal(
                updater.selectReleaseAsset(
                    [
                        { name: 'antigravity-theme-v0.2.8-macos.zip', browser_download_url: 'https://github.com/m.zip' },
                        { name: 'antigravity-theme-v0.2.8-windows.zip', browser_download_url: 'https://github.com/w.zip' }
                    ],
                    'v0.2.8',
                    'macos'
                )?.name,
                'antigravity-theme-v0.2.8-macos.zip'
            );

            const goodZipEntries = (manifestOverride = null) => [
                {
                    name: 'manifest.json',
                    data: JSON.stringify(
                        manifestOverride ?? {
                            version: 'v0.2.8',
                            hookVersion: 'v2',
                            payloadDir: 'dist/runtime',
                            payloads: ['current.css', 'current.js']
                        }
                    )
                },
                { name: 'dist/runtime/current.css', data: '/* v0.2.8 css */' },
                { name: 'dist/runtime/current.js', data: '/* v0.2.8 js */' },
                { name: 'install.sh', data: '#!/usr/bin/env bash\n' }
            ];

            const makeSignedReleaseRoutes = ({
                tag = 'v0.2.8',
                zipName = 'antigravity-theme-v0.2.8-macos.zip',
                zipBuf = buildStoreZip(goodZipEntries()),
                sumsBuf = null,
                sigText = null,
                includeSig = true,
                includeSums = true,
                signingKey = kpPrimary,
                extraAssets = []
            } = {}) => {
                const actualSums = sumsBuf ?? Buffer.from(`${sha256(zipBuf)}  ${zipName}\n`, 'utf8');
                const actualSig = sigText ?? signBytes(signingKey, actualSums);
                const zipUrl = `https://github.com/Django9944/antigravity-theme/releases/download/${tag}/${zipName}`;
                const sumsUrl = `https://github.com/Django9944/antigravity-theme/releases/download/${tag}/SHA256SUMS.txt`;
                const sigUrl = `https://github.com/Django9944/antigravity-theme/releases/download/${tag}/SHA256SUMS.txt.sig`;
                const assets = [{ name: zipName, browser_download_url: zipUrl }, ...extraAssets];
                if (includeSums) assets.push({ name: 'SHA256SUMS.txt', browser_download_url: sumsUrl });
                if (includeSig) assets.push({ name: 'SHA256SUMS.txt.sig', browser_download_url: sigUrl });
                return {
                    'https://api.github.com/repos/Django9944/antigravity-theme/releases/latest': {
                        body: JSON.stringify({
                            tag_name: tag,
                            published_at: '2026-12-01T00:00:00Z',
                            html_url: `https://github.com/Django9944/antigravity-theme/releases/tag/${tag}`,
                            body: 'Release notes',
                            assets
                        })
                    },
                    [zipUrl]: { body: zipBuf },
                    [sumsUrl]: { body: actualSums },
                    [sigUrl]: { body: actualSig }
                };
            };

            // 2) fetchLatestRelease exported and works with injected requestFn
            const fetched = await updater.fetchLatestRelease(
                'Django9944/antigravity-theme',
                'macos',
                makeMockRequest(makeSignedReleaseRoutes())
            );
            assert.equal(fetched.assetName, 'antigravity-theme-v0.2.8-macos.zip');
            assert.ok(fetched.signatureUrl?.endsWith('/SHA256SUMS.txt.sig'));

            // 3) Missing signature, tampered SHA256SUMS, bad signature, rogue key, missing local keys -> zero files written
            const failBeforeWriteCases = [
                ['missing signature', makeSignedReleaseRoutes({ includeSig: false }), localManifest],
                ['tampered signature', makeSignedReleaseRoutes({ sigText: `${Buffer.alloc(64, 7).toString('base64')}\n` }), localManifest],
                [
                    '1-byte tampered SHA256SUMS',
                    (() => {
                        const zipBuf = buildStoreZip(goodZipEntries());
                        const rawSums = Buffer.from(`${sha256(zipBuf)}  antigravity-theme-v0.2.8-macos.zip\n`, 'utf8');
                        const sig = signBytes(kpPrimary, rawSums);
                        const tampered = Buffer.concat([rawSums, Buffer.from(' ')]);
                        return makeSignedReleaseRoutes({ zipBuf, sumsBuf: tampered, sigText: sig });
                    })(),
                    localManifest
                ],
                ['rogue signing key', makeSignedReleaseRoutes({ signingKey: kpRogue }), localManifest],
                ['empty local releaseSigningKeys', makeSignedReleaseRoutes(), { ...localManifest, releaseSigningKeys: [] }]
            ];
            for (const [label, routes, manifestCfg] of failBeforeWriteCases) {
                const wd = path.join(tmpDir, `upd-fail-${label.replace(/[^a-z0-9]/gi, '-')}`);
                fs.mkdirSync(wd, { recursive: true });
                await assert.rejects(
                    () =>
                        updater.downloadRelease({
                            workDir: wd,
                            manifest: manifestCfg,
                            platform: 'macos',
                            requestFn: makeMockRequest(routes)
                        }),
                    (err) => err && err.exitCode === 4,
                    label
                );
                assert.deepEqual(fs.readdirSync(wd), [], `no files may be written on ${label}`);
            }

            // 4) Valid signature, mismatched ZIP checksum -> fails closed AND deletes downloaded ZIP
            {
                const wd = path.join(tmpDir, 'upd-bad-zip-sha');
                fs.mkdirSync(wd, { recursive: true });
                const fakeSums = Buffer.from(`${'0'.repeat(64)}  antigravity-theme-v0.2.8-macos.zip\n`, 'utf8');
                const routes = makeSignedReleaseRoutes({ sumsBuf: fakeSums, signingKey: kpPrimary });
                await assert.rejects(
                    () =>
                        updater.downloadRelease({
                            workDir: wd,
                            manifest: localManifest,
                            platform: 'macos',
                            requestFn: makeMockRequest(routes)
                        }),
                    (err) => err && err.exitCode === 4
                );
                assert.deepEqual(fs.readdirSync(wd), [], 'failed download must delete ZIP from workDir');
            }

            // 5) Missing platform asset (only windows/universal exists) -> fails closed
            {
                const wd = path.join(tmpDir, 'upd-wrong-plat');
                fs.mkdirSync(wd, { recursive: true });
                const routes = makeSignedReleaseRoutes({ zipName: 'antigravity-theme-v0.2.8-windows.zip' });
                await assert.rejects(
                    () =>
                        updater.downloadRelease({
                            workDir: wd,
                            manifest: localManifest,
                            platform: 'macos',
                            requestFn: makeMockRequest(routes)
                        }),
                    (err) => err && err.exitCode === 4
                );
                assert.deepEqual(fs.readdirSync(wd), []);
            }

            // 6) Hostile ZIPs (../ traversal & symlink) and hostile manifests / extra files -> reject & clean up
            const hostileArchiveCases = [
                ['zip path traversal', buildStoreZip([...goodZipEntries(), { name: '../escape.txt', data: 'pwn' }])],
                [
                    'zip symlink entry',
                    buildStoreZip([...goodZipEntries(), { name: 'leak.txt', data: '/etc/passwd', externalAttributes: 0o120777 << 16 }])
                ],
                ['missing manifest', buildStoreZip([{ name: 'dist/runtime/current.css', data: 'x' }])],
                [
                    'version type error',
                    buildStoreZip(
                        goodZipEntries({ version: 123, hookVersion: 'v2', payloadDir: 'dist/runtime', payloads: ['current.css'] })
                    )
                ],
                [
                    'version tag mismatch',
                    buildStoreZip(
                        goodZipEntries({ version: 'v9.9.9', hookVersion: 'v2', payloadDir: 'dist/runtime', payloads: ['current.css'] })
                    )
                ],
                [
                    'invalid hookVersion',
                    buildStoreZip(
                        goodZipEntries({ version: 'v0.2.8', hookVersion: 'bad', payloadDir: 'dist/runtime', payloads: ['current.css'] })
                    )
                ],
                [
                    'evil payloadDir traversal',
                    buildStoreZip(
                        goodZipEntries({ version: 'v0.2.8', hookVersion: 'v2', payloadDir: '../outside', payloads: ['current.css'] })
                    )
                ],
                [
                    'evil payloadDir absolute',
                    buildStoreZip(goodZipEntries({ version: 'v0.2.8', hookVersion: 'v2', payloadDir: '/tmp', payloads: ['current.css'] }))
                ],
                [
                    'evil payloads entry',
                    buildStoreZip(
                        goodZipEntries({ version: 'v0.2.8', hookVersion: 'v2', payloadDir: 'dist/runtime', payloads: ['../evil.js'] })
                    )
                ],
                [
                    'unauthorized payload file',
                    buildStoreZip(
                        goodZipEntries({ version: 'v0.2.8', hookVersion: 'v2', payloadDir: 'dist/runtime', payloads: ['evil.js'] })
                    )
                ],
                [
                    'non-array payloads',
                    buildStoreZip(
                        goodZipEntries({ version: 'v0.2.8', hookVersion: 'v2', payloadDir: 'dist/runtime', payloads: 'current.css' })
                    )
                ],
                ['file outside platform allowlist', buildStoreZip([...goodZipEntries(), { name: 'extra.sh', data: 'echo rogue' }])]
            ];
            for (const [label, zipBuf] of hostileArchiveCases) {
                const wd = path.join(tmpDir, `upd-hostile-${label.replace(/[^a-z0-9]/gi, '-')}`);
                fs.mkdirSync(wd, { recursive: true });
                const routes = makeSignedReleaseRoutes({ zipBuf });
                await assert.rejects(
                    () =>
                        updater.downloadRelease({
                            workDir: wd,
                            manifest: localManifest,
                            platform: 'macos',
                            requestFn: makeMockRequest(routes)
                        }),
                    (err) => err && (err.exitCode === 4 || /unsafe|符号链接|越界|\.\./i.test(err.message)),
                    label
                );
                assert.deepEqual(fs.readdirSync(wd), [], `hostile archive (${label}) must clean up workDir`);
            }

            // 7) Key rotation & end-to-end downloadRelease + applyUpdate succeeds with 2nd key
            {
                const wd = path.join(tmpDir, 'upd-e2e-ok');
                fs.mkdirSync(wd, { recursive: true });
                const routes = makeSignedReleaseRoutes({ signingKey: kpBackup });
                const dl = await updater.downloadRelease({
                    workDir: wd,
                    manifest: localManifest,
                    platform: 'macos',
                    requestFn: makeMockRequest(routes)
                });
                assert.equal(dl.signatureVerified, true);
                assert.equal(dl.signingKeyId, 'key-2');
                assert.equal(dl.checksumVerified, true);
                assert.equal(dl.newVersion, 'v0.2.8');

                const repoDst = path.join(tmpDir, 'upd-e2e-repo');
                const themeDst = path.join(tmpDir, 'upd-e2e-theme');
                updater.applyUpdate(dl.stagingDir, repoDst, [themeDst], { platform: 'macos' });
                assert.equal(fs.readFileSync(path.join(themeDst, 'current.css'), 'utf8'), '/* v0.2.8 css */');
                assert.equal(fs.readFileSync(path.join(themeDst, 'current.js'), 'utf8'), '/* v0.2.8 js */');

                // Tampering staging with an unlisted file before applyUpdate must fail and not touch target
                fs.writeFileSync(path.join(dl.stagingDir, 'sneaky.txt'), 'nope');
                const untouchedTheme = path.join(tmpDir, 'upd-untouched-theme');
                fs.mkdirSync(untouchedTheme, { recursive: true });
                fs.writeFileSync(path.join(untouchedTheme, 'current.css'), 'keep-me');
                assert.throws(
                    () =>
                        updater.applyUpdate(dl.stagingDir, path.join(tmpDir, 'upd-untouched-repo'), [untouchedTheme], {
                            platform: 'macos'
                        }),
                    (err) => err && err.exitCode === 4
                );
                assert.equal(fs.readFileSync(path.join(untouchedTheme, 'current.css'), 'utf8'), 'keep-me');
            }
            // 8) AC-05.9 (T-05-00a): Transitional allowlist permits 0.3.5/0.4.0 -> 0.5.0 self-update end-to-end
            {
                const transitionalEntries = (plat) => [
                    {
                        name: 'manifest.json',
                        data: JSON.stringify({
                            version: 'v0.5.0',
                            hookVersion: 'v4',
                            payloadDir: 'dist/runtime',
                            payloads: ['current.css', 'current.js']
                        })
                    },
                    { name: 'engine-files.json', data: '{"schema":1}\n' },
                    { name: 'dist/runtime/current.css', data: '/* v0.5.0 css */' },
                    { name: 'dist/runtime/current.js', data: '/* v0.5.0 js */' },
                    ...(plat === 'macos'
                        ? [
                              { name: 'install.sh', data: '#!/usr/bin/env bash\n' },
                              { name: 'lib/paths.sh', data: '#!/usr/bin/env bash\n' },
                              { name: 'i18n/en.sh', data: '#!/usr/bin/env bash\n' },
                              { name: 'i18n/zh.sh', data: '#!/usr/bin/env bash\n' }
                          ]
                        : [
                              { name: 'install.ps1', data: 'Write-Output "ok"\n' },
                              { name: 'lib/paths.ps1', data: '$ErrorActionPreference = "Stop"\n' },
                              { name: 'i18n/en.ps1', data: '$MsgOk = "ok"\n' },
                              { name: 'i18n/zh.ps1', data: '$MsgOk = "正常"\n' }
                          ])
                ];

                for (const plat of ['macos', 'windows']) {
                    const wd = path.join(tmpDir, `upd-transitional-${plat}`);
                    fs.mkdirSync(wd, { recursive: true });
                    const routes = makeSignedReleaseRoutes({
                        tag: 'v0.5.0',
                        zipName: `antigravity-theme-v0.5.0-${plat}.zip`,
                        zipBuf: buildStoreZip(transitionalEntries(plat)),
                        signingKey: kpPrimary
                    });
                    const dl = await updater.downloadRelease({
                        workDir: wd,
                        manifest: localManifest,
                        platform: plat,
                        requestFn: makeMockRequest(routes)
                    });
                    assert.equal(dl.newVersion, 'v0.5.0');
                    assert.equal(dl.signatureVerified, true);

                    const repoDst = path.join(tmpDir, `upd-trans-repo-${plat}`);
                    const themeDst = path.join(tmpDir, `upd-trans-theme-${plat}`);
                    updater.applyUpdate(dl.stagingDir, repoDst, [themeDst], { platform: plat });
                    assert.equal(fs.readFileSync(path.join(repoDst, 'engine-files.json'), 'utf8'), '{"schema":1}\n');
                    const ext = plat === 'macos' ? 'sh' : 'ps1';
                    assert.ok(fs.existsSync(path.join(repoDst, 'lib', `paths.${ext}`)));
                    assert.ok(fs.existsSync(path.join(repoDst, 'i18n', `en.${ext}`)));
                    assert.ok(fs.existsSync(path.join(repoDst, 'i18n', `zh.${ext}`)));

                    const copyDst = path.join(tmpDir, `upd-trans-copy-${plat}`);
                    const platformConst = plat === 'macos' ? updater.MACOS_DESKTOP_FILES : updater.WINDOWS_DESKTOP_FILES;
                    updater.copyDirContents(dl.stagingDir, copyDst, platformConst);
                    assert.ok(fs.existsSync(path.join(copyDst, 'engine-files.json')));
                    assert.ok(fs.existsSync(path.join(copyDst, 'lib', `paths.${ext}`)));
                    assert.ok(fs.existsSync(path.join(copyDst, 'i18n', `zh.${ext}`)));
                    if (plat === 'macos' && process.platform !== 'win32') {
                        assert.notEqual(fs.statSync(path.join(repoDst, 'lib', 'paths.sh')).mode & 0o111, 0);
                    }

                    // TS-20 full 0.3.5 / 0.4.0 -> 0.5.0 simulation with all derived files from engine-files.json
                    const fullEntries = platformConst.map((rel) => {
                        if (rel === 'manifest.json') {
                            return {
                                name: rel,
                                data: JSON.stringify({
                                    version: 'v0.5.0',
                                    hookVersion: INS01_MANIFEST.hookVersion,
                                    payloadDir: 'dist/runtime',
                                    payloads: ['current.css', 'current.js']
                                })
                            };
                        }
                        return { name: rel, data: fs.readFileSync(path.join(ROOT, ...rel.split('/'))) };
                    });
                    const fullWd = path.join(tmpDir, `ts20-full-${plat}`);
                    fs.mkdirSync(fullWd, { recursive: true });
                    const fullRoutes = makeSignedReleaseRoutes({
                        tag: 'v0.5.0',
                        zipName: `antigravity-theme-v0.5.0-${plat}.zip`,
                        zipBuf: buildStoreZip(fullEntries),
                        signingKey: kpPrimary
                    });
                    const fullDl = await updater.downloadRelease({
                        workDir: fullWd,
                        manifest: { ...localManifest, version: 'v0.3.5', hookVersion: 'v3' },
                        platform: plat,
                        requestFn: makeMockRequest(fullRoutes)
                    });
                    assert.equal(fullDl.newVersion, 'v0.5.0');
                    const fullRepoDst = path.join(tmpDir, `ts20-full-repo-${plat}`);
                    const fullThemeDst = path.join(tmpDir, `ts20-full-theme-${plat}`);
                    updater.applyUpdate(fullDl.stagingDir, fullRepoDst, [fullThemeDst], { platform: plat });
                    assert.ok(fs.existsSync(path.join(fullRepoDst, 'lib', `install-ops.${ext}`)));
                    assert.ok(fs.existsSync(path.join(fullRepoDst, 'i18n', `zh.${ext}`)));

                    // Cross-platform or nested paths must still be rejected by all three checkpoints
                    const badRel = plat === 'macos' ? 'lib/win-only.ps1' : 'lib/mac-only.sh';
                    const badFile = path.join(dl.stagingDir, ...badRel.split('/'));
                    fs.writeFileSync(badFile, 'bad', 'utf8');
                    assert.throws(
                        () => updater.assertStagingAllowlist(dl.stagingDir, plat),
                        (err) => err && err.exitCode === 4
                    );
                    assert.throws(
                        () =>
                            updater.applyUpdate(dl.stagingDir, path.join(tmpDir, `upd-trans-bad-repo-${plat}`), [], {
                                platform: plat
                            }),
                        (err) => err && err.exitCode === 4
                    );
                    assert.throws(
                        () => updater.copyDirContents(dl.stagingDir, path.join(tmpDir, `upd-trans-bad-copy-${plat}`), platformConst),
                        (err) => err && err.exitCode === 4
                    );
                }
            }
        }
    );

    test('core/updater.js isAllowedUpdateFile enforces single-level transitional paths and rejects escapes (AC-05.9)', () => {
        const updater = require(UPDATER);
        assert.equal(updater.isAllowedUpdateFile('engine-files.json', 'macos'), true);
        assert.equal(updater.isAllowedUpdateFile('engine-files.json', 'windows'), true);
        assert.equal(updater.isAllowedUpdateFile('lib/autoheal-helper.sh', 'macos'), true);
        assert.equal(updater.isAllowedUpdateFile('i18n/zh.sh', 'macos'), true);
        assert.equal(updater.isAllowedUpdateFile('lib/paths.ps1', 'windows'), true);
        assert.equal(updater.isAllowedUpdateFile('i18n/en.ps1', 'windows'), true);
        assert.equal(updater.isAllowedUpdateFile('core/updater-lock.js', 'macos'), true);
        assert.equal(updater.isAllowedUpdateFile('core/asar-stream.js', 'windows'), true);

        for (const bad of [
            ['core/sub/updater-lock.js', 'macos'],
            ['core/UPPER.js', 'macos'],
            ['core/.hidden.js', 'windows'],
            ['core/helper.mjs', 'macos'],
            ['lib/paths.ps1', 'macos'],
            ['lib/paths.sh', 'windows'],
            ['i18n/en.ps1', 'macos'],
            ['i18n/zh.sh', 'windows'],
            ['lib/nested/paths.sh', 'macos'],
            ['i18n/sub/en.ps1', 'windows'],
            ['lib/../install.sh', 'macos'],
            ['../engine-files.json', 'macos'],
            ['lib/.hidden.sh', 'macos'],
            ['lib/UPPER.sh', 'macos'],
            ['lib/paths.txt', 'macos'],
            ['evil/paths.sh', 'macos'],
            ['', 'macos'],
            ['lib/paths.sh', 'linux']
        ]) {
            assert.equal(updater.isAllowedUpdateFile(bad[0], bad[1]), false, `expected reject for ${bad[0]} on ${bad[1]}`);
        }
    });

    test('core/updater.js applyUpdate commits manifest.json last and rolls back all modified files on mid-flight failure (UPD-03)', () => {
        const updater = require(UPDATER);
        const txWork = fs.mkdtempSync(path.join(tmpDir, 'updater-tx-'));
        const repoDir = path.join(txWork, 'repo');
        const userTheme = path.join(txWork, 'user-custom-theme');
        const stageDir = path.join(txWork, 'staging');
        for (const d of [
            path.join(repoDir, 'core'),
            path.join(repoDir, 'dist', 'runtime'),
            userTheme,
            path.join(stageDir, 'core'),
            path.join(stageDir, 'dist', 'runtime')
        ]) {
            fs.mkdirSync(d, { recursive: true });
        }

        const oldFiles = {
            manifest: JSON.stringify({
                version: 'v0.3.0',
                hookVersion: 'v3',
                payloadDir: 'dist/runtime',
                payloads: ['current.css', 'current.js']
            }),
            updater: '// updater v0.3.0\n',
            css: '/* old css */',
            js: '/* old js */',
            license: 'MIT old'
        };
        const newFiles = {
            manifest: JSON.stringify({
                version: 'v0.3.1',
                hookVersion: 'v3',
                payloadDir: 'dist/runtime',
                payloads: ['current.css', 'current.js']
            }),
            updater: '// updater v0.3.1\n',
            css: '/* new css */',
            js: '/* new js */',
            license: 'MIT new'
        };

        fs.writeFileSync(path.join(repoDir, 'manifest.json'), oldFiles.manifest);
        fs.writeFileSync(path.join(repoDir, 'core', 'updater.js'), oldFiles.updater);
        fs.writeFileSync(path.join(repoDir, 'dist', 'runtime', 'current.css'), oldFiles.css);
        fs.writeFileSync(path.join(repoDir, 'dist', 'runtime', 'current.js'), oldFiles.js);
        fs.writeFileSync(path.join(repoDir, 'LICENSE'), oldFiles.license);
        fs.writeFileSync(path.join(userTheme, 'current.css'), oldFiles.css);
        fs.writeFileSync(path.join(userTheme, 'current.js'), oldFiles.js);

        fs.writeFileSync(path.join(stageDir, 'manifest.json'), newFiles.manifest);
        fs.writeFileSync(path.join(stageDir, 'core', 'updater.js'), newFiles.updater);
        fs.writeFileSync(path.join(stageDir, 'dist', 'runtime', 'current.css'), newFiles.css);
        fs.writeFileSync(path.join(stageDir, 'dist', 'runtime', 'current.js'), newFiles.js);
        fs.writeFileSync(path.join(stageDir, 'LICENSE'), newFiles.license);

        // 1) Failure right before committing manifest.json must restore all earlier swapped files in repoDir & userTheme
        assert.throws(
            () =>
                updater.applyUpdate(stageDir, repoDir, [userTheme], {
                    platform: 'macos',
                    onBeforeCommitFile: (op) => {
                        if (op.relPath === 'manifest.json') throw new Error('simulated disk failure');
                    }
                }),
            /simulated disk failure/
        );
        assert.equal(fs.readFileSync(path.join(repoDir, 'manifest.json'), 'utf8'), oldFiles.manifest);
        assert.equal(fs.readFileSync(path.join(repoDir, 'core', 'updater.js'), 'utf8'), oldFiles.updater);
        assert.equal(fs.readFileSync(path.join(repoDir, 'dist', 'runtime', 'current.css'), 'utf8'), oldFiles.css);
        assert.equal(fs.readFileSync(path.join(repoDir, 'LICENSE'), 'utf8'), oldFiles.license);
        assert.equal(fs.readFileSync(path.join(userTheme, 'current.css'), 'utf8'), oldFiles.css);
        assert.equal(fs.readFileSync(path.join(userTheme, 'current.js'), 'utf8'), oldFiles.js);
        const listAll = (d) => fs.readdirSync(d, { recursive: true, encoding: 'utf8' });
        assert.ok(
            !listAll(repoDir).some((n) => n.includes('.agt-stage-') || n.includes('.agt-bak-')),
            'rollback must clean repo temp files'
        );
        assert.ok(
            !listAll(userTheme).some((n) => n.includes('.agt-stage-') || n.includes('.agt-bak-')),
            'rollback must clean userTheme temp files'
        );

        // 2) Success path commits manifest.json strictly last and cleans all temp/backup files
        const commitOrder = [];
        const resManifest = updater.applyUpdate(stageDir, repoDir, [userTheme], {
            platform: 'macos',
            onBeforeCommitFile: (op) => commitOrder.push(op.relPath)
        });
        assert.equal(resManifest.version, 'v0.3.1');
        assert.equal(commitOrder[commitOrder.length - 1], 'manifest.json', 'manifest.json must be committed last');
        assert.equal(fs.readFileSync(path.join(repoDir, 'manifest.json'), 'utf8'), newFiles.manifest);
        assert.equal(fs.readFileSync(path.join(repoDir, 'core', 'updater.js'), 'utf8'), newFiles.updater);
        assert.equal(fs.readFileSync(path.join(userTheme, 'current.css'), 'utf8'), newFiles.css);
        assert.ok(!listAll(repoDir).some((n) => n.includes('.agt-stage-') || n.includes('.agt-bak-')));
        assert.ok(!listAll(userTheme).some((n) => n.includes('.agt-stage-') || n.includes('.agt-bak-')));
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
                })()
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
                })()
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
                })()
            ],
            [
                'oob-utils-entry',
                (() => {
                    const j = Buffer.from(JSON.stringify({ files: { dist: { files: { 'utils.js': { size: 9999, offset: '5000' } } } } }));
                    const b = Buffer.alloc(16 + j.length);
                    b.writeUInt32LE(4, 0);
                    b.writeUInt32LE(8 + j.length, 4);
                    b.writeUInt32LE(4 + j.length, 8);
                    b.writeUInt32LE(j.length, 12);
                    j.copy(b, 16);
                    return b;
                })()
            ]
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
                ['strip', p, path.join(badDir, `${label}.strip`)]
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
        assert.ok(!patcherSrc.includes('/* === Antigravity Custom Theme Hook'), 'asar-patcher.js must not hardcode hook marker fallbacks');
        assert.ok(!patcherSrc.includes('custom-theme injection hook'), 'asar-patcher.js must not hardcode legacy marker fallbacks');

        const shText = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
        const runtimeShText = fs.readFileSync(path.join(ROOT, 'lib', 'runtime.sh'), 'utf8');
        assert.ok(!shText.includes("<<'PY_EOF'"), 'install.sh must not inline Python fallback script');
        assert.ok(
            runtimeShText.includes('xcode-select -p'),
            'lib/runtime.sh must check xcode-select -p before using /usr/bin/python3 on macOS'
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
            'main'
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
                    executeJavaScript: () => Promise.resolve()
                }
            };
            const mockFs = {
                statSync: (p) => {
                    probedFiles.push(p);
                    throw new Error('ENOENT');
                },
                readFileSync: () => {
                    throw new Error('ENOENT');
                }
            };
            const mockElectron = {
                app: {
                    getPath: (key) => {
                        if (key !== 'userData') throw new Error(`unexpected key: ${key}`);
                        if (userDataThrows) throw new Error('app not ready');
                        return userDataValue;
                    }
                }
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
                electron_1: mockElectron
            };
            vm.runInNewContext(hookBlock, sandbox);
            assert.equal((listeners['dom-ready'] || []).length, 1, 'dom-ready listener must register');
            listeners['dom-ready'][0]();
            const probedDirs = probedFiles.filter((f) => f.endsWith(`${pathImpl.sep}current.css`)).map((f) => pathImpl.dirname(f));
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
                userDataValue: '/tmp/custom-userdata'
            }),
            ['/tmp/custom-userdata/custom-theme', '/Users/alice/Library/Application Support/Antigravity/custom-theme']
        );

        // macOS deduplicates userData == default HOME path
        assert.deepEqual(
            runVmHook({
                platformName: 'darwin',
                resourcesPath: '/Applications/Antigravity.app/Contents/Resources',
                env: { HOME: '/Users/alice', APPDATA: '' },
                userDataValue: '/Users/alice/Library/Application Support/Antigravity'
            }),
            ['/Users/alice/Library/Application Support/Antigravity/custom-theme']
        );

        // Windows: userData first, then %APPDATA%\Antigravity\custom-theme
        assert.deepEqual(
            runVmHook({
                platformName: 'win32',
                resourcesPath: 'C:\\Apps\\Antigravity\\resources',
                env: { HOME: '/Users/ignored', APPDATA: 'C:\\Users\\alice\\AppData\\Roaming' },
                userDataValue: 'D:\\Portable\\AntigravityData'
            }),
            ['D:\\Portable\\AntigravityData\\custom-theme', 'C:\\Users\\alice\\AppData\\Roaming\\Antigravity\\custom-theme']
        );

        // Empty or relative HOME / APPDATA / userData must be skipped; throwing getPath falls back cleanly
        assert.deepEqual(
            runVmHook({
                platformName: 'darwin',
                resourcesPath: '/Applications/Antigravity.app/Contents/Resources',
                env: { HOME: '' },
                userDataValue: 'relative/user-data'
            }),
            []
        );
        assert.deepEqual(
            runVmHook({
                platformName: 'darwin',
                resourcesPath: '/Applications/Antigravity.app/Contents/Resources',
                env: { HOME: 'relative/home' },
                userDataThrows: true
            }),
            []
        );
        assert.deepEqual(
            runVmHook({
                platformName: 'darwin',
                resourcesPath: '/Applications/Antigravity.app/Contents/Resources',
                env: { HOME: '/Users/alice' },
                userDataThrows: true
            }),
            ['/Users/alice/Library/Application Support/Antigravity/custom-theme']
        );
        assert.deepEqual(
            runVmHook({
                platformName: 'win32',
                resourcesPath: 'C:\\Apps\\Antigravity\\resources',
                env: { APPDATA: 'relative\\appdata' },
                userDataValue: '',
                userDataThrows: true
            }),
            []
        );
    });

    test('Hook v3 inspect classifies v2 as PATCHED_LEGACY, upgrades v1/v2 cleanly, and strips v1/v2/v3 back to stock', () => {
        const stockCode = 'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
        const stockBuf = createSyntheticAsar(stockCode);
        const stockHash = sha256(stockBuf);
        const work = fs.mkdtempSync(path.join(tmpDir, 'hook-v123-'));
        const stockAsar = path.join(work, 'stock.asar');
        fs.writeFileSync(stockAsar, stockBuf);

        for (const ver of ['v1', 'v2', 'v3']) {
            const oldCode = stockCode.replace(
                'void loadHubWindowUrl(win, url, { skipBootstrapMint });',
                `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook ${ver} === */\nconsole.log("${ver}");\n/* === End Antigravity Custom Theme Hook === */`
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
                'PATCHED_LEGACY'
            );
            assert.equal(spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', v3Asar, pyUp], { encoding: 'utf8' }).status, 0);
            assert.equal(
                spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inspect', pyUp], { encoding: 'utf8' }).stdout.trim(),
                'PATCHED_V4'
            );
            assert.equal(spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'strip', v3Asar, pyStr], { encoding: 'utf8' }).status, 0);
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
                })()
            ],
            [
                'zero-json-len',
                (() => {
                    const b = Buffer.alloc(32, 0);
                    b.writeUInt32LE(4, 0);
                    return b;
                })()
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
                })()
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
                })()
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
                })()
            ],
            [
                'oob-utils',
                (() => {
                    const j = Buffer.from(JSON.stringify({ files: { dist: { files: { 'utils.js': { size: 9999, offset: '5000' } } } } }));
                    const b = Buffer.alloc(16 + j.length);
                    b.writeUInt32LE(4, 0);
                    b.writeUInt32LE(8 + j.length, 4);
                    b.writeUInt32LE(4 + j.length, 8);
                    b.writeUInt32LE(j.length, 12);
                    j.copy(b, 16);
                    return b;
                })()
            ]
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
                ['strip', path.join(corruptDir, `${label}.js.str`)]
            ]) {
                const jsArgs = sub;
                const pyArgs =
                    sub.length === 2 && !sub[1].startsWith('--')
                        ? [sub[0], target, `${sub[1]}.py`]
                        : sub.length === 2
                          ? [sub[0], target, sub[1]]
                          : [sub[0], target];
                const jsFixed =
                    sub.length === 2 && !sub[1].startsWith('--') ? [sub[0], target, sub[1]] : [sub[0], target, ...(sub[1] ? [sub[1]] : [])];
                const jsRes = runPatcher(jsFixed);
                const pyRes = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, ...pyArgs], { encoding: 'utf8' });
                assert.equal(
                    pyRes.status,
                    jsRes.status,
                    `${label} ${jsArgs.join(' ')}: exit mismatch js=${jsRes.status} py=${pyRes.status}`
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
            '// anchor absent in this build'
        ];
        const hooks = [
            '',
            '\n/* === Antigravity Custom Theme Hook v1 === */\nconsole.log("v1");\n/* === End Antigravity Custom Theme Hook === */',
            `\n${INS01_MANIFEST.hookStartMarker}\nconsole.log("cur");\n${INS01_MANIFEST.hookEndMarker}`,
            '  // === Antigravity custom-theme injection hook (start) ===\nconsole.log("leg");\n// === Antigravity custom-theme injection hook (end) ===\n'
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
                pyStr: path.join(seedWork, `case-${i}.py.str`)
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
                }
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
                strSha: fs.existsSync(item.jsStr) ? sha256(fs.readFileSync(item.jsStr)) : null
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
                'sys.stdout.write(json.dumps(results))'
            ].join('\n'),
            'utf8'
        );
        const pyBatch = spawnSync('python3', [pyDriver, PY_PATCHER, batchInput, MANIFEST_PATH], {
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024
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
                        `case ${i} ${stepName}: exit code mismatch (js=${j[stepName].status}, py=${p[stepName].status}, jsErr=${j[stepName].stderr}, pyErr=${p[stepName].stderr})`
                    );
                    assert.equal(normalizeEol(p[stepName].stdout), j[stepName].stdout, `case ${i} ${stepName}: stdout mismatch`);
                }
            }
            assert.equal(p.injSha, j.injSha, `case ${i}: injected ASAR SHA-256 mismatch between JS and Python`);
            assert.equal(p.strSha, j.strSha, `case ${i}: stripped ASAR SHA-256 mismatch between JS and Python`);
        }
    });

    const UPSTREAM_ZIP_URL =
        'https://storage.googleapis.com/antigravity-public/antigravity-hub/2.36.0-5596661662220288/darwin-arm/Antigravity.zip';
    const upstreamYaml = (overrides = {}) => {
        const o = {
            version: '2.36.0',
            url: UPSTREAM_ZIP_URL,
            sha512: '3Wyy14SRrQi7YMIX4i8wQOYah/FMZznv8Jf6cBCAtN/FErto5HgM7ruU/asuMib98iT63DEL3TjKEIIYGOQwmQ==',
            size: '215731561',
            ...overrides
        };
        return [
            `version: ${o.version}`,
            'files:',
            `  - url: ${o.url}`,
            `    sha512: ${o.sha512}`,
            `    size: ${o.size}`,
            'path: Antigravity.zip',
            `sha512: ${o.sha512}`
        ].join('\n');
    };

    test('upstream watch: parseUpstreamChannel accepts the real manifest shape and rejects bad or hostile manifests', () => {
        const entry = parseUpstreamChannel(upstreamYaml(), 'mac_arm64');
        assert.equal(entry.version, '2.36.0');
        assert.equal(entry.buildId, '2.36.0-5596661662220288');
        assert.equal(entry.size, 215731561);

        const rejects = [
            ['empty YAML', '', /empty/],
            ['whitespace YAML', '  \n', /empty/],
            ['HTML error page', '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>', /HTML/],
            ['HTML after a YAML-ish prefix', `version: 2.36.0\n<html>oops</html>`, /HTML/],
            ['file URL', upstreamYaml({ url: 'file:///etc/passwd' }), /non-https/],
            ['http URL', upstreamYaml({ url: UPSTREAM_ZIP_URL.replace('https:', 'http:') }), /non-https/],
            [
                'host outside allowlist',
                upstreamYaml({ url: 'https://storage.googleapis.com.evil.example/antigravity-public/antigravity-hub/2.36.0-1/x.zip' }),
                /allowlist/
            ],
            [
                'credentials in URL',
                upstreamYaml({ url: 'https://user:pw@storage.googleapis.com/antigravity-public/antigravity-hub/2.36.0-1/x.zip' }),
                /credentials/
            ],
            [
                'path outside the hub prefix',
                upstreamYaml({ url: 'https://storage.googleapis.com/other-bucket/antigravity-hub/2.36.0-1/x.zip' }),
                /outside/
            ],
            ['non-SemVer version', upstreamYaml({ version: 'latest' }), /invalid version/],
            ['two-part version', upstreamYaml({ version: '2.36' }), /invalid version/],
            ['build id for another version', upstreamYaml({ version: '2.37.0' }), /build id/],
            ['missing sha512', upstreamYaml({ sha512: '' }), /sha512/],
            ['truncated sha512', upstreamYaml({ sha512: 'abc==' }), /sha512/],
            ['zero size', upstreamYaml({ size: '0' }), /size/],
            ['oversized package', upstreamYaml({ size: String(MAX_HOST_PACKAGE_BYTES + 1) }), /size/]
        ];
        for (const [label, yaml, pattern] of rejects) {
            assert.throws(() => parseUpstreamChannel(yaml, 'mac_arm64'), pattern, label);
        }
    });

    test('upstream watch: versions compare as SemVer and a rollback is never "new"', () => {
        assert.equal(classifyHostVersion('2.36.0', '2.35.2'), 'new');
        assert.equal(classifyHostVersion('2.36.0', '2.36.0'), 'same');
        assert.equal(classifyHostVersion('2.35.2', '2.36.0'), 'rollback');
        // A string comparison would call 2.4.0 newer than 2.36.0.
        assert.equal(classifyHostVersion('2.4.0', '2.36.0'), 'rollback');
        assert.equal(classifyHostVersion('2.10.0', '2.9.9'), 'new');
        assert.equal(compareSemver('2.36.0-rc.1', '2.36.0'), -1);
        assert.equal(compareSemver('2.36.0-rc.2', '2.36.0-rc.10'), -1);
        assert.throws(() => classifyHostVersion('', '2.36.0'), /Invalid SemVer/);
        assert.throws(() => classifyHostVersion('2.36.0', 'v2.36.0'), /Invalid SemVer/);
    });

    const upstreamMock = (routes) => (targetUrl, _opts, onResponse) => {
        const req = new EventEmitter();
        req.destroyed = false;
        req.destroy = (err) => {
            req.destroyed = true;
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
            res.pause = () => {};
            onResponse(res);
            for (const chunk of handler.chunks || []) {
                if (req.destroyed) return;
                res.emit('data', Buffer.from(chunk));
            }
            if (!req.destroyed) res.emit('end');
        });
        return req;
    };

    await testAsync(
        'upstream watch: downloadVerified checks size and sha512, stays on allowlisted https hosts, and deletes failed downloads',
        async () => {
            const payload = Buffer.from('fake Antigravity.zip payload');
            const expected = { size: payload.length, sha512: crypto.createHash('sha512').update(payload).digest('base64') };
            const dl = (name) => path.join(tmpDir, `upstream-${name}.zip`);
            const opts = (routes) => ({ requestFn: upstreamMock(routes), timeoutMs: 5000 });

            await downloadVerified(
                UPSTREAM_ZIP_URL,
                dl('ok'),
                expected,
                opts({ [UPSTREAM_ZIP_URL]: { statusCode: 200, chunks: [payload.subarray(0, 5), payload.subarray(5)] } })
            );
            assert.deepEqual(fs.readFileSync(dl('ok')), payload);

            const failures = [
                ['short body', { [UPSTREAM_ZIP_URL]: { statusCode: 200, chunks: [payload.subarray(1)] } }, /expected/],
                ['oversized body', { [UPSTREAM_ZIP_URL]: { statusCode: 200, chunks: [payload, 'x'] } }, /declared size/],
                ['sha512 mismatch', { [UPSTREAM_ZIP_URL]: { statusCode: 200, chunks: [Buffer.from(payload).fill(0x41)] } }, /sha512/],
                ['non-2xx', { [UPSTREAM_ZIP_URL]: { statusCode: 403, chunks: [] } }, /HTTP 403/],
                [
                    'redirect to another host',
                    { [UPSTREAM_ZIP_URL]: { statusCode: 302, headers: { location: 'https://evil.example.com/a.zip' } } },
                    /allowlist/
                ],
                [
                    'redirect to http',
                    { [UPSTREAM_ZIP_URL]: { statusCode: 302, headers: { location: UPSTREAM_ZIP_URL.replace('https:', 'http:') } } },
                    /non-https/
                ],
                [
                    'redirect loop',
                    { [UPSTREAM_ZIP_URL]: { statusCode: 302, headers: { location: UPSTREAM_ZIP_URL } } },
                    /Too many redirects/
                ]
            ];
            for (const [label, routes, pattern] of failures) {
                const target = dl(label.replace(/\W+/g, '-'));
                await assert.rejects(() => downloadVerified(UPSTREAM_ZIP_URL, target, expected, opts(routes)), pattern, label);
                assert.equal(fs.existsSync(target), false, `${label}: failed download must be deleted`);
            }

            const yamlUrl = 'https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-arm64-mac.yml';
            const yamlHost = ['antigravity-hub-auto-updater-974169037036.us-central1.run.app'];
            const big = { [yamlUrl]: { statusCode: 200, chunks: ['x'.repeat(600), 'y'.repeat(600)] } };
            await assert.rejects(
                () => fetchBuffer(yamlUrl, { allowedHosts: yamlHost, maxBytes: 1024, requestFn: upstreamMock(big) }),
                /limit/
            );
            const declared = { [yamlUrl]: { statusCode: 200, headers: { 'content-length': '4096' }, chunks: [] } };
            await assert.rejects(
                () => fetchBuffer(yamlUrl, { allowedHosts: yamlHost, maxBytes: 1024, requestFn: upstreamMock(declared) }),
                /declares/
            );
            const okYaml = { [yamlUrl]: { statusCode: 200, chunks: [upstreamYaml()] } };
            const buf = await fetchBuffer(yamlUrl, { allowedHosts: yamlHost, maxBytes: 1024, requestFn: upstreamMock(okYaml) });
            assert.equal(parseUpstreamChannel(buf.toString('utf8'), 'mac_arm64').version, '2.36.0');
        }
    );

    const zipAvailable = !spawnSync('zip', ['-v'], { stdio: 'ignore' }).error && !spawnSync('unzip', ['-v'], { stdio: 'ignore' }).error;
    if (!zipAvailable || process.platform === 'win32') {
        console.log('[SKIP] upstream watch: ZIP entry extraction limits (zip/unzip not available on this runner)');
    } else {
        test('upstream watch: only the app.asar entry is extracted, within its declared size, and never through a symlink', () => {
            const work = fs.mkdtempSync(path.join(tmpDir, 'upstream-zip-'));
            const appDir = path.join(work, 'src', 'Antigravity.app', 'Contents', 'Resources');
            fs.mkdirSync(appDir, { recursive: true });
            const asarBytes = createSyntheticAsar('void loadHubWindowUrl(win, url, { skipBootstrapMint });\n');
            fs.writeFileSync(path.join(appDir, 'app.asar'), asarBytes);
            fs.writeFileSync(path.join(appDir, 'other.txt'), 'x'.repeat(4096));
            const zipPath = path.join(work, 'Antigravity.zip');
            assert.equal(spawnSync('zip', ['-q', '-r', zipPath, 'Antigravity.app'], { cwd: path.join(work, 'src') }).status, 0);
            const entryName = 'Antigravity.app/Contents/Resources/app.asar';

            assert.equal(findZipEntry(zipPath, entryName).uncompressedSize, asarBytes.length);
            const out = path.join(work, 'app.asar');
            extractZipEntry(zipPath, entryName, out);
            assert.deepEqual(fs.readFileSync(out), asarBytes);
            assert.equal(verifyAsarFile(out).compatible, true);

            const tooSmall = path.join(work, 'too-small.asar');
            assert.throws(() => extractZipEntry(zipPath, entryName, tooSmall, asarBytes.length - 1), /limit/);
            assert.equal(fs.existsSync(tooSmall), false);
            assert.throws(() => findZipEntry(zipPath, 'Antigravity.app/Contents/Resources/missing.asar'), /found 0/);
            assert.throws(() => extractZipEntry(zipPath, '../app.asar', path.join(work, 'x')), /unsafe/);
            const notZip = path.join(work, 'not.zip');
            fs.writeFileSync(notZip, '<html>not a zip</html>');
            assert.throws(() => findZipEntry(notZip, entryName), /Not a ZIP/);

            const linkSrc = path.join(work, 'link-src', 'Antigravity.app', 'Contents', 'Resources');
            fs.mkdirSync(linkSrc, { recursive: true });
            fs.symlinkSync('/etc/hosts', path.join(linkSrc, 'app.asar'));
            const linkZip = path.join(work, 'link.zip');
            assert.equal(spawnSync('zip', ['-q', '-r', '-y', linkZip, 'Antigravity.app'], { cwd: path.join(work, 'link-src') }).status, 0);
            assert.throws(() => extractZipEntry(linkZip, entryName, path.join(work, 'link.asar')), /symlink/);
        });
    }

    test('upstream watch: the tracking issue body keeps upstream text inert', () => {
        const hostile = '```\n@everyone [click](javascript:alert(1)) <img src=x onerror=alert(1)>';
        assert.equal(markdownCode('@x`y'), '`` @x`y ``');
        assert.equal(markdownCode('a\nb'), '`a b`');
        const body = renderTrackingIssueBody(
            {
                buildId: '2.36.0-5596661662220288',
                latestHostVersion: '2.36.0',
                verifiedHostVersion: '2.35.2',
                themeVersion: 'v0.2.6',
                hostVersionStatus: 'new',
                platforms: { mac_arm64: { url: UPSTREAM_ZIP_URL } },
                asarVerification: {
                    compatible: false,
                    doctor: { matchedAnchor: hostile, asarSha256: 'abc', asarSize: 1 },
                    candidateHints: [hostile, 'L2: ok']
                }
            },
            'https://github.com/Django9944/antigravity-theme/pull/99'
        );
        assert.ok(body.startsWith('<!-- antigravity-build:2.36.0-5596661662220288 -->\n'));
        // The hints block uses a fence longer than any backtick run in the hints, so it cannot be closed early.
        assert.ok(body.includes('\n````text\n```\n@everyone'), body);
        assert.ok(body.trimEnd().endsWith('\n````'), body);
        // Outside the fenced block, every line with hostile text keeps it inside a code span.
        const outsideFence = body.split('\n````text\n')[0];
        for (const line of outsideFence.split('\n').filter((l) => l.includes('@everyone'))) {
            assert.match(line, /`` ``` @everyone .* ``/, line);
        }
        assert.ok(!/^@everyone/m.test(outsideFence));
    });

    test('TS-16 (M3 slice): Hook v4 wildcard strip removes v3 and proto=N hooks cleanly with zero double injection', () => {
        const stockCode = 'function openHub(win, url) {\n    void loadHubWindowUrl(win, url, { skipBootstrapMint });\n    return win;\n}\n';
        const stockBuf = createSyntheticAsar(stockCode);
        const stockHash = sha256(stockBuf);
        const work = fs.mkdtempSync(path.join(tmpDir, 'ts16-'));

        for (const markerVer of ['v2', 'v3', 'v4 (proto=3)', 'v4 (proto=4)']) {
            const oldCode = stockCode.replace(
                'void loadHubWindowUrl(win, url, { skipBootstrapMint });',
                `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook ${markerVer} === */\nconsole.log("${markerVer}");\n/* === End Antigravity Custom Theme Hook === */`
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
            assert.equal(upText.split("win.webContents.on('dom-ready'").length - 1, 1, 'must contain exactly one dom-ready hook');
            assert.equal(runPatcher(['strip', upAsar, strAsar]).status, 0);
            assert.equal(sha256(fs.readFileSync(strAsar)), stockHash, `stripping upgraded ${markerVer} must restore exact stock bytes`);
        }
        // Future v5 (proto=5) matches wildcard strip pattern but rejects CLI writes under SUPPORTED_PROTOCOL=4 (OPT-04)
        const patcher = require(PATCHER);
        const cfg = patcher.getEngineConfig(MANIFEST_PATH);
        const v5Code = stockCode.replace(
            'void loadHubWindowUrl(win, url, { skipBootstrapMint });',
            `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook v5 (proto=5) === */\nconsole.log("v5");\n/* === End Antigravity Custom Theme Hook === */`
        );
        assert.equal(patcher.stripHooksFromText(v5Code, cfg), stockCode);
        const v5Asar = path.join(work, 'v5_proto5.asar');
        fs.writeFileSync(v5Asar, createSyntheticAsar(v5Code));
        assert.equal(runPatcher(['inject', v5Asar, `${v5Asar}.up.asar`]).status, 5);

        if (python3Available()) {
            const v3Asar = path.join(work, 'v3.asar');
            const pyUp = path.join(work, 'py-v4.asar');
            const pyStr = path.join(work, 'py-str.asar');
            assert.equal(spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', v3Asar, pyUp], { encoding: 'utf8' }).status, 0);
            assert.equal(fs.readFileSync(pyUp, 'utf8').split('/* === Antigravity Custom Theme Hook').length - 1, 1);
            assert.equal(spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'strip', pyUp, pyStr], { encoding: 'utf8' }).status, 0);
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
                        'current.js': `sha256:${sha256(Buffer.from(js, 'utf8'))}`
                    }
                })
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
                }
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
                    }
                }
            };
            const fakeElectron = {
                app: { getPath: () => userDataDir },
                dialog: {
                    showMessageBox: () => {
                        dialogCount += 1;
                        if (dialogThrows) throw new Error('dialog unavailable');
                        return Promise.resolve({ response: 0 });
                    }
                }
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
                electron_1: fakeElectron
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
                getHashCount: () => hashCount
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
        assert.match(fs.readFileSync(logFile, 'utf8'), /event=payload\.integrity\.mismatch file=current\.js .* action=continue/);

        // 3. Mismatch + block policy -> logs skip-inject, notifies at most once even if dialog throws, skips CSS & JS
        fs.writeFileSync(prefsFile, JSON.stringify({ schema: 1, payload: { policy: 'block' } }));
        h = runLifecycle({ dialogThrows: true });
        h.fireReady();
        h.navReload();
        assert.equal(h.insertedCss.length, 0, 'block policy mismatch must skip CSS injection');
        assert.equal(h.executedJs.length, 0, 'block policy mismatch must skip JS execution');
        assert.equal(h.getDialogCount(), 1);
        assert.match(fs.readFileSync(logFile, 'utf8'), /event=payload\.integrity\.mismatch file=current\.js .* action=skip-inject/);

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
                files: { 'current.css': `sha256:${sha256(cssBuf)}`, 'current.js': `sha256:${sha256(jsBuf)}` }
            })
        );
        const healthPath = path.join(userDataDir, 'custom-theme-health.json');
        // Missing health -> Mode: unknown, Static Matched: n/a
        const omittedRes = runPatcher(['doctor', asarPath]);
        assert.equal(omittedRes.status, 0);
        assert.ok(!omittedRes.stdout.includes('--- Runtime Health ---'), 'omitted --user-data-dir must stay backward compatible');

        const missingHealthRes = runPatcher(['doctor', asarPath, '--user-data-dir', userDataDir]);
        assert.equal(missingHealthRes.status, 0);
        assert.ok(missingHealthRes.stdout.includes('--- Runtime Health ---'));
        assert.ok(missingHealthRes.stdout.includes('Static Matched : n/a'));
        assert.ok(missingHealthRes.stdout.includes('Mode           : unknown'));
        assert.ok(missingHealthRes.stdout.includes('--- Injection Surface ---'));
        assert.ok(missingHealthRes.stdout.includes('Payload SHA256 :') && missingHealthRes.stdout.includes('(integrity.json: match)'));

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
                measuredAt: staleAt
            })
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
            const pyRes = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'doctor', asarPath, '--user-data-dir', userDataDir], {
                encoding: 'utf8'
            });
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
            JSON.stringify({ version: 'v0.4.0', hookVersion: 'v4', payloadDir: 'dist/runtime', payloads: ['current.css', 'current.js'] })
        );
        fs.writeFileSync(path.join(themeDir, 'current.css'), '/* old css */');
        fs.writeFileSync(path.join(themeDir, 'current.js'), '/* old js */');
        fs.writeFileSync(path.join(themeDir, 'integrity.json'), '{"old":true}');
        fs.writeFileSync(path.join(themeDir, 'prefs.json'), JSON.stringify({ schema: 1, keepMe: 42, payload: { policy: 'block' } }));
        fs.writeFileSync(healthPath, '{"stale":true}');

        // Simulated block tamper throws PayloadIntegrityError (exitCode 6) and rolls back all 3 files without losing prefs.json
        assert.throws(
            () =>
                updater.applyUpdate(staging, repo, [themeDir], {
                    payloadPolicy: 'block',
                    onBeforeVerifyPayload: (dir) => {
                        fs.writeFileSync(path.join(dir, 'current.js'), '/* tampered during verify */');
                    }
                }),
            (err) => err && err.exitCode === 6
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
        assert.ok(fs.statSync(path.join(themeDir, 'integrity.json')).mtimeMs >= fs.statSync(path.join(themeDir, 'current.js')).mtimeMs);

        // TS-27 lock helpers: re-entrant child via AGT_LOCK_TOKEN & stale dead-PID lock reclamation
        const lockUser = path.join(work, 'lock-user');
        const lockDir = path.join(lockUser, 'custom-theme.lock');
        fs.mkdirSync(lockDir, { recursive: true });
        fs.writeFileSync(
            path.join(lockDir, 'owner.json'),
            JSON.stringify({ pid: 999999, token: 'dead', createdAt: '2020-01-01T00:00:00Z' })
        );
        const reclaimed = updater.acquireWriteLock(lockUser, { entry: 'ts27-reclaim', timeoutMs: 2000 });
        assert.equal(reclaimed.isOwner, true);
        assert.match(fs.readFileSync(path.join(lockUser, 'custom-theme-runtime.log'), 'utf8'), /event=lock\.stale\.reclaimed pid=999999/);

        const childRes = spawnSync(
            process.execPath,
            [UPDATER, 'apply', '--platform', process.platform === 'win32' ? 'windows' : 'macos', staging, repo, themeDir],
            {
                encoding: 'utf8',
                env: { ...process.env, AGT_LOCK_TOKEN: reclaimed.token }
            }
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
                env: { ...process.env, AGT_LOCK_TOKEN: sharedLock.token }
            }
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
            JSON.stringify({ pid: process.pid, token: 'stale-live', createdAt: '2020-01-01T00:00:00Z' })
        );
        const reclaimedLive = updater.acquireWriteLock(lockUser, { entry: 'opt23-stale-age', timeoutMs: 2000 });
        assert.equal(reclaimedLive.isOwner, true);
        assert.match(fs.readFileSync(path.join(lockUser, 'custom-theme-runtime.log'), 'utf8'), /event=lock\.stale\.reclaimed/);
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
                AG_NO_NOTIFY: '1'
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
                    appearance: { followSystemColorScheme: true, glassIntensity: 'subtle' }
                })
            );

            let r = spawnSync('bash', [...baseArgs, '--strict-payload'], { encoding: 'utf8', env });
            assert.equal(r.status, 0, `install.sh --strict-payload failed:\n${r.stdout}\n${r.stderr}`);
            // TS-04 permissions: 0700 on themeDir & engineDir, 0600 on integrity.json & prefs.json
            assert.equal(fs.statSync(themeDir).mode & 0o777, 0o700, 'themeDir must be 0700');
            assert.equal(fs.statSync(fakeEngineDir).mode & 0o777, 0o700, 'ENGINE_DIR must be 0700');
            assert.equal(fs.statSync(path.join(themeDir, 'integrity.json')).mode & 0o777, 0o600, 'integrity.json must be 0600');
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
                env: { ...env, AG_SIMULATE_COMMIT_FAIL: 'current.js' }
            });
            assert.notEqual(r.status, 0, 'simulated commit failure must abort');
            assert.equal(sha256(fs.readFileSync(cssFile)), oldCssHash);
            assert.equal(sha256(fs.readFileSync(jsFile)), oldJsHash);
            assert.equal(sha256(fs.readFileSync(integFile)), oldIntegHash);
            assert.equal(JSON.parse(fs.readFileSync(path.join(themeDir, 'prefs.json'), 'utf8')).customExtra, 'keep-me');
            assert.equal(fs.readdirSync(themeDir).filter((n) => n.startsWith('.staging.') || n.startsWith('.rollback.')).length, 0);

            // 3. TS-07: block policy post-write tamper fails BEFORE app.asar injection with exit code 6
            const asarBeforeTamper = fs.statSync(fakeAsar).mtimeMs;
            const asarHashBeforeTamper = sha256(fs.readFileSync(fakeAsar));
            r = spawnSync('bash', [...baseArgs, '--payload-policy=block', '--install'], {
                encoding: 'utf8',
                env: { ...env, AG_TEST_SIMULATE_TAMPER: '1' }
            });
            assert.equal(r.status, 6, `block post-write tamper must return exit 6, got ${r.status}:\n${r.stderr}`);
            assert.equal(fs.statSync(fakeAsar).mtimeMs, asarBeforeTamper, 'app.asar mtime must remain untouched on exit 6');
            assert.equal(sha256(fs.readFileSync(fakeAsar)), asarHashBeforeTamper);

            // 4. TS-27: active lock blocks install (exit 1), doctor bypasses lock (exit 0), uninstall preserves prefs.json & logs
            const lockDir = path.join(fakeUserData, 'custom-theme.lock');
            fs.mkdirSync(lockDir, { recursive: true });
            fs.writeFileSync(
                path.join(lockDir, 'owner.json'),
                JSON.stringify({ pid: process.pid, token: 'live-parent-lock', createdAt: new Date().toISOString(), entry: 'test' })
            );
            const asarLockedBefore = fs.statSync(fakeAsar).mtimeMs;
            const lockedInstall = spawnSync('bash', [...baseArgs, '--install'], {
                encoding: 'utf8',
                env: { ...env, AG_LOCK_TIMEOUT_SEC: '0.2' }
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
                '-NonInteractive'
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
                    appearance: { followSystemColorScheme: true, glassIntensity: 'subtle' }
                })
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
                env: { ...winEnv, AG_TEST_SIMULATE_TAMPER: '1' }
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
            'fallback inject must embed fallback-regex anchorSource'
        );

        if (python3Available()) {
            const exactPyOut = path.join(work, 'exact-py.asar');
            const fallbackPyOut = path.join(work, 'fallback-py.asar');
            const py1 = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', exactStock, exactPyOut], { encoding: 'utf8' });
            const py2 = spawnSync('python3', [PY_PATCHER, MANIFEST_PATH, 'inject', fallbackStock, fallbackPyOut], { encoding: 'utf8' });
            assert.equal(py1.status, 0, py1.stderr);
            assert.equal(py2.status, 0, py2.stderr);
            assert.equal(sha256(fs.readFileSync(exactJsOut)), sha256(fs.readFileSync(exactPyOut)), 'JS/Python exact inject byte parity');
            assert.equal(
                sha256(fs.readFileSync(fallbackJsOut)),
                sha256(fs.readFileSync(fallbackPyOut)),
                'JS/Python fallback inject byte parity'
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
                        executeJavaScript: () => Promise.resolve(engineResult)
                    }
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
                            }
                        },
                        dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) }
                    }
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
                measuredAt: '2026-12-06T12:00:00.000Z'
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
                /event=engine\.health version=0\.4\.0 registry=2 host=2\.38\.0 anchor=exact static=2\/2 ratio=1\.00 mode=full missing=-/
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
                engineResult: { ...enginePayload11, staticMatched: 1, staticRatio: 0.5, staticMissing: ['pane.maximize'], mode: 'degraded' }
            });
            await new Promise((r) => setTimeout(r, 20));
            const snap2 = JSON.parse(fs.readFileSync(healthFile, 'utf8'));
            assert.equal(snap2.hostVersion, 'unknown');
            assert.equal(snap2.anchorSource, 'fallback-regex');
            assert.equal(snap2.mode, 'degraded');
        }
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
        fs.writeFileSync(rawHtmlPath, '<div data-testid="pane-titlebar-toolbar" data-secret="x@y.com">User Secret Text</div>');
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
                `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook v99 (proto=99) === */\n// future\n${cfg.hookEndMarker}\n`
            )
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
                    `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook v99 (proto=99) === */\n// future\n${cfg.hookEndMarker}\n`
                )
            );
            const protoSha = sha256(fs.readFileSync(protoAsar));
            const res = spawnSync('bash', [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive', '--install'], {
                encoding: 'utf8',
                env: {
                    ...process.env,
                    AG_USER_DATA_DIR: fakeUserData,
                    AG_BACKUP_DIR: backupDir
                }
            });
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
                    `void loadHubWindowUrl(win, url, { skipBootstrapMint });\n/* === Antigravity Custom Theme Hook v99 (proto=99) === */\n// future\n${cfg.hookEndMarker}\n`
                )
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
                    '-NonInteractive'
                ],
                {
                    encoding: 'utf8',
                    env: { ...process.env, AG_USER_DATA_DIR: fakeUserData, AG_AUTOHEAL_RETRY_DELAY: '0' }
                }
            );
            assert.equal(res.status, 5, `install.ps1 must propagate exit 5, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
            assert.equal(sha256(fs.readFileSync(protoAsar)), protoSha, 'app.asar must remain untouched on exit 5');
        });
    }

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
                env: { ...process.env, PATH: '/usr/bin:/bin' }
            });
            assert.equal(r1.status, 1, `missing lib/paths.sh must exit 1, got ${r1.status}`);
            assert.ok(r1.stderr.includes('lib/paths.sh'), `stderr must identify missing lib/paths.sh:\n${r1.stderr}`);

            fs.rmSync(path.join(subBox, 'lib', 'engine-files.sh'));
            const r2 = spawnSync('bash', [path.join(subBox, 'install.sh'), '--install'], {
                encoding: 'utf8',
                env: { ...process.env, PATH: '/usr/bin:/bin' }
            });
            assert.equal(r2.status, 1);
            assert.ok(r2.stderr.includes('lib/engine-files.sh'), `stderr must identify missing lib/engine-files.sh:\n${r2.stderr}`);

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
                        AG_LAUNCHCTL_BIN: writeLaunchctlStub(path.join(orphanBase, 'launchctl')).stubPath
                    }
                }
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
                'original unknown file must be moved out of stale/'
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
                    encoding: 'utf8'
                }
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
                '检查更新.bat'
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
            const expectedMacBundle = manifest.entries.filter((e) => e.platform === 'all' || e.platform === 'macos').map((e) => e.path);
            const expectedWinBundle = manifest.entries.filter((e) => e.platform === 'all' || e.platform === 'windows').map((e) => e.path);
            assert.deepEqual([...updater.MACOS_DESKTOP_FILES], expectedMacBundle);
            assert.deepEqual([...updater.WINDOWS_DESKTOP_FILES], expectedWinBundle);

            if (process.platform === 'darwin' || process.platform === 'linux') {
                const expectedMacEngine = manifest.entries
                    .filter((e) => e.role === 'engine' && (e.platform === 'all' || e.platform === 'macos'))
                    .map((e) => e.path);
                const shOut = spawnSync('bash', ['-c', `source ${shQuote(path.join(ROOT, 'lib', 'engine-files.sh'))}; engine_files_list`], {
                    encoding: 'utf8'
                });
                assert.equal(shOut.status, 0);
                assert.deepEqual(shOut.stdout.trim().split('\n'), expectedMacEngine);
            }
        }
    );

    test('TS-21 (OPT-06 / T-06-03): CI derives shellcheck and PSScriptAnalyzer targets from engine-files.json cleanly', () => {
        const ciText = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
        assert.ok(ciText.includes('engine-files.json'), 'ci.yml must derive shellcheck/PSScriptAnalyzer file sets from engine-files.json');
        assert.doesNotMatch(ciText, /-e\s+SC2034|SC2034/, 'ci.yml should not globally ignore SC2034');
        const scCheck = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' });
        if ((process.platform === 'darwin' || process.platform === 'linux') && scCheck.status === 0) {
            const manifest = loadEngineFilesManifest();
            const shellFiles = manifest.entries.map((e) => e.path).filter((p) => p.endsWith('.sh') || p.endsWith('.command'));
            shellFiles.push('.github/scripts/apply-bot-change.sh');
            const scRes = spawnSync('shellcheck', ['-s', 'bash', '-x', '-e', 'SC1091', ...shellFiles], {
                cwd: ROOT,
                encoding: 'utf8'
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
                HTTPS_PROXY: 'http://127.0.0.1:9'
            };
            const runSh = (...args) =>
                spawnSync('bash', [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive', ...args], {
                    encoding: 'utf8',
                    env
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
            assert.ok(!fs.existsSync(helperPlist) && !fs.existsSync(helperApp), 'fresh notify install must create no plist or Helper App');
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
                https_proxy: 'http://127.0.0.1:9'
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
                        ...args
                    ],
                    {
                        encoding: 'utf8',
                        env
                    }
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
            AG_AUTOHEAL_RETRY_DELAY: '0'
        };
        const runSh = (...args) =>
            spawnSync('bash', [path.join(ROOT, 'install.sh'), '--non-interactive', ...args], {
                encoding: 'utf8',
                env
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
            'clang Helper App must pass strict codesign verification'
        );
        assert.equal(readPlistValue(path.join(helperApp, 'Contents', 'Info.plist'), 'CFBundleIdentifier'), LAUNCH_AGENT_HELPER_LABEL);
        assert.equal(readPlistValue(path.join(helperApp, 'Contents', 'Info.plist'), 'CFBundleExecutable'), 'AntigravityThemeAutoHeal');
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
                AG_HELPER_SCRIPT: '/tmp/malicious-override.sh'
            }
        });
        assert.equal(execRes.status, 0, `real clang Helper App execution failed:\n${execRes.stdout}\n${execRes.stderr}`);
        assert.equal(runPatcher(['inspect', fakeAsar]).stdout.trim(), `PATCHED_${INS01_MANIFEST.hookVersion.toUpperCase()}`);
        assert.ok(fs.readFileSync(logPath, 'utf8').includes('HEALED host=2.38.0'));

        // 4. Explicit --rebuild-auto-heal-helper rebuilds and re-signs Helper App
        r = runSh('--app-path', fakeApp, '--rebuild-auto-heal-helper');
        assert.equal(r.status, 0, `--rebuild-auto-heal-helper failed:\n${r.stdout}\n${r.stderr}`);
        assert.notEqual(fs.statSync(clangExec).ino, inoBefore, '--rebuild-auto-heal-helper must replace the executable binary');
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
                env: { ...env, AG_HELPER_FORCE_OSACOMPILE: '1' }
            }
        );
        assert.equal(osaRes.status, 0, `osacompile fallback failed:\n${osaRes.stdout}\n${osaRes.stderr}`);
        assert.equal(
            spawnSync('codesign', ['--verify', '--deep', '--strict', helperApp], { encoding: 'utf8' }).status,
            0,
            'osacompile Helper App must pass strict codesign verification'
        );
        const osaInfo = path.join(helperApp, 'Contents', 'Info.plist');
        assert.equal(readPlistValue(osaInfo, 'CFBundleIdentifier'), LAUNCH_AGENT_HELPER_LABEL);
        assert.equal(readPlistValue(osaInfo, 'CFBundleExecutable'), 'applet');
        const appletBin = path.join(helperApp, 'Contents', 'MacOS', 'applet');
        assert.deepEqual(readPlistValue(helperPlist, 'ProgramArguments'), [appletBin]);
        const lipoOut = spawnSync('lipo', ['-archs', appletBin], { encoding: 'utf8' });
        assert.equal(lipoOut.status, 0);
        assert.ok(lipoOut.stdout.includes('arm64') && lipoOut.stdout.includes('x86_64'), `applet must be universal: ${lipoOut.stdout}`);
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
        fs.writeFileSync(helperBin, '#!/usr/bin/env bash\n# .helper-deferred reason=host_running\nexit 0\n', { mode: 0o755 });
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
`
        );
        const signRes = spawnSync('codesign', ['--force', '--deep', '--identifier', LAUNCH_AGENT_HELPER_LABEL, '-s', '-', helperApp], {
            encoding: 'utf8'
        });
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
`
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
            AG_AUTOHEAL_RETRY_DELAY: '0'
        };
        const runSh = (...args) =>
            spawnSync('bash', [path.join(ROOT, 'install.sh'), '--app-path', fakeApp, '--non-interactive', ...args], {
                encoding: 'utf8',
                env
            });

        let r = runSh('--doctor');
        assert.equal(r.status, 0);
        assert.match(r.stdout, /Helper App\s*:.*\(legacy; rebuild needed\)/, 'doctor must flag legacy 1.0.0/.helper-deferred Helper App');

        r = runSh('--install');
        assert.equal(r.status, 0, `install over legacy helper failed:\n${r.stdout}\n${r.stderr}`);
        const expectedVer = String(INS01_MANIFEST.version || '').replace(/^v/i, '');
        assert.equal(readPlistValue(helperPlistPath, 'CFBundleShortVersionString'), expectedVer);
        assert.equal(readPlistValue(helperPlistPath, 'CFBundleVersion'), expectedVer);
        assert.ok(!fs.readFileSync(helperBin).includes('.helper-deferred'), 'upgraded Helper App must not contain legacy deferral code');
        assert.ok(!fs.existsSync(deferredMarker), 'upgrade must remove stale .helper-deferred marker');
        assert.equal(spawnSync('codesign', ['--verify', '--deep', '--strict', helperApp], { encoding: 'utf8' }).status, 0);

        r = runSh('--doctor');
        assert.equal(r.status, 0);
        assert.match(r.stdout, /Helper App\s*:.*\(codesign valid\)/);

        const inoUpgraded = fs.statSync(helperBin).ino;
        r = runSh('--install');
        assert.equal(r.status, 0);
        assert.equal(fs.statSync(helperBin).ino, inoUpgraded, 'subsequent reinstall must preserve upgraded Helper App binary');
    });

    await testAsync(
        'T-11-01 (DoD): byte-exact uninstall, v3->v4 full hook upgrade, and 0.3.5/0.4.0->0.5.0 self-update allowlist gate',
        async () => {
            // 1. 0.3.4 (Hook v3) -> 0.4.0/0.5.0 (Hook v4 proto=4) strips v3 cleanly and restores byte-exact stock
            const updater = require(UPDATER);
            assert.equal(updater.decideUpdateMode({ oldHookVersion: 'v3', newHookVersion: 'v4', asarState: 'PATCHED_LEGACY' }), 'full');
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
            assert.equal(runPatcher(['inspect', upgradedV4]).stdout.trim(), `PATCHED_${INS01_MANIFEST.hookVersion.toUpperCase()}`);
            assert.ok(!fs.readFileSync(upgradedV4, 'utf8').includes('Hook v3'), 'v3 hook must be stripped during v4 upgrade');
            assert.equal(runPatcher(['strip', upgradedV4, restoredStock]).status, 0);
            assert.equal(sha256(fs.readFileSync(restoredStock)), sha256(stockBuf), 'stripped upgraded ASAR must equal stock byte-for-byte');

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
                'dist/runtime/current.js'
            ];
            assert.ok(relFiles.every((f) => updater.isAllowedUpdateFile(f, 'macos')));
        }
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
                require: (mod) => (mod === 'path' || mod === 'node:path' ? path : mod === 'fs' || mod === 'node:fs' ? fs : require(mod)),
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
                        }
                    }
                },
                electron_1: {
                    app: { getPath: () => userDataDir, getVersion: () => '2.40.1' },
                    dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) }
                }
            };
            vm.runInNewContext(patcher.buildHookBlock(manifest, hookBody, 'exact'), sandbox);
            listeners['dom-ready']();
            return executed[0] || '';
        };

        assert.ok(runOnce().startsWith('window.__antigravityThemeAutoHealAlert=null;\n/* engine */'));

        const stateFile = path.join(userDataDir, 'autoheal-notify.state');
        fs.writeFileSync(stateFile, 'PERMISSION_DENIED host=2.40.1\n', 'utf8');
        assert.ok(
            runOnce().startsWith('window.__antigravityThemeAutoHealAlert={"code":"PERMISSION_DENIED","host":"2.40.1"};\n/* engine */')
        );

        fs.writeFileSync(stateFile, 'OK host=2.40.1\n', 'utf8');
        assert.ok(runOnce().startsWith('window.__antigravityThemeAutoHealAlert=null;\n/* engine */'));
    });

    await testAsync('OPT-22: Hook v4 drops stale navigation health write, rotates log > 256 KiB, and refreshes alert cache', async () => {
        const patcher = require(PATCHER);
        const work = fs.mkdtempSync(path.join(tmpDir, 'opt22-hook-'));
        const userDataDir = path.join(work, 'userdata');
        const themeDir = path.join(userDataDir, 'custom-theme');
        fs.mkdirSync(themeDir, { recursive: true });
        fs.writeFileSync(path.join(themeDir, 'current.css'), '/* css */');
        fs.writeFileSync(path.join(themeDir, 'current.js'), '/* engine */');

        const logFile = path.join(userDataDir, 'custom-theme-runtime.log');
        const seedLines = Array.from({ length: 3000 }, (_, idx) => `2026-12-19T00:00:00.000Z seed-line-${idx} ${'x'.repeat(80)}`);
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
            require: (mod) => (mod === 'path' || mod === 'node:path' ? path : mod === 'fs' || mod === 'node:fs' ? fs : require(mod)),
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
                            measuredAt: '2026-12-19T00:00:02.000Z'
                        });
                    }
                }
            },
            electron_1: {
                app: { getPath: () => userDataDir, getVersion: () => '2.41.3' },
                dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) }
            }
        };

        vm.runInNewContext(patcher.buildHookBlock(manifest, hookBody, 'exact'), sandbox);
        listeners['dom-ready']();
        assert.ok(executed[0].startsWith('window.__antigravityThemeAutoHealAlert={"code":"PERMISSION_DENIED","host":"2.41.3"};\n'));

        fs.writeFileSync(stateFile, 'ANCHOR_MISSING host=2.41.4\n', 'utf8');
        listeners['did-start-navigation']({ isMainFrame: true, isInPlace: false });
        listeners['dom-ready']();
        assert.ok(executed[1].startsWith('window.__antigravityThemeAutoHealAlert={"code":"ANCHOR_MISSING","host":"2.41.4"};\n'));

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
            measuredAt: '2026-12-19T00:00:01.000Z'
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
    });
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
}

if (TEST_SCOPE === 'windows-ps') {
    const minExpected = process.platform === 'win32' ? 12 : 1;
    if (passed < minExpected) {
        console.error(`AGT_ASAR_TEST_SCOPE=windows-ps matched only ${passed} test(s); expected at least ${minExpected}.`);
        process.exitCode = 1;
    }
}

if (process.exitCode && process.exitCode !== 0) {
    console.error('\nSome tests failed.');
    process.exit(process.exitCode);
} else {
    console.log(`\nAll ${passed} tests passed!`);
}
