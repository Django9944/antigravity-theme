#!/usr/bin/env node
// @ts-check
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    assertAllowedUrl,
    compareSemver,
    fetchBuffer,
    MAX_UPDATER_YAML_BYTES,
    parseSemver,
    parseUpstreamChannel,
    UpstreamError
} from './check-antigravity-upstream.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MAX_CREDENTIAL_AGE_DAYS = 7;
export const REFRESH_CREDENTIAL_AGE_DAYS = 5;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Validate a `.github/verified-host/<hostVersion>.json` credential file against schema and host version.
 * @param {unknown} raw
 * @param {string} expectedHostVersion
 * @param {number} [nowMs]
 */
export function validateVerifiedHostCredential(raw, expectedHostVersion, nowMs = Date.now()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { valid: false, reason: 'Credential must be a JSON object', ageDays: Number.POSITIVE_INFINITY, credential: null };
    }
    const obj = /** @type {Record<string, unknown>} */ (raw);
    if (obj.schema !== 1) {
        return {
            valid: false,
            reason: `Unsupported credential schema: ${String(obj.schema)}`,
            ageDays: Number.POSITIVE_INFINITY,
            credential: null
        };
    }
    if (obj.status !== 'passed') {
        return {
            valid: false,
            reason: `Credential status is not passed: ${String(obj.status)}`,
            ageDays: Number.POSITIVE_INFINITY,
            credential: null
        };
    }
    if (typeof obj.hostVersion !== 'string' || obj.hostVersion !== expectedHostVersion) {
        return {
            valid: false,
            reason: `Credential hostVersion (${String(obj.hostVersion)}) does not match ${expectedHostVersion}`,
            ageDays: Number.POSITIVE_INFINITY,
            credential: null
        };
    }
    if (typeof obj.buildId !== 'string' || !obj.buildId.trim()) {
        return { valid: false, reason: 'Credential missing non-empty buildId', ageDays: Number.POSITIVE_INFINITY, credential: null };
    }
    if (typeof obj.watchRunId !== 'string' || !obj.watchRunId.trim()) {
        return { valid: false, reason: 'Credential missing non-empty watchRunId', ageDays: Number.POSITIVE_INFINITY, credential: null };
    }
    if (typeof obj.verifiedAt !== 'string' || !obj.verifiedAt.trim()) {
        return { valid: false, reason: 'Credential missing verifiedAt timestamp', ageDays: Number.POSITIVE_INFINITY, credential: null };
    }
    const verifiedAtMs = Date.parse(obj.verifiedAt);
    if (!Number.isFinite(verifiedAtMs)) {
        return {
            valid: false,
            reason: `Credential verifiedAt is invalid: ${obj.verifiedAt}`,
            ageDays: Number.POSITIVE_INFINITY,
            credential: null
        };
    }
    const ageDays = Math.max(0, (nowMs - verifiedAtMs) / MS_PER_DAY);
    return { valid: true, reason: 'OK', ageDays, credential: obj };
}

/**
 * Fetch and parse the upstream `latest-arm64-mac.yml` channel with retry and allowlist validation.
 * @param {string} hostUpdaterUrl
 * @param {{ retries?: number; timeoutMs?: number }} [options]
 */
export async function fetchUpstreamMacArm64Channel(hostUpdaterUrl, { retries = 2, timeoutMs = 15000 } = {}) {
    const baseUrl = String(hostUpdaterUrl || '').replace(/\/+$/, '');
    const parsedBase = assertAllowedUrl(baseUrl, [new URL(baseUrl).hostname.toLowerCase()]);
    const updaterHost = parsedBase.hostname.toLowerCase();
    const channelUrl = `${baseUrl}/latest-arm64-mac.yml`;

    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const raw = await fetchBuffer(channelUrl, {
                allowedHosts: [updaterHost],
                maxBytes: MAX_UPDATER_YAML_BYTES,
                timeoutMs
            });
            return parseUpstreamChannel(raw.toString('utf8'), 'mac_arm64');
        } catch (err) {
            lastErr = err;
        }
    }
    throw lastErr instanceof Error ? lastErr : new UpstreamError(String(lastErr));
}

/**
 * Evaluate the fail-closed pre-release upstream drift & credential gate (`OPT-09`).
 * @param {{
 *   rootDir?: string;
 *   fetchChannelFn?: (hostUpdaterUrl: string) => Promise<{ version: string; buildId?: string; url?: string }>;
 *   nowMs?: number;
 *   emergencyOverrideReason?: string;
 *   eventName?: string;
 *   actor?: string;
 * }} [options]
 */
export async function evaluateDriftGate({
    rootDir = DEFAULT_ROOT,
    fetchChannelFn = fetchUpstreamMacArm64Channel,
    nowMs = Date.now(),
    emergencyOverrideReason = '',
    eventName = '',
    actor = 'unknown'
} = {}) {
    const cleanOverride = String(emergencyOverrideReason || '').trim();
    if (eventName === 'workflow_dispatch' && cleanOverride.length > 0) {
        return {
            ok: true,
            overridden: true,
            code: 'EMERGENCY_OVERRIDE',
            message: `Emergency override active by ${actor || 'unknown'}: ${cleanOverride}`,
            audit: {
                actor: String(actor || 'unknown'),
                reason: cleanOverride,
                recordedAt: new Date(nowMs).toISOString()
            }
        };
    }

    const manifestPath = path.join(rootDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
        return { ok: false, overridden: false, code: 'MANIFEST_MISSING', message: 'Missing root manifest.json' };
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const verifiedHostVersion = String(manifest.verifiedHostVersion || '').trim();
    const hostUpdaterUrl = String(manifest.hostUpdaterUrl || '').trim();

    if (!parseSemver(verifiedHostVersion)) {
        return {
            ok: false,
            overridden: false,
            code: 'INVALID_MANIFEST_HOST_VERSION',
            message: `manifest.json verifiedHostVersion is not valid SemVer: ${verifiedHostVersion}`
        };
    }

    let channel;
    try {
        channel = await fetchChannelFn(hostUpdaterUrl);
    } catch (err) {
        return {
            ok: false,
            overridden: false,
            code: 'UPSTREAM_FETCH_FAILED',
            message: `Failed to fetch upstream host manifest: ${err instanceof Error ? err.message : String(err)}`
        };
    }

    try {
        if (!channel || !parseSemver(channel.version)) {
            throw new UpstreamError(`Invalid upstream host version: ${JSON.stringify(channel && channel.version)}`);
        }
        if (compareSemver(channel.version, verifiedHostVersion) > 0) {
            return {
                ok: false,
                overridden: false,
                code: 'VERIFICATION_MISSING',
                message: `VERIFICATION_MISSING resolution=run-watch-workflow latestHostVersion=${channel.version} verifiedHostVersion=${verifiedHostVersion}`
            };
        }
    } catch (err) {
        return {
            ok: false,
            overridden: false,
            code: 'UPSTREAM_INVALID_VERSION',
            message: err instanceof Error ? err.message : String(err)
        };
    }

    const credPath = path.join(rootDir, '.github', 'verified-host', `${verifiedHostVersion}.json`);
    if (!fs.existsSync(credPath)) {
        return {
            ok: false,
            overridden: false,
            code: 'VERIFICATION_MISSING',
            message: `VERIFICATION_MISSING resolution=run-watch-workflow credential=${verifiedHostVersion}.json`
        };
    }

    let parsedCred;
    try {
        parsedCred = JSON.parse(fs.readFileSync(credPath, 'utf8'));
    } catch (err) {
        return {
            ok: false,
            overridden: false,
            code: 'VERIFICATION_INVALID',
            message: `Failed to parse ${credPath}: ${err instanceof Error ? err.message : String(err)}`
        };
    }

    const check = validateVerifiedHostCredential(parsedCred, verifiedHostVersion, nowMs);
    if (!check.valid) {
        return {
            ok: false,
            overridden: false,
            code: 'VERIFICATION_INVALID',
            message: check.reason
        };
    }
    if (check.ageDays > MAX_CREDENTIAL_AGE_DAYS) {
        return {
            ok: false,
            overridden: false,
            code: 'VERIFICATION_STALE',
            message: `VERIFICATION_STALE age=${Math.floor(check.ageDays)}d verifiedAt=${String(parsedCred.verifiedAt)}`
        };
    }

    return {
        ok: true,
        overridden: false,
        code: 'OK',
        message: `Drift gate passed: latestHostVersion=${channel.version} <= verifiedHostVersion=${verifiedHostVersion} (age=${check.ageDays.toFixed(2)}d)`,
        verifiedHostVersion,
        latestHostVersion: channel.version,
        ageDays: check.ageDays,
        credential: check.credential
    };
}

async function runCli() {
    const res = await evaluateDriftGate({
        rootDir: DEFAULT_ROOT,
        emergencyOverrideReason: process.env.EMERGENCY_OVERRIDE_REASON || '',
        eventName: process.env.GITHUB_EVENT_NAME || '',
        actor: process.env.GITHUB_ACTOR || 'unknown'
    });
    if (!res.ok) {
        console.error(res.message);
        process.exitCode = 1;
        return;
    }
    console.log(res.message);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    runCli().catch((err) => {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    });
}
