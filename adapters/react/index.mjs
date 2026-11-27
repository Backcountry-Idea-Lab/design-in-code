// The React adapter as the core sees it: inspect an element, preview an edit as a
// diff, and apply a set of queued edits to the code.

import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { applyPatches, canJoin, diff, inspect as inspectElement, load, parseCode, plan, planImports, readTokens, valueText } from './edit.mjs';

export const name = 'react';

export function inspect(root, source, config, look) {
  return inspectElement(root, source, config, look);
}

export function tokens(root, config) {
  return readTokens(root, config.tokens);
}

const describe = (edit, made) =>
  made.summary ? made.summary
  : edit.kind === 'style' ? `${made.where} · ${edit.prop}: ${valueText(edit.value)}`
  : edit.kind === 'textStyle' ? `Text style ${edit.from} → ${edit.to}`
  : `Move ${made.moved.what} ${edit.position} ${made.moved.to}`;

// A proposed edit, checked against the code as it is now
export async function propose(root, edit, config) {
  const made = await plan(root, edit, config);
  const after = applyPatches(made.ctx.code, [...made.patches, ...made.importPatches]);
  parseCode(after, made.ctx.abs);
  return {
    file: made.file, summary: describe(edit, made), diff: diff(made.ctx.code, after), note: made.note, key: made.key, text: made.text,
    // Back where the code already has it: nothing to change
    unchanged: after === made.ctx.code,
  };
}

// Applies edits in the order given. Each is planned against the code as it stands, so
// every change lands on exactly what you saw; edits that would touch the same characters
// as an earlier one wait for the next apply.
export async function apply(root, edits, config) {
  const tokenInfo = await readTokens(root, config.tokens).catch(() => null);
  const byFile = new Map();
  const results = new Map();
  for (const item of edits) {
    try {
      const made = await plan(root, item.edit, config);
      const group = byFile.get(made.file) ?? { ctx: made.ctx, patches: [], needs: [], ids: [] };
      if (!canJoin(group.patches, made.patches)) {
        results.set(item.id, { status: 'waiting', reason: 'touches the same code as another change; apply again' });
        continue;
      }
      group.patches.push(...made.patches);
      group.needs.push(...made.needs);
      group.ids.push(item.id);
      byFile.set(made.file, group);
    } catch (err) {
      results.set(item.id, { status: 'failed', reason: err.message });
    }
  }
  for (const [file, group] of byFile) {
    try {
      const importPatches = planImports(group.ctx, group.needs, tokenInfo);
      const after = applyPatches(group.ctx.code, [...group.patches, ...importPatches]);
      parseCode(after, group.ctx.abs);
      // The file must be as it was when these were planned
      const now = await load(root, file);
      if (now.code !== group.ctx.code) throw new Error('the file changed while applying; apply again');
      await writeFile(path.resolve(root, file), after);
      group.ids.forEach(id => results.set(id, { status: 'applied', file }));
    } catch (err) {
      group.ids.forEach(id => results.set(id, { status: 'failed', reason: err.message }));
    }
  }
  return results;
}
