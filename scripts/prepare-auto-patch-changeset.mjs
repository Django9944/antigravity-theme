#!/usr/bin/env node
// @ts-check
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

const RELEASABLE_PREFIXES = ['dist/', 'core/', 'lib/', 'i18n/'];
const ENGINE_FILES_MANIFEST = JSON.parse(fs.readFileSync(path.join(DEFAULT_ROOT, 'engine-files.json'), 'utf8'));
const RELEASABLE_FILES = new Set(
    ENGINE_FILES_MANIFEST.entries
        .filter((entry) => entry && entry.role !== 'docs' && typeof entry.path === 'string')
        .map((entry) => entry.path)
);

/**
 * Canonicalizes a JSON value so object key order does not trigger false diffs.
 * @param {unknown} value
 * @returns {string}
 */
function canonicalJson(value) {
    if (value === undefined) return 'undefined';
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
    const entries = Object.entries(/** @type {Record<string, unknown>} */ (value))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(',')}}`;
}

/**
 * Returns `true` when `package.json` changed in `exports`, `files`, or `dependencies`.
 * @param {string | null | undefined} beforeJsonText
 * @param {string | null | undefined} afterJsonText
 * @returns {boolean}
 */
export function hasReleasablePackageJsonChange(beforeJsonText, afterJsonText) {
    if (!beforeJsonText || !afterJsonText) return true;
    try {
        const beforePkg = JSON.parse(beforeJsonText);
        const afterPkg = JSON.parse(afterJsonText);
        for (const key of ['exports', 'files', 'dependencies']) {
            if (canonicalJson(beforePkg?.[key]) !== canonicalJson(afterPkg?.[key])) {
                return true;
            }
        }
        return false;
    } catch {
        return true;
    }
}

/**
 * Strips HTML comments and line breaks from commit subjects written into changesets.
 * @param {string} text
 * @returns {string}
 */
export function sanitizeChangesetSubject(text) {
    return String(text || '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<!--|-->/g, '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

/**
 * Increments the patch component of a `X.Y.Z` SemVer string.
 * @param {string} version
 * @returns {string}
 */
export function bumpPatchVersion(version) {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || '').trim());
    if (!m) {
        throw new Error(`Invalid SemVer version: ${String(version)}`);
    }
    return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

/**
 * Determines whether a commit touching `files` with `subject` warrants an automated patch release.
 * @param {string} subject
 * @param {string[]} files
 * @param {{ packageJsonChanged?: boolean, packageJsonDiff?: { before: string | null, after: string | null } }} [options]
 * @returns {boolean}
 */
export function isReleasableCommit(subject, files, options = {}) {
    const cleanSubject = String(subject || '').trim();
    if (!cleanSubject) return false;
    if (cleanSubject.startsWith('chore(release):') || cleanSubject.includes('[skip release]')) {
        return false;
    }
    if (!Array.isArray(files) || files.length === 0) return false;
    return files.some((file) => {
        const f = String(file || '')
            .replace(/\\/g, '/')
            .trim();
        if (f === 'package.json') {
            if (options.packageJsonDiff) {
                return hasReleasablePackageJsonChange(options.packageJsonDiff.before, options.packageJsonDiff.after);
            }
            return Boolean(options.packageJsonChanged);
        }
        if (RELEASABLE_FILES.has(f)) return true;
        return RELEASABLE_PREFIXES.some((prefix) => f.startsWith(prefix));
    });
}

/**
 * Renders a Changesets `patch` markdown file summarizing unreleased commits.
 * @param {string} packageName
 * @param {Array<{ shortSha: string, subject: string }>} commits
 * @returns {string}
 */
export function createPatchChangesetContent(packageName, commits) {
    const summaryLines = commits.map((c) => `${sanitizeChangesetSubject(c.subject)} (\`${c.shortSha}\`)`).join('; ');
    return `---\n"${packageName}": patch\n---\n\nAutomated patch release: ${summaryLines}\n`;
}

function gitText(rootDir, args) {
    return execFileSync('git', args, { cwd: rootDir, encoding: 'utf8' }).trim();
}

function resolveReleaseBaseRef(rootDir, currentVersion) {
    const expectedTag = `v${currentVersion}`;
    try {
        gitText(rootDir, ['rev-parse', '--verify', `refs/tags/${expectedTag}`]);
        return expectedTag;
    } catch {
        try {
            return gitText(rootDir, ['describe', '--tags', '--abbrev=0', '--match', 'v*']);
        } catch {
            return null;
        }
    }
}

export function collectPendingPatchInfo(rootDir = DEFAULT_ROOT) {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const currentVersion = String(pkg.version || '').trim();
    const packageName = String(pkg.name || '').trim();
    const nextPatchVersion = bumpPatchVersion(currentVersion);
    const headSha = gitText(rootDir, ['rev-parse', 'HEAD']);
    const shortHeadSha = headSha.slice(0, 7);

    const changesetDir = path.join(rootDir, '.changeset');
    const pendingChangesets = fs.existsSync(changesetDir)
        ? fs.readdirSync(changesetDir).filter((f) => f.endsWith('.md') && f !== 'README.md')
        : [];
    if (pendingChangesets.length > 0) {
        return {
            shouldRelease: false,
            reason: 'pending_changesets_exist',
            currentVersion,
            nextPatchVersion,
            headSha,
            shortHeadSha,
            baseRef: null,
            commits: []
        };
    }

    const baseRef = resolveReleaseBaseRef(rootDir, currentVersion);
    if (!baseRef) {
        return {
            shouldRelease: false,
            reason: 'no_release_tag_found',
            currentVersion,
            nextPatchVersion,
            headSha,
            shortHeadSha,
            baseRef: null,
            commits: []
        };
    }

    const logRaw = gitText(rootDir, ['log', `${baseRef}..HEAD`, '--format=%H%x09%s']);
    if (!logRaw) {
        return {
            shouldRelease: false,
            reason: 'up_to_date_with_tag',
            currentVersion,
            nextPatchVersion,
            headSha,
            shortHeadSha,
            baseRef,
            commits: []
        };
    }

    const commits = [];
    for (const line of logRaw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [sha, ...subjectParts] = line.split('\t');
        const subject = subjectParts.join('\t').trim();
        const filesRaw = gitText(rootDir, ['show', '--name-only', '--format=', sha]);
        const files = filesRaw.split(/\r?\n/).filter(Boolean);
        let packageJsonDiff;
        if (
            files.some(
                (file) =>
                    String(file || '')
                        .replace(/\\/g, '/')
                        .trim() === 'package.json'
            )
        ) {
            let before = null;
            let after = null;
            try {
                before = gitText(rootDir, ['show', `${sha}^:package.json`]);
            } catch {
                before = null;
            }
            try {
                after = gitText(rootDir, ['show', `${sha}:package.json`]);
            } catch {
                after = null;
            }
            packageJsonDiff = { before, after };
        }
        if (isReleasableCommit(subject, files, packageJsonDiff ? { packageJsonDiff } : undefined)) {
            commits.push({
                sha,
                shortSha: sha.slice(0, 7),
                subject,
                files
            });
        }
    }

    return {
        shouldRelease: commits.length > 0,
        reason: commits.length > 0 ? 'releasable_commits_found' : 'no_releasable_commits',
        currentVersion,
        nextPatchVersion,
        headSha,
        shortHeadSha,
        baseRef,
        commits
    };
}

function runCli() {
    const args = process.argv.slice(2);
    const write = args.includes('--write');
    const info = collectPendingPatchInfo(DEFAULT_ROOT);

    let changesetPath = null;
    if (write && info.shouldRelease) {
        const pkg = JSON.parse(fs.readFileSync(path.join(DEFAULT_ROOT, 'package.json'), 'utf8'));
        const fileName = `auto-patch-${info.shortHeadSha}.md`;
        changesetPath = path.join(DEFAULT_ROOT, '.changeset', fileName);
        fs.writeFileSync(changesetPath, createPatchChangesetContent(pkg.name, info.commits), 'utf8');
    }

    console.log(JSON.stringify({ ...info, changesetPath }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    runCli();
}
