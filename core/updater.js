#!/usr/bin/env node
// @ts-check
'use strict';

/** @type {NodeJS.Process & { noAsar?: boolean }} */ (process).noAsar = true;

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'manifest.json');
const ENGINE_FILES_PATH = path.join(ROOT_DIR, 'engine-files.json');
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
const MAX_ZIP_ENTRIES = 10000;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TAG_VERSION_RE = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;
const HOOK_VERSION_RE = /^v\d+$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const VALID_ENGINE_ROLES = new Set(['engine', 'dist', 'docs', 'wrapper']);
const VALID_ENGINE_PLATFORMS = new Set(['all', 'macos', 'windows']);

/**
 * Loads and validates the single-source engine-files.json manifest.
 * @param {string} [rootDir]
 * @returns {{ schema: number, runtimeExempt: string[], entries: Array<{ path: string, role: string, platform: string }> }}
 */
function loadEngineFilesManifest(rootDir = ROOT_DIR) {
    const targetPath = rootDir === ROOT_DIR ? ENGINE_FILES_PATH : path.join(rootDir, 'engine-files.json');
    const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    if (parsed?.schema !== 1 || !Array.isArray(parsed.runtimeExempt) || !Array.isArray(parsed.entries)) {
        throw new Error(`Invalid engine-files.json schema: ${targetPath}`);
    }
    for (const entry of parsed.entries) {
        if (
            !entry ||
            typeof entry.path !== 'string' ||
            !entry.path ||
            !VALID_ENGINE_ROLES.has(entry.role) ||
            !VALID_ENGINE_PLATFORMS.has(entry.platform)
        ) {
            throw new Error(`Invalid engine-files.json entry: ${JSON.stringify(entry)}`);
        }
    }
    return parsed;
}

const ENGINE_FILES_MANIFEST = loadEngineFilesManifest(ROOT_DIR);

function selectBundleFiles(manifest, platform) {
    return Object.freeze(
        manifest.entries
            .filter(
                (entry) =>
                    VALID_ENGINE_ROLES.has(entry.role) &&
                    (platform === 'all' ? entry.platform === 'all' : entry.platform === 'all' || entry.platform === platform)
            )
            .map((entry) => entry.path)
    );
}

const DESKTOP_SHARED_FILES = selectBundleFiles(ENGINE_FILES_MANIFEST, 'all');
const MACOS_DESKTOP_FILES = selectBundleFiles(ENGINE_FILES_MANIFEST, 'macos');
const WINDOWS_DESKTOP_FILES = selectBundleFiles(ENGINE_FILES_MANIFEST, 'windows');
const ALLOWED_PAYLOAD_DIR = 'dist/runtime';
const ALLOWED_PAYLOAD_FILES = Object.freeze(['current.css', 'current.js']);
const MACOS_DESKTOP_FILE_SET = new Set(MACOS_DESKTOP_FILES);
const WINDOWS_DESKTOP_FILE_SET = new Set(WINDOWS_DESKTOP_FILES);
const TRANSITIONAL_SHARED_FILES = new Set(['engine-files.json']);
const CORE_MODULE_PREFIX_RE = /^core\/[a-z0-9-]+\.js$/;
const MACOS_MODULE_PREFIX_RE = /^(?:lib|i18n)\/[a-z0-9-]+\.sh$/;
const WINDOWS_MODULE_PREFIX_RE = /^(?:lib|i18n)\/[a-z0-9-]+\.ps1$/;

class VerificationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'VerificationError';
        this.exitCode = 4;
    }
}

class PayloadIntegrityError extends Error {
    constructor(message) {
        super(message);
        this.name = 'PayloadIntegrityError';
        this.exitCode = 6;
    }
}

class WriteLockTimeoutError extends Error {
    constructor(message) {
        super(message);
        this.name = 'WriteLockTimeoutError';
        this.exitCode = 1;
    }
}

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
        throw new VerificationError(`远端资产文件名不安全: ${name}`);
    }
    return name;
}

function normalizePlatform(platformHint, { allowDefaultOnLinux = false } = {}) {
    if (platformHint !== undefined && platformHint !== null && String(platformHint).trim() !== '') {
        const clean = String(platformHint).trim().toLowerCase();
        if (clean === 'macos' || clean === 'darwin') return 'macos';
        if (clean === 'windows' || clean === 'win32') return 'windows';
        return null;
    }
    if (process.platform === 'darwin') return 'macos';
    if (process.platform === 'win32') return 'windows';
    return allowDefaultOnLinux ? 'macos' : null;
}

function getPlatformAllowlist(platformHint, { allowDefaultOnLinux = false } = {}) {
    const plat = normalizePlatform(platformHint, { allowDefaultOnLinux });
    if (plat === 'macos') return MACOS_DESKTOP_FILES;
    if (plat === 'windows') return WINDOWS_DESKTOP_FILES;
    throw new VerificationError(`不支持的更新目标平台: ${String(platformHint || process.platform)}`);
}

/**
 * Check whether a staged relative POSIX file path is permitted for a target desktop platform.
 * Combines exact legacy allowlists with controlled single-level transitional paths (`engine-files.json`, `lib/*`, `i18n/*`).
 * @param {string} relPosix
 * @param {string} [platformHint]
 * @param {{ allowDefaultOnLinux?: boolean }} [options]
 * @returns {boolean}
 */
function isAllowedUpdateFile(relPosix, platformHint, { allowDefaultOnLinux = false } = {}) {
    if (typeof relPosix !== 'string' || relPosix.length === 0) return false;
    if (relPosix.includes('\0') || relPosix.includes('\\') || relPosix.startsWith('/') || relPosix.endsWith('/')) {
        return false;
    }
    const segments = relPosix.split('/');
    if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
        return false;
    }
    const plat = normalizePlatform(platformHint, { allowDefaultOnLinux });
    if (!plat) return false;
    if (TRANSITIONAL_SHARED_FILES.has(relPosix) || CORE_MODULE_PREFIX_RE.test(relPosix)) return true;
    if (plat === 'macos') {
        return MACOS_DESKTOP_FILE_SET.has(relPosix) || MACOS_MODULE_PREFIX_RE.test(relPosix);
    }
    if (plat === 'windows') {
        return WINDOWS_DESKTOP_FILE_SET.has(relPosix) || WINDOWS_MODULE_PREFIX_RE.test(relPosix);
    }
    return false;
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

function readFdExact(fd, position, length) {
    const buf = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
        const n = fs.readSync(fd, buf, offset, length - offset, position + offset);
        if (n <= 0) break;
        offset += n;
    }
    return buf.subarray(0, offset);
}

function assertSafeZipArchive(zipPath) {
    const fd = fs.openSync(zipPath, 'r');
    try {
        const fileSize = fs.fstatSync(fd).size;
        if (fileSize < 22) {
            throw new VerificationError('更新包不是有效的 ZIP 归档（长度不足 22 字节）');
        }
        const tailLen = Math.min(fileSize, 22 + 0xffff);
        const tail = readFdExact(fd, fileSize - tailLen, tailLen);
        let eocd = tail.length - 22;
        while (eocd >= 0 && tail.readUInt32LE(eocd) !== 0x06054b50) {
            eocd--;
        }
        if (eocd < 0) {
            throw new VerificationError('更新包不是有效的 ZIP 归档（缺少 EOCD 记录）');
        }
        let entries = tail.readUInt16LE(eocd + 10);
        let cdSize = tail.readUInt32LE(eocd + 12);
        let cdOffset = tail.readUInt32LE(eocd + 16);
        if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
            const locator = eocd - 20;
            if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) {
                throw new VerificationError('ZIP64 定位记录缺失');
            }
            const recordOffset = Number(tail.readBigUInt64LE(locator + 8));
            const record = readFdExact(fd, recordOffset, 56);
            if (record.length < 56 || record.readUInt32LE(0) !== 0x06064b50) {
                throw new VerificationError('ZIP64 EOCD 记录缺失');
            }
            entries = Number(record.readBigUInt64LE(32));
            cdSize = Number(record.readBigUInt64LE(40));
            cdOffset = Number(record.readBigUInt64LE(48));
        }
        if (!Number.isFinite(entries) || entries > MAX_ZIP_ENTRIES) {
            throw new VerificationError(`更新包条目数过多 (${entries} > ${MAX_ZIP_ENTRIES})`);
        }
        if (!Number.isFinite(cdOffset) || !Number.isFinite(cdSize) || cdOffset + cdSize > fileSize) {
            throw new VerificationError('ZIP 中央目录越界');
        }
        const cd = readFdExact(fd, cdOffset, cdSize);
        let offset = 0;
        for (let i = 0; i < entries; i++) {
            if (offset + 46 > cd.length || cd.readUInt32LE(offset) !== 0x02014b50) {
                throw new VerificationError(`ZIP 中央目录记录 #${i} 无效`);
            }
            const nameLen = cd.readUInt16LE(offset + 28);
            const extraLen = cd.readUInt16LE(offset + 30);
            const commentLen = cd.readUInt16LE(offset + 32);
            if (offset + 46 + nameLen + extraLen + commentLen > cd.length) {
                throw new VerificationError(`ZIP 中央目录条目 #${i} 越界`);
            }
            const extAttr = cd.readUInt32LE(offset + 38);
            const name = cd.toString('utf8', offset + 46, offset + 46 + nameLen);
            if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
                throw new VerificationError(`拒绝不安全的 ZIP 条目路径: ${JSON.stringify(name)}`);
            }
            const trimmed = name.replace(/\/+$/, '');
            if (!trimmed || trimmed.split('/').some((seg) => seg === '..' || seg === '.')) {
                throw new VerificationError(`拒绝包含相对跳转的 ZIP 条目: ${JSON.stringify(name)}`);
            }
            if (((extAttr >>> 16) & 0o170000) === 0o120000) {
                throw new VerificationError(`检测到 ZIP 符号链接条目，已拒绝解压: ${name}`);
            }
            offset += 46 + nameLen + extraLen + commentLen;
        }
    } finally {
        fs.closeSync(fd);
    }
}

function loadManifest(manifestPath = MANIFEST_PATH) {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

function parseSemver(tag) {
    const clean = String(tag || '')
        .trim()
        .replace(/^[vV]/, '')
        .split('-')[0];
    const parts = clean.split('.').map((n) => parseInt(n, 10));
    if (parts.length === 0 || parts.some((n) => Number.isNaN(n))) return null;
    while (parts.length < 3) parts.push(0);
    return parts.slice(0, 3);
}

function compareSemver(a, b) {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    if (!pa || !pb) {
        return String(a || '')
            .trim()
            .toLowerCase() ===
            String(b || '')
                .trim()
                .toLowerCase()
            ? 0
            : -1;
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

function verifyChecksumsSignature(sumsBuffer, sigText, signingKeys) {
    if (!Buffer.isBuffer(sumsBuffer) || sumsBuffer.length === 0) {
        return { ok: false, keyId: null, reason: 'SHA256SUMS.txt 内容为空或格式无效' };
    }
    if (!Array.isArray(signingKeys) || signingKeys.length === 0) {
        return { ok: false, keyId: null, reason: '本地 manifest.json 未配置 releaseSigningKeys 公钥' };
    }
    const trimmed = String(sigText || '').trim();
    if (!trimmed || trimmed.length % 4 !== 0 || !BASE64_RE.test(trimmed)) {
        return { ok: false, keyId: null, reason: 'SHA256SUMS.txt.sig 不是有效的 base64 签名' };
    }
    const sigBuf = Buffer.from(trimmed, 'base64');
    if (sigBuf.length !== 64) {
        return { ok: false, keyId: null, reason: `Ed25519 签名长度必须为 64 字节，实际为 ${sigBuf.length}` };
    }

    let usableKeys = 0;
    for (const entry of signingKeys) {
        if (!entry || typeof entry !== 'object' || entry.algorithm !== 'ed25519' || typeof entry.publicKey !== 'string') {
            continue;
        }
        try {
            const keyObj = crypto.createPublicKey({
                key: Buffer.from(entry.publicKey, 'base64'),
                format: 'der',
                type: 'spki'
            });
            if (keyObj.asymmetricKeyType !== 'ed25519') continue;
            usableKeys++;
            if (crypto.verify(null, sumsBuffer, keyObj, sigBuf)) {
                return { ok: true, keyId: String(entry.id || '<unknown>'), reason: 'OK' };
            }
        } catch {}
    }
    if (usableKeys === 0) {
        return { ok: false, keyId: null, reason: '本地 manifest.json 中没有可用的 Ed25519 公钥' };
    }
    return { ok: false, keyId: null, reason: 'Ed25519 签名验证失败（签名无效或与本地公钥不匹配）' };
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
    if (!rel?.checksumUrl) {
        const tag = rel?.tag ? rel.tag : '<unknown>';
        throw new VerificationError(`远端 Release ${tag} 缺少 SHA256SUMS.txt 校验文件，已拒绝更新`);
    }
}

function assertSignaturePresent(rel) {
    if (!rel?.signatureUrl) {
        const tag = rel?.tag ? rel.tag : '<unknown>';
        throw new VerificationError(`远端 Release ${tag} 缺少 SHA256SUMS.txt.sig 签名文件，已拒绝更新`);
    }
}

function selectReleaseAsset(assets, tag, platformHint) {
    if (!Array.isArray(assets)) return null;
    const match = TAG_VERSION_RE.exec(String(tag || '').trim());
    if (!match) return null;
    const plat = normalizePlatform(platformHint);
    if (!plat) return null;
    const expectedName = `antigravity-theme-v${match[1]}-${plat}.zip`;
    return assets.find((a) => a && typeof a.name === 'string' && a.name === expectedName) || null;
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
        renameWithRetrySync(tmpPath, dstPath);
    } catch (err) {
        try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {}
        throw err;
    }
}

function httpGetBuffer(url, maxRedirects = 5, timeoutMs = 15000, maxBytes = DEFAULT_MAX_META_BYTES, requestFn = https.get) {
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
                const contentLenHeader = res.headers?.['content-length'];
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

async function fetchLatestRelease(repo, platformHint, requestFn = https.get) {
    const cleanRepo = String(repo || '').trim();
    if (!REPO_SLUG_RE.test(cleanRepo)) {
        throw new Error(`无效的仓库标识: ${cleanRepo}`);
    }
    const apiUrl = `https://api.github.com/repos/${cleanRepo}/releases/latest`;
    const buf = await httpGetBuffer(apiUrl, 5, 15000, DEFAULT_MAX_META_BYTES, requestFn);
    const data = JSON.parse(buf.toString('utf8'));
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const tag = String(data.tag_name || '').trim();

    const zipAsset = selectReleaseAsset(assets, tag, platformHint);
    const sumAsset = assets.find((a) => a && a.name === 'SHA256SUMS.txt') || null;
    const sigAsset = assets.find((a) => a && a.name === 'SHA256SUMS.txt.sig') || null;

    return {
        tag,
        publishedAt: data.published_at ? String(data.published_at).slice(0, 10) : '近期',
        htmlUrl: String(data.html_url || `https://github.com/${cleanRepo}/releases/latest`),
        body: String(data.body || ''),
        assetName: zipAsset ? zipAsset.name : null,
        assetUrl: zipAsset ? zipAsset.browser_download_url : null,
        checksumUrl: sumAsset ? sumAsset.browser_download_url : null,
        signatureUrl: sigAsset ? sigAsset.browser_download_url : null
    };
}

function extractZip(zipPath, destDir) {
    assertSafeZipArchive(zipPath);
    fs.mkdirSync(destDir, { recursive: true });
    try {
        if (process.platform === 'win32') {
            const tarRes = spawnSync('tar.exe', ['-xf', zipPath, '-C', destDir], { encoding: 'utf8' });
            if (tarRes.status !== 0) {
                const psRes = spawnSync(
                    'powershell.exe',
                    [
                        '-NoProfile',
                        '-ExecutionPolicy',
                        'Bypass',
                        '-Command',
                        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`
                    ],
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
        assertSafeStagingTree(destDir);
    } catch (err) {
        try {
            fs.rmSync(destDir, { recursive: true, force: true });
        } catch {}
        throw err;
    }
}

function validateUpdateManifest(candidate, expectedTag = null) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
        throw new VerificationError('新版本 manifest.json 格式无效（必须为 JSON 对象）');
    }
    if (typeof candidate.version !== 'string' || !TAG_VERSION_RE.test(candidate.version.trim())) {
        throw new VerificationError(`新版本 manifest.json version 字段无效: ${String(candidate.version)}`);
    }
    const cleanVersion = candidate.version.trim();
    if (expectedTag !== null && expectedTag !== undefined && cleanVersion !== String(expectedTag).trim()) {
        throw new VerificationError(`新版本 manifest.json version (${cleanVersion}) 与 Release 标签 (${String(expectedTag)}) 不一致`);
    }
    if (typeof candidate.hookVersion !== 'string' || !HOOK_VERSION_RE.test(candidate.hookVersion.trim())) {
        throw new VerificationError(`新版本 manifest.json hookVersion 字段无效: ${String(candidate.hookVersion)}`);
    }
    if (candidate.payloadDir !== ALLOWED_PAYLOAD_DIR) {
        throw new VerificationError(`新版本 manifest.json payloadDir 非法: ${String(candidate.payloadDir)}`);
    }
    if (!Array.isArray(candidate.payloads) || candidate.payloads.length === 0) {
        throw new VerificationError('新版本 manifest.json payloads 必须为非空数组');
    }
    const seen = new Set();
    for (const item of candidate.payloads) {
        if (typeof item !== 'string' || !ALLOWED_PAYLOAD_FILES.includes(item) || seen.has(item)) {
            throw new VerificationError(`新版本 manifest.json 包含非法或重复的 payload: ${String(item)}`);
        }
        seen.add(item);
    }
    return {
        ...candidate,
        version: cleanVersion,
        hookVersion: candidate.hookVersion.trim(),
        payloadDir: ALLOWED_PAYLOAD_DIR,
        payloads: [...candidate.payloads]
    };
}

function listRelativeFiles(rootDir) {
    const files = [];
    function walk(curDir) {
        for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
            const fullPath = path.join(curDir, entry.name);
            if (entry.isDirectory()) {
                walk(fullPath);
            } else if (entry.isFile()) {
                files.push(path.relative(rootDir, fullPath).split(path.sep).join('/'));
            }
        }
    }
    walk(rootDir);
    return files;
}

function assertStagingAllowlist(stagingDir, platformHint, { allowDefaultOnLinux = false } = {}) {
    assertSafeStagingTree(stagingDir);
    getPlatformAllowlist(platformHint, { allowDefaultOnLinux });
    const relFiles = listRelativeFiles(stagingDir);
    for (const rel of relFiles) {
        if (!isAllowedUpdateFile(rel, platformHint, { allowDefaultOnLinux })) {
            throw new VerificationError(`更新包包含平台白名单之外的文件: ${rel}`);
        }
    }
    return relFiles;
}

function copyDirContents(srcDir, dstDir, allowlist = null) {
    assertSafeStagingTree(srcDir);
    let predicate = null;
    if (typeof allowlist === 'function') {
        predicate = allowlist;
    } else if (typeof allowlist === 'string') {
        getPlatformAllowlist(allowlist);
        predicate = (relPosix) => isAllowedUpdateFile(relPosix, allowlist);
    } else if (allowlist === MACOS_DESKTOP_FILES) {
        predicate = (relPosix) => isAllowedUpdateFile(relPosix, 'macos');
    } else if (allowlist === WINDOWS_DESKTOP_FILES) {
        predicate = (relPosix) => isAllowedUpdateFile(relPosix, 'windows');
    } else if (allowlist) {
        const allowSet = new Set(allowlist);
        predicate = (relPosix) => allowSet.has(relPosix);
    }
    function walk(curSrc, curDst) {
        fs.mkdirSync(curDst, { recursive: true });
        for (const entry of fs.readdirSync(curSrc, { withFileTypes: true })) {
            const srcPath = path.join(curSrc, entry.name);
            const dstPath = path.join(curDst, entry.name);
            if (entry.isDirectory()) {
                walk(srcPath, dstPath);
            } else if (entry.isFile()) {
                const relPosix = path.relative(srcDir, srcPath).split(path.sep).join('/');
                if (predicate && !predicate(relPosix)) {
                    throw new VerificationError(`拒绝复制平台白名单之外的文件: ${relPosix}`);
                }
                const isUnixExec = entry.name.endsWith('.sh') || entry.name.endsWith('.command');
                atomicCopyFile(srcPath, dstPath, { executableOnUnix: isUnixExec });
            }
        }
    }
    walk(srcDir, dstDir);
}

function resolvePayloadSource(repoDir, manifest, fileName) {
    if (!ALLOWED_PAYLOAD_FILES.includes(fileName)) {
        return null;
    }
    const payloadDir = manifest && manifest.payloadDir === ALLOWED_PAYLOAD_DIR ? ALLOWED_PAYLOAD_DIR : '';
    const candidates = [payloadDir ? path.join(repoDir, payloadDir, fileName) : '', path.join(repoDir, 'dist', 'runtime', fileName)].filter(
        Boolean
    );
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

async function downloadRelease({ workDir, manifest, platform, requestFn = https.get }) {
    if (!workDir) {
        throw new Error('download 需要提供临时工作目录路径');
    }
    if (!manifest || !Array.isArray(manifest.releaseSigningKeys) || manifest.releaseSigningKeys.length === 0) {
        throw new VerificationError('本地 manifest.json 缺少 releaseSigningKeys 公钥，无法验证更新签名');
    }
    const plat = normalizePlatform(platform);
    if (!plat) {
        throw new VerificationError(`不支持的更新目标平台: ${String(platform || process.platform)}`);
    }

    const rel = await fetchLatestRelease(manifest.repo, plat, requestFn);
    if (!rel.assetUrl || !rel.assetName) {
        throw new VerificationError(`远端 Release ${rel.tag || '<unknown>'} 缺少平台包 (antigravity-theme-v*-${plat}.zip)，已拒绝更新`);
    }
    assertChecksumPresent(rel);
    assertSignaturePresent(rel);

    const sumsBuf = await httpGetBuffer(rel.checksumUrl, 5, 15000, DEFAULT_MAX_META_BYTES, requestFn);
    const sigText = (await httpGetBuffer(rel.signatureUrl, 5, 15000, DEFAULT_MAX_META_BYTES, requestFn)).toString('utf8');
    const sigCheck = verifyChecksumsSignature(sumsBuf, sigText, manifest.releaseSigningKeys);
    if (!sigCheck.ok) {
        throw new VerificationError(`下载校验停止：${sigCheck.reason}`);
    }

    const sumsText = sumsBuf.toString('utf8');
    const safeAssetName = sanitizeAssetFileName(rel.assetName);
    const sumsMap = parseSha256Sums(sumsText);
    if (!sumsMap[safeAssetName]) {
        throw new VerificationError(`SHA256SUMS.txt 中未找到 ${safeAssetName}`);
    }

    fs.mkdirSync(workDir, { recursive: true });
    const zipPath = path.join(workDir, safeAssetName);
    const rawStagingDir = path.join(workDir, 'staging');
    try {
        const zipBuf = await httpGetBuffer(rel.assetUrl, 5, 30000, DEFAULT_MAX_ARCHIVE_BYTES, requestFn);
        fs.writeFileSync(zipPath, zipBuf);

        const v = verifyFileSha256(zipPath, sumsText, safeAssetName);
        if (!v.ok) {
            throw new VerificationError(`下载包完整性校验失败: ${v.reason}`);
        }

        extractZip(zipPath, rawStagingDir);
        const stagingDir = resolveStagingRoot(rawStagingDir);
        const newManifestPath = path.join(stagingDir, 'manifest.json');
        if (!fs.existsSync(newManifestPath)) {
            throw new VerificationError('更新包缺少 manifest.json');
        }
        let rawManifest;
        try {
            rawManifest = loadManifest(newManifestPath);
        } catch (err) {
            throw new VerificationError(`更新包 manifest.json 无法解析: ${err.message}`);
        }
        const newManifest = validateUpdateManifest(rawManifest, rel.tag);
        assertStagingAllowlist(stagingDir, plat);
        for (const payloadName of newManifest.payloads) {
            const payloadPath = path.join(stagingDir, ALLOWED_PAYLOAD_DIR, payloadName);
            if (!fs.existsSync(payloadPath)) {
                throw new VerificationError(`更新包缺少载荷文件: ${ALLOWED_PAYLOAD_DIR}/${payloadName}`);
            }
        }

        const oldHookVersion = manifest.hookVersion || 'v1';
        const newHookVersion = newManifest.hookVersion;
        return {
            remoteTag: rel.tag,
            oldVersion: manifest.version,
            newVersion: newManifest.version,
            oldHookVersion,
            newHookVersion,
            hookChanged: oldHookVersion !== newHookVersion,
            signatureVerified: true,
            signingKeyId: sigCheck.keyId,
            checksumVerified: true,
            zipSha256: v.actual,
            stagingDir
        };
    } catch (err) {
        try {
            fs.rmSync(zipPath, { force: true });
        } catch {}
        try {
            fs.rmSync(rawStagingDir, { recursive: true, force: true });
        } catch {}
        throw err;
    }
}

const LOCK_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms) {
    if (ms <= 0) return;
    Atomics.wait(LOCK_SLEEP_BUF, 0, 0, ms);
}

function renameWithRetrySync(fromPath, toPath) {
    const maxAttempts = process.platform === 'win32' ? 6 : 1;
    let lastErr;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
            fs.renameSync(fromPath, toPath);
            return;
        } catch (err) {
            lastErr = err;
            if (
                process.platform === 'win32' &&
                attempt + 1 < maxAttempts &&
                err &&
                (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')
            ) {
                sleepSyncMs(50);
                continue;
            }
            throw err;
        }
    }
    throw lastErr;
}

function isPidAlive(pid) {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return Boolean(err && err.code === 'EPERM');
    }
}

function readLockTimeoutMs() {
    const raw = process.env.AG_LOCK_TIMEOUT_SEC;
    if (raw !== undefined && raw !== '') {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= 0) {
            return Math.max(50, Math.round(parsed * 1000));
        }
    }
    return 30000;
}

function appendRuntimeLog(userDataDir, line) {
    try {
        fs.mkdirSync(userDataDir, { recursive: true });
        const logPath = path.join(userDataDir, 'custom-theme-runtime.log');
        fs.appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`, 'utf8');
        const st = fs.statSync(logPath);
        if (st.size > 262144) {
            const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
            fs.writeFileSync(logPath, `${lines.slice(-200).join('\n')}\n`, 'utf8');
        }
    } catch {}
}

function acquireWriteLock(userDataDir, { entry = 'updater', timeoutMs = readLockTimeoutMs() } = {}) {
    if (!userDataDir) return null;
    fs.mkdirSync(userDataDir, { recursive: true });
    const lockDir = path.join(userDataDir, 'custom-theme.lock');
    const ownerFile = path.join(lockDir, 'owner.json');
    const envToken = String(process.env.AGT_LOCK_TOKEN || '').trim();
    if (envToken && fs.existsSync(ownerFile)) {
        try {
            const owner = JSON.parse(fs.readFileSync(ownerFile, 'utf8'));
            if (owner && owner.token === envToken) {
                return { lockDir, userDataDir, token: envToken, isOwner: false };
            }
        } catch {}
    }

    const token = crypto.randomBytes(16).toString('hex');
    const deadline = Date.now() + timeoutMs;
    const staleMaxAgeMs = 10 * 60 * 1000;

    while (true) {
        try {
            fs.mkdirSync(lockDir);
            const ownerMeta = {
                pid: process.pid,
                token,
                createdAt: new Date().toISOString(),
                entry
            };
            const tmpOwner = path.join(lockDir, `.owner.${process.pid}.tmp`);
            fs.writeFileSync(tmpOwner, JSON.stringify(ownerMeta), 'utf8');
            renameWithRetrySync(tmpOwner, ownerFile);
            return { lockDir, userDataDir, token, isOwner: true };
        } catch (err) {
            if (err?.code !== 'EEXIST') {
                throw err;
            }
        }

        let shouldReclaim = false;
        let stalePid = 'unknown';
        try {
            if (fs.existsSync(ownerFile)) {
                const owner = JSON.parse(fs.readFileSync(ownerFile, 'utf8'));
                const pid = owner && typeof owner.pid === 'number' ? owner.pid : -1;
                const alive = isPidAlive(pid);
                const createdMs = Date.parse(String(owner?.createdAt || ''));
                const ageMs = Number.isFinite(createdMs) ? Date.now() - createdMs : 0;
                stalePid = pid > 0 ? String(pid) : 'unknown';
                if (!alive || ageMs > staleMaxAgeMs) {
                    shouldReclaim = true;
                }
            } else {
                const st = fs.statSync(lockDir);
                if (Date.now() - st.mtimeMs > 5000) {
                    shouldReclaim = true;
                }
            }
        } catch {}

        if (shouldReclaim) {
            const staleDir = `${lockDir}.stale.${process.pid}.${Date.now()}`;
            try {
                fs.renameSync(lockDir, staleDir);
                try {
                    fs.rmSync(staleDir, { recursive: true, force: true });
                } catch {}
                appendRuntimeLog(userDataDir, `event=lock.stale.reclaimed pid=${stalePid} entry=${entry}`);
                continue;
            } catch {}
        }

        if (Date.now() >= deadline) {
            throw new WriteLockTimeoutError(`获取写锁超时 (${lockDir})`);
        }
        sleepSyncMs(100);
    }
}

function releaseWriteLock(handle) {
    if (!handle?.isOwner) return;
    const ownerFile = path.join(handle.lockDir, 'owner.json');
    try {
        if (fs.existsSync(ownerFile)) {
            const owner = JSON.parse(fs.readFileSync(ownerFile, 'utf8'));
            if (!owner || owner.token !== handle.token) return;
        }
        fs.rmSync(handle.lockDir, { recursive: true, force: true });
    } catch {}
}

function readThemePayloadPolicy(themeDir) {
    try {
        const prefsPath = path.join(themeDir, 'prefs.json');
        if (!fs.existsSync(prefsPath)) return 'record';
        const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
        return prefs?.payload && prefs.payload.policy === 'block' ? 'block' : 'record';
    } catch {
        return 'record';
    }
}

function rollbackCommittedOps(committed, ops) {
    for (let i = committed.length - 1; i >= 0; i--) {
        const entry = committed[i];
        try {
            if (fs.existsSync(entry.destPath)) {
                fs.rmSync(entry.destPath, { force: true });
            }
            if (entry.existed && entry.backupPath && fs.existsSync(entry.backupPath)) {
                renameWithRetrySync(entry.backupPath, entry.destPath);
            }
        } catch {}
    }
    for (const op of ops) {
        if (op.tmpPath) {
            try {
                fs.rmSync(op.tmpPath, { force: true });
            } catch {}
        }
        if (op.backupPath) {
            try {
                fs.rmSync(op.backupPath, { force: true });
            } catch {}
        }
    }
}

/**
 * @param {string} stagingDir
 * @param {string} repoDir
 * @param {string[]} [themeDirs]
 * @param {{ platform?: string, payloadPolicy?: 'record' | 'block', onBeforeCommitFile?: (op: any) => void, onBeforeVerifyPayload?: (themeDir: string) => void }} [options]
 */
function applyUpdate(stagingDir, repoDir, themeDirs = [], { platform, payloadPolicy, onBeforeCommitFile, onBeforeVerifyPayload } = {}) {
    assertSafeStagingTree(stagingDir);
    getPlatformAllowlist(platform, { allowDefaultOnLinux: true });
    assertStagingAllowlist(stagingDir, platform, { allowDefaultOnLinux: true });

    const stagedManifestPath = path.join(stagingDir, 'manifest.json');
    if (!fs.existsSync(stagedManifestPath)) {
        throw new VerificationError('暂存目录缺少 manifest.json');
    }
    let rawManifest;
    try {
        rawManifest = loadManifest(stagedManifestPath);
    } catch (err) {
        throw new VerificationError(`暂存目录 manifest.json 无法解析: ${err.message}`);
    }
    const newManifest = validateUpdateManifest(rawManifest);
    const payloadHashes = {};
    for (const payloadName of newManifest.payloads) {
        const stagedPayload = path.join(stagingDir, ALLOWED_PAYLOAD_DIR, payloadName);
        if (!fs.existsSync(stagedPayload)) {
            throw new VerificationError(`暂存目录缺少载荷文件: ${ALLOWED_PAYLOAD_DIR}/${payloadName}`);
        }
        payloadHashes[payloadName] = `sha256:${sha256File(stagedPayload)}`;
    }

    const integTmpDir = themeDirs.length > 0 ? fs.mkdtempSync(path.join(os.tmpdir(), 'agt-integ-')) : null;
    try {
        let integSrcPath = null;
        if (integTmpDir) {
            const integDoc = {
                schema: 1,
                themeVersion: String(newManifest.version).replace(/^v/i, ''),
                writtenAt: new Date().toISOString(),
                files: payloadHashes
            };
            integSrcPath = path.join(integTmpDir, 'integrity.json');
            fs.writeFileSync(integSrcPath, `${JSON.stringify(integDoc, null, 2)}\n`, 'utf8');
        }

        const relFiles = listRelativeFiles(stagingDir).sort();
        const ops = [];
        for (const rel of relFiles) {
            if (!isAllowedUpdateFile(rel, platform, { allowDefaultOnLinux: true })) {
                throw new VerificationError(`拒绝复制平台白名单之外的文件: ${rel}`);
            }
            if (rel === 'manifest.json') continue;
            ops.push({
                relPath: rel,
                srcPath: path.join(stagingDir, ...rel.split('/')),
                destPath: path.join(repoDir, ...rel.split('/')),
                executableOnUnix: rel.endsWith('.sh') || rel.endsWith('.command'),
                modeOnUnix: null,
                tmpPath: null,
                backupPath: null
            });
        }
        for (const dir of themeDirs) {
            fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
            if (process.platform !== 'win32') {
                try {
                    fs.chmodSync(dir, 0o700);
                } catch {}
            }
            for (const f of newManifest.payloads) {
                const stagedPayload = path.join(stagingDir, ALLOWED_PAYLOAD_DIR, f);
                ops.push({
                    relPath: `${ALLOWED_PAYLOAD_DIR}/${f}`,
                    srcPath: stagedPayload,
                    destPath: path.join(dir, f),
                    executableOnUnix: false,
                    modeOnUnix: null,
                    tmpPath: null,
                    backupPath: null
                });
            }
            if (integSrcPath) {
                ops.push({
                    relPath: 'integrity.json',
                    srcPath: integSrcPath,
                    destPath: path.join(dir, 'integrity.json'),
                    executableOnUnix: false,
                    modeOnUnix: 0o600,
                    tmpPath: null,
                    backupPath: null
                });
            }
        }
        // Commit manifest.json strictly last so partially updated installs never claim the new version.
        ops.push({
            relPath: 'manifest.json',
            srcPath: stagedManifestPath,
            destPath: path.join(repoDir, 'manifest.json'),
            executableOnUnix: false,
            modeOnUnix: null,
            tmpPath: null,
            backupPath: null
        });

        const txId = `${process.pid}.${Date.now()}`;
        const stagedTemps = [];
        try {
            for (let i = 0; i < ops.length; i++) {
                const op = ops[i];
                const destDir = path.dirname(op.destPath);
                fs.mkdirSync(destDir, { recursive: true });
                const tmpPath = path.join(destDir, `.${path.basename(op.destPath)}.agt-stage-${txId}-${i}`);
                const expectedHash = sha256File(op.srcPath);
                fs.copyFileSync(op.srcPath, tmpPath);
                stagedTemps.push(tmpPath);
                if (process.platform !== 'win32') {
                    if (op.executableOnUnix) {
                        try {
                            fs.chmodSync(tmpPath, 0o755);
                        } catch {}
                    } else if (typeof op.modeOnUnix === 'number') {
                        try {
                            fs.chmodSync(tmpPath, op.modeOnUnix);
                        } catch {}
                    }
                }
                if (sha256File(tmpPath) !== expectedHash) {
                    throw new VerificationError(`暂存文件校验失败: ${op.destPath}`);
                }
                op.tmpPath = tmpPath;
            }
        } catch (err) {
            for (const t of stagedTemps) {
                try {
                    fs.rmSync(t, { force: true });
                } catch {}
            }
            throw err;
        }

        const committed = [];
        try {
            for (let i = 0; i < ops.length; i++) {
                const op = ops[i];
                if (typeof onBeforeCommitFile === 'function') {
                    onBeforeCommitFile(op);
                }
                const existed = fs.existsSync(op.destPath);
                const backupPath = existed
                    ? path.join(path.dirname(op.destPath), `.${path.basename(op.destPath)}.agt-bak-${txId}-${i}`)
                    : null;
                if (existed) {
                    renameWithRetrySync(op.destPath, backupPath);
                }
                op.backupPath = backupPath;
                committed.push({ destPath: op.destPath, backupPath, existed });
                renameWithRetrySync(op.tmpPath, op.destPath);
                op.tmpPath = null;
            }

            // Guarantee integrity.json mtime >= payload mtimes & enforce block post-write verification
            for (const dir of themeDirs) {
                const integDest = path.join(dir, 'integrity.json');
                let latestPayloadMs = 0;
                for (const f of newManifest.payloads) {
                    try {
                        const st = fs.statSync(path.join(dir, f));
                        if (st.mtimeMs > latestPayloadMs) latestPayloadMs = st.mtimeMs;
                    } catch {}
                }
                try {
                    const ist = fs.statSync(integDest);
                    if (ist.mtimeMs < latestPayloadMs) {
                        const targetSec = latestPayloadMs / 1000;
                        fs.utimesSync(integDest, targetSec, targetSec);
                    }
                } catch {}

                const effectivePolicy = payloadPolicy || readThemePayloadPolicy(dir);
                if (effectivePolicy === 'block') {
                    if (typeof onBeforeVerifyPayload === 'function') {
                        onBeforeVerifyPayload(dir);
                    }
                    let parsedInteg;
                    try {
                        parsedInteg = JSON.parse(fs.readFileSync(integDest, 'utf8'));
                    } catch (err) {
                        throw new PayloadIntegrityError(`integrity.json 写入后无法解析: ${err.message}`);
                    }
                    const integFiles = parsedInteg?.files;
                    if (!integFiles || typeof integFiles !== 'object') {
                        throw new PayloadIntegrityError('integrity.json 缺少 files 映射');
                    }
                    for (const f of newManifest.payloads) {
                        const targetPayload = path.join(dir, f);
                        const expected = typeof integFiles[f] === 'string' ? integFiles[f].replace(/^sha256:/i, '').toLowerCase() : '';
                        const actual = fs.existsSync(targetPayload) ? sha256File(targetPayload).toLowerCase() : '';
                        if (!expected || actual !== expected) {
                            throw new PayloadIntegrityError(`block 策略下写后载荷核验失败 (${f}): expected=${expected} actual=${actual}`);
                        }
                    }
                }
            }
        } catch (err) {
            rollbackCommittedOps(committed, ops);
            throw err;
        }

        for (const op of ops) {
            if (op.backupPath) {
                try {
                    fs.rmSync(op.backupPath, { force: true });
                } catch {}
            }
        }
        // Clear stale runtime health snapshot so host rebuilds it on next launch (R-05 / AC-02.8).
        for (const dir of themeDirs) {
            try {
                fs.rmSync(path.join(path.dirname(dir), 'custom-theme-health.json'), { force: true });
            } catch {}
        }
        return newManifest;
    } finally {
        if (integTmpDir) {
            try {
                fs.rmSync(integTmpDir, { recursive: true, force: true });
            } catch {}
        }
    }
}

function sanitizeEnvVal(val) {
    return String(val ?? '')
        .replace(/[\r\n]+/g, ' ')
        .trim();
}

function formatEnvLines(fields) {
    const lines = [];
    for (const [rawKey, rawVal] of Object.entries(fields || {})) {
        if (!/^[A-Z0-9_]+$/.test(rawKey)) {
            throw new Error(`Invalid env key: ${rawKey}`);
        }
        if (Array.isArray(rawVal)) {
            for (const item of rawVal) {
                lines.push(`${rawKey}=${sanitizeEnvVal(item)}`);
            }
        } else if (typeof rawVal === 'boolean') {
            lines.push(`${rawKey}=${rawVal ? '1' : '0'}`);
        } else {
            lines.push(`${rawKey}=${sanitizeEnvVal(rawVal)}`);
        }
    }
    return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

function parseCliFlags(args) {
    let platform;
    let payloadPolicy;
    let format = 'json';
    const positional = [];
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--platform') {
            platform = args[++i];
        } else if (arg.startsWith('--platform=')) {
            platform = arg.slice('--platform='.length);
        } else if (arg === '--payload-policy') {
            payloadPolicy = String(args[++i] || '')
                .trim()
                .toLowerCase();
        } else if (arg.startsWith('--payload-policy=')) {
            payloadPolicy = arg.slice('--payload-policy='.length).trim().toLowerCase();
        } else if (arg === '--format') {
            format = String(args[++i] || '')
                .trim()
                .toLowerCase();
        } else if (arg.startsWith('--format=')) {
            format = arg.slice('--format='.length).trim().toLowerCase();
        } else {
            positional.push(arg);
        }
    }
    if (format !== 'json' && format !== 'env') {
        throw new Error(`不支持的输出格式: ${format}（仅支持 json / env）`);
    }
    if (payloadPolicy !== undefined && payloadPolicy !== 'record' && payloadPolicy !== 'block') {
        throw new Error(`不支持的 payload policy: ${payloadPolicy}（仅支持 record / block）`);
    }
    return { platform, payloadPolicy, format, positional };
}

async function runCli() {
    const args = process.argv.slice(2);
    const cmd = args[0];
    const manifest = loadManifest();
    const { platform: plat, payloadPolicy, format, positional } = parseCliFlags(args.slice(1));

    if (cmd === 'check') {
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
            signatureUrl: rel.signatureUrl,
            summary: extractReleaseSummary(rel.body, 8)
        };
        if (format === 'env') {
            process.stdout.write(
                formatEnvLines({
                    REPO: out.repo,
                    CURRENT_VERSION: out.currentVersion,
                    REMOTE_TAG: out.remoteTag,
                    HAS_UPDATE: out.hasUpdate,
                    PUBLISHED_AT: out.publishedAt,
                    HTML_URL: out.htmlUrl,
                    ASSET_NAME: out.assetName || '',
                    ASSET_URL: out.assetUrl || '',
                    CHECKSUM_URL: out.checksumUrl || '',
                    SIGNATURE_URL: out.signatureUrl || '',
                    SUMMARY_LINE: out.summary
                })
            );
        } else {
            console.log(JSON.stringify(out, null, 2));
        }
        return;
    }

    if (cmd === 'download') {
        const workDir = positional[0];
        const out = await downloadRelease({ workDir, manifest, platform: plat });
        if (format === 'env') {
            process.stdout.write(
                formatEnvLines({
                    REMOTE_TAG: out.remoteTag,
                    OLD_VERSION: out.oldVersion,
                    NEW_VERSION: out.newVersion,
                    OLD_HOOK_VERSION: out.oldHookVersion,
                    NEW_HOOK_VERSION: out.newHookVersion,
                    HOOK_CHANGED: out.hookChanged,
                    SIGNATURE_VERIFIED: out.signatureVerified,
                    SIGNING_KEY_ID: out.signingKeyId || '',
                    CHECKSUM_VERIFIED: out.checksumVerified,
                    ZIP_SHA256: out.zipSha256,
                    STAGING_DIR: out.stagingDir
                })
            );
        } else {
            console.log(JSON.stringify(out, null, 2));
        }
        return;
    }

    if (cmd === 'apply') {
        const stagingDir = positional[0];
        const repoDir = positional[1];
        const themeDirs = positional.slice(2).filter(Boolean);
        if (!stagingDir || !repoDir) {
            throw new Error('apply 需要提供 <stagingDir> <repoDir> [themeDirs...]');
        }
        let effectivePolicy = payloadPolicy;
        if (!effectivePolicy && process.env.AGT_PAYLOAD_POLICY) {
            const envPol = String(process.env.AGT_PAYLOAD_POLICY).trim().toLowerCase();
            if (envPol === 'record' || envPol === 'block') effectivePolicy = envPol;
        }
        const lockUserDataDir = themeDirs.length > 0 ? path.dirname(themeDirs[0]) : null;
        const lockHandle = lockUserDataDir ? acquireWriteLock(lockUserDataDir, { entry: 'updater:apply' }) : null;
        try {
            applyUpdate(stagingDir, repoDir, themeDirs, { platform: plat, payloadPolicy: effectivePolicy });
        } finally {
            releaseWriteLock(lockHandle);
        }
        console.log('APPLY_OK');
        return;
    }

    throw new Error(`未知命令: ${cmd || '<empty>'}（支持 check / download / apply）`);
}

if (require.main === module) {
    runCli().catch((err) => {
        console.error(err?.message ? err.message : String(err));
        process.exit(err && typeof err.exitCode === 'number' ? err.exitCode : 1);
    });
} else {
    module.exports = {
        TRUSTED_DOWNLOAD_HOSTS,
        DEFAULT_MAX_META_BYTES,
        DEFAULT_MAX_ARCHIVE_BYTES,
        ENGINE_FILES_MANIFEST,
        loadEngineFilesManifest,
        DESKTOP_SHARED_FILES,
        MACOS_DESKTOP_FILES,
        WINDOWS_DESKTOP_FILES,
        ALLOWED_PAYLOAD_DIR,
        ALLOWED_PAYLOAD_FILES,
        VerificationError,
        PayloadIntegrityError,
        WriteLockTimeoutError,
        acquireWriteLock,
        releaseWriteLock,
        readThemePayloadPolicy,
        parseSemver,
        compareSemver,
        parseSha256Sums,
        verifyFileSha256,
        verifyChecksumsSignature,
        decideUpdateMode,
        assertChecksumPresent,
        assertSignaturePresent,
        selectReleaseAsset,
        fetchLatestRelease,
        assertTrustedHttpsUrl,
        sanitizeAssetFileName,
        assertSafeZipArchive,
        assertSafeStagingTree,
        validateUpdateManifest,
        isAllowedUpdateFile,
        assertStagingAllowlist,
        httpGetBuffer,
        atomicCopyFile,
        copyDirContents,
        extractReleaseSummary,
        resolvePayloadSource,
        resolveStagingRoot,
        formatEnvLines,
        downloadRelease,
        applyUpdate
    };
}
