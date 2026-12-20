'use strict';
// Lumen glass UI: tabs, toolbar, omnibox, menus, sheets. Page titles and URLs are always
// written with textContent, never as HTML.
(function () {
  const L = window.lumen;
  const $ = (id) => document.getElementById(id);
  let STRIP = 92;
  const doc = document.documentElement;

  let S = { tabs: [], activeId: 0, nav: { url: '' }, isPrivate: false, caption: 'native', captionW: 144, size: [1200, 800], maximized: false };
  let settings = null;
  let downloads = [];
  let sheetKind = '';
  let editing = false;
  let dragging = false;

  // ---------- helpers ----------
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'html') el.innerHTML = v; // trusted icon markup only
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }
  function hue(str) { let x = 0; for (let i = 0; i < str.length; i++) x = (x * 31 + str.charCodeAt(i)) % 360; return x; }
  function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
  function isDark() { return !!S.isPrivate || window.matchMedia('(prefers-color-scheme: dark)').matches; }
  function fmtBytes(n) {
    if (!(n > 0)) return '';
    const u = ['B', 'KB', 'MB', 'GB']; let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)) + ' ' + u[i];
  }
  function setIcon(el, name, size) { el.innerHTML = window.icon(name, size); }
  function letterTile(host, cls) {
    return h('span', { class: cls, text: (host[0] || '?').toUpperCase() });
  }
  function tileColor(el, host) { el.style.background = 'hsl(' + hue(host) + ' 50% 42%)'; }

  // ---------- glass renderer ----------
  const canvas = $('glass');
  const G = new window.GlassRenderer(canvas);
  let needDraw = true, animUntil = 0, lastDraw = 0, dtSum = 0, dtN = 0, perfWarned = false, wasAnimating = false;

  function poke(ms) { needDraw = true; animUntil = Math.max(animUntil, performance.now() + (ms || 380)); }
  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (G.ok) G.setView(window.innerWidth, window.innerHeight, dpr);
    poke();
  }
  function readTint() {
    const v = getComputedStyle(doc).getPropertyValue('--tint').trim().replace('#', '');
    const n = parseInt(v.length === 3 ? v.replace(/(.)/g, '$1$1') : v, 16) || 0xf6f8fb;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  function applyGlassParams() {
    if (!settings) return;
    const g = settings.glass, mode = settings.glassMode;
    G.setParams({
      blur: g.blur, refr: mode === 'glass' ? g.refraction : 0, disp: mode === 'glass' ? 0.16 : 0,
      sat: g.saturation, tint: g.tint, dark: isDark() ? 1 : 0, rim: mode === 'glass' ? 1 : 0.55, tintCol: readTint()
    });
    poke();
  }
  function effectiveMode() { return (G.ok && settings) ? settings.glassMode : 'off'; }
  function applySettings() {
    if (!settings) return;
    doc.dataset.mode = effectiveMode();
    applyGlassParams();
    applyMotion();
  }
  // Liquid glass motion: a sliding glass pill under the active tab, a glow that follows the pointer, a press ripple.
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const pill = $('tabpill');
  let pillId = null, pillAnim = null, motionOn = false;
  function applyMotion() {
    const on = !!settings && settings.glassMotion !== false && !reduce.matches;
    if (on === motionOn && doc.dataset.motion === (on ? 'on' : 'off')) return;
    motionOn = on;
    doc.dataset.motion = on ? 'on' : 'off';
    if (!on && pillAnim) { pillAnim.cancel(); pillAnim = null; }
    pillId = null;
    pill.hidden = true;
    renderTabs();
  }
  if (reduce.addEventListener) reduce.addEventListener('change', applyMotion);
  function pillRect(el) {
    const a = el.getBoundingClientRect(), b = pill.parentElement.getBoundingClientRect();
    return { left: a.left - b.left, top: a.top - b.top, width: a.width, height: a.height };
  }
  function setPill(r) {
    pill.style.left = r.left + 'px'; pill.style.top = r.top + 'px';
    pill.style.width = r.width + 'px'; pill.style.height = r.height + 'px';
  }
  function movePill(animate) {
    if (!motionOn) return;
    const a = tabsEl.querySelector('[aria-selected="true"]');
    if (!a || !a.offsetWidth) { pill.hidden = true; pillId = null; return; }
    const to = pillRect(a);
    const id = a.dataset.id;
    if (!animate && pillAnim) { setPill(to); return; }
    const first = pill.hidden || pillId === null;
    const from = first ? null : pillRect(pill);
    if (pillAnim) { pillAnim.cancel(); pillAnim = null; }
    pill.hidden = false;
    setPill(to);
    const moved = from && (Math.abs(from.left - to.left) > 1 || Math.abs(from.width - to.width) > 1);
    if (animate && moved && id !== pillId) {
      const l = Math.min(from.left, to.left), rr = Math.max(from.left + from.width, to.left + to.width);
      pillAnim = pill.animate([
        { left: from.left + 'px', width: from.width + 'px', transform: 'scale(1,1)' },
        { left: l + 'px', width: (rr - l) + 'px', transform: 'scale(1,.9)', offset: .45 },
        { left: to.left + 'px', width: to.width + 'px', transform: 'scale(1,1)' }
      ], { duration: 460, easing: 'cubic-bezier(.3,.9,.3,1)' });
      pillAnim.onfinish = () => { pillAnim = null; poke(); };
      poke(560);
    } else if (animate && first) {
      pillAnim = pill.animate([{ opacity: 0, transform: 'scale(.7)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 260, easing: 'ease-out' });
      pillAnim.onfinish = () => { pillAnim = null; };
      poke(340);
    } else poke();
    if (animate || first) pillId = id;
  }
  // pointer glow and press ripple on buttons and tabs
  let glowRaf = 0, glowEv = null;
  document.addEventListener('pointermove', (e) => {
    if (!motionOn) return;
    glowEv = e;
    if (glowRaf) return;
    glowRaf = requestAnimationFrame(() => {
      glowRaf = 0;
      const t = glowEv && glowEv.target && glowEv.target.closest && glowEv.target.closest('.ib,.tab');
      if (!t) return;
      const r = t.getBoundingClientRect();
      t.style.setProperty('--px', (glowEv.clientX - r.left) + 'px');
      t.style.setProperty('--py', (glowEv.clientY - r.top) + 'px');
    });
  }, { passive: true });
  document.addEventListener('pointerdown', (e) => {
    if (!motionOn || e.button !== 0) return;
    const t = e.target.closest && e.target.closest('.ib:not(:disabled),.tab');
    if (!t || e.target.closest('.tclose')) return;
    const r = t.getBoundingClientRect();
    const wrap = h('span', { class: 'rip' });
    const dot = h('i');
    dot.style.left = (e.clientX - r.left) + 'px'; dot.style.top = (e.clientY - r.top) + 'px';
    wrap.append(dot); t.append(wrap);
    const grow = Math.max(r.width, r.height) / 10 + 2;
    dot.animate([{ transform: 'scale(.3)', opacity: .8 }, { transform: 'scale(' + grow + ')', opacity: 0 }], { duration: 620, easing: 'ease-out' }).onfinish = () => wrap.remove();
  }, true);
  function collect() {
    const out = [];
    const els = document.querySelectorAll('[data-glass]');
    for (const el of els) {
      if (out.length >= 16) break;
      if (el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden') continue;
      const op = parseFloat(cs.opacity);
      if (!(op > 0.01)) continue;
      const sc = el.offsetWidth ? r.width / el.offsetWidth : 1;
      let rad = (parseFloat(cs.borderTopLeftRadius) || 0) * sc;
      rad = Math.min(rad, r.width / 2, r.height / 2);
      out.push([r.left + r.width / 2, r.top + r.height / 2, r.width / 2, r.height / 2, rad, parseFloat(el.dataset.glass) || 0.7, Math.min(1, op)]);
    }
    return out;
  }
  function loop(now) {
    requestAnimationFrame(loop);
    if (motionOn && dragging && !pill.hidden) {
      const a = tabsEl.querySelector('[aria-selected="true"]');
      if (a) { if (pillAnim) { pillAnim.cancel(); pillAnim = null; } setPill(pillRect(a)); needDraw = true; }
    }
    if (!G.ok || doc.dataset.mode === 'off') return;
    const animating = now < animUntil;
    if (wasAnimating && !animating) needDraw = true; // one last draw in the settled state
    wasAnimating = animating;
    if (!needDraw && !animating) { lastDraw = 0; return; }
    G.setShapes(collect());
    G.draw();
    needDraw = false;
    if (animating && lastDraw) {
      dtSum += now - lastDraw; dtN++;
      if (dtN >= 45) {
        const avg = dtSum / dtN; dtSum = 0; dtN = 0;
        if (avg > 50 && !perfWarned && effectiveMode() === 'glass') { perfWarned = true; showPop($('perf')); }
      }
    }
    lastDraw = now;
  }
  G.onLost = () => { doc.dataset.mode = 'off'; toast('The graphics context was lost. Using the solid theme.'); };

  new MutationObserver(() => poke()).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'data-glass', 'style'] });
  document.addEventListener('transitionrun', () => poke(), true);
  document.addEventListener('transitionend', () => poke(60), true);
  window.addEventListener('resize', resizeCanvas);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyGlassParams);

  // ---------- popovers (glass that materializes) ----------
  function showPop(el) {
    clearTimeout(el._t);
    if (!el.hidden && el.classList.contains('in')) return;
    el.hidden = false;
    void el.offsetWidth;
    el.classList.add('in');
    poke(); requestLayout();
  }
  function hidePop(el) {
    if (el.hidden) return;
    el.classList.remove('in');
    poke();
    clearTimeout(el._t);
    el._t = setTimeout(() => { if (!el.classList.contains('in')) { el.hidden = true; poke(); requestLayout(); } }, 190);
  }
  let lastLayout = '';
  function requestLayout() {
    requestAnimationFrame(() => {
      const modal = ['menu', 'ctx', 'navmenu', 'sheet', 'shot'].some(id => !$(id).hidden);
      let mode = 'strip', extra = 0;
      if (modal) mode = 'full';
      else {
        let bottom = STRIP;
        for (const id of ['findbar', 'suggest', 'perm', 'perf', 'toast', 'dlpop', 'pwpop', 'tabpop', 'gpop']) {
          const e = $(id);
          if (!e.hidden) bottom = Math.max(bottom, e.offsetTop + e.offsetHeight + 18);
        }
        extra = Math.ceil(bottom - STRIP);
        if (extra > 0) mode = 'extra';
      }
      $('scrim').hidden = $('sheet').hidden;
      doc.classList.toggle('sheetopen', !$('sheet').hidden);
      const key = mode + ':' + extra;
      if (key !== lastLayout) { lastLayout = key; L.send('layout', { mode, extra }); }
    });
  }

  // ---------- toast ----------
  let toastT = null;
  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    showPop(el);
    clearTimeout(toastT);
    toastT = setTimeout(() => hidePop(el), 2600);
  }

  // ---------- tabs ----------
  const tabsEl = $('tabs');
  if (window.ResizeObserver) new ResizeObserver(() => { if (!dragging) movePill(false); }).observe(tabsEl);

  function favNode(t) {
    if (t.loading) return h('span', { class: 'tspin' });
    const host = hostOf(t.url);
    const box = h('span', { class: 'tfav' });
    if (t.favicon) {
      const img = h('img', { src: t.favicon, alt: '', draggable: 'false' });
      img.addEventListener('error', () => { box.textContent = (host[0] || 'N').toUpperCase(); tileColor(box, host || 'new'); img.remove(); });
      box.append(img);
    } else {
      box.textContent = host ? host[0].toUpperCase() : '';
      if (host) tileColor(box, host);
      else box.append(h('span', { html: window.icon('search', 14) }));
    }
    return box;
  }
  function makeTab(t) {
    const el = h('div', { class: 'tab', role: 'tab', tabindex: '-1' });
    el.dataset.id = String(t.id);
    el.append(h('span', { class: 'tfavslot' }), h('span', { class: 'ttitle' }), h('span', { class: 'tsound', html: window.icon('sound', 14), hidden: true }),
      h('button', { class: 'tclose', type: 'button', tabindex: '-1', 'aria-label': 'Close tab', html: window.icon('close', 14), onclick: (e) => { e.stopPropagation(); L.send('tab:close', t.id); } }));
    el.addEventListener('click', () => { if (el._dragged) { el._dragged = false; return; } L.send('tab:activate', t.id); });
    el.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); L.send('tab:close', t.id); } });
    el.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openMenu($('ctx'), [
        { label: 'Reload tab', run: () => L.send('tab:reload', t.id) },
        { label: 'Duplicate tab', run: () => L.send('tab:duplicate', t.id) },
        { label: t.muted ? 'Unmute tab' : 'Mute tab', run: () => L.send('tab:mute', { id: t.id, muted: !t.muted }) },
        { label: 'Copy tab address', enabled: !!t.url && !/^lumen:/.test(t.url), run: () => L.send('clipboard:copy', t.url) },
        { label: t.pinned ? 'Unpin tab' : 'Pin tab', run: () => L.send('tab:pin', { id: t.id, pinned: !t.pinned }) },
        ...groupMenu(t),
        { label: S.split ? 'Close split view' : (t.id === S.activeId ? 'Split view' : 'Open beside current tab'), run: () => L.send('cmd', 'split', (S.split || t.id === S.activeId) ? undefined : t.id) },
        { sep: true },
        { label: 'Close tab', run: () => L.send('tab:close', t.id) },
        { label: 'Close tabs to the right', enabled: S.tabs.findIndex(x => x.id === t.id) < S.tabs.length - 1, run: () => L.send('tab:closeRight', t.id) },
        { label: 'Close other tabs', enabled: S.tabs.length > 1, run: () => L.send('tab:closeOthers', t.id) }
      ], e.clientX, e.clientY);
    });
    el.addEventListener('keydown', (e) => {
      const i = S.tabs.findIndex(x => x.id === t.id);
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); L.send('tab:activate', t.id); }
      else if (e.key === 'Delete') { e.preventDefault(); L.send('tab:close', t.id); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const n = tabsEl.children[(i + (e.key === 'ArrowRight' ? 1 : -1) + S.tabs.length) % S.tabs.length];
        if (n) n.focus();
      }
    });
    attachDrag(el, t.id);
    return el;
  }
  function groupMenu(t) {
    if (t.pinned) return [];
    const items = [{ label: 'Add to new group', run: () => { L.send('group:set', { id: t.id, gid: 'new' }); setTimeout(() => { const g = (S.groups || []).slice(-1)[0]; const c = tabsEl.querySelector('.tab[data-id="' + t.id + '"] .tgc'); if (g && c) openGroupPop(g, c); }, 200); } }];
    for (const g of (S.groups || [])) if (g.id !== t.group) items.push({ label: 'Add to group: ' + (g.name || g.color), run: () => L.send('group:set', { id: t.id, gid: g.id }) });
    if (t.group) items.push({ label: 'Remove from group', run: () => L.send('group:set', { id: t.id, gid: null }) });
    return items;
  }
  // Screenshot: drag a rectangle over the page, then copy or save it. The page is captured by the main process, so none of this overlay is in the picture.
  const shotEl = $('shot'), shotSel = $('shotsel'), shotActs = $('shotacts');
  let shotDrag = null, shotRect = null;
  function openShot() {
    closeMenus();
    shotRect = null; shotDrag = null;
    shotSel.hidden = true; shotActs.hidden = true; shotEl.classList.remove('has');
    shotEl.hidden = false;
    requestLayout(); poke();
  }
  function closeShot(focus) {
    shotEl.hidden = true; shotDrag = null;
    requestLayout(); poke();
    if (focus) L.send('focusPage');
  }
  function sendShot(mode, r) {
    const q = r || shotRect;
    if (!q) return;
    closeShot(false);
    L.send('shot:take', { x: q.x, y: q.y, w: q.w, h: q.h, mode });
  }
  const rectOf = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
  shotEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('#shotbar,#shotacts')) return;
    shotDrag = { x: e.clientX, y: e.clientY }; shotRect = null; shotActs.hidden = true; shotSel.hidden = false;
    try { shotEl.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    e.preventDefault();
  });
  shotEl.addEventListener('pointermove', (e) => {
    if (!shotDrag) return;
    const r = rectOf(shotDrag, { x: e.clientX, y: e.clientY });
    Object.assign(shotSel.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
    shotEl.classList.add('has');
  });
  shotEl.addEventListener('pointerup', (e) => {
    if (!shotDrag) return;
    const r = rectOf(shotDrag, { x: e.clientX, y: e.clientY });
    shotDrag = null;
    if (r.w < 8 || r.h < 8) { shotSel.hidden = true; shotEl.classList.remove('has'); return; }
    shotRect = r;
    shotActs.hidden = false;
    const aw = shotActs.offsetWidth, ah = shotActs.offsetHeight;
    const below = r.y + r.h + 12 + ah < window.innerHeight;
    shotActs.style.left = Math.max(8, Math.min(window.innerWidth - aw - 8, r.x + r.w / 2 - aw / 2)) + 'px';
    shotActs.style.top = (below ? r.y + r.h + 12 : Math.max(8, r.y - ah - 12)) + 'px';
    poke();
  });
  $('shotcopy').addEventListener('click', () => sendShot('copy'));
  $('shotsave').addEventListener('click', () => sendShot('save'));
  $('shotcancel').addEventListener('click', () => closeShot(true));
  $('shotx').addEventListener('click', () => closeShot(true));
  $('shotpage').addEventListener('click', () => sendShot('copy', { x: 0, y: STRIP, w: window.innerWidth, h: Math.max(1, window.innerHeight - STRIP) }));
  document.addEventListener('keydown', (e) => {
    if (shotEl.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); closeShot(true); }
    else if (e.key === 'Enter' && shotRect) { e.preventDefault(); sendShot('copy'); }
  });

  // The little editor for a group's name and colour.
  const gpop = $('gpop'), gname = $('gname'), gcolors = $('gcolors');
  let gcur = null, gtimer = 0;
  const GCOLORS = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
  GCOLORS.forEach((c) => {
    const b = h('button', { type: 'button', class: 'gsw', role: 'radio', 'aria-label': c, 'aria-checked': 'false', title: c });
    b.style.setProperty('--c', 'var(--gc-' + c + ')');
    b.addEventListener('click', () => { if (!gcur) return; L.send('group:edit', { gid: gcur.id, color: c }); markColor(c); });
    gcolors.append(b);
  });
  function markColor(c) { Array.from(gcolors.children).forEach((b, i) => b.setAttribute('aria-checked', String(GCOLORS[i] === c))); }
  function openGroupPop(g, anchor) {
    closeMenus();
    gcur = g;
    gname.value = g.name || '';
    markColor(g.color);
    const r = anchor.getBoundingClientRect();
    gpop.style.left = Math.max(8, Math.min(window.innerWidth - 260, r.left)) + 'px';
    gpop.hidden = false;
    showPop(gpop);
    gname.focus(); gname.select();
  }
  gname.addEventListener('input', () => {
    clearTimeout(gtimer);
    gtimer = setTimeout(() => { if (gcur) L.send('group:edit', { gid: gcur.id, name: gname.value }); }, 150);
  });
  gname.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); if (gcur) L.send('group:edit', { gid: gcur.id, name: gname.value }); hidePop(gpop); L.send('focusPage'); }
  });
  $('gungroup').addEventListener('click', () => { if (gcur) L.send('group:ungroup', gcur.id); hidePop(gpop); });
  $('gclose').addEventListener('click', () => { if (gcur) L.send('group:close', gcur.id); hidePop(gpop); });
  document.addEventListener('pointerdown', (e) => { if (!gpop.hidden && !gpop.contains(e.target) && !(e.target.closest && e.target.closest('.tgc'))) hidePop(gpop); });

  function updateTab(el, t) {
    const sel = t.id === S.activeId;
    el.setAttribute('aria-selected', sel ? 'true' : 'false');
    el.tabIndex = sel ? 0 : -1;
    el.classList.toggle('sleeping', !!t.sleeping);
    el.classList.toggle('pinned', !!t.pinned);
    el.classList.toggle('insplit', !!(S.split && (t.id === S.split.a || t.id === S.split.b)));
    if (sel && !motionOn) el.dataset.glass = '0.45'; else delete el.dataset.glass;
    const g = t.group ? (S.groups || []).find(x => x.id === t.group) : null;
    const first = !!g && S.tabs.find(x => x.group === g.id) === t;
    el.classList.toggle('ingroup', !!g);
    el.classList.toggle('gfirst', first);
    el.classList.toggle('gcol', first && g.collapsed);
    el.classList.toggle('ghide', !!g && g.collapsed && !first);
    if (g) el.style.setProperty('--gc', 'var(--gc-' + g.color + ')'); else el.style.removeProperty('--gc');
    let chip = el.querySelector('.tgc');
    if (!chip) {
      chip = h('span', { class: 'tgc' });
      el.append(chip, h('span', { class: 'tgb', 'aria-hidden': 'true' }));
    }
    chip.textContent = g ? g.name : '';
    chip.title = g ? (g.name || 'Tab group') + (g.collapsed ? ' (click to expand)' : ' (click to collapse, right-click to edit)') : '';
    chip.onclick = (e) => { e.stopPropagation(); if (g) L.send('group:toggle', g.id); };
    chip.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); if (g) openGroupPop(g, chip); };
    el.title = (t.sleeping ? 'Sleeping: ' : '') + t.title;
    el.querySelector('.ttitle').textContent = t.title;
    const snd = el.querySelector('.tsound');
    snd.hidden = !(t.audible || t.muted);
    snd.classList.toggle('muted', !!t.muted);
    snd.title = t.muted ? 'Unmute tab' : 'Mute tab';
    snd.onclick = (e) => { e.stopPropagation(); L.send('tab:mute', { id: t.id, muted: !t.muted }); };
    const key = (t.loading ? 'L' : (t.favicon || ('F' + hostOf(t.url))));
    if (el._fav !== key) {
      el._fav = key;
      el.querySelector('.tfavslot').replaceWith(Object.assign(favNode(t), {}));
      const n = el.children[0]; n.classList.add('tfavslot');
    }
  }
  function renderTabs() {
    if (dragging) return;
    const existing = new Map();
    for (const el of tabsEl.children) existing.set(Number(el.dataset.id), el);
    S.tabs.forEach((t, i) => {
      let el = existing.get(t.id);
      if (!el) { el = makeTab(t); } else existing.delete(t.id);
      updateTab(el, t);
      const ref = tabsEl.children[i];
      if (ref !== el) tabsEl.insertBefore(el, ref || null);
    });
    existing.forEach(el => el.remove());
    requestAnimationFrame(() => {
      for (const el of tabsEl.children) el.toggleAttribute('data-narrow', el.offsetWidth < 74);
      const a = tabsEl.querySelector('[aria-selected="true"]');
      if (a) a.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      movePill(true);
      poke();
    });
  }

  // drag to reorder
  // The dragged tab only moves with a transform while the pointer is down; the DOM order and the
  // saved order change once, on drop. Listeners live on window, so losing pointer capture (which
  // happens whenever a node is re-parented) can no longer leave a drag stuck.
  let endDrag = null;
  function attachDrag(el, id) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.tclose')) return;
      if (endDrag) endDrag(false);
      const sibs = Array.from(tabsEl.children);
      const rects = sibs.map(n => ({ left: n.offsetLeft, w: n.offsetWidth }));
      const from = sibs.indexOf(el);
      if (from < 0) return;
      const gap = rects.length > 1 ? Math.max(0, rects[1].left - (rects[0].left + rects[0].w)) : 0;
      const step = rects[from].w + gap;
      const d = { startX: e.clientX, active: false, to: from };

      const place = (dx) => {
        const minDx = rects[0].left - rects[from].left;
        const last = rects[rects.length - 1];
        const maxDx = last.left + last.w - rects[from].w - rects[from].left;
        dx = Math.max(minDx, Math.min(maxDx, dx));
        el.style.transform = 'translateX(' + dx + 'px)';
        const center = rects[from].left + dx + rects[from].w / 2;
        let to = 0;
        rects.forEach((r, i) => { if (i !== from && r.left + r.w / 2 < center) to++; });
        const pc = S.tabs.filter(x => x.pinned).length;   // pinned tabs stay in front of the others
        const me = S.tabs.find(x => x.id === id);
        if (me && me.pinned) to = Math.min(to, pc - 1); else to = Math.max(to, pc);
        d.to = to;
        sibs.forEach((n, i) => {
          if (n === el) return;
          let shift = 0;
          if (from < to && i > from && i <= to) shift = -step;
          else if (from > to && i >= to && i < from) shift = step;
          n.style.transform = shift ? 'translateX(' + shift + 'px)' : '';
        });
        poke();
      };
      const onMove = (ev) => {
        if (ev.buttons === 0) { finish(true); return; }   // button was released somewhere we never heard about
        const dx = ev.clientX - d.startX;
        if (!d.active) {
          if (Math.abs(dx) < 5) return;
          d.active = true; dragging = true;
          el.classList.add('dragging');
          sibs.forEach(n => { if (n !== el) n.classList.add('shifting'); });
        }
        place(dx);
      };
      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      const onKey = (ev) => { if (ev.key === 'Escape') finish(false); };
      function finish(commit) {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onCancel, true);
        window.removeEventListener('blur', onCancel);
        window.removeEventListener('keydown', onKey, true);
        endDrag = null;
        const was = d.active;
        sibs.forEach(n => { n.style.transform = ''; n.classList.remove('shifting'); });
        el.classList.remove('dragging');
        dragging = false;
        if (was) {
          el._dragged = true;
          setTimeout(() => { el._dragged = false; }, 80);
          if (commit && d.to !== from) {
            const ref = sibs.filter(n => n !== el)[d.to];
            tabsEl.insertBefore(el, ref || null);
            const si = S.tabs.findIndex(t => t.id === id);
            if (si >= 0) { const [mt] = S.tabs.splice(si, 1); S.tabs.splice(d.to, 0, mt); }
            L.send('tab:move', { id, index: d.to });
          }
        }
        renderTabs();
        poke();
      }
      endDrag = finish;
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onCancel, true);
      window.addEventListener('blur', onCancel);
      window.addEventListener('keydown', onKey, true);
    });
  }

  // ---------- bookmarks bar ----------
  let barItems = [], barRev = -1, barW = 0;
  function syncBar() {
    const on = !!S.barOn;
    $('row3').hidden = !on;
    if (!on) { barRev = -1; return; }
    if (S.barRev !== barRev) {
      barRev = S.barRev;
      L.invoke('bookmarks:bar').then(items => { barItems = Array.isArray(items) ? items : []; drawBar(); });
    } else if ((S.size || [])[0] !== barW) drawBar();
  }
  function bmMenu(b, e) {
    e.preventDefault();
    openMenu($('ctx'), [
      { label: 'Open in new tab', run: () => L.send('tab:new', b.url) },
      { label: 'Hide from bar', run: () => L.send('bookmark:bar', { id: b.id, bar: false }) },
      { label: 'Remove bookmark', run: () => L.send('bookmarks:remove', b.id) }
    ], e.clientX, e.clientY + 6);
  }
  function drawBar() {
    const bar = $('bmbar');
    barW = (S.size || [])[0] || 0;
    bar.textContent = '';
    if (!barItems.length) { bar.append(h('div', { id: 'bmempty', text: 'Bookmarks you save with the star appear here.' })); poke(); requestLayout(); return; }
    const chips = barItems.map(b => {
      const host = hostOf(b.url);
      const tile = h('span', { class: 'tfav', text: (host[0] || '?').toUpperCase() });
      tileColor(tile, host || 'x');
      const el = h('button', { class: 'bm', type: 'button', title: b.title + '\n' + b.url }, tile, h('span', { class: 'bmt', text: b.title || host }));
      el.addEventListener('click', () => L.send('navTo', b.url));
      el.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); L.send('tab:new', b.url); } });
      el.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
      el.addEventListener('contextmenu', (e) => bmMenu(b, e));
      return el;
    });
    const more = h('button', { id: 'bmmore', type: 'button', 'aria-label': 'More bookmarks', title: 'More bookmarks', text: '»', hidden: true });
    bar.append(...chips, more);
    const room = bar.clientWidth - 12 - 30;
    let used = 0, firstHidden = chips.length;
    for (let i = 0; i < chips.length; i++) {
      used += chips[i].offsetWidth + 2;
      if (used > room) { firstHidden = i; break; }
    }
    if (firstHidden < chips.length) {
      // Everything that does not fit goes into the » menu.
      for (let i = firstHidden; i < chips.length; i++) chips[i].hidden = true;
      more.hidden = false;
      more.addEventListener('click', () => {
        const r = more.getBoundingClientRect();
        const rest = barItems.slice(firstHidden, firstHidden + 40).map(b => ({ label: b.title || hostOf(b.url), run: () => L.send('navTo', b.url) }));
        if (barItems.length - firstHidden > 40) rest.push({ sep: true }, { label: 'Show all bookmarks', run: () => openSheet('bookmarks') });
        openMenu($('ctx'), rest, r.right, r.bottom + 6, true);
      });
    }
    poke(); requestLayout();
  }

  // ---------- toolbar / address ----------
  const addr = $('addr'), addrwrap = $('addrwrap'), addrview = $('addrview');
  const looksLikeUrl = (s) => /^https?:\/\//i.test(s) || (!/\s/.test(s) && /^([\w-]+\.)+[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(s)) || /^localhost(:\d+)?([/?#]\S*)?$/i.test(s);

  function renderAddress() {
    if (editing) return;
    const url = S.nav.url || '';
    addrview.textContent = '';
    if (!url) { addrview.append(h('span', { class: 'ph', text: 'Search or enter address' })); return; }
    let u = null;
    try { u = new URL(url); } catch (e) { /* show raw */ }
    if (u && /^https?:$/.test(u.protocol)) {
      if (u.protocol === 'http:') addrview.append(h('span', { class: 'warnlabel', text: 'Not secure' }));
      const rest = (u.pathname + u.search + u.hash).replace(/^\/$/, '');
      addrview.append(h('span', { class: 'host', text: u.host.replace(/^www\./, '') }), h('span', { class: 'dim', text: rest }));
    } else addrview.append(h('span', { text: url }));
  }
  function renderNav() {
    const n = S.nav;
    $('back').disabled = !n.canBack;
    $('forward').disabled = !n.canFwd;
    setIcon($('reload'), n.loading ? 'stop' : 'reload');
    $('reload').setAttribute('aria-label', n.loading ? 'Stop loading' : 'Reload');
    $('star').disabled = !n.bookmarkable;
    $('star').classList.toggle('on', !!n.bookmarked);
    $('star').setAttribute('aria-pressed', n.bookmarked ? 'true' : 'false');
    $('loadbar').hidden = !n.loading;
    const z = $('zoomchip');
    z.hidden = !n.zoom || Math.abs(n.zoom - 1) < 0.01;
    if (!z.hidden) z.textContent = Math.round(n.zoom * 100) + '%';
    const lock = $('lock');
    lock.className = '';
    if (!n.url) lock.innerHTML = window.icon('search', 16);
    else if (n.secure) lock.innerHTML = window.icon('lock', 15);
    else { lock.innerHTML = window.icon('warn', 16); lock.classList.add('warn'); }
    renderAddress();
  }

  addr.addEventListener('focus', () => {
    editing = true; addrwrap.classList.add('editing');
    addr.value = S.nav.url || '';
    addr.select();
    requestAnimationFrame(() => addr.select());
  });
  addr.addEventListener('blur', () => {
    editing = false; addrwrap.classList.remove('editing');
    setTimeout(() => { if (!editing) closeSuggest(); }, 120);
    renderAddress();
  });
  addrwrap.addEventListener('pointerdown', (e) => { if (e.target !== addr) { e.preventDefault(); addr.focus(); } });

  // suggestions
  let sugItems = [], sugSel = 0, sugTimer = null, sugSeq = 0;
  const sugEl = $('suggest');
  function closeSuggest() { sugItems = []; addr.setAttribute('aria-expanded', 'false'); hidePop(sugEl); }
  function renderSuggest() {
    sugEl.textContent = '';
    sugItems.forEach((s, i) => {
      const row = h('div', { class: 'sug', role: 'option', id: 'sug' + i, 'aria-selected': i === sugSel ? 'true' : 'false' });
      row.append(h('span', { class: 'si', html: window.icon(s.kind === 'bookmark' ? 'star' : s.kind === 'history' ? 'clock' : 'search', 16) }));
      row.append(h('span', { class: 'st', text: s.title || s.url }));
      if (s.kind !== 'text' && s.title) row.append(h('span', { class: 'su', text: hostOf(s.url) }));
      row.addEventListener('pointerdown', (e) => { e.preventDefault(); commit(s.url || s.text); });
      sugEl.append(row);
    });
    if (!sugItems.length) { closeSuggest(); return; }
    const r = addrwrap.getBoundingClientRect();
    sugEl.style.left = Math.max(8, r.left) + 'px';
    sugEl.style.width = Math.min(r.width, window.innerWidth - 16) + 'px';
    addr.setAttribute('aria-expanded', 'true');
    addr.setAttribute('aria-activedescendant', 'sug' + sugSel);
    showPop(sugEl);
  }
  async function updateSuggest() {
    const q = addr.value.trim();
    const seq = ++sugSeq;
    if (!q) { closeSuggest(); return; }
    const found = (await L.invoke('suggest', q)) || [];
    if (seq !== sugSeq || !editing) return;
    const first = looksLikeUrl(q)
      ? { kind: 'text', text: q, url: q, title: 'Go to ' + q }
      : { kind: 'text', text: q, url: '', title: 'Search for “' + q + '”' };
    sugItems = [first].concat(found);
    sugSel = 0;
    renderSuggest();
  }
  function commit(text) {
    closeSuggest();
    if (text && text.trim()) L.send('navTo', text.trim());
    addr.blur();
  }
  addr.addEventListener('input', () => { clearTimeout(sugTimer); sugTimer = setTimeout(updateSuggest, 40); });
  addr.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!sugItems.length) return;
      e.preventDefault();
      sugSel = (sugSel + (e.key === 'ArrowDown' ? 1 : -1) + sugItems.length) % sugItems.length;
      renderSuggest();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const s = sugItems[sugSel];
      commit(s && s.kind !== 'text' ? s.url : addr.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (!sugEl.hidden) closeSuggest(); else { addr.blur(); L.send('focusPage'); }
    }
  });

  // buttons
  [['newtab', 'plus', 18], ['tbshow', 'chevDown', 16], ['back', 'back'], ['forward', 'forward'], ['reload', 'reload'], ['home', 'home'], ['star', 'star'], ['menubtn', 'menu'],
    ['findprev', 'chevUp', 16], ['findnext', 'chevDown', 16], ['findclose', 'close', 16], ['sheetclose', 'close']].forEach(([id, name, size]) => setIcon($(id), name, size));
  $('newtab').addEventListener('click', () => L.send('cmd', 'newTab'));
  $('tbshow').addEventListener('click', () => L.send('cmd', 'showToolbar'));
  $('reload').addEventListener('click', () => L.send('cmd', S.nav.loading ? 'stop' : 'reload'));
  $('home').addEventListener('click', () => L.send('cmd', 'home'));
  $('star').addEventListener('click', () => L.send('cmd', 'bookmark'));
  $('menubtn').addEventListener('click', () => {
    if (!$('menu').hidden) { hidePop($('menu')); return; }
    const r = $('menubtn').getBoundingClientRect();
    openMenu($('menu'), mainMenuItems(), r.right, r.bottom + 8, true);
  });

  function attachHistoryButton(btn, dir) {
    let timer = null, long = false;
    const show = async () => {
      const r = await L.invoke('nav:history');
      if (!r || !r.entries) return;
      const list = dir === 'back'
        ? r.entries.map((e, i) => ({ e, i })).slice(0, r.index).reverse()
        : r.entries.map((e, i) => ({ e, i })).slice(r.index + 1);
      if (!list.length) return;
      const b = btn.getBoundingClientRect();
      openMenu($('navmenu'), list.slice(0, 14).map(({ e, i }) => ({ label: e.title || e.url, run: () => L.send('nav:goto', i) })), b.left, b.bottom + 8);
    };
    btn.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; long = false; timer = setTimeout(() => { long = true; show(); }, 450); });
    const cancel = () => clearTimeout(timer);
    btn.addEventListener('pointerup', cancel);
    btn.addEventListener('pointerleave', cancel);
    btn.addEventListener('click', (e) => { if (long) { e.preventDefault(); long = false; return; } L.send('cmd', dir); });
    btn.addEventListener('contextmenu', (e) => { e.preventDefault(); show(); });
  }
  attachHistoryButton($('back'), 'back');
  attachHistoryButton($('forward'), 'forward');

  // ---------- menus ----------
  function mainMenuItems() {
    return [
      { label: 'New tab', key: 'Ctrl+T', run: () => L.send('cmd', 'newTab') },
      { label: 'New window', key: 'Ctrl+N', run: () => L.send('cmd', 'newWindow') },
      { label: 'New private window', key: 'Ctrl+Shift+N', run: () => L.send('cmd', 'newPrivateWindow') },
      { sep: true },
      { label: 'Bookmarks', run: () => openSheet('bookmarks') },
      { label: 'History', key: 'Ctrl+H', run: () => openSheet('history') },
      { label: 'Downloads', key: 'Ctrl+J', run: () => openSheet('downloads') },
      { sep: true },
      { label: 'Find in page', key: 'Ctrl+F', run: () => openFind() },
      { label: 'Search tabs', key: 'Ctrl+Shift+A', run: () => openTabSearch() },
      { label: 'Screenshot', key: 'Ctrl+Shift+S', run: () => L.send('cmd', 'screenshot') },
      { label: S.split ? 'Close split view' : 'Split view', key: 'Ctrl+Shift+E', run: () => L.send('cmd', 'split') },
      { zoom: true },
      { label: 'Reader view', key: 'Ctrl+Alt+R', run: () => L.send('cmd', 'reader') },
      { label: 'Print…', key: 'Ctrl+P', run: () => L.send('cmd', 'print') },
      { label: 'Developer tools', key: 'F12', run: () => L.send('cmd', 'devtools') },
      { sep: true },
      { label: 'Settings', key: 'Ctrl+,', run: () => openSheet('settings') }
    ];
  }
  function closeMenus() { ['menu', 'ctx', 'navmenu', 'dlpop', 'pwpop', 'tabpop'].forEach(id => hidePop($(id))); }
  function openMenu(el, items, x, y, alignRight) {
    closeMenus();
    el.textContent = '';
    let mi = 0;
    for (const it of items) {
      mi++;
      if (it.sep) { const sp = h('div', { class: 'msep', role: 'separator' }); sp.style.setProperty('--i', mi); el.append(sp); continue; }
      if (it.zoom) {
        const val = h('span', { class: 'zv', text: Math.round((S.nav.zoom || 1) * 100) + '%' });
        const z = (dir) => () => { L.send('cmd', 'zoom', dir); setTimeout(() => { val.textContent = Math.round((S.nav.zoom || 1) * 100) + '%'; }, 120); };
        el.append(Object.assign(h('div', { class: 'mzoom' }, h('span', { class: 'ml', text: 'Zoom' }),
          h('button', { class: 'ib sm', type: 'button', 'aria-label': 'Zoom out', text: '−', onclick: z('out') }), val,
          h('button', { class: 'ib sm', type: 'button', 'aria-label': 'Zoom in', text: '+', onclick: z('in') }),
          h('button', { class: 'ib sm', type: 'button', 'aria-label': 'Reset zoom', text: '1:1', onclick: z('reset') })), {}));
        el.lastChild.style.setProperty('--i', mi);
        continue;
      }
      el.append(Object.assign(h('button', {
        class: 'mi', type: 'button', role: 'menuitem', disabled: it.enabled === false,
        onclick: () => { hidePop(el); if (el.id === 'ctx') { if (it.id) L.send('ctx:run', it.id); } if (it.run) it.run(); }
      }, h('span', { class: 'ml', text: it.label }), it.key ? h('span', { class: 'mk', text: it.key }) : null), {}));
      el.lastChild.style.setProperty('--i', mi);
    }
    el.hidden = false;
    const w = el.offsetWidth, hh = el.offsetHeight;
    const [W, H] = S.size || [window.innerWidth, window.innerHeight];
    let left = alignRight ? x - w : x;
    left = Math.max(8, Math.min(left, W - w - 8));
    const top = Math.max(8, Math.min(y, H - hh - 8));
    el.style.left = left + 'px'; el.style.top = top + 'px';
    el.style.setProperty('--ox', (x - left) + 'px'); el.style.setProperty('--oy', (y - top) + 'px');
    showPop(el);
    const first = el.querySelector('.mi:not(:disabled)');
    if (first) first.focus({ preventScroll: true });
  }
  for (const id of ['menu', 'ctx', 'navmenu']) {
    $(id).addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const items = Array.from($(id).querySelectorAll('.mi:not(:disabled)'));
      const i = items.indexOf(document.activeElement);
      const n = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
      if (n) n.focus();
    });
  }
  document.addEventListener('contextmenu', (e) => { if (!e.target.closest('input')) e.preventDefault(); });
  document.addEventListener('pointerdown', (e) => {
    for (const id of ['menu', 'ctx', 'navmenu']) {
      const el = $(id);
      if (!el.hidden && !el.contains(e.target) && !(id === 'menu' && e.target.closest('#menubtn'))) {
        hidePop(el);
        if (id === 'ctx') L.send('ctx:close');
      }
    }
    const sh = $('sheet');
    if (!sh.hidden && !sh.contains(e.target) && !e.target.closest('#top')) closeSheet();
  }, true);

  // ---------- find ----------
  let findCase = false;
  function openFind() {
    showPop($('findbar'));
    const i = $('findinput'); i.focus(); i.select();
  }
  function closeFind() {
    if ($('findbar').hidden) return;
    hidePop($('findbar'));
    $('findcount').textContent = '';
    L.send('find:stop');
    L.send('focusPage');
  }
  function doFind(next, forward) {
    const text = $('findinput').value;
    L.send('find', { text, findNext: next, forward, matchCase: findCase });
    if (!text) $('findcount').textContent = '';
  }
  $('findinput').addEventListener('input', () => doFind(false, true));
  $('findinput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); doFind(true, !e.shiftKey); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  });
  $('findnext').addEventListener('click', () => doFind(true, true));
  $('findprev').addEventListener('click', () => doFind(true, false));
  $('findclose').addEventListener('click', closeFind);
  $('findcase').addEventListener('click', () => { findCase = !findCase; $('findcase').setAttribute('aria-pressed', String(findCase)); doFind(false, true); });

  // ---------- permission prompts ----------
  const permQueue = [];
  let permCur = null;
  function nextPerm() {
    if (permCur || !permQueue.length) return;
    permCur = permQueue.shift();
    const t = $('permtext'); t.textContent = '';
    t.append(h('b', { text: permCur.origin.replace(/^https?:\/\//, '') }), document.createTextNode(' wants to ' + permCur.label + '.'));
    $('permremwrap').hidden = !!S.isPrivate;
    showPop($('perm'));
    $('permallow').focus();
  }
  function answerPerm(allow) {
    if (!permCur) return;
    L.send('perm:answer', { id: permCur.id, allow, remember: !S.isPrivate && $('permrem').checked });
    permCur = null;
    hidePop($('perm'));
    setTimeout(nextPerm, 220);
  }
  $('permallow').addEventListener('click', () => answerPerm(true));
  $('permblock').addEventListener('click', () => answerPerm(false));
  $('perfswitch').addEventListener('click', () => { L.send('settings:set', { key: 'glassMode', value: 'frosted' }); hidePop($('perf')); toast('Switched to Frosted'); });
  $('perfdismiss').addEventListener('click', () => hidePop($('perf')));

  // ---------- sheets ----------
  const sheet = $('sheet');
  function closeSheet() {
    if (sheet.hidden) return;
    sheetKind = '';
    hidePop(sheet);
    L.send('focusPage');
  }
  $('sheetclose').addEventListener('click', closeSheet);

  function dayLabel(t) {
    const d = new Date(t), now = new Date();
    const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((startOf(now) - startOf(d)) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  }
  function siteRow(url, title, extra, onOpen, buttons) {
    const host = hostOf(url);
    const ic = letterTile(host, 'ricon'); tileColor(ic, host || 'x');
    const row = h('div', { class: 'row' }, ic,
      h('button', { class: 'rl', type: 'button', onclick: onOpen }, h('span', { class: 'rt', text: title || url }), h('span', { class: 'ru', text: url })),
      extra || null, h('div', { class: 'rbtns' }, buttons || []));
    return row;
  }
  function iconBtn(name, label, fn) {
    return h('button', { class: 'ib sm', type: 'button', 'aria-label': label, title: label, html: window.icon(name, 16), onclick: fn });
  }

  async function renderHistory(q) {
    const body = $('sheetbody'); body.textContent = '';
    const items = (await L.invoke('history:list', q || '')) || [];
    if (sheetKind !== 'history') return;
    if (!items.length) { body.append(h('div', { class: 'empty', text: q ? 'No matching history.' : 'Pages you visit will appear here.' })); return; }
    let day = '';
    for (const it of items) {
      const dl = dayLabel(it.time);
      if (dl !== day) { day = dl; body.append(h('div', { class: 'dayh', text: dl })); }
      const row = siteRow(it.url, it.title, h('span', { class: 'rtime', text: new Date(it.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }),
        () => { L.send('navTo', it.url); closeSheet(); },
        [iconBtn('close', 'Remove from history', () => { L.send('history:remove', it.url); row.remove(); })]);
      body.append(row);
    }
  }
  async function renderBookmarks() {
    const body = $('sheetbody'); body.textContent = '';
    const items = (await L.invoke('bookmarks:list')) || [];
    if (sheetKind !== 'bookmarks') return;
    if (!items.length) { body.append(h('div', { class: 'empty', text: 'Press Ctrl+D on a page to bookmark it.' })); return; }
    for (const b of items) {
      const row = siteRow(b.url, b.title, null, () => { L.send('navTo', b.url); closeSheet(); },
        [iconBtn('trash', 'Remove bookmark', () => { L.send('bookmarks:remove', b.id); row.remove(); })]);
      body.append(row);
    }
  }
  function renderDownloads() {
    if (sheetKind !== 'downloads') return;
    const body = $('sheetbody'); body.textContent = '';
    if (!downloads.length) { body.append(h('div', { class: 'empty', text: 'Files you download will appear here.' })); return; }
    for (const d of downloads) {
      const pct = d.total > 0 ? Math.min(100, Math.round(d.received / d.total * 100)) : 0;
      const state = d.state === 'completed' ? fmtBytes(d.total || d.received)
        : d.state === 'cancelled' ? 'Cancelled' : d.state === 'interrupted' ? 'Failed'
          : (fmtBytes(d.received) + (d.total ? ' of ' + fmtBytes(d.total) : ''));
      const btns = [];
      if (d.state === 'completed') { btns.push(iconBtn('external', 'Open file', () => L.send('download:act', { id: d.id, action: 'open' }))); }
      btns.push(iconBtn('folder', 'Show in folder', () => L.send('download:act', { id: d.id, action: 'show' })));
      if (d.state === 'progressing') btns.push(iconBtn('close', 'Cancel download', () => L.send('download:act', { id: d.id, action: 'cancel' })));
      else btns.push(iconBtn('trash', 'Remove from list', () => L.send('download:act', { id: d.id, action: 'remove' })));
      const info = h('div', { class: 'rl' }, h('span', { class: 'rt', text: d.name }), h('span', { class: 'ru', text: state }));
      if (d.state === 'progressing') info.append(h('div', { class: 'bar' }, (() => { const i = document.createElement('i'); i.style.width = pct + '%'; return i; })()));
      body.append(h('div', { class: 'row' }, h('span', { class: 'ricon', html: window.icon('down', 14) }), info, h('div', { class: 'rbtns' }, btns)));
    }
  }

  // ---------- download button ----------
  // Shows a ring that fills while a file downloads, a check when it is done, and a small panel
  // with the latest files. The panel opens by itself when a download starts.
  const dlbtn = $('dlbtn'), dlpop = $('dlpop'), dlprg = dlbtn.querySelector('.prg'), dldot = dlbtn.querySelector('.dldot');
  let dlKnown = null, dlUnread = 0, dlAuto = false, dlAutoT = 0;
  const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  setIcon(dlbtn.querySelector('.dlic'), 'down', 18);
  setIcon(dlbtn.querySelector('.dlck'), 'check', 18);

  function dlBounce() {
    dlbtn.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.24)' }, { transform: 'scale(.93)' }, { transform: 'scale(1)' }], { duration: 440, easing: 'ease-out' });
    const rip = h('span', { class: 'dlrip' });
    dlbtn.append(rip);
    rip.animate([{ transform: 'scale(.7)', opacity: .65 }, { transform: 'scale(1.7)', opacity: 0 }], { duration: 700, easing: 'ease-out' }).onfinish = () => rip.remove();
  }
  function dlDrop() {
    const r = dlbtn.getBoundingClientRect();
    const g = h('span', { class: 'dlghost', html: window.icon('down', 18) });
    g.style.left = (r.left + r.width / 2 - 9) + 'px';
    g.style.top = (r.top + r.height / 2 - 9) + 'px';
    document.body.append(g);
    g.animate([
      { transform: 'translateY(-34px) scale(1.8)', opacity: 0 },
      { transform: 'translateY(-12px) scale(1.3)', opacity: 1, offset: .45 },
      { transform: 'translateY(0) scale(1)', opacity: 1 }
    ], { duration: 520, easing: 'cubic-bezier(.3,.1,.2,1)' }).onfinish = () => { g.remove(); dlBounce(); };
  }
  function dlAppear() {
    dlbtn.animate([{ transform: 'scale(.2)', opacity: 0 }, { transform: 'scale(1.2)', opacity: 1, offset: .6 }, { transform: 'none', opacity: 1 }], { duration: 480, easing: 'ease-out' });
  }

  function onDownloads(list) {
    const first = dlKnown === null;
    if (first) dlKnown = new Map();
    let started = null, finished = 0;
    for (const d of list) {
      const was = dlKnown.get(d.id);
      if (was === undefined && !first && !started) started = d;
      if ((was === 'progressing' || (was === undefined && !first)) && d.state === 'completed') finished++;
      dlKnown.set(d.id, d.state);
    }
    const wasHidden = dlbtn.hidden;
    dlbtn.hidden = list.length === 0;
    if (!list.length) dlUnread = 0;
    dlUnread += finished;
    if (!dlpop.hidden) dlUnread = 0;
    const active = list.filter(d => d.state === 'progressing');
    const known = active.length > 0 && active.every(d => d.total > 0);
    const total = active.reduce((a, d) => a + d.total, 0), got = active.reduce((a, d) => a + d.received, 0);
    const pct = known && total > 0 ? Math.min(100, Math.round(got / total * 100)) : 0;
    dlbtn.dataset.state = active.length ? 'active' : (dlUnread ? 'done' : 'idle');
    dlbtn.classList.toggle('spin', active.length > 0 && !known);
    dlprg.style.strokeDashoffset = String(100 - pct);
    dldot.hidden = !dlUnread;
    const label = active.length ? 'Downloading ' + (active.length > 1 ? active.length + ' files' : active[0].name) + (known ? ', ' + pct + '%' : '') : 'Downloads (Ctrl+J)';
    dlbtn.title = label; dlbtn.setAttribute('aria-label', label);
    if (!dlbtn.hidden && !calm()) {
      if (wasHidden) dlAppear();
      if (started) dlDrop();
      else if (finished) dlBounce();
    }
    if (started) openDlPop(true);
    renderDlPop();
  }

  function renderDlPop() {
    if (dlpop.hidden) return;
    const box = $('dllist'); box.textContent = '';
    for (const d of downloads.slice(0, 4)) {
      const ext = (d.name.includes('.') ? d.name.split('.').pop() : 'file').slice(0, 4).toUpperCase();
      const tile = h('span', { class: 'ricon', text: ext });
      tile.style.background = 'hsl(' + hue(ext) + ' 50% 42%)';
      const state = d.state === 'completed' ? (fmtBytes(d.total || d.received) || 'Done') + ' · Done'
        : d.state === 'cancelled' ? 'Cancelled' : d.state === 'interrupted' ? 'Failed'
          : d.state === 'paused' ? 'Paused' : (fmtBytes(d.received) + (d.total ? ' of ' + fmtBytes(d.total) : ''));
      const main = h('div', { class: 'dlmain' }, h('span', { class: 'rt', text: d.name }), h('span', { class: 'ru', text: state }));
      if (d.state === 'progressing') {
        const fill = document.createElement('i');
        fill.style.width = (d.total > 0 ? Math.min(100, Math.round(d.received / d.total * 100)) : 0) + '%';
        main.append(h('div', { class: 'bar' }, fill));
      }
      const btns = [];
      if (d.state === 'completed') btns.push(iconBtn('external', 'Open file', () => L.send('download:act', { id: d.id, action: 'open' })));
      btns.push(iconBtn('folder', 'Show in folder', () => L.send('download:act', { id: d.id, action: 'show' })));
      if (d.state === 'progressing') btns.push(iconBtn('close', 'Cancel download', () => L.send('download:act', { id: d.id, action: 'cancel' })));
      box.append(h('div', { class: 'dli' }, tile, main, h('div', { class: 'rbtns' }, btns)));
    }
  }
  function openDlPop(auto) {
    if (dlbtn.hidden) return;
    closeMenus();
    clearTimeout(dlAutoT);
    dlAuto = !!auto;
    dlUnread = 0; dldot.hidden = true;
    if (dlbtn.dataset.state === 'done') dlbtn.dataset.state = 'idle';
    dlpop.hidden = false;
    renderDlPop();
    const r = dlbtn.getBoundingClientRect(), w = dlpop.offsetWidth;
    const W = (S.size || [window.innerWidth])[0];
    const left = Math.max(8, Math.min(r.right - w, W - w - 8));
    dlpop.style.left = left + 'px'; dlpop.style.top = (r.bottom + 8) + 'px';
    dlpop.style.setProperty('--ox', (r.left + r.width / 2 - left) + 'px');
    showPop(dlpop);
    if (auto) dlAutoT = setTimeout(() => { if (dlAuto && !dlpop.matches(':hover') && !dlpop.contains(document.activeElement)) hidePop(dlpop); }, 5200);
  }
  dlbtn.addEventListener('click', () => { if (!dlpop.hidden && dlpop.classList.contains('in')) hidePop(dlpop); else openDlPop(false); });
  dlpop.addEventListener('pointerenter', () => { dlAuto = false; clearTimeout(dlAutoT); });
  $('dlall').addEventListener('click', () => { hidePop(dlpop); openSheet('downloads'); });
  document.addEventListener('pointerdown', (e) => { if (!dlpop.hidden && !dlpop.contains(e.target) && !e.target.closest('#dlbtn')) hidePop(dlpop); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dlpop.hidden) hidePop(dlpop); });

  // ---------- saved logins ----------
  const pwbtn = $('pwbtn'), pwpop = $('pwpop');
  setIcon(pwbtn, 'key', 18);
  let pwState = { items: [], ask: null };
  const pwHost = (origin) => { try { return new URL(origin).host; } catch (e) { return origin; } };
  function renderPw() {
    const head = $('pwhead'), body = $('pwbody');
    body.textContent = '';
    const ask = pwState.ask;
    if (ask) {
      head.textContent = (ask.kind === 'update' ? 'Update password for ' : 'Save password for ') + pwHost(ask.origin) + '?';
      body.append(h('div', { class: 'pwuser', text: ask.user }),
        h('div', { class: 'pwnote', text: 'Encrypted with your system keychain. Lumen never shows it on screen.' }),
        h('div', { class: 'btnrow' },
          h('button', { class: 'btn', type: 'button', text: 'Never', title: 'Never offer for this site', onclick: () => { L.send('pw:answer', 'never'); hidePop(pwpop); } }),
          h('button', { class: 'btn', type: 'button', text: 'Not now', onclick: () => { L.send('pw:answer', 'dismiss'); hidePop(pwpop); } }),
          h('button', { class: 'btn primary', type: 'button', text: ask.kind === 'update' ? 'Update' : 'Save', onclick: () => { L.send('pw:answer', 'save'); hidePop(pwpop); } })));
      return;
    }
    head.textContent = 'Saved logins';
    if (!pwState.items.length) { body.append(h('div', { class: 'pwnote', text: 'No saved logins for this site.' })); return; }
    pwState.items.forEach((it) => {
      body.append(h('button', { class: 'pwitem', type: 'button', onclick: () => { L.send('pw:fill', it.id); hidePop(pwpop); L.send('focusPage'); } },
        h('span', { html: window.icon('key', 16) }), h('span', { text: it.user })));
    });
  }
  function openPwPop() {
    if (pwbtn.hidden) return;
    closeMenus();
    pwpop.hidden = false;
    renderPw();
    const r = pwbtn.getBoundingClientRect(), w = pwpop.offsetWidth;
    const W = (S.size || [window.innerWidth])[0];
    const left = Math.max(8, Math.min(r.right - w, W - w - 8));
    pwpop.style.left = left + 'px'; pwpop.style.top = (r.bottom + 8) + 'px';
    pwpop.style.setProperty('--ox', (r.left + r.width / 2 - left) + 'px');
    showPop(pwpop);
  }
  pwbtn.addEventListener('click', () => { if (!pwpop.hidden && pwpop.classList.contains('in')) hidePop(pwpop); else openPwPop(); });
  document.addEventListener('pointerdown', (e) => { if (!pwpop.hidden && !pwpop.contains(e.target) && !e.target.closest('#pwbtn')) hidePop(pwpop); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pwpop.hidden) hidePop(pwpop); });
  L.on('pw:state', (p) => {
    pwState = { items: p.items || [], ask: p.ask || null };
    const show = !!(pwState.items.length || pwState.ask);
    pwbtn.hidden = !show;
    pwbtn.dataset.ask = pwState.ask ? '1' : '0';
    if (!show && !pwpop.hidden) hidePop(pwpop);
    else if (pwState.ask && p.open) openPwPop();
    else if (!pwpop.hidden) renderPw();
    poke(); requestLayout();
  });

  // ---------- tab search ----------
  const tabpop = $('tabpop'), tabq = $('tabq'), tablist = $('tablist');
  let tabSel = 0, tabRows = [];
  function tabMatches(q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return S.tabs.filter((t) => { const hay = (t.title + ' ' + t.url).toLowerCase(); return words.every(w => hay.includes(w)); });
  }
  function renderTabSearch() {
    tablist.textContent = '';
    tabRows = tabMatches(tabq.value);
    if (tabSel >= tabRows.length) tabSel = Math.max(0, tabRows.length - 1);
    if (!tabRows.length) { tablist.append(h('div', { class: 'tsempty', text: 'No open tab matches.' })); return; }
    tabRows.forEach((t, i) => {
      const row = h('button', { class: 'tsi' + (t.sleeping ? ' sleeping' : ''), type: 'button', role: 'option', 'aria-selected': String(i === tabSel) },
        favNode(t), h('span', { class: 'tsm' }, h('span', { class: 'tst', text: t.title }), h('span', { class: 'tsu', text: t.url === 'lumen://newtab' ? '' : t.url })));
      row.addEventListener('click', () => pickTab(t));
      row.addEventListener('mousemove', () => { if (tabSel !== i) { tabSel = i; Array.from(tablist.children).forEach((c, j) => c.setAttribute('aria-selected', String(j === i))); } });
      tablist.append(row);
    });
  }
  function pickTab(t) { hidePop(tabpop); L.send('tab:activate', t.id); }
  function openTabSearch() {
    closeMenus();
    tabq.value = '';
    tabSel = Math.max(0, S.tabs.findIndex(t => t.id === S.activeId));
    tabpop.hidden = false;
    renderTabSearch();
    showPop(tabpop);
    tabq.focus();
    const sel = tablist.children[tabSel]; if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
  }
  tabq.addEventListener('input', () => { tabSel = 0; renderTabSearch(); });
  tabq.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!tabRows.length) return;
      e.preventDefault();
      tabSel = (tabSel + (e.key === 'ArrowDown' ? 1 : -1) + tabRows.length) % tabRows.length;
      Array.from(tablist.children).forEach((c, j) => c.setAttribute('aria-selected', String(j === tabSel)));
      const sel = tablist.children[tabSel]; if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); if (tabRows[tabSel]) pickTab(tabRows[tabSel]); }
    else if (e.key === 'Escape') { e.preventDefault(); hidePop(tabpop); L.send('focusPage'); }
  });
  document.addEventListener('pointerdown', (e) => { if (!tabpop.hidden && !tabpop.contains(e.target)) hidePop(tabpop); });

  function seg(key, options, cur, onChange) {
    const box = h('div', { class: 'seg', role: 'group' });
    options.forEach(([val, label]) => {
      const b = h('button', { type: 'button', text: label, 'aria-pressed': String(cur === val) });
      b.addEventListener('click', () => {
        Array.from(box.children).forEach(c => c.setAttribute('aria-pressed', 'false'));
        b.setAttribute('aria-pressed', 'true');
        if (onChange) onChange(val); else L.send('settings:set', { key, value: val });
      });
      box.append(b);
    });
    return box;
  }
  function toggle(label, hint, cur, key) {
    const t = h('button', { class: 'tog', type: 'button', role: 'switch', 'aria-checked': String(!!cur), 'aria-label': label });
    t.addEventListener('click', () => { const v = t.getAttribute('aria-checked') !== 'true'; t.setAttribute('aria-checked', String(v)); L.send('settings:set', { key, value: v }); });
    return h('div', { class: 'srow' }, h('div', { class: 'sl' }, label, hint ? h('small', { text: hint }) : null), t);
  }
  // Installed extensions, filled in after the page draws.
  function extensionList() {
    const box = h('div', { class: 'extlist' });
    L.invoke('extensions:list').then((list) => {
      if (!Array.isArray(list) || !list.length) { box.appendChild(h('div', { class: 'srow' }, h('div', { class: 'sl' }, 'No extensions installed', h('small', { text: 'If you just turned this on, restart Lumen first.' })))); return; }
      list.forEach((x) => {
        const row = h('div', { class: 'srow' }, h('div', { class: 'sl' }, x.name, h('small', { text: 'Version ' + x.version })),
          actionButton('Remove', () => { L.send('extensions:remove', x.id); row.remove(); }));
        box.appendChild(row);
      });
    });
    return box;
  }
  function passwordList() {
    const box = h('div', { class: 'extlist' });
    L.invoke('pw:list').then((r) => {
      if (!r) return;
      if (!r.available) {
        box.append(h('div', { class: 'srow' }, h('div', { class: 'sl' }, 'Password saving is off on this computer',
          h('small', { text: r.platform === 'linux' ? 'Lumen needs a system keychain to encrypt passwords, such as GNOME Keyring or KWallet. Install one, sign in to it and restart Lumen.' : 'The system keychain is not available, so Lumen cannot encrypt passwords.' }))));
        return;
      }
      if (!r.items.length) { box.append(h('div', { class: 'srow' }, h('div', { class: 'sl' }, 'No saved logins yet', h('small', { text: 'Sign in to a site and Lumen asks if you want to save it.' })))); return; }
      r.items.forEach((x) => {
        const row = h('div', { class: 'srow pwrow' }, h('div', { class: 'sl' }, pwHost(x.origin), h('small', { text: x.user })),
          h('span', { class: 'srowbtns' }, actionButton('Copy password', () => L.send('pw:copy', x.id)), actionButton('Remove', () => { L.send('pw:delete', x.id); row.remove(); })));
        box.append(row);
      });
      let armed = null;
      const all = actionButton('Remove all', () => {
        if (!armed) { all.textContent = 'Click again to confirm'; armed = setTimeout(() => { armed = null; all.textContent = 'Remove all'; }, 3000); return; }
        clearTimeout(armed); L.send('pw:clear'); box.textContent = '';
      });
      box.append(h('div', { class: 'srow' }, h('div', { class: 'sl', text: 'All saved logins' }), all));
    });
    return box;
  }
  function slider(label, key, min, max, step, cur, fmt, local) {
    const out = h('span', { class: 'sv', text: fmt(cur) });
    const inp = h('input', { type: 'range', min, max, step, value: cur, 'aria-label': label });
    inp.addEventListener('input', () => {
      const v = Number(inp.value);
      out.textContent = fmt(v);
      local(v);
      applyGlassParams();
      L.send('settings:set', { key, value: v });
    });
    return h('div', { class: 'srow' }, h('div', { class: 'sl', text: label }), inp, out);
  }
  function confirmButton(label, what) {
    const b = h('button', { class: 'btn danger', type: 'button', text: label });
    let armed = false, t = null;
    b.addEventListener('click', () => {
      if (!armed) { armed = true; b.textContent = 'Click again to confirm'; t = setTimeout(() => { armed = false; b.textContent = label; }, 3000); return; }
      clearTimeout(t); armed = false; b.textContent = label;
      L.send('data:clear', what);
    });
    return b;
  }
  function importRow() {
    const box = h('div', { class: 'importbtns' });
    const add = (label, source) => box.append(actionButton(label, () => L.send('import:bookmarks', source)));
    L.invoke('import:sources').then(list => {
      if (!box.isConnected && !document.body.contains(box)) return;
      (Array.isArray(list) ? list : []).forEach(x => add(x.label, x.key));
      add('From file…', 'file');
    });
    return h('div', { class: 'srow' }, h('div', { class: 'sl' }, 'Import bookmarks', h('small', { text: 'From Chrome, Edge or Brave on this PC, or from an exported bookmarks file (Firefox, Safari and others).' })), box);
  }
  function actionButton(label, fn) {
    const b = h('button', { class: 'btn', type: 'button', text: label });
    b.addEventListener('click', fn);
    return b;
  }
  function renderSettings() {
    const body = $('sheetbody'); body.textContent = '';
    if (!settings) return;
    const s = settings, g = s.glass;
    const group = (title, ...rows) => h('div', { class: 'sgroup' }, h('h3', { text: title }), rows);
    const homeInput = h('input', { class: 'sinput', type: 'text', value: s.homePage, spellcheck: 'false', 'aria-label': 'Home page' });
    homeInput.addEventListener('change', () => L.send('settings:set', { key: 'homePage', value: homeInput.value.trim() }));
    body.append(
      group('Glass',
        h('div', { class: 'srow' }, h('div', { class: 'sl' }, 'Material', h('small', { text: 'Glass bends the page behind it. Frosted only blurs, which is lighter on the GPU. Off uses solid surfaces.' })),
          seg('glassMode', [['glass', 'Glass'], ['frosted', 'Frosted'], ['off', 'Off']], s.glassMode)),
        slider('Blur', 'glass.blur', 0, 24, 1, g.blur, v => v + ' px', v => { settings.glass.blur = v; }),
        slider('Refraction', 'glass.refraction', 0, 60, 1, g.refraction, v => v + ' px', v => { settings.glass.refraction = v; }),
        slider('Saturation', 'glass.saturation', 0.8, 1.8, 0.02, g.saturation, v => Math.round(v * 100) + '%', v => { settings.glass.saturation = v; }),
        slider('Tint', 'glass.tint', 0, 0.6, 0.01, g.tint, v => Math.round(v * 100) + '%', v => { settings.glass.tint = v; }),
        toggle('Let pages scroll under the toolbar (experimental)', 'Sites with fixed headers, like YouTube, hide their top bar behind the toolbar. Off by default.', s.underlay, 'underlay')),
      group('General',
        h('div', { class: 'srow' }, h('div', { class: 'sl', text: 'Search engine' }),
          seg('searchEngine', [['duckduckgo', 'DuckDuckGo'], ['google', 'Google'], ['bing', 'Bing']], s.searchEngine)),
        h('div', { class: 'srow' }, h('div', { class: 'sl', text: 'Home page' }), homeInput),
        h('div', { class: 'srow' }, h('div', { class: 'sl', text: 'Theme' }), seg('theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], s.theme)),
        h('div', { class: 'srow' }, h('div', { class: 'sl' }, 'Default browser', h('small', { text: s.platform === 'win32' ? 'Opens Windows Settings, where you choose Lumen for web links.' : 'Sets Lumen as the app that opens web links.' })),
          actionButton('Make default', () => L.send('app:defaultBrowser'))),
        h('div', { class: 'srow' }, h('div', { class: 'sl' }, 'Updates', h('small', { text: s.platform === 'win32' ? 'Lumen checks on its own at startup. Installed copies only.' : 'Lumen checks on its own at startup. AppImage only.' })),
          h('span', { class: 'srowbtns' }, actionButton('What’s new', () => L.send('tab:new', 'lumen://whatsnew')), actionButton('Check now', () => L.send('app:checkUpdate')))),
        toggle('Show bookmarks bar', null, s.bookmarksBar, 'bookmarksBar'),
        importRow(),
        toggle('Collapse toolbar while scrolling', 'Hides the toolbar when you scroll down a page and brings it back when you scroll up. The small button next to your tabs shows it again.', s.collapseToolbar, 'collapseToolbar'),
        toggle('Liquid glass animations', 'A glass pill that slides between tabs, a glow that follows your pointer and a ripple when you press. Turns itself off if your system asks for reduced motion.', s.glassMotion, 'glassMotion'),
        toggle('Vertical tabs (experimental)', 'Shows your tabs in a list down the left side instead of a row on top.', s.verticalTabs, 'verticalTabs'),
        toggle('Restore tabs on launch', null, s.restoreSession, 'restoreSession'),
        h('div', { class: 'srow' }, h('div', { class: 'sl' }, 'Put background tabs to sleep after', h('small', { text: 'Sleeping tabs free their memory and reload when you open them.' })),
          seg('sleepMinutes', [[0, 'Never'], [10, '10 min'], [20, '20 min'], [60, '1 hour']], s.sleepMinutes))),
      group('Privacy and security',
        toggle('Block ads and trackers', 'Blocks third-party ad and tracking networks. It cannot block ads a site serves itself, such as YouTube video ads.' + (s.adblockCount ? ' Blocked ' + s.adblockCount.toLocaleString() + ' requests since Lumen started.' : ''), s.adblock, 'adblock'),
        toggle('Use secure connections when possible', 'Opens http:// addresses over https first. If a site has no https, Lumen opens it over http and tells you.', s.httpsFirst, 'httpsFirst'),
        toggle('Warn about phishing sites', 'Checks each address against a list of reported phishing sites stored on this computer. No address you visit is sent anywhere. Lumen downloads the updated list from GitHub a few times a day.', s.safeBrowsing, 'safeBrowsing')),
      group('Passwords',
        toggle('Offer to save passwords', 'Logins are encrypted with your system keychain (Windows or Linux). Lumen only fills a login when you pick it, and only on the exact site it was saved for. Anyone who can sign in to your computer as you can use the keychain, so lock your computer.', s.passwords, 'passwords'),
        passwordList()),
      group('Extensions (experimental)',
        toggle('Allow extensions', 'Add extensions from the Chrome Web Store: open chromewebstore.google.com and choose Add. Restart Lumen after changing this. Extensions can read and change the pages you visit, so add only ones you trust. They do not run in private windows, and ad blockers that rely on web request filtering may not work next to Lumen’s own blocker.', s.extensions, 'extensions'),
        s.extensions ? extensionList() : null),
      group('Browsing data',
        h('div', { class: 'srow' }, h('div', { class: 'sl', text: 'History' }), confirmButton('Clear history', 'history')),
        h('div', { class: 'srow' }, h('div', { class: 'sl', text: 'Cache' }), confirmButton('Clear cache', 'cache')),
        h('div', { class: 'srow' }, h('div', { class: 'sl' }, 'Cookies and site data', h('small', { text: 'Signs you out of websites.' })), confirmButton('Clear cookies', 'cookies')),
        h('div', { class: 'srow' }, h('div', { class: 'sl' }, 'Everything', h('small', { text: 'History, cache, cookies and saved site permissions.' })), confirmButton('Clear everything', 'all'))));
  }

  function openSheet(kind) {
    closeMenus();
    sheetKind = kind;
    const tools = $('sheettools'); tools.textContent = '';
    const titles = { history: 'History', bookmarks: 'Bookmarks', downloads: 'Downloads', settings: 'Settings' };
    $('sheettitle').textContent = titles[kind] || '';
    $('sheetbody').textContent = '';
    if (kind === 'history') {
      const inp = h('input', { class: 'sinput', type: 'search', placeholder: 'Search history', 'aria-label': 'Search history', spellcheck: 'false' });
      let t = null;
      inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => renderHistory(inp.value), 80); });
      tools.append(inp, h('button', { class: 'btn danger sm', type: 'button', text: 'Clear all', onclick: () => { L.send('history:clear'); renderHistory(''); } }));
      renderHistory('');
      showPop(sheet); inp.focus();
    } else if (kind === 'bookmarks') { renderBookmarks(); showPop(sheet); $('sheetclose').focus(); }
    else if (kind === 'downloads') {
      tools.append(h('button', { class: 'btn sm', type: 'button', text: 'Clear finished', onclick: () => L.send('downloads:clear') }));
      L.invoke('downloads:list').then(d => { if (d) downloads = d; renderDownloads(); });
      showPop(sheet); $('sheetclose').focus();
    } else if (kind === 'settings') { renderSettings(); showPop(sheet); $('sheetclose').focus(); }
  }

  // ---------- window dots (only when the OS caption buttons are off) ----------
  const DOT_GLYPH = {
    close: '<svg viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M1.8 1.8l4.4 4.4M6.2 1.8 1.8 6.2"/></svg>',
    min: '<svg viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M1.5 4h5"/></svg>',
    max: '<svg viewBox="0 0 8 8" fill="currentColor" aria-hidden="true"><path d="M1.6 1.6h3.3L1.6 4.9zM6.4 6.4H3.1l3.3-3.3z"/></svg>'
  };
  (function buildDots() {
    const box = $('dots');
    const mk = (cls, label, act, glyph) => h('button', { class: 'dot ' + cls, type: 'button', 'aria-label': label, title: label, html: DOT_GLYPH[glyph], onclick: () => L.send('window', act) });
    box.append(mk('r', 'Close window', 'close', 'close'), mk('y', 'Minimize', 'minimize', 'min'), mk('g', 'Maximize', 'maximize', 'max'));
  })();
  function renderCaption() {
    const custom = S.caption === 'custom';
    $('dots').hidden = !custom;
    $('capspace').hidden = custom;
    doc.style.setProperty('--capw', (custom ? 0 : S.captionW) + 'px');
    const g = $('dots').querySelector('.g');
    if (g) { const l = S.maximized ? 'Restore' : 'Maximize'; g.setAttribute('aria-label', l); g.title = l; }
  }

  // ---------- keyboard ----------
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!sheet.hidden) { e.preventDefault(); closeSheet(); return; }
    let any = false;
    for (const id of ['menu', 'ctx', 'navmenu']) if (!$(id).hidden) { hidePop($(id)); any = true; if (id === 'ctx') L.send('ctx:close'); }
    if (any) { e.preventDefault(); L.send('focusPage'); return; }
    if (!$('findbar').hidden) { e.preventDefault(); closeFind(); }
  });

  // ---------- messages from the main process ----------
  let lastActive = 0;
  L.on('state', (s) => {
    const prevPrivate = S.isPrivate;
    S = s;
    if (!!s.isPrivate !== !!prevPrivate || !doc.hasAttribute('data-private') && s.isPrivate) {
      if (s.isPrivate) doc.setAttribute('data-private', ''); else doc.removeAttribute('data-private');
      applyGlassParams();
    }
    if (lastActive && lastActive !== s.activeId && !$('findbar').hidden) { hidePop($('findbar')); $('findcount').textContent = ''; }
    lastActive = s.activeId;
    doc.classList.toggle('tbhide', !!s.tbHidden);
    if (s.stripH && s.stripH !== STRIP) { STRIP = s.stripH; doc.style.setProperty('--strip', STRIP + 'px'); requestLayout(); }
    doc.classList.toggle('vtabs', (s.sideW || 0) > 0);
    renderCaption();
    renderTabs();
    renderNav();
    syncBar();
  });
  L.on('frame', (f) => { G.setFrame(f); applyGlassParams(); poke(); });
  L.on('settings', (s) => { settings = s; applySettings(); if (sheetKind === 'settings' && !sheet.contains(document.activeElement)) renderSettings(); });
  L.on('downloads', (d) => { downloads = d; renderDownloads(); onDownloads(d); });
  L.on('toast', (t) => toast(t.text));
  L.on('find:result', (r) => {
    const text = $('findinput').value;
    $('findcount').textContent = !text ? '' : (r.matches ? r.active + ' of ' + r.matches : 'No matches');
  });
  L.on('perm:ask', (p) => { permQueue.push(p); nextPerm(); });
  L.on('ctx:show', (c) => openMenu($('ctx'), c.items, c.x, c.y));
  L.on('cmd', (c) => {
    if (c.name === 'focusAddress') addr.focus();
    else if (c.name === 'find') openFind();
    else if (c.name === 'tabsearch') openTabSearch();
    else if (c.name === 'screenshot') openShot();
    else if (c.name === 'panel' && ['history', 'bookmarks', 'downloads', 'settings'].includes(c.arg)) openSheet(c.arg);
  });

  // ---------- start ----------
  if (!G.ok) {
    doc.dataset.mode = 'off';
    setTimeout(() => toast('Glass needs WebGL2, which is not available here. Using the solid theme.'), 800);
  }
  resizeCanvas();
  requestAnimationFrame(loop);
  L.invoke('settings:get').then((s) => { if (s && !settings) { settings = s; applySettings(); } });
  window.__lumenReady = true;
})();
