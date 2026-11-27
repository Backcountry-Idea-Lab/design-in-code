// The review queue: edits made on the canvas wait here as proposed code changes until
// you apply or discard them. Kept in the project's .design-in-code/queue.json, so it
// survives a restart.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const fileOf = source => String(source).replace(/:\d+:\d+$/, '');

// Two edits with the same key change the same thing: the newer one replaces the older
function keyOf(edit) {
  if (edit.kind === 'style') {
    return edit.target && edit.target !== 'inline'
      ? `${fileOf(edit.source)}|${edit.target}|${edit.prop}`
      : `${edit.source}|inline|${edit.prop}`;
  }
  return `${edit.source}|${edit.kind}`;
}

export async function createQueue({ root, adapter, config }) {
  const store = path.join(root, '.design-in-code', 'queue.json');
  let items = [];
  try { items = JSON.parse(await readFile(store, 'utf8')); } catch { items = []; }

  const save = async () => {
    await mkdir(path.dirname(store), { recursive: true });
    await writeFile(store, JSON.stringify(items, null, 2));
  };

  return {
    list: () => items,

    async propose(edit, meta = {}) {
      const checked = await adapter.propose(root, edit, config);
      const key = checked.key ?? keyOf(edit);
      if (checked.unchanged) {
        const gone = items.find(i => i.key === key);
        items = items.filter(i => i.key !== key);
        await save();
        return { unchanged: true, key, removed: gone?.id ?? null, summary: checked.summary };
      }
      const item = { id: randomUUID(), edit, meta, ...checked, key, createdAt: Date.now() };
      const at = items.findIndex(i => i.key === key);
      if (at >= 0) items[at] = item; else items.push(item);
      await save();
      return item;
    },

    async remove(id) {
      items = id ? items.filter(i => i.id !== id) : [];
      await save();
    },

    async apply(ids) {
      const chosen = ids?.length ? items.filter(i => ids.includes(i.id)) : items;
      const results = await adapter.apply(root, chosen, config);
      const applied = [];
      items = items.filter(item => {
        const r = results.get(item.id);
        if (!r) return true;
        if (r.status === 'applied') { applied.push(item); return false; }
        item.problem = r.reason;
        return true;
      });
      await save();
      return { applied, remaining: items };
    },
  };
}
