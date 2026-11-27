// Text: where the words an element shows are written, and how to change them.
//
// An element's text can be
//   jsx       written in the JSX itself              <Text>Skip</Text>
//   literal   a string in the code                    <Text>{'Skip'}</Text>
//   string    an entry in the project's strings file  <Text>{t('skip')}</Text>
//   a prop    passed in where a component is used     <TextLink label={t('allMountains')} />
//             (followed back to that use, then read as one of the above)
//   dynamic   anything else, like data                <Text>{forecast.mountain.name}</Text>
//
// config.strings: { file: 'src/lib/strings.ts', functions: ['t', 'raw'], object: 'en' }

import { elementName, findOpening, load, splitSource, walk } from './edit.mjs';

const unwrap = node => {
  while (node && (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression' || node.type === 'ParenthesizedExpression')) node = node.expression;
  return node;
};
const keyName = prop => prop.key && (prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'StringLiteral' ? prop.key.value : null);
export const placeholders = raw => [...String(raw).matchAll(/\{(\w+)\}/g)].map(m => m[0]);
const short = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// The strings file's entry for a key: { ctx, node (the string literal), key }
async function stringEntry(root, strings, key) {
  const ctx = await load(root, strings.file);
  for (const stmt of ctx.ast.program.body) {
    const decl = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt;
    if (decl?.type !== 'VariableDeclaration') continue;
    for (const d of decl.declarations) {
      if (d.id.type !== 'Identifier' || (strings.object && d.id.name !== strings.object)) continue;
      const obj = unwrap(d.init);
      if (obj?.type !== 'ObjectExpression') continue;
      const prop = obj.properties.find(p => p.type === 'ObjectProperty' && keyName(p) === key);
      const value = prop && unwrap(prop.value);
      if (value?.type === 'StringLiteral' || (value?.type === 'TemplateLiteral' && !value.expressions.length)) return { ctx, node: value, key };
    }
  }
  return null;
}

// The component an element is drawn in, and the props it takes by name
function enclosingComponent(ctx, node, propName) {
  for (let p = ctx.parents.get(node); p; p = ctx.parents.get(p)) {
    if (!/Function/.test(p.type)) continue;
    const param = p.params?.[0];
    const takes = param?.type === 'ObjectPattern' &&
      param.properties.some(prop => prop.type === 'ObjectProperty' && keyName(prop) === propName);
    if (!takes) continue;
    if (p.id?.name) return p.id.name;
    const holder = ctx.parents.get(p);
    if (holder?.type === 'VariableDeclarator' && holder.id.type === 'Identifier') return holder.id.name;
  }
  return null;
}

const literalPart = (ctx, node, where) => {
  const raw = node.type === 'TemplateLiteral' ? node.quasis[0].value.cooked : node.value;
  return { kind: 'literal', raw, editable: true, where, ctx, node };
};

async function resolveExpression(root, ctx, expr, opening, look, depth = 0) {
  expr = unwrap(expr);
  if (!expr || expr.type === 'JSXEmptyExpression') return null;
  const here = `${ctx.rel.split('/').pop()}:${expr.loc.start.line}`;
  if (expr.type === 'StringLiteral' || (expr.type === 'TemplateLiteral' && !expr.expressions.length)) return literalPart(ctx, expr, here);

  const { strings } = look;
  if (expr.type === 'CallExpression' && expr.callee.type === 'Identifier' && strings?.file &&
      (strings.functions || ['t']).includes(expr.callee.name) && expr.arguments[0]?.type === 'StringLiteral') {
    const key = expr.arguments[0].value;
    const entry = await stringEntry(root, strings, key);
    if (!entry) return { kind: 'dynamic', raw: ctx.code.slice(expr.start, expr.end), editable: false, why: `there's no "${key}" in ${strings.file}` };
    const raw = entry.node.type === 'TemplateLiteral' ? entry.node.quasis[0].value.cooked : entry.node.value;
    return { kind: 'string', key, raw, editable: true, where: `${strings.file.split('/').pop()} · ${key}`, ctx: entry.ctx, node: entry.node };
  }

  // A prop: find where the component is used, among the elements around it on screen
  if (expr.type === 'Identifier' && depth < 3) {
    const component = enclosingComponent(ctx, opening, expr.name);
    if (component) {
      for (const source of look.chain || []) {
        let outer;
        try {
          const at = splitSource(source);
          const octx = await load(root, at.file);
          outer = { ctx: octx, opening: findOpening(octx, at.line, at.column) };
        } catch { continue; }
        const uses = [];
        walk(outer.ctx.parents.get(outer.opening), node => {
          if (node.type === 'JSXOpeningElement' && elementName(node.name) === component) uses.push(node);
        });
        for (const use of uses) {
          const attr = use.attributes.find(a => a.type === 'JSXAttribute' && a.name.name === expr.name);
          if (!attr?.value) continue;
          const value = attr.value.type === 'StringLiteral' ? attr.value : attr.value.expression;
          const part = value.type === 'StringLiteral'
            ? literalPart(outer.ctx, value, `${outer.ctx.rel.split('/').pop()}:${value.loc.start.line}`)
            : await resolveExpression(root, outer.ctx, value, use, { ...look, chain: look.chain.slice(look.chain.indexOf(source) + 1) }, depth + 1);
          // Several uses inside one parent: the one that reads like what's on screen
          if (part && (uses.length === 1 || !look.text || part.raw === look.text)) return { ...part, via: `${component} ${expr.name}` };
        }
      }
    }
  }
  return {
    kind: 'dynamic', raw: ctx.code.slice(expr.start, expr.end), editable: false,
    why: 'it comes from data or code, not from words written in the code',
  };
}

// Every piece of text an element holds directly, in order
export async function textParts(root, source, look) {
  const { file, line, column } = splitSource(source);
  const ctx = await load(root, file);
  const opening = findOpening(ctx, line, column);
  const element = ctx.parents.get(opening);
  const parts = [];
  for (const child of element.children || []) {
    if (child.type === 'JSXText') {
      if (child.value.trim()) parts.push({ kind: 'jsx', raw: child.value.trim().replace(/\s+/g, ' '), editable: true, where: `${file.split('/').pop()}:${child.loc.start.line}`, ctx, node: child });
    } else if (child.type === 'JSXExpressionContainer') {
      const part = await resolveExpression(root, ctx, child.expression, opening, look);
      if (part) parts.push(part);
    }
  }
  return parts;
}

// What the canvas shows: no code objects
export const publicPart = (p, index) => ({
  index, kind: p.kind, raw: p.raw, editable: p.editable, where: p.where, why: p.why, key: p.key, via: p.via,
  placeholders: placeholders(p.raw),
});

const quoteIn = (text, q) => q + text.replace(/\\/g, '\\\\').replace(new RegExp(q, 'g'), `\\${q}`).replace(/\n/g, '\\n') + q;

export async function planText(root, edit, look) {
  const parts = await textParts(root, edit.source, look);
  const part = parts[edit.part ?? 0];
  if (!part) throw new Error("this element's text has changed in the code; select it again");
  if (!part.editable) throw new Error(`This text can't be edited here: ${part.why}.`);
  const to = String(edit.to);
  const lost = placeholders(part.raw).filter(ph => !to.includes(ph));
  if (lost.length) throw new Error(`Keep ${lost.join(' and ')} in the text: the app fills ${lost.length === 1 ? 'it' : 'them'} in.`);
  const { ctx, node } = part;
  let patch;
  if (part.kind === 'jsx') {
    const lead = node.value.match(/^\s*/)[0].length, trail = node.value.match(/\s*$/)[0].length;
    const text = /[{}<>]/.test(to) ? `{${quoteIn(to, "'")}}` : to;
    patch = { start: node.start + lead, end: node.end - trail, text };
  } else if (node.type === 'TemplateLiteral') {
    patch = { start: node.start, end: node.end, text: '`' + to.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${') + '`' };
  } else {
    patch = { start: node.start, end: node.end, text: quoteIn(to, ctx.code[node.start] === '"' ? '"' : "'") };
  }
  return {
    file: ctx.rel, ctx, patches: [patch], needs: [],
    where: part.where,
    // Two edits to one string are one change, whichever element they came from
    key: part.kind === 'string' ? `strings|${part.key}` : `${ctx.rel}@${node.start}`,
    summary: `Text · ${part.where}: “${short(to)}”`,
    text: { from: part.raw, to, shared: part.kind === 'string' },
  };
}
