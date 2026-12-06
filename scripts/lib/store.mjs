// Persistent sync state, kept in the "roadmap-store" branch of this repository.
// The store only contains data that is public anyway (what the website shows)
// plus sealed (encrypted) Jira references. Hidden or removed ideas keep no content.
//
// Layout:  state.json            cursors, queues, metadata (small)
//          ideas/<ab>/<id>.json  one file per idea, sharded by the first two characters
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { pool } from './http.mjs';

const STATE_DEFAULTS = {
  version: 2,
  lastJiraSyncAt: null,
  lastReconcileAt: null,
  missing: null,
  fieldNames: null,
  fieldNamesAt: null,
  contentSig: null,
  renderSig: null,
  ghIndexComplete: false,
  ghIndexPage: 1,
  labelReady: false,
  commentsSince: null,
  reactionCursor: null,
  pendingForward: [],
  lastChangeAt: null,
};

const ideaFile = (dir, id) => path.join(dir, 'ideas', id.slice(0, 2), `${id}.json`);

export async function loadStore(dir) {
  await mkdir(path.join(dir, 'ideas'), { recursive: true });
  let state = {};
  try {
    state = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
  } catch { /* first run */ }

  const files = [];
  for (const shard of await readdir(path.join(dir, 'ideas'), { withFileTypes: true })) {
    if (!shard.isDirectory()) continue;
    for (const f of await readdir(path.join(dir, 'ideas', shard.name))) {
      if (f.endsWith('.json')) files.push(path.join(dir, 'ideas', shard.name, f));
    }
  }
  const ideas = new Map();
  await pool(files, 64, async (f) => {
    try {
      const rec = JSON.parse(await readFile(f, 'utf8'));
      if (rec?.id) ideas.set(rec.id, rec);
    } catch {
      console.log(`::warning::[roadmap] Skipping unreadable store file ${path.basename(f)}`);
    }
  });

  return { dir, state: { ...STATE_DEFAULTS, ...state }, ideas, dirty: new Set() };
}

export async function writeIdea(store, rec) {
  const file = ideaFile(store.dir, rec.id);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(rec) + '\n');
}

export async function saveStore(store) {
  await writeFile(path.join(store.dir, 'state.json'), JSON.stringify(store.state, null, 1) + '\n');
  await writeFile(
    path.join(store.dir, 'README.md'),
    '# roadmap-store\n\nMachine-written sync state for the public roadmap. Do not edit by hand.\n'
  );
  await pool([...store.dirty], 32, async (id) => {
    const rec = store.ideas.get(id);
    if (rec) await writeIdea(store, rec);
    else await rm(ideaFile(store.dir, id), { force: true });
  });
  store.dirty.clear();
}
