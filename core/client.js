// Runs inside each screen's frame on the canvas (and does nothing in a page opened on
// its own). It steps the screen into its state, outlines elements, and tells the canvas
// what was selected. Framework-neutral: it reads the data-dic attribute an adapter adds.
(function () {
  'use strict';
  if (window.parent === window || !window.frameElement) return;
  const frame = window.frameElement;
  const frameId = frame.dataset.frameId;
  const dic = window.parent.__dic;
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
  const unpreview = id => {
    for (const { el, prop, old } of previews.get(id) || []) el.style[prop] = old;
    previews.delete(id);
  };
  const previewStyle = (id, source, css) => {
    unpreview(id);
    const undo = [];
    for (const el of document.querySelectorAll(`[${ATTR}="${CSS.escape(source)}"]`)) {
      for (const [prop, value] of Object.entries(css)) {
        undo.push({ el, prop, old: el.style[prop] });
        el.style[prop] = value;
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
      order.forEach((c, i) => { undo.push({ el: c, prop: 'order', old: c.style.order }); c.style.order = String(i); });
    }
    previews.set(id, undo);
  };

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

  // Pinch and ctrl-scroll zoom the canvas, not the page
  window.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    dic.zoomFromFrame(frameId, e.clientX, e.clientY, e.deltaY);
  }, { passive: false, capture: true });

  window.addEventListener('keydown', e => {
    const typing = e.target && (e.target.isContentEditable || /^(input|textarea|select)$/i.test(e.target.tagName));
    if (typing && mode === 'interact') return;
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
    for (const [i, step] of steps.entries()) {
      try {
        if (step.click || step.press) {
          // click: the element that reads this text; press: the first that matches a CSS selector
          const find = () => (step.click ? byText(step.click) : document.querySelector(step.press));
          let el = null;
          for (let t = 0; t < 20 && !el; t++) { el = find(); if (!el) await sleep(250); }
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

  dic.status(frameId, 'loading');
  if (document.readyState === 'complete') runSteps();
  else window.addEventListener('load', runSteps);
})();
