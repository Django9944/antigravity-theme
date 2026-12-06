#!/usr/bin/env node
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { ASAR_ERROR_CODES, AsarError, assertNodeIntegrity, parseAsar, verifyAllBounds, verifyNodeIntegrity } = require(
  path.join(ROOT, 'core', 'asar-patcher.js'),
);

/**
 * Build a minimal synthetic ASAR archive with intact SHA-256 block integrity metadata.
 * @param {string} utilsText
 * @param {Record<string, string>} [extraFiles]
 * @returns {Buffer}
 */
function buildSyntheticAsar(utilsText, extraFiles = {}) {
  const entries = {
    'dist/utils.js': Buffer.from(utilsText, 'utf8'),
  };
  for (const [name, body] of Object.entries(extraFiles)) {
    entries[name] = Buffer.from(body, 'utf8');
  }

  /** @type {Record<string, unknown>} */
  const tree = { files: {} };
  const bodyChunks = [];
  let offset = 0;

  for (const [relPath, buf] of Object.entries(entries)) {
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    const parts = relPath.split('/');
    let cur = /** @type {Record<string, any>} */ (tree.files);
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!cur[part]) {
        cur[part] = { files: {} };
      }
      cur = cur[part].files;
    }
    cur[parts[parts.length - 1]] = {
      offset: String(offset),
      size: buf.length,
      integrity: {
        algorithm: 'SHA256',
        hash,
        blockSize: 4194304,
        blocks: buf.length === 0 ? [] : [hash],
      },
    };
    bodyChunks.push(buf);
    offset += buf.length;
  }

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
  return Buffer.concat([headerBuf, ...bodyChunks]);
}

let passed = 0;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-asar-neg-'));

try {
  const baseUtils = 'void loadHubWindowUrl(win, url, { skipBootstrapMint });\n';
  const validBuf = buildSyntheticAsar(baseUtils, { 'assets/note.txt': 'ok' });

  // 1) HEADER_LENGTH_INVALID: truncated header, inflated jsonLen, and H past EOF
  {
    const truncPath = path.join(tmpDir, 'truncated.asar');
    fs.writeFileSync(truncPath, validBuf.subarray(0, 8));
    assert.throws(
      () => parseAsar(truncPath),
      (err) => err instanceof AsarError && err.code === ASAR_ERROR_CODES.HEADER_LENGTH_INVALID,
    );

    const badJsonLen = Buffer.from(validBuf);
    badJsonLen.writeUInt32LE(validBuf.length + 1024, 12);
    const jsonLenPath = path.join(tmpDir, 'bad-json-len.asar');
    fs.writeFileSync(jsonLenPath, badJsonLen);
    assert.throws(
      () => parseAsar(jsonLenPath),
      (err) => err instanceof AsarError && err.code === ASAR_ERROR_CODES.HEADER_LENGTH_INVALID,
    );

    const badH = Buffer.from(validBuf);
    badH.writeUInt32LE(validBuf.length + 2048, 4);
    const hPath = path.join(tmpDir, 'bad-header-size.asar');
    fs.writeFileSync(hPath, badH);
    assert.throws(
      () => parseAsar(hPath),
      (err) => err instanceof AsarError && err.code === ASAR_ERROR_CODES.HEADER_LENGTH_INVALID,
    );

    console.log('[PASS] HEADER_LENGTH_INVALID: detects truncated header, oversized jsonLen, and oversized header size');
    passed += 1;
  }

  // 2) BLOCK_HASH_MISMATCH: corrupted utils payload byte and mutated block hash
  {
    const parsedValid = parseAsar(
      (() => {
        const p = path.join(tmpDir, 'valid.asar');
        fs.writeFileSync(p, validBuf);
        return p;
      })(),
    );

    const corruptPayload = Buffer.from(validBuf);
    const firstBytePos = parsedValid.dataStart + parsedValid.offset;
    corruptPayload[firstBytePos] = corruptPayload[firstBytePos] ^ 0xff;
    const corruptPayloadPath = path.join(tmpDir, 'corrupt-payload.asar');
    fs.writeFileSync(corruptPayloadPath, corruptPayload);
    const parsedCorrupt = parseAsar(corruptPayloadPath);
    assert.equal(verifyNodeIntegrity(parsedCorrupt, parsedCorrupt.utilsNode), false);
    assert.throws(
      () => assertNodeIntegrity(parsedCorrupt, parsedCorrupt.utilsNode),
      (err) => err instanceof AsarError && err.code === ASAR_ERROR_CODES.BLOCK_HASH_MISMATCH,
    );

    const corruptBlockNode = structuredClone(parsedValid.utilsNode);
    corruptBlockNode.integrity.blocks[0] = '0'.repeat(64);
    assert.throws(
      () => assertNodeIntegrity(parsedValid, corruptBlockNode),
      (err) => err instanceof AsarError && err.code === ASAR_ERROR_CODES.BLOCK_HASH_MISMATCH,
    );

    console.log('[PASS] BLOCK_HASH_MISMATCH: detects payload byte flip and block digest tampering');
    passed += 1;
  }

  // 3) OFFSET_OUT_OF_BOUNDS: utils.js past EOF and non-utils sibling entry past EOF
  {
    const jsonLen = validBuf.readUInt32LE(12);
    const tree = JSON.parse(validBuf.subarray(16, 16 + jsonLen).toString('utf8'));
    tree.files.dist.files['utils.js'].offset = String(validBuf.length + 512);
    const treeBuf = Buffer.from(JSON.stringify(tree), 'utf8');
    const pad = (4 - (treeBuf.length % 4)) % 4;
    const hdr = Buffer.alloc(16 + treeBuf.length + pad, 0);
    hdr.writeUInt32LE(4, 0);
    hdr.writeUInt32LE(8 + treeBuf.length + pad, 4);
    hdr.writeUInt32LE(4 + treeBuf.length + pad, 8);
    hdr.writeUInt32LE(treeBuf.length, 12);
    treeBuf.copy(hdr, 16);
    const oobUtilsPath = path.join(tmpDir, 'oob-utils.asar');
    fs.writeFileSync(oobUtilsPath, Buffer.concat([hdr, validBuf.subarray(16 + jsonLen)]));
    assert.throws(
      () => parseAsar(oobUtilsPath),
      (err) => err instanceof AsarError && err.code === ASAR_ERROR_CODES.OFFSET_OUT_OF_BOUNDS,
    );

    const parsedValid = parseAsar(path.join(tmpDir, 'valid.asar'));
    const oobSiblingTree = structuredClone(parsedValid.tree);
    oobSiblingTree.files.assets.files['note.txt'].offset = String(validBuf.length + 100);
    assert.equal(verifyAllBounds(parsedValid, oobSiblingTree), false);
    assert.throws(
      () => assertNodeIntegrity(parsedValid, oobSiblingTree.files.assets.files['note.txt']),
      (err) => err instanceof AsarError && err.code === ASAR_ERROR_CODES.OFFSET_OUT_OF_BOUNDS,
    );

    console.log('[PASS] OFFSET_OUT_OF_BOUNDS: detects utils.js EOF escape and out-of-bounds sibling offsets');
    passed += 1;
  }

  console.log(`\nAll ${passed} negative tests passed!`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
