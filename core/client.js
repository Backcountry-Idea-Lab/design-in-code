// Runs inside each screen's frame on the canvas (and does nothing in a page opened on
// its own). It steps the screen into its state, outlines elements, and tells the canvas
// what was selected. Framework-neutral: it reads the data-dic attribute an adapter adds.
(function () {
  'use strict';
  // Exporting: a hidden browser opens one screen on its own to draw it. The page steps
  // into the screen's state as on the canvas, and says when it's ready
  const exporting = window.__dicExport;
  if (!exporting && (window.parent === window || !window.frameElement)) return;
  const frameId = exporting ? exporting.screen.id : window.frameElement.dataset.frameId;
  const dic = exporting ? {
    mode: 'interact', config: exporting.config, screen: () => exporting.screen,
    status: (id, s) => { window.__dicExportStatus = s; },
    select() {}, zoomFromFrame() {}, key: () => false, move() {}, editText() {}, height() {}, isWhole: () => false, panFromFrame() {},
  } : window.parent.__dic;
  if (!dic || !frameId) return;

  const ATTR = 'data-dic';
  const ACCENT = '#0d6efd';
  let mode = dic.mode || 'select';
  let hovered = null;
  let selected = null;
  let matches = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ── Overlays ──────────────────────────────────────────────────────────────
  const layer = document.createElement('div');
  layer.setAttribute('data-dic-layer', '');
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  const box = (style) => {
    const b = document.createElement('div');
    b.style.cssText = `position:fixed;box-sizing:border-box;pointer-events:none;display:none;${style}`;
    layer.appendChild(b);
    return b;
  };
  const hoverBox = box(`outline:1px solid ${ACCENT};`);
  const selectBox = box(`outline:2px solid ${ACCENT};background:rgba(13,110,253,0.06);`);
  const label = document.createElement('div');
  label.style.cssText = `position:fixed;display:none;pointer-events:none;font:500 10px/1 system-ui,sans-serif;
    color:#fff;background:${ACCENT};padding:3px 5px;border-radius:3px;white-space:nowrap;`;
  layer.appendChild(label);
  let matchBoxes = [];

  const place = (b, el) => {
    if (!el || !el.isConnected) { b.style.display = 'none'; return null; }
    const r = el.getBoundingClientRect();
    Object.assign(b.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    return r;
  };
  const shortSource = src => (src || '').split('/').pop();
  const draw = () => {
    if (!layer.isConnected && document.body) document.body.appendChild(layer);
    place(hoverBox, mode === 'select' && hovered !== selected ? hovered : null);
    const r = place(selectBox, selected);
    if (r) {
      label.textContent = shortSource(selected.getAttribute(ATTR));
      Object.assign(label.style, { display: 'block', left: Math.max(0, r.left) + 'px', top: Math.max(0, r.top - 17) + 'px' });
    } else label.style.display = 'none';
    matchBoxes.forEach((b, i) => place(b, matches[i] !== selected ? matches[i] : null));
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);

  // ── What the canvas learns about an element ───────────────────────────────
  const tagged = el => (el && el.closest ? el.closest(`[${ATTR}]`) : null);
  const describe = el => {
    const chain = [];
    for (let p = el.parentElement; p && chain.length < 8; p = p.parentElement) {
      const s = p.getAttribute && p.getAttribute(ATTR);
      if (s && s !== chain[chain.length - 1] && s !== el.getAttribute(ATTR)) chain.push(s);
    }
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const text = (el.innerText || '').trim().replace(/\s+/g, ' ');
    return {
      frameId,
      source: el.getAttribute(ATTR),
      chain,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || undefined,
      text: text.length > 90 ? text.slice(0, 90) + '…' : text,
      fullText: text.slice(0, 2000),
      rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      styles: {
        color: cs.color, backgroundColor: cs.backgroundColor,
        fontFamily: cs.fontFamily.split(',')[0].replace(/"/g, ''), fontSize: cs.fontSize, fontWeight: cs.fontWeight,
        lineHeight: cs.lineHeight, margin: cs.margin, padding: cs.padding, gap: cs.gap,
        paddingTop: cs.paddingTop, paddingRight: cs.paddingRight, paddingBottom: cs.paddingBottom, paddingLeft: cs.paddingLeft,
        marginTop: cs.marginTop, marginRight: cs.marginRight, marginBottom: cs.marginBottom, marginLeft: cs.marginLeft,
        rowGap: cs.rowGap,
        borderRadius: cs.borderRadius, flexDirection: cs.display === 'flex' ? cs.flexDirection : undefined,
        alignItems: cs.display === 'flex' ? cs.alignItems : undefined, justifyContent: cs.display === 'flex' ? cs.justifyContent : undefined,
      },
      // Siblings it could swap places with, by their source
      movable: !!el.parentElement && [...el.parentElement.children].some(c => c !== el && c.hasAttribute(ATTR)),
    };
  };

  // ── Previews of queued edits: inline styles and flex order, undone exactly ──
  const previews = new Map(); // id → [{ el, prop, old }]
  // Undoes a preview, leaving alone anything the app has changed since (after an apply,
  // the real code's values arrive first)
  const unpreview = id => {
    for (const u of previews.get(id) || []) {
      if (u.node) { if (u.node.nodeValue === u.set) u.node.nodeValue = u.old; }
      else if (u.el.style[u.prop] === u.set) u.el.style[u.prop] = u.old;
    }
    previews.delete(id);
  };
  const previewStyle = (id, source, css) => {
    unpreview(id);
    const undo = [];
    for (const el of document.querySelectorAll(`[${ATTR}="${CSS.escape(source)}"]`)) {
      for (const [prop, value] of Object.entries(css)) {
        const old = el.style[prop];
        el.style[prop] = value;
        undo.push({ el, prop, old, set: el.style[prop] });
      }
    }
    previews.set(id, undo);
  };
  const previewOrder = (id, source, target, position) => {
    unpreview(id);
    const undo = [];
    for (const el of document.querySelectorAll(`[${ATTR}="${CSS.escape(source)}"]`)) {
      const parent = el.parentElement;
      const kids = parent ? [...parent.children] : [];
      const other = kids.find(c => c !== el && c.getAttribute(ATTR) === target);
      if (!other) continue;
      const order = kids.filter(c => c !== el);
      order.splice(order.indexOf(other) + (position === 'after' ? 1 : 0), 0, el);
      order.forEach((c, i) => { const old = c.style.order; c.style.order = String(i); undo.push({ el: c, prop: 'order', old, set: c.style.order }); });
    }
    previews.set(id, undo);
  };

  const directText = el => [...el.childNodes].filter(n => n.nodeType === 3 && n.nodeValue.trim());
  // "{amount} snow" against "4 cm snow" gives { amount: "4 cm" }
  const fill = (from, to, shown) => {
    const names = [];
    const pattern = from.replace(/\s+/g, ' ').trim().split(/(\{\w+\})/).map(bit => {
      const m = bit.match(/^\{(\w+)\}$/);
      if (m) { names.push(m[1]); return '(.*?)'; }
      return bit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('');
    // Text in a page may wrap across lines in its file: compare it as it reads
    const found = shown.replace(/\s+/g, ' ').trim().match(new RegExp(`^${pattern.replace(/(\\s|\s)+/g, ' ')}$`, 's'));
    if (!found) return null;
    const values = Object.fromEntries(names.map((n, i) => [n, found[i + 1]]));
    return to.replace(/\{(\w+)\}/g, (all, n) => (n in values ? values[n] : all));
  };
  const previewText = (id, source, from, to, shared) => {
    unpreview(id);
    const undo = [];
    const scope = shared && !/\{\w+\}/.test(from)
      ? document.querySelectorAll(`[${ATTR}]`)
      : document.querySelectorAll(`[${ATTR}="${CSS.escape(source)}"]`);
    for (const el of scope) {
      for (const node of directText(el)) {
        const next = fill(from, to, node.nodeValue);
        if (next == null) continue;
        const lead = node.nodeValue.match(/^\s*/)[0], trail = node.nodeValue.match(/\s*$/)[0];
        const old = node.nodeValue;
        node.nodeValue = lead + next + trail;
        undo.push({ node, old, set: node.nodeValue });
      }
    }
    previews.set(id, undo);
  };

  // ── Editing text in place: a field over the words, styled like them ───────
  let editor = null;
  const openTextEditor = value => new Promise(resolve => {
    if (!selected || !selected.isConnected) return resolve(null);
    closeEditor();
    const el = selected;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    let bg = 'rgba(255,255,255,0.96)';
    for (let p = el; p; p = p.parentElement) {
      const c = getComputedStyle(p).backgroundColor;
      if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; }
    }
    const field = document.createElement('textarea');
    field.value = value;
    field.spellcheck = true;
    field.style.cssText = `position:fixed;pointer-events:auto;box-sizing:border-box;resize:none;overflow:hidden;margin:0;
      left:${r.left - 4}px;top:${r.top - 3}px;width:${Math.max(r.width + 8, 60)}px;min-height:${r.height + 6}px;padding:3px 4px;
      font-family:${cs.fontFamily};font-size:${cs.fontSize};font-weight:${cs.fontWeight};line-height:${cs.lineHeight};
      letter-spacing:${cs.letterSpacing};color:${cs.color};text-align:${cs.textAlign};background:${bg};
      border:0;border-radius:3px;outline:2px solid ${ACCENT};box-shadow:0 4px 16px rgba(0,0,0,.12);`;
    const grow = () => { field.style.height = 'auto'; field.style.height = field.scrollHeight + 'px'; };
    let done = false;
    const finish = result => { if (done) return; done = true; closeEditor(); resolve(result); };
    field.addEventListener('input', grow);
    field.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); finish(null); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(field.value); }
    });
    field.addEventListener('blur', () => finish(field.value));
    layer.appendChild(field);
    editor = field;
    grow();
    field.focus();
    field.select();
  });
  const closeEditor = () => { if (editor) { const e = editor; editor = null; e.remove(); } };

  window.addEventListener('dblclick', e => {
    if (mode !== 'select' || (e.target.closest && e.target.closest('[data-dic-layer]'))) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const el = tagged(e.target);
    if (!el) return;
    selected = el;
    dic.editText(describe(el));
  }, true);

  // ── Dragging the selection among its siblings ────────────────────────────
  let drag = null;
  let justDragged = false;
  const dropBox = box(`background:${ACCENT};border-radius:2px;`);
  window.addEventListener('pointerdown', e => {
    if (mode !== 'select' || e.button !== 0 || !selected) return;
    if (!selected.isConnected || !selected.contains(e.target) || !selected.parentElement) return;
    const parent = selected.parentElement;
    const siblings = [...parent.children].filter(c => c !== selected && c.hasAttribute(ATTR) && c.getBoundingClientRect().height > 0);
    if (!siblings.length) return;
    const dir = getComputedStyle(parent).flexDirection;
    drag = { x: e.clientX, y: e.clientY, siblings, row: dir === 'row' || dir === 'row-reverse', active: false, drop: null };
  }, true);
  window.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!drag.active && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    if (!drag.active) { drag.active = true; drag.opacity = selected.style.opacity; selected.style.opacity = '0.4'; }
    // The nearest sibling edge to the pointer, along the parent's direction
    let best = null;
    for (const s of drag.siblings) {
      const r = s.getBoundingClientRect();
      const mid = drag.row ? r.left + r.width / 2 : r.top + r.height / 2;
      const at = drag.row ? e.clientX : e.clientY;
      const position = at < mid ? 'before' : 'after';
      const edge = drag.row ? (position === 'before' ? r.left : r.right) : (position === 'before' ? r.top : r.bottom);
      const d = Math.abs(at - edge);
      if (!best || d < best.d) best = { d, el: s, position, r };
    }
    drag.drop = best;
    if (best) {
      const { r } = best;
      const line = drag.row
        ? { left: (best.position === 'before' ? r.left : r.right) - 1, top: r.top, width: 3, height: r.height }
        : { left: r.left, top: (best.position === 'before' ? r.top : r.bottom) - 1, width: r.width, height: 3 };
      Object.assign(dropBox.style, { display: 'block', left: line.left + 'px', top: line.top + 'px', width: line.width + 'px', height: line.height + 'px' });
    }
  }, true);
  window.addEventListener('pointerup', () => {
    if (!drag) return;
    const done = drag;
    drag = null;
    dropBox.style.display = 'none';
    if (!done.active) return;
    selected.style.opacity = done.opacity || '';
    justDragged = true;
    setTimeout(() => { justDragged = false; }, 50);
    if (!done.drop) return;
    // "Before B" is also "after the one before B": the code may only allow one of them
    const kids = done.siblings;
    const i = kids.indexOf(done.drop.el);
    const neighbour = done.drop.position === 'before' ? kids[i - 1] : kids[i + 1];
    const spots = [{ target: done.drop.el.getAttribute(ATTR), position: done.drop.position }];
    if (neighbour) spots.push({ target: neighbour.getAttribute(ATTR), position: done.drop.position === 'before' ? 'after' : 'before' });
    dic.move({ frameId, source: selected.getAttribute(ATTR), spots });
  }, true);

  // ── Labels from React's own records, for apps with no adapter's labels ────
  // React keeps, in development, where each element was created. Those places are in
  // the code the browser runs; the canvas's server maps them back to the project's
  // files with the dev server's source maps. An element gets the place of the first
  // React element above it that the project's own code created, so long as no other
  // page element comes between: the outermost element a line of JSX makes.
  const STACK = /\(?((?:https?:)?\/\/[^\s()]+?):(\d+):(\d+)\)?\s*$/;
  const fiberOf = el => { const k = Object.keys(el).find(k => k.startsWith('__reactFiber$')); return k ? el[k] : null; };
  const framesOf = fiber => {
    const src = fiber._debugSource;
    if (src && src.fileName) return [{ file: src.fileName, line: src.lineNumber, col: src.columnNumber || 1 }];
    const stack = fiber._debugStack && fiber._debugStack.stack;
    if (!stack) return [];
    return stack.split('\n').slice(1).filter(l => !/react[-_]stack[-_](top|bottom)[-_]frame/.test(l)).slice(0, 4)
      .map(l => { const m = l.match(STACK); return m ? { url: m[1], line: +m[2], col: +m[3] } : null; }).filter(Boolean);
  };
  const frameKey = f => (f.file ? `${f.file}:${f.line}:${f.col}` : `${f.url}:${f.line}:${f.col}`);
  const places = new Map(); // frame key → { file, line, col, dependency } | null
  // The chain of React elements that made el, up to the next page element: their frames
  const chainOf = el => {
    const chain = [];
    let f = fiberOf(el);
    for (let i = 0; f && i < 40; i++, f = f.return) {
      if (i > 0 && f.stateNode && f.stateNode.nodeType === 1 && f.stateNode !== el) break;
      if (f.tag === 3) break; // the root
      chain.push(framesOf(f));
    }
    return chain;
  };
  let adapterTags = null;
  // One labelling at a time; asking during one waits for it, then labels what's new
  let labelling = null, relabel = false;
  function tagFromReact() {
    if (labelling) { relabel = true; return labelling.then(() => (relabel ? tagFromReact() : undefined)); }
    labelling = labelOnce().finally(() => { labelling = null; });
    return labelling;
  }
  async function labelOnce() {
    relabel = false;
    if (adapterTags === null) adapterTags = !!document.querySelector(`[${ATTR}]:not([data-dic-auto])`);
    if (adapterTags || !document.body) return;
    try {
      const els = [...document.body.querySelectorAll('*')].filter(el => !el.hasAttribute('data-dic-seen') && !el.closest('[data-dic-layer]'));
      if (!els.length) return;
      const chains = new Map();
      const wanted = new Map();
      for (const el of els) {
        const chain = chainOf(el);
        chains.set(el, chain);
        for (const frames of chain) for (const f of frames) { const k = frameKey(f); if (!places.has(k)) wanted.set(k, f); }
      }
      const keys = [...wanted.keys()];
      for (let i = 0; i < keys.length; i += 1000) {
        const part = keys.slice(i, i + 1000);
        const res = await fetch('/__dic/api/resolve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ frames: part.map(k => wanted.get(k)) }) });
        const found = res.ok ? await res.json() : [];
        part.forEach((k, j) => places.set(k, found[j] || null));
      }
      // Parents first, so a line of JSX labels only the outermost element it makes
      for (const el of els) {
        el.setAttribute('data-dic-seen', '');
        let where = null;
        for (const frames of chains.get(el)) {
          const own = frames.map(f => places.get(frameKey(f))).find(p => p && !p.dependency);
          if (own) { where = `${own.file}:${own.line}:${own.col}`; break; }
        }
        if (!where) continue;
        const parent = el.parentElement && el.parentElement.closest(`[${ATTR}]`);
        if (parent && parent.getAttribute(ATTR) === where && parent === el.parentElement) continue;
        el.setAttribute(ATTR, where);
        el.setAttribute('data-dic-auto', '');
      }
    } catch {
      // Labels are a help, not a must: the screen works without them
    }
  }
  let labelTimer = null;
  const labelSoon = () => { clearTimeout(labelTimer); labelTimer = setTimeout(tagFromReact, 200); };
  new MutationObserver(muts => {
    if (muts.some(m => m.type === 'childList' && m.addedNodes.length)) labelSoon();
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.__dicLabelled = () => (adapterTags ? Promise.resolve() : tagFromReact());

  // ── Select mode: the canvas takes the pointer, the app doesn't ────────────
  const swallow = e => {
    if (mode !== 'select') return;
    if (e.target && e.target.closest && e.target.closest('[data-dic-layer]')) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick', 'contextmenu', 'submit']
    .forEach(type => window.addEventListener(type, swallow, true));
  window.addEventListener('click', e => {
    if (mode !== 'select') return;
    swallow(e);
    if (justDragged) return;
    const el = tagged(e.target);
    if (!el) return;
    // Clicking the selection again selects its tagged parent, like a layer list
    // ⌥-click inside the selection climbs one level each time
    selected = e.altKey && selected && selected.isConnected && selected.contains(e.target)
      ? tagged(selected.parentElement) || selected
      : el;
    dic.select(describe(selected));
  }, true);
  window.addEventListener('pointermove', e => {
    if (mode !== 'select') { hovered = null; return; }
    hovered = drag && drag.active ? null : tagged(e.target);
  }, true);
  window.addEventListener('pointerleave', () => { hovered = null; }, true);
  document.addEventListener('mouseleave', () => { hovered = null; });

  // Pinch and ctrl-scroll zoom the canvas, not the page; a whole-page frame has nothing
  // to scroll, so scrolling over it pans the canvas
  window.addEventListener('wheel', e => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      dic.zoomFromFrame(frameId, e.clientX, e.clientY, e.deltaY);
    } else if (dic.isWhole && dic.isWhole(frameId)) {
      e.preventDefault();
      dic.panFromFrame(e.deltaX, e.deltaY);
    }
  }, { passive: false, capture: true });

  // A whole-page frame is told how tall the page is, and again whenever that changes
  let lastHeight = 0, heightTimer = null;
  const reportHeight = () => {
    clearTimeout(heightTimer);
    heightTimer = setTimeout(() => {
      const h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
      if (h && Math.abs(h - lastHeight) > 1) { lastHeight = h; dic.height && dic.height(frameId, h); }
    }, 120);
  };
  if (window.ResizeObserver) {
    const watchBody = () => { if (document.body) new ResizeObserver(reportHeight).observe(document.body); else setTimeout(watchBody, 50); };
    watchBody();
  }
  window.addEventListener('load', reportHeight);

  window.addEventListener('keydown', e => {
    const typing = e.target && (e.target.isContentEditable || /^(input|textarea|select)$/i.test(e.target.tagName));
    if (typing) return;
    if (dic.key(e.key, e)) e.preventDefault();
  }, true);

  // ── What the canvas asks of this frame ────────────────────────────────────
  window.__dicClient = {
    setMode(next) { mode = next; hovered = null; },
    clearSelection() { selected = null; },
    // Outlines every element made by this source line; answers how many there are
    highlight(source) {
      matchBoxes.forEach(b => b.remove());
      matches = source ? [...document.querySelectorAll(`[${ATTR}="${CSS.escape(source)}"]`)] : [];
      matchBoxes = matches.map(() => box(`outline:1px dashed ${ACCENT};`));
      return matches.length;
    },
    previewStyle,
    previewOrder,
    previewText,
    openTextEditor,
    // The <style> rules that match the selection, in the page's order, counted the way
    // the HTML adapter counts them: by selector and media condition
    rules() {
      if (!selected || !selected.isConnected) return [];
      const norm = t => String(t || '').replace(/\s+/g, ' ').replace(/\s*([>+~,])\s*/g, '$1').replace(/'/g, '"').trim();
      const out = [];
      const seen = new Map();
      const walk = (list, media, applies) => {
        for (const r of list) {
          if (r.type === 1) {
            const key = `${media}|${norm(r.selectorText)}`;
            const occurrence = seen.get(key) || 0;
            seen.set(key, occurrence + 1);
            let hit = false;
            try { hit = applies && selected.matches(r.selectorText); } catch { hit = false; }
            if (hit) out.push({ selector: r.selectorText, media, occurrence });
          } else if (r.cssRules && (r.type === 4 || r.type === 12 || r.constructor.name === 'CSSLayerBlockRule' || r.constructor.name === 'CSSContainerRule')) {
            const cond = r.conditionText || (r.media && r.media.mediaText) || '';
            let ok = applies;
            try { if (r.type === 4) ok = applies && window.matchMedia(cond).matches; } catch { ok = applies; }
            walk(r.cssRules, norm(cond), ok);
          }
        }
      };
      for (const sheet of document.styleSheets) {
        if (!sheet.ownerNode || sheet.ownerNode.tagName !== 'STYLE') continue;
        let list;
        try { list = sheet.cssRules; } catch { continue; }
        walk(list, '', true);
      }
      return out;
    },
    // Where the selection would go one step back or forward among its neighbours, as
    // they look now: both ways of naming the spot, since the code may allow only one
    moveSpots(forward) {
      if (!selected || !selected.isConnected || !selected.parentElement) return null;
      const parent = selected.parentElement;
      const dir = getComputedStyle(parent).flexDirection;
      const row = dir === 'row' || dir === 'row-reverse';
      const kids = [...parent.children].filter(c => (c === selected || c.hasAttribute(ATTR)) && c.getBoundingClientRect().height > 0);
      const at = c => { const r = c.getBoundingClientRect(); return row ? r.left : r.top; };
      kids.sort((a, b) => at(a) - at(b));
      const i = kids.indexOf(selected);
      const src = c => c.getAttribute(ATTR);
      if (forward) {
        if (!kids[i + 1]) return null;
        return [{ target: src(kids[i + 1]), position: 'after' }, ...(kids[i + 2] ? [{ target: src(kids[i + 2]), position: 'before' }] : [])];
      }
      if (!kids[i - 1]) return null;
      return [{ target: src(kids[i - 1]), position: 'before' }, ...(kids[i - 2] ? [{ target: src(kids[i - 2]), position: 'after' }] : [])];
    },
    unpreview,
    // Describes the selection again, after a preview changed how it looks
    refresh() { return selected && selected.isConnected ? describe(selected) : null; },
    count(source) {
      return document.querySelectorAll(`[${ATTR}="${CSS.escape(source)}"]`).length;
    },
    // Selects the element of this source line around the selection, or the first one
    selectSource(source) {
      const css = `[${ATTR}="${CSS.escape(source)}"]`;
      selected = (selected && selected.parentElement && selected.parentElement.closest(css)) || document.querySelector(css);
      return selected ? describe(selected) : null;
    },
  };

  // ── Stepping the screen into its state ────────────────────────────────────
  const settle = async () => {
    let last = '', same = 0;
    for (let i = 0; i < 80 && same < 3; i++) {
      await sleep(200);
      const now = document.body ? document.body.innerText.length + ':' + document.body.scrollHeight : '';
      same = now && now === last ? same + 1 : 0;
      last = now;
    }
  };
  const byText = text => {
    const want = text.trim().toLowerCase();
    const all = [...document.querySelectorAll('body *')].filter(el =>
      !el.closest('[data-dic-layer]') && (el.innerText || '').trim().toLowerCase() === want);
    // The deepest element with exactly this text, then whatever takes the press
    const deepest = all.filter(el => !all.some(other => other !== el && el.contains(other)))[0];
    if (!deepest) return null;
    return deepest.closest('[role="button"],button,a,[tabindex],[role="link"],[role="checkbox"],[role="radio"],[role="tab"]') || deepest;
  };
  const press = el => {
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    const was = mode;
    mode = 'interact';
    el.dispatchEvent(new PointerEvent('pointerdown', at));
    el.dispatchEvent(new MouseEvent('mousedown', at));
    el.dispatchEvent(new PointerEvent('pointerup', at));
    el.dispatchEvent(new MouseEvent('mouseup', at));
    el.dispatchEvent(new MouseEvent('click', at));
    mode = was;
  };
  const typeInto = (el, text) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    el.focus();
    setter.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const runSteps = async () => {
    const screen = dic.screen(frameId);
    const steps = (screen && screen.steps) || [];
    await settle();
    await tagFromReact();
    for (const [i, step] of steps.entries()) {
      try {
        if (step.click || step.press) {
          // click: the element that reads this text; press: the first that matches a CSS selector
          const find = () => (step.click ? byText(step.click) : document.querySelector(step.press));
          let el = null;
          for (let t = 0; t < 60 && !el; t++) { el = find(); if (!el) await sleep(250); }
          if (!el) throw new Error(step.click ? `nothing reads “${step.click}”` : `nothing matches ${step.press}`);
          press(el);
        } else if (step.type != null) {
          const sel = step.into
            ? `input[placeholder="${CSS.escape(step.into)}"],textarea[placeholder="${CSS.escape(step.into)}"],[aria-label="${CSS.escape(step.into)}"]`
            : 'input,textarea';
          const el = document.querySelector(sel);
          if (!el) throw new Error(`no field “${step.into || 'input'}”`);
          typeInto(el, String(step.type));
        } else if (step.scroll != null) {
          const scroller = [...document.querySelectorAll('*')].find(el => el.scrollHeight > el.clientHeight + 4 &&
            /(auto|scroll)/.test(getComputedStyle(el).overflowY));
          (scroller || document.scrollingElement).scrollTo({ top: step.scroll });
        } else if (step.wait) {
          await sleep(step.wait);
          continue;
        }
        await sleep(step.after ?? 350);
        await settle();
      } catch (err) {
        dic.status(frameId, `Step ${i + 1} failed: ${err.message}`);
        return;
      }
    }
    dic.status(frameId, 'ready');
  };

  // A screen keeps where it was scrolled to when the canvas reloads it (a served site
  // reloads when its files change; the canvas listens for that, once for every screen)
  const scrollKey = `dic-scroll:${frameId}`;
  window.addEventListener('pagehide', () => {
    try { sessionStorage.setItem(scrollKey, String((document.scrollingElement || document.documentElement).scrollTop)); } catch { /* fine */ }
  });
  window.addEventListener('load', () => {
    try {
      const top = Number(sessionStorage.getItem(scrollKey));
      if (top) (document.scrollingElement || document.documentElement).scrollTop = top;
      sessionStorage.removeItem(scrollKey);
    } catch { /* fine */ }
  });

  dic.status(frameId, 'loading');
  if (document.readyState === 'complete') runSteps();
  else window.addEventListener('load', runSteps);
})();
