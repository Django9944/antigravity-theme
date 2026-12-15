#!/usr/bin/env node
/**
 * Handles maintainer slash commands posted in GitHub Issue comments (e.g., `/close`).
 */

const AUTHORIZED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

/**
 * Parses the first non-empty line of an issue comment for a supported command.
 * @param {string} commentBody
 * @returns {{ command: 'close'; stateReason: 'completed' | 'not_planned'; note: string } | null}
 */
export function parseIssueCommand(commentBody) {
  const firstLine =
    String(commentBody || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';

  const match = firstLine.match(/^\/close(?:\s+(.*))?$/i);
  if (!match) {
    return null;
  }

  const rest = (match[1] ?? '').trim();
  const reasonMatch = rest.match(/^(?:not-planned|not_planned)(?:\s+(.*))?$/i);
  if (reasonMatch) {
    return {
      command: 'close',
      stateReason: 'not_planned',
      note: (reasonMatch[1] ?? '').trim(),
    };
  }

  return {
    command: 'close',
    stateReason: 'completed',
    note: rest,
  };
}

/**
 * Checks whether the GitHub author_association indicates repository maintenance privileges.
 * @param {string | undefined | null} authorAssociation
 * @returns {boolean}
 */
export function isAuthorizedAssociation(authorAssociation) {
  return AUTHORIZED_ASSOCIATIONS.has(String(authorAssociation || '').toUpperCase());
}

/**
 * Executes a validated issue comment command via GitHub REST API.
 * Intended to be imported inside `actions/github-script`.
 * @param {{ github: any; context: any }} params
 */
export async function handleIssueCommentCommand({ github, context }) {
  const issue = context.payload?.issue;
  const comment = context.payload?.comment;
  const sender = context.payload?.sender;

  if (issue?.pull_request) {
    return { action: 'ignored', reason: 'is_pull_request' };
  }
  if (issue?.state !== 'open') {
    return { action: 'ignored', reason: 'not_open' };
  }
  if (sender?.type === 'Bot') {
    return { action: 'ignored', reason: 'bot_sender' };
  }

  const parsed = parseIssueCommand(comment?.body || '');
  if (!parsed) {
    return { action: 'ignored', reason: 'no_command' };
  }

  const username = String(sender?.login || '').trim();
  if (!username || !isAuthorizedAssociation(comment?.author_association)) {
    return { action: 'denied', reason: 'unauthorized' };
  }

  const { owner, repo } = context.repo;
  const { data: perm } = await github.rest.repos.getCollaboratorPermissionLevel({
    owner,
    repo,
    username,
  });
  if (!WRITE_PERMISSIONS.has(String(perm?.permission || '').toLowerCase())) {
    return { action: 'denied', reason: 'unauthorized' };
  }

  if (comment?.id) {
    try {
      await github.rest.reactions.createForIssueComment({
        owner,
        repo,
        comment_id: comment.id,
        content: '+1',
      });
    } catch (err) {
      console.warn(`Could not add +1 reaction: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  await github.rest.issues.update({
    owner,
    repo,
    issue_number: issue.number,
    state: 'closed',
    state_reason: parsed.stateReason,
  });

  return {
    action: 'closed',
    issueNumber: issue.number,
    stateReason: parsed.stateReason,
  };
}
