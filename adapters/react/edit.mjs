// The React adapter's code edits: reads what styles an element uses, and turns canvas
// edits into small, exact changes to the source text. It never reformats a file: each
// edit replaces or inserts only the characters it changes.
//
// Edits:
//   { kind: 'style', source, target, prop, value }   set a style property
//       target: 'styles.title' (a local style), or 'inline' (this element only)
//       value:  { number: 16 } | { string: '#fff' } | { token: 'space.gutter' }
//   { kind: 'textStyle', source, from: 'type.title', to: 'type.body' }
//   { kind: 'move', source, target, position: 'before' | 'after' }

import { parse } from '@babel/parser';
import { readFile } from 'node:fs/promises';

import { planText, publicPart, textParts } from './text.mjs';
import path from 'node:path';

// ── Parsing and walking ─────────────────────────────────────────────────────
const SKIP = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments', 'innerComments', 'range']);

export function parseCode(code, file) {
  const ts = /\.(tsx?|mts|cts)$/.test(file);
  return parse(code, { sourceType: 'module', plugins: ts ? ['jsx', 'typescript'] : ['jsx'] });
}

export function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node, parent) === false) return;
  for (const key of Object.keys(node)) {
    if (SKIP.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) value.forEach(child => child && typeof child.type === 'string' && walk(child, visit, node));
    else if (value && typeof value.type === 'string') walk(value, visit, node);
  }
}

export function splitSource(source) {
  const m = String(source).match(/^(.*?):(\d+):(\d+)$/);
  if (!m) throw new Error(`not a source location: ${source}`);
  return { file: m[1], line: Number(m[2]), column: Number(m[3]) };
}

const unwrap = node => {
  while (node && (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression' || node.type === 'ParenthesizedExpression')) node = node.expression;
  return node;
};
const keyName = prop => prop.key && (prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'StringLiteral' ? prop.key.value : null);

// ── One file, read and understood ───────────────────────────────────────────
export async function load(root, relFile) {
  const abs = path.resolve(root, relFile);
  if (!abs.startsWith(path.resolve(root) + path.sep)) throw new Error('outside the project');
  const code = await readFile(abs, 'utf8');
  const ast = parseCode(code, abs);
  const parents = new Map();
  walk(ast.program, (node, parent) => { parents.set(node, parent); });

  // Top-level objects a style can name: const styles = StyleSheet.create({ ... }), or { ... }
  const objects = new Map();
  const imports = new Map(); // local name → { from (absolute, no extension), decl, spec }
  for (const stmt of ast.program.body) {
    const decl = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt;
    if (decl?.type === 'VariableDeclaration') {
      for (const d of decl.declarations) {
        if (d.id.type !== 'Identifier' || !d.init) continue;
        let init = unwrap(d.init);
        if (init.type === 'CallExpression' && init.callee.type === 'MemberExpression' &&
            init.callee.property.name === 'create' && init.arguments[0]?.type === 'ObjectExpression') init = init.arguments[0];
        if (init.type === 'ObjectExpression') objects.set(d.id.name, init);
      }
    }
    if (stmt.type === 'ImportDeclaration' && stmt.source.value.startsWith('.')) {
      const from = path.resolve(path.dirname(abs), stmt.source.value);
      for (const spec of stmt.specifiers) {
        if (spec.type === 'ImportSpecifier') imports.set(spec.local.name, { from, decl: stmt, spec });
      }
    }
  }
  return { root, rel: relFile, abs, code, ast, parents, objects, imports };
}

export function findOpening(ctx, line, column) {
  let found = null;
  walk(ctx.ast.program, node => {
    if (found) return false;
    if (node.type === 'JSXOpeningElement' && node.loc.start.line === line && node.loc.start.column + 1 === column) found = node;
  });
  if (!found) throw new Error("can't find this element in the code any more; reload the screen and select it again");
  return found;
}

export const elementName = n => n.type === 'JSXIdentifier' ? n.name : n.type === 'JSXMemberExpression' ? `${elementName(n.object)}.${n.property.name}` : '?';

// ── Styles: what an element's style prop is made of ────────────────────────
function countUses(ctx, object, key) {
  let n = 0;
  walk(ctx.ast.program, node => {
    if (node.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier' &&
        node.object.name === object && node.property.name === key) n++;
  });
  return n;
}

function objectProps(ctx, obj) {
  const props = {};
  for (const p of obj.properties) {
    if (p.type === 'ObjectProperty' && keyName(p)) props[keyName(p)] = ctx.code.slice(p.value.start, p.value.end);
    else if (p.type === 'SpreadElement') props[`...${ctx.code.slice(p.argument.start, p.argument.end)}`] = '';
  }
  return props;
}

function classify(ctx, node, tokens, conditional = false) {
  node = unwrap(node);
  if (!node) return { kind: 'other', label: '?' };
  if (node.type === 'LogicalExpression' && node.operator === '&&') return classify(ctx, node.right, tokens, true);
  const label = ctx.code.slice(node.start, node.end);
  if (node.type === 'ObjectExpression') return { kind: 'inline', label: 'this element', node, conditional, props: objectProps(ctx, node) };
  if (node.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier') {
    const object = node.object.name, key = node.property.name;
    const local = ctx.objects.get(object);
    if (local) {
      const entry = local.properties.find(p => p.type === 'ObjectProperty' && keyName(p) === key);
      const value = entry && unwrap(entry.value);
      return {
        kind: 'local', label, ref: label, node, conditional, uses: countUses(ctx, object, key),
        entry: value?.type === 'ObjectExpression' ? value : null,
        props: value?.type === 'ObjectExpression' ? objectProps(ctx, value) : {},
      };
    }
    const imported = ctx.imports.get(object);
    if (imported && tokens && sameModule(imported.from, tokens.abs)) {
      const group = Object.entries(tokens.names).find(([, name]) => name === object)?.[0];
      return { kind: 'token', label, ref: label, node, conditional, group, key, props: tokens.groups[group]?.[key] ?? {} };
    }
    return { kind: 'shared', label, ref: label, node, conditional };
  }
  return { kind: 'other', label, node, conditional };
}

function styleOf(ctx, opening, tokens) {
  const attr = opening.attributes.find(a => a.type === 'JSXAttribute' && a.name.name === 'style');
  const expr = attr?.value?.type === 'JSXExpressionContainer' ? unwrap(attr.value.expression) : null;
  const items = !expr ? [] : expr.type === 'ArrayExpression' ? expr.elements.filter(Boolean) : [expr];
  return { attr, expr, layers: items.map(item => classify(ctx, item, tokens)) };
}

const sameModule = (a, b) => a.replace(/\.(tsx?|jsx?|mjs)$/, '') === b.replace(/\.(tsx?|jsx?|mjs)$/, '');

// ── Tokens: the project's design tokens, read from its theme file ──────────
// config.tokens: { file: 'src/lib/theme.ts', space: 'space', color: 'colors', text: 'type', radius: 'radius' }
export async function readTokens(root, config) {
  if (!config?.file) return null;
  const ctx = await load(root, config.file);
  const consts = new Map();
  for (const stmt of ctx.ast.program.body) {
    const decl = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt;
    if (decl?.type !== 'VariableDeclaration') continue;
    for (const d of decl.declarations) if (d.id.type === 'Identifier' && d.init) consts.set(d.id.name, unwrap(d.init));
  }
  const evaluate = (node, depth = 0) => {
    node = unwrap(node);
    if (!node || depth > 8) return undefined;
    switch (node.type) {
      case 'NumericLiteral': return node.value;
      case 'StringLiteral': return node.value;
      case 'UnaryExpression': { const v = evaluate(node.argument, depth + 1); return node.operator === '-' && typeof v === 'number' ? -v : undefined; }
      case 'BinaryExpression': {
        const a = evaluate(node.left, depth + 1), b = evaluate(node.right, depth + 1);
        if (typeof a !== 'number' || typeof b !== 'number') return undefined;
        return { '*': a * b, '/': a / b, '+': a + b, '-': a - b }[node.operator];
      }
      case 'MemberExpression': {
        const obj = consts.get(node.object.name);
        const entry = obj?.type === 'ObjectExpression' && obj.properties.find(p => keyName(p) === node.property.name);
        return entry ? evaluate(entry.value, depth + 1) : undefined;
      }
      case 'ObjectExpression': {
        const out = {};
        for (const p of node.properties) if (p.type === 'ObjectProperty' && keyName(p)) out[keyName(p)] = evaluate(p.value, depth + 1);
        return out;
      }
      default: return undefined;
    }
  };
  const groups = {}, names = {};
  for (const group of ['space', 'color', 'text', 'radius']) {
    const name = config[group];
    if (!name || !consts.has(name)) continue;
    names[group] = name;
    groups[group] = evaluate(consts.get(name)) || {};
  }
  return { file: config.file, abs: ctx.abs, names, groups };
}

// ── Inspect: what the canvas shows for an element ──────────────────────────
export async function inspect(root, source, config, look = {}) {
  const { file, line, column } = splitSource(source);
  const ctx = await load(root, file);
  const tokens = await readTokens(root, config.tokens).catch(() => null);
  const opening = findOpening(ctx, line, column);
  const { layers } = styleOf(ctx, opening, tokens);
  const locals = layers.filter(l => l.kind === 'local' && l.entry);
  return {
    file,
    element: elementName(opening.name),
    layers: layers.map(({ kind, label, ref, uses, props, group, key, conditional }) => ({ kind, label, ref, uses, props, group, key, conditional })),
    // Where a style edit goes unless the person picks: the last local style, else this element
    target: locals.length ? locals[locals.length - 1].ref : 'inline',
    targets: [...locals.map(l => ({ ref: l.ref, uses: l.uses })), { ref: 'inline', uses: 1 }],
    text: (await textParts(root, source, { strings: config.strings, chain: look.chain, text: look.text }).catch(() => [])).map(publicPart),
  };
}

// ── Planning an edit: the exact text changes ───────────────────────────────
const lineStart = (code, i) => code.lastIndexOf('\n', i - 1) + 1;
const lineEnd = (code, i) => { const n = code.indexOf('\n', i); return n < 0 ? code.length : n; };
const indentAt = (code, i) => code.slice(lineStart(code, i), i).match(/^\s*/)[0];
const onOwnLines = (code, node) =>
  /^\s*$/.test(code.slice(lineStart(code, node.start), node.start)) && /^\s*$/.test(code.slice(node.end, lineEnd(code, node.end)));

export function valueText(value) {
  if ('token' in value) return value.token;
  if ('number' in value) return String(Math.round(Number(value.number) * 100) / 100);
  if ('string' in value) return `'${String(value.string).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  throw new Error('no value');
}

// Sets prop in an object literal: replaces its value, or adds it after the last property
function setInObject(ctx, obj, prop, text) {
  const { code } = ctx;
  const existing = obj.properties.find(p => p.type === 'ObjectProperty' && keyName(p) === prop);
  if (existing) return [{ start: existing.value.start, end: existing.value.end, text }];
  if (!obj.properties.length) return [{ start: obj.start, end: obj.end, text: `{ ${prop}: ${text} }` }];
  const last = obj.properties[obj.properties.length - 1];
  const after = code.slice(last.end, obj.end - 1);
  const comma = after.match(/^\s*,/);
  const multiline = code.slice(obj.start, obj.end).includes('\n') && onOwnLines(code, { start: last.start, end: last.end + (comma ? comma[0].length : 0) });
  if (multiline) {
    const indent = indentAt(code, last.start);
    return comma
      ? [{ start: last.end + comma[0].length, end: last.end + comma[0].length, text: `\n${indent}${prop}: ${text},` }]
      : [{ start: last.end, end: last.end, text: `,\n${indent}${prop}: ${text}` }];
  }
  return [{ start: last.end, end: last.end, text: `, ${prop}: ${text}` }];
}

function planStyle(ctx, opening, edit, tokens) {
  const { attr, expr, layers } = styleOf(ctx, opening, tokens);
  const text = valueText(edit.value);
  const needs = 'token' in edit.value ? [edit.value.token.split('.')[0]] : [];
  if (edit.target && edit.target !== 'inline') {
    const layer = layers.find(l => l.kind === 'local' && l.ref === edit.target);
    if (!layer?.entry) throw new Error(`${edit.target} isn't a style this element uses`);
    // React Native for the web lets a plain object (a token like type.title) win over a
    // StyleSheet style, whatever their order; phones follow the order
    const before = layers.slice(0, layers.indexOf(layer)).find(l => l.kind === 'token' && l.props && edit.prop in l.props);
    const note = before
      ? `Phones will show this. The web preview keeps ${before.ref}'s ${edit.prop}, since React Native for the web lets a plain style object win; pick "This element only" to see it on the web too.`
      : undefined;
    return { patches: setInObject(ctx, layer.entry, edit.prop, text), needs, where: edit.target, note };
  }
  // This element only: its own inline style, made if it has none
  if (!attr) {
    const at = opening.name.end;
    return { patches: [{ start: at, end: at, text: ` style={{ ${edit.prop}: ${text} }}` }], needs, where: 'this element' };
  }
  if (expr.type === 'ObjectExpression') return { patches: setInObject(ctx, expr, edit.prop, text), needs, where: 'this element' };
  if (expr.type === 'ArrayExpression') {
    const inline = [...expr.elements].reverse().find(e => e && unwrap(e).type === 'ObjectExpression');
    if (inline) return { patches: setInObject(ctx, unwrap(inline), edit.prop, text), needs, where: 'this element' };
    const at = expr.end - 1;
    return { patches: [{ start: at, end: at, text: `, { ${edit.prop}: ${text} }` }], needs, where: 'this element' };
  }
  return { patches: [{ start: expr.start, end: expr.end, text: `[${ctx.code.slice(expr.start, expr.end)}, { ${edit.prop}: ${text} }]` }], needs, where: 'this element' };
}

function planTextStyle(ctx, opening, edit, tokens) {
  const { layers } = styleOf(ctx, opening, tokens);
  const layer = layers.find(l => l.kind === 'token' && l.ref === edit.from);
  if (!layer) throw new Error(`this element doesn't use ${edit.from}`);
  const [object, key] = edit.to.split('.');
  if (object !== layer.node.object.name) throw new Error(`${edit.to} isn't a ${object} style`);
  if (tokens && !(key in (tokens.groups[layer.group] || {}))) throw new Error(`there's no ${edit.to}`);
  const prop = layer.node.property;
  return { patches: [{ start: prop.start, end: prop.end, text: key }], needs: [], where: edit.from };
}

function planMove(ctx, opening, edit) {
  const { code, parents } = ctx;
  const target = splitSource(edit.target);
  if (target.file !== ctx.rel) throw new Error("these two are made in different files, so they can't swap places in the code");
  const other = findOpening(ctx, target.line, target.column);
  const a = parents.get(opening), b = parents.get(other);
  const parentA = parents.get(a), parentB = parents.get(b);
  if (!parentA || parentA !== parentB || !/^JSX(Element|Fragment)$/.test(parentA.type)) {
    throw new Error("these aren't side by side in the code (one is in a list, a condition or another component), so they can't swap places here");
  }
  if (a === b) throw new Error('that is the same element');
  // Already there: right after B and asked for after, or right before B and asked for before
  const between = (x, y) => /^\s*$/.test(code.slice(x.end, y.start)) && x.end <= y.start;
  if ((edit.position === 'after' && between(b, a)) || (edit.position === 'before' && between(a, b))) {
    return { patches: [], needs: [], where: 'order', moved: describeMove(opening, other) };
  }
  if (onOwnLines(code, a) && onOwnLines(code, b)) {
    const from = lineStart(code, a.start), to = Math.min(code.length, lineEnd(code, a.end) + 1);
    const shift = indentAt(code, b.start).length - indentAt(code, a.start).length;
    let block = code.slice(from, to);
    block = block.split('\n').map(l => (l === '' ? l : shift >= 0 ? ' '.repeat(shift) + l : l.replace(new RegExp(`^ {0,${-shift}}`), ''))).join('\n');
    if (!block.endsWith('\n')) block += '\n';
    const at = edit.position === 'before' ? lineStart(code, b.start) : Math.min(code.length, lineEnd(code, b.end) + 1);
    return { patches: [{ start: from, end: to, text: '' }, { start: at, end: at, text: block }], needs: [], where: 'order', moved: describeMove(opening, other) };
  }
  const piece = code.slice(a.start, a.end);
  const at = edit.position === 'before' ? b.start : b.end;
  return { patches: [{ start: a.start, end: a.end, text: '' }, { start: at, end: at, text: piece }], needs: [], where: 'order', moved: describeMove(opening, other) };
}

const describeMove = (a, b) => ({
  what: `${elementName(a.name)} (line ${a.loc.start.line})`,
  to: `${elementName(b.name)} (line ${b.loc.start.line})`,
});

// The import a token needs, when the file doesn't have it yet
export function planImports(ctx, needs, tokens) {
  const missing = [...new Set(needs)].filter(name => !ctx.imports.has(name) && !ctx.objects.has(name));
  if (!missing.length || !tokens) return [];
  const existing = [...ctx.imports.values()].find(i => sameModule(i.from, tokens.abs))?.decl;
  if (existing) {
    const last = existing.specifiers[existing.specifiers.length - 1];
    return [{ start: last.end, end: last.end, text: missing.map(n => `, ${n}`).join('') }];
  }
  let rel = path.relative(path.dirname(ctx.abs), tokens.abs).replace(/\.(tsx?|jsx?|mjs)$/, '').split(path.sep).join('/');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  const imports = ctx.ast.program.body.filter(s => s.type === 'ImportDeclaration');
  const at = imports.length ? imports[imports.length - 1].end : 0;
  return [{ start: at, end: at, text: `${at ? '\n' : ''}import { ${missing.join(', ')} } from '${rel}';${at ? '' : '\n'}` }];
}

export async function plan(root, edit, config) {
  if (edit.kind === 'text') {
    // The words may live in another file: a strings file, or where a component is used
    const made = await planText(root, edit, { strings: config.strings, chain: edit.chain, text: edit.shown });
    return { ...made, importPatches: [] };
  }
  const { file, line, column } = splitSource(edit.source);
  const ctx = await load(root, file);
  const tokens = await readTokens(root, config.tokens).catch(() => null);
  const opening = findOpening(ctx, line, column);
  const made =
    edit.kind === 'style' ? planStyle(ctx, opening, edit, tokens)
    : edit.kind === 'textStyle' ? planTextStyle(ctx, opening, edit, tokens)
    : edit.kind === 'move' ? planMove(ctx, opening, edit)
    : (() => { throw new Error(`unknown edit ${edit.kind}`); })();
  return { file, ctx, ...made, importPatches: planImports(ctx, made.needs, tokens) };
}

// ── Applying patches to text ───────────────────────────────────────────────
const overlaps = (p, q) => p.start < q.end && q.start < p.end;

export function applyPatches(code, patches) {
  const sorted = [...patches].sort((p, q) => q.start - p.start || q.end - p.end);
  for (let i = 1; i < sorted.length; i++) {
    if (overlaps(sorted[i], sorted[i - 1])) throw new Error('two changes touch the same code');
  }
  let out = code;
  for (const p of sorted) out = out.slice(0, p.start) + p.text + out.slice(p.end);
  return out;
}

export function canJoin(accepted, patches) {
  return !patches.some(p => accepted.some(q => overlaps(p, q)));
}

// A short before-and-after of the lines a change touches
export function diff(before, after, context = 1) {
  const a = before.split('\n'), b = after.split('\n');
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let endA = a.length - 1, endB = b.length - 1;
  while (endA >= top && endB >= top && a[endA] === b[endB]) { endA--; endB--; }
  const from = Math.max(0, top - context);
  const lines = [];
  for (let i = from; i < top; i++) lines.push({ type: 'same', n: i + 1, text: a[i] });
  for (let i = top; i <= endA; i++) lines.push({ type: 'removed', n: i + 1, text: a[i] });
  for (let i = top; i <= endB; i++) lines.push({ type: 'added', n: i + 1, text: b[i] });
  for (let i = endA + 1; i <= Math.min(a.length - 1, endA + context); i++) lines.push({ type: 'same', n: i + 1, text: a[i] });
  return lines.slice(0, 40);
}
