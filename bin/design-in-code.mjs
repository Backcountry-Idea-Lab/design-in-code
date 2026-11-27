#!/usr/bin/env node
// design-in-code [project folder] [--port 4100]
// Opens a live design canvas of every screen in the project, from its
// design-in-code.config.json.

import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

import { startServer } from '../core/server.mjs';

const args = process.argv.slice(2);
const portAt = args.indexOf('--port');
const port = portAt >= 0 ? Number(args[portAt + 1]) : Number(process.env.PORT ?? 4100);
const folder = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--port') ?? '.';
const root = resolve(folder);
const configPath = join(root, 'design-in-code.config.json');

let config;
try {
  config = JSON.parse(await readFile(configPath, 'utf8'));
} catch (err) {
  console.error(`design-in-code: couldn't read ${configPath}\n  ${err.message}`);
  console.error('  Add a design-in-code.config.json to the project; see the README.');
  process.exit(1);
}
if (!config.url) {
  console.error('design-in-code: the config needs "url", where the app\'s dev server runs.');
  process.exit(1);
}

await startServer({ config, root, port });
console.log(`design-in-code: ${config.name ?? 'project'} → http://localhost:${port}/__dic/`);
console.log(`  showing the app at ${config.url}`);
