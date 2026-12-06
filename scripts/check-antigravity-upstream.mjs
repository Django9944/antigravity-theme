#!/usr/bin/env node
// @ts-check
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT, 'manifest.json');
const PATCHER = path.join(ROOT, 'core', 'asar-patcher.js');

/** Hosts allowed to serve host installers, and the path every installer URL must start with. */
export const UPSTREAM_DOWNLOAD_HOSTS = Object.freeze(['storage.googleapis.com']);
export const UPSTREAM_DOWNLOAD_PATH_PREFIX = '/antigravity-public/antigravity-hub/';
export const MAX_UPDATER_YAML_BYTES = 64 * 1024;
export const MAX_HOST_PACKAGE_BYTES = 1024 * 1024 * 1024;
export const MAX_APP_ASAR_BYTES = 512 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 200000;
const MAC_APP_ASAR_ENTRY = 'Antigravity.app/Contents/Resources/app.asar';
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const BUILD_ID_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,127}$/;

export class UpstreamError extends Error {}

function sortKeysDeep(value) {
    if (Array.isArray(value)) {
        return value.map((item) => sortKeysDeep(item));
    }
    if (value !== null && typeof value === 'object') {
        const sorted = {};
        for (const key of Object.keys(value).sort()) {
            sorted[key] = sortKeysDeep(value[key]);
        }
        return sorted;
    }
    return value;
}

export function syncManifestHostVersion(manifestPath, latestHostVersion) {
    const cleanVer = String(latestHostVersion || '').trim();
    if (!/^\d+\.\d+\.\d+(?:[+-][0-9A-Za-z.-]+)?$/.test(cleanVer)) {
        throw new Error(`Invalid host version for manifest sync: ${String(latestHostVersion)}`);
    }
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(raw);
    const previousVersion = typeof manifest.verifiedHostVersion === 'string' ? manifest.verifiedHostVersion : '';
    if (previousVersion === cleanVer) {
        return { updated: false, previousVersion, verifiedHostVersion: cleanVer };
    }
    manifest.verifiedHostVersion = cleanVer;
    fs.writeFileSync(manifestPath, `${JSON.stringify(sortKeysDeep(manifest), null, 2)}\n`, 'utf8');
    return { updated: true, previousVersion, verifiedHostVersion: cleanVer };
}

export function parseElectronUpdaterYaml(yamlText) {
    const text = String(yamlText || '');
    const versionMatch = text.match(/^version:\s*([^\r\n]+)/m);
    const urlMatch = text.match(/^\s*-\s*url:\s*([^\r\n]+)/m);
    const sha512Match = text.match(/^sha512:\s*([^\r\n]+)/m) || text.match(/^\s*sha512:\s*([^\r\n]+)/m);
    const sizeMatch = text.match(/^\s*size:\s*(\d+)/m);
    const pathMatch = text.match(/^path:\s*([^\r\n]+)/m);

    const url = urlMatch ? urlMatch[1].trim() : '';
    const buildIdMatch = url.match(/\/antigravity-hub\/([^/]+)\//);

    return {
        version: versionMatch ? versionMatch[1].trim() : '',
        buildId: buildIdMatch ? buildIdMatch[1].trim() : '',
        url,
        sha512: sha512Match ? sha512Match[1].trim() : '',
        size: sizeMatch ? Number(sizeMatch[1]) : 0,
        fileName: pathMatch ? pathMatch[1].trim() : url ? path.basename(url) : ''
    };
}

/** Parses a SemVer string, or returns null when it is not valid SemVer. */
export function parseSemver(value) {
    const m = SEMVER_RE.exec(String(value ?? '').trim());
    if (!m) return null;
    return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

function comparePrerelease(a, b) {
    if (a.length === 0 || b.length === 0) return Math.sign(b.length - a.length);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i] === undefined) return -1;
        if (b[i] === undefined) return 1;
        const an = /^\d+$/.test(a[i]);
        const bn = /^\d+$/.test(b[i]);
        if (an && bn) {
            const d = Number(a[i]) - Number(b[i]);
            if (d !== 0) return Math.sign(d);
        } else if (an !== bn) {
            return an ? -1 : 1;
        } else if (a[i] !== b[i]) {
            return a[i] < b[i] ? -1 : 1;
        }
    }
    return 0;
}

/** SemVer precedence: -1, 0 or 1. Throws UpstreamError on invalid input. */
export function compareSemver(a, b) {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    if (!pa) throw new UpstreamError(`Invalid SemVer version: ${JSON.stringify(String(a))}`);
    if (!pb) throw new UpstreamError(`Invalid SemVer version: ${JSON.stringify(String(b))}`);
    for (const key of ['major', 'minor', 'patch']) {
        if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
    }
    return comparePrerelease(pa.pre, pb.pre);
}

/** "new" when latest is newer than verified, "same", or "rollback" when the upstream version went backwards. */
export function classifyHostVersion(latestHostVersion, verifiedHostVersion) {
    const order = compareSemver(latestHostVersion, verifiedHostVersion);
    return order > 0 ? 'new' : order === 0 ? 'same' : 'rollback';
}

/** Throws unless `rawUrl` is an https URL on an allowlisted host (and, when given, under `pathPrefix`). */
export function assertAllowedUrl(rawUrl, allowedHosts, pathPrefix = '') {
    let parsed;
    try {
        parsed = new URL(String(rawUrl));
    } catch {
        throw new UpstreamError(`Invalid URL: ${JSON.stringify(String(rawUrl))}`);
    }
    if (parsed.protocol !== 'https:') throw new UpstreamError(`Refusing non-https URL: ${parsed.protocol}//${parsed.host}`);
    if (parsed.username || parsed.password) throw new UpstreamError(`Refusing URL with embedded credentials: ${parsed.host}`);
    if (!allowedHosts.includes(parsed.hostname.toLowerCase())) {
        throw new UpstreamError(`Refusing URL on a host outside the allowlist: ${parsed.hostname}`);
    }
    if (pathPrefix && (!parsed.pathname.startsWith(pathPrefix) || parsed.pathname.includes('/../') || parsed.pathname.includes('%2e'))) {
        throw new UpstreamError(`Refusing URL outside ${pathPrefix}: ${parsed.pathname}`);
    }
    return parsed;
}

/** Validates one updater channel YAML and returns its normalized entry. Throws UpstreamError on anything unexpected. */
export function parseUpstreamChannel(yamlText, channel) {
    const text = String(yamlText ?? '');
    const label = `Upstream ${channel}`;
    if (!text.trim()) throw new UpstreamError(`${label}: empty updater manifest`);
    if (/^\s*</.test(text) || /<html[\s>]/i.test(text)) throw new UpstreamError(`${label}: got an HTML page instead of updater YAML`);
    const entry = parseElectronUpdaterYaml(text);
    if (!parseSemver(entry.version)) throw new UpstreamError(`${label}: invalid version ${JSON.stringify(entry.version)}`);
    if (!entry.url) throw new UpstreamError(`${label}: no download url`);
    assertAllowedUrl(entry.url, UPSTREAM_DOWNLOAD_HOSTS, UPSTREAM_DOWNLOAD_PATH_PREFIX);
    if (!BUILD_ID_RE.test(entry.buildId) || !entry.buildId.startsWith(`${entry.version}-`)) {
        throw new UpstreamError(`${label}: unexpected build id ${JSON.stringify(entry.buildId)} for version ${entry.version}`);
    }
    if (!/^[A-Za-z0-9+/]{86}==$/.test(entry.sha512)) throw new UpstreamError(`${label}: sha512 is not a base64 SHA-512 digest`);
    if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > MAX_HOST_PACKAGE_BYTES) {
        throw new UpstreamError(`${label}: size ${entry.size} is outside 1..${MAX_HOST_PACKAGE_BYTES}`);
    }
    return entry;
}

function defaultRequest(url, options, onResponse) {
    return https.get(url, options, onResponse);
}

/**
 * GETs `url` and passes the 2xx response stream to `onBody(res)`. Every hop must be https on an
 * allowlisted host. `requestFn(url, options, onResponse)` is injectable for tests.
 */
function httpsGet(url, { allowedHosts, pathPrefix = '', maxRedirects = 5, timeoutMs = 30000, requestFn = defaultRequest }, onBody) {
    return new Promise((resolve, reject) => {
        let target;
        try {
            target = assertAllowedUrl(url, allowedHosts, pathPrefix).toString();
        } catch (err) {
            reject(err);
            return;
        }
        const req = requestFn(
            target,
            { headers: { 'User-Agent': 'Antigravity-Theme-HostWatcher', 'x-app-version': '2.0.0' }, timeout: timeoutMs },
            (res) => {
                if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                    res.resume();
                    if (maxRedirects <= 0) return reject(new UpstreamError(`Too many redirects: ${target}`));
                    const next = new URL(res.headers.location, target).toString();
                    return resolve(
                        httpsGet(next, { allowedHosts, pathPrefix, maxRedirects: maxRedirects - 1, timeoutMs, requestFn }, onBody)
                    );
                }
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    res.resume();
                    return reject(new UpstreamError(`HTTP ${res.statusCode}: ${target}`));
                }
                onBody(res, req).then(resolve, reject);
            }
        );
        req.on('timeout', () => req.destroy(new UpstreamError(`Request timed out after ${timeoutMs} ms: ${target}`)));
        req.on('error', reject);
    });
}

/**
 * Buffers a response of at most `maxBytes`.
 * @param {string} url
 * @param {{ maxBytes: number, allowedHosts: readonly string[], pathPrefix?: string, maxRedirects?: number, timeoutMs?: number, requestFn?: (url: string, options: import('node:https').RequestOptions, onResponse: (res: import('node:http').IncomingMessage) => void) => import('node:http').ClientRequest }} options
 */
export function fetchBuffer(url, { maxBytes, ...options }) {
    return httpsGet(
        url,
        options,
        (res, req) =>
            new Promise((resolve, reject) => {
                const declared = Number(res.headers['content-length']);
                if (Number.isFinite(declared) && declared > maxBytes) {
                    req.destroy();
                    reject(new UpstreamError(`Response declares ${declared} bytes, over the ${maxBytes}-byte limit: ${url}`));
                    return;
                }
                const chunks = [];
                let total = 0;
                res.on('data', (chunk) => {
                    total += chunk.length;
                    if (total > maxBytes) {
                        req.destroy();
                        reject(new UpstreamError(`Response exceeds the ${maxBytes}-byte limit: ${url}`));
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on('end', () => resolve(Buffer.concat(chunks)));
                res.on('error', reject);
            })
    );
}

/**
 * Streams `url` into `destPath`, stopping as soon as more than `expected.size` bytes arrive, then
 * checks the exact size and the base64 SHA-512. Deletes `destPath` on any failure.
 */
export async function downloadVerified(url, destPath, expected, options = {}) {
    const hash = crypto.createHash('sha512');
    let total = 0;
    try {
        await httpsGet(
            url,
            { allowedHosts: UPSTREAM_DOWNLOAD_HOSTS, pathPrefix: UPSTREAM_DOWNLOAD_PATH_PREFIX, timeoutMs: 600000, ...options },
            (res, req) =>
                new Promise((resolve, reject) => {
                    const out = fs.createWriteStream(destPath, { flags: 'wx', mode: 0o600 });
                    const fail = (err) => {
                        req.destroy();
                        out.destroy();
                        reject(err);
                    };
                    out.on('error', fail);
                    res.on('error', fail);
                    res.on('data', (chunk) => {
                        total += chunk.length;
                        if (total > expected.size) {
                            fail(new UpstreamError(`Download exceeds the declared size of ${expected.size} bytes`));
                            return;
                        }
                        hash.update(chunk);
                        if (!out.write(chunk)) {
                            res.pause();
                            out.once('drain', () => res.resume());
                        }
                    });
                    res.on('end', () => out.end(resolve));
                })
        );
        if (total !== expected.size) throw new UpstreamError(`Downloaded ${total} bytes, expected ${expected.size}`);
        const digest = hash.digest('base64');
        if (digest !== expected.sha512) throw new UpstreamError('Downloaded file does not match the declared sha512');
    } catch (err) {
        fs.rmSync(destPath, { force: true });
        throw err;
    }
}

function readAt(fd, position, length) {
    const buf = Buffer.alloc(length);
    const read = fs.readSync(fd, buf, 0, length, position);
    return buf.subarray(0, read);
}

/** Finds one entry in a ZIP central directory without extracting anything. */
export function findZipEntry(zipPath, entryName) {
    const fd = fs.openSync(zipPath, 'r');
    try {
        const fileSize = fs.fstatSync(fd).size;
        const tailLength = Math.min(fileSize, 22 + 0xffff);
        const tail = readAt(fd, fileSize - tailLength, tailLength);
        let eocd = tail.length - 22;
        while (eocd >= 0 && tail.readUInt32LE(eocd) !== 0x06054b50) eocd--;
        if (eocd < 0) throw new UpstreamError('Not a ZIP archive: no end of central directory record');
        let entries = tail.readUInt16LE(eocd + 10);
        let cdSize = tail.readUInt32LE(eocd + 12);
        let cdOffset = tail.readUInt32LE(eocd + 16);
        if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
            const locator = eocd - 20;
            if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) throw new UpstreamError('ZIP64 locator missing');
            const recordOffset = Number(tail.readBigUInt64LE(locator + 8));
            const record = readAt(fd, recordOffset, 56);
            if (record.length < 56 || record.readUInt32LE(0) !== 0x06064b50)
                throw new UpstreamError('ZIP64 end of central directory record missing');
            entries = Number(record.readBigUInt64LE(32));
            cdSize = Number(record.readBigUInt64LE(40));
            cdOffset = Number(record.readBigUInt64LE(48));
        }
        if (entries > MAX_ZIP_ENTRIES) throw new UpstreamError(`ZIP has ${entries} entries, over the ${MAX_ZIP_ENTRIES} limit`);
        if (cdOffset + cdSize > fileSize) throw new UpstreamError('ZIP central directory lies outside the file');
        const cd = readAt(fd, cdOffset, cdSize);
        const matches = [];
        let offset = 0;
        for (let i = 0; i < entries; i++) {
            if (offset + 46 > cd.length || cd.readUInt32LE(offset) !== 0x02014b50)
                throw new UpstreamError(`Bad ZIP central directory header #${i}`);
            const nameLength = cd.readUInt16LE(offset + 28);
            const extraLength = cd.readUInt16LE(offset + 30);
            const commentLength = cd.readUInt16LE(offset + 32);
            const name = cd.toString('utf8', offset + 46, offset + 46 + nameLength);
            if (name === entryName) {
                matches.push({
                    name,
                    method: cd.readUInt16LE(offset + 10),
                    compressedSize: cd.readUInt32LE(offset + 20),
                    uncompressedSize: cd.readUInt32LE(offset + 24),
                    externalAttributes: cd.readUInt32LE(offset + 38)
                });
            }
            offset += 46 + nameLength + extraLength + commentLength;
        }
        if (matches.length !== 1) throw new UpstreamError(`Expected exactly one ${entryName} in the ZIP, found ${matches.length}`);
        const entry = matches[0];
        if (entry.uncompressedSize === 0xffffffff || entry.compressedSize === 0xffffffff)
            throw new UpstreamError(`${entryName} uses ZIP64 sizes`);
        if (((entry.externalAttributes >>> 16) & 0o170000) === 0o120000) throw new UpstreamError(`${entryName} is a symlink`);
        return entry;
    } finally {
        fs.closeSync(fd);
    }
}

/** Extracts one regular-file entry to `destPath` after checking its declared size against `maxBytes`. */
export function extractZipEntry(zipPath, entryName, destPath, maxBytes = MAX_APP_ASAR_BYTES) {
    if (!/^[A-Za-z0-9 ._/-]+$/.test(entryName) || entryName.split('/').includes('..')) {
        throw new UpstreamError(`Refusing unsafe ZIP entry name: ${JSON.stringify(entryName)}`);
    }
    const entry = findZipEntry(zipPath, entryName);
    if (entry.uncompressedSize > maxBytes)
        throw new UpstreamError(`${entryName} is ${entry.uncompressedSize} bytes, over the ${maxBytes}-byte limit`);
    const fd = fs.openSync(destPath, 'wx', 0o600);
    let res;
    try {
        res = spawnSync('unzip', ['-p', zipPath, entryName], { stdio: ['ignore', fd, 'pipe'], encoding: 'utf8' });
    } finally {
        fs.closeSync(fd);
    }
    const size = fs.statSync(destPath).size;
    if (res.error || res.status !== 0 || size !== entry.uncompressedSize) {
        fs.rmSync(destPath, { force: true });
        const detail = res.error ? res.error.message : (res.stderr || '').trim();
        throw new UpstreamError(
            `Extracting ${entryName} failed (exit ${res.status}, ${size}/${entry.uncompressedSize} bytes) ${detail}`.trim()
        );
    }
    return entry;
}

function extractCandidateLinesFromAsar(asarPath) {
    try {
        const buf = fs.readFileSync(asarPath);
        const H = buf.readUInt32LE(4);
        const jsonLen = buf.readUInt32LE(12);
        const dataStart = 8 + H;
        const tree = JSON.parse(buf.toString('utf8', 16, 16 + jsonLen));
        const uNode = tree?.files?.dist?.files?.['utils.js'];
        if (!uNode) return [];
        const content = buf.toString('utf8', dataStart + Number(uNode.offset), dataStart + Number(uNode.offset) + Number(uNode.size));
        const lines = content.split(/\r?\n/);
        const hits = [];
        for (let i = 0; i < lines.length; i++) {
            if (/(?:loadHubWindowUrl|loadURL|WindowUrl|did-finish-load|dom-ready)/.test(lines[i])) {
                hits.push(`L${i + 1}: ${lines[i].trim().slice(0, 140)}`);
            }
        }
        return hits.slice(0, 15);
    } catch {
        return [];
    }
}

export function verifyAsarFile(asarPath) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-host-verify-'));
    try {
        const docRes = spawnSync(process.execPath, [PATCHER, 'doctor', asarPath, '--json'], {
            encoding: 'utf8',
            env: { ...process.env, ELECTRON_NO_ASAR: '1' }
        });
        const doctor = docRes.stdout ? JSON.parse(docRes.stdout) : { status: 'ERROR', error: docRes.stderr };
        if (doctor.status === 'ANCHOR_MISSING' || docRes.status !== 0) {
            return {
                compatible: false,
                doctor,
                lifecycleOk: false,
                candidateHints: extractCandidateLinesFromAsar(asarPath)
            };
        }

        const patchedPath = path.join(tmpDir, 'patched.asar');
        const strippedPath = path.join(tmpDir, 'stripped.asar');

        const inj = spawnSync(process.execPath, [PATCHER, 'inject', asarPath, patchedPath], {
            encoding: 'utf8',
            env: { ...process.env, ELECTRON_NO_ASAR: '1' }
        });
        const verP = spawnSync(process.execPath, [PATCHER, 'verify-patched', patchedPath], {
            encoding: 'utf8',
            env: { ...process.env, ELECTRON_NO_ASAR: '1' }
        });
        const str = spawnSync(process.execPath, [PATCHER, 'strip', patchedPath, strippedPath], {
            encoding: 'utf8',
            env: { ...process.env, ELECTRON_NO_ASAR: '1' }
        });
        const verC = spawnSync(process.execPath, [PATCHER, 'verify-clean', strippedPath], {
            encoding: 'utf8',
            env: { ...process.env, ELECTRON_NO_ASAR: '1' }
        });

        let byteExact = false;
        if (doctor.status === 'CLEAN' && fs.existsSync(strippedPath)) {
            const origHash = crypto.createHash('sha256').update(fs.readFileSync(asarPath)).digest('hex');
            const stripHash = crypto.createHash('sha256').update(fs.readFileSync(strippedPath)).digest('hex');
            byteExact = origHash === stripHash;
        } else {
            byteExact = verC.status === 0;
        }

        const lifecycleOk = inj.status === 0 && verP.status === 0 && str.status === 0 && verC.status === 0 && byteExact;
        return {
            compatible: lifecycleOk,
            doctor,
            lifecycleOk,
            byteExact,
            candidateHints: lifecycleOk ? [] : extractCandidateLinesFromAsar(asarPath)
        };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

async function downloadAndVerifyRemoteMacAsar(entry) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-remote-mac-'));
    try {
        const zipPath = path.join(tmpDir, 'Antigravity.zip');
        await downloadVerified(entry.url, zipPath, { size: entry.size, sha512: entry.sha512 });
        const asarPath = path.join(tmpDir, 'app.asar');
        extractZipEntry(zipPath, MAC_APP_ASAR_ENTRY, asarPath);
        fs.rmSync(zipPath, { force: true });
        return { ...verifyAsarFile(asarPath), download: { url: entry.url, size: entry.size, sha512Verified: true } };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

/** Wraps text in a Markdown code span that the text cannot close; mentions and formatting inside it stay inert. */
export function markdownCode(value) {
    const text = String(value ?? '').replace(/[\r\n]+/g, ' ');
    const longestRun = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(longestRun + 1);
    const pad = text.startsWith('`') || text.endsWith('`') || longestRun > 0 ? ' ' : '';
    return `${fence}${pad}${text}${pad}${fence}`;
}

/** Renders the tracking issue body. Every value that comes from upstream goes through markdownCode. */
export function renderTrackingIssueBody(result, prUrl = '') {
    const v = result.asarVerification || {};
    const doc = v.doctor || {};
    const ok = Boolean(v.compatible);
    const badge = ok
        ? '✅ COMPATIBLE (真实 app.asar 注入 & 字节级剥离校验通过)'
        : '❌ INCOMPATIBLE (注入锚点或结构变更，需适配 manifest.json)';
    const lines = [
        `<!-- antigravity-build:${result.buildId} -->`,
        '云端巡检已从 Google Antigravity 官方自动更新通道拉取最新版本，核对 `size` 与 `sha512` 后完成真实 `app.asar` 注入回归测试（仅 macOS arm64 包）：',
        '',
        '| 项目 | 状态 |',
        '| :--- | :--- |',
        `| **官方最新版本** | ${markdownCode(result.latestHostVersion)} (build: ${markdownCode(result.buildId)}) |`,
        `| **仓库已登记版本** | ${markdownCode(result.verifiedHostVersion)} (主题版本: ${markdownCode(result.themeVersion)}) |`,
        `| **版本比较** | ${markdownCode(result.hostVersionStatus)} |`,
        `| **真实 ASAR 兼容性** | ${badge} |`,
        `| **命中注入锚点** | ${markdownCode(doc.matchedAnchor || '<NONE>')} |`,
        `| **ASAR SHA256 (前16位)** | ${markdownCode(`${doc.asarSha256 || 'N/A'}...`)} (${Number(doc.asarSize) || 0} bytes) |`
    ];
    for (const [key, label] of [
        ['mac_arm64', 'macOS arm64 官方包'],
        ['mac_x64', 'macOS x64 官方包'],
        ['win_x64', 'Windows x64 官方包']
    ]) {
        lines.push(`| **${label}** | ${markdownCode(result.platforms?.[key]?.url || 'N/A')} |`);
    }
    if (prUrl) lines.push(`| **自动同步 PR** | ${markdownCode(prUrl)} |`);
    const hints = Array.isArray(v.candidateHints) ? v.candidateHints.map((line) => String(line)) : [];
    if (hints.length) {
        const body = hints.join('\n');
        const longestRun = Math.max(2, ...(body.match(/`+/g) || []).map((run) => run.length));
        const fence = '`'.repeat(longestRun + 1);
        lines.push('', '### 候选锚点代码片段 (`dist/utils.js`)', `${fence}text`, body, fence);
    }
    return `${lines.join('\n')}\n`;
}

async function runCli() {
    const args = process.argv.slice(2);
    const asJson = args.includes('--json');
    const verifyRemote = args.includes('--verify-remote-asar');
    const syncManifest = args.includes('--sync-manifest');
    const localIdx = args.indexOf('--verify-local-asar');
    const localAsar = localIdx >= 0 ? args[localIdx + 1] : '';

    const issueBodyIdx = args.indexOf('--issue-body');
    const issueBodyPath = issueBodyIdx >= 0 ? args[issueBodyIdx + 1] : '';

    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    const baseUrl = String(manifest.hostUpdaterUrl || '').replace(/\/+$/, '');
    const updaterHost = assertAllowedUrl(baseUrl, [new URL(baseUrl).hostname.toLowerCase()]).hostname.toLowerCase();
    const verifiedHostVersion = String(manifest.verifiedHostVersion || '');
    if (!parseSemver(verifiedHostVersion)) {
        throw new UpstreamError(`manifest.json verifiedHostVersion is not SemVer: ${JSON.stringify(verifiedHostVersion)}`);
    }

    const channels = {
        win_x64: 'latest-x64-win.yml',
        mac_arm64: 'latest-arm64-mac.yml',
        mac_x64: 'latest-x64-mac.yml'
    };

    const platforms = {};
    for (const [key, file] of Object.entries(channels)) {
        const raw = await fetchBuffer(`${baseUrl}/${file}`, { allowedHosts: [updaterHost], maxBytes: MAX_UPDATER_YAML_BYTES });
        platforms[key] = parseUpstreamChannel(raw.toString('utf8'), key);
    }

    // macOS arm64 is the platform that gets the real injection test, so it defines the latest version.
    const latestVersion = platforms.mac_arm64.version;
    const buildId = platforms.mac_arm64.buildId;
    const hostVersionStatus = classifyHostVersion(latestVersion, verifiedHostVersion);
    const platformVersionsMatch = Object.values(platforms).every((entry) => entry.version === latestVersion);

    let asarVerification = null;
    if (localAsar) {
        asarVerification = verifyAsarFile(localAsar);
    } else if (verifyRemote) {
        asarVerification = await downloadAndVerifyRemoteMacAsar(platforms.mac_arm64);
    }

    // Only a newer, verified-compatible host may move verifiedHostVersion; a rollback never does.
    let manifestSync = null;
    if (syncManifest && hostVersionStatus === 'new' && asarVerification && asarVerification.compatible) {
        manifestSync = syncManifestHostVersion(MANIFEST_PATH, latestVersion);
    }

    const result = {
        checkedAt: new Date().toISOString(),
        themeVersion: manifest.version,
        verifiedHostVersion,
        latestHostVersion: latestVersion,
        buildId,
        isNewHostVersion: hostVersionStatus === 'new',
        hostVersionStatus,
        platformVersionsMatch,
        platforms,
        asarVerification,
        manifestSync
    };

    if (issueBodyPath) {
        fs.writeFileSync(issueBodyPath, renderTrackingIssueBody(result), 'utf8');
    }

    if (asJson) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        console.log('=== Antigravity Official Release Monitor ===');
        console.log(`Latest Host Version   : ${result.latestHostVersion} (build: ${result.buildId})`);
        console.log(`Verified Host Version : ${result.verifiedHostVersion}`);
        console.log(`Host Version Status   : ${result.hostVersionStatus}${platformVersionsMatch ? '' : ' (platform versions differ)'}`);
        console.log(`Windows x64 Package   : ${platforms.win_x64?.url}`);
        console.log(`macOS arm64 Package   : ${platforms.mac_arm64?.url}`);
        console.log(`macOS x64 Package     : ${platforms.mac_x64?.url}`);
        if (asarVerification) {
            console.log(`ASAR Compatibility    : ${asarVerification.compatible ? 'COMPATIBLE (INJECT & STRIP OK)' : 'INCOMPATIBLE'}`);
            console.log(`Matched Anchor        : ${asarVerification.doctor?.matchedAnchor || '<NONE>'}`);
        }
        if (manifestSync) {
            console.log(
                `Manifest Host Sync    : ${manifestSync.updated ? `${manifestSync.previousVersion} -> ${manifestSync.verifiedHostVersion}` : `Already at ${manifestSync.verifiedHostVersion}`}`
            );
        }
        console.log('============================================');
    }

    if (asarVerification && !asarVerification.compatible) {
        process.exit(2);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    runCli().catch((err) => {
        console.error(err && err.message ? err.message : String(err));
        process.exit(1);
    });
}
