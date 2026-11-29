// Bundles dom-to-svg into core/vendor/dom-to-svg.js, one file the export's hidden
// Chrome loads into a page to draw it as SVG. Run after updating dom-to-svg:
//   npm run build:vendor
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';

await build({
  stdin: {
    contents: "import { documentToSVG, elementToSVG, inlineResources } from 'dom-to-svg';\nwindow.domToSvg = { documentToSVG, elementToSVG, inlineResources };\n",
    resolveDir: process.cwd(),
  },
  bundle: true, format: 'iife', minify: true, platform: 'browser', target: 'chrome100',
  outfile: 'core/vendor/dom-to-svg.js', logLevel: 'warning',
});
const license = readFileSync('node_modules/dom-to-svg/LICENSE', 'utf8');
const body = readFileSync('core/vendor/dom-to-svg.js', 'utf8');
writeFileSync('core/vendor/dom-to-svg.js', `/*! dom-to-svg 0.12.2 | https://github.com/felixfbecker/dom-to-svg\n${license.trim()}\n*/\n${body}`);
