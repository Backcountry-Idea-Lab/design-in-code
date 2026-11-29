// The HTML adapter: for sites written as HTML files with CSS in <style> blocks. It edits
// the CSS rule that styles an element (and the same rule on the site's other pages,
// where it's the same), the element's own style attribute, its words, and its place
// among its neighbours. Tokens are the site's CSS variables on :root.
//
// Like the React adapter, it changes only the characters an edit needs.

import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'parse5';
import postcss from 'postcss';

export const name = 'html';

// ── Reading a page ─────────────────────────────────────────────────────────
async function loadPage(root, rel) {
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(path.resolve(root) + path.sep)) throw new Error('outside the project');
  const code = await readFile(abs, 'utf8');
  const doc = parse(code, { sourceCodeLocationInfo: true });
  const styles = [];
  const all = [];
  const visit = node => {
    if (node.tagName) all.push(node);
    if (node.tagName === 'style' && node.childNodes?.[0]?.sourceCodeLocation) {
      const text = node.childNodes[0];
      const start = text.sourceCodeLocation.startOffset;
      try { styles.push({ start, css: postcss.parse(code.slice(start, text.sourceCodeLocation.endOffset)) }); } catch { /* a block it can't read is left alone */ }
    }
    for (const child of node.childNodes || []) visit(child);
    if (node.content) visit(node.content);
  };
  visit(doc);
  return { rel, abs, code, doc, styles, all };
}

const splitSource = source => {
  const m = String(source).match(/^(.*?):(\d+):(\d+)$/);
  if (!m) throw new Error(`not a source location: ${source}`);
  return { file: m[1], line: Number(m[2]), column: Number(m[3]) };
};

function findElement(page, line, column) {
  const el = page.all.find(n => n.sourceCodeLocation?.startTag?.startLine === line && n.sourceCodeLocation.startTag.startCol === column);
  if (!el) throw new Error("can't find this element in the page any more; reload it and select it again");
  return el;
}

// ── CSS rules ──────────────────────────────────────────────────────────────
// Selectors as the browser writes them and as the file does, made comparable
const norm = s => String(s || '').replace(/\s+/g, ' ').replace(/\s*([>+~,])\s*/g, '$1').replace(/'/g, '"').trim();
const kebab = prop => prop.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`);
const camel = prop => prop.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

// Every style rule in the page, with its media condition and its place among rules of
// the same selector and condition
function rulesOf(page) {
  const out = [];
  const seen = new Map();
  for (const block of page.styles) {
    block.css.walkRules(rule => {
      if (rule.parent?.type === 'atrule' && !/^(media|supports|layer|container)$/i.test(rule.parent.name)) return;
      const media = rule.parent?.type === 'atrule' ? norm(rule.parent.params) : '';
      const key = `${media}|${norm(rule.selector)}`;
      const occurrence = seen.get(key) || 0;
      seen.set(key, occurrence + 1);
      out.push({ rule, block, media, selector: rule.selector, key, occurrence });
    });
  }
  return out;
}

const ruleId = r => JSON.stringify({ m: r.media, s: norm(r.selector), o: r.occurrence });
const ruleFrom = (page, id) => {
  const want = JSON.parse(id);
  return rulesOf(page).find(r => r.media === want.m && norm(r.selector) === want.s && r.occurrence === want.o) || null;
};

const declsOf = r => {
  const props = {};
  r.rule.each(node => { if (node.type === 'decl') props[camel(node.prop)] = node.value + (node.important ? ' !important' : ''); });
  return props;
};

// Sets a property in a rule: its value replaced, or a line added after the last one
function setInRule(page, r, prop, value) {
  const base = r.block.start;
  const decls = r.rule.nodes.filter(n => n.type === 'decl');
  const existing = [...decls].reverse().find(d => d.prop === prop);
  if (existing) {
    const start = base + existing.source.start.offset + existing.prop.length + (existing.raws.between || ':').length;
    const raw = existing.raws.value?.raw ?? existing.value;
    return [{ start, end: start + raw.length, text: value }];
  }
  const last = decls[decls.length - 1];
  const ruleText = page.code.slice(base + r.rule.source.start.offset, base + r.rule.source.end.offset);
  if (!last) {
    const open = base + r.rule.source.start.offset + ruleText.indexOf('{') + 1;
    return [{ start: open, end: open, text: ` ${prop}: ${value}; ` }];
  }
  const at = base + last.source.end.offset;
  if (page.code[at - 1] !== ';') return [{ start: at, end: at, text: `; ${prop}: ${value};` }];
  if (ruleText.includes('\n')) {
    const lineStart = page.code.lastIndexOf('\n', base + last.source.start.offset - 1) + 1;
    const indent = page.code.slice(lineStart, base + last.source.start.offset);
    return [{ start: at, end: at, text: `\n${/^\s*$/.test(indent) ? indent : '  '}${prop}: ${value};` }];
  }
  return [{ start: at, end: at, text: ` ${prop}: ${value};` }];
}

// The element's own style attribute: a property replaced or added, or the attribute made
function setInline(page, el, prop, value) {
  const loc = el.sourceCodeLocation;
  const attr = el.attrs.find(a => a.name === 'style');
  if (!attr) {
    let at = loc.startTag.endOffset - 1;
    if (page.code[at - 1] === '/') at -= 1;
    return [{ start: at, end: at, text: ` style="${prop}: ${value}"` }];
  }
  const aloc = loc.attrs.style;
  const raw = page.code.slice(aloc.startOffset, aloc.endOffset);
  const q = raw.match(/=\s*(["']?)/);
  const valueStart = aloc.startOffset + raw.indexOf(q[0]) + q[0].length;
  const valueEnd = q[1] ? aloc.endOffset - 1 : aloc.endOffset;
  const current = page.code.slice(valueStart, valueEnd);
  const parts = current.split(';').map(s => s.trim()).filter(Boolean);
  const at = parts.findIndex(p => p.split(':')[0].trim() === prop);
  if (at >= 0) parts[at] = `${prop}: ${value}`; else parts.push(`${prop}: ${value}`);
  return [{ start: valueStart, end: valueEnd, text: parts.join('; ') }];
}

// ── The site's pages ───────────────────────────────────────────────────────
async function sitePages(root, config) {
  const dir = path.resolve(root, config.serve || '.');
  const out = [];
  const walk = async (d, depth) => {
    if (depth > 3) return;
    let entries = [];
    try { entries = await readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) await walk(full, depth + 1);
      else if (/\.html?$/i.test(e.name)) out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  await walk(dir, 0);
  return out;
}

// ── Tokens: the variables on :root ─────────────────────────────────────────
const isColor = v => /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\(|color\(|transparent$)/i.test(v.trim());
const isLength = v => /^-?\d*\.?\d+(px|rem|em|%|vh|vw|ch)$/.test(v.trim()) || /^0$/.test(v.trim());

export async function tokens(root, config) {
  const pages = await sitePages(root, config);
  const home = pages.find(p => /(^|\/)index\.html?$/.test(p)) || pages[0];
  if (!home) return {};
  const page = await loadPage(root, home);
  const color = {}, space = {};
  for (const r of rulesOf(page)) {
    // The light theme's values: :root outside any media condition
    if (r.media || norm(r.selector) !== ':root') continue;
    r.rule.each(d => {
      if (d.type !== 'decl' || !d.prop.startsWith('--')) return;
      const key = d.prop.slice(2);
      if (isColor(d.value)) color[key] = d.value.trim();
      else if (isLength(d.value)) space[key] = d.value.trim();
    });
  }
  return { format: 'css', file: home, names: { color: '--', space: '--' }, groups: { color, space } };
}

// ── Text: the element's own words ──────────────────────────────────────────
const textParts = el => (el.childNodes || []).filter(n => n.nodeName === '#text' && n.value.trim() && n.sourceCodeLocation);
const escapeText = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ── Inspect ────────────────────────────────────────────────────────────────
// look.rules: the rules the browser matched for the element, in the page's order:
// [{ selector, media, occurrence }]
export async function inspect(root, source, config, look = {}) {
  const { file, line, column } = splitSource(source);
  const page = await loadPage(root, file);
  const el = findElement(page, line, column);
  const all = rulesOf(page);
  const layers = [];
  for (const m of look.rules || []) {
    const r = all.find(x => x.media === norm(m.media) && norm(x.selector) === norm(m.selector) && x.occurrence === m.occurrence);
    if (!r) continue;
    layers.push({ kind: 'local', ref: ruleId(r), label: `${r.selector.replace(/\s+/g, ' ')}${r.media ? ` · ${r.media}` : ''}`, props: declsOf(r), uses: 1 });
  }
  const style = el.attrs.find(a => a.name === 'style');
  const inlineProps = {};
  if (style) for (const p of style.value.split(';')) { const [k, ...v] = p.split(':'); if (k?.trim() && v.length) inlineProps[camel(k.trim())] = v.join(':').trim(); }
  layers.push({ kind: 'inline', ref: 'inline', label: 'this element', props: inlineProps });
  // The rule a change goes to unless the person picks: the last one with a class in it,
  // so a change to a button styles buttons, not every link
  const rules = layers.filter(l => l.kind === 'local');
  const pick = [...rules].reverse().find(l => /\./.test(l.label)) || rules[rules.length - 1];
  return {
    file,
    element: el.tagName,
    layers,
    target: pick ? pick.ref : 'inline',
    targets: [...[...rules].reverse().map(l => ({ ref: l.ref, label: l.label })), { ref: 'inline', label: 'This element only' }],
    pages: (await sitePages(root, config)).length,
    text: textParts(el).map((n, index) => ({
      index, kind: 'html', raw: n.value.replace(/\s+/g, ' ').trim(), editable: true,
      where: `${file.split('/').pop()}:${n.sourceCodeLocation.startLine}`, placeholders: [],
    })),
  };
}

// ── Planning edits ─────────────────────────────────────────────────────────
const valueText = v => ('token' in v ? v.token : 'number' in v ? `${Math.round(Number(v.number) * 100) / 100}px` : String(v.string));

async function planStyle(root, edit, config) {
  const { file, line, column } = splitSource(edit.source);
  const page = await loadPage(root, file);
  const el = findElement(page, line, column);
  const prop = kebab(edit.prop);
  const value = valueText(edit.value);
  if (!edit.target || edit.target === 'inline') {
    return { files: [{ page, patches: setInline(page, el, prop, value) }], where: 'this element', prop, value };
  }
  const r = ruleFrom(page, edit.target);
  if (!r) throw new Error("that rule isn't in the page any more; select the element again");
  const files = [{ page, patches: setInRule(page, r, prop, value) }];
  // The same rule on the site's other pages, where it says the same as here
  if (edit.allPages !== false) {
    const before = [...r.rule.nodes].reverse().find(d => d.type === 'decl' && d.prop === prop)?.value ?? null;
    for (const other of await sitePages(root, config)) {
      if (other === file) continue;
      let o;
      try { o = await loadPage(root, other); } catch { continue; }
      const twin = rulesOf(o).find(x => x.key === r.key && x.occurrence === r.occurrence);
      if (!twin) continue;
      const theirs = [...twin.rule.nodes].reverse().find(d => d.type === 'decl' && d.prop === prop)?.value ?? null;
      if (theirs !== before) continue;
      files.push({ page: o, patches: setInRule(o, twin, prop, value) });
    }
  }
  return { files, where: `${r.selector.replace(/\s+/g, ' ')}${r.media ? ` · ${r.media}` : ''}`, prop, value };
}

async function planText(root, edit) {
  const { file, line, column } = splitSource(edit.source);
  const page = await loadPage(root, file);
  const el = findElement(page, line, column);
  const node = textParts(el)[edit.part ?? 0];
  if (!node) throw new Error("this element's words have changed in the page; select it again");
  const raw = page.code.slice(node.sourceCodeLocation.startOffset, node.sourceCodeLocation.endOffset);
  const lead = raw.match(/^\s*/)[0].length, trail = raw.match(/\s*$/)[0].length;
  const start = node.sourceCodeLocation.startOffset + lead, end = node.sourceCodeLocation.endOffset - trail;
  return {
    files: [{ page, patches: [{ start, end, text: escapeText(String(edit.to)) }] }],
    where: `${file.split('/').pop()}:${node.sourceCodeLocation.startLine}`,
    text: { from: node.value.replace(/\s+/g, ' ').trim(), to: String(edit.to), shared: false },
  };
}

const lineStart = (code, i) => code.lastIndexOf('\n', i - 1) + 1;
const lineEnd = (code, i) => { const n = code.indexOf('\n', i); return n < 0 ? code.length : n; };
const ownLines = (code, s, e) => /^\s*$/.test(code.slice(lineStart(code, s), s)) && /^\s*$/.test(code.slice(e, lineEnd(code, e)));

async function planMove(root, edit) {
  const a = splitSource(edit.source), b = splitSource(edit.target);
  if (a.file !== b.file) throw new Error("these two are on different pages, so they can't swap places");
  const page = await loadPage(root, a.file);
  const ea = findElement(page, a.line, a.column), eb = findElement(page, b.line, b.column);
  if (ea === eb) throw new Error('that is the same element');
  if (ea.parentNode !== eb.parentNode) throw new Error("these aren't side by side in the page, so they can't swap places here");
  const { code } = page;
  const A = ea.sourceCodeLocation, B = eb.sourceCodeLocation;
  const moved = { what: `<${ea.tagName}> (line ${A.startLine})`, to: `<${eb.tagName}> (line ${B.startLine})` };
  const between = (x, y) => x.endOffset <= y.startOffset && /^\s*$/.test(code.slice(x.endOffset, y.startOffset));
  if ((edit.position === 'after' && between(B, A)) || (edit.position === 'before' && between(A, B))) {
    return { files: [{ page, patches: [] }], where: 'order', moved };
  }
  let patches;
  if (ownLines(code, A.startOffset, A.endOffset) && ownLines(code, B.startOffset, B.endOffset)) {
    const from = lineStart(code, A.startOffset), to = Math.min(code.length, lineEnd(code, A.endOffset) + 1);
    const at = edit.position === 'before' ? lineStart(code, B.startOffset) : Math.min(code.length, lineEnd(code, B.endOffset) + 1);
    let block = code.slice(from, to);
    if (!block.endsWith('\n')) block += '\n';
    patches = [{ start: from, end: to, text: '' }, { start: at, end: at, text: block }];
  } else {
    const piece = code.slice(A.startOffset, A.endOffset);
    const at = edit.position === 'before' ? B.startOffset : B.endOffset;
    patches = [{ start: A.startOffset, end: A.endOffset, text: '' }, { start: at, end: at, text: piece }];
  }
  return { files: [{ page, patches }], where: 'order', moved };
}

async function plan(root, edit, config) {
  if (edit.kind === 'style') return planStyle(root, edit, config);
  if (edit.kind === 'text') return planText(root, edit);
  if (edit.kind === 'move') return planMove(root, edit);
  throw new Error(`${edit.kind} edits aren't available for HTML pages`);
}

// ── Patches ────────────────────────────────────────────────────────────────
const overlaps = (p, q) => p.start < q.end && q.start < p.end;
function applyPatches(code, patches) {
  const sorted = [...patches].sort((p, q) => q.start - p.start || q.end - p.end);
  for (let i = 1; i < sorted.length; i++) if (overlaps(sorted[i], sorted[i - 1])) throw new Error('two changes touch the same code');
  let out = code;
  for (const p of sorted) out = out.slice(0, p.start) + p.text + out.slice(p.end);
  return out;
}
function diff(before, after, context = 1) {
  const a = before.split('\n'), b = after.split('\n');
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let ea = a.length - 1, eb = b.length - 1;
  while (ea >= top && eb >= top && a[ea] === b[eb]) { ea--; eb--; }
  const lines = [];
  for (let i = Math.max(0, top - context); i < top; i++) lines.push({ type: 'same', n: i + 1, text: a[i] });
  for (let i = top; i <= ea; i++) lines.push({ type: 'removed', n: i + 1, text: a[i] });
  for (let i = top; i <= eb; i++) lines.push({ type: 'added', n: i + 1, text: b[i] });
  for (let i = ea + 1; i <= Math.min(a.length - 1, ea + context); i++) lines.push({ type: 'same', n: i + 1, text: a[i] });
  return lines.slice(0, 40);
}

const keyOf = (edit, made) =>
  edit.kind === 'style' ? (edit.target && edit.target !== 'inline' ? `${made.files[0].page.rel}|${edit.target}|${edit.prop}` : `${edit.source}|inline|${edit.prop}`)
  : edit.kind === 'text' ? `${edit.source}|text|${edit.part ?? 0}`
  : `${edit.source}|move`;

export async function propose(root, edit, config) {
  const made = await plan(root, edit, config);
  const [first, ...rest] = made.files;
  const after = applyPatches(first.page.code, first.patches);
  const others = rest.map(f => f.page.rel.split('/').pop());
  const summary =
    edit.kind === 'style' ? `${made.where} · ${made.prop}: ${made.value}${others.length ? ` · ${others.length + 1} pages` : ''}`
    : edit.kind === 'text' ? `Text · ${made.where}: “${String(edit.to).slice(0, 60)}”`
    : `Move ${made.moved.what} ${edit.position} ${made.moved.to}`;
  return {
    file: first.page.rel,
    summary,
    diff: diff(first.page.code, after),
    note: others.length ? `Also on ${others.join(', ')}, where this rule is the same.` : undefined,
    key: keyOf(edit, made),
    text: made.text,
    unchanged: after === first.page.code && rest.every(f => !f.patches.length),
  };
}

export async function apply(root, items, config) {
  const results = new Map();
  const byFile = new Map();
  for (const item of items) {
    try {
      const made = await plan(root, item.edit, config);
      const clash = made.files.some(f => byFile.get(f.page.rel)?.patches.some(p => f.patches.some(q => overlaps(p, q))));
      if (clash) { results.set(item.id, { status: 'waiting', reason: 'touches the same code as another change; apply again' }); continue; }
      for (const f of made.files) {
        const group = byFile.get(f.page.rel) ?? { page: f.page, patches: [], ids: new Set() };
        group.patches.push(...f.patches);
        group.ids.add(item.id);
        byFile.set(f.page.rel, group);
      }
    } catch (err) {
      results.set(item.id, { status: 'failed', reason: err.message });
    }
  }
  for (const [rel, group] of byFile) {
    try {
      const now = await readFile(group.page.abs, 'utf8');
      if (now !== group.page.code) throw new Error('the page changed while applying; apply again');
      await writeFile(group.page.abs, applyPatches(group.page.code, group.patches));
      for (const id of group.ids) if (!results.has(id)) results.set(id, { status: 'applied', file: rel });
    } catch (err) {
      for (const id of group.ids) results.set(id, { status: 'failed', reason: err.message });
    }
  }
  return results;
}
