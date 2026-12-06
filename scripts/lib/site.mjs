// Builds the static site. Data is split into small files so the page stays fast
// with any number of ideas:
//   data/meta.json                     groups, counts, page size
//   data/status/<slug>/<page>.json     cards for the overview (paged)
//   data/ideas/<ab>/<id>.json          full detail for one idea
//   data/search.json                   compact title index, loaded only when searching
import { readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pool } from './http.mjs';
import { slugify } from './format.mjs';

const FONTS = [
  ['@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'inter.woff2'],
  ['@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2', 'jetbrains-mono.woff2'],
];
const CATEGORY_TONE = { new: 'neutral', indeterminate: 'action', done: 'success' };

const escHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Public groups (columns) in configured order; unknown statuses are appended. */
export function groupsFor(config, ideas) {
  const groups = [];
  const byStatus = new Map();
  for (const c of config.columns ?? []) {
    const g = { status: c.status, slug: slugify(c.status), label: c.label || c.status, tone: c.tone || 'neutral', live: !!c.live, items: [] };
    groups.push(g);
    byStatus.set(c.status.toLowerCase(), g);
  }
  for (const idea of ideas) {
    const key = idea.status.toLowerCase();
    let g = byStatus.get(key);
    if (!g) {
      g = {
        status: idea.status, slug: slugify(idea.status), label: idea.status,
        tone: CATEGORY_TONE[idea.statusCategory] || 'neutral', live: idea.statusCategory === 'indeterminate', items: [],
      };
      groups.push(g);
      byStatus.set(key, g);
    }
    g.items.push(idea);
  }
  return groups;
}

export const fieldLabel = (def, fieldNames) => def.label || fieldNames?.[def.id] || def.id;

export async function buildSite({ root, outDir, config, records, fieldDefs, fieldNames, lastChangeAt, repoUrl, pageSize }) {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(path.join(outDir, 'fonts'), { recursive: true });
  await cp(path.join(root, 'web'), outDir, { recursive: true });

  for (const [src, dest] of FONTS) {
    try {
      await cp(path.join(root, 'node_modules', src), path.join(outDir, 'fonts', dest));
    } catch {
      console.log(`::warning::[roadmap] Font ${dest} not found - system fonts will be used. Run "npm install" first.`);
    }
  }

  const siteUrl = (config.siteUrl || '').replace(/\/+$/, '');
  const vars = {
    BRAND: config.brand ?? '',
    EYEBROW: config.eyebrow ?? 'Public roadmap',
    TITLE: config.title ?? 'Roadmap.',
    INTRO: config.intro ?? '',
    REPO_URL: repoUrl,
    SITE_URL: siteUrl ? `${siteUrl}/` : '',
  };
  const indexPath = path.join(outDir, 'index.html');
  const html = (await readFile(indexPath, 'utf8')).replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? escHtml(vars[k]) : m));
  await writeFile(indexPath, html);

  const visible = records.filter((r) => !r.removed && r.title && r.status);
  const groups = groupsFor(config, visible).filter((g) => g.items.length);
  const labelFor = new Map(fieldDefs.map((d) => [d.id, fieldLabel(d, fieldNames)]));
  const dataDir = path.join(outDir, 'data');
  const files = [];

  groups.forEach((g, gi) => {
    g.items.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
    const pages = Math.ceil(g.items.length / pageSize);
    for (let p = 0; p < pages; p++) {
      const cards = g.items.slice(p * pageSize, (p + 1) * pageSize).map((r) => ({
        id: r.id,
        title: r.title,
        excerpt: r.excerpt,
        updated: r.updated,
        fields: r.fields ?? [],
        reactions: r.reactions,
        reactionTotal: r.reactionTotal,
        commentCount: r.commentCount,
      }));
      files.push([path.join(dataDir, 'status', g.slug, `${p + 1}.json`), cards]);
    }
    for (const r of g.items) {
      files.push([
        path.join(dataDir, 'ideas', r.id.slice(0, 2), `${r.id}.json`),
        {
          id: r.id,
          title: r.title,
          group: gi,
          created: r.created,
          updated: r.updated,
          excerpt: r.excerpt ?? '',
          blocks: r.blocks ?? [],
          fields: (r.fields ?? []).filter((f) => labelFor.has(f.id) && f.id !== 'assignee').map(({ id, ...f }) => ({ label: labelFor.get(id), ...f })),
          issueUrl: r.gh?.url ?? null,
          reactions: r.reactions,
          reactionTotal: r.reactionTotal,
          commentCount: r.commentCount,
          comments: (r.comments ?? []).map(({ cid, ...c }) => c),
        },
      ]);
    }
  });

  const meta = {
    lastChangeAt,
    repoUrl,
    pageSize,
    total: visible.length,
    groups: groups.map((g) => ({
      slug: g.slug, label: g.label, tone: g.tone, live: g.live,
      count: g.items.length, pages: Math.ceil(g.items.length / pageSize),
    })),
  };
  files.push([path.join(dataDir, 'meta.json'), meta]);
  files.push([path.join(dataDir, 'search.json'), groups.flatMap((g, gi) => g.items.map((r) => [r.id, r.title, gi]))]);

  const dirs = new Set(files.map(([f]) => path.dirname(f)));
  for (const d of dirs) await mkdir(d, { recursive: true });
  await pool(files, 64, ([f, data]) => writeFile(f, JSON.stringify(data)));
  console.log(`[roadmap] Site built: ${visible.length} ideas in ${groups.length} groups, ${files.length} data files.`);
}
