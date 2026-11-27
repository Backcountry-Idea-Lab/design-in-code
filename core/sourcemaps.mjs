// Turns places in the code a browser runs (a bundle, a dev server's module) back into
// the project's own files, with the source maps the dev server serves. This is how the
// canvas finds where an element was written without any change to the project.

import { realpathSync } from 'node:fs';
import path from 'node:path';
import { SourceMapConsumer } from 'source-map-js';

export function createResolver({ root: given, target }) {
  // Dev servers name files by their real paths; the project may be reached by a link
  let root = given;
  try { root = realpathSync(given); } catch { root = given; }
  const consumers = new Map(); // script URL → Promise<{ consumer } | null>

  // The script as the dev server serves it: the canvas proxies it under its own address
  const upstream = url => {
    const u = new URL(url);
    return new URL(u.pathname + u.search, target).href;
  };

  async function consumerFor(scriptUrl) {
    if (!consumers.has(scriptUrl)) {
      consumers.set(scriptUrl, (async () => {
        const res = await fetch(upstream(scriptUrl));
        if (!res.ok) return null;
        const text = await res.text();
        const found = text.match(/\/\/[#@] sourceMappingURL=(\S+)\s*$/);
        if (!found) return null;
        let map;
        if (found[1].startsWith('data:')) {
          const [, meta, data] = found[1].match(/^data:([^,]*),(.*)$/) || [];
          map = JSON.parse(meta && meta.includes('base64') ? Buffer.from(data, 'base64').toString('utf8') : decodeURIComponent(data));
        } else {
          const mapUrl = new URL(found[1], upstream(scriptUrl));
          const mapRes = await fetch(new URL(mapUrl.pathname + mapUrl.search, target));
          if (!mapRes.ok) return null;
          map = await mapRes.json();
        }
        return { consumer: new SourceMapConsumer(map) };
      })().catch(() => null));
      // A dev server serves few scripts; keep the newest few dozen
      if (consumers.size > 40) consumers.delete(consumers.keys().next().value);
    }
    return consumers.get(scriptUrl);
  }

  // A source as a source map names it, as a path in the project
  function projectPath(source) {
    let s = String(source).replace(/^webpack:\/\/[^/]*\//, '').replace(/^file:\/\//, '').replace(/\?.*$/, '');
    if (!path.isAbsolute(s)) {
      s = path.resolve(root, s);
    } else {
      try { s = realpathSync(s); } catch { /* not on disk: keep it as named */ }
      if (!s.startsWith(root + path.sep) && !/^\/(Users|home|private|var|opt|tmp)\//.test(s) && !/^[A-Za-z]:/.test(s)) {
        // A dev server's own absolute paths (Vite's /src/App.tsx) start at the project's root
        s = path.join(root, s);
      }
    }
    const rel = path.relative(root, s);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join('/');
  }

  // frames: [{ url, line, col }], 1-based as stack traces give them
  return async function resolve(frames) {
    return Promise.all(frames.map(async ({ url, file: known, line, col }) => {
      try {
        // React 18 records the file itself
        if (known) {
          const file = projectPath(known);
          return file ? { file, line, col, dependency: /(^|\/)node_modules\//.test(file) } : null;
        }
        const found = await consumerFor(url);
        if (!found) return null;
        const pos = found.consumer.originalPositionFor({ line, column: Math.max(0, col - 1) });
        if (!pos || !pos.source || pos.line == null) return null;
        const file = projectPath(pos.source);
        if (!file) return null;
        return { file, line: pos.line, col: pos.column + 1, dependency: /(^|\/)node_modules\//.test(file) };
      } catch {
        return null;
      }
    }));
  };
}
