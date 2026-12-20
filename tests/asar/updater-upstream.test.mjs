#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
  verifyAsarFile,
} from '../../scripts/check-antigravity-upstream.mjs';
import {
  bumpPatchVersion,
  createPatchChangesetContent,
  isReleasableCommit,
} from '../../scripts/prepare-auto-patch-changeset.mjs';
import { createAsarSuite } from './harness.mjs';
import { createSyntheticAsar, INS01_MANIFEST, MANIFEST_PATH, ROOT, sha256, UPDATER } from './test-helpers.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const { tmpDir, test, testAsync, finish } = createAsarSuite('ag-asar-upd-');
try {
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

    assert.equal(
      updater.decideUpdateMode({ oldHookVersion: 'v1', newHookVersion: 'v1', asarState: 'PATCHED_V1' }),
      'hot',
    );
    assert.equal(
      updater.decideUpdateMode({ oldHookVersion: 'v2', newHookVersion: 'v2', asarState: 'PATCHED_V2' }),
      'hot',
    );
    assert.equal(
      updater.decideUpdateMode({ oldHookVersion: 'v3', newHookVersion: 'v3', asarState: 'PATCHED_V3' }),
      'hot',
    );
    assert.equal(
      updater.decideUpdateMode({ oldHookVersion: 'v1', newHookVersion: 'v2', asarState: 'PATCHED_V1' }),
      'full',
    );
    assert.equal(
      updater.decideUpdateMode({ oldHookVersion: 'v2', newHookVersion: 'v3', asarState: 'PATCHED_V2' }),
      'full',
    );
    assert.equal(updater.decideUpdateMode({ oldHookVersion: 'v2', newHookVersion: 'v2', asarState: 'CLEAN' }), 'full');
    assert.equal(
      updater.decideUpdateMode({ oldHookVersion: 'v2', newHookVersion: 'v2', asarState: 'PATCHED_LEGACY' }),
      'full',
    );

    assert.throws(
      () => updater.assertChecksumPresent({ tag: 'v0.2.1', checksumUrl: null }),
      /缺少 SHA256SUMS\.txt/,
      'missing checksumUrl must fail closed',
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
      'atomicCopyFile must leave no temp files',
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
      updater.assertTrustedHttpsUrl('https://api.github.com/repos/Django9944/antigravity-theme/releases/latest')
        .hostname,
      'api.github.com',
    );
    assert.equal(
      updater.assertTrustedHttpsUrl('https://objects.githubusercontent.com/pkg.zip').hostname,
      'objects.githubusercontent.com',
    );
    for (const badUrl of [
      'http://github.com/Django9944/antigravity-theme',
      'https://evil.example.com/pkg.zip',
      'https://github.com.evil.example/pkg.zip',
      'https://user:pass@github.com/Django9944/antigravity-theme',
    ]) {
      assert.throws(() => updater.assertTrustedHttpsUrl(badUrl), `must reject untrusted URL: ${badUrl}`);
    }

    assert.equal(
      updater.sanitizeAssetFileName('antigravity-theme-v0.2.4-macos.zip'),
      'antigravity-theme-v0.2.4-macos.zip',
    );
    for (const badName of ['../evil.zip', 'dir/evil.zip', 'dir\\evil.zip', '..', '.', '', 'bad\0.zip']) {
      assert.throws(() => updater.sanitizeAssetFileName(badName), `must reject unsafe asset name: ${badName}`);
    }

    const cleanStage = path.join(tmpDir, 'upd-clean-stage');
    const cleanRuntime = path.join(cleanStage, 'dist', 'runtime');
    fs.mkdirSync(cleanRuntime, { recursive: true });
    fs.writeFileSync(
      path.join(cleanStage, 'manifest.json'),
      JSON.stringify({
        version: 'v0.2.8',
        hookVersion: 'v2',
        payloadDir: 'dist/runtime',
        payloads: ['current.css', 'current.js'],
      }),
    );
    fs.writeFileSync(path.join(cleanRuntime, 'current.css'), '/* css */');
    fs.writeFileSync(path.join(cleanRuntime, 'current.js'), '/* js */');
    updater.assertSafeStagingTree(cleanStage);

    const fakeRepo = path.join(tmpDir, 'upd-repo-apply');
    const fakeTheme = path.join(tmpDir, 'upd-theme-apply');
    const applyOk = spawnSync(process.execPath, [UPDATER, 'apply', cleanStage, fakeRepo, fakeTheme], {
      encoding: 'utf8',
    });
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

      const applyFail = spawnSync(
        process.execPath,
        [UPDATER, 'apply', symStage, path.join(tmpDir, 'upd-blocked-repo')],
        {
          encoding: 'utf8',
        },
      );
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
      'sha512: 4mY3QkbpWxuru5gPvJrabdr3tMH/mnQDtallcA5m6bZQ6g3AClqU5N6gryt0eml7mrLtm7Vkb+iIQdDRB3wCFw==',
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
      'should extract candidate anchor hints on failure',
    );
  });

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
    assert.equal(
      isReleasableCommit('refactor(src): internal helper only', ['src/runtime/styles/host-surfaces.css']),
      false,
    );
    assert.equal(isReleasableCommit('chore(scripts): update helper', ['scripts/pack-release.ts']), false);
    assert.equal(isReleasableCommit('docs(preview): tweak preview UI', ['preview/app.js']), false);
    assert.equal(
      isReleasableCommit('chore(deps): devDependency only', ['package.json'], {
        packageJsonDiff: {
          before: '{"exports":{},"files":["dist"],"dependencies":{},"devDependencies":{"a":"1"}}',
          after: '{"exports":{},"files":["dist"],"dependencies":{},"devDependencies":{"a":"2"}}',
        },
      }),
      false,
    );
    assert.equal(
      isReleasableCommit('feat(pkg): expose new export', ['package.json'], {
        packageJsonDiff: {
          before: '{"exports":{},"files":["dist"],"dependencies":{}}',
          after: '{"exports":{"./x":"./dist/x"},"files":["dist"],"dependencies":{}}',
        },
      }),
      true,
    );
    assert.equal(isReleasableCommit('chore(release): release v0.2.1', ['package.json']), false);
    assert.equal(isReleasableCommit('docs: typo fix [skip release]', ['dist/runtime/current.js']), false);
    assert.equal(isReleasableCommit('ci: update workflow schedule', ['.github/workflows/ci.yml']), false);
    assert.equal(isReleasableCommit('chore(upstream): sync baseline', ['.upstream-baseline.json']), false);

    const md = createPatchChangesetContent('@django9944/antigravity-theme', [
      { shortSha: 'abc1234', subject: 'fix(runtime): improve popup blur <!-- RELEASE_HISTORY:END -->' },
    ]);
    assert.ok(md.includes('"@django9944/antigravity-theme": patch'));
    assert.ok(md.includes('fix(runtime): improve popup blur (`abc1234`)'));
    assert.ok(!md.includes('<!--') && !md.includes('RELEASE_HISTORY:END'));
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
      'https://objects.githubusercontent.com/b': { statusCode: 200, chunks: ['ok-payload'] },
    });
    const okBuf = await updater.httpGetBuffer('https://github.com/a', 5, 5000, 1024, okMock);
    assert.equal(okBuf.toString('utf8'), 'ok-payload');

    const downgradeMock = makeMockRequest({
      'https://github.com/a': { statusCode: 302, headers: { location: 'http://objects.githubusercontent.com/b' } },
    });
    await assert.rejects(() => updater.httpGetBuffer('https://github.com/a', 5, 5000, 1024, downgradeMock));

    const untrustedHostMock = makeMockRequest({
      'https://github.com/a': { statusCode: 302, headers: { location: 'https://evil.example.com/b' } },
    });
    await assert.rejects(() => updater.httpGetBuffer('https://github.com/a', 5, 5000, 1024, untrustedHostMock));

    const headerOverflowMock = makeMockRequest({
      'https://github.com/big-hdr': { statusCode: 200, headers: { 'content-length': '2048' }, chunks: [] },
    });
    await assert.rejects(() => updater.httpGetBuffer('https://github.com/big-hdr', 5, 5000, 1024, headerOverflowMock));

    const streamOverflowMock = makeMockRequest({
      'https://github.com/big-stream': { statusCode: 200, headers: {}, chunks: ['x'.repeat(600), 'y'.repeat(600)] },
    });
    await assert.rejects(() =>
      updater.httpGetBuffer('https://github.com/big-stream', 5, 5000, 1024, streamOverflowMock),
    );

    // Exhausted redirects, timeout, and non-2xx responses
    const loopMock = makeMockRequest({
      'https://github.com/r1': { statusCode: 302, headers: { location: 'https://github.com/r2' } },
      'https://github.com/r2': { statusCode: 302, headers: { location: 'https://github.com/r1' } },
    });
    await assert.rejects(() => updater.httpGetBuffer('https://github.com/r1', 1, 5000, 1024, loopMock), /重定向/);

    const notFoundMock = makeMockRequest({
      'https://github.com/missing': { statusCode: 404, chunks: [] },
    });
    await assert.rejects(
      () => updater.httpGetBuffer('https://github.com/missing', 5, 5000, 1024, notFoundMock),
      /HTTP 404/,
    );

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
          { id: 'key-2', algorithm: 'ed25519', publicKey: spkiBase64(kpBackup) },
        ],
      };

      // 1) Exact asset selection: rejects universal/wrong-platform/arbitrary ZIPs
      assert.equal(
        updater.selectReleaseAsset(
          [
            { name: 'antigravity-theme-v0.2.8.zip', browser_download_url: 'https://github.com/a.zip' },
            { name: 'antigravity-theme-v0.2.8-universal.zip', browser_download_url: 'https://github.com/u.zip' },
            { name: 'antigravity-theme-v0.2.8-windows.zip', browser_download_url: 'https://github.com/w.zip' },
          ],
          'v0.2.8',
          'macos',
        ),
        null,
      );
      assert.equal(
        updater.selectReleaseAsset(
          [
            { name: 'antigravity-theme-v0.2.8-macos.zip', browser_download_url: 'https://github.com/m.zip' },
            { name: 'antigravity-theme-v0.2.8-windows.zip', browser_download_url: 'https://github.com/w.zip' },
          ],
          'v0.2.8',
          'macos',
        )?.name,
        'antigravity-theme-v0.2.8-macos.zip',
      );

      const goodZipEntries = (manifestOverride = null) => [
        {
          name: 'manifest.json',
          data: JSON.stringify(
            manifestOverride ?? {
              version: 'v0.2.8',
              hookVersion: 'v2',
              payloadDir: 'dist/runtime',
              payloads: ['current.css', 'current.js'],
            },
          ),
        },
        { name: 'dist/runtime/current.css', data: '/* v0.2.8 css */' },
        { name: 'dist/runtime/current.js', data: '/* v0.2.8 js */' },
        { name: 'install.sh', data: '#!/usr/bin/env bash\n' },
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
        extraAssets = [],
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
              assets,
            }),
          },
          [zipUrl]: { body: zipBuf },
          [sumsUrl]: { body: actualSums },
          [sigUrl]: { body: actualSig },
        };
      };

      // 2) fetchLatestRelease exported and works with injected requestFn
      const fetched = await updater.fetchLatestRelease(
        'Django9944/antigravity-theme',
        'macos',
        makeMockRequest(makeSignedReleaseRoutes()),
      );
      assert.equal(fetched.assetName, 'antigravity-theme-v0.2.8-macos.zip');
      assert.ok(fetched.signatureUrl?.endsWith('/SHA256SUMS.txt.sig'));

      // 3) Missing signature, tampered SHA256SUMS, bad signature, rogue key, missing local keys -> zero files written
      const failBeforeWriteCases = [
        ['missing signature', makeSignedReleaseRoutes({ includeSig: false }), localManifest],
        [
          'tampered signature',
          makeSignedReleaseRoutes({ sigText: `${Buffer.alloc(64, 7).toString('base64')}\n` }),
          localManifest,
        ],
        [
          '1-byte tampered SHA256SUMS',
          (() => {
            const zipBuf = buildStoreZip(goodZipEntries());
            const rawSums = Buffer.from(`${sha256(zipBuf)}  antigravity-theme-v0.2.8-macos.zip\n`, 'utf8');
            const sig = signBytes(kpPrimary, rawSums);
            const tampered = Buffer.concat([rawSums, Buffer.from(' ')]);
            return makeSignedReleaseRoutes({ zipBuf, sumsBuf: tampered, sigText: sig });
          })(),
          localManifest,
        ],
        ['rogue signing key', makeSignedReleaseRoutes({ signingKey: kpRogue }), localManifest],
        ['empty local releaseSigningKeys', makeSignedReleaseRoutes(), { ...localManifest, releaseSigningKeys: [] }],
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
              requestFn: makeMockRequest(routes),
            }),
          (err) => err && err.exitCode === 4,
          label,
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
              requestFn: makeMockRequest(routes),
            }),
          (err) => err && err.exitCode === 4,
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
              requestFn: makeMockRequest(routes),
            }),
          (err) => err && err.exitCode === 4,
        );
        assert.deepEqual(fs.readdirSync(wd), []);
      }

      // 6) Hostile ZIPs (../ traversal & symlink) and hostile manifests / extra files -> reject & clean up
      const hostileArchiveCases = [
        ['zip path traversal', buildStoreZip([...goodZipEntries(), { name: '../escape.txt', data: 'pwn' }])],
        [
          'zip symlink entry',
          buildStoreZip([
            ...goodZipEntries(),
            { name: 'leak.txt', data: '/etc/passwd', externalAttributes: 0o120777 << 16 },
          ]),
        ],
        ['missing manifest', buildStoreZip([{ name: 'dist/runtime/current.css', data: 'x' }])],
        [
          'version type error',
          buildStoreZip(
            goodZipEntries({ version: 123, hookVersion: 'v2', payloadDir: 'dist/runtime', payloads: ['current.css'] }),
          ),
        ],
        [
          'version tag mismatch',
          buildStoreZip(
            goodZipEntries({
              version: 'v9.9.9',
              hookVersion: 'v2',
              payloadDir: 'dist/runtime',
              payloads: ['current.css'],
            }),
          ),
        ],
        [
          'invalid hookVersion',
          buildStoreZip(
            goodZipEntries({
              version: 'v0.2.8',
              hookVersion: 'bad',
              payloadDir: 'dist/runtime',
              payloads: ['current.css'],
            }),
          ),
        ],
        [
          'evil payloadDir traversal',
          buildStoreZip(
            goodZipEntries({
              version: 'v0.2.8',
              hookVersion: 'v2',
              payloadDir: '../outside',
              payloads: ['current.css'],
            }),
          ),
        ],
        [
          'evil payloadDir absolute',
          buildStoreZip(
            goodZipEntries({ version: 'v0.2.8', hookVersion: 'v2', payloadDir: '/tmp', payloads: ['current.css'] }),
          ),
        ],
        [
          'evil payloads entry',
          buildStoreZip(
            goodZipEntries({
              version: 'v0.2.8',
              hookVersion: 'v2',
              payloadDir: 'dist/runtime',
              payloads: ['../evil.js'],
            }),
          ),
        ],
        [
          'unauthorized payload file',
          buildStoreZip(
            goodZipEntries({ version: 'v0.2.8', hookVersion: 'v2', payloadDir: 'dist/runtime', payloads: ['evil.js'] }),
          ),
        ],
        [
          'non-array payloads',
          buildStoreZip(
            goodZipEntries({
              version: 'v0.2.8',
              hookVersion: 'v2',
              payloadDir: 'dist/runtime',
              payloads: 'current.css',
            }),
          ),
        ],
        [
          'file outside platform allowlist',
          buildStoreZip([...goodZipEntries(), { name: 'extra.sh', data: 'echo rogue' }]),
        ],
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
              requestFn: makeMockRequest(routes),
            }),
          (err) => err && (err.exitCode === 4 || /unsafe|符号链接|越界|\.\./i.test(err.message)),
          label,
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
          requestFn: makeMockRequest(routes),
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
              platform: 'macos',
            }),
          (err) => err && err.exitCode === 4,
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
              payloads: ['current.css', 'current.js'],
            }),
          },
          { name: 'engine-files.json', data: '{"schema":1}\n' },
          { name: 'dist/runtime/current.css', data: '/* v0.5.0 css */' },
          { name: 'dist/runtime/current.js', data: '/* v0.5.0 js */' },
          ...(plat === 'macos'
            ? [
                { name: 'install.sh', data: '#!/usr/bin/env bash\n' },
                { name: 'lib/paths.sh', data: '#!/usr/bin/env bash\n' },
                { name: 'i18n/en.sh', data: '#!/usr/bin/env bash\n' },
                { name: 'i18n/zh.sh', data: '#!/usr/bin/env bash\n' },
              ]
            : [
                { name: 'install.ps1', data: 'Write-Output "ok"\n' },
                { name: 'lib/paths.ps1', data: '$ErrorActionPreference = "Stop"\n' },
                { name: 'i18n/en.ps1', data: '$MsgOk = "ok"\n' },
                { name: 'i18n/zh.ps1', data: '$MsgOk = "正常"\n' },
              ]),
        ];

        for (const plat of ['macos', 'windows']) {
          const wd = path.join(tmpDir, `upd-transitional-${plat}`);
          fs.mkdirSync(wd, { recursive: true });
          const routes = makeSignedReleaseRoutes({
            tag: 'v0.5.0',
            zipName: `antigravity-theme-v0.5.0-${plat}.zip`,
            zipBuf: buildStoreZip(transitionalEntries(plat)),
            signingKey: kpPrimary,
          });
          const dl = await updater.downloadRelease({
            workDir: wd,
            manifest: localManifest,
            platform: plat,
            requestFn: makeMockRequest(routes),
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
                  payloads: ['current.css', 'current.js'],
                }),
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
            signingKey: kpPrimary,
          });
          const fullDl = await updater.downloadRelease({
            workDir: fullWd,
            manifest: { ...localManifest, version: 'v0.3.5', hookVersion: 'v3' },
            platform: plat,
            requestFn: makeMockRequest(fullRoutes),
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
            (err) => err && err.exitCode === 4,
          );
          assert.throws(
            () =>
              updater.applyUpdate(dl.stagingDir, path.join(tmpDir, `upd-trans-bad-repo-${plat}`), [], {
                platform: plat,
              }),
            (err) => err && err.exitCode === 4,
          );
          assert.throws(
            () =>
              updater.copyDirContents(dl.stagingDir, path.join(tmpDir, `upd-trans-bad-copy-${plat}`), platformConst),
            (err) => err && err.exitCode === 4,
          );
        }
      }
    },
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
      ['lib/paths.sh', 'linux'],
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
      path.join(stageDir, 'dist', 'runtime'),
    ]) {
      fs.mkdirSync(d, { recursive: true });
    }

    const oldFiles = {
      manifest: JSON.stringify({
        version: 'v0.3.0',
        hookVersion: 'v3',
        payloadDir: 'dist/runtime',
        payloads: ['current.css', 'current.js'],
      }),
      updater: '// updater v0.3.0\n',
      css: '/* old css */',
      js: '/* old js */',
      license: 'MIT old',
    };
    const newFiles = {
      manifest: JSON.stringify({
        version: 'v0.3.1',
        hookVersion: 'v3',
        payloadDir: 'dist/runtime',
        payloads: ['current.css', 'current.js'],
      }),
      updater: '// updater v0.3.1\n',
      css: '/* new css */',
      js: '/* new js */',
      license: 'MIT new',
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
          },
        }),
      /simulated disk failure/,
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
      'rollback must clean repo temp files',
    );
    assert.ok(
      !listAll(userTheme).some((n) => n.includes('.agt-stage-') || n.includes('.agt-bak-')),
      'rollback must clean userTheme temp files',
    );

    // 2) Success path commits manifest.json strictly last and cleans all temp/backup files
    const commitOrder = [];
    const resManifest = updater.applyUpdate(stageDir, repoDir, [userTheme], {
      platform: 'macos',
      onBeforeCommitFile: (op) => commitOrder.push(op.relPath),
    });
    assert.equal(resManifest.version, 'v0.3.1');
    assert.equal(commitOrder[commitOrder.length - 1], 'manifest.json', 'manifest.json must be committed last');
    assert.equal(fs.readFileSync(path.join(repoDir, 'manifest.json'), 'utf8'), newFiles.manifest);
    assert.equal(fs.readFileSync(path.join(repoDir, 'core', 'updater.js'), 'utf8'), newFiles.updater);
    assert.equal(fs.readFileSync(path.join(userTheme, 'current.css'), 'utf8'), newFiles.css);
    assert.ok(!listAll(repoDir).some((n) => n.includes('.agt-stage-') || n.includes('.agt-bak-')));
    assert.ok(!listAll(userTheme).some((n) => n.includes('.agt-stage-') || n.includes('.agt-bak-')));
  });

  const UPSTREAM_ZIP_URL =
    'https://storage.googleapis.com/antigravity-public/antigravity-hub/2.36.0-5596661662220288/darwin-arm/Antigravity.zip';
  const upstreamYaml = (overrides = {}) => {
    const o = {
      version: '2.36.0',
      url: UPSTREAM_ZIP_URL,
      sha512: '3Wyy14SRrQi7YMIX4i8wQOYah/FMZznv8Jf6cBCAtN/FErto5HgM7ruU/asuMib98iT63DEL3TjKEIIYGOQwmQ==',
      size: '215731561',
      ...overrides,
    };
    return [
      `version: ${o.version}`,
      'files:',
      `  - url: ${o.url}`,
      `    sha512: ${o.sha512}`,
      `    size: ${o.size}`,
      'path: Antigravity.zip',
      `sha512: ${o.sha512}`,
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
        upstreamYaml({
          url: 'https://storage.googleapis.com.evil.example/antigravity-public/antigravity-hub/2.36.0-1/x.zip',
        }),
        /allowlist/,
      ],
      [
        'credentials in URL',
        upstreamYaml({
          url: 'https://user:pw@storage.googleapis.com/antigravity-public/antigravity-hub/2.36.0-1/x.zip',
        }),
        /credentials/,
      ],
      [
        'path outside the hub prefix',
        upstreamYaml({ url: 'https://storage.googleapis.com/other-bucket/antigravity-hub/2.36.0-1/x.zip' }),
        /outside/,
      ],
      ['non-SemVer version', upstreamYaml({ version: 'latest' }), /invalid version/],
      ['two-part version', upstreamYaml({ version: '2.36' }), /invalid version/],
      ['build id for another version', upstreamYaml({ version: '2.37.0' }), /build id/],
      ['missing sha512', upstreamYaml({ sha512: '' }), /sha512/],
      ['truncated sha512', upstreamYaml({ sha512: 'abc==' }), /sha512/],
      ['zero size', upstreamYaml({ size: '0' }), /size/],
      ['oversized package', upstreamYaml({ size: String(MAX_HOST_PACKAGE_BYTES + 1) }), /size/],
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
        opts({ [UPSTREAM_ZIP_URL]: { statusCode: 200, chunks: [payload.subarray(0, 5), payload.subarray(5)] } }),
      );
      assert.deepEqual(fs.readFileSync(dl('ok')), payload);

      const failures = [
        ['short body', { [UPSTREAM_ZIP_URL]: { statusCode: 200, chunks: [payload.subarray(1)] } }, /expected/],
        ['oversized body', { [UPSTREAM_ZIP_URL]: { statusCode: 200, chunks: [payload, 'x'] } }, /declared size/],
        [
          'sha512 mismatch',
          { [UPSTREAM_ZIP_URL]: { statusCode: 200, chunks: [Buffer.from(payload).fill(0x41)] } },
          /sha512/,
        ],
        ['non-2xx', { [UPSTREAM_ZIP_URL]: { statusCode: 403, chunks: [] } }, /HTTP 403/],
        [
          'redirect to another host',
          { [UPSTREAM_ZIP_URL]: { statusCode: 302, headers: { location: 'https://evil.example.com/a.zip' } } },
          /allowlist/,
        ],
        [
          'redirect to http',
          {
            [UPSTREAM_ZIP_URL]: { statusCode: 302, headers: { location: UPSTREAM_ZIP_URL.replace('https:', 'http:') } },
          },
          /non-https/,
        ],
        [
          'redirect loop',
          { [UPSTREAM_ZIP_URL]: { statusCode: 302, headers: { location: UPSTREAM_ZIP_URL } } },
          /Too many redirects/,
        ],
      ];
      for (const [label, routes, pattern] of failures) {
        const target = dl(label.replace(/\W+/g, '-'));
        await assert.rejects(() => downloadVerified(UPSTREAM_ZIP_URL, target, expected, opts(routes)), pattern, label);
        assert.equal(fs.existsSync(target), false, `${label}: failed download must be deleted`);
      }

      const yamlUrl =
        'https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-arm64-mac.yml';
      const yamlHost = ['antigravity-hub-auto-updater-974169037036.us-central1.run.app'];
      const big = { [yamlUrl]: { statusCode: 200, chunks: ['x'.repeat(600), 'y'.repeat(600)] } };
      await assert.rejects(
        () => fetchBuffer(yamlUrl, { allowedHosts: yamlHost, maxBytes: 1024, requestFn: upstreamMock(big) }),
        /limit/,
      );
      const declared = { [yamlUrl]: { statusCode: 200, headers: { 'content-length': '4096' }, chunks: [] } };
      await assert.rejects(
        () => fetchBuffer(yamlUrl, { allowedHosts: yamlHost, maxBytes: 1024, requestFn: upstreamMock(declared) }),
        /declares/,
      );
      const okYaml = { [yamlUrl]: { statusCode: 200, chunks: [upstreamYaml()] } };
      const buf = await fetchBuffer(yamlUrl, {
        allowedHosts: yamlHost,
        maxBytes: 1024,
        requestFn: upstreamMock(okYaml),
      });
      assert.equal(parseUpstreamChannel(buf.toString('utf8'), 'mac_arm64').version, '2.36.0');
    },
  );

  const zipAvailable =
    !spawnSync('zip', ['-v'], { stdio: 'ignore' }).error && !spawnSync('unzip', ['-v'], { stdio: 'ignore' }).error;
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
      assert.equal(
        spawnSync('zip', ['-q', '-r', zipPath, 'Antigravity.app'], { cwd: path.join(work, 'src') }).status,
        0,
      );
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
      assert.equal(
        spawnSync('zip', ['-q', '-r', '-y', linkZip, 'Antigravity.app'], { cwd: path.join(work, 'link-src') }).status,
        0,
      );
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
          candidateHints: [hostile, 'L2: ok'],
        },
      },
      'https://github.com/Django9944/antigravity-theme/pull/99',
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
} finally {
  finish();
}
