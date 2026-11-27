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

  // ── Seed the app's storage before any screen loads ────────────────────────
  for (const [key, value] of Object.entries(config.storage || {})) {
    try { localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value)); } catch { /* ignore */ }
  }

  // ── Lay out the flows ─────────────────────────────────────────────────────
  const screens = new Map(); // id → { screen, flow, el, iframe, x, y }
  const flows = config.flows || [{ title: 'Screens', screens: config.screens || [] }];
  const arrows = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  arrows.classList.add('arrows');
  arrows.innerHTML = '<defs><marker id="head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1l8 4-8 4" fill="none" stroke="currentColor" stroke-width="1.5"/></marker></defs>';
  world.appendChild(arrows);

  let y = 0, width = 0;
  const arrowPaths = [];
  flows.forEach((flow, f) => {
    const title = document.createElement('div');
    title.className = 'flow-title';
    title.style.left = '0px';
    title.style.top = `${y}px`;
    title.textContent = flow.title || `Flow ${f + 1}`;
    if (flow.description) {
      const small = document.createElement('small');
      small.textContent = flow.description;
      title.appendChild(small);
    }
    world.appendChild(title);
    const top = y + TITLE_ROOM;
    (flow.screens || []).forEach((screen, i) => {
      const x = i * (device.width + FRAME_GAP);
      const id = screen.id || `${f}-${i}`;
      if (screens.has(id)) console.warn(`design-in-code: two screens share the id "${id}"`);
      screens.set(id, { screen: { ...screen, id }, flow, x, y: top });
      if (i > 0 && flow.connected !== false) {
        const ax = x - FRAME_GAP + 14, bx = x - 14, ay = top + HEAD + device.height / 2;
        arrowPaths.push(`<path d="M${ax} ${ay}H${bx}" marker-end="url(#head)"/>`);
      }
      width = Math.max(width, x + device.width);
    });
    y = top + HEAD + device.height + FLOW_GAP;
  });
  const height = y - FLOW_GAP;
  arrows.setAttribute('width', width);
  arrows.setAttribute('height', height);
  arrows.insertAdjacentHTML('beforeend', arrowPaths.join(''));

  const RELOAD = '<svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/></svg>';
  const OPEN = '<svg viewBox="0 0 16 16"><path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5"/></svg>';
  for (const item of screens.values()) {
    const { screen } = item;
    const el = document.createElement('section');
    el.className = 'frame';
    el.style.left = `${item.x}px`;
    el.style.top = `${item.y}px`;
    el.style.width = `${device.width}px`;
    el.innerHTML = `
      <div class="frame-head">
        <span class="status loading" title="Loading"></span>
        <span class="frame-name"></span>
        <span class="frame-state"></span>
        <span class="spacer"></span>
        <a class="icon" target="_blank" rel="noopener" title="Open this screen on its own" aria-label="Open on its own">${OPEN}</a>
        <button class="icon reload" title="Reload this screen" aria-label="Reload this screen">${RELOAD}</button>
      </div>
      <div class="frame-body" style="width:${device.width}px;height:${device.height}px">
        <iframe width="${device.width}" height="${device.height}" title=""></iframe>
        <div class="frame-note"></div>
      </div>`;
    el.querySelector('.frame-name').textContent = screen.title || screen.id;
    el.querySelector('.frame-state').textContent = screen.state || '';
    el.querySelector('a.icon').href = screen.path || '/';
    const iframe = el.querySelector('iframe');
    iframe.title = `${screen.title || screen.id}${screen.state ? `, ${screen.state}` : ''}`;
    iframe.dataset.frameId = screen.id;
    el.querySelector('.reload').addEventListener('click', () => load(item));
    world.appendChild(el);
    Object.assign(item, { el, iframe });
  }
  world.style.width = `${width}px`;
  world.style.height = `${height}px`;

  // Screens load a few at a time so the dev server isn't asked for everything at once
  const load = item => {
    setStatus(item.screen.id, 'loading');
    item.iframe.src = 'about:blank';
    requestAnimationFrame(() => { item.iframe.src = item.screen.path || '/'; });
  };
  const queue = [...screens.values()];
  const loadNext = () => {
    const next = queue.shift();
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
  }
  const clientOf = item => { try { return item.iframe.contentWindow.__dicClient || null; } catch { return null; } };

  window.__dic = {
    get mode() { return mode; },
    screen: id => screens.get(id)?.screen,
    status: setStatus,
    select: info => select(info),
    zoomFromFrame(id, cx, cy, deltaY) {
      const r = screens.get(id).iframe.getBoundingClientRect();
      const c = canvas.getBoundingClientRect();
      const scale = r.width / device.width;
      zoomAt(r.left - c.left + cx * scale, r.top - c.top + cy * scale, Math.exp(-deltaY * 0.01));
    },
    key: (key, e) => onKey(key, e),
  };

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
  $('reloadAll').addEventListener('click', () => { queue.push(...screens.values()); loadNext(); });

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
    if (e.metaKey || e.ctrlKey) {
      if (key === '=' || key === '+') { zoomCenter(1.25); return true; }
      if (key === '-') { zoomCenter(0.8); return true; }
      if (key === '0') { zoomCenter(1 / view.zoom); return true; }
      return false;
    }
    if (key === 'v' || key === 'V') { setMode('select'); return true; }
    if (key === 'i' || key === 'I') { setMode('interact'); return true; }
    if (key === '!' && e.shiftKey) { fit(); return true; }
    if (key === 'Escape') { select(null); return true; }
    return false;
  }
  window.addEventListener('keydown', e => {
    if (e.target.closest && e.target.closest('input,textarea')) return;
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
  const toast = text => {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 1600);
  };

  function select(info) {
    selection = info;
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
      ${s.text ? `<div class="section"><h3>Text</h3><p class="quote">${esc(s.text)}</p></div>` : ''}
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
  }
})();
