#!/usr/bin/env node
/**
 * Guards automated bot branch pushes against clobbering manual commits or pushing unchanged trees.
 */

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const BOT_AUTHOR_NAME = 'github-actions[bot]';
const BOT_AUTHOR_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';

/**
 * Scrubs embedded HTTPS credentials from git output before logging or throwing.
 * @param {string} text
 * @returns {string}
 */
function scrubCredentials(text) {
  return String(text || '').replace(/https:\/\/[^@\s]+@/g, 'https://***@');
}

/**
 * Runs a git command via execFileSync without shell interpolation.
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {string}
 */
function runGit(args, cwd = process.cwd()) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    const e = /** @type {{ stderr?: string; stdout?: string; message?: string }} */ (err);
    const detail = scrubCredentials(e.stderr || e.stdout || e.message || String(err));
    throw new Error(`git ${args[0]} failed: ${detail}`);
  }
}

/**
 * Returns true if the commit author matches GitHub Actions bot identity.
 * @param {{ authorName?: string; authorEmail?: string }} commit
 * @returns {boolean}
 */
export function isBotCommit(commit) {
  const name = String(commit?.authorName || '').trim();
  const email = String(commit?.authorEmail || '')
    .trim()
    .toLowerCase();
  return name === BOT_AUTHOR_NAME || email === BOT_AUTHOR_EMAIL;
}

/**
 * Computes whether an automated bot push should proceed or be skipped.
 * @param {{
 *   remoteExists: boolean;
 *   localTree: string;
 *   remoteTree: string | null;
 *   remoteCommits: ReadonlyArray<{ sha: string; authorName: string; authorEmail: string; subject: string }>;
 *   prLabels: readonly string[];
 *   staleWorkflowFiles?: readonly string[];
 * }} input
 */
export function decideBotBranchPush(input) {
  const labels = Array.isArray(input.prLabels) ? input.prLabels : [];
  if (labels.includes('automation:skip')) {
    return { action: 'skip', reason: 'automation_skip_label', nonBotCommits: [] };
  }

  const staleWorkflowFiles = Array.isArray(input.staleWorkflowFiles)
    ? input.staleWorkflowFiles.filter((file) => typeof file === 'string' && file.length > 0)
    : [];
  if (staleWorkflowFiles.length > 0) {
    return {
      action: 'skip',
      reason: 'stale_workflow_base',
      nonBotCommits: [],
      staleWorkflowFiles,
    };
  }

  if (!input.remoteExists) {
    return { action: 'push', reason: 'new_branch', nonBotCommits: [] };
  }

  if (input.remoteTree && input.localTree === input.remoteTree) {
    return { action: 'skip', reason: 'unchanged_tree', nonBotCommits: [] };
  }

  const commits = Array.isArray(input.remoteCommits) ? input.remoteCommits : [];
  const nonBotCommits = commits.filter((commit) => !isBotCommit(commit));
  if (nonBotCommits.length > 0) {
    return { action: 'skip', reason: 'non_bot_commits', nonBotCommits };
  }

  return { action: 'push', reason: 'update_bot_branch', nonBotCommits: [] };
}

/**
 * Builds an explicit `--force-with-lease` argument pinned to the observed remote SHA (or empty for new branches).
 * @param {string} branch
 * @param {string | null | undefined} remoteSha
 * @returns {string}
 */
export function buildForceWithLeaseArgs(branch, remoteSha) {
  const expected = remoteSha ? String(remoteSha).trim() : '';
  return `--force-with-lease=refs/heads/${branch}:${expected}`;
}

/**
 * Sanitizes a single-line commit subject for Markdown code spans.
 * @param {string} value
 * @returns {string}
 */
function sanitizeCodeText(value) {
  return String(value ?? '')
    .replace(/[\r\n`]+/g, ' ')
    .trim();
}

/**
 * Formats an explanatory PR comment when the bot refuses to overwrite non-bot commits.
 * @param {{
 *   branch: string;
 *   nonBotCommits: ReadonlyArray<{ sha: string; authorName?: string; authorEmail?: string; subject: string }>;
 * }} input
 * @returns {string}
 */
export function formatBotSkipComment(input) {
  const branch = sanitizeCodeText(input.branch);
  const commits = Array.isArray(input.nonBotCommits) ? input.nonBotCommits : [];
  const shortIds = commits.map((c) => String(c.sha || '').slice(0, 7)).filter(Boolean);
  const marker = `<!-- bot-branch-guard:${branch}:${shortIds.join(',')} -->`;
  const lines = [
    marker,
    `Automated update stopped without pushing to \`${branch}\` because non-bot commit(s) exist on this branch:`,
    '',
    ...commits.map((c) => {
      const shortSha = String(c.sha || '').slice(0, 7) || 'unknown';
      const subject = sanitizeCodeText(c.subject) || '(no subject)';
      const author = sanitizeCodeText(c.authorName || c.authorEmail || 'unknown');
      return `- \`${shortSha}\` ${subject} (${author})`;
    }),
    '',
    'To resume automated updates on this PR, merge/reset those commits onto `main` or remove/recreate this branch.',
    'Add the `automation:skip` label if you want automation to leave this PR untouched.',
  ];
  return lines.join('\n');
}

/**
 * Parses CLI flags for `bot-branch-guard.mjs`.
 * @param {readonly string[]} argv
 */
function parseArgs(argv) {
  const opts = {
    branch: '',
    baseRef: 'HEAD~1',
    defaultBranch: '',
    remoteUrl: 'origin',
    prLabelsJson: '[]',
    push: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--branch') {
      opts.branch = argv[++i] || '';
    } else if (arg === '--base-ref') {
      opts.baseRef = argv[++i] || 'HEAD~1';
    } else if (arg === '--default-branch') {
      opts.defaultBranch = argv[++i] || '';
    } else if (arg === '--remote-url') {
      opts.remoteUrl = argv[++i] || 'origin';
    } else if (arg === '--pr-labels-json') {
      opts.prLabelsJson = argv[++i] || '[]';
    } else if (arg === '--push') {
      opts.push = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.branch) {
    throw new Error('--branch is required');
  }
  return opts;
}

/**
 * Finds `.github/workflows/*` differences between the live default branch and local HEAD.
 * Prevents stale workflow re-runs from pushing workflow-file diffs that PATs without `workflow` scope reject.
 * @param {{ remoteUrl: string; defaultBranch: string }} opts
 * @returns {string[]}
 */
function findStaleWorkflowFiles({ remoteUrl, defaultBranch }) {
  if (!defaultBranch) return [];
  const defaultLsOut = runGit(['ls-remote', '--heads', remoteUrl, `refs/heads/${defaultBranch}`]);
  if (!defaultLsOut) return [];
  const defaultRef = `refs/remotes/bot-default/${defaultBranch}`;
  runGit(['fetch', '--quiet', '--no-tags', remoteUrl, `+refs/heads/${defaultBranch}:${defaultRef}`]);
  const diffOut = runGit(['diff', '--name-only', defaultRef, 'HEAD', '--', '.github/workflows/']);
  return diffOut ? diffOut.split('\n').filter(Boolean) : [];
}

/**
 * Parses `git log` lines delimited by `\x1f`.
 * @param {string} raw
 */
function parseGitCommits(raw) {
  if (!raw) return [];
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha = '', authorName = '', authorEmail = '', subject = ''] = line.split('\x1f');
      return { sha, authorName, authorEmail, subject };
    });
}

function runCli() {
  const opts = parseArgs(process.argv.slice(2));
  const rawLabels = JSON.parse(opts.prLabelsJson || '[]');
  const prLabels = Array.isArray(rawLabels)
    ? rawLabels.map((item) => (typeof item === 'string' ? item : String(item?.name || ''))).filter(Boolean)
    : [];

  const localTree = runGit(['rev-parse', 'HEAD^{tree}']);
  const lsOut = runGit(['ls-remote', '--heads', opts.remoteUrl, `refs/heads/${opts.branch}`]);
  const remoteExists = Boolean(lsOut);
  const remoteSha = remoteExists ? lsOut.split(/\s+/)[0] || null : null;

  /** @type {string | null} */
  let remoteTree = null;
  /** @type {Array<{ sha: string; authorName: string; authorEmail: string; subject: string }>} */
  let remoteCommits = [];

  if (remoteExists && remoteSha) {
    const trackingRef = `refs/remotes/bot-target/${opts.branch}`;
    runGit(['fetch', '--quiet', '--no-tags', opts.remoteUrl, `+refs/heads/${opts.branch}:${trackingRef}`]);
    remoteTree = runGit(['rev-parse', `${trackingRef}^{tree}`]);
    const logRaw = runGit(['log', '--format=%H%x1f%an%x1f%ae%x1f%s', `${opts.baseRef}..${trackingRef}`]);
    remoteCommits = parseGitCommits(logRaw);
  }

  const staleWorkflowFiles = findStaleWorkflowFiles({
    remoteUrl: opts.remoteUrl,
    defaultBranch: opts.defaultBranch,
  });

  const decision = decideBotBranchPush({
    remoteExists,
    localTree,
    remoteTree,
    remoteCommits,
    prLabels,
    staleWorkflowFiles,
  });

  if (decision.action === 'push' && opts.push) {
    const leaseArg = buildForceWithLeaseArgs(opts.branch, remoteSha);
    runGit(['push', leaseArg, opts.remoteUrl, `HEAD:refs/heads/${opts.branch}`]);
  }

  process.stdout.write(
    `${JSON.stringify({
      ...decision,
      remoteExists,
      remoteSha,
    })}\n`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runCli();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${scrubCredentials(message)}\n`);
    process.exit(1);
  }
}
