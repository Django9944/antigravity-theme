#!/usr/bin/env node
/**
 * Checks GitHub Release and npm package publication states while failing explicitly on API/network errors.
 */

import { pathToFileURL } from 'node:url';

const USER_AGENT = 'Antigravity-Theme-ReleaseChecker';

/**
 * Safely reads up to a small snippet of error response body for diagnostics.
 * @param {{ text?: () => Promise<string> }} res
 * @returns {Promise<string>}
 */
async function readErrorBody(res) {
  if (typeof res.text !== 'function') return '';
  try {
    return (await res.text())
      .slice(0, 300)
      .replace(/[\r\n]+/g, ' ')
      .trim();
  } catch {
    return '';
  }
}

/**
 * Checks whether a GitHub Release exists as `published`, `draft`, or `missing` (404).
 * Rejects any non-200/404 HTTP status or network error so transient failures never read as missing.
 * @param {{
 *   repo: string;
 *   tag: string;
 *   token?: string;
 *   fetchFn?: typeof fetch;
 * }} input
 * @returns {Promise<'published' | 'draft' | 'missing'>}
 */
export async function checkGitHubReleaseState({ repo, tag, token = '', fetchFn = fetch }) {
  if (!repo || !tag) {
    throw new Error('repo and tag are required');
  }

  /** @type {Record<string, string>} */
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': USER_AGENT,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const tagUrl = `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`;
  const tagRes = await fetchFn(tagUrl, { headers });

  if (tagRes.status === 200) {
    const data = /** @type {{ draft?: boolean }} */ (await tagRes.json());
    return data?.draft ? 'draft' : 'published';
  }

  if (tagRes.status !== 404) {
    const detail = await readErrorBody(tagRes);
    throw new Error(
      `GitHub API error checking release ${tag}: HTTP ${tagRes.status} ${tagRes.statusText || ''} ${detail}`.trim(),
    );
  }

  // `/releases/tags/<tag>` returns 404 for unpublished drafts, so check recent releases list before assuming missing.
  const listUrl = `https://api.github.com/repos/${repo}/releases?per_page=100`;
  const listRes = await fetchFn(listUrl, { headers });
  if (listRes.status !== 200) {
    const detail = await readErrorBody(listRes);
    throw new Error(
      `GitHub API error listing releases for ${tag}: HTTP ${listRes.status} ${listRes.statusText || ''} ${detail}`.trim(),
    );
  }

  const releases = /** @type {Array<{ tag_name?: string; draft?: boolean }>} */ (await listRes.json());
  const match = Array.isArray(releases) ? releases.find((r) => r?.tag_name === tag) : undefined;
  if (match) {
    return match.draft ? 'draft' : 'published';
  }
  return 'missing';
}

/**
 * Checks whether a specific version of an npm package exists (`published`) or is 404 (`missing`).
 * Rejects any non-200/404 HTTP status or network error.
 * @param {{
 *   pkgName: string;
 *   version: string;
 *   fetchFn?: typeof fetch;
 * }} input
 * @returns {Promise<'published' | 'missing'>}
 */
export async function checkNpmPackageVersion({ pkgName, version, fetchFn = fetch }) {
  if (!pkgName || !version) {
    throw new Error('pkgName and version are required');
  }
  const url = `https://registry.npmjs.org/${encodeURIComponent(pkgName)}/${encodeURIComponent(version)}`;
  const res = await fetchFn(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
  });

  if (res.status === 200) {
    return 'published';
  }
  if (res.status === 404) {
    return 'missing';
  }
  const detail = await readErrorBody(res);
  throw new Error(
    `npm registry error checking ${pkgName}@${version}: HTTP ${res.status} ${res.statusText || ''} ${detail}`.trim(),
  );
}

/**
 * @param {readonly string[]} argv
 */
async function runCli(argv) {
  const [command, ...rest] = argv;
  /** @type {Record<string, string>} */
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const key = rest[i];
    if (!key.startsWith('--')) {
      throw new Error(`Unexpected argument: ${key}`);
    }
    flags[key.slice(2)] = rest[++i] || '';
  }

  if (command === 'github') {
    const state = await checkGitHubReleaseState({
      repo: flags.repo || process.env.GITHUB_REPOSITORY || '',
      tag: flags.tag || '',
      token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '',
    });
    process.stdout.write(`${state}\n`);
    return;
  }

  if (command === 'npm') {
    const state = await checkNpmPackageVersion({
      pkgName: flags.package || '',
      version: flags.version || '',
    });
    process.stdout.write(`${state}\n`);
    return;
  }

  throw new Error('Usage: check-release-state.mjs <github --repo R --tag T | npm --package P --version V>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
