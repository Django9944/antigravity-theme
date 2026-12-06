#!/usr/bin/env node
// @ts-check
'use strict';

// Ensure Electron's built-in ASAR filesystem intercept never hijacks fs calls when run directly
if (require.main === module) {
    /** @type {NodeJS.Process & { noAsar?: boolean }} */ (process).noAsar = true;
}

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MANIFEST_PATH = path.resolve(__dirname, '..', 'manifest.json');
const HOOK_BODY_PATH = path.resolve(__dirname, 'hook-body.js');
const FUSE_SENTINEL_BUF = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
const ASAR_ERROR_CODES = Object.freeze({
    HEADER_LENGTH_INVALID: 'HEADER_LENGTH_INVALID',
    BLOCK_HASH_MISMATCH: 'BLOCK_HASH_MISMATCH',
    OFFSET_OUT_OF_BOUNDS: 'OFFSET_OUT_OF_BOUNDS'
});

class AsarError extends Error {
    /**
     * @param {string} code
     * @param {string} message
     */
    constructor(code, message) {
        super(message);
        this.name = 'AsarError';
        this.code = code;
    }
}

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function loadManifest(manifestPath = MANIFEST_PATH) {
    if (!fs.existsSync(manifestPath)) {
        throw new Error(`找不到清单文件: ${manifestPath}`);
    }
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(raw);
    for (const key of ['hookVersion', 'hookStartMarker', 'hookEndMarker', 'legacyMarker']) {
        if (typeof manifest[key] !== 'string' || !manifest[key].trim()) {
            throw new Error(`清单文件缺少必要字段: ${key}`);
        }
    }
    if (!Array.isArray(manifest.anchors)) {
        throw new Error('清单文件缺少必要字段: anchors');
    }
    return manifest;
}

function loadHookBody(hookBodyPath = HOOK_BODY_PATH) {
    if (!fs.existsSync(hookBodyPath)) {
        throw new Error(`找不到 Hook 模板文件: ${hookBodyPath}`);
    }
    return fs.readFileSync(hookBodyPath, 'utf8').replace(/\r\n/g, '\n').trimEnd();
}

function buildHookBlock(manifest, hookBody) {
    const normalizedBody = String(hookBody).replace(/\r\n/g, '\n').trimEnd();
    return `\n${manifest.hookStartMarker}\n${normalizedBody}\n${manifest.hookEndMarker}`;
}

function buildHookPatterns(manifest) {
    const startEsc = escapeRegExp(manifest.hookStartMarker);
    const verEsc = escapeRegExp(manifest.hookVersion);
    const endEsc = escapeRegExp(manifest.hookEndMarker);
    const legacyEsc = escapeRegExp(manifest.legacyMarker);
    const startAnyVer = verEsc && startEsc.includes(verEsc) ? startEsc.replace(verEsc, 'v\\d+') : startEsc;
    return {
        outdatedHookRe: new RegExp(startAnyVer),
        blockLeadingNewlineRe: new RegExp(`\\r?\\n${startAnyVer}[\\s\\S]*?${endEsc}`, 'g'),
        blockTrailingNewlineRe: new RegExp(`${startAnyVer}[\\s\\S]*?${endEsc}\\r?\\n?`, 'g'),
        legacyBlockRe: new RegExp(
            `[ \\t]*// === Antigravity ${legacyEsc}(?: v\\d+)? \\(start\\) ===[\\s\\S]*?// === Antigravity ${legacyEsc}(?: v\\d+)? \\(end\\) ===\\r?\\n?`,
            'g'
        )
    };
}

let cachedConfigKey = null;
let cachedConfigValue = null;

function getEngineConfig(manifestPath = MANIFEST_PATH, hookBodyPath = HOOK_BODY_PATH) {
    const resolvedManifest = path.resolve(manifestPath);
    const resolvedBody = path.resolve(hookBodyPath);
    const cacheKey = `${resolvedManifest}\0${resolvedBody}`;
    if (cachedConfigKey === cacheKey && cachedConfigValue) {
        return cachedConfigValue;
    }
    const manifest = loadManifest(resolvedManifest);
    const hookBody = loadHookBody(resolvedBody);
    const patterns = buildHookPatterns(manifest);
    const cfg = {
        manifest,
        hookBody,
        hookBlock: buildHookBlock(manifest, hookBody),
        anchors: manifest.anchors,
        anchorFallbackRe: manifest.anchorFallbackRegex ? new RegExp(manifest.anchorFallbackRegex) : null,
        hookVersion: manifest.hookVersion,
        hookStartMarker: manifest.hookStartMarker,
        hookEndMarker: manifest.hookEndMarker,
        legacyMarker: manifest.legacyMarker,
        currentPatchStatus: `PATCHED_${String(manifest.hookVersion).toUpperCase()}`,
        ...patterns
    };
    cachedConfigKey = cacheKey;
    cachedConfigValue = cfg;
    return cfg;
}

function findAnchor(text, cfg = getEngineConfig()) {
    if (!text) return null;
    for (const candidate of cfg.anchors) {
        if (text.includes(candidate)) return candidate;
    }
    if (cfg.anchorFallbackRe) {
        const match = text.match(cfg.anchorFallbackRe);
        if (match) return match[0];
    }
    return null;
}

function collectUtilsEntries(root) {
    const entries = [];
    function walk(node, relPath) {
        if (!node || typeof node !== 'object' || !node.files || typeof node.files !== 'object') {
            return;
        }
        for (const [name, child] of Object.entries(node.files)) {
            if (!child || typeof child !== 'object') continue;
            const nextRel = relPath ? `${relPath}/${name}` : name;
            if (child.files) {
                walk(child, nextRel);
            } else if (name === 'utils.js' && child.offset !== undefined && child.size !== undefined) {
                entries.push({ relPath: nextRel, node: child });
            }
        }
    }
    walk(root, '');
    entries.sort((a, b) => {
        if (a.relPath === 'dist/utils.js') return -1;
        if (b.relPath === 'dist/utils.js') return 1;
        return a.relPath.localeCompare(b.relPath);
    });
    return entries;
}

function readExact(fd, length, position) {
    const buf = Buffer.allocUnsafe(length);
    let totalRead = 0;
    while (totalRead < length) {
        const n = fs.readSync(fd, buf, totalRead, length - totalRead, position + totalRead);
        if (n <= 0) {
            throw new Error(`ASAR 读取越界: 期望 ${length} 字节，实际仅读取 ${totalRead} 字节`);
        }
        totalRead += n;
    }
    return buf;
}

function writeAll(fd, buf) {
    let offset = 0;
    while (offset < buf.length) {
        const n = fs.writeSync(fd, buf, offset, buf.length - offset);
        if (n <= 0) {
            throw new Error('写入 ASAR 文件失败');
        }
        offset += n;
    }
}

function streamCopyBytes(inFd, outFd, startPos, totalBytes) {
    if (totalBytes <= 0) return;
    const chunkSize = 4 * 1024 * 1024;
    const chunk = Buffer.allocUnsafe(Math.min(chunkSize, totalBytes));
    let remaining = totalBytes;
    let pos = startPos;
    while (remaining > 0) {
        const toRead = Math.min(chunk.length, remaining);
        const n = fs.readSync(inFd, chunk, 0, toRead, pos);
        if (n <= 0) {
            throw new Error(`流式复制 ASAR 片段时意外到达末尾 (pos=${pos})`);
        }
        writeAll(outFd, chunk.subarray(0, n));
        pos += n;
        remaining -= n;
    }
}

function streamSha256Hex(filePath) {
    const hash = crypto.createHash('sha256');
    const chunkSize = 4 * 1024 * 1024;
    const chunk = Buffer.allocUnsafe(chunkSize);
    const fd = fs.openSync(filePath, 'r');
    try {
        let pos = 0;
        while (true) {
            const n = fs.readSync(fd, chunk, 0, chunkSize, pos);
            if (n <= 0) break;
            hash.update(chunk.subarray(0, n));
            pos += n;
        }
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex');
}

function parseAsar(filePath, cfg = getEngineConfig()) {
    if (!fs.existsSync(filePath)) {
        throw new Error(`ASAR 文件不存在: ${filePath}`);
    }
    const fd = fs.openSync(filePath, 'r');
    try {
        const stat = fs.fstatSync(fd);
        const fileSize = stat.size;
        if (fileSize < 16) {
            throw new AsarError(ASAR_ERROR_CODES.HEADER_LENGTH_INVALID, `ASAR 文件长度不足 16 字节: ${filePath}`);
        }
        const prefix = readExact(fd, 16, 0);
        const u0 = prefix.readUInt32LE(0);
        const H = prefix.readUInt32LE(4);
        const payloadSize = prefix.readUInt32LE(8);
        const jsonLen = prefix.readUInt32LE(12);
        const dataStart = 8 + H;
        if (u0 !== 4 || jsonLen === 0 || 16 + jsonLen > fileSize || dataStart > fileSize) {
            throw new AsarError(
                ASAR_ERROR_CODES.HEADER_LENGTH_INVALID,
                `ASAR 头部结构无效 (u0=${u0}, H=${H}, jsonLen=${jsonLen}, len=${fileSize})`
            );
        }
        const headerJsonBuf = readExact(fd, jsonLen, 16);
        const tree = JSON.parse(headerJsonBuf.toString('utf8'));
        const candidates = collectUtilsEntries(tree);
        if (candidates.length === 0) {
            throw new Error('ASAR 头部未找到 utils.js 条目');
        }

        let selected = null;
        for (const item of candidates) {
            const offset = Number(item.node.offset);
            const size = Number(item.node.size);
            if (!Number.isFinite(offset) || !Number.isFinite(size) || offset < 0 || size <= 0 || dataStart + offset + size > fileSize) {
                continue;
            }
            const utilsBuf = readExact(fd, size, dataStart + offset);
            const content = utilsBuf.toString('utf8');
            if (findAnchor(content, cfg) || content.includes(cfg.hookStartMarker) || content.includes(cfg.legacyMarker)) {
                selected = { ...item, offset, size, utilsBuf, content };
                break;
            }
            if (!selected) {
                selected = { ...item, offset, size, utilsBuf, content };
            }
        }

        if (!selected) {
            throw new AsarError(ASAR_ERROR_CODES.OFFSET_OUT_OF_BOUNDS, 'ASAR 中的 utils.js 偏移或大小越界');
        }

        return {
            filePath,
            fileSize,
            headerJsonBuf,
            H,
            payloadSize,
            jsonLen,
            dataStart,
            tree,
            utilsPath: selected.relPath,
            utilsNode: selected.node,
            offset: selected.offset,
            size: selected.size,
            utilsBuf: selected.utilsBuf,
            content: selected.content
        };
    } finally {
        fs.closeSync(fd);
    }
}

function stripHooksFromText(text, cfg = getEngineConfig()) {
    let out = text;
    out = out.replace(cfg.blockLeadingNewlineRe, '');
    out = out.replace(cfg.blockTrailingNewlineRe, '');
    out = out.replace(cfg.legacyBlockRe, '');
    return out;
}

function assertNodeIntegrity(parsed, node) {
    const off = Number(node.offset);
    const sz = Number(node.size);
    if (!Number.isFinite(off) || !Number.isFinite(sz) || off < 0 || sz < 0 || parsed.dataStart + off + sz > parsed.fileSize) {
        throw new AsarError(ASAR_ERROR_CODES.OFFSET_OUT_OF_BOUNDS, `ASAR 条目偏移越界 (offset=${off}, size=${sz})`);
    }
    if (!node.integrity) return;
    let slice = null;
    if (node === parsed.utilsNode && parsed.utilsBuf && parsed.utilsBuf.length === sz) {
        slice = parsed.utilsBuf;
    } else {
        const fd = fs.openSync(parsed.filePath, 'r');
        try {
            slice = readExact(fd, sz, parsed.dataStart + off);
        } finally {
            fs.closeSync(fd);
        }
    }
    const fullHash = crypto.createHash('sha256').update(slice).digest('hex');
    if (fullHash !== String(node.integrity.hash).toLowerCase()) {
        throw new AsarError(ASAR_ERROR_CODES.BLOCK_HASH_MISMATCH, 'ASAR 文件完整 SHA-256 哈希校验失败');
    }
    const bs = Number(node.integrity.blockSize) || 4194304;
    const blocks = node.integrity.blocks || [];
    const expectedBlocks = sz === 0 ? 0 : Math.ceil(sz / bs);
    if (blocks.length !== expectedBlocks) {
        throw new AsarError(
            ASAR_ERROR_CODES.BLOCK_HASH_MISMATCH,
            `ASAR 分块数量不匹配 (expected=${expectedBlocks}, actual=${blocks.length})`
        );
    }
    for (let i = 0; i < blocks.length; i++) {
        const bSlice = slice.subarray(i * bs, Math.min((i + 1) * bs, sz));
        const bHash = crypto.createHash('sha256').update(bSlice).digest('hex');
        if (bHash !== String(blocks[i]).toLowerCase()) {
            throw new AsarError(ASAR_ERROR_CODES.BLOCK_HASH_MISMATCH, `ASAR 分块 #${i} 哈希校验失败`);
        }
    }
}

function verifyNodeIntegrity(parsed, node) {
    try {
        assertNodeIntegrity(parsed, node);
        return true;
    } catch (err) {
        if (err instanceof AsarError) return false;
        throw err;
    }
}

function verifyAllBounds(parsed, root) {
    let ok = true;
    function walk(n) {
        if (!n || !n.files) return;
        for (const v of Object.values(n.files)) {
            if (!v || typeof v !== 'object') continue;
            if (v.files) {
                walk(v);
            } else if (v.offset !== undefined && v.size !== undefined) {
                const off = Number(v.offset);
                const sz = Number(v.size);
                if (!Number.isFinite(off) || !Number.isFinite(sz) || off < 0 || sz < 0 || parsed.dataStart + off + sz > parsed.fileSize) {
                    ok = false;
                }
            }
        }
    }
    walk(root);
    return ok;
}

function writeRebuiltAsar(parsed, newUtilsStr, outputAsar) {
    const { filePath, fileSize, dataStart, tree, utilsNode, offset: oldOff, size: oldSize } = parsed;
    const newUtilsBuf = Buffer.from(newUtilsStr, 'utf8');
    const delta = newUtilsBuf.length - oldSize;

    utilsNode.size = newUtilsBuf.length;
    const bs = (utilsNode.integrity && Number(utilsNode.integrity.blockSize)) || 4194304;
    const blocks = [];
    for (let i = 0; i < newUtilsBuf.length; i += bs) {
        blocks.push(
            crypto
                .createHash('sha256')
                .update(newUtilsBuf.subarray(i, Math.min(i + bs, newUtilsBuf.length)))
                .digest('hex')
        );
    }
    utilsNode.integrity = {
        algorithm: 'SHA256',
        hash: crypto.createHash('sha256').update(newUtilsBuf).digest('hex'),
        blockSize: bs,
        blocks
    };

    function shiftOffsets(node) {
        if (!node || !node.files) return;
        for (const v of Object.values(node.files)) {
            if (!v || typeof v !== 'object') continue;
            if (v.files) {
                shiftOffsets(v);
            } else if (v.offset !== undefined && Number(v.offset) > oldOff) {
                v.offset = String(Number(v.offset) + delta);
            }
        }
    }
    shiftOffsets(tree);

    const newJsonBuf = Buffer.from(JSON.stringify(tree), 'utf8');
    const pad = (4 - (newJsonBuf.length % 4)) % 4;
    const newPayloadSize = 4 + newJsonBuf.length + pad;
    const newH = 8 + newJsonBuf.length + pad;
    const headerBuf = Buffer.alloc(16 + newJsonBuf.length + pad, 0);
    headerBuf.writeUInt32LE(4, 0);
    headerBuf.writeUInt32LE(newH, 4);
    headerBuf.writeUInt32LE(newPayloadSize, 8);
    headerBuf.writeUInt32LE(newJsonBuf.length, 12);
    newJsonBuf.copy(headerBuf, 16);

    const sameTarget = path.resolve(outputAsar) === path.resolve(filePath);
    const writeTarget = sameTarget
        ? path.join(path.dirname(outputAsar), `.${path.basename(outputAsar)}.rebuild.${process.pid}.${Date.now()}`)
        : outputAsar;

    const inFd = fs.openSync(filePath, 'r');
    let outFd = fs.openSync(writeTarget, 'w');
    let renamed = !sameTarget;
    try {
        writeAll(outFd, headerBuf);
        streamCopyBytes(inFd, outFd, dataStart, oldOff);
        writeAll(outFd, newUtilsBuf);
        const tailStart = dataStart + oldOff + oldSize;
        streamCopyBytes(inFd, outFd, tailStart, fileSize - tailStart);
        fs.fsyncSync(outFd);
        fs.closeSync(outFd);
        outFd = -1;
        if (sameTarget) {
            fs.renameSync(writeTarget, outputAsar);
            renamed = true;
        }
    } catch (err) {
        if (outFd !== -1) {
            try {
                fs.closeSync(outFd);
            } catch {}
            outFd = -1;
        }
        if ((sameTarget && !renamed) || (!sameTarget && path.resolve(writeTarget) !== path.resolve(filePath))) {
            try {
                fs.rmSync(writeTarget, { force: true });
            } catch {}
        }
        throw err;
    } finally {
        if (outFd !== -1) {
            try {
                fs.closeSync(outFd);
            } catch {}
        }
        fs.closeSync(inFd);
    }
    return fs.statSync(outputAsar).size;
}

function readFuseWireFromBinary(binPath) {
    const chunkSize = 4 * 1024 * 1024;
    const overlap = 128;
    const chunk = Buffer.allocUnsafe(chunkSize);
    const fd = fs.openSync(binPath, 'r');
    try {
        const stat = fs.fstatSync(fd);
        let pos = 0;
        while (pos < stat.size) {
            const bytesRead = fs.readSync(fd, chunk, 0, chunkSize, pos);
            if (bytesRead <= 0) break;
            const hit = chunk.subarray(0, bytesRead).indexOf(FUSE_SENTINEL_BUF);
            if (hit !== -1) {
                const tail = Buffer.alloc(128);
                const tailRead = fs.readSync(fd, tail, 0, tail.length, pos + hit);
                if (tailRead >= 34 && tail.subarray(0, 32).equals(FUSE_SENTINEL_BUF)) {
                    const fuseVersion = tail[32];
                    const fuseCount = tail[33];
                    const readFlag = (idx) => {
                        if (idx >= fuseCount || 34 + idx >= tailRead) return null;
                        const b = tail[34 + idx];
                        if (b === 0x31) return true;
                        if (b === 0x30) return false;
                        return null;
                    };
                    return {
                        fuseVersion,
                        fuseCount,
                        runAsNodeEnabled: readFlag(0),
                        asarIntegrityValidationEnabled: readFlag(4),
                        onlyLoadAppFromAsarEnabled: readFlag(5)
                    };
                }
            }
            if (pos + bytesRead >= stat.size) break;
            pos += Math.max(1, bytesRead - overlap);
        }
    } finally {
        fs.closeSync(fd);
    }
    return null;
}

function inspectHostFuses(targetAsar, parsed) {
    const absAsar = path.resolve(targetAsar);
    const resDir = path.dirname(absAsar);
    const parentDir = path.dirname(resDir);
    const isMacBundle = path.basename(resDir) === 'Resources' && path.basename(parentDir) === 'Contents';

    const candidates = isMacBundle
        ? [
              path.join(parentDir, 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework'),
              path.join(parentDir, 'Frameworks', 'Electron Framework.framework', 'Electron Framework')
          ]
        : [path.join(parentDir, 'Antigravity.exe'), path.join(parentDir, 'antigravity'), path.join(parentDir, 'Electron')];

    let binaryPath = null;
    let wire = null;
    for (const c of candidates) {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) {
            binaryPath = c;
            wire = readFuseWireFromBinary(c);
            if (wire) break;
        }
    }

    const actualHeaderSha256 = crypto.createHash('sha256').update(parsed.headerJsonBuf).digest('hex');
    let plistExpectedHeaderSha256 = null;
    let plistHeaderMatch = null;
    if (isMacBundle) {
        const plistPath = path.join(parentDir, 'Info.plist');
        if (fs.existsSync(plistPath)) {
            try {
                const plistText = fs.readFileSync(plistPath, 'utf8');
                const integrityIdx = plistText.indexOf('<key>ElectronAsarIntegrity</key>');
                if (integrityIdx !== -1) {
                    const sub = plistText.slice(integrityIdx);
                    const asarBase = path.basename(absAsar).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const m = sub.match(
                        new RegExp(
                            `<key>Resources/${asarBase}</key>\\s*<dict>(?:(?!</dict>)[\\s\\S])*?<key>hash</key>\\s*<string>([a-fA-F0-9]{64})</string>`,
                            'i'
                        )
                    );
                    if (m) {
                        plistExpectedHeaderSha256 = m[1].toLowerCase();
                        plistHeaderMatch = plistExpectedHeaderSha256 === actualHeaderSha256;
                    }
                }
            } catch {}
        }
    }

    return {
        binaryFound: Boolean(binaryPath),
        binaryPath,
        fuseVersion: wire ? wire.fuseVersion : null,
        fuseCount: wire ? wire.fuseCount : null,
        runAsNodeEnabled: wire ? wire.runAsNodeEnabled : null,
        asarIntegrityValidationEnabled: wire ? wire.asarIntegrityValidationEnabled : null,
        onlyLoadAppFromAsarEnabled: wire ? wire.onlyLoadAppFromAsarEnabled : null,
        actualHeaderSha256,
        plistExpectedHeaderSha256,
        plistHeaderMatch
    };
}

function runCli(argv = process.argv.slice(2), io = console, manifestPath = MANIFEST_PATH, hookBodyPath = HOOK_BODY_PATH) {
    try {
        const [action, targetAsar, outputAsar] = argv;

        if (!action) {
            io.error('用法: asar-patcher.js <inspect [--json]|verify-patched|verify-clean|inject|strip|doctor|meta> [args...]');
            return 1;
        }

        const cfg = getEngineConfig(manifestPath, hookBodyPath);

        if (action === 'meta') {
            const key = targetAsar;
            if (!key) {
                io.log(JSON.stringify(cfg.manifest, null, 2));
                return 0;
            }
            const val = cfg.manifest[key];
            if (val === undefined) {
                io.error(`manifest.json 中不存在字段: ${key}`);
                return 1;
            }
            io.log(typeof val === 'string' ? val : JSON.stringify(val));
            return 0;
        }

        if (!targetAsar) {
            io.error(`操作 ${action} 需要提供目标 app.asar 路径`);
            return 1;
        }

        const parsed = parseAsar(targetAsar, cfg);
        const hasCurrentHook = parsed.content.includes(cfg.hookStartMarker) && parsed.content.includes(cfg.hookEndMarker);
        const hasOutdatedHook = !hasCurrentHook && cfg.outdatedHookRe.test(parsed.content);
        const hasLegacyHook = parsed.content.includes(cfg.legacyMarker);
        const matchedAnchor = findAnchor(parsed.content, cfg);
        const hasAnchor = Boolean(matchedAnchor);
        const status = !hasAnchor
            ? 'ANCHOR_MISSING'
            : hasCurrentHook
              ? cfg.currentPatchStatus
              : hasOutdatedHook || hasLegacyHook
                ? 'PATCHED_LEGACY'
                : 'CLEAN';

        if (action === 'inspect') {
            if (outputAsar === '--json') {
                // Exit 0 whenever the archive parses; callers decide from the hook markers, not the anchor.
                io.log(JSON.stringify({ status, hasCurrentHook, hasOutdatedHook, hasLegacyHook, hasAnchor }));
                return 0;
            }
            if (!hasAnchor) {
                io.error('ANCHOR_MISSING');
                return 2;
            }
            if (hasCurrentHook) {
                io.log(cfg.currentPatchStatus);
            } else if (hasOutdatedHook || hasLegacyHook) {
                io.log('PATCHED_LEGACY');
            } else {
                io.log('CLEAN');
            }
            return 0;
        }

        if (action === 'doctor') {
            const integrityOk = verifyNodeIntegrity(parsed, parsed.utilsNode);
            const boundsOk = verifyAllBounds(parsed, parsed.tree);
            const fuses = inspectHostFuses(targetAsar, parsed);
            const report = {
                manifestVersion: cfg.manifest.version,
                repo: cfg.manifest.repo,
                hookVersion: cfg.hookVersion,
                platform: process.platform,
                arch: process.arch,
                nodeVersion: process.version,
                asarSize: parsed.fileSize,
                asarSha256: streamSha256Hex(targetAsar).slice(0, 16),
                utilsPath: parsed.utilsPath,
                utilsSize: parsed.size,
                status,
                matchedAnchor: matchedAnchor || null,
                hasCurrentHook,
                hasOutdatedHook,
                hasLegacyHook,
                integrityOk,
                boundsOk,
                fuses
            };
            if (outputAsar === '--json') {
                io.log(JSON.stringify(report, null, 2));
            } else {
                const runAsNodeLabel =
                    fuses.runAsNodeEnabled === true ? 'Enabled' : fuses.runAsNodeEnabled === false ? 'Disabled' : 'Unavailable';
                const fuseLabel =
                    fuses.asarIntegrityValidationEnabled === true
                        ? 'Enabled (BLOCKED)'
                        : fuses.asarIntegrityValidationEnabled === false
                          ? 'Disabled (safe)'
                          : 'Unavailable';
                const plistLabel = fuses.plistHeaderMatch === true ? 'Match' : fuses.plistHeaderMatch === false ? 'Mismatch' : 'N/A';
                io.log('--- Antigravity Theme Doctor ---');
                io.log(`Theme Version  : ${report.manifestVersion} (${report.repo})`);
                io.log(`Platform       : ${report.platform}/${report.arch} (Node ${report.nodeVersion})`);
                io.log(`ASAR Size      : ${report.asarSize} bytes (sha256:${report.asarSha256}...)`);
                io.log(`Utils Entry    : ${report.utilsPath} (${report.utilsSize} bytes)`);
                io.log(`Patch Status   : ${report.status}`);
                io.log(`Matched Anchor : ${report.matchedAnchor || '<NONE>'}`);
                io.log(`Integrity OK   : ${report.integrityOk}`);
                io.log(`Bounds OK      : ${report.boundsOk}`);
                io.log(`Fuse RunAsNode : ${runAsNodeLabel}`);
                io.log(`Fuse Integrity : ${fuseLabel}`);
                io.log(`Plist Hash     : ${plistLabel}`);
                io.log('--------------------------------');
            }
            const fuseSafe = fuses.asarIntegrityValidationEnabled !== true;
            return hasAnchor && integrityOk && boundsOk && fuseSafe ? 0 : 2;
        }

        if (action === 'verify-patched') {
            const integrityOk = verifyNodeIntegrity(parsed, parsed.utilsNode);
            const boundsOk = verifyAllBounds(parsed, parsed.tree);
            const hasCandidates =
                parsed.content.includes('_ctCandidates') &&
                parsed.content.includes("require('path')") &&
                parsed.content.includes("app.getPath('userData')");
            if (hasCurrentHook && hasAnchor && hasCandidates && integrityOk && boundsOk) {
                io.log('VERIFY_OK');
                return 0;
            }
            io.error(
                `VERIFY_FAILED: hook=${hasCurrentHook} anchor=${hasAnchor} candidates=${hasCandidates} integrity=${integrityOk} bounds=${boundsOk}`
            );
            return 1;
        }

        if (action === 'verify-clean') {
            const integrityOk = verifyNodeIntegrity(parsed, parsed.utilsNode);
            const boundsOk = verifyAllBounds(parsed, parsed.tree);
            if (!hasCurrentHook && !hasOutdatedHook && !hasLegacyHook && hasAnchor && integrityOk && boundsOk) {
                io.log('CLEAN_OK');
                return 0;
            }
            io.error(
                `CLEAN_VERIFY_FAILED: current=${hasCurrentHook} outdated=${hasOutdatedHook} legacy=${hasLegacyHook} anchor=${hasAnchor} integrity=${integrityOk} bounds=${boundsOk}`
            );
            return 1;
        }

        if (action === 'strip') {
            if (!outputAsar) throw new Error('strip 需要提供输出文件路径');
            const cleanUtils = stripHooksFromText(parsed.content, cfg);
            if (cleanUtils.includes(cfg.hookStartMarker) || cfg.outdatedHookRe.test(cleanUtils) || cleanUtils.includes(cfg.legacyMarker)) {
                throw new Error('剥离旧版钩子失败，内容仍有残留标记');
            }
            writeRebuiltAsar(parsed, cleanUtils, outputAsar);
            const check = parseAsar(outputAsar, cfg);
            if (!verifyNodeIntegrity(check, check.utilsNode) || !verifyAllBounds(check, check.tree)) {
                throw new Error('剥离后的 ASAR 完整性校验未通过');
            }
            io.log('STRIP_OK');
            return 0;
        }

        if (action === 'inject') {
            if (!outputAsar) throw new Error('inject 需要提供输出文件路径');
            const fuses = inspectHostFuses(targetAsar, parsed);
            if (fuses.asarIntegrityValidationEnabled === true) {
                throw new Error(
                    '检测到宿主启用了 Electron EnableEmbeddedAsarIntegrityValidation Fuse，修改 app.asar 将导致应用无法启动，已安全拒绝注入。'
                );
            }
            const cleanUtils = stripHooksFromText(parsed.content, cfg);
            const anchorToUse = findAnchor(cleanUtils, cfg);
            if (!anchorToUse) {
                throw new Error('未找到注入锚点（loadHubWindowUrl / win.loadURL）');
            }
            const newUtils = cleanUtils.replace(anchorToUse, () => anchorToUse + cfg.hookBlock);
            const outSize = writeRebuiltAsar(parsed, newUtils, outputAsar);
            const check = parseAsar(outputAsar, cfg);
            if (
                !check.content.includes(cfg.hookStartMarker) ||
                !verifyNodeIntegrity(check, check.utilsNode) ||
                !verifyAllBounds(check, check.tree)
            ) {
                throw new Error('注入后的临时 ASAR 完整性校验未通过');
            }
            io.log(`INJECT_OK:${outSize - parsed.fileSize}`);
            return 0;
        }

        throw new Error(`未知操作: ${action}`);
    } catch (err) {
        io.error(err && err.message ? err.message : String(err));
        return 1;
    }
}

function main(argv = process.argv.slice(2)) {
    return runCli(argv, console, MANIFEST_PATH, HOOK_BODY_PATH);
}

if (require.main === module) {
    process.exitCode = main(process.argv.slice(2));
}

module.exports = {
    MANIFEST_PATH,
    HOOK_BODY_PATH,
    ASAR_ERROR_CODES,
    AsarError,
    loadManifest,
    loadHookBody,
    buildHookBlock,
    getEngineConfig,
    findAnchor,
    stripHooksFromText,
    parseAsar,
    assertNodeIntegrity,
    verifyNodeIntegrity,
    verifyAllBounds,
    writeRebuiltAsar,
    inspectHostFuses,
    runCli,
    main
};
