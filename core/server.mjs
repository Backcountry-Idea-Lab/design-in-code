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

const HERE = dirname(fileURLToPath(import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};
const CLIENT_TAG = '<script src="/__dic/client.js"></script>';

export function startServer({ config, root, port }) {
  const target = new URL(config.url);

  const serveOwn = async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname.replace(/^\/__dic\/?/, '');
    if (path === 'config') {
      res.writeHead(200, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ...config, root }));
      return;
    }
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
    else proxy(req, res);
  });

  // Live reload and fast refresh run over websockets: pass them straight through
  server.on('upgrade', (req, socket, head) => {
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
