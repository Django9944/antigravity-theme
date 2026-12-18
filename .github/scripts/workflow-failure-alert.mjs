#!/usr/bin/env node
/**
 * Creates or updates a single rolling automation alert issue when scheduled or release workflows fail.
 */

const ALERT_LABEL = 'automation-alert';

/**
 * Wraps plain text in an inline Markdown code span safe from backtick breakouts.
 * @param {unknown} value
 * @returns {string}
 */
function safeCode(value) {
  return `\`${
    String(value ?? '')
      .replace(/[\r\n`]+/g, ' ')
      .trim() || 'unknown'
  }\``;
}

/**
 * Builds the deterministic issue title for a workflow failure alert.
 * @param {string} workflowName
 * @returns {string}
 */
export function buildFailureAlertTitle(workflowName) {
  const cleanName = String(workflowName || 'Workflow')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  return `[Workflow Alert] ${cleanName}`.slice(0, 256);
}

/**
 * Builds the title, body, marker, and label for a workflow failure alert issue.
 * @param {{
 *   workflowName: string;
 *   runUrl: string;
 *   runId: string | number;
 *   refName: string;
 *   sha: string;
 *   eventName: string;
 *   failedJobs?: readonly string[];
 * }} input
 */
export function buildFailureAlertIssue(input) {
  const workflowName = String(input.workflowName || 'Workflow')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const title = buildFailureAlertTitle(workflowName);
  const marker = `<!-- workflow-alert:${workflowName} -->`;
  const failedJobs = Array.isArray(input.failedJobs) ? input.failedJobs.filter(Boolean) : [];
  const jobsText = failedJobs.length > 0 ? failedJobs.map((job) => safeCode(job)).join(', ') : '_unknown_';
  const shortSha = String(input.sha || '').slice(0, 7) || 'unknown';

  const body = [
    marker,
    `Automated workflow ${safeCode(workflowName)} reported a failure.`,
    '',
    '| Field | Value |',
    '| :--- | :--- |',
    `| **Workflow** | ${safeCode(workflowName)} |`,
    `| **Run** | [#${String(input.runId || 'unknown')}](${String(input.runUrl || '')}) |`,
    `| **Event** | ${safeCode(input.eventName || 'unknown')} |`,
    `| **Ref** | ${safeCode(input.refName || 'unknown')} |`,
    `| **Commit** | ${safeCode(shortSha)} |`,
    `| **Failed Jobs** | ${jobsText} |`,
    '',
    'Inspect the run log above, resolve the underlying cause, and close this issue once healthy.',
  ].join('\n');

  return {
    title,
    body,
    marker,
    label: ALERT_LABEL,
  };
}

/**
 * Finds an existing open non-PR alert issue authored by the GitHub Actions bot.
 * @param {ReadonlyArray<{
 *   number: number;
 *   title?: string;
 *   state?: string;
 *   pull_request?: unknown;
 *   user?: { login?: string; type?: string };
 * }>} issues
 * @param {string} title
 */
export function findExistingAlertIssue(issues, title) {
  if (!Array.isArray(issues)) return null;
  for (const issue of issues) {
    if (issue?.state !== 'open' || issue.pull_request) continue;
    if (issue.title !== title) continue;
    const login = issue.user?.login || '';
    const isBot = login === 'github-actions[bot]' || login === 'app/github-actions' || issue.user?.type === 'Bot';
    if (isBot) return issue;
  }
  return null;
}

/**
 * Ensures the alert label exists and creates or updates the rolling failure alert issue.
 * Intended to be imported inside `actions/github-script`.
 * @param {{
 *   github: any;
 *   context: any;
 *   workflowName: string;
 *   failedJobs?: readonly string[];
 * }} params
 */
export async function upsertFailureAlert({ github, context, workflowName, failedJobs = [] }) {
  const { owner, repo } = context.repo;
  const serverUrl = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const runUrl = `${serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`;
  const spec = buildFailureAlertIssue({
    workflowName,
    runUrl,
    runId: context.runId,
    refName: context.ref || '',
    sha: context.sha || '',
    eventName: context.eventName || '',
    failedJobs,
  });

  try {
    await github.rest.issues.createLabel({
      owner,
      repo,
      name: spec.label,
      color: 'd93f0b',
      description: 'Automated workflow failure alerts',
    });
  } catch (err) {
    const status = /** @type {{ status?: number }} */ (err)?.status;
    if (status !== 422) {
      console.warn(`Could not ensure label ${spec.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const openIssues = await github.paginate(github.rest.issues.listForRepo, {
    owner,
    repo,
    state: 'open',
    per_page: 100,
  });
  const existing = findExistingAlertIssue(openIssues, spec.title);

  if (existing) {
    await github.rest.issues.update({
      owner,
      repo,
      issue_number: existing.number,
      body: spec.body,
    });
    const jobsList = Array.isArray(failedJobs) && failedJobs.length > 0 ? ` (${failedJobs.join(', ')})` : '';
    await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: existing.number,
      body: `⚠️ Workflow **${workflowName}** failed on \`${context.ref || 'unknown'}\`${jobsList}: ${runUrl}`,
    });
    return { action: 'updated', issueNumber: existing.number };
  }

  const created = await github.rest.issues.create({
    owner,
    repo,
    title: spec.title,
    body: spec.body,
    labels: [spec.label],
  });
  return { action: 'created', issueNumber: created.data.number };
}

/**
 * Comments on and closes an open bot-authored failure alert issue once the workflow recovers.
 * Intended to be imported inside `actions/github-script`.
 * @param {{
 *   github: any;
 *   context: any;
 *   workflowName: string;
 * }} params
 */
export async function resolveFailureAlert({ github, context, workflowName }) {
  const { owner, repo } = context.repo;
  const cleanName = String(workflowName || 'Workflow')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const title = buildFailureAlertTitle(cleanName);
  const serverUrl = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const runUrl = `${serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`;

  const openIssues = await github.paginate(github.rest.issues.listForRepo, {
    owner,
    repo,
    state: 'open',
    labels: ALERT_LABEL,
    per_page: 100,
  });
  const existing = findExistingAlertIssue(openIssues, title);

  if (!existing) {
    return { action: 'none', issueNumber: null };
  }

  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: existing.number,
    body: `✅ Workflow **${cleanName}** succeeded on \`${context.ref || 'unknown'}\`: ${runUrl}\n\nAuto-closing this failure alert issue.`,
  });
  await github.rest.issues.update({
    owner,
    repo,
    issue_number: existing.number,
    state: 'closed',
    state_reason: 'completed',
  });
  return { action: 'closed', issueNumber: existing.number };
}
