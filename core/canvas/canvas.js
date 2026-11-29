// The canvas: every screen of the project, live, laid out as its user flows.
(async function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const canvas = $('canvas'), world = $('world'), details = $('details'), empty = $('empty');

  const FRAME_GAP = 96;     // between screens in a flow
  const FLOW_GAP = 150;     // between flows
  const TITLE_ROOM = 64;    // a flow's title above its screens
  const HEAD = 40;          // a screen's name above its frame
  const MIN_ZOOM = 0.05, MAX_ZOOM = 3;

  const config = await (await fetch('/__dic/config')).json();
  const device = { width: 390, height: 844, ...(config.device || {}) };
  document.title = `${config.name || 'Project'} · Design in code`;
  $('project').textContent = config.name || 'Design in code';

  // ── Saved per viewer ──────────────────────────────────────────────────────
  const KEY = `dic:${config.name || config.url}`;
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ view, mode })); } catch { /* private window */ } };

  let view = saved.view || null; // { x, y, zoom }
  let mode = saved.mode || 'select';
  let selection = null;
  let queue = [];      // edits waiting for review
  let tokens = null;   // the project's design tokens, when its adapter reads them
  let tab = 'inspect'; // the inspector's tab: inspect or changes

  // ── Seed the app's storage before any screen loads ────────────────────────
  for (const [key, value] of Object.entries(config.storage || {})) {
    try { localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value)); } catch { /* ignore */ }
  }

  // ── No routes to read: follow the app's links from its home screen ────────
  const titleOf = name => name.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim() || 'Home';
  async function findScreens() {
    $('project').textContent = `${config.name || 'Project'} · finding screens…`;
    const scout = document.createElement('iframe');
    scout.setAttribute('aria-hidden', 'true');
    scout.style.cssText = `position:absolute;left:-20000px;top:0;width:${device.width}px;height:${device.height}px;border:0;`;
    document.body.appendChild(scout);
    const seen = new Set(['/']);
    const queue = ['/'];
    const found = [];
    while (queue.length && found.length < 30) {
      const at = queue.shift();
      found.push(at);
      await new Promise(done => { scout.onload = done; scout.src = at; setTimeout(done, 15000); });
      // Let the app draw: until its text stops changing
      let last = '', same = 0;
      for (let i = 0; i < 40 && same < 3; i++) {
        await new Promise(r => setTimeout(r, 250));
        const now = scout.contentDocument?.body?.innerText.length ?? 0;
        same = now && now === last ? same + 1 : 0;
        last = now;
      }
      for (const a of scout.contentDocument?.querySelectorAll('a[href]') ?? []) {
        let u;
        try { u = new URL(a.getAttribute('href'), location.origin + at); } catch { continue; }
        if (u.origin !== location.origin || u.pathname.startsWith('/__dic')) continue;
        const key = u.pathname + u.search;
        if (!seen.has(key)) { seen.add(key); queue.push(key); }
      }
    }
    scout.remove();
    $('project').textContent = config.name || 'Design in code';
    const groups = new Map();
    for (const p of found) {
      const parts = p.split('?')[0].split('/').filter(Boolean);
      const key = parts.length > 1 ? parts[0] : '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    return [...groups.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b))).map(key => ({
      title: key ? titleOf(key) : 'Screens',
      connected: false,
      screens: groups.get(key).map(p => ({
        id: p === '/' ? 'home' : p.replace(/^\//, '').replace(/[^\w-]+/g, '-'),
        title: p === '/' ? 'Home' : titleOf(p.split('?')[0].split('/').filter(Boolean).pop() || 'Home'),
        path: p,
      })),
    }));
  }
  if (config.crawl && !config.flows) config.flows = await findScreens();

  // ── Lay out the flows ─────────────────────────────────────────────────────
  const screens = new Map(); // id → { screen, flow, el, iframe, x, y }
  const flows = config.flows || [{ title: 'Screens', screens: config.screens || [] }];
  const arrows = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  arrows.classList.add('arrows');
  arrows.innerHTML = '<defs><marker id="head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1l8 4-8 4" fill="none" stroke="currentColor" stroke-width="1.5"/></marker></defs>';
  world.appendChild(arrows);

  // Rows and their frames. Where things sit comes from relayout(), which runs again
  // whenever a whole-page frame learns how tall its page is
  const rows = [];
  let width = 0, height = 0;
  flows.forEach((flow, f) => {
    const title = document.createElement('div');
    title.className = 'flow-title';
    title.style.left = '0px';
    title.textContent = flow.title || `Flow ${f + 1}`;
    if (flow.description) {
      const small = document.createElement('small');
      small.textContent = flow.description;
      title.appendChild(small);
    }
    world.appendChild(title);
    const row = { flow, title, items: [] };
    // Each screen's frame is its own size: a flow's device, or the screen's own
    let x = 0;
    (flow.screens || []).forEach((screen, i) => {
      const dev = { ...device, ...(flow.device || {}), ...(screen.device || {}) };
      const id = screen.id || `${f}-${i}`;
      if (screens.has(id)) console.warn(`design-in-code: two screens share the id "${id}"`);
      // A whole-page frame is as tall as its page, so nothing is hidden below the fold
      const whole = screen.fullPage ?? flow.fullPage ?? config.fullPage ?? false;
      const item = { screen: { ...screen, id }, flow, x, y: 0, dev, whole, h: dev.height, grows: 0 };
      screens.set(id, item);
      row.items.push(item);
      x += dev.width + FRAME_GAP;
    });
    width = Math.max(width, x - FRAME_GAP);
    rows.push(row);
  });
  function relayout() {
    let y = 0;
    const paths = [];
    for (const row of rows) {
      row.title.style.top = `${y}px`;
      const top = y + TITLE_ROOM;
      let tallest = 0;
      row.items.forEach((item, i) => {
        item.y = top;
        if (item.el) {
          item.el.style.top = `${top}px`;
          item.el.querySelector('.frame-body').style.height = `${item.h}px`;
          item.iframe.height = String(item.h);
          item.iframe.style.height = `${item.h}px`;
        }
        if (i > 0 && row.flow.connected !== false) {
          const ax = item.x - FRAME_GAP + 14, bx = item.x - 14, ay = top + HEAD + Math.min(item.dev.height, 844) / 2;
          paths.push(`<path d="M${ax} ${ay}H${bx}" marker-end="url(#head)"/>`);
        }
        tallest = Math.max(tallest, item.h);
      });
      y = top + HEAD + tallest + FLOW_GAP;
    }
    height = Math.max(0, y - FLOW_GAP);
    arrows.setAttribute('width', width);
    arrows.setAttribute('height', height);
    arrows.querySelectorAll('path[marker-end]').forEach(p => p.remove());
    arrows.insertAdjacentHTML('beforeend', paths.join(''));
    world.style.width = `${width}px`;
    world.style.height = `${height}px`;
  }
  let relayoutTimer = null;
  const relayoutSoon = () => { clearTimeout(relayoutTimer); relayoutTimer = setTimeout(relayout, 60); };

  const RELOAD = '<svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/></svg>';
  const OPEN = '<svg viewBox="0 0 16 16"><path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5"/></svg>';
  for (const item of screens.values()) {
    const { screen } = item;
    const el = document.createElement('section');
    el.className = 'frame';
    el.style.left = `${item.x}px`;
    el.style.top = `${item.y}px`;
    el.style.width = `${item.dev.width}px`;
    el.innerHTML = `
      <div class="frame-head">
        <span class="status loading" title="Loading"></span>
        <span class="frame-name"></span>
        <span class="frame-state"></span>
        <span class="spacer"></span>
        <a class="icon" target="_blank" rel="noopener" title="Open this screen on its own" aria-label="Open on its own">${OPEN}</a>
        <button class="icon reload" title="Reload this screen" aria-label="Reload this screen">${RELOAD}</button>
      </div>
      <div class="frame-body${item.dev.width > 700 ? ' wide' : ''}" style="width:${item.dev.width}px;height:${item.h}px">
        <iframe width="${item.dev.width}" height="${item.h}" title=""${item.whole ? ' scrolling="no"' : ''}></iframe>
        <div class="frame-note"></div>
      </div>`;
    el.querySelector('.frame-name').textContent = screen.title || screen.id;
    el.querySelector('.frame-state').textContent = screen.state || '';
    el.querySelector('a.icon').href = screen.path || '/';
    const iframe = el.querySelector('iframe');
    iframe.title = `${screen.title || screen.id}${screen.state ? `, ${screen.state}` : ''}`;
    iframe.dataset.frameId = screen.id;
    el.querySelector('.reload').addEventListener('click', () => load(item));
    // A screen's name picks it, for exporting; ⇧-click adds or takes it away
    el.querySelector('.frame-head').addEventListener('click', e => {
      if (e.target.closest('a, button')) return;
      pickScreen(item.screen.id, e.shiftKey || e.metaKey);
    });
    world.appendChild(el);
    Object.assign(item, { el, iframe });
  }
  relayout();

  // Screens load a few at a time so the dev server isn't asked for everything at once
  const load = item => {
    item.grows = 0;
    setStatus(item.screen.id, 'loading');
    item.iframe.src = 'about:blank';
    // A timer, not a frame callback: a background tab draws no frames
    setTimeout(() => { item.iframe.src = item.screen.path || '/'; }, 0);
  };
  const toLoad = [...screens.values()];
  const loadNext = () => {
    const next = toLoad.shift();
    if (next) { load(next); setTimeout(loadNext, 350); }
  };
  loadNext();

  // ── The bridge each frame's client talks to ──────────────────────────────
  function setStatus(id, status) {
    const item = screens.get(id);
    if (!item?.el) return;
    const dot = item.el.querySelector('.status');
    const failed = status !== 'ready' && status !== 'loading';
    dot.className = `status ${failed ? 'failed' : status}`;
    dot.title = failed ? status : status === 'ready' ? 'Live' : 'Loading';
    item.el.classList.toggle('failed', failed);
    item.el.querySelector('.frame-note').textContent = failed ? status : '';
    if (status === 'ready' && selection) {
      // A screen that reloads keeps showing where the selection appears
      try { item.iframe.contentWindow.__dicClient?.highlight(selection.source); } catch { /* not ours */ }
    }
    // …and every change waiting in the queue
    if (status === 'ready') for (const change of queue) previewIn(item, change);
  }
  const clientOf = item => { try { return item.iframe.contentWindow.__dicClient || null; } catch { return null; } };

  window.__dic = {
    get mode() { return mode; },
    config,
    // A whole-page frame's page is this tall: the frame grows (or shrinks) to it. A page
    // that keeps growing as its frame does (sized to the screen's height) stops after a
    // few rounds, at the height it had
    height(id, h) {
      const item = screens.get(id);
      if (!item?.whole) return;
      const next = Math.max(item.dev.height, Math.min(Math.ceil(h), 30000));
      if (Math.abs(next - item.h) < 2) return;
      if (next > item.h && ++item.grows > 3) return;
      item.h = next;
      relayoutSoon();
    },
    isWhole: id => !!screens.get(id)?.whole,
    // Scrolling over a whole-page frame pans the canvas: the frame has nothing to scroll
    panFromFrame(dx, dy) {
      view = { ...view, x: view.x - dx, y: view.y - dy };
      apply();
    },
    screen: id => screens.get(id)?.screen,
    status: setStatus,
    select: info => select(info),
    zoomFromFrame(id, cx, cy, deltaY) {
      const r = screens.get(id).iframe.getBoundingClientRect();
      const c = canvas.getBoundingClientRect();
      const scale = r.width / screens.get(id).dev.width;
      zoomAt(r.left - c.left + cx * scale, r.top - c.top + cy * scale, Math.exp(-deltaY * 0.01));
    },
    key: (key, e) => onKey(key, e),
    // Double-click: edit the words in place when there's one piece of text to edit
    async editText(info) {
      select(info);
      let data;
      try { data = await inspectFor(info); } catch (err) { toast(err.message, 4200); return; }
      const editable = data.text.filter(p => p.editable);
      if (!data.text.length) { toast('Double-click the words themselves to edit them.', 3200); return; }
      if (!editable.length) { toast(`This text can't be edited here: ${data.text[0].why}.`, 4200); return; }
      if (editable.length > 1) { document.querySelector('.text-field')?.focus(); return; }
      const part = editable[0];
      const now = pendingText(info, part) ?? part.raw;
      const value = await clientOf(screens.get(info.frameId))?.openTextEditor(now);
      if (value == null || value === now) return;
      proposeText(info, part, value);
    },
    // Tries each way of naming the drop spot until the code allows one
    async move({ frameId, source, spots }) {
      const meta = { screen: screenName(screens.get(frameId)) };
      let last = null;
      for (const { target, position } of spots) {
        if (target === source) continue;
        try {
          const change = await propose({ kind: 'move', source, target, position }, meta, { quiet: true });
          if (!change) toast('Back to how it is in the code');
          return change;
        }
        catch (err) { last = err; }
      }
      if (last) toast(last.message, 4200);
      return null;
    },
  };

  // A served site's files changed: every screen reloads (one connection for them all,
  // since a browser keeps only a few open to one address)
  if (config.serve && window.EventSource) {
    const events = new EventSource('/__dic/events');
    events.onmessage = () => {
      for (const item of screens.values()) {
        try { item.iframe.contentWindow.location.reload(); } catch { load(item); }
      }
    };
  }

  // ── View: pan and zoom ────────────────────────────────────────────────────
  const apply = () => {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
    const dots = 24 * view.zoom;
    canvas.style.backgroundSize = `${dots}px ${dots}px`;
    canvas.style.backgroundPosition = `${view.x}px ${view.y}px`;
    $('zoomLevel').textContent = `${Math.round(view.zoom * 100)}%`;
    save();
  };
  const fit = () => {
    const c = canvas.getBoundingClientRect();
    const pad = 64;
    const zoom = Math.min((c.width - pad * 2) / width, (c.height - pad * 2) / height, 1);
    view = { zoom, x: (c.width - width * zoom) / 2, y: pad };
    apply();
  };
  const zoomAt = (cx, cy, factor) => {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor));
    view = { zoom, x: cx - ((cx - view.x) * zoom) / view.zoom, y: cy - ((cy - view.y) * zoom) / view.zoom };
    apply();
  };
  const zoomCenter = factor => {
    const c = canvas.getBoundingClientRect();
    zoomAt(c.width / 2, c.height / 2, factor);
  };
  if (view) apply(); else fit();
  // A field focused inside a screen makes the browser scroll the canvas to show it; the
  // canvas moves only by its own pan and zoom
  canvas.addEventListener('scroll', () => { canvas.scrollLeft = 0; canvas.scrollTop = 0; });

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const c = canvas.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoomAt(e.clientX - c.left, e.clientY - c.top, Math.exp(-e.deltaY * 0.01));
    else { view = { ...view, x: view.x - e.deltaX, y: view.y - e.deltaY }; apply(); }
  }, { passive: false });

  // Drag the background, or hold space and drag anywhere, to pan
  let spaceHeld = false;
  canvas.addEventListener('pointerdown', e => {
    const onBackground = e.target === canvas || e.target === world || e.target.id === 'shield' || e.target.classList.contains('flow-title');
    if (!onBackground && !spaceHeld && e.button !== 1) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('panning');
    let last = { x: e.clientX, y: e.clientY }, moved = false;
    const move = m => {
      view = { ...view, x: view.x + m.clientX - last.x, y: view.y + m.clientY - last.y };
      moved = moved || Math.abs(m.clientX - e.clientX) + Math.abs(m.clientY - e.clientY) > 3;
      last = { x: m.clientX, y: m.clientY };
      apply();
    };
    const up = () => {
      canvas.classList.remove('panning');
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      // A click on the background clears the selection
      if (!moved && onBackground && !spaceHeld) select(null);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
  });

  $('zoomIn').addEventListener('click', () => zoomCenter(1.25));
  $('zoomOut').addEventListener('click', () => zoomCenter(0.8));
  $('zoomLevel').addEventListener('click', () => zoomCenter(1 / view.zoom));
  $('fit').addEventListener('click', fit);
  $('reloadAll').addEventListener('click', () => { toLoad.push(...screens.values()); loadNext(); });

  // ── Modes ─────────────────────────────────────────────────────────────────
  const setMode = next => {
    mode = next;
    document.querySelectorAll('.mode').forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === mode)));
    for (const item of screens.values()) clientOf(item)?.setMode(mode);
    save();
  };
  document.querySelectorAll('.mode').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  setMode(mode);

  function onKey(key, e) {
    if ((e.metaKey || e.ctrlKey) && (key === 'a' || key === 'A')) { pickAll(); return true; }
    if (key.startsWith('Arrow') && selection && mode === 'select' && config.canEdit) {
      const step = e.shiftKey ? 10 : 1;
      const forward = key === 'ArrowDown' || key === 'ArrowRight';
      if (e.altKey) moveByKey(forward);
      else nudgeBy(key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0, key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0);
      return true;
    }
    if (e.metaKey || e.ctrlKey) {
      if (key === '=' || key === '+') { zoomCenter(1.25); return true; }
      if (key === '-') { zoomCenter(0.8); return true; }
      if (key === '0') { zoomCenter(1 / view.zoom); return true; }
      return false;
    }
    if (key === 'v' || key === 'V') { setMode('select'); return true; }
    if (key === 'i' || key === 'I') { setMode('interact'); return true; }
    if (key === '!' && e.shiftKey) { fit(); return true; }
    if (key === 'Escape') { select(null); pickScreen(null); return true; }
    return false;
  }
  window.addEventListener('keydown', e => {
    if (e.target.closest && e.target.closest('input,textarea,select')) return;
    if (e.code === 'Space' && !spaceHeld) { spaceHeld = true; canvas.classList.add('space'); e.preventDefault(); return; }
    if (onKey(e.key, e)) e.preventDefault();
  });
  window.addEventListener('keyup', e => {
    if (e.code === 'Space') { spaceHeld = false; canvas.classList.remove('space'); }
  });

  // ── Selection and the inspector ───────────────────────────────────────────
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const splitSource = src => {
    const m = String(src).match(/^(.*?):(\d+)(?::(\d+))?$/);
    return m ? { file: m[1], line: m[2], col: m[3] } : { file: String(src) };
  };
  const toast = (text, ms = 2000) => {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), ms);
  };

  function select(info) {
    if (info && picked.size) { picked.clear(); markPicked(); }
    if (nudge && (!info || info.source !== nudge.s.source)) flushNudge();
    selection = info;
    if (info && tab !== 'inspect') setTab('inspect');
    for (const item of screens.values()) {
      item.el.classList.toggle('is-selected', !!info && item.screen.id === info.frameId);
      const client = clientOf(item);
      if (!client) continue;
      if (!info || item.screen.id !== info.frameId) client.clearSelection();
      item.uses = client.highlight(info ? info.source : null);
    }
    render();
  }

  function render() {
    if (tab === 'changes') { details.hidden = true; empty.hidden = true; return; }
    if (picked.size) { renderExport(); return; }
    if (!selection) { details.hidden = true; empty.hidden = false; return; }
    const s = selection;
    const { file, line } = splitSource(s.source);
    const where = [...screens.values()].filter(item => item.uses > 0);
    const total = where.reduce((n, item) => n + item.uses, 0);
    const name = item => `${item.screen.title || item.screen.id}${item.screen.state ? ` · ${item.screen.state}` : ''}`;
    const st = s.styles || {};
    const colorRow = (label, value) => value && value !== 'rgba(0, 0, 0, 0)'
      ? `<dt>${label}</dt><dd><span class="swatch" style="background:${esc(value)}"></span>${esc(value)}</dd>` : '';
    const row = (label, value) => value && value !== 'normal' && value !== '0px' ? `<dt>${label}</dt><dd>${esc(value)}</dd>` : '';
    details.innerHTML = `
      <div class="section">
        <h3>Made by</h3>
        <div class="source">
          <div class="source-path">${esc(file)}${line ? `<b>:${esc(line)}</b>` : ''}</div>
          <button class="copy" id="copy">Copy</button>
        </div>
        <div class="uses">
          <strong>${total}</strong> ${total === 1 ? 'element' : 'elements'} from this line, on
          <strong>${where.length}</strong> ${where.length === 1 ? 'screen' : 'screens'}
          ${where.length > 1 ? `<ul>${where.map(item => `<li>${esc(name(item))}${item.uses > 1 ? ` (${item.uses})` : ''}</li>`).join('')}</ul>` : ''}
        </div>
      </div>
      <div id="edit"></div>
      ${s.text ? (config.canEdit ? '<div id="textEdit"></div>' : `<div class="section"><h3>Text</h3><p class="quote">${esc(s.text)}</p></div>`) : ''}
      ${s.chain.length ? `<div class="section"><h3>Inside</h3><ul class="chain">${s.chain.map((src, i) =>
        `<li><button data-src="${esc(src)}"><span class="depth">${'›'.repeat(Math.min(i + 1, 4))}</span>${esc(src.split('/').pop())}</button></li>`).join('')}</ul>
        <p class="hint">⌥-click on a screen also selects the parent.</p></div>` : ''}
      <div class="section">
        <h3>Element</h3>
        <dl class="rows">
          <dt>Size</dt><dd>${s.rect.width} × ${s.rect.height}</dd>
          ${row('Element', s.role ? `${s.tag} · ${s.role}` : s.tag)}
          ${row('Font', st.fontFamily && s.text ? `${st.fontFamily} ${st.fontWeight}` : '')}
          ${row('Size · line', s.text ? `${st.fontSize} / ${st.lineHeight}` : '')}
          ${colorRow('Text color', s.text ? st.color : '')}
          ${colorRow('Background', st.backgroundColor)}
          ${row('Padding', st.padding)}
          ${row('Margin', st.margin)}
          ${row('Gap', st.gap)}
          ${row('Radius', st.borderRadius)}
          ${row('Direction', st.flexDirection)}
          ${row('Align', st.alignItems)}
          ${row('Justify', st.justifyContent)}
        </dl>
      </div>`;
    details.hidden = false;
    empty.hidden = true;
    $('copy').addEventListener('click', async () => {
      const text = `${config.root ? config.root.replace(/\/$/, '') + '/' : ''}${file}${line ? `:${line}` : ''}`;
      try { await navigator.clipboard.writeText(text); toast('Copied the file and line'); } catch { toast(text); }
    });
    details.querySelectorAll('.chain button').forEach(b => b.addEventListener('click', () => {
      const item = screens.get(s.frameId);
      const info = clientOf(item)?.selectSource(b.dataset.src);
      if (info) select(info);
    }));
    if (config.canEdit) renderEdit(s);
  }

  // ── Export: picked screens as PNG, JPEG or SVG files ──────────────────────
  const picked = new Set();
  const EXPORT_KEY = 'dic:export';
  const exportPrefs = (() => { try { return { format: 'png', scale: 2, ...JSON.parse(localStorage.getItem(EXPORT_KEY) || '{}') }; } catch { return { format: 'png', scale: 2 }; } })();
  let exported = null; // the last export's files
  function markPicked() {
    for (const item of screens.values()) item.el.classList.toggle('is-picked', picked.has(item.screen.id));
  }
  function pickScreen(id, add = false) {
    if (!id) { if (!picked.size) return; picked.clear(); }
    else if (add) { picked.has(id) ? picked.delete(id) : picked.add(id); }
    else { picked.clear(); picked.add(id); }
    exported = null;
    if (picked.size && selection) select(null);
    if (picked.size && tab !== 'inspect') setTab('inspect');
    markPicked();
    render();
  }
  function pickAll() {
    for (const id of screens.keys()) picked.add(id);
    exported = null;
    if (selection) select(null);
    markPicked();
    render();
  }
  function renderExport() {
    const items = [...picked].map(id => screens.get(id)).filter(Boolean);
    // The same page in two rows (desktop and phone) is named with its row
    const named = item => {
      const base = screenName(item);
      const twins = [...screens.values()].filter(o => screenName(o) === base).length > 1;
      return twins && item.flow.title ? `${base} (${item.flow.title})` : base;
    };
    const raster = exportPrefs.format !== 'svg';
    const first = items[0];
    const tall = first ? Math.round(first.h) : 0;
    const size = first ? `${first.dev.width * (raster ? exportPrefs.scale : 1)} × ${(first.whole ? tall : first.dev.height) * (raster ? exportPrefs.scale : 1)} px` : '';
    const seg = (name, value, label) => `<button class="seg${exportPrefs[name] === value ? ' on' : ''}" data-${name}="${value}">${label}</button>`;
    details.innerHTML = `
      <div class="section">
        <h3>Export</h3>
        <p class="export-what"><strong>${items.length}</strong> ${items.length === 1 ? 'screen' : 'screens'}: ${esc(items.slice(0, 4).map(named).join(', '))}${items.length > 4 ? `, and ${items.length - 4} more` : ''}</p>
        <div class="field-label">Format</div>
        <div class="segs">${seg('format', 'png', 'PNG')}${seg('format', 'jpeg', 'JPEG')}${seg('format', 'svg', 'SVG')}</div>
        ${raster ? `<div class="field-label">Size</div>
        <div class="segs">${[1, 2, 3, 4].map(n => seg('scale', n, `${n}x`)).join('')}</div>` : '<p class="hint">Vector: text stays text and shapes stay shapes, with the page\'s fonts and images in the file.</p>'}
        ${first ? `<p class="hint">${esc(named(first))}: ${size}${items.length > 1 ? ', the others to their own sizes' : ''}</p>` : ''}
        <button class="primary export-go" id="exportGo">Export ${items.length === 1 ? 'screen' : `${items.length} screens`}</button>
        <p class="hint">Saved in your project's <code>${esc(config.exportDir || 'design-exports')}/</code> folder, named by screen${raster ? ' and size' : ''}.</p>
      </div>
      ${exported ? `<div class="section"><h3>Exported</h3><ul class="exported">${exported.results.map(r => r.error
        ? `<li class="failed">${esc(r.id)}: ${esc(r.error)}</li>`
        : `<li><a href="/__dic/exports/${encodeURIComponent(r.file.split('/').pop())}" target="_blank" rel="noopener">${esc(r.file.split('/').pop())}</a><span>${Math.max(1, Math.round(r.bytes / 1024))} KB</span></li>`).join('')}</ul></div>` : ''}
      <div class="section"><p class="hint">Click a screen's name to pick it, ⇧-click to add more, ⌘A for every screen.</p></div>`;
    details.hidden = false;
    empty.hidden = true;
    details.querySelectorAll('[data-format]').forEach(b => b.addEventListener('click', () => { exportPrefs.format = b.dataset.format; savePrefs(); renderExport(); }));
    details.querySelectorAll('[data-scale]').forEach(b => b.addEventListener('click', () => { exportPrefs.scale = Number(b.dataset.scale); savePrefs(); renderExport(); }));
    $('exportGo').addEventListener('click', async e => {
      const button = e.currentTarget;
      button.disabled = true;
      button.textContent = items.length > 1 ? `Exporting ${items.length} screens…` : 'Exporting…';
      try {
        exported = await call('POST', '/__dic/api/export', { ids: items.map(i => i.screen.id), format: exportPrefs.format, scale: exportPrefs.scale });
        const ok = exported.results.filter(r => !r.error).length;
        toast(ok ? `Exported ${ok} ${ok === 1 ? 'file' : 'files'} to ${exported.dir}/` : 'Nothing could be exported; see the notes', 3600);
      } catch (err) {
        toast(err.message, 4200);
      }
      if (picked.size) renderExport();
    });
  }
  const savePrefs = () => { try { localStorage.setItem(EXPORT_KEY, JSON.stringify(exportPrefs)); } catch { /* fine */ } };

  // ── Editing: the inspector's fields, each edit a proposed code change ─────
  const screenName = item => item ? `${item.screen.title || item.screen.id}${item.screen.state ? ` · ${item.screen.state}` : ''}` : '';
  const SPACE_PROPS = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'gap', 'borderRadius', 'fontSize'];
  const COLOR_PROPS = ['color', 'backgroundColor'];
  const px = v => (typeof v === 'number' ? `${v}px` : v);

  // A token is written as the code names it: space.gutter in React, var(--ink) in CSS
  const cssTokens = () => tokens?.format === 'css';
  const tokenRef = (group, key) => (cssTokens() ? `var(--${key})` : `${tokens.names[group]}.${key}`);
  const isTokenText = text => /^[A-Za-z_$][\w$]*\.[\w$]+$/.test(text) || /^var\(--[\w-]+\)$/.test(text);
  const tokenValue = token => {
    if (!tokens) return undefined;
    if (cssTokens()) {
      const key = String(token).match(/^var\(--([\w-]+)\)$/)?.[1];
      if (!key) return undefined;
      for (const group of Object.values(tokens.groups || {})) if (key in group) return group[key];
      return undefined;
    }
    const [object, key] = String(token).split('.');
    const group = Object.entries(tokens.names || {}).find(([, name]) => name === object)?.[0];
    return group ? tokens.groups[group]?.[key] : undefined;
  };
  const valueOf = v => ('token' in v ? tokenValue(v.token) : 'number' in v ? v.number : v.string);

  // What a change looks like before it's in the code: CSS on the elements it touches
  function cssFor(edit) {
    if (edit.kind === 'style') {
      if ('token' in edit.value && cssTokens()) return { [edit.prop]: edit.value.token };
      const v = valueOf(edit.value);
      if (v == null) return null;
      return { [edit.prop]: COLOR_PROPS.includes(edit.prop) ? v : px(v) };
    }
    if (edit.kind === 'textStyle') {
      const t = tokenValue(edit.to);
      if (!t) return null;
      const css = {};
      for (const k of ['fontFamily', 'fontSize', 'lineHeight', 'letterSpacing', 'color']) if (t[k] != null) css[k] = k === 'fontFamily' || k === 'color' ? t[k] : px(t[k]);
      return css;
    }
    return null;
  }
  function previewIn(item, change) {
    const client = clientOf(item);
    if (!client) return;
    const e = change.edit;
    if (e.kind === 'move') client.previewOrder(change.id, e.source, e.target, e.position);
    else if (e.kind === 'text') { if (change.text) client.previewText(change.id, e.source, change.text.from, change.text.to, change.text.shared); }
    else { const css = cssFor(e); if (css) client.previewStyle(change.id, e.source, css); }
  }
  const previewAll = change => { for (const item of screens.values()) previewIn(item, change); };
  const unpreviewAll = id => { for (const item of screens.values()) clientOf(item)?.unpreview(id); };

  async function call(method, url, body) {
    const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `${res.status}`);
    return data;
  }

  async function propose(edit, meta, { quiet = false } = {}) {
    try {
      const change = await call('POST', '/__dic/api/queue', { edit, meta });
      if (change.unchanged) {
        // Back to what the code says: whatever was queued for it goes
        if (change.removed) unpreviewAll(change.removed);
        queue = queue.filter(c => c.key !== change.key);
        renderQueue();
        if (!quiet) toast('Back to how it is in the code');
        return null;
      }
      const replaced = queue.find(c => c.key === change.key);
      if (replaced) unpreviewAll(replaced.id);
      queue = [...queue.filter(c => c.key !== change.key), change];
      previewAll(change);
      renderQueue();
      toast(`Added to changes: ${change.summary}`);
      return change;
    } catch (err) {
      if (quiet) throw err;
      toast(err.message, 4200);
      return null;
    }
  }

  // ── Arrow keys: nudge the selection, or swap it with a neighbour ─────────
  // A nudge is margin in the code: up and down change marginTop, left and right
  // marginLeft. Presses close together become one change.
  const NUDGE = 'nudge';
  let nudge = null;
  function startValue(s, info, target, prop) {
    const pending = queue.find(c => c.edit.kind === 'style' && c.edit.source === s.source && c.edit.prop === prop && (c.edit.target || 'inline') === target);
    if (pending) { const v = valueOf(pending.edit.value); if (typeof v === 'number') return v; }
    const layer = info.layers.find(l => l.ref === target || (target === 'inline' && l.kind === 'inline'));
    const code = layer?.props?.[prop];
    if (code != null) {
      if (Number.isFinite(parseFloat(code)) && /^-?[\d.]+(px)?$/.test(code.trim())) return parseFloat(code);
      const t = tokenValue(code);
      if (typeof t === 'number') return t;
      if (typeof t === 'string' && Number.isFinite(parseFloat(t))) return parseFloat(t);
    }
    const live = parseFloat(s.styles[prop]);
    return Number.isFinite(live) ? live : 0;
  }
  async function nudgeBy(dx, dy) {
    const s = selection;
    let info;
    try { info = await inspectFor(s); } catch (err) { toast(err.message, 3600); return; }
    if (selection !== s) return;
    const target = info.target;
    if (!nudge || nudge.s.source !== s.source || nudge.target !== target) {
      await flushNudge();
      nudge = { s, target, allPages: info.allPages ?? true, changed: new Set(), values: {
        marginTop: startValue(s, info, target, 'marginTop'),
        marginLeft: startValue(s, info, target, 'marginLeft'),
      } };
    }
    if (dy) { nudge.values.marginTop += dy; nudge.changed.add('marginTop'); }
    if (dx) { nudge.values.marginLeft += dx; nudge.changed.add('marginLeft'); }
    const css = {};
    for (const prop of nudge.changed) css[prop] = `${nudge.values[prop]}px`;
    for (const item of screens.values()) clientOf(item)?.previewStyle(NUDGE, s.source, css);
    const where = target === 'inline' ? 'this element' : target;
    toast(`${where} · ${[...nudge.changed].map(p => `${p} ${nudge.values[p]}`).join(' · ')}`, 1200);
    clearTimeout(nudge.timer);
    nudge.timer = setTimeout(flushNudge, 700);
  }
  async function flushNudge() {
    const n = nudge;
    if (!n) return;
    nudge = null;
    clearTimeout(n.timer);
    const made = [];
    for (const prop of n.changed) {
      try {
        made.push(await propose({ kind: 'style', source: n.s.source, target: n.target, allPages: n.allPages, prop, value: { number: n.values[prop] } },
          { screen: screenName(screens.get(n.s.frameId)) }, { quiet: true }));
      } catch (err) { toast(err.message, 4200); }
    }
    // Hand over from the nudge's preview to the queued changes' own, in one go
    unpreviewAll(NUDGE);
    made.filter(Boolean).forEach(previewAll);
    const added = made.filter(Boolean);
    toast(added.length ? `Added to changes: ${added.map(c => c.summary).join(', ')}` : 'Back to how it is in the code');
    render();
  }
  async function moveByKey(forward) {
    const s = selection;
    await flushNudge();
    const spots = clientOf(screens.get(s.frameId))?.moveSpots(forward);
    if (!spots) { toast(forward ? 'Already last among its neighbours' : 'Already first among its neighbours', 1600); return; }
    window.__dic.move({ frameId: s.frameId, source: s.source, spots });
  }

  // Parses what was typed: a number, a colour, or a token's name
  function parseValue(prop, raw) {
    const text = raw.trim();
    if (!text) return null;
    const isColor = COLOR_PROPS.includes(prop);
    const group = isColor ? 'color' : prop === 'borderRadius' && tokens?.names?.radius ? 'radius' : 'space';
    const object = tokens?.names?.[group];
    if (object && cssTokens()) {
      const key = text.replace(/^var\(--([\w-]+)\)$/, '$1').replace(/^--/, '');
      if (tokens.groups[group] && key in tokens.groups[group]) return { token: `var(--${key})` };
    } else if (object) {
      const key = text.startsWith(`${object}.`) ? text.slice(object.length + 1) : text;
      if (tokens.groups[group] && key in tokens.groups[group]) return { token: `${object}.${key}` };
    }
    if (!isColor && /^-?\d+(\.\d+)?(px)?$/.test(text)) return { number: parseFloat(text) };
    if (isColor && /^(#[0-9a-f]{3,8}|rgba?\(.+\)|hsla?\(.+\)|[a-z]+)$/i.test(text)) return { string: text };
    return undefined;
  }

  // What the code says about an element, asked once per selection
  const inspected = new Map();
  const inspectFor = s => {
    const key = `${s.source}|${s.chain.join(',')}`;
    if (!inspected.has(key)) {
      const rules = config.adapter === 'html' ? clientOf(screens.get(s.frameId))?.rules() : undefined;
      const asked = call('POST', '/__dic/api/inspect', { source: s.source, chain: s.chain, text: s.fullText, rules });
      asked.catch(() => inspected.delete(key));
      inspected.set(key, asked);
    }
    return inspected.get(key);
  };
  const pendingText = (s, part) => queue.find(c => c.edit.kind === 'text' &&
    (part.kind === 'string' ? c.key === `strings|${part.key}` : c.edit.source === s.source && c.edit.part === part.index))?.edit.to;
  const proposeText = (s, part, to) =>
    propose({ kind: 'text', source: s.source, part: part.index, to, chain: s.chain, shown: s.fullText },
      { screen: screenName(screens.get(s.frameId)) }).then(() => render());

  function renderText(s, info) {
    const host = $('textEdit');
    if (!host || !info.text) return;
    if (!info.text.length) { host.innerHTML = `<div class="section"><h3>Text</h3><p class="quote">${esc(s.text)}</p></div>`; return; }
    host.innerHTML = `<div class="section"><h3>Text</h3>${info.text.map(part => {
      const where = `${esc(part.where || 'In the code')}${part.via ? ` <small>via ${esc(part.via)}</small>` : ''}`;
      if (!part.editable) {
        return `<div class="field-label">From the code</div><p class="quote code">${esc(part.raw)}</p><p class="hint">Not editable here: ${esc(part.why)}.</p>`;
      }
      const value = pendingText(s, part) ?? part.raw;
      const hints = [
        part.kind === 'string' ? 'Changes everywhere this string is used.' : '',
        part.placeholders.length ? `Keep ${part.placeholders.join(', ')}: the app fills ${part.placeholders.length === 1 ? 'it' : 'them'} in.` : '',
      ].filter(Boolean).join(' ');
      return `<div class="field-label">${where}</div>
        <textarea class="text-field" data-part="${part.index}" rows="${Math.min(6, Math.ceil(value.length / 34) || 1)}" spellcheck="true">${esc(value)}</textarea>
        ${hints ? `<p class="hint">${esc(hints)}</p>` : ''}`;
    }).join('')}<p class="hint">Double-click words on a screen to edit them in place.</p></div>`;
    host.querySelectorAll('.text-field').forEach(field => {
      const part = info.text[Number(field.dataset.part)];
      const before = field.value;
      const commit = () => { if (field.value !== before) proposeText(s, part, field.value); };
      field.addEventListener('blur', commit);
      field.addEventListener('keydown', e => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); field.blur(); }
        if (e.key === 'Escape') { field.value = before; field.blur(); }
      });
    });
  }

  let editFor = null;
  async function renderEdit(s) {
    const host = $('edit');
    if (!host) return;
    editFor = s.source;
    let info;
    try { info = await inspectFor(s); }
    catch (err) { host.innerHTML = `<div class="section"><h3>Style</h3><p class="note">${esc(err.message)}</p></div>`; return; }
    if (editFor !== s.source || !$('edit')) return;
    renderText(s, info);

    const target = info.target;
    const layerOf = ref => info.layers.find(l => l.ref === ref || (ref === 'inline' && l.kind === 'inline'));
    // A field shows the code's own value where the target sets one, else what the screen shows
    const pending = (prop, tgt) => queue.find(c => c.edit.kind === 'style' && c.edit.source === s.source && c.edit.prop === prop && (c.edit.target || 'inline') === tgt);
    const shown = (prop, tgt) => {
      const p = pending(prop, tgt);
      if (p) { const v = p.edit.value; return { text: 'token' in v ? v.token : String(v.number ?? v.string), token: 'token' in v }; }
      const code = layerOf(tgt)?.props?.[prop];
      if (code != null) return { text: code.replace(/^'|'$/g, ''), token: isTokenText(code) };
      const live = s.styles[prop];
      if (live == null) return { text: '' };
      if (COLOR_PROPS.includes(prop)) return { text: live, token: false };
      const n = parseFloat(live);
      return { text: Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '', token: false };
    };
    const num = (prop, short, wide) => {
      const v = shown(prop, target);
      return `<label class="num${wide ? ' wide' : ''}${v.token ? ' is-token' : ''}" title="${prop}">${wide ? '' : `<span>${short}</span>`}
        <input data-prop="${prop}" value="${esc(v.text)}" list="dicSpace" spellcheck="false" autocomplete="off"></label>`;
    };
    const color = (prop, label) => {
      const v = shown(prop, target);
      const swatch = v.token ? tokenValue(v.text) : v.text;
      return `<div class="field-label">${label}</div>
        <div class="color-field"><span class="swatch" style="background:${esc(swatch || 'transparent')}"></span>
        <label class="num wide${v.token ? ' is-token' : ''}"><input data-prop="${prop}" value="${esc(v.text)}" list="dicColor" spellcheck="false" autocomplete="off"></label></div>
        ${tokens?.groups?.color ? `<div class="chips">${Object.entries(tokens.groups.color).map(([k, c]) =>
          `<button class="chip" data-prop="${prop}" data-token="${esc(tokenRef('color', k))}" title="${esc(c)}"><i style="background:${esc(c)}"></i>${esc(k)}</button>`).join('')}</div>` : ''}`;
    };
    const textLayer = info.layers.find(l => l.kind === 'token' && l.group === 'text');
    const targetLabel = t => t.label ?? (t.ref === 'inline' ? 'This element only' : `${t.ref} · ${t.uses} ${t.uses === 1 ? 'use' : 'uses'} in this file`);

    host.innerHTML = `
      <div class="section">
        <h3>Style</h3>
        <div class="field-label">Edits go to <small>${esc(info.file.split('/').pop())}</small></div>
        <div class="target"><select id="target">${info.targets.map(t => `<option value="${esc(t.ref)}"${t.ref === target ? ' selected' : ''}>${esc(targetLabel(t))}</option>`).join('')}</select></div>
        ${info.pages > 1 ? `<label class="check"><input type="checkbox" id="allPages" checked> On every page with the same rule</label>` : ''}
        ${textLayer && tokens?.groups?.text ? `
          <div class="field-label">Text style <small>${esc(tokens.file.split('/').pop())}</small></div>
          <select class="select" id="textStyle">${Object.keys(tokens.groups.text).map(k => {
            const ref = `${tokens.names.text}.${k}`;
            const p = queue.find(c => c.edit.kind === 'textStyle' && c.edit.source === s.source);
            const now = p ? p.edit.to : textLayer.ref;
            return `<option value="${esc(ref)}"${ref === now ? ' selected' : ''}>${esc(k)} · ${esc(tokens.groups.text[k].fontSize ?? '')}</option>`;
          }).join('')}</select>` : ''}
        <div class="field-label">Padding <small>top · right · bottom · left</small></div>
        <div class="box-model">${num('paddingTop', 'T')}${num('paddingRight', 'R')}${num('paddingBottom', 'B')}${num('paddingLeft', 'L')}</div>
        <div class="field-label">Margin <small>top · right · bottom · left</small></div>
        <div class="box-model">${num('marginTop', 'T')}${num('marginRight', 'R')}${num('marginBottom', 'B')}${num('marginLeft', 'L')}</div>
        <div class="row-fields">
          <div><div class="field-label">Gap</div>${num('gap', '', true)}</div>
          <div><div class="field-label">Radius</div>${num('borderRadius', '', true)}</div>
        </div>
        ${s.text ? `<div class="field-label">Font size</div>${num('fontSize', '', true)}` : ''}
        ${s.text ? color('color', 'Text colour') : ''}
        ${color('backgroundColor', 'Background')}
        ${s.movable ? '<p class="hint">Drag the selection to move it among its neighbours.</p>' : ''}
      </div>
      <datalist id="dicSpace">${tokens?.groups?.space ? Object.entries(tokens.groups.space).map(([k, v]) => `<option value="${esc(tokenRef('space', k))}">${esc(v)}</option>`).join('') : ''}</datalist>
      <datalist id="dicColor">${tokens?.groups?.color ? Object.entries(tokens.groups.color).map(([k, v]) => `<option value="${esc(tokenRef('color', k))}">${esc(v)}</option>`).join('') : ''}</datalist>`;

    const meta = () => ({ screen: screenName(screens.get(s.frameId)) });
    const currentTarget = () => $('target').value;
    const allPages = () => $('allPages')?.checked ?? true;
    host.querySelectorAll('input[data-prop]').forEach(input => {
      const before = input.value;
      const commit = () => {
        if (input.value === before) return;
        const value = parseValue(input.dataset.prop, input.value);
        if (value === undefined) {
          toast(COLOR_PROPS.includes(input.dataset.prop) ? 'Use a colour like #333 or a token like colors.text' : 'Use a number, or a token like space.gutter', 3600);
          input.value = before;
          return;
        }
        if (value) propose({ kind: 'style', source: s.source, target: currentTarget(), allPages: allPages(), prop: input.dataset.prop, value }, meta()).then(() => render());
      };
      input.addEventListener('change', commit);
      input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { input.value = before; input.blur(); } });
    });
    host.querySelectorAll('.chip').forEach(chip => chip.addEventListener('click', () =>
      propose({ kind: 'style', source: s.source, target: currentTarget(), allPages: allPages(), prop: chip.dataset.prop, value: { token: chip.dataset.token } }, meta()).then(() => render())));
    $('textStyle')?.addEventListener('change', e => {
      if (e.target.value === textLayer.ref) return;
      propose({ kind: 'textStyle', source: s.source, from: textLayer.ref, to: e.target.value }, meta()).then(() => render());
    });
    $('target').addEventListener('change', () => { info.target = currentTarget(); });
    $('allPages')?.addEventListener('change', () => { info.allPages = allPages(); });
  }

  // ── The review queue ──────────────────────────────────────────────────────
  const X = '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
  function setTab(next) {
    tab = next;
    document.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.tab === tab)));
    $('queue').hidden = tab !== 'changes';
    render();
  }
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => setTab(t.dataset.tab)));
  $('changesButton').addEventListener('click', () => setTab('changes'));

  function renderQueue() {
    const n = queue.length;
    $('changesCount').textContent = String(n);
    $('tabCount').textContent = n ? String(n) : '';
    $('changesButton').hidden = n === 0;
    const host = $('queue');
    if (!n) {
      host.innerHTML = '<div class="queue-empty"><p class="empty-title">No changes yet</p><p class="empty-body">Edit a selected element, or drag it to a new place. Changes wait here until you apply them to your code.</p></div>';
      return;
    }
    host.innerHTML = `<ul class="queue-list">${queue.map(c => `
      <li class="change">
        <div class="change-head">
          <div class="change-title">${esc(c.summary)}<div class="change-meta">${esc(c.file)}${c.meta?.screen ? ` · from ${esc(c.meta.screen)}` : ''}</div></div>
          <button class="discard" data-id="${esc(c.id)}" title="Discard this change" aria-label="Discard this change">${X}</button>
        </div>
        ${c.problem ? `<div class="change-problem">${esc(c.problem)}</div>` : ''}
        ${c.note ? `<div class="change-note">${esc(c.note)}</div>` : ''}
        <div class="diff">${(c.diff || []).map(l => `<div class="${l.type}">${l.type === 'added' ? '+' : l.type === 'removed' ? '−' : ' '} ${esc(l.text)}</div>`).join('')}</div>
      </li>`).join('')}</ul>
      <div class="queue-foot">
        <button class="secondary" id="discardAll">Discard all</button>
        <button class="primary" id="applyAll">Apply ${n} ${n === 1 ? 'change' : 'changes'} to code</button>
      </div>`;
    host.querySelectorAll('.discard').forEach(b => b.addEventListener('click', async () => {
      await call('DELETE', `/__dic/api/queue/${b.dataset.id}`).catch(err => toast(err.message));
      unpreviewAll(b.dataset.id);
      queue = queue.filter(c => c.id !== b.dataset.id);
      renderQueue();
    }));
    $('discardAll').addEventListener('click', async () => {
      await call('DELETE', '/__dic/api/queue').catch(err => toast(err.message));
      queue.forEach(c => unpreviewAll(c.id));
      queue = [];
      renderQueue();
    });
    $('applyAll').addEventListener('click', async e => {
      e.target.disabled = true;
      e.target.textContent = 'Applying…';
      try {
        const { applied, remaining } = await call('POST', '/__dic/api/apply', {});
        queue = remaining;
        const files = [...new Set(applied.map(c => c.file))];
        toast(applied.length
          ? `Applied ${applied.length} ${applied.length === 1 ? 'change' : 'changes'} to ${files.join(', ')}`
          : 'Nothing could be applied; see the notes on each change', 4200);
        // The screens reload with the real code; the previews step aside once they have
        setTimeout(() => applied.forEach(c => unpreviewAll(c.id)), 2500);
        if (applied.length) { inspected.clear(); select(null); }
      } catch (err) {
        toast(err.message, 4200);
      }
      renderQueue();
    });
  }

  if (config.canEdit) {
    $('tabs').hidden = false;
    try { tokens = await call('GET', '/__dic/api/tokens'); } catch { tokens = null; }
    try { queue = await call('GET', '/__dic/api/queue'); } catch { queue = []; }
    renderQueue();
    for (const change of queue) previewAll(change);
  }
})();
