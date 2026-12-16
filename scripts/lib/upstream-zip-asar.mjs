// @ts-check

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadVerified, UpstreamError } from './upstream-manifest.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PATCHER = path.join(ROOT, 'core', 'asar-patcher.js');

export const MAX_APP_ASAR_BYTES = 512 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 200000;
const MAC_APP_ASAR_ENTRY = 'Antigravity.app/Contents/Resources/app.asar';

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
      if (record.length < 56 || record.readUInt32LE(0) !== 0x06064b50) {
        throw new UpstreamError('ZIP64 end of central directory record missing');
      }
      entries = Number(record.readBigUInt64LE(32));
      cdSize = Number(record.readBigUInt64LE(40));
      cdOffset = Number(record.readBigUInt64LE(48));
    }
    if (entries > MAX_ZIP_ENTRIES)
      throw new UpstreamError(`ZIP has ${entries} entries, over the ${MAX_ZIP_ENTRIES} limit`);
    if (cdOffset + cdSize > fileSize) throw new UpstreamError('ZIP central directory lies outside the file');
    const cd = readAt(fd, cdOffset, cdSize);
    const matches = [];
    let offset = 0;
    for (let i = 0; i < entries; i++) {
      if (offset + 46 > cd.length || cd.readUInt32LE(offset) !== 0x02014b50) {
        throw new UpstreamError(`Bad ZIP central directory header #${i}`);
      }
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
          externalAttributes: cd.readUInt32LE(offset + 38),
        });
      }
      offset += 46 + nameLength + extraLength + commentLength;
    }
    if (matches.length !== 1)
      throw new UpstreamError(`Expected exactly one ${entryName} in the ZIP, found ${matches.length}`);
    const entry = matches[0];
    if (entry.uncompressedSize === 0xffffffff || entry.compressedSize === 0xffffffff) {
      throw new UpstreamError(`${entryName} uses ZIP64 sizes`);
    }
    if (((entry.externalAttributes >>> 16) & 0o170000) === 0o120000)
      throw new UpstreamError(`${entryName} is a symlink`);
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
  if (entry.uncompressedSize > maxBytes) {
    throw new UpstreamError(`${entryName} is ${entry.uncompressedSize} bytes, over the ${maxBytes}-byte limit`);
  }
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
      `Extracting ${entryName} failed (exit ${res.status}, ${size}/${entry.uncompressedSize} bytes) ${detail}`.trim(),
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
    const content = buf.toString(
      'utf8',
      dataStart + Number(uNode.offset),
      dataStart + Number(uNode.offset) + Number(uNode.size),
    );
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
      env: { ...process.env, ELECTRON_NO_ASAR: '1' },
    });
    const doctor = docRes.stdout ? JSON.parse(docRes.stdout) : { status: 'ERROR', error: docRes.stderr };
    if (doctor.status === 'ANCHOR_MISSING' || docRes.status !== 0) {
      return {
        compatible: false,
        doctor,
        lifecycleOk: false,
        candidateHints: extractCandidateLinesFromAsar(asarPath),
      };
    }

    const patchedPath = path.join(tmpDir, 'patched.asar');
    const strippedPath = path.join(tmpDir, 'stripped.asar');

    const inj = spawnSync(process.execPath, [PATCHER, 'inject', asarPath, patchedPath], {
      encoding: 'utf8',
      env: { ...process.env, ELECTRON_NO_ASAR: '1' },
    });
    const verP = spawnSync(process.execPath, [PATCHER, 'verify-patched', patchedPath], {
      encoding: 'utf8',
      env: { ...process.env, ELECTRON_NO_ASAR: '1' },
    });
    const str = spawnSync(process.execPath, [PATCHER, 'strip', patchedPath, strippedPath], {
      encoding: 'utf8',
      env: { ...process.env, ELECTRON_NO_ASAR: '1' },
    });
    const verC = spawnSync(process.execPath, [PATCHER, 'verify-clean', strippedPath], {
      encoding: 'utf8',
      env: { ...process.env, ELECTRON_NO_ASAR: '1' },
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
      candidateHints: lifecycleOk ? [] : extractCandidateLinesFromAsar(asarPath),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function downloadAndVerifyRemoteMacAsar(entry) {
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
