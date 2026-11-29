#!/usr/bin/env node
'use strict';

process.noAsar = true;

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'manifest.json');
const TRUSTED_DOWNLOAD_HOSTS = new Set([
    'api.github.com',
    'github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com',
    'codeload.github.com',
    'uploads.github.com'
]);
const DEFAULT_MAX_META_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function assertTrustedHttpsUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || ''));
    } catch {
        throw new Error(`无效的更新 URL: ${String(rawUrl || '')}`);
    }
    if (parsed.protocol !== 'https:') {
        throw new Error(`拒绝非 HTTPS 更新请求 (${parsed.protocol}): ${parsed.toString()}`);
    }
    if (parsed.username || parsed.password) {
        throw new Error(`拒绝包含内嵌凭证的更新 URL: ${parsed.hostname}`);
    }
    if (!TRUSTED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
        throw new Error(`拒绝未授权的更新域名 (${parsed.hostname}): ${parsed.toString()}`);
    }
    return parsed;
}

function sanitizeAssetFileName(rawName) {
    const name = String(rawName || '');
    if (
        !name ||
        name === '.' ||
        name === '..' ||
        name.includes('\0') ||
        name.includes('/') ||
        name.includes('\\') ||
        path.basename(name) !== name
    ) {
        throw new Error(`远端资产文件名不安全: ${name}`);
    }
    return name;
}

function assertSafeStagingTree(rootDir) {
    if (!fs.existsSync(rootDir)) {
        throw new Error(`解压目录不存在: ${rootDir}`);
    }
    const rootLstat = fs.lstatSync(rootDir);
    if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
        throw new Error(`临时解压根目录必须是普通目录且不允许为符号链接: ${rootDir}`);
    }
    const realRoot = fs.realpathSync(rootDir);

    function walk(curDir) {
        for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
            const fullPath = path.join(curDir, entry.name);
            const lst = fs.lstatSync(fullPath);
            if (lst.isSymbolicLink()) {
                throw new Error(`检测到符号链接，已拒绝继续处理: ${fullPath}`);
            }
            const realEntry = fs.realpathSync(fullPath);
            if (realEntry !== realRoot && !realEntry.startsWith(realRoot + path.sep)) {
                throw new Error(`检测到路径越界逃逸: ${fullPath}`);
            }
            if (lst.isDirectory()) {
                walk(fullPath);
            } else if (!lst.isFile()) {
                throw new Error(`检测到非普通文件条目: ${fullPath}`);
            }
        }
    }
    walk(rootDir);
}

function loadManifest(manifestPath = MANIFEST_PATH) {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

function parseSemver(tag) {
    const clean = String(tag || '').trim().replace(/^[vV]/, '').split('-')[0];
    const parts = clean.split('.').map((n) => parseInt(n, 10));
    if (parts.length === 0 || parts.some((n) => Number.isNaN(n))) return null;
    while (parts.length < 3) parts.push(0);
    return parts.slice(0, 3);
}

function compareSemver(a, b) {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    if (!pa || !pb) {
        return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase() ? 0 : -1;
    }
    for (let i = 0; i < 3; i++) {
        if (pa[i] > pb[i]) return 1;
        if (pa[i] < pb[i]) return -1;
    }
    return 0;
}

function parseSha256Sums(text) {
    const map = Object.create(null);
    for (const rawLine of String(text || '').split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const m = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
        if (m) {
            map[path.basename(m[2].trim())] = m[1].toLowerCase();
        }
    }
    return map;
}

function sha256File(filePath) {
    const hash = crypto.createHash('sha256');
    const buf = fs.readFileSync(filePath);
    hash.update(buf);
    return hash.digest('hex').toLowerCase();
}

function verifyFileSha256(filePath, checksumsText, expectedFileName) {
    const sums = parseSha256Sums(checksumsText);
    const key = path.basename(expectedFileName || filePath);
    const expected = sums[key];
    if (!expected) {
        return { ok: false, reason: `SHA256SUMS.txt 中未找到 ${key}`, actual: null, expected: null };
    }
    const actual = sha256File(filePath);
    return {
        ok: actual === expected,
        reason: actual === expected ? 'OK' : `SHA256 不匹配 (expected=${expected}, actual=${actual})`,
        actual,
        expected
    };
}

function extractReleaseSummary(bodyText, maxLines = 8) {
    const lines = String(bodyText || '').split(/\r?\n/);
    const picked = [];
    let inStopSection = false;
    for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (/^###\s+🚀|^###\s+🔒|^<details>|^<\/details>|^<summary>/.test(line)) {
            inStopSection = true;
            continue;
        }
        if (/^##\s+Antigravity (?:Custom Themes|Theme)/i.test(line)) continue;
        if (/^\*\*Full Changelog\*\*/i.test(line)) continue;
        if (inStopSection) continue;
        if (/^(?:###\s+|[-*]\s+|\d+\.\s+)/.test(line)) {
            picked.push(line);
            if (picked.length >= maxLines) break;
        }
    }
    return picked;
}

function decideUpdateMode({ oldHookVersion, newHookVersion, asarState }) {
    const oldVer = String(oldHookVersion || 'v1');
    const newVer = String(newHookVersion || 'v1');
    const hookChanged = oldVer !== newVer;
    const expectedState = `PATCHED_${newVer.toUpperCase()}`;
    if (!hookChanged && asarState === expectedState) {
        return 'hot';
    }
    return 'full';
}

function assertChecksumPresent(rel) {
    if (!rel || !rel.checksumUrl) {
        const tag = rel && rel.tag ? rel.tag : '<unknown>';
        throw new Error(`远端 Release ${tag} 缺少 SHA256SUMS.txt 校验文件，已拒绝更新`);
    }
}

function atomicCopyFile(srcPath, dstPath, { executableOnUnix = false } = {}) {
    const dir = path.dirname(dstPath);
    const base = path.basename(dstPath);
    const tmpPath = path.join(dir, `.${base}.tmp.${process.pid}.${Date.now()}`);
    try {
        fs.copyFileSync(srcPath, tmpPath);
        if (executableOnUnix && process.platform !== 'win32') {
            try {
                fs.chmodSync(tmpPath, 0o755);
            } catch {}
        }
        fs.renameSync(tmpPath, dstPath);
    } catch (err) {
        try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {}
        throw err;
    }
}

function httpGetBuffer(
    url,
    maxRedirects = 5,
    timeoutMs = 15000,
    maxBytes = DEFAULT_MAX_META_BYTES,
    requestFn = https.get
) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const finishError = (err) => {
            if (settled) return;
            settled = true;
            reject(err);
        };
        const finishOk = (buf) => {
            if (settled) return;
            settled = true;
            resolve(buf);
        };

        let parsedUrl;
        try {
            parsedUrl = assertTrustedHttpsUrl(url);
        } catch (err) {
            return finishError(err);
        }

        const req = requestFn(
            parsedUrl.toString(),
            {
                headers: {
                    'User-Agent': 'Antigravity-Theme-Updater',
                    Accept: 'application/vnd.github+json'
                },
                timeout: timeoutMs
            },
            (res) => {
                if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                    res.resume();
                    if (maxRedirects <= 0) {
                        return finishError(new Error('HTTP 重定向次数过多'));
                    }
                    let nextUrl;
                    try {
                        nextUrl = new URL(res.headers.location, parsedUrl.toString()).toString();
                        assertTrustedHttpsUrl(nextUrl);
                    } catch (err) {
                        return finishError(err);
                    }
                    settled = true;
                    return resolve(httpGetBuffer(nextUrl, maxRedirects - 1, timeoutMs, maxBytes, requestFn));
                }
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    res.resume();
                    return finishError(new Error(`HTTP ${res.statusCode}: ${url}`));
                }
                const contentLenHeader = res.headers && res.headers['content-length'];
                if (contentLenHeader !== undefined) {
                    const declaredLen = Number(contentLenHeader);
                    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
                        res.resume();
                        const err = new Error(`响应声明体积 (${declaredLen} bytes) 超过上限 (${maxBytes} bytes): ${url}`);
                        if (typeof req.destroy === 'function') req.destroy();
                        return finishError(err);
                    }
                }
                const chunks = [];
                let totalBytes = 0;
                res.on('data', (c) => {
                    if (settled) return;
                    totalBytes += c.length;
                    if (totalBytes > maxBytes) {
                        const err = new Error(`响应体积超过上限 (${maxBytes} bytes): ${url}`);
                        if (typeof res.destroy === 'function') res.destroy();
                        if (typeof req.destroy === 'function') req.destroy();
                        return finishError(err);
                    }
                    chunks.push(c);
                });
                res.on('end', () => finishOk(Buffer.concat(chunks)));
            }
        );
        req.on('timeout', () => {
            const err = new Error(`请求超时 (${timeoutMs}ms): ${url}`);
            if (typeof req.destroy === 'function') req.destroy(err);
            finishError(err);
        });
        req.on('error', finishError);
    });
}

async function fetchLatestRelease(repo, platformHint) {
    const cleanRepo = String(repo || '').trim();
    if (!REPO_SLUG_RE.test(cleanRepo)) {
        throw new Error(`无效的仓库标识: ${cleanRepo}`);
    }
    const apiUrl = `https://api.github.com/repos/${cleanRepo}/releases/latest`;
    const buf = await httpGetBuffer(apiUrl, 5, 15000, DEFAULT_MAX_META_BYTES);
    const data = JSON.parse(buf.toString('utf8'));
    const assets = Array.isArray(data.assets) ? data.assets : [];

    const plat = platformHint || (process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'universal');
    const zipAsset =
        assets.find((a) => a.name && a.name.endsWith(`-${plat}.zip`)) ||
        assets.find((a) => a.name && a.name.endsWith('-universal.zip')) ||
        assets.find((a) => a.name && a.name.endsWith('.zip')) ||
        null;
    const sumAsset = assets.find((a) => a.name === 'SHA256SUMS.txt') || null;

    return {
        tag: String(data.tag_name || ''),
        publishedAt: data.published_at ? String(data.published_at).slice(0, 10) : '近期',
        htmlUrl: String(data.html_url || `https://github.com/${repo}/releases/latest`),
        body: String(data.body || ''),
        assetName: zipAsset ? zipAsset.name : null,
        assetUrl: zipAsset ? zipAsset.browser_download_url : null,
        checksumUrl: sumAsset ? sumAsset.browser_download_url : null
    };
}

function extractZip(zipPath, destDir) {
    fs.mkdirSync(destDir, { recursive: true });
    if (process.platform === 'win32') {
        const tarRes = spawnSync('tar.exe', ['-xf', zipPath, '-C', destDir], { encoding: 'utf8' });
        if (tarRes.status !== 0) {
            const psRes = spawnSync(
                'powershell.exe',
                ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`],
                { encoding: 'utf8' }
            );
            if (psRes.status !== 0) {
                throw new Error(`解压 ZIP 失败: ${psRes.stderr || tarRes.stderr}`);
            }
        }
    } else {
        const res = spawnSync('unzip', ['-oq', zipPath, '-d', destDir], { encoding: 'utf8' });
        if (res.status !== 0) {
            throw new Error(`unzip 解压失败: ${res.stderr}`);
        }
    }
    try {
        assertSafeStagingTree(destDir);
    } catch (err) {
        try {
            fs.rmSync(destDir, { recursive: true, force: true });
        } catch {}
        throw err;
    }
}

function copyRecursive(curSrc, curDst) {
    fs.mkdirSync(curDst, { recursive: true });
    for (const entry of fs.readdirSync(curSrc, { withFileTypes: true })) {
        const srcPath = path.join(curSrc, entry.name);
        const dstPath = path.join(curDst, entry.name);
        if (entry.isDirectory()) {
            copyRecursive(srcPath, dstPath);
        } else if (entry.isFile()) {
            const isUnixExec = entry.name.endsWith('.sh') || entry.name.endsWith('.command');
            atomicCopyFile(srcPath, dstPath, { executableOnUnix: isUnixExec });
        }
    }
}

function copyDirContents(srcDir, dstDir) {
    assertSafeStagingTree(srcDir);
    copyRecursive(srcDir, dstDir);
}

function resolvePayloadSource(repoDir, manifest, fileName) {
    const payloadDir = manifest && typeof manifest.payloadDir === 'string' && manifest.payloadDir.trim()
        ? manifest.payloadDir.trim()
        : '';
    const candidates = [
        payloadDir ? path.join(repoDir, payloadDir, fileName) : '',
        path.join(repoDir, 'dist', 'runtime', fileName),
        path.join(repoDir, fileName)
    ].filter(Boolean);
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

function resolveStagingRoot(stagingDir) {
    if (fs.existsSync(path.join(stagingDir, 'manifest.json'))) {
        return stagingDir;
    }
    const entries = fs.readdirSync(stagingDir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.'));
    if (entries.length === 1 && entries[0].isDirectory()) {
        const nested = path.join(stagingDir, entries[0].name);
        if (fs.existsSync(path.join(nested, 'manifest.json'))) {
            return nested;
        }
    }
    return stagingDir;
}

async function runCli() {
    const args = process.argv.slice(2);
    const cmd = args[0];
    const manifest = loadManifest();

    if (cmd === 'check') {
        const platIdx = args.indexOf('--platform');
        const plat = platIdx >= 0 ? args[platIdx + 1] : undefined;
        const rel = await fetchLatestRelease(manifest.repo, plat);
        const hasUpdate = Boolean(rel.tag) && compareSemver(rel.tag, manifest.version) > 0;
        const out = {
            repo: manifest.repo,
            currentVersion: manifest.version,
            remoteTag: rel.tag,
            hasUpdate,
            publishedAt: rel.publishedAt,
            htmlUrl: rel.htmlUrl,
            assetName: rel.assetName,
            assetUrl: rel.assetUrl,
            checksumUrl: rel.checksumUrl,
            summary: extractReleaseSummary(rel.body, 8)
        };
        console.log(JSON.stringify(out, null, 2));
        return;
    }

    if (cmd === 'download') {
        const workDir = args[1];
        if (!workDir) throw new Error('download 需要提供临时工作目录路径');
        const platIdx = args.indexOf('--platform');
        const plat = platIdx >= 0 ? args[platIdx + 1] : undefined;

        const rel = await fetchLatestRelease(manifest.repo, plat);
        if (!rel.assetUrl || !rel.assetName) {
            throw new Error(`远端 Release ${rel.tag} 未找到可下载的 ZIP 资产`);
        }
        assertChecksumPresent(rel);

        fs.mkdirSync(workDir, { recursive: true });
        const safeAssetName = sanitizeAssetFileName(rel.assetName);
        const zipPath = path.join(workDir, safeAssetName);
        const zipBuf = await httpGetBuffer(rel.assetUrl, 5, 30000, DEFAULT_MAX_ARCHIVE_BYTES);
        fs.writeFileSync(zipPath, zipBuf);

        const sumsText = (await httpGetBuffer(rel.checksumUrl, 5, 15000, DEFAULT_MAX_META_BYTES)).toString('utf8');
        const v = verifyFileSha256(zipPath, sumsText, safeAssetName);
        if (!v.ok) {
            throw new Error(`下载包完整性校验失败: ${v.reason}`);
        }
        const verified = true;
        const zipSha = v.actual;

        const rawStagingDir = path.join(workDir, 'staging');
        extractZip(zipPath, rawStagingDir);
        const stagingDir = resolveStagingRoot(rawStagingDir);

        const newManifestPath = path.join(stagingDir, 'manifest.json');
        const newManifest = fs.existsSync(newManifestPath) ? loadManifest(newManifestPath) : {};
        const oldHookVersion = manifest.hookVersion || 'v1';
        const newHookVersion = newManifest.hookVersion || 'v1';

        console.log(
            JSON.stringify(
                {
                    remoteTag: rel.tag,
                    oldVersion: manifest.version,
                    newVersion: newManifest.version || rel.tag,
                    oldHookVersion,
                    newHookVersion,
                    hookChanged: oldHookVersion !== newHookVersion,
                    checksumVerified: verified,
                    zipSha256: zipSha,
                    stagingDir
                },
                null,
                2
            )
        );
        return;
    }

    if (cmd === 'apply') {
        const stagingDir = args[1];
        const repoDir = args[2];
        const themeDirs = args.slice(3).filter(Boolean);
        if (!stagingDir || !repoDir) {
            throw new Error('apply 需要提供 <stagingDir> <repoDir> [themeDirs...]');
        }
        copyDirContents(stagingDir, repoDir);
        const newManifestPath = path.join(repoDir, 'manifest.json');
        const newManifest = fs.existsSync(newManifestPath) ? loadManifest(newManifestPath) : manifest;
        const payloads = newManifest.payloads || ['current.css', 'current.js'];

        for (const dir of themeDirs) {
            fs.mkdirSync(dir, { recursive: true });
            for (const f of payloads) {
                const src = resolvePayloadSource(repoDir, newManifest, f);
                if (src) {
                    atomicCopyFile(src, path.join(dir, f));
                }
            }
        }
        console.log('APPLY_OK');
        return;
    }

    throw new Error(`未知命令: ${cmd || '<empty>'}（支持 check / download / apply）`);
}

if (require.main === module) {
    runCli().catch((err) => {
        console.error(err && err.message ? err.message : String(err));
        process.exit(1);
    });
} else {
    module.exports = {
        TRUSTED_DOWNLOAD_HOSTS,
        DEFAULT_MAX_META_BYTES,
        DEFAULT_MAX_ARCHIVE_BYTES,
        parseSemver,
        compareSemver,
        parseSha256Sums,
        verifyFileSha256,
        decideUpdateMode,
        assertChecksumPresent,
        assertTrustedHttpsUrl,
        sanitizeAssetFileName,
        assertSafeStagingTree,
        httpGetBuffer,
        atomicCopyFile,
        copyDirContents,
        extractReleaseSummary,
        resolvePayloadSource,
        resolveStagingRoot
    };
}
