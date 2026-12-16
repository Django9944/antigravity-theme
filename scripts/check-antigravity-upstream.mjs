#!/usr/bin/env node
// @ts-check

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    assertAllowedUrl,
    classifyHostVersion,
    compareSemver,
    downloadVerified,
    fetchBuffer,
    MAX_HOST_PACKAGE_BYTES,
    MAX_UPDATER_YAML_BYTES,
    parseElectronUpdaterYaml,
    parseSemver,
    parseUpstreamChannel,
    syncManifestHostVersion,
    UPSTREAM_DOWNLOAD_HOSTS,
    UPSTREAM_DOWNLOAD_PATH_PREFIX,
    UpstreamError
} from './lib/upstream-manifest.mjs';
import { markdownCode, renderTrackingIssueBody } from './lib/upstream-report.mjs';
import {
    downloadAndVerifyRemoteMacAsar,
    extractZipEntry,
    findZipEntry,
    MAX_APP_ASAR_BYTES,
    verifyAsarFile
} from './lib/upstream-zip-asar.mjs';

export {
    assertAllowedUrl,
    classifyHostVersion,
    compareSemver,
    downloadVerified,
    extractZipEntry,
    fetchBuffer,
    findZipEntry,
    MAX_APP_ASAR_BYTES,
    MAX_HOST_PACKAGE_BYTES,
    MAX_UPDATER_YAML_BYTES,
    markdownCode,
    parseElectronUpdaterYaml,
    parseSemver,
    parseUpstreamChannel,
    renderTrackingIssueBody,
    syncManifestHostVersion,
    UPSTREAM_DOWNLOAD_HOSTS,
    UPSTREAM_DOWNLOAD_PATH_PREFIX,
    UpstreamError,
    verifyAsarFile
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT, 'manifest.json');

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
    if (syncManifest && hostVersionStatus === 'new' && asarVerification?.compatible) {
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
        console.error(err?.message ? err.message : String(err));
        process.exit(1);
    });
}
