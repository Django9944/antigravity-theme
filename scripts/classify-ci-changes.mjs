#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA_RE = /^[0-9a-f]{7,40}$/i;
const ZERO_SHA_RE = /^0+$/;

const MACOS_ONLY_FILES = new Set([
    'core/asar_patcher.py',
    'tests/asar/installer-macos.test.mjs',
    'tests/asar/installer-macos-autoheal.test.mjs',
    'tests/asar/parity.test.mjs'
]);
const WINDOWS_ONLY_TESTS = new Set(['tests/asar/installer-windows.test.mjs']);
const SHARED_EXACT_FILES = new Set([
    '.github/workflows/ci.yml',
    'scripts/classify-ci-changes.mjs',
    'scripts/run-asar-tests.mjs',
    'engine-files.json',
    '.editorconfig',
    '.gitattributes'
]);

/**
 * Deterministic JSON serializer with sorted object keys for semantic comparisons.
 * @param {unknown} value
 * @returns {string}
 */
function canonicalizeJson(value) {
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
    }
    if (value && typeof value === 'object') {
        const record = /** @type {Record<string, unknown>} */ (value);
        const entries = Object.keys(record)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`);
        return `{${entries.join(',')}}`;
    }
    return JSON.stringify(value);
}

/**
 * Check whether `manifest.json` changed any installer/patcher contract field
 * (ignoring pure release/watch metadata fields `version` and `verifiedHostVersion`).
 * Fails open (`true`) on missing or malformed JSON.
 * @param {string | null | undefined} baseRaw
 * @param {string | null | undefined} headRaw
 * @returns {boolean}
 */
export function hasManifestContractChange(baseRaw, headRaw) {
    if (!baseRaw || !headRaw) {
        return true;
    }
    try {
        const baseObj = JSON.parse(baseRaw);
        const headObj = JSON.parse(headRaw);
        if (!baseObj || typeof baseObj !== 'object' || Array.isArray(baseObj)) return true;
        if (!headObj || typeof headObj !== 'object' || Array.isArray(headObj)) return true;
        const baseClean = { ...baseObj };
        const headClean = { ...headObj };
        delete baseClean.version;
        delete baseClean.verifiedHostVersion;
        delete headClean.version;
        delete headClean.verifiedHostVersion;
        return canonicalizeJson(baseClean) !== canonicalizeJson(headClean);
    } catch {
        return true;
    }
}

/**
 * Classify a list of changed repo-relative paths into `{ macos, windows }` platform CI flags.
 * Fails open (`macos: true, windows: true`) if the diff file list is empty.
 * @param {string[]} rawFiles
 * @param {{ manifestContractChanged?: boolean }} [options]
 * @returns {{ macos: boolean; windows: boolean; reason: string }}
 */
export function classifyChangedFiles(rawFiles, options = {}) {
    const files = rawFiles.map((f) => f.trim().replace(/\\/g, '/')).filter(Boolean);
    if (files.length === 0) {
        return { macos: true, windows: true, reason: 'empty_diff_fallback' };
    }

    const manifestContractChanged = options.manifestContractChanged ?? true;
    let macos = false;
    let windows = false;

    for (const f of files) {
        if (f === 'install.sh' || f.endsWith('.command') || (f.startsWith('lib/') && f.endsWith('.sh')) || MACOS_ONLY_FILES.has(f)) {
            macos = true;
            continue;
        }

        if (
            SHARED_EXACT_FILES.has(f) ||
            f.startsWith('core/') ||
            f.startsWith('i18n/') ||
            (f === 'manifest.json' && manifestContractChanged) ||
            (f.startsWith('tests/asar/') && !WINDOWS_ONLY_TESTS.has(f))
        ) {
            macos = true;
            windows = true;
            continue;
        }

        if (
            f === 'install.ps1' ||
            f.endsWith('.bat') ||
            f === '.psscriptanalyzer.psd1' ||
            (f.startsWith('lib/') && f.endsWith('.ps1')) ||
            f === 'scripts/run-win-asar-tests.mjs' ||
            WINDOWS_ONLY_TESTS.has(f)
        ) {
            windows = true;
        }
    }

    return {
        macos,
        windows,
        reason: macos || windows ? 'matched_paths' : 'no_platform_asar_changes'
    };
}

/**
 * Run a git command and return `{ ok, stdout }`.
 * @param {string[]} args
 * @param {string} cwd
 * @returns {{ ok: boolean; stdout: string }}
 */
function runGit(args, cwd) {
    const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (res.status !== 0) {
        return { ok: false, stdout: '' };
    }
    return { ok: true, stdout: res.stdout };
}

/**
 * Detect platform CI requirements from the local git checkout and GitHub event metadata.
 * Fails open (`macos: true, windows: true`) on manual `main` dispatches or any git error.
 * @param {{
 *   cwd?: string;
 *   eventName?: string;
 *   ref?: string;
 *   baseSha?: string;
 *   headSha?: string;
 * }} [params]
 * @returns {{ macos: boolean; windows: boolean; reason: string; files: string[] }}
 */
export function detectCiChangesFromGit(params = {}) {
    const cwd = params.cwd || process.cwd();
    const eventName = (params.eventName || '').trim();
    const ref = (params.ref || '').trim();
    const baseSha = (params.baseSha || '').trim();
    const headSha = (params.headSha || '').trim() || 'HEAD';

    if (eventName === 'workflow_dispatch' && (!ref || ref === 'refs/heads/main')) {
        return { macos: true, windows: true, reason: 'manual_main_dispatch', files: [] };
    }

    let resolvedBase = '';
    if (eventName === 'pull_request') {
        if (!SHA_RE.test(baseSha)) {
            return { macos: true, windows: true, reason: 'missing_pr_base_sha', files: [] };
        }
        const mb = runGit(['merge-base', baseSha, headSha], cwd);
        resolvedBase = mb.ok && mb.stdout.trim() ? mb.stdout.trim() : baseSha;
    } else if (eventName === 'push') {
        if (SHA_RE.test(baseSha) && !ZERO_SHA_RE.test(baseSha)) {
            resolvedBase = baseSha;
        } else {
            const parent = runGit(['rev-parse', `${headSha}~1`], cwd);
            if (!parent.ok || !parent.stdout.trim()) {
                return { macos: true, windows: true, reason: 'missing_push_parent', files: [] };
            }
            resolvedBase = parent.stdout.trim();
        }
    } else if (eventName === 'workflow_dispatch') {
        const mb = runGit(['merge-base', 'origin/main', headSha], cwd);
        if (!mb.ok || !mb.stdout.trim()) {
            return { macos: true, windows: true, reason: 'missing_dispatch_merge_base', files: [] };
        }
        resolvedBase = mb.stdout.trim();
    } else {
        return { macos: true, windows: true, reason: 'unknown_event_fallback', files: [] };
    }

    const diff = runGit(['diff', '--name-only', `${resolvedBase}..${headSha}`], cwd);
    if (!diff.ok) {
        return { macos: true, windows: true, reason: 'git_diff_failed', files: [] };
    }

    const files = diff.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

    let manifestContractChanged = true;
    if (files.includes('manifest.json')) {
        const baseManifest = runGit(['show', `${resolvedBase}:manifest.json`], cwd);
        const headManifest = runGit(['show', `${headSha}:manifest.json`], cwd);
        manifestContractChanged =
            !baseManifest.ok || !headManifest.ok ? true : hasManifestContractChange(baseManifest.stdout, headManifest.stdout);
    }

    const decision = classifyChangedFiles(files, { manifestContractChanged });
    return { ...decision, files };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    let githubOutputPath = '';
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--github-output' && args[i + 1]) {
            githubOutputPath = args[i + 1];
            i++;
        }
    }

    const result = detectCiChangesFromGit({
        eventName: process.env.EVENT_NAME,
        ref: process.env.REF_FULL || process.env.GITHUB_REF,
        baseSha: process.env.BASE_SHA,
        headSha: process.env.HEAD_SHA
    });

    if (githubOutputPath) {
        appendFileSync(
            githubOutputPath,
            `macos=${result.macos ? 'true' : 'false'}\nwindows=${result.windows ? 'true' : 'false'}\n`,
            'utf8'
        );
    }
    console.log(JSON.stringify(result));
}
