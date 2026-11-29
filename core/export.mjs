// Exporting screens as files: each screen opens on its own in a hidden Chrome, steps
// into its state as on the canvas, and is drawn as PNG or JPEG (at 1x to 4x) or SVG.
// SVG is vector: text stays text and boxes stay shapes (dom-to-svg), with the page's
// images and the fonts it uses embedded, so it looks the same wherever it's opened.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const CHROMES = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'],
  win32: [`${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env['PROGRAMFILES(X86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`],
};
const findChrome = () => process.env.CHROME_PATH || (CHROMES[process.platform] || []).find(p => p && existsSync(p));

async function launch() {
  const bin = findChrome();
  if (!bin) throw new Error('exporting needs Chrome (or Chromium, Edge or Brave); set CHROME_PATH to where yours is');
  const profile = mkdtempSync(path.join(tmpdir(), 'dic-export-'));
  const chrome = spawn(bin, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    chrome.stderr.on('data', d => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
    chrome.on('exit', () => reject(new Error('Chrome closed before it started')));
    setTimeout(() => reject(new Error("Chrome didn't start")), 20000);
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = m => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const n = ++id;
    waiting.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params, sessionId }));
  });
  const close = () => { try { ws.close(); } catch { /* gone */ } chrome.kill(); setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch { /* fine */ } }, 500); };
  return { send, close };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Runs in the page: the fonts its text uses, as @font-face rules with the font files
// embedded, read from its own style sheets and from ones on other sites (Google Fonts
// allows this)
const FONTS = `(async () => {
  const used = new Set();
  for (const el of document.querySelectorAll('body *')) {
    if (!el.childNodes.length || ![...el.childNodes].some(n => n.nodeType === 3 && n.nodeValue.trim())) continue;
    for (const f of getComputedStyle(el).fontFamily.split(',')) used.add(f.trim().replace(/^["']|["']$/g, '').toLowerCase());
  }
  const faces = [];
  const fromText = (css, base) => {
    for (const m of css.matchAll(/@font-face\\s*{([^}]*)}/g)) faces.push({ body: m[1], base });
  };
  for (const sheet of document.styleSheets) {
    let rules = null;
    try { rules = sheet.cssRules; } catch { rules = null; }
    if (rules) {
      for (const r of rules) if (r.type === 5) faces.push({ body: r.cssText.replace(/^@font-face\\s*{|}$/g, ''), base: sheet.href || location.href });
    } else if (sheet.href) {
      try { fromText(await (await fetch(sheet.href)).text(), sheet.href); } catch {}
    }
  }
  const out = [];
  for (const { body, base } of faces) {
    const family = (body.match(/font-family:\\s*([^;]+)/) || [])[1]?.trim().replace(/^["']|["']$/g, '');
    if (!family || !used.has(family.toLowerCase())) continue;
    // Only the faces for everyday Latin text: the rest are other alphabets
    const range = (body.match(/unicode-range:\\s*([^;]+)/) || [])[1];
    if (range && !/U\\+0000-00FF|U\\+0-FF|U\\+0020-007F|U\\+0041/i.test(range)) continue;
    let css = body;
    for (const u of [...body.matchAll(/url\\(["']?([^"')]+)["']?\\)/g)].map(m => m[1])) {
      if (u.startsWith('data:')) continue;
      try {
        const blob = await (await fetch(new URL(u, base))).blob();
        const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
        css = css.split(u).join(data);
      } catch {}
    }
    out.push('@font-face {' + css + '}');
  }
  return out.join('\\n');
})()`;

const SVG = `(async () => {
  await document.fonts.ready;
  // The converter splits wrapped text into lines only where text wraps normally. Text
  // set to keep its spaces (React Native for web's) wraps the same way when it has no
  // line breaks or runs of spaces to keep, so it's drawn as normal text for the moment
  const kept = [];
  for (const el of document.querySelectorAll('body *')) {
    const ws = getComputedStyle(el).whiteSpace;
    if (ws !== 'pre-wrap' && ws !== 'break-spaces') continue;
    const text = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue).join('');
    if (/\\n|  /.test(text)) continue;
    kept.push([el, el.style.whiteSpace]);
    el.style.whiteSpace = 'normal';
  }
  const svgDoc = domToSvg.documentToSVG(document);
  for (const [el, was] of kept) el.style.whiteSpace = was;
  const svg = svgDoc.documentElement;
  // The overlay the canvas draws in a page isn't part of it
  for (const n of svg.querySelectorAll('[data-dic-layer]')) n.remove();
  await domToSvg.inlineResources(svg);
  const fonts = await ${FONTS};
  if (fonts) {
    const style = svgDoc.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = fonts;
    svg.insertBefore(style, svg.firstChild);
  }
  return new XMLSerializer().serializeToString(svgDoc);
})()`;

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'screen';

// screens: [{ screen, dev, whole }]; format: png | jpeg | svg; scale: 1–4
export async function exportScreens({ origin, root, config, screens, format, scale = 1 }) {
  if (!['png', 'jpeg', 'svg'].includes(format)) throw new Error('export as png, jpeg or svg');
  const raster = format !== 'svg';
  const factor = raster ? Math.min(4, Math.max(1, Math.round(Number(scale) || 1))) : 1;
  const outDir = path.resolve(root, config.exportDir || 'design-exports');
  if (!outDir.startsWith(path.resolve(root))) throw new Error('exportDir must be inside the project');
  await mkdir(outDir, { recursive: true });
  const vendor = format === 'svg' ? await readFile(path.join(HERE, 'vendor/dom-to-svg.js'), 'utf8') : '';
  const browser = await launch();
  const results = [];
  try {
    for (const { screen, dev, whole } of screens) {
      const name = `${slug(screen.id)}${raster && factor > 1 ? `@${factor}x` : ''}.${format === 'jpeg' ? 'jpg' : format}`;
      try {
        const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
        const page = (m, p) => browser.send(m, p, sessionId);
        await page('Page.enable');
        const metrics = { width: dev.width, height: dev.height, deviceScaleFactor: factor, mobile: dev.width < 768 };
        await page('Emulation.setDeviceMetricsOverride', metrics);
        // Before the page's own code: the screen to step into, and the saved data it needs
        const seed = { screen, config: { serve: config.serve } };
        await page('Page.addScriptToEvaluateOnNewDocument', { source: `
          if (location.origin === ${JSON.stringify(origin)}) {
            window.__dicExport = ${JSON.stringify(seed)};
            try { for (const [k, v] of Object.entries(${JSON.stringify(config.storage || {})})) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch {}
          }` });
        await page('Page.navigate', { url: new URL(screen.path || '/', origin).href });
        let status = '';
        for (let i = 0; i < 120 && status !== 'ready' && !/failed/i.test(status); i++) {
          await sleep(250);
          const r = await page('Runtime.evaluate', { expression: 'window.__dicExportStatus || ""', returnByValue: true }).catch(() => null);
          status = r?.result?.value ?? '';
        }
        if (/failed/i.test(status)) throw new Error(status);
        await page('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => true)', awaitPromise: true });
        await sleep(300);
        // A whole page: the window as tall as it is, so all of it is drawn
        if (whole) {
          const h = await page('Runtime.evaluate', { expression: 'Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)', returnByValue: true });
          const height = Math.min(30000, Math.max(dev.height, Math.ceil(h.result.value || dev.height)));
          await page('Emulation.setDeviceMetricsOverride', { ...metrics, height });
          await sleep(400);
        }
        let data;
        if (raster) {
          const shot = await page('Page.captureScreenshot', { format, ...(format === 'jpeg' ? { quality: 92 } : {}) });
          data = Buffer.from(shot.data, 'base64');
        } else {
          await page('Runtime.evaluate', { expression: vendor });
          const r = await page('Runtime.evaluate', { expression: SVG, awaitPromise: true, returnByValue: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] || 'the page could not be drawn as SVG');
          data = Buffer.from(r.result.value, 'utf8');
        }
        await writeFile(path.join(outDir, name), data);
        await browser.send('Target.closeTarget', { targetId });
        results.push({ id: screen.id, file: path.relative(root, path.join(outDir, name)).split(path.sep).join('/'), bytes: data.length });
      } catch (err) {
        results.push({ id: screen.id, error: err.message });
      }
    }
  } finally {
    browser.close();
  }
  return { dir: path.relative(root, outDir).split(path.sep).join('/'), results };
}
