#!/usr/bin/env node
// Jira Product Discovery  ->  store  ->  GitHub Issues + GitHub Pages
// GitHub comments/reactions ->  Jira
//
// Built to scale: every run works incrementally, within a time budget and per-run
// API budgets, and saves its progress. Whatever does not fit into one run is
// continued in the next run. Nothing sensitive is written to the public log or site.

import { readFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jiraClient } from './lib/jira.mjs';
import { githubClient } from './lib/github.mjs';
import { RateLimitError, HttpError } from './lib/http.mjs';
import { publicId, seal, unseal } from './lib/crypto.mjs';
import { loadStore, saveStore, writeIdea } from './lib/store.mjs';
import { buildSite, groupsFor, fieldLabel } from './lib/site.mjs';
import {
  adfToBlocks, excerptFromBlocks, blocksToMarkdown, commentToAdf, collectMarkers,
  formatField, fieldToText, mdSafe, mdCell, marker, parseMarker, stableStringify, hash, clip,
} from './lib/format.mjs';
import { demoStore } from './lib/demo.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'site');
const DEMO = process.argv.includes('--demo');
const BOT_LOGIN = 'github-actions[bot]';
const PROPERTY_KEY = 'public-roadmap';
const REACTION_KEYS = ['+1', '-1', 'laugh', 'hooray', 'confused', 'heart', 'rocket', 'eyes'];
const GQL_REACTION = {
  THUMBS_UP: '+1', THUMBS_DOWN: '-1', LAUGH: 'laugh', HOORAY: 'hooray',
  CONFUSED: 'confused', HEART: 'heart', ROCKET: 'rocket', EYES: 'eyes',
};
const CONTENT_KEYS = ['title', 'status', 'statusCategory', 'created', 'updated', 'blocks', 'excerpt', 'fields', 'hash'];
const DEFAULT_LIMITS = {
  runMinutes: 20,
  pageSize: 24,
  commentsPerIdea: 50,
  fullSyncHours: 24,
  githubWritesPerRun: 150,
  githubReactionPagesPerRun: 20,
  commentRefreshesPerRun: 50,
  jiraWritesPerRun: 400,
};

const log = (m) => console.log(`[roadmap] ${m}`);
const warn = (m) => console.log(`::warning::[roadmap] ${m}`);
const fail = (m) => console.log(`::error::[roadmap] ${m}`);

function env(name, required = true) {
  const v = process.env[name]?.trim();
  if (!v && required) throw new Error(`Missing required environment variable / secret: ${name}`);
  return v || '';
}
const flag = (name) => /^(1|true|yes)$/i.test(process.env[name] ?? '');
const zeroReactions = () => Object.fromEntries(REACTION_KEYS.map((k) => [k, 0]));
const stripOrderBy = (jql) => jql.replace(/\border\s+by\b[\s\S]*$/i, '').trim();

async function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

/* ======================================================================== */

async function main() {
  const config = JSON.parse(await readFile(path.join(ROOT, 'roadmap.config.json'), 'utf8'));
  const limits = { ...DEFAULT_LIMITS, ...(config.limits ?? {}) };
  const fieldDefs = (config.fields ?? []).filter((f) => f?.id);

  if (DEMO) {
    const demo = demoStore(Number(process.env.DEMO_COUNT || 0));
    await buildSite({
      root: ROOT, outDir: OUT, config, records: demo.records, fieldDefs, fieldNames: demo.fieldNames,
      lastChangeAt: new Date().toISOString(), repoUrl: 'https://github.com/your-org/roadmap', pageSize: limits.pageSize,
    });
    return;
  }

  const secret = env('ROADMAP_SECRET');
  if (secret.length < 32) throw new Error('ROADMAP_SECRET must be at least 32 characters long.');

  const store = await loadStore(env('STORE_DIR'));
  const { state, ideas } = store;
  const jira = jiraClient({ baseUrl: env('JIRA_BASE_URL'), email: env('JIRA_EMAIL'), token: env('JIRA_API_TOKEN') });
  const gh = githubClient({
    token: env('GITHUB_TOKEN'), repo: env('GITHUB_REPOSITORY'),
    apiUrl: process.env.GITHUB_API_URL, graphqlUrl: process.env.GITHUB_GRAPHQL_URL,
  });
  const baseJql = stripOrderBy(env('JIRA_JQL'));
  if (!baseJql) throw new Error('JIRA_JQL is empty.');
  const reactionsField = env('JIRA_REACTIONS_FIELD_ID', false);
  const label = config.githubLabel || 'roadmap';
  const siteUrl = (config.siteUrl || '').replace(/\/+$/, '');
  const hidden = new Set((config.hiddenStatuses ?? []).map((s) => s.toLowerCase()));
  const deadline = Date.now() + limits.runMinutes * 60_000;
  const outOfTime = () => Date.now() > deadline - 60_000;
  const forceFull = flag('FULL_SYNC');
  const jiraFields = [...new Set(['summary', 'status', 'description', 'created', 'updated', ...fieldDefs.map((f) => f.id)])];

  let siteChanged = false;
  let failed = false;
  const save = (rec) => store.dirty.add(rec.id);
  const touch = (rec) => { store.dirty.add(rec.id); siteChanged = true; };

  log(`Store loaded: ${ideas.size} ideas.`);

  async function phase(name, fn) {
    if (outOfTime()) return warn(`Skipped "${name}": run time budget reached. Continues next run.`);
    try {
      await fn();
    } catch (e) {
      if (e instanceof RateLimitError) warn(`"${name}" paused: API rate limit reached. Continues next run.`);
      else { failed = true; fail(`"${name}" failed: ${e.message}`); }
    }
  }

  /* ---------------- record helpers ---------------- */

  function newRecord(id, jiraId) {
    const rec = {
      id, jid: seal(secret, String(jiraId)), gh: null,
      reactions: zeroReactions(), reactionTotal: 0, commentCount: 0, ghCommentTotal: 0, comments: [],
      jiraReactHash: null, removed: true,
    };
    ideas.set(id, rec);
    return rec;
  }

  /** Removes all content from a record (hidden / no longer public), keeps GitHub link. */
  function retire(rec) {
    const hadContent = CONTENT_KEYS.some((k) => k in rec) || !rec.removed || rec.stub || rec.comments?.length;
    if (!hadContent) return;
    for (const k of CONTENT_KEYS) delete rec[k];
    delete rec.stub;
    rec.removed = true;
    rec.comments = [];
    if (rec.gh && (rec.gh.state !== 'closed' || !rec.gh.retired)) rec.ghPending = true;
    touch(rec);
  }

  function upsert(issue) {
    const id = publicId(secret, issue.id);
    const rec = ideas.get(id) ?? newRecord(id, issue.id);
    const f = issue.fields ?? {};
    if (hidden.has(String(f.status?.name ?? '').toLowerCase())) return retire(rec);

    const blocks = adfToBlocks(f.description);
    const pub = {
      title: clip(String(f.summary || 'Untitled').trim(), 300),
      status: f.status?.name || 'Unknown',
      statusCategory: f.status?.statusCategory?.key || 'new',
      created: f.created,
      updated: f.updated,
      blocks,
      excerpt: excerptFromBlocks(blocks),
      fields: fieldDefs.map((d) => { const v = formatField(f[d.id], d); return v && { id: d.id, ...v }; }).filter(Boolean),
    };
    const h = hash(pub);
    if (rec.hash === h && !rec.removed && !rec.stub) return;
    Object.assign(rec, pub, { hash: h, removed: false });
    delete rec.stub;
    rec.ghPending = true;
    touch(rec);
  }

  const byNumber = () => {
    const m = new Map();
    for (const r of ideas.values()) if (r.gh) m.set(r.gh.number, r);
    return m;
  };

  /* ---------------- 1. Jira field names ---------------- */

  await phase('jira-fields', async () => {
    const stale = !state.fieldNames || Date.now() - Date.parse(state.fieldNamesAt || 0) > 24 * 3_600_000
      || fieldDefs.some((d) => !d.label && !(d.id in state.fieldNames));
    if (!stale) return;
    const wanted = new Set(fieldDefs.map((d) => d.id));
    state.fieldNames = {};
    for (const fd of await jira.fields()) if (wanted.has(fd.id)) state.fieldNames[fd.id] = fd.name;
    state.fieldNamesAt = new Date().toISOString();
  });

  // Config changes that require refetching / re-rendering everything.
  const contentSig = hash({ jiraFields, fieldDefs, hidden: [...hidden].sort() });
  if (state.contentSig !== contentSig) { state.needFullRefetch = true; state.contentSig = contentSig; }
  const renderSig = hash({ fieldDefs, fieldNames: state.fieldNames, siteUrl, label, brand: config.brand, columns: config.columns, v: 2 });
  if (state.renderSig !== renderSig) {
    for (const r of ideas.values()) if (r.gh) { r.ghPending = true; save(r); }
    state.renderSig = renderSig;
    siteChanged = true;
  }

  /* ---------------- 2. Jira reconcile (IDs only, daily) ---------------- */

  let missing = null;
  await phase('jira-reconcile', async () => {
    const due = forceFull || state.needFullRefetch || !state.lastReconcileAt
      || Date.now() - Date.parse(state.lastReconcileAt) > limits.fullSyncHours * 3_600_000;
    if (!due) return;
    const startedAt = new Date();
    const pids = new Map();
    for await (const issue of jira.search(`(${baseJql}) ORDER BY created ASC`, ['id'], 5000)) {
      if (/^\d+$/.test(String(issue.id))) pids.set(publicId(secret, issue.id), String(issue.id));
      if (outOfTime()) return warn('Reconcile did not finish in this run. It restarts next run.');
    }

    const active = [...ideas.values()].filter((r) => !r.removed);
    const toRetire = [...ideas.values()].filter((r) => !pids.has(r.id));
    const retiringActive = toRetire.filter((r) => !r.removed).length;
    if (!forceFull && active.length >= 10 && retiringActive > Math.max(20, active.length * 0.5)) {
      throw new Error(`Safety stop: Jira returned ${pids.size} ideas, but ${retiringActive} of ${active.length} public ideas would be removed. ` +
        'Check JIRA_JQL. If this is intended, run the workflow manually with "full sync" enabled.');
    }
    for (const rec of toRetire) {
      if (!rec.gh) { ideas.delete(rec.id); store.dirty.add(rec.id); siteChanged ||= !rec.removed; }
      else retire(rec);
    }

    const refetchAll = forceFull || state.needFullRefetch;
    missing = [...pids].filter(([pid]) => refetchAll || !ideas.get(pid)?.title).map(([, jid]) => jid);
    state.missing = seal(secret, JSON.stringify(missing));
    state.lastReconcileAt = startedAt.toISOString();
    state.needFullRefetch = false;
    if (!state.lastJiraSyncAt) state.lastJiraSyncAt = startedAt.toISOString();
    log(`Reconcile: ${pids.size} ideas in Jira, ${missing.length} to fetch, ${toRetire.length} removed.`);
  });

  /* ---------------- 3. Jira incremental updates ---------------- */

  await phase('jira-updates', async () => {
    if (!state.lastJiraSyncAt) return;
    const startedAt = new Date();
    const minutes = Math.ceil((startedAt - Date.parse(state.lastJiraSyncAt)) / 60_000) + 15; // 15 min overlap
    let n = 0;
    for await (const issue of jira.search(`(${baseJql}) AND updated >= -${minutes}m ORDER BY updated ASC`, jiraFields, 100)) {
      upsert(issue);
      n++;
      if (outOfTime()) return warn('Update scan did not finish. The same window is scanned again next run.');
    }
    state.lastJiraSyncAt = startedAt.toISOString();
    if (n) log(`Jira updates: ${n} recently changed ideas checked.`);
  });

  /* ---------------- 4. Jira backfill (new / refetch, 100 per request) ---------------- */

  await phase('jira-backfill', async () => {
    if (!missing) missing = state.missing ? JSON.parse(unseal(secret, state.missing)) : [];
    missing = missing.filter((j) => /^\d+$/.test(j));
    if (!missing.length) return;
    const before = missing.length;
    try {
      while (missing.length && !outOfTime()) {
        const batch = missing.slice(0, 100);
        for await (const issue of jira.search(`(${baseJql}) AND id in (${batch.join(',')})`, jiraFields, 100)) upsert(issue);
        missing = missing.slice(batch.length);
      }
    } finally {
      state.missing = seal(secret, JSON.stringify(missing));
      log(`Backfill: ${before - missing.length} fetched, ${missing.length} remaining.`);
    }
  });

  /* ---------------- 5. GitHub issue index (only if the store was empty/lost) ---------------- */

  await phase('github-index', async () => {
    if (state.ghIndexComplete) return;
    if (!state.labelReady) { await gh.ensureLabel(label); state.labelReady = true; }
    for await (const { page, items } of gh.labelIssuePages(label, state.ghIndexPage || 1)) {
      for (const is of items) {
        if (is.pull_request || is.user?.login !== BOT_LOGIN) continue;
        const m = parseMarker(is.body);
        if (!m) continue;
        let rec = ideas.get(m.id);
        if (!rec) {
          rec = { id: m.id, jid: m.sealed, gh: null, stub: true, removed: true, reactions: zeroReactions(), reactionTotal: 0,
            commentCount: 0, ghCommentTotal: 0, comments: [], jiraReactHash: null };
          ideas.set(m.id, rec);
        }
        if (rec.gh?.number !== is.number) {
          rec.gh = { number: is.number, url: is.html_url, state: is.state, title: is.title, bodyHash: hash(is.body ?? '') };
          rec.ghPending = true;
          touch(rec);
        }
      }
      state.ghIndexPage = page + 1;
      if (outOfTime()) return;
    }
    state.ghIndexComplete = true;
    log('GitHub issue index complete.');
  });

  /* ---------------- 6. GitHub comments (incremental) ---------------- */

  await phase('github-comments', async () => {
    const numbers = byNumber();
    const cursor0 = state.commentsSince;
    let cursor = cursor0;
    let count = 0;
    try {
      for await (const items of gh.commentsSince(cursor0)) {
        for (const c of items) {
          cursor = c.updated_at;
          const rec = numbers.get(Number(String(c.issue_url ?? '').split('/').pop()));
          if (!rec || !c.user || c.user.type === 'Bot') continue;
          const comment = { cid: c.id, author: c.user.login, url: c.html_url, createdAt: c.created_at, body: clip(c.body ?? '', 4000) };
          const idx = rec.comments.findIndex((x) => x.cid === c.id);
          const isNew = idx < 0 && (!cursor0 || c.created_at >= cursor0);
          if (idx >= 0) {
            if (rec.comments[idx].body !== comment.body) { rec.comments[idx] = comment; if (!rec.removed) touch(rec); else save(rec); }
          } else if (isNew) {
            rec.commentCount += 1;
            rec.ghCommentTotal = (rec.ghCommentTotal ?? 0) + 1;
            if (!rec.removed) {
              rec.comments.push(comment);
              rec.comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
              rec.comments = rec.comments.slice(-limits.commentsPerIdea);
              touch(rec);
            } else save(rec);
            state.pendingForward.push({ idea: rec.id, cid: c.id, author: c.user.login, url: c.html_url, body: clip(c.body ?? '', 8000) });
            count++;
          }
        }
        state.commentsSince = cursor;
        if (outOfTime()) break;
      }
    } finally {
      state.commentsSince = cursor ?? new Date().toISOString();
      if (count) log(`GitHub comments: ${count} new.`);
    }
  });

  /* ---------------- 7. GitHub reactions (round-robin, 100 issues per call) ---------------- */

  await phase('github-reactions', async () => {
    const numbers = byNumber();
    if (!numbers.size) return;
    const recount = [];
    let after = state.reactionCursor || null;
    for (let pages = 0; pages < limits.githubReactionPagesPerRun && !outOfTime(); pages++) {
      const conn = await gh.reactionPage(label, after);
      for (const n of conn.nodes) {
        const rec = numbers.get(n.number);
        if (!rec) continue;
        const reactions = zeroReactions();
        for (const g of n.reactionGroups ?? []) { const k = GQL_REACTION[g.content]; if (k) reactions[k] = g.reactors?.totalCount ?? 0; }
        if (stableStringify(reactions) !== stableStringify(rec.reactions)) {
          rec.reactions = reactions;
          rec.reactionTotal = Object.values(reactions).reduce((a, b) => a + b, 0);
          rec.removed ? save(rec) : touch(rec);
        }
        const st = String(n.state).toLowerCase();
        if (rec.gh.state !== st) { rec.gh.state = st; rec.ghPending = true; save(rec); }
        if ((n.comments?.totalCount ?? 0) !== (rec.ghCommentTotal ?? 0)) recount.push([rec, n.comments.totalCount]);
      }
      after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
      state.reactionCursor = after;
      if (!after) break; // full cycle done, next run starts at the beginning
    }

    // Comment counts differ (deleted comments etc.): reload those issues' comments.
    for (const [rec, total] of recount.slice(0, limits.commentRefreshesPerRun)) {
      if (outOfTime()) break;
      const human = (await gh.listIssueComments(rec.gh.number)).filter((c) => c.user && c.user.type !== 'Bot');
      rec.ghCommentTotal = total;
      rec.commentCount = human.length;
      rec.comments = rec.removed ? [] : human.slice(-limits.commentsPerIdea).map((c) => ({
        cid: c.id, author: c.user.login, url: c.html_url, createdAt: c.created_at, body: clip(c.body ?? '', 4000),
      }));
      rec.removed ? save(rec) : touch(rec);
    }
  });

  /* ---------------- 8. GitHub issue writes (budgeted) ---------------- */

  const publicGroups = new Map(
    groupsFor(config, []).map((g) => [g.status.toLowerCase(), g.label])
  );
  const fieldLabels = new Map(fieldDefs.map((d) => [d.id, fieldLabel(d, state.fieldNames)]));

  function issueFor(rec) {
    const rows = [
      ['Status', publicGroups.get(rec.status.toLowerCase()) ?? rec.status],
      ...(rec.fields ?? []).filter((f) => fieldLabels.has(f.id)).map((f) => [fieldLabels.get(f.id), fieldToText(f)]),
    ];
    const body = [
      blocksToMarkdown(rec.blocks ?? []) || '_No description yet._',
      '### Details',
      '| | |\n|---|---|\n' + rows.map(([k, v]) => `| **${mdCell(k)}** | ${mdCell(v)} |`).join('\n'),
      '---',
      siteUrl ? `**On the roadmap:** ${siteUrl}/#/idea/${rec.id}` : '',
      `React with 👍 ❤️ 🚀 to show support. Comments are forwarded to the ${mdSafe(config.brand || 'product')} team.`,
      marker(rec.id, rec.jid),
    ].filter(Boolean).join('\n\n');
    return { title: clip(rec.title, 250), body, state: 'open' };
  }

  const retiredIssue = (rec) => ({
    body: ['This idea is no longer on the public roadmap.', siteUrl ? `See the current roadmap: ${siteUrl}` : '', marker(rec.id, rec.jid)]
      .filter(Boolean).join('\n\n'),
    state: 'closed',
  });

  await phase('github-issues', async () => {
    const pending = [...ideas.values()].filter((r) => r.ghPending);
    if (!pending.length) return;
    if (!state.labelReady) { await gh.ensureLabel(label); state.labelReady = true; }

    for (const r of pending) if (!r.gh && (r.removed || !r.title)) { r.ghPending = false; save(r); }
    const updates = pending.filter((r) => r.gh);
    const creates = pending.filter((r) => !r.gh && !r.removed && r.title)
      .sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
    let budget = limits.githubWritesPerRun;
    let done = 0;
    let failedWrites = 0;
    let firstError = '';

    for (const rec of [...updates, ...creates]) {
      if (budget <= 0 || outOfTime()) break;
      if (!rec.gh && !state.ghIndexComplete) continue; // avoid duplicates until the index is rebuilt
      const want = rec.removed ? retiredIssue(rec) : issueFor(rec);
      const bodyHash = hash(want.body);

      try {
        if (rec.gh) {
          const same = rec.gh.bodyHash === bodyHash && rec.gh.state === want.state && (rec.removed || rec.gh.title === want.title);
          if (!same) {
            const patch = { body: want.body, state: want.state };
            if (want.title) patch.title = want.title;
            if (want.state === 'closed') patch.state_reason = 'not_planned';
            const is = await gh.updateIssue(rec.gh.number, patch);
            budget--; done++;
            rec.gh = { ...rec.gh, state: is.state, title: is.title, bodyHash, retired: !!rec.removed };
          }
          rec.ghPending = false;
          save(rec);
        } else {
          const is = await gh.createIssue({ title: want.title, body: want.body, labels: [label] });
          budget--; done++;
          rec.gh = { number: is.number, url: is.html_url, state: is.state, title: is.title, bodyHash };
          rec.ghPending = false;
          touch(rec);
          await writeIdea(store, rec); // persist immediately: protects against duplicates if the run is killed
        }
      } catch (e) {
        if (e instanceof RateLimitError) throw e;
        if (e instanceof HttpError && (e.status === 404 || e.status === 410) && rec.gh) {
          rec.gh = null; // issue was deleted on GitHub -> recreate if still public
          rec.ghPending = !rec.removed;
          touch(rec);
        } else {
          failedWrites++;
          firstError ||= e.message;
        }
      }
    }
    if (failedWrites) warn(`${failedWrites} GitHub issue writes failed and will be retried next run. First error: ${firstError}`);
    const left = [...ideas.values()].filter((r) => r.ghPending).length;
    if (done || left) log(`GitHub issues: ${done} written, ${left} pending.`);
  });

  /* ---------------- 9. Forward GitHub comments to Jira ---------------- */

  await phase('jira-comments', async () => {
    const queue = state.pendingForward ?? [];
    if (!queue.length) return;
    const groups = new Map();
    for (const it of queue) groups.set(it.idea, [...(groups.get(it.idea) ?? []), it]);
    const done = new Set();
    let budget = limits.jiraWritesPerRun;
    try {
      for (const [ideaId, items] of groups) {
        if (budget <= 0 || outOfTime()) break;
        const rec = ideas.get(ideaId);
        if (!rec?.jid) { items.forEach((i) => done.add(i)); continue; }
        const jiraId = unseal(secret, rec.jid);
        try {
          const known = new Set();
          for (const c of await jira.listComments(jiraId)) collectMarkers(c.body, known);
          for (const it of items) {
            if (budget <= 0) break;
            if (!known.has(String(it.cid))) {
              await jira.addComment(jiraId, commentToAdf({ author: it.author, url: it.url, id: it.cid, text: it.body }));
              budget--;
            }
            done.add(it);
          }
        } catch (e) {
          if (e instanceof RateLimitError) throw e;
          if (e instanceof HttpError && (e.status === 404 || e.status === 403)) items.forEach((i) => done.add(i));
          warn(`Forwarding comments failed for idea ${ideaId}: ${e.message}`);
        }
      }
    } finally {
      state.pendingForward = queue.filter((i) => !done.has(i));
      if (done.size) log(`Jira comments: ${done.size} handled, ${state.pendingForward.length} queued.`);
    }
  });

  /* ---------------- 10. Reaction counts -> Jira ---------------- */

  await phase('jira-reactions', async () => {
    let budget = limits.jiraWritesPerRun;
    let n = 0;
    for (const rec of ideas.values()) {
      if (budget <= 0 || outOfTime()) break;
      if (rec.removed || !rec.gh) continue;
      const value = { githubIssue: rec.gh.url, reactions: rec.reactions, reactionTotal: rec.reactionTotal, commentCount: rec.commentCount };
      const h = hash(value);
      if (h === rec.jiraReactHash) continue;
      const jiraId = unseal(secret, rec.jid);
      try {
        await jira.setProperty(jiraId, PROPERTY_KEY, { ...value, syncedAt: new Date().toISOString() });
        budget--;
        if (reactionsField) { await jira.setField(jiraId, reactionsField, rec.reactionTotal); budget--; }
        rec.jiraReactHash = h;
        n++;
      } catch (e) {
        if (e instanceof RateLimitError) throw e;
        if (e instanceof HttpError && e.status === 404) rec.jiraReactHash = h;
        else warn(`Reaction sync to Jira failed for idea ${rec.id}: ${e.message}`);
      }
      save(rec);
    }
    if (n) log(`Jira reactions: ${n} ideas updated.`);
  });

  /* ---------------- Save + build ---------------- */

  if (siteChanged) state.lastChangeAt = new Date().toISOString();
  await saveStore(store);

  const deploy = siteChanged || flag('FORCE_DEPLOY') || !state.lastDeployAt;
  if (deploy) {
    await buildSite({
      root: ROOT, outDir: OUT, config, records: [...ideas.values()], fieldDefs, fieldNames: state.fieldNames,
      lastChangeAt: state.lastChangeAt || new Date().toISOString(),
      repoUrl: `https://github.com/${env('GITHUB_REPOSITORY')}`, pageSize: limits.pageSize,
    });
    state.lastDeployAt = new Date().toISOString();
    await saveStore(store);
  } else log('No public changes. Deployment skipped.');
  await setOutput('deploy', deploy ? 'true' : 'false');

  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  fail(e.message);
  process.exit(1);
});
