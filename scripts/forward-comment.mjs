#!/usr/bin/env node
// Runs on every new GitHub comment and forwards it to Jira right away.
// The Jira reference is read from the sealed marker in the bot-created issue body.
// The comment text is read from the event payload as data, never executed.
import { readFile } from 'node:fs/promises';
import { jiraClient } from './lib/jira.mjs';
import { publicId, unseal } from './lib/crypto.mjs';
import { parseMarker, commentToAdf, collectMarkers } from './lib/format.mjs';

const BOT_LOGIN = 'github-actions[bot]';
const log = (m) => console.log(`[roadmap] ${m}`);

function env(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable / secret: ${name}`);
  return v;
}

async function main() {
  const event = JSON.parse(await readFile(env('GITHUB_EVENT_PATH'), 'utf8'));
  const { issue, comment } = event;
  if (!issue || !comment || issue.pull_request) return log('Not an issue comment. Nothing to do.');
  if (issue.user?.login !== BOT_LOGIN) return log('Issue was not created by the roadmap sync. Nothing to do.');
  if (comment.user?.type === 'Bot') return log('Comment by a bot. Nothing to do.');

  const m = parseMarker(issue.body);
  if (!m) return log('No roadmap marker found. Nothing to do.');

  const secret = env('ROADMAP_SECRET');
  let jiraId;
  try {
    jiraId = unseal(secret, m.sealed);
  } catch {
    throw new Error('Roadmap marker could not be decrypted. Was ROADMAP_SECRET changed?');
  }
  if (publicId(secret, jiraId) !== m.id) throw new Error('Roadmap marker does not match. Ignoring.');

  const jira = jiraClient({ baseUrl: env('JIRA_BASE_URL'), email: env('JIRA_EMAIL'), token: env('JIRA_API_TOKEN') });
  const known = new Set();
  for (const c of await jira.listComments(jiraId)) collectMarkers(c.body, known);
  if (known.has(String(comment.id))) return log('Comment already in Jira.');

  await jira.addComment(jiraId, commentToAdf({ author: comment.user.login, url: comment.html_url, id: comment.id, text: comment.body }));
  log(`Comment forwarded to Jira (idea ${m.id}).`);
}

main().catch((e) => {
  console.log(`::error::[roadmap] ${e.message}`);
  process.exit(1);
});
