// The design-in-code server: serves the canvas, and proxies the project's own dev
// server on the same origin so the canvas can reach inside every screen's frame.
//
//   /__dic/            the canvas
//   /__dic/config      the project's config, with its root folder
//   /__dic/client.js   the script injected into each page of the app
//   everything else    the project's dev server, HTML pages with the client added

import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { readFile } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createQueue } from './queue.mjs';
import { createResolver } from './sourcemaps.mjs';
import { createStatic } from './static.mjs';
import { exportScreens } from './export.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};
const CLIENT_TAG = '<script src="/__dic/client.js"></script>';

const readBody = req => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

// The code-editing API, when the project's adapter can edit
async function api(req, res, path, { root, config, adapter, queue }) {
  if (!adapter) return json(res, 404, { error: 'This project has no adapter that edits code.' });
  try {
    if (path === 'api/tokens' && req.method === 'GET') return json(res, 200, (await adapter.tokens(root, config)) ?? {});
    if (path === 'api/inspect' && req.method === 'POST') {
      const { source, chain, text, rules } = await readBody(req);
      return json(res, 200, await adapter.inspect(root, source, config, { chain, text, rules }));
    }
    if (path === 'api/queue' && req.method === 'GET') return json(res, 200, queue.list());
    if (path === 'api/queue' && req.method === 'POST') {
      const { edit, meta } = await readBody(req);
      return json(res, 200, await queue.propose(edit, meta));
    }
    if (path.startsWith('api/queue') && req.method === 'DELETE') {
      await queue.remove(path.split('/')[2]);
      return json(res, 200, queue.list());
    }
    if (path === 'api/apply' && req.method === 'POST') {
      const { ids } = await readBody(req);
      return json(res, 200, await queue.apply(ids));
    }
    return json(res, 404, { error: 'Not found' });
  } catch (err) {
    return json(res, 422, { error: err.message });
  }
}

export async function startServer({ config, root, port }) {
  // A site with no dev server is served from its folder; anything else is proxied
  const site = config.serve ? createStatic({ root, dir: config.serve }) : null;
  const target = site ? null : new URL(config.url);
  const adapterName = config.adapter ?? 'react';
  let adapter = null, queue = null;
  if (adapterName && /^[a-z0-9-]+$/.test(adapterName)) {
    try {
      adapter = await import(`../adapters/${adapterName}/index.mjs`);
      queue = await createQueue({ root, adapter, config });
    } catch (err) {
      console.warn(`design-in-code: the ${adapterName} adapter can't edit code here (${err.message}); the canvas still works`);
    }
  }

  const resolve = site ? async frames => frames.map(() => null) : createResolver({ root, target: config.url });

  const serveOwn = async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname.replace(/^\/__dic\/?/, '');
    if (path === 'config') {
      res.writeHead(200, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ...config, root, canEdit: !!adapter }));
      return;
    }
    // Where elements were written, from the dev server's source maps: needs no adapter
    if (path === 'api/resolve' && req.method === 'POST') {
      try {
        const { frames } = await readBody(req);
        return json(res, 200, await resolve((frames || []).slice(0, 2000)));
      } catch (err) {
        return json(res, 422, { error: err.message });
      }
    }
    // Exporting screens as PNG, JPEG or SVG files, into the project
    if (path === 'api/export' && req.method === 'POST') {
      try {
        const { ids, format, scale } = await readBody(req);
        const device = { width: 390, height: 844, ...(config.device || {}) };
        const all = [];
        (config.flows || [{ screens: config.screens || [] }]).forEach((flow, f) => (flow.screens || []).forEach((screen, i) => all.push({
          screen: { ...screen, id: screen.id || `${f}-${i}` },
          dev: { ...device, ...(flow.device || {}), ...(screen.device || {}) },
          whole: screen.fullPage ?? flow.fullPage ?? config.fullPage ?? false,
        })));
        const chosen = all.filter(s => (ids || []).includes(s.screen.id));
        if (!chosen.length) return json(res, 422, { error: 'Select one or more screens to export.' });
        return json(res, 200, await exportScreens({ origin: `http://localhost:${port}`, root, config, screens: chosen, format, scale }));
      } catch (err) {
        return json(res, 422, { error: err.message });
      }
    }
    // An exported file, to open from the canvas
    if (path.startsWith('exports/') && req.method === 'GET') {
      const dir = join(root, config.exportDir || 'design-exports');
      const file = join(dir, decodeURIComponent(path.slice('exports/'.length)));
      if (!file.startsWith(dir)) { res.writeHead(403).end(); return; }
      try {
        const body = await readFile(file);
        const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' }[extname(file)] || 'application/octet-stream';
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
        res.end(body);
      } catch {
        res.writeHead(404).end('Not found');
      }
      return;
    }
    // Live reload for a served site: each change to its files, as it happens
    if (path === 'events') {
      if (!site) { res.writeHead(204).end(); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': connected\n\n');
      const send = files => res.write(`data: ${JSON.stringify(files)}\n\n`);
      site.changes.on('change', send);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { site.changes.off('change', send); clearInterval(ping); });
      return;
    }
    if (path.startsWith('api/')) return api(req, res, path, { root, config, adapter, queue });
    const file = path === '' ? 'canvas/index.html' : path === 'client.js' ? 'client.js' : `canvas/${path}`;
    // Only files under core/ are served
    const full = join(HERE, file);
    if (!full.startsWith(HERE)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(full);
      res.writeHead(200, { 'content-type': TYPES[extname(full)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  };

  const proxy = (req, res) => {
    const headers = { ...req.headers, host: target.host };
    // Pages come back uncompressed so the client can be added to them
    delete headers['accept-encoding'];
    const out = request(
      { hostname: target.hostname, port: target.port || 80, path: req.url, method: req.method, headers },
      upstream => {
        const type = String(upstream.headers['content-type'] ?? '');
        const head = { ...upstream.headers };
        delete head['content-security-policy'];
        delete head['x-frame-options'];
        if (!type.includes('text/html')) {
          res.writeHead(upstream.statusCode ?? 502, head);
          upstream.pipe(res);
          return;
        }
        const chunks = [];
        upstream.on('data', c => chunks.push(c));
        upstream.on('end', () => {
          let html = Buffer.concat(chunks).toString('utf8');
          html = html.includes('</head>') ? html.replace('</head>', `${CLIENT_TAG}</head>`) : CLIENT_TAG + html;
          delete head['content-length'];
          delete head['content-encoding'];
          res.writeHead(upstream.statusCode ?? 200, { ...head, 'cache-control': 'no-store' });
          res.end(html);
        });
      },
    );
    out.on('error', () => {
      res.writeHead(502, { 'content-type': TYPES['.html'] });
      res.end(`<!doctype html><meta charset="utf-8"><body style="font:14px system-ui;padding:24px;color:#555">
        The app isn't answering at ${config.url}. Start its dev server, then reload.</body>`);
    });
    req.pipe(out);
  };

  const server = createServer((req, res) => {
    if (req.url.startsWith('/__dic')) serveOwn(req, res);
    else if (site) site.serve(req, res, CLIENT_TAG);
    else proxy(req, res);
  });

  // Live reload and fast refresh run over websockets: pass them straight through
  server.on('upgrade', (req, socket, head) => {
    if (site) { socket.destroy(); return; }
    const upstream = connect(Number(target.port || 80), target.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = name.toLowerCase() === 'host' ? target.host : req.rawHeaders[i + 1];
        lines.push(`${name}: ${value}`);
      }
      upstream.write(lines.join('\r\n') + '\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
