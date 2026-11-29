// Serving a site that has no dev server: plain HTML and CSS files, from a folder in the
// project. Pages are served with each element labelled with where it's written
// (data-dic="site/index.html:42:5"), so the canvas can map what you select to the code
// without any change to the files. A watch on the folder tells the canvas when a file
// changes, so the screens reload with it.

import { readFile, stat } from 'node:fs/promises';
import { watch } from 'node:fs';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { parse } from 'parse5';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
};
// Elements that draw nothing a person could select
const UNLABELLED = new Set(['html', 'head', 'meta', 'link', 'script', 'style', 'title', 'base', 'template', 'noscript']);

// Adds data-dic="<file>:<line>:<col>" to every element's start tag, by position in the
// file, so nothing else in the page changes
export function label(html, rel) {
  const doc = parse(html, { sourceCodeLocationInfo: true });
  const inserts = [];
  const visit = node => {
    if (node.tagName && node.sourceCodeLocation?.startTag && !UNLABELLED.has(node.tagName)) {
      const tag = node.sourceCodeLocation.startTag;
      let at = tag.endOffset - 1;
      if (html[at - 1] === '/') at -= 1;
      inserts.push({ at, text: ` data-dic="${rel}:${tag.startLine}:${tag.startCol}"` });
    }
    for (const child of node.childNodes || []) visit(child);
    if (node.content) visit(node.content);
  };
  visit(doc);
  inserts.sort((a, b) => b.at - a.at);
  let out = html;
  for (const { at, text } of inserts) out = out.slice(0, at) + text + out.slice(at);
  return out;
}

export function createStatic({ root, dir }) {
  const base = path.resolve(root, dir);
  const changes = new EventEmitter();
  changes.setMaxListeners(200);
  try {
    let timer = null;
    const changed = new Set();
    watch(base, { recursive: true }, (event, name) => {
      if (!name) return;
      changed.add(name.split(path.sep).join('/'));
      clearTimeout(timer);
      timer = setTimeout(() => { changes.emit('change', [...changed]); changed.clear(); }, 120);
    });
  } catch {
    // No watching on this system: pages show changes when reloaded
  }

  async function serve(req, res, inject) {
    let pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    let file = path.join(base, pathname);
    if (!file.startsWith(base)) { res.writeHead(403).end(); return; }
    try {
      const s = await stat(file);
      if (s.isDirectory()) file = path.join(file, 'index.html');
    } catch {
      // An address without its .html: try it with one
      if (!path.extname(file)) file += '.html';
    }
    let body;
    try { body = await readFile(file); } catch {
      res.writeHead(404, { 'content-type': TYPES['.html'] });
      res.end('<!doctype html><meta charset="utf-8"><body style="font:14px system-ui;padding:24px;color:#555">No page here.</body>');
      return;
    }
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    if (type.startsWith('text/html')) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      let html = label(body.toString('utf8'), rel);
      html = html.includes('</head>') ? html.replace('</head>', `${inject}</head>`) : inject + html;
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(html);
      return;
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  }

  return { serve, changes, base };
}
