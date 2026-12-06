#!/usr/bin/env node
// @ts-check
// Signs and verifies release checksum files with Ed25519. Zero dependencies (node:crypto only),
// so the protected publish job can run it without `pnpm install`.
//
//   RELEASE_SIGNING_KEY="$(cat key.pem)" node scripts/sign-release.mjs sign SHA256SUMS.txt [--manifest manifest.json]
//   node scripts/sign-release.mjs verify SHA256SUMS.txt [--sig SHA256SUMS.txt.sig] [--manifest manifest.json]
//
// `sign` writes <file>.sig (one line of base64, a 64-byte signature) only after the new
// signature verifies against a key in the manifest's `releaseSigningKeys`.
// Exit codes: 0 success, 1 usage or input error, 4 signature verification failed.
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const EXIT_USAGE = 1;
const EXIT_VERIFY_FAILED = 4;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

class CliError extends Error {
    constructor(message, exitCode = EXIT_USAGE) {
        super(message);
        this.exitCode = exitCode;
    }
}

function parseArgs(argv) {
    const [command, file, ...rest] = argv;
    if ((command !== 'sign' && command !== 'verify') || !file || file.startsWith('--')) {
        throw new CliError(
            'Usage: sign-release.mjs sign <file> [--manifest <path>]\n' +
                '       sign-release.mjs verify <file> [--sig <path>] [--manifest <path>]'
        );
    }
    const options = { command, file: resolve(file), manifest: resolve('manifest.json'), sig: undefined };
    for (let i = 0; i < rest.length; i += 2) {
        const flag = rest[i];
        const value = rest[i + 1];
        if ((flag !== '--manifest' && flag !== '--sig') || value === undefined) {
            throw new CliError(`Unknown or incomplete option: ${flag}`);
        }
        options[flag.slice(2)] = resolve(value);
    }
    options.sig ??= `${options.file}.sig`;
    return options;
}

/** Reads and validates `releaseSigningKeys` from a desktop manifest. */
function loadReleaseSigningKeys(manifestPath) {
    let manifest;
    try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (err) {
        throw new CliError(`Cannot read manifest ${manifestPath}: ${err.message}`);
    }
    const entries = manifest?.releaseSigningKeys;
    if (!Array.isArray(entries) || entries.length === 0) {
        throw new CliError(`${manifestPath} has no releaseSigningKeys`);
    }
    return entries.map((entry, index) => {
        const label = `releaseSigningKeys[${index}]`;
        if (typeof entry?.id !== 'string' || !entry.id) throw new CliError(`${label}.id must be a non-empty string`);
        if (entry.algorithm !== 'ed25519') throw new CliError(`${label}.algorithm must be "ed25519"`);
        if (typeof entry.publicKey !== 'string' || !BASE64_RE.test(entry.publicKey)) {
            throw new CliError(`${label}.publicKey must be base64 SPKI DER`);
        }
        let key;
        try {
            key = createPublicKey({ key: Buffer.from(entry.publicKey, 'base64'), format: 'der', type: 'spki' });
        } catch (err) {
            throw new CliError(`${label}.publicKey is not a valid SPKI key: ${err.message}`);
        }
        if (key.asymmetricKeyType !== 'ed25519') throw new CliError(`${label}.publicKey is not an Ed25519 key`);
        return { id: entry.id, key };
    });
}

/** Decodes a .sig file: one line of base64 holding exactly 64 bytes. */
function decodeSignature(text) {
    const trimmed = text.trim();
    if (!BASE64_RE.test(trimmed)) throw new CliError('Signature is not base64', EXIT_VERIFY_FAILED);
    const signature = Buffer.from(trimmed, 'base64');
    if (signature.length !== 64) {
        throw new CliError(`Signature must be 64 bytes, got ${signature.length}`, EXIT_VERIFY_FAILED);
    }
    return signature;
}

/** Returns the id of the first key that verifies `signature` over `data`, or undefined. */
function findVerifyingKey(data, signature, keys) {
    return keys.find(({ key }) => verify(null, data, key, signature))?.id;
}

function runSign({ file, manifest, sig }) {
    const pem = process.env.RELEASE_SIGNING_KEY;
    if (!pem || !pem.trim()) throw new CliError('RELEASE_SIGNING_KEY is empty or not set');
    let privateKey;
    try {
        privateKey = createPrivateKey({ key: pem, format: 'pem' });
    } catch {
        // Never echo the key material or the parser detail that may quote it.
        throw new CliError('RELEASE_SIGNING_KEY is not a valid PEM private key');
    }
    if (privateKey.asymmetricKeyType !== 'ed25519') throw new CliError('RELEASE_SIGNING_KEY is not an Ed25519 key');

    const keys = loadReleaseSigningKeys(manifest);
    const data = readFileSync(file);
    const signature = sign(null, data, privateKey);
    const keyId = findVerifyingKey(data, signature, keys);
    if (!keyId) {
        throw new CliError(`Self-check failed: the signing key matches no releaseSigningKeys entry in ${manifest}`, EXIT_VERIFY_FAILED);
    }
    const tmp = `${sig}.tmp-${process.pid}`;
    try {
        writeFileSync(tmp, `${signature.toString('base64')}\n`, { mode: 0o644 });
        renameSync(tmp, sig);
    } finally {
        rmSync(tmp, { force: true });
    }
    console.log(`Signed ${file} with key ${keyId} -> ${sig}`);
}

function runVerify({ file, manifest, sig }) {
    const keys = loadReleaseSigningKeys(manifest);
    let sigText;
    try {
        sigText = readFileSync(sig, 'utf8');
    } catch (err) {
        throw new CliError(`Cannot read signature ${sig}: ${err.message}`, EXIT_VERIFY_FAILED);
    }
    const keyId = findVerifyingKey(readFileSync(file), decodeSignature(sigText), keys);
    if (!keyId) throw new CliError(`BAD: ${sig} does not verify ${file}`, EXIT_VERIFY_FAILED);
    console.log(`OK ${keyId}`);
}

function main(argv = process.argv.slice(2)) {
    const options = parseArgs(argv);
    if (options.command === 'sign') runSign(options);
    else runVerify(options);
}

try {
    main();
} catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = err instanceof CliError ? err.exitCode : EXIT_USAGE;
}
