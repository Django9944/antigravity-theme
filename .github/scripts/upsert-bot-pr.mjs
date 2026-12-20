/**
 * Shared automated bot PR helper: looks up open PR labels, runs `bot-branch-guard.mjs`
 * (always enforcing `--default-branch` stale-workflow protection), posts deduplicated
 * non-bot skip comments, creates/updates the PR, and triggers fallback CI dispatches
 * when `AUTO_PR_TOKEN` is absent (`GITHUB_TOKEN` pushes do not emit `pull_request` events).
 */

import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatBotSkipComment } from './bot-branch-guard.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const GUARD_SCRIPT_PATH = resolve(THIS_DIR, 'bot-branch-guard.mjs');

/**
 * Scrubs embedded HTTPS credentials from error messages before logging or throwing.
 * @param {string} text
 * @returns {string}
 */
function scrubCredentials(text) {
  return String(text || '').replace(/https:\/\/[^@\s]+@/g, 'https://***@');
}

/**
 * @typedef {{
 *   action: string;
 *   reason: string;
 *   nonBotCommits?: Array<{ sha: string; authorName?: string; authorEmail?: string; subject: string }>;
 *   staleWorkflowFiles?: string[];
 * }} BotGuardDecision
 */

/**
 * Executes `bot-branch-guard.mjs --push` in a child process without shell interpolation.
 * @param {{
 *   branch: string;
 *   baseRef: string;
 *   defaultBranch: string;
 *   remoteUrl: string;
 *   prLabels: readonly string[];
 * }} opts
 * @returns {BotGuardDecision}
 */
function execBotBranchGuard(opts) {
  try {
    const raw = execFileSync(
      process.execPath,
      [
        GUARD_SCRIPT_PATH,
        '--branch',
        opts.branch,
        '--base-ref',
        opts.baseRef,
        '--default-branch',
        opts.defaultBranch,
        '--remote-url',
        opts.remoteUrl,
        '--pr-labels-json',
        JSON.stringify(opts.prLabels),
        '--push',
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ).trim();
    return /** @type {BotGuardDecision} */ (JSON.parse(raw));
  } catch (err) {
    const e = /** @type {{ stderr?: string; stdout?: string; message?: string }} */ (err);
    const detail = scrubCredentials(e.stderr || e.stdout || e.message || String(err));
    throw new Error(`bot-branch-guard failed for ${opts.branch}: ${detail}`);
  }
}

/**
 * Guards and pushes an automated bot branch, then creates or updates its pull request.
 * @param {{
 *   github: {
 *     rest: {
 *       pulls: {
 *         list: (args: Record<string, unknown>) => Promise<{ data: Array<{ number: number; html_url: string; labels?: Array<{ name?: string } | string> }> }>;
 *         create: (args: Record<string, unknown>) => Promise<{ data: { number: number; html_url: string } }>;
 *         update: (args: Record<string, unknown>) => Promise<{ data?: { number?: number; html_url?: string } }>;
 *       };
 *       issues: {
 *         listComments: (args: Record<string, unknown>) => Promise<{ data: Array<{ body?: string }> }>;
 *         createComment: (args: Record<string, unknown>) => Promise<unknown>;
 *         addLabels: (args: Record<string, unknown>) => Promise<unknown>;
 *       };
 *       actions: {
 *         createWorkflowDispatch: (args: Record<string, unknown>) => Promise<unknown>;
 *       };
 *     };
 *   };
 *   context: { repo: { owner: string; repo: string } };
 *   core?: {
 *     setOutput?: (name: string, value: string) => void;
 *     warning?: (message: string) => void;
 *     info?: (message: string) => void;
 *   };
 *   branch: string;
 *   baseBranch?: string;
 *   baseRef?: string;
 *   pushToken?: string;
 *   remoteUrl?: string;
 *   hasAutoPrToken?: boolean;
 *   title?: string;
 *   body?: string;
 *   labels?: readonly string[];
 *   buildPrSpec?: () => Promise<{ title: string; body: string; labels?: readonly string[] }> | { title: string; body: string; labels?: readonly string[] };
 *   runGuard?: (opts: {
 *     branch: string;
 *     baseRef: string;
 *     defaultBranch: string;
 *     remoteUrl: string;
 *     prLabels: string[];
 *   }) => Promise<BotGuardDecision> | BotGuardDecision;
 * }} options
 * @returns {Promise<{ pushAction: string; pushReason: string; prNumber: string; prUrl: string }>}
 */
export async function upsertBotPullRequest(options) {
  const {
    github,
    context,
    core,
    branch,
    baseBranch = 'main',
    baseRef = 'HEAD~1',
    pushToken = '',
    remoteUrl,
    hasAutoPrToken = false,
    title = '',
    body = '',
    labels = [],
    buildPrSpec,
    runGuard,
  } = options;

  const { owner, repo } = context.repo;
  const openPrs = await github.rest.pulls.list({
    owner,
    repo,
    state: 'open',
    head: `${owner}:${branch}`,
    base: baseBranch,
  });
  const existingPr = openPrs.data.length > 0 ? openPrs.data[0] : null;
  const prLabels = existingPr
    ? (existingPr.labels || []).map((l) => (typeof l === 'string' ? l : String(l?.name || ''))).filter(Boolean)
    : [];

  const effectiveRemoteUrl =
    remoteUrl || (pushToken ? `https://x-access-token:${pushToken}@github.com/${owner}/${repo}.git` : 'origin');

  const guardArgs = {
    branch,
    baseRef,
    defaultBranch: baseBranch,
    remoteUrl: effectiveRemoteUrl,
    prLabels,
  };
  const decision = typeof runGuard === 'function' ? await runGuard(guardArgs) : execBotBranchGuard(guardArgs);
  core?.info?.(`bot-branch-guard(${branch}): action=${decision.action} reason=${decision.reason}`);
  core?.setOutput?.('push_action', decision.action);
  core?.setOutput?.('push_reason', decision.reason);

  if (decision.action !== 'push') {
    if (decision.reason === 'stale_workflow_base') {
      const files =
        Array.isArray(decision.staleWorkflowFiles) && decision.staleWorkflowFiles.length > 0
          ? decision.staleWorkflowFiles.join(', ')
          : '.github/workflows/';
      core?.warning?.(
        `Skipped pushing ${branch} because origin/${baseBranch} updated workflow files (${files}) since this run checked out. Trigger a fresh workflow_dispatch on ${baseBranch} instead of clicking Re-run jobs.`,
      );
    } else if (decision.reason === 'non_bot_commits' && existingPr) {
      const commentBody = formatBotSkipComment({
        branch,
        nonBotCommits: Array.isArray(decision.nonBotCommits) ? decision.nonBotCommits : [],
      });
      const marker = commentBody.split('\n')[0] || '';
      const { data: comments } = await github.rest.issues.listComments({
        owner,
        repo,
        issue_number: existingPr.number,
        per_page: 50,
      });
      if (!comments.some((c) => typeof c.body === 'string' && c.body.includes(marker))) {
        await github.rest.issues.createComment({
          owner,
          repo,
          issue_number: existingPr.number,
          body: commentBody,
        });
      }
    }

    const existingNumber = existingPr ? String(existingPr.number) : '';
    const existingUrl = existingPr?.html_url || '';
    core?.setOutput?.('pr_url', existingUrl);
    core?.setOutput?.('pr_number', existingNumber);
    return {
      pushAction: decision.action,
      pushReason: decision.reason,
      prNumber: existingNumber,
      prUrl: existingUrl,
    };
  }

  const spec = typeof buildPrSpec === 'function' ? await buildPrSpec() : { title, body, labels };
  const prTitle = String(spec.title || title).slice(0, 256);
  const prBody = String(spec.body ?? body);
  const prNewLabels = Array.isArray(spec.labels) ? [...spec.labels] : [...labels];

  let prNumber = 0;
  let prUrl = '';
  if (existingPr) {
    const updated = await github.rest.pulls.update({
      owner,
      repo,
      pull_number: existingPr.number,
      title: prTitle,
      body: prBody,
    });
    prNumber = existingPr.number;
    prUrl = updated?.data?.html_url || existingPr.html_url;
  } else {
    const created = await github.rest.pulls.create({
      owner,
      repo,
      title: prTitle,
      head: branch,
      base: baseBranch,
      body: prBody,
    });
    prNumber = created.data.number;
    prUrl = created.data.html_url;
    if (prNewLabels.length > 0) {
      await github.rest.issues.addLabels({
        owner,
        repo,
        issue_number: prNumber,
        labels: prNewLabels,
      });
    }
  }

  if (!hasAutoPrToken) {
    await github.rest.actions.createWorkflowDispatch({
      owner,
      repo,
      workflow_id: 'ci.yml',
      ref: branch,
    });
    await github.rest.actions.createWorkflowDispatch({
      owner,
      repo,
      workflow_id: 'pr-title.yml',
      ref: branch,
      inputs: { pr_number: String(prNumber) },
    });
  }

  const prNumberStr = prNumber ? String(prNumber) : '';
  core?.setOutput?.('pr_url', prUrl);
  core?.setOutput?.('pr_number', prNumberStr);
  return {
    pushAction: 'push',
    pushReason: decision.reason,
    prNumber: prNumberStr,
    prUrl,
  };
}
