// What the canvas can tell about a project with no config: its name, how to start it,
// where it runs, and its screens, from file-based routes when it has them. A project's
// design-in-code.config.json, when there is one, says the rest or says otherwise.

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const exists = p => stat(p).then(() => true, () => false);
const CODE = /\.(tsx|ts|jsx|js|mjs)$/;
const titleOf = name => name.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim() || 'Home';

// Every route file under a folder, as URL paths. isRoute picks the files that are
// screens; segments in (parentheses) are groups and don't appear in the URL
async function walk(dir, isRoute, base = []) {
  const out = [];
  let entries = [];
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (/^[_@]/.test(e.name) || e.name === 'api' || e.name === 'components') continue;
      const seg = /^\(.*\)$/.test(e.name) ? [] : [e.name];
      out.push(...(await walk(full, isRoute, [...base, ...seg])));
    } else if (CODE.test(e.name)) {
      const route = isRoute(e.name);
      if (route === null) continue;
      const segs = route === '' ? base : [...base, route];
      // A route that needs a value in its address ([id]) can't be opened without one
      if (segs.some(s => /^\[.*\]$/.test(s))) continue;
      out.push('/' + segs.join('/'));
    }
  }
  return out;
}

async function routes(root, deps) {
  // Expo Router: every file in app/ (or src/app/) but _layout and +special files
  if (deps['expo-router']) {
    const dir = (await exists(path.join(root, 'src/app'))) ? path.join(root, 'src/app') : path.join(root, 'app');
    return walk(dir, name => {
      const base = name.replace(CODE, '');
      if (base.startsWith('_') || base.startsWith('+')) return null;
      return base === 'index' ? '' : base;
    });
  }
  if (deps.next) {
    // The App Router: app/**/page.tsx
    for (const dir of ['src/app', 'app']) {
      if (await exists(path.join(root, dir))) {
        const found = await walk(path.join(root, dir), name => (/^page\./.test(name) ? '' : null));
        if (found.length) return found;
      }
    }
    // The Pages Router: pages/**/*.tsx
    for (const dir of ['src/pages', 'pages']) {
      if (await exists(path.join(root, dir))) {
        return walk(path.join(root, dir), name => {
          const base = name.replace(CODE, '');
          if (base.startsWith('_')) return null;
          return base === 'index' ? '' : base;
        });
      }
    }
  }
  return null; // routes written in code: the canvas follows the app's links instead
}

// One row per top-level part of the address, the home screen's first
export function flowsFor(paths) {
  const groups = new Map();
  for (const p of paths) {
    const first = p.split('/')[1] || '';
    const nested = p.split('/').length > 2;
    const key = nested ? first : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const order = [...groups.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  return order.map(key => ({
    title: key ? titleOf(key) : 'Screens',
    connected: false,
    screens: groups.get(key)
      .sort((a, b) => (a === '/' ? -1 : b === '/' ? 1 : a.localeCompare(b)))
      .map(p => ({ id: p === '/' ? 'home' : p.slice(1).replace(/\//g, '-'), title: p === '/' ? 'Home' : titleOf(p.split('/').pop()), path: p })),
  }));
}

export async function discover(root) {
  let pkg = {};
  try { pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')); } catch { pkg = {}; }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const scripts = pkg.scripts || {};
  const run = name => `npm run ${name}`;

  let url = 'http://localhost:3000', start = scripts.dev ? run('dev') : scripts.start ? run('start') : undefined;
  if (deps.expo) {
    url = 'http://localhost:8081';
    start = 'BROWSER=none npx expo start --web --port 8081';
  } else if (deps.next) {
    url = 'http://localhost:3000';
    start = scripts.dev ? run('dev') : 'npx next dev';
  } else if (deps.vite) {
    url = 'http://localhost:5173';
    start = `BROWSER=none ${scripts.dev ? run('dev') : 'npx vite'} -- --port 5173 --strictPort`;
  } else if (deps['react-scripts']) {
    url = 'http://localhost:3000';
    start = 'BROWSER=none npm start';
  }

  const found = await routes(root, deps);
  return {
    name: pkg.name ? titleOf(pkg.name.replace(/^@[^/]+\//, '')) : path.basename(root),
    url,
    ...(start ? { start } : {}),
    ...(found && found.length ? { flows: flowsFor(found) } : { crawl: true }),
    discovered: true,
  };
}
