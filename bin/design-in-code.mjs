#!/usr/bin/env node
// design-in-code [project folder] [--port 4100]
// Opens a live design canvas of every screen in the project. Its
// design-in-code.config.json is optional: without one, the canvas finds the screens
// itself (see core/discover.mjs); with one, the config's own keys win.

import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

import { discover } from '../core/discover.mjs';
import { startServer } from '../core/server.mjs';

const args = process.argv.slice(2);
const portAt = args.indexOf('--port');
const port = portAt >= 0 ? Number(args[portAt + 1]) : Number(process.env.PORT ?? 4100);
const folder = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--port') ?? '.';
const root = resolve(folder);
const configPath = join(root, 'design-in-code.config.json');

let own = {};
try {
  own = JSON.parse(await readFile(configPath, 'utf8'));
} catch (err) {
  if (err.code !== 'ENOENT') {
    console.error(`design-in-code: couldn't read ${configPath}\n  ${err.message}`);
    process.exit(1);
  }
}
const found = await discover(root);
// A config that lists its own screens replaces the ones found
const config = { ...found, ...own, discovered: !Object.keys(own).length };
if (own.flows || own.screens) delete config.crawl;

await startServer({ config, root, port });
console.log(`design-in-code: ${config.name ?? 'project'} → http://localhost:${port}/__dic/`);
const what = config.serve ? `the site in ${config.serve}/` : `the app at ${config.url}`;
console.log(`  showing ${what}${Object.keys(own).length ? '' : ' (no config: screens found from the project)'}`);
