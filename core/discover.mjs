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

// ── Plain HTML sites: no dev server, no framework ─────────────────────────
export const DEVICES = {
  desktop: { width: 1280, height: 800 },
  phone: { width: 390, height: 844 },
};

async function htmlFiles(dir, depth = 0, out = []) {
  if (depth > 3) return out;
  let entries = [];
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist' || e.name === 'build') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await htmlFiles(full, depth + 1, out);
    else if (/\.html?$/i.test(e.name)) out.push(full);
  }
  return out;
}

// "who-i-work-with.html" → "Who I work with"
const pageTitle = file => {
  const base = path.basename(file).replace(/\.html?$/i, '');
  if (base === 'index') return 'Home';
  const words = base.replace(/[-_]+/g, ' ').trim().toLowerCase().replace(/\bi\b/g, 'I');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

async function discoverStatic(root) {
  const files = await htmlFiles(root);
  if (!files.length) return null;
  // The folder the site is served from: the one that holds its home page, else the
  // folder all its pages share
  const home = files.find(f => /^index\.html?$/i.test(path.basename(f)));
  let dir = home ? path.dirname(home) : path.dirname(files[0]);
  if (!home) for (const f of files) while (!f.startsWith(dir + path.sep) && dir !== root) dir = path.dirname(dir);
  const pages = files.filter(f => f.startsWith(dir + path.sep)).map(f => path.relative(dir, f).split(path.sep).join('/'));
  // In the order the home page's links name them, the home page first
  let order = [];
  let name = path.basename(root);
  if (home) {
    const html = await readFile(home, 'utf8');
    order = [...html.matchAll(/href="([^"#?:]+\.html?)"/gi)].map(m => m[1].replace(/^\.\//, ''));
    const t = html.match(/<title>([^<]+)<\/title>/i);
    if (t) name = t[1].trim();
  }
  const rank = p => (/^index\.html?$/i.test(p) ? -1 : order.indexOf(p) >= 0 ? order.indexOf(p) : 1000);
  pages.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const screensFor = device => pages.map(p => ({
    id: `${p.replace(/\.html?$/i, '').replace(/[^\w-]+/g, '-')}-${device}`,
    title: pageTitle(p),
    path: '/' + (/^index\.html?$/i.test(p) ? '' : p),
  }));
  return {
    name,
    serve: path.relative(root, dir).split(path.sep).join('/') || '.',
    adapter: 'html',
    // A site's pages show whole: everything a person would scroll to
    fullPage: true,
    flows: [
      { title: 'Desktop', connected: false, device: DEVICES.desktop, screens: screensFor('desktop') },
      { title: 'Phone', connected: false, device: DEVICES.phone, screens: screensFor('phone') },
    ],
    discovered: true,
  };
}

export async function discover(root) {
  let pkg = {};
  try { pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')); } catch { pkg = {}; }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const isApp = ['react', 'react-native', 'next', 'expo', 'vite', 'react-scripts'].some(d => d in deps) || pkg.scripts?.dev || pkg.scripts?.start;
  if (!isApp) {
    const site = await discoverStatic(root);
    if (site) return site;
  }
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
