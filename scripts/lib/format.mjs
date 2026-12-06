// Conversions: Jira ADF / field values -> public site data, GitHub markdown, Jira comments.
import { createHash } from 'node:crypto';

export const clip = (s, max) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export const hash = (v) =>
  createHash('sha256').update(typeof v === 'string' ? v : stableStringify(v)).digest('hex').slice(0, 16);

export const slugify = (s) =>
  String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-') || 'status';

/* ---------------- ADF -> blocks ---------------- */

/** Mentions and media are dropped on purpose (no internal names or files leak). */
function inline(node) {
  if (!node) return '';
  switch (node.type) {
    case 'text': return node.text ?? '';
    case 'hardBreak': return '\n';
    case 'mention': case 'media': case 'mediaInline': return '';
    case 'emoji': return node.attrs?.text ?? '';
    case 'inlineCard': return node.attrs?.url ?? '';
    case 'status': return node.attrs?.text ?? '';
    case 'date':
      return node.attrs?.timestamp ? new Date(Number(node.attrs.timestamp)).toISOString().slice(0, 10) : '';
    default: return (node.content ?? []).map(inline).join('');
  }
}

export function adfToBlocks(doc, maxChars = 8000) {
  const blocks = [];
  let used = 0;
  const push = (block) => {
    const size = (block.text ?? '').length + (block.items ?? []).join('').length;
    if (used + size > maxChars) return;
    used += size;
    blocks.push(block);
  };
  const listItems = (list) =>
    (list.content ?? [])
      .map((li) => (li.content ?? []).map((c) => (c.type?.endsWith('List') ? listItems(c).join(' · ') : inline(c))).join(' ').trim())
      .filter(Boolean);

  const walk = (node) => {
    if (!node) return;
    switch (node.type) {
      case 'paragraph': { const t = inline(node).trim(); if (t) push({ t: 'p', text: t }); return; }
      case 'heading': { const t = inline(node).trim(); if (t) push({ t: 'h', text: t }); return; }
      case 'bulletList': case 'orderedList': {
        const items = listItems(node);
        if (items.length) push({ t: node.type === 'bulletList' ? 'ul' : 'ol', items });
        return;
      }
      case 'codeBlock': { const t = inline(node); if (t.trim()) push({ t: 'code', text: t }); return; }
      case 'rule': case 'mediaSingle': case 'mediaGroup': case 'table': return;
      default: (node.content ?? []).forEach(walk);
    }
  };
  if (doc && typeof doc === 'object') walk(doc);
  else if (typeof doc === 'string' && doc.trim()) push({ t: 'p', text: doc.trim() });
  return blocks;
}

export function excerptFromBlocks(blocks, max = 220) {
  const first = blocks.find((b) => b.t === 'p') ?? blocks[0];
  if (!first) return '';
  return clip((first.text ?? first.items?.join(', ') ?? '').replace(/\s+/g, ' ').trim(), max);
}

/* ---------------- Field values ---------------- */

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

function optionText(o) {
  if (o == null) return null;
  if (typeof o === 'string' || typeof o === 'number') return String(o);
  if (o.displayName) return o.displayName;          // users: name only, never e-mail
  if (o.value != null) return o.child?.value ? `${o.value} / ${o.child.value}` : String(o.value);
  if (o.name != null) return String(o.name);
  return null;
}

function parseInterval(v) {
  let obj = v;
  if (typeof v === 'string') {
    if (!v.trim().startsWith('{')) return null;
    try { obj = JSON.parse(v); } catch { return null; }
  }
  if (!obj || typeof obj !== 'object') return null;
  const start = typeof obj.start === 'string' && DATE_RE.test(obj.start) ? obj.start.slice(0, 10) : null;
  const end = typeof obj.end === 'string' && DATE_RE.test(obj.end) ? obj.end.slice(0, 10) : null;
  if (!start && !end) return null;
  return { start: start ?? end, end: end ?? start };
}

/**
 * Turns any Jira field value into a small, safe display object:
 * { kind: 'tags' | 'text' | 'date' | 'number' | 'rating' | 'person', value, max? }
 */
export function formatField(raw, def = {}) {
  if (raw == null || raw === '' || (Array.isArray(raw) && !raw.length)) return null;

  if (def.type === 'rating') {
    const n = Number(raw?.value ?? raw);
    return Number.isFinite(n) ? { kind: 'rating', value: n, max: def.max ?? 5 } : null;
  }
  if (Array.isArray(raw)) {
    const items = raw.map(optionText).filter(Boolean).map((s) => clip(s, 80)).slice(0, 30);
    return items.length ? { kind: 'tags', value: items } : null;
  }
  if (typeof raw === 'number') return Number.isFinite(raw) ? { kind: 'number', value: raw } : null;
  if (typeof raw === 'boolean') return { kind: 'text', value: raw ? 'Yes' : 'No' };

  if (typeof raw === 'string') {
    const interval = parseInterval(raw);
    if (interval) return { kind: 'date', value: interval };
    if (DATE_RE.test(raw) && !Number.isNaN(Date.parse(raw))) {
      const d = raw.slice(0, 10);
      return { kind: 'date', value: { start: d, end: d } };
    }
    const t = raw.trim();
    return t ? { kind: 'text', value: clip(t, 1000) } : null;
  }

  if (typeof raw === 'object') {
    if (raw.type === 'doc') {
      const t = adfToBlocks(raw, 1500).map((b) => b.text ?? b.items.join(', ')).join('\n');
      return t ? { kind: 'text', value: t } : null;
    }
    const interval = parseInterval(raw);
    if (interval) return { kind: 'date', value: interval };
    if (raw.displayName) return { kind: 'person', value: clip(raw.displayName, 100) };
    const t = optionText(raw);
    if (!t) return null;
    return def.type === 'text' ? { kind: 'text', value: clip(t, 1000) } : { kind: 'tags', value: [clip(t, 80)] };
  }
  return null;
}

export function fieldToText(f) {
  switch (f.kind) {
    case 'tags': return f.value.join(', ');
    case 'date': return f.value.start === f.value.end ? f.value.start : `${f.value.start} – ${f.value.end}`;
    case 'rating': return `${f.value} / ${f.max}`;
    case 'number': return String(f.value);
    default: return String(f.value);
  }
}

/* ---------------- GitHub markdown ---------------- */

/** Neutralise @mentions and HTML so mirrored text cannot ping people or inject markup. */
export const mdSafe = (s) => String(s).replace(/</g, '&lt;').replace(/@(?=\w)/g, '@\u200b');

export function blocksToMarkdown(blocks) {
  return blocks
    .map((b) => {
      if (b.t === 'h') return `### ${mdSafe(b.text)}`;
      if (b.t === 'ul') return b.items.map((i) => `- ${mdSafe(i)}`).join('\n');
      if (b.t === 'ol') return b.items.map((i, n) => `${n + 1}. ${mdSafe(i)}`).join('\n');
      if (b.t === 'code') return '```\n' + b.text.replace(/```/g, '`\u200b``') + '\n```';
      return mdSafe(b.text);
    })
    .join('\n\n');
}

export const mdCell = (s) => mdSafe(s).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

/* ---------------- Markers & Jira comments ---------------- */

const MARKER_RE = /<!--\s*roadmap:([a-f0-9]{16}):([A-Za-z0-9_-]+)\s*-->/;
export const marker = (id, sealed) => `<!-- roadmap:${id}:${sealed} -->`;
export function parseMarker(body) {
  const m = MARKER_RE.exec(body ?? '');
  return m ? { id: m[1], sealed: m[2] } : null;
}

/** GitHub comment -> Jira ADF comment with an idempotency marker in a code mark. */
export function commentToAdf({ author, url, id, text }) {
  const clean = clip(String(text ?? '').replace(/\r\n/g, '\n').trim(), 8000) || '(empty comment)';
  const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => {
    const content = [];
    p.split('\n').forEach((line, i) => {
      if (i > 0) content.push({ type: 'hardBreak' });
      if (line) content.push({ type: 'text', text: line });
    });
    return { type: 'paragraph', content };
  });
  return {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: `GitHub comment by @${author}`, marks: [{ type: 'strong' }] }] },
      ...paragraphs,
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Open on GitHub', marks: [{ type: 'link', attrs: { href: url } }] },
          { type: 'text', text: '  ·  ' },
          { type: 'text', text: `gh-comment:${id}`, marks: [{ type: 'code' }] },
        ],
      },
    ],
  };
}

/** GitHub comment IDs already mirrored into Jira (from code-marked marker nodes). */
export function collectMarkers(adf, found = new Set()) {
  if (!adf || typeof adf !== 'object') return found;
  if (adf.type === 'text' && adf.marks?.some((m) => m.type === 'code')) {
    const m = /^gh-comment:(\d+)$/.exec(adf.text ?? '');
    if (m) found.add(m[1]);
  }
  (adf.content ?? []).forEach((c) => collectMarkers(c, found));
  return found;
}
