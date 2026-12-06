(() => {
  'use strict';

  const REACTIONS = [
    ['+1', '👍'], ['heart', '❤️'], ['rocket', '🚀'], ['hooray', '🎉'],
    ['laugh', '😄'], ['eyes', '👀'], ['confused', '😕'], ['-1', '👎'],
  ];
  const SEARCH_LIMIT = 60;

  const root = document.documentElement;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const baseTitle = document.title;

  /* ---------------- Theme (light / dark / system) ---------------- */

  const themeButtons = document.querySelectorAll('[data-theme-choice]');
  const readTheme = () => { try { return localStorage.getItem('theme') || 'system'; } catch { return 'system'; } };
  function applyTheme(choice) {
    const dark = choice === 'dark' || (choice === 'system' && darkQuery.matches);
    root.classList.toggle('dark', dark);
    themeButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === choice)));
  }
  themeButtons.forEach((b) => b.addEventListener('click', () => {
    try { localStorage.setItem('theme', b.dataset.themeChoice); } catch { /* storage blocked */ }
    applyTheme(b.dataset.themeChoice);
  }));
  darkQuery.addEventListener('change', () => { if (readTheme() === 'system') applyTheme('system'); });
  applyTheme(readTheme());

  /* ---------------- Helpers ---------------- */

  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const dateFmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });
  const dayFmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
  const dateTimeFmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
  const fmt = (iso, f = dateFmt) => { const d = new Date(iso); return isNaN(d) ? '' : f.format(d); };
  const fmtDay = (ymd) => fmt(`${ymd}T00:00:00Z`, dayFmt);
  const withPeriod = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const ID_RE = /^[a-f0-9]{16}$/;

  const cache = new Map();
  async function getJSON(url) {
    if (!cache.has(url)) {
      cache.set(url, fetch(url, { cache: 'no-cache' }).then((r) => {
        if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
        return r.json();
      }).catch((e) => { cache.delete(url); throw e; }));
    }
    return cache.get(url);
  }

  /* ---------------- Elements & state ---------------- */

  const viewOverview = document.getElementById('view-overview');
  const viewDetail = document.getElementById('view-detail');
  const board = document.getElementById('board');
  const filtersEl = document.getElementById('status-filters');
  const search = document.getElementById('search');
  const syncedAt = document.getElementById('synced-at');

  const state = {
    meta: null,
    loaded: [],          // per group: { cards: [], page: 0, loading: false }
    filter: 'all',
    query: '',
    view: 'kanban',
    searchIndex: null,
    animated: false,
    overviewScroll: 0,
    lastCardId: null,
  };

  /* ---------------- Fade in on scroll ---------------- */

  const io = 'IntersectionObserver' in window && !reduceMotion.matches
    ? new IntersectionObserver((entries) => {
      entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('visible'); io.unobserve(e.target); } });
    }, { threshold: 0.1 })
    : null;
  function reveal(scope) {
    scope.querySelectorAll('.fade-in:not(.visible)').forEach((el) => {
      if (io && !state.animated) io.observe(el); else el.classList.add('visible');
    });
  }

  /* ---------------- Shared pieces ---------------- */

  const groupOf = (i) => state.meta.groups[i];
  const badge = (g) => h('span', { class: 'badge', 'data-tone': g.tone },
    h('span', { class: 'dot', 'data-live': g.live ? 'true' : null, 'aria-hidden': 'true' }), g.label);

  function reactionSummary(r, total) {
    const top = REACTIONS.filter(([k]) => r?.[k] > 0).sort((a, b) => r[b[0]] - r[a[0]]).slice(0, 3);
    if (!top.length) return h('span', {}, 'No reactions');
    return h('span', { 'aria-label': plural(total || 0, 'reaction') }, top.map(([k, e]) => `${e} ${r[k]}`).join('  '));
  }

  function emptyState(text, actionLabel, onAction) {
    return h('div', { class: 'empty' },
      h('p', { class: 'label-text' }, text),
      actionLabel ? h('button', { type: 'button', class: 'btn btn-secondary', onclick: onAction }, actionLabel) : null);
  }

  function fieldValue(c, id) {
    const field = (c.fields || []).find((f) => f.id === id);
    return field?.value;
  }

  function dateRange(c) {
    const start = fieldValue(c, 'customfield_12159');
    const end = fieldValue(c, 'customfield_12153') || start;
    return {
      start: start?.start || null,
      end: end?.end || end?.start || null,
    };
  }

  function card(c, g, index) {
    return h('div', { class: `fade-in${index % 2 ? ' delay' : ''}` },
      h('article', { class: 'card' },
        badge(g),
        h('h3', { class: 'card-title' }, h('a', { class: 'card-link', href: `#/idea/${c.id}`, 'data-id': c.id }, c.title)),
        c.excerpt ? h('p', { class: 'card-excerpt' }, c.excerpt) : null,
        c.updated !== undefined ? h('div', { class: 'card-meta' },
          reactionSummary(c.reactions, c.reactionTotal),
          h('span', {}, plural(c.commentCount || 0, 'comment')),
          h('time', { datetime: c.updated }, fmt(c.updated))) : null));
  }

  /* ---------------- Overview ---------------- */

  document.querySelectorAll('[data-view]').forEach((button) => {
    button.addEventListener('click', () => {
      state.view = button.dataset.view;
      document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
      renderBoard();
    });
  });

  function kanbanCard(c, g) {
    const range = dateRange(c);
    return h('article', { class: 'kanban-card' },
      h('div', { class: 'kanban-card-head' },
        h('span', { class: 'dot', 'data-tone': g.tone, 'aria-hidden': 'true' }),
        h('time', { class: 'mono', datetime: range.end || c.updated }, range.end ? fmtDay(range.end) : fmt(c.updated))),
      h('h3', { class: 'card-title' }, h('a', { class: 'card-link', href: `#/idea/${c.id}`, 'data-id': c.id }, c.title)),
      c.excerpt ? h('p', { class: 'card-excerpt' }, c.excerpt) : null,
      h('div', { class: 'card-meta' },
        reactionSummary(c.reactions, c.reactionTotal),
        h('span', {}, plural(c.commentCount || 0, 'comment'))));
  }

  async function loadAllIndices(indices) {
    for (const gi of indices) {
      const g = groupOf(gi);
      const slot = state.loaded[gi];
      while (slot.page < g.pages) await loadPage(gi);
    }
  }

  function timelineView(indices) {
    const items = indices.flatMap((gi) => state.loaded[gi].cards.map((c) => ({ c, g: groupOf(gi) })))
      .filter(({ c }) => dateRange(c).end)
      .sort((a, b) => String(dateRange(a.c).end).localeCompare(String(dateRange(b.c).end)));
    if (!items.length) return h('div', { class: 'empty' }, h('p', { class: 'label-text' }, 'No dated ideas yet'));

    return h('div', { class: 'timeline' }, items.map(({ c, g }) => {
      const range = dateRange(c);
      return h('article', { class: 'timeline-item' },
        h('time', { class: 'timeline-date mono', datetime: range.end }, fmtDay(range.end)),
        h('span', { class: 'timeline-marker', 'data-tone': g.tone, 'aria-hidden': 'true' }),
        h('div', { class: 'timeline-content' },
          h('span', { class: 'tag' }, g.label),
          h('h3', { class: 'card-title' }, h('a', { class: 'card-link', href: `#/idea/${c.id}`, 'data-id': c.id }, c.title)),
          c.excerpt ? h('p', { class: 'card-excerpt' }, c.excerpt) : null));
    }));
  }

  function ganttView(indices) {
    const items = indices.flatMap((gi) => state.loaded[gi].cards.map((c) => ({ c, g: groupOf(gi) })))
      .filter(({ c }) => dateRange(c).start && dateRange(c).end);
    if (!items.length) return h('div', { class: 'empty' }, h('p', { class: 'label-text' }, 'No scheduled ideas yet'));

    const dates = items.map(({ c }) => { const r = dateRange(c); return [r.start, r.end]; }).flat().map((d) => new Date(`${d}T00:00:00Z`));
    let min = new Date(Math.min(...dates));
    let max = new Date(Math.max(...dates));
    min = new Date(Date.UTC(min.getUTCFullYear(), min.getUTCMonth(), 1));
    max = new Date(Date.UTC(max.getUTCFullYear(), max.getUTCMonth() + 1, 0));
    const months = [];
    for (const d = new Date(min); d <= max; d.setUTCMonth(d.getUTCMonth() + 1))
      months.push(new Date(d));
    if (months.length < 3) {
      while (months.length < 3) months.push(new Date(Date.UTC(months.at(-1).getUTCFullYear(), months.at(-1).getUTCMonth() + 1, 1)));
    }
    const total = (max - min) / 86400000 + 1;

    return h('div', { class: 'gantt' },
      h('div', { class: 'gantt-head' },
        h('div', { class: 'gantt-label-head' }, h('span', { class: 'label-text' }, 'Workstream')),
        h('div', { class: 'gantt-months' }, months.map((m) => h('span', {}, new Intl.DateTimeFormat('en', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(m))))),
      h('div', { class: 'gantt-body' }, items.map(({ c, g }) => {
        const range = dateRange(c);
        const start = new Date(`${range.start}T00:00:00Z`);
        const end = new Date(`${range.end}T00:00:00Z`);
        const left = Math.max(0, (start - min) / 86400000 / total * 100);
        const width = Math.max(2.5, (end - start) / 86400000 / total * 100 + 1);
        return h('div', { class: 'gantt-row' },
          h('div', { class: 'gantt-label' },
            h('span', { class: 'dot', 'data-tone': g.tone, 'aria-hidden': 'true' }),
            h('a', { href: `#/idea/${c.id}`, 'data-id': c.id }, c.title)),
          h('div', { class: 'gantt-track' },
            h('span', { class: 'gantt-bar', 'data-tone': g.tone, style: `left:${left}%;width:${Math.min(width, 100 - left)}%` }, g.label)));
      })));
  }

  async function loadPage(gi) {
    const slot = state.loaded[gi];
    const g = groupOf(gi);
    if (slot.loading || slot.page >= g.pages) return;
    slot.loading = true;
    try {
      const cards = await getJSON(`data/status/${encodeURIComponent(g.slug)}/${slot.page + 1}.json`);
      slot.cards.push(...cards);
      slot.page++;
    } finally {
      slot.loading = false;
    }
  }

  function renderFilters() {
    const all = { slug: 'all', label: 'All', count: state.meta.total };
    filtersEl.replaceChildren(...[all, ...state.meta.groups].map((g) =>
      h('button', {
        type: 'button', class: 'filter', 'aria-pressed': String(state.filter === g.slug),
        onclick: () => { state.filter = g.slug; renderFilters(); renderBoard(); },
      }, g.label, h('span', { class: 'mono' }, g.count))));
  }

  async function renderBoard() {
    if (state.query.trim().length >= 2) return renderSearch();

    const indices = state.meta.groups.map((_, i) => i)
      .filter((i) => state.filter === 'all' || groupOf(i).slug === state.filter);
    try {
      await Promise.all(indices.map((i) => (state.loaded[i].page === 0 ? loadPage(i) : null)));
    } catch {
      board.replaceChildren(emptyState('The roadmap could not be loaded.', 'Try again', renderBoard));
      return;
    }

    if (!indices.length || !state.meta.total) {
      board.replaceChildren(emptyState('No public ideas yet.'));
      return;
    }

    if (state.view === 'kanban') {
      board.replaceChildren(h('div', { class: 'kanban' }, ...indices.map((gi) => {
        const g = groupOf(gi);
        const slot = state.loaded[gi];
        const more = slot.page < g.pages
          ? h('button', { type: 'button', class: 'kanban-more', onclick: async (e) => {
            e.currentTarget.disabled = true;
            try { await loadPage(gi); await renderBoard(); } catch { e.currentTarget.disabled = false; }
          } }, `Load ${g.count - slot.cards.length} more`)
          : null;
        return h('section', { class: 'kanban-column', 'aria-label': g.label },
          h('div', { class: 'kanban-head' },
            h('h2', {}, h('span', { class: 'dot', 'data-tone': g.tone, 'data-live': g.live ? 'true' : null, 'aria-hidden': 'true' }), g.label),
            h('span', { class: 'count', 'aria-label': plural(g.count, 'idea') }, g.count)),
          h('div', { class: 'kanban-list' }, slot.cards.map((c) => kanbanCard(c, g))),
          more);
      })));
    } else {
      await loadAllIndices(indices);
      board.replaceChildren(state.view === 'timeline' ? timelineView(indices) : ganttView(indices));
    }
    reveal(board);
    state.animated = true;
  }

  async function renderSearch() {
    const q = state.query.trim().toLowerCase();
    if (!state.searchIndex) {
      board.replaceChildren(h('p', { class: 'note' }, 'Loading search…'));
      try {
        state.searchIndex = (await getJSON('data/search.json')).map(([id, title, gi]) => ({ id, title, gi, key: title.toLowerCase() }));
      } catch {
        board.replaceChildren(emptyState('Search is not available right now.', 'Try again', renderBoard));
        return;
      }
      if (state.query.trim().toLowerCase() !== q) return; // a newer query is already rendering
    }
    const hits = [];
    for (const item of state.searchIndex) {
      if ((state.filter === 'all' || groupOf(item.gi).slug === state.filter) && item.key.includes(q)) {
        hits.push(item);
        if (hits.length > SEARCH_LIMIT) break;
      }
    }
    if (!hits.length) {
      board.replaceChildren(emptyState('Nothing matches your search.', 'Reset filters', resetFilters));
      return;
    }
    const shown = hits.slice(0, SEARCH_LIMIT);
    board.replaceChildren(h('section', { class: 'group', 'aria-label': 'Search results' },
      h('div', { class: 'group-head' },
        h('h2', { class: 'group-title' }, 'Results.'),
        h('span', { class: 'count' }, hits.length > SEARCH_LIMIT ? `${SEARCH_LIMIT}+` : shown.length)),
      h('div', { class: 'grid' }, shown.map((it, i) => card({ id: it.id, title: it.title }, groupOf(it.gi), i))),
      hits.length > SEARCH_LIMIT ? h('p', { class: 'note' }, 'Showing the first matches. Type more to narrow it down.') : null));
    reveal(board);
  }

  function resetFilters() {
    state.filter = 'all';
    state.query = '';
    search.value = '';
    renderFilters();
    renderBoard();
    search.focus();
  }

  let searchTimer = 0;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.query = search.value; renderBoard(); }, 180);
  });

  /* ---------------- Detail page ---------------- */

  function renderBlocks(blocks) {
    return (blocks || []).map((b) => {
      if (b.t === 'h') return h('h4', {}, b.text);
      if (b.t === 'ul') return h('ul', {}, b.items.map((i) => h('li', {}, i)));
      if (b.t === 'ol') return h('ol', {}, b.items.map((i) => h('li', {}, i)));
      if (b.t === 'code') return h('pre', {}, b.text);
      return h('p', {}, b.text);
    });
  }

  function factValue(f) {
    switch (f.kind) {
      case 'tags':
        return h('div', { class: 'tags' }, f.value.map((t) => h('span', { class: 'tag' }, t)));
      case 'date': {
        const { start, end } = f.value;
        const text = start === end ? fmtDay(start) : `${fmtDay(start)} – ${fmtDay(end)}`;
        return h('time', { class: 'value-mono', datetime: start }, text);
      }
      case 'rating': {
        const max = Math.max(1, Math.min(10, Number(f.max) || 5));
        const val = Math.max(0, Math.min(max, Math.round(Number(f.value) || 0)));
        return h('span', { class: 'rating', role: 'img', 'aria-label': `${val} of ${max}` },
          Array.from({ length: max }, (_, i) => h('i', { class: i < val ? 'on' : null, 'aria-hidden': 'true' })));
      }
      case 'number':
        return h('span', { class: 'value-mono' }, new Intl.NumberFormat('en').format(f.value));
      case 'person':
        return h('span', { class: 'value-strong' }, f.value);
      default:
        return h('p', { class: 'value-text' }, f.value);
    }
  }

  function detailView(idea) {
    const g = groupOf(idea.group) || { label: '', tone: 'neutral' };
    const reactions = REACTIONS.filter(([k]) => idea.reactions?.[k] > 0);
    const comments = idea.comments || [];
    const title = h('h1', { class: 'detail-title', tabindex: '-1' }, idea.title);

    const facts = [
      ...(idea.fields || []).map((f) => [f.label, factValue(f)]),
      ['Created', h('time', { class: 'value-mono', datetime: idea.created }, fmt(idea.created))],
      ['Last updated', h('time', { class: 'value-mono', datetime: idea.updated }, fmt(idea.updated))],
    ];

    const discuss = idea.issueUrl
      ? h('a', { class: 'btn btn-primary', href: idea.issueUrl, target: '_blank', rel: 'noopener' }, 'React & comment on GitHub')
      : h('p', { class: 'muted' }, 'The discussion opens with one of the next updates.');

    return h('article', { class: 'detail' },
      h('div', {}, h('a', { class: 'btn btn-secondary', href: '#/' }, '← All ideas')),
      h('header', { class: 'detail-head' },
        h('div', { class: 'detail-meta' }, badge(g), h('span', { class: 'mono' }, `Updated ${fmt(idea.updated)}`)),
        title),
      h('div', { class: 'detail-grid' },
        h('div', { class: 'detail-col' },
          h('section', { class: 'panel', 'aria-labelledby': 'p-overview' },
            h('h2', { class: 'panel-title', id: 'p-overview' }, 'Overview.'),
            idea.blocks?.length
              ? h('div', { class: 'prose' }, renderBlocks(idea.blocks))
              : h('p', { class: 'muted' }, idea.excerpt || 'No description yet.')),
          h('section', { class: 'panel', 'aria-labelledby': 'p-comments' },
            h('h2', { class: 'panel-title', id: 'p-comments' }, `Comments. ${idea.commentCount ? `(${idea.commentCount})` : ''}`.trim()),
            comments.length
              ? h('ul', { class: 'comments' }, comments.map((c) => h('li', { class: 'comment' },
                h('div', { class: 'comment-meta' },
                  h('a', { class: 'comment-author', href: c.url, target: '_blank', rel: 'noopener' }, `@${c.author}`),
                  h('time', { class: 'mono', datetime: c.createdAt }, fmt(c.createdAt))),
                h('p', { class: 'comment-body' }, c.body))))
              : h('p', { class: 'muted' }, 'No comments yet. Start the conversation on GitHub.'),
            idea.commentCount > comments.length && idea.issueUrl
              ? h('a', { class: 'btn btn-secondary', href: idea.issueUrl, target: '_blank', rel: 'noopener' }, 'All comments on GitHub')
              : null)),
        h('div', { class: 'detail-col' },
          h('section', { class: 'panel', 'aria-labelledby': 'p-details' },
            h('h2', { class: 'panel-title', id: 'p-details' }, 'Details.'),
            h('dl', { class: 'facts' }, facts.map(([label, value]) => h('div', { class: 'fact' }, h('dt', {}, label), h('dd', {}, value))))),
          h('section', { class: 'panel', 'aria-labelledby': 'p-reactions' },
            h('h2', { class: 'panel-title', id: 'p-reactions' }, 'Reactions.'),
            reactions.length
              ? h('div', { class: 'reactions' }, reactions.map(([k, e]) =>
                h('span', { class: 'reaction', 'aria-label': `${k} ${idea.reactions[k]}` }, e, String(idea.reactions[k]))))
              : h('p', { class: 'muted' }, 'No reactions yet.'),
            discuss))));
  }

  async function showDetail(id) {
    if (!viewDetail.hidden) { /* already on a detail page */ } else state.overviewScroll = window.scrollY;
    state.lastCardId = id;
    viewOverview.hidden = true;
    viewDetail.hidden = false;
    viewDetail.replaceChildren(h('p', { class: 'note detail' }, 'Loading…'));
    window.scrollTo(0, 0);

    let idea = null;
    let notFound = false;
    try {
      idea = ID_RE.test(id) ? await getJSON(`data/ideas/${id.slice(0, 2)}/${id}.json`) : null;
      notFound = !idea;
    } catch (e) {
      notFound = e.status === 404;
    }
    if (location.hash !== `#/idea/${id}`) return; // user navigated away meanwhile

    if (!idea) {
      document.title = baseTitle;
      viewDetail.replaceChildren(h('div', { class: 'detail' }, emptyState(
        notFound ? 'This idea is not on the roadmap (anymore).' : 'This idea could not be loaded.',
        'All ideas', () => { location.hash = '#/'; })));
      return;
    }
    document.title = `${idea.title} — ${baseTitle}`;
    viewDetail.replaceChildren(detailView(idea));
    viewDetail.querySelector('.detail-title').focus({ preventScroll: true });
  }

  function showOverview() {
    const fromDetail = !viewDetail.hidden;
    document.title = baseTitle;
    viewDetail.hidden = true;
    viewDetail.replaceChildren();
    viewOverview.hidden = false;
    if (fromDetail) {
      window.scrollTo(0, state.overviewScroll);
      const link = state.lastCardId && board.querySelector(`a[data-id="${state.lastCardId}"]`);
      if (link) link.focus({ preventScroll: true });
    }
  }

  function route() {
    const m = /^#\/idea\/([^/?#]+)/.exec(location.hash);
    if (m) showDetail(decodeURIComponent(m[1]));
    else showOverview();
  }
  window.addEventListener('hashchange', route);

  /* ---------------- Init ---------------- */

  async function init() {
    try {
      state.meta = await getJSON('data/meta.json');
    } catch {
      board.replaceChildren(emptyState('The roadmap could not be loaded.', 'Try again', init));
      return;
    }
    state.loaded = state.meta.groups.map(() => ({ cards: [], page: 0, loading: false }));
    syncedAt.textContent = fmt(state.meta.lastChangeAt, dateTimeFmt) || '—';
    if (state.meta.lastChangeAt) syncedAt.setAttribute('datetime', state.meta.lastChangeAt);
    renderFilters();
    await renderBoard();
    route();
  }

  reveal(document);
  init();
})();
