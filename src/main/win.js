'use strict';
const path = require('path');
const groups = require('./groups');
const shot = require('./shot');
const fs = require('fs');
const { app, BrowserWindow, WebContentsView, nativeTheme, shell, clipboard, dialog } = require('electron');
const S = require('./state');
const C = require('./config');
const { Tab, NEWTAB } = require('./tab');
const ctxmenu = require('./ctxmenu');
const { prepare } = require('./session');
const { isSecureUrl } = require('./omnibox');

let nextWinId = 1;
const MAX_CLOSED = 20;

// Split view geometry. Pure, so it can be tested without Electron.
const SPLIT_MIN = 0.2, SPLIT_MAX = 0.8;
function splitLayout(avail, gap, ratio, x0) {
  const r = Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, Number.isFinite(ratio) ? ratio : 0.5));
  const usable = Math.max(0, avail - gap);
  const aw = Math.round(usable * r);
  const bw = Math.max(0, usable - aw);
  return { ax: x0, aw, dx: x0 + aw, bx: x0 + aw + gap, bw };
}
function ratioFromX(relX, avail, gap) {
  const usable = Math.max(1, avail - gap);
  return Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, (relX - gap / 2) / usable));
}

class Win {
  constructor(opts = {}) {
    this.id = nextWinId++;
    this.groups = new Map();
    this.nextGroup = 1;
    this.isPrivate = !!opts.isPrivate;
    this.partition = this.isPrivate ? 'lumen-private-' + this.id : 'persist:lumen';
    prepare(this.partition, { isPrivate: this.isPrivate });
    prepare('lumen-ui', { ui: true });

    this.tabs = [];
    this.activeId = 0;
    this.closedTabs = [];
    this.uiMode = 'strip';
    this.uiExtra = 0;
    this.htmlFs = false;
    this.closing = false;
    this.closed = false;
    this.uiReady = false;
    this.perms = new Map();
    this.permSeq = 0;
    this.ctx = null;
    this.stateTimer = null;
    this.saveTimer = null;
    this.capTimer = null;
    this.capSame = 0;
    this.lastHash = null;

    const native = C.NATIVE_CAPTION_BUTTONS;
    this.bw = new BrowserWindow(Object.assign({
      width: 1320, height: 860, minWidth: 520, minHeight: 380,
      show: false, title: C.APP_NAME, autoHideMenuBar: true,
      icon: path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
      backgroundColor: this.windowBg()
    }, native
      ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: this.symbolColor(), height: C.CAPTION_H } }
      : { frame: false }));
    this.bw.setMenuBarVisibility(false);

    this.ui = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'ui-preload.js'),
        partition: 'lumen-ui',
        contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, spellcheck: false
      }
    });
    this.ui.setBackgroundColor('#00000000');
    this.bw.contentView.addChildView(this.ui);
    this.autofill = new (require('./autofill').Autofill)(this);
    const uwc = this.ui.webContents;
    this.uiId = uwc.id;
    S.uiToWin.set(uwc.id, this);
    S.windows.add(this);

    uwc.on('before-input-event', (event, input) => { if (this.handleKey(input, event)) event.preventDefault(); });
    uwc.on('will-navigate', (e) => e.preventDefault());
    uwc.setWindowOpenHandler(() => ({ action: 'deny' }));
    uwc.on('render-process-gone', () => { this.uiReady = false; this.lastHash = null; if (!this.closed) uwc.reload(); });
    uwc.on('did-finish-load', () => {
      this.uiReady = true;
      this.lastHash = null;
      this.pushState(true);
      this.send('settings', S.view());
      this.pushPw(false);
      this.send('downloads', S.downloadSnapshot());
      if (!this.bw.isVisible() && !this.closed) { this.bw.show(); }
      if (S.startNotice) { const n = S.startNotice; S.startNotice = null; setTimeout(() => this.toast(n), 700); }
      this.captureSoon();
    });
    uwc.loadURL('lumen://app/index.html').catch(() => {});

    this.bw.on('resize', () => this.layout());
    this.bw.on('maximize', () => { this.layout(); this.pushState(); });
    this.bw.on('unmaximize', () => { this.layout(); this.pushState(); });
    this.bw.on('enter-full-screen', () => this.onFullscreenChange());
    this.bw.on('leave-full-screen', () => this.onFullscreenChange());
    this.bw.on('focus', () => this.captureSoon());
    this.bw.on('close', () => {
      const others = Array.from(S.windows).some(w => w !== this && !w.closing && !w.isPrivate);
      // The last normal window saves itself first, so tabs changed in the final moments are restored next time.
      if (!this.isPrivate && !others) Win.saveSession();
      this.closing = true;
      if (!this.isPrivate && others) Win.saveSession();
    });
    this.bw.on('closed', () => this.onClosed());

    // initial tabs
    const urls = (opts.tabs && opts.tabs.length) ? opts.tabs : [{ url: opts.url || NEWTAB }];
    const wanted = Math.max(opts.active || 0, 0);
    // Restored tabs start asleep (no page loaded) except the one that will be shown.
    for (const g of groups.sanitizeGroups(opts.groups)) { this.groups.set(g.id, g); this.nextGroup = Math.max(this.nextGroup, g.id + 1); }
    urls.forEach((t, i) => {
      const nt = this.newTab(t.url, { background: true, title: t.title, noFocus: true, pinned: !!t.pinned, sleeping: !!opts.tabs && i !== wanted });
      if (nt && Number.isInteger(t.group) && this.groups.has(t.group) && !nt.pinned) nt.group = t.group;
    });
    const idx = Math.min(wanted, this.tabs.length - 1);
    this.activate(this.tabs[idx].id, { focus: false });
    this.layout();
    this.captureTick();
  }

  // ---------- appearance ----------
  isDark() { return this.isPrivate || nativeTheme.shouldUseDarkColors; }
  windowBg() { return this.isDark() ? '#12161c' : '#eef1f5'; }
  pageBg() { return this.isDark() ? '#15181e' : '#ffffff'; }
  symbolColor() { return this.isDark() ? '#ffffff' : '#111111'; }
  updateAppearance() {
    if (this.closed) return;
    this.bw.setBackgroundColor(this.windowBg());
    if (C.NATIVE_CAPTION_BUTTONS) {
      try { this.bw.setTitleBarOverlay({ color: '#00000000', symbolColor: this.symbolColor(), height: C.CAPTION_H }); } catch (e) { /* not supported */ }
    }
    this.pushState();
  }

  // ---------- layout ----------
  isFullscreen() { return this.bw.isFullScreen() || this.htmlFs; }
  stripH() {
    if (this.tbHidden && S.settings.data.collapseToolbar) return C.STRIP_COLLAPSED;
    return C.STRIP_H + (S.settings.data.bookmarksBar ? C.BAR_H : 0);
  }
  // Collapsing toolbar: scrolling down a page hides the toolbar row, scrolling up (or anything that needs it) brings it back.
  setToolbarHidden(v) {
    v = !!v && !!S.settings.data.collapseToolbar && !this.isFullscreen() && !this.closed && this.uiMode !== 'full' && this.uiMode !== 'extra';
    if (v === !!this.tbHidden) return;
    this.tbHidden = v;
    this.tbStamp = Date.now();
    this.tbDown = 0; this.tbUp = 0;
    this.layout();
    this.tabs.forEach(t => t.applyInset());
    this.lastHash = null;
    this.captureSoon();
  }
  onPageScroll(tab, y, dy) {
    if (tab !== this.active || !S.settings.data.collapseToolbar || !Number.isFinite(y) || !Number.isFinite(dy)) return;
    if (Date.now() - (this.tbStamp || 0) < 500) return;     // the page just moved under us; ignore the echo
    if (dy > 0) { this.tbUp = 0; this.tbDown = (this.tbDown || 0) + dy; if (this.tbDown > 60 && y > 160) this.setToolbarHidden(true); }
    else if (dy < 0) { this.tbDown = 0; this.tbUp = (this.tbUp || 0) - dy; if (this.tbUp > 24 || y <= 40) this.setToolbarHidden(false); }
  }
  inset() { return (S.settings.data.underlay && !this.isFullscreen()) ? this.stripH() : 0; }
  uiHeight() {
    const [, h] = this.bw.getContentSize();
    if (this.isFullscreen()) return 0;
    if (this.uiMode === 'full') return h;
    return Math.min(h, this.stripH() + (this.uiMode === 'extra' ? this.uiExtra : 0));
  }
  // Width of the vertical tabs list, or 0 when tabs are in the top row (setting off, fullscreen, or a narrow window).
  sideW() {
    if (!S.settings.data.verticalTabs || this.isFullscreen() || this.closed) return 0;
    return this.bw.getContentSize()[0] >= 720 ? C.SIDE_W : 0;
  }
  syncSidebar(sw, h) {
    if (sw > 0 && !this.side) {
      this.side = new WebContentsView({
        webPreferences: {
          preload: path.join(__dirname, '..', 'preload', 'ui-preload.js'),
          partition: 'lumen-ui',
          contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, spellcheck: false
        }
      });
      this.side.setBackgroundColor('#00000000');
      const swc = this.side.webContents;
      this.sideId = swc.id;
      this.sideReady = false;
      S.uiToWin.set(swc.id, this);
      swc.on('before-input-event', (event, input) => { if (this.handleKey(input, event)) event.preventDefault(); });
      swc.on('will-navigate', (e) => e.preventDefault());
      swc.setWindowOpenHandler(() => ({ action: 'deny' }));
      swc.on('did-finish-load', () => { this.sideReady = true; this.pushState(true); });
      swc.loadURL('lumen://app/side.html').catch(() => {});
      this.bw.contentView.addChildView(this.side);
      this.bw.contentView.addChildView(this.ui); // the glass toolbar stays on top
    } else if (sw === 0 && this.side) {
      const v = this.side;
      this.side = null; this.sideReady = false;
      S.uiToWin.delete(this.sideId);
      try { this.bw.contentView.removeChildView(v); } catch (e) { /* already gone */ }
      try { if (!v.webContents.isDestroyed()) v.webContents.close(); } catch (e) { /* already gone */ }
    }
    if (this.side) {
      const top = this.stripH();
      this.side.setBounds({ x: 0, y: top, width: sw, height: Math.max(0, h - top) });
    }
  }
  layout() {
    if (this.closed) return;
    const [w, h] = this.bw.getContentSize();
    const full = this.isFullscreen();
    const uiH = this.uiHeight();
    const sw = this.sideW();
    this.autofill.hide();
    this.syncSidebar(sw, h);
    this.ui.setBounds({ x: 0, y: 0, width: w, height: uiH });
    this.ui.setVisible(uiH > 0);
    const a = this.active;
    const top = (S.settings.data.underlay || full) ? 0 : this.stripH();
    const sp = this.splitTabs();
    if (sp) {
      const g = this.splitGeometry(w, sw);
      const hh = Math.max(0, h - top);
      if (sp[0].view) sp[0].view.setBounds({ x: g.ax, y: top, width: g.aw, height: hh });
      if (sp[1].view) sp[1].view.setBounds({ x: g.bx, y: top, width: g.bw, height: hh });
      if (this.divider) this.divider.setBounds({ x: g.dx, y: top, width: C.SPLIT_GAP, height: hh });
    } else if (a && a.view) {
      a.view.setBounds({ x: sw, y: top, width: Math.max(0, w - sw), height: Math.max(0, h - top) });
    }
    this.pushState();
  }

  // ---------- split view ----------
  // Two tabs side by side. split = { a, b, ratio }: tab a is the left page, b the right one; the active tab is always one of them.
  splitTabs() {
    if (!this.split) return null;
    const a = this.findTab(this.split.a), b = this.findTab(this.split.b);
    return (a && b) ? [a, b] : null;
  }
  splitGeometry(w, sw) {
    const avail = Math.max(0, w - sw), gap = C.SPLIT_GAP;
    return splitLayout(avail, gap, this.split.ratio, sw);
  }
  startSplit(partnerId) {
    if (this.split || this.closed || this.isFullscreen()) return;
    const a = this.active;
    if (!a) return;
    let b = Number.isInteger(partnerId) && partnerId !== a.id ? this.findTab(partnerId) : null;
    if (!b) {
      const others = this.tabs.filter(t => t.id !== a.id);
      b = others.sort((x, y) => (y.lastActive || 0) - (x.lastActive || 0))[0] || this.newTab(NEWTAB, { background: true });
    }
    this.split = { a: a.id, b: b.id, ratio: 0.5 };
    b.ensureAwake();
    b.lastActive = Date.now();
    this.ensureDivider();
    this.bw.contentView.addChildView(b.view);
    this.bw.contentView.addChildView(this.divider);
    this.bw.contentView.addChildView(this.ui);
    this.layout();
    this.tabs.forEach(t => t.applyInset());
    this.lastHash = null;
    this.pushState();
    this.captureSoon();
  }
  endSplit() {
    if (!this.split) return;
    const sp = this.splitTabs();
    this.split = null;
    if (sp) for (const t of sp) if (t.id !== this.activeId && t.view) this.detachView(t.view);
    this.removeDivider();
    if (!this.closed) { this.layout(); this.lastHash = null; this.pushState(); this.captureSoon(); }
  }
  ensureDivider() {
    if (this.divider) return;
    this.divider = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'ui-preload.js'),
        partition: 'lumen-ui',
        contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, spellcheck: false
      }
    });
    this.divider.setBackgroundColor('#00000000');
    const dwc = this.divider.webContents;
    this.dividerId = dwc.id;
    S.uiToWin.set(dwc.id, this);
    dwc.on('will-navigate', (e) => e.preventDefault());
    dwc.setWindowOpenHandler(() => ({ action: 'deny' }));
    dwc.loadURL('lumen://app/divider.html').catch(() => {});
  }
  removeDivider() {
    const v = this.divider;
    if (!v) return;
    this.divider = null;
    S.uiToWin.delete(this.dividerId);
    try { this.bw.contentView.removeChildView(v); } catch (e) { /* already gone */ }
    try { if (!v.webContents.isDestroyed()) v.webContents.close(); } catch (e) { /* already gone */ }
  }
  splitDrag(screenX) {
    if (!this.split || !Number.isFinite(screenX)) return;
    const [w] = this.bw.getContentSize();
    const sw = this.sideW();
    const cb = this.bw.getContentBounds();
    const avail = Math.max(1, w - sw);
    this.split.ratio = ratioFromX(screenX - cb.x - sw, avail, C.SPLIT_GAP);
    this.layout();
  }
  splitReset() { if (this.split) { this.split.ratio = 0.5; this.layout(); } }
  // Clicking into the other page makes it the active tab (address bar, zoom, find all follow it).
  onPaneFocus(tab) {
    if (this.split && !this.closed && tab.id !== this.activeId && (tab.id === this.split.a || tab.id === this.split.b)) this.activate(tab.id, { focus: false });
  }
  setUiLayout(mode, extra) {
    this.uiMode = mode;
    this.uiExtra = extra;
    this.layout();
    this.captureSoon();
  }
  onFullscreenChange() {
    this.layout();
    this.tabs.forEach(t => t.applyInset());
    this.pushState();
    this.captureSoon();
  }
  setHtmlFullscreen(on) {
    this.htmlFs = on;
    if (on) { this.fsFromHtml = !this.bw.isFullScreen(); if (this.fsFromHtml) this.bw.setFullScreen(true); }
    else if (this.fsFromHtml) { this.fsFromHtml = false; this.bw.setFullScreen(false); }
    this.onFullscreenChange();
  }
  detachView(view) {
    try { this.bw.contentView.removeChildView(view); } catch (e) { /* not attached */ }
  }

  // ---------- tabs ----------
  get active() { return this.tabs.find(t => t.id === this.activeId) || null; }
  findTab(id) { return this.tabs.find(t => t.id === id) || null; }

  newTab(url, opts = {}) {
    const t = new Tab(this, { url: url || NEWTAB, title: opts.title, sleeping: !!opts.sleeping, pinned: !!opts.pinned });
    let at = this.tabs.length;
    if (opts.opener) { const i = this.tabs.indexOf(opts.opener); if (i >= 0) at = i + 1; }
    if (!t.pinned) at = Math.max(at, this.pinnedCount()); // normal tabs never open among the pinned ones
    this.tabs.splice(at, 0, t);
    if (!opts.background) {
      this.activate(t.id, { focus: !opts.noFocus });
      if (t.url === NEWTAB && !opts.noFocus) this.command('focusAddress');
    }
    this.pushState();
    this.scheduleSave();
    return t;
  }

  pinnedCount() { return this.tabs.filter(t => t.pinned).length; }
  pinTab(id, on) {
    const i = this.tabs.findIndex(t => t.id === id);
    if (i < 0) return;
    const t = this.tabs[i];
    if (t.pinned === !!on) return;
    this.tabs.splice(i, 1);
    t.pinned = !!on;
    // Pinned tabs live at the start; a tab you pin goes to the end of that group, an unpinned one to just after it.
    this.tabs.splice(this.pinnedCount(), 0, t);
    this.pushState();
    this.scheduleSave();
  }

  activate(id, opts = {}) {
    const t = this.findTab(id);
    if (!t) return;
    if (this.tbHidden) this.setToolbarHidden(false);
    if (t.group && this.groups.has(t.group) && this.groups.get(t.group).collapsed) this.groups.get(t.group).collapsed = false;
    if (this.split && id !== this.split.a && id !== this.split.b) this.endSplit();
    const prev = this.active;
    if (prev && prev !== t) {
      prev.stopFind();
      prev.lastActive = Date.now();
      if (prev.view && !this.split) this.detachView(prev.view);
    }
    this.activeId = id;
    this.autofill.hide();
    this.pushPw(false);
    t.lastActive = Date.now();
    t.ensureAwake();
    require('./extensions').selectTab(t);
    this.bw.contentView.addChildView(t.view);
    if (this.divider) this.bw.contentView.addChildView(this.divider);
    this.bw.contentView.addChildView(this.ui); // keep the glass UI on top
    this.layout();
    t.applyInset();
    t.applyZoom();
    if (opts.focus !== false && t.wc && t.url !== NEWTAB) t.wc.focus();
    this.lastHash = null;
    this.pushState();
    this.scheduleSave();
    this.captureSoon();
  }

  closeTab(id) {
    const i = this.tabs.findIndex(t => t.id === id);
    if (i < 0) return;
    const t = this.tabs[i];
    if (!this.isPrivate && /^https?:/i.test(t.url)) {
      this.closedTabs.push({ url: t.url, title: t.title });
      if (this.closedTabs.length > MAX_CLOSED) this.closedTabs.shift();
    }
    const wasActive = t.id === this.activeId;
    let partner = null;
    if (this.split && (t.id === this.split.a || t.id === this.split.b)) {
      partner = this.findTab(t.id === this.split.a ? this.split.b : this.split.a);
      this.endSplit();
    }
    this.tabs.splice(i, 1);
    t.dispose();
    this.pruneGroups();
    if (!this.tabs.length) { this.bw.close(); return; }
    if (wasActive) {
      const next = (partner && this.tabs.includes(partner)) ? partner : this.tabs[Math.min(i, this.tabs.length - 1)];
      this.activeId = 0;
      this.activate(next.id);
    }
    this.pushState();
    this.scheduleSave();
  }

  // ---------- screenshot ----------
  async takeShot(o) {
    const pages = (this.splitTabs() || [this.active]).filter(t => t && t.view && t.wc && !t.wc.isDestroyed());
    const view = shot.pickView(pages.map(t => ({ t, bounds: t.view.getBounds() })), o) || (this.active && this.active.view ? { t: this.active, bounds: this.active.view.getBounds() } : null);
    const r = view && shot.clipToView(view.bounds, o);
    if (!r) { this.toast('Select an area of the page'); return; }
    let img;
    try { img = await view.t.wc.capturePage(r); } catch (e) { img = null; }
    if (!img || img.isEmpty()) { this.toast('Could not take the screenshot'); return; }
    if (o.mode === 'copy') { clipboard.writeImage(img); this.toast('Screenshot copied'); return; }
    const res = await dialog.showSaveDialog(this.bw, { title: 'Save screenshot', defaultPath: path.join(app.getPath('pictures'), shot.fileName(new Date())), filters: [{ name: 'PNG image', extensions: ['png'] }] });
    if (res.canceled || !res.filePath) return;
    try { await fs.promises.writeFile(res.filePath, img.toPNG()); this.toast('Screenshot saved'); } catch (e) { this.toast('Could not save the screenshot'); }
  }

  // ---------- tab groups ----------
  groupTab(id, gid) {
    const t = this.findTab(id);
    if (!t || t.pinned) return;
    if (gid === 'new') {
      if (this.groups.size >= groups.MAX_GROUPS) return;
      const g = { id: this.nextGroup++, name: '', color: groups.COLORS[(this.groups.size) % groups.COLORS.length], collapsed: false };
      this.groups.set(g.id, g);
      gid = g.id;
    }
    if (gid != null && !this.groups.has(gid)) return;
    t.group = gid == null ? null : gid;
    if (gid != null) {   // the tab moves next to the group's other tabs
      const rest = this.tabs.filter(x => x !== t);
      const last = rest.filter(x => x.group === gid).pop();
      if (last) { rest.splice(rest.indexOf(last) + 1, 0, t); this.tabs = rest; }
    }
    this.tabs = groups.normalizeOrder(this.tabs);
    this.pruneGroups();
    this.pushState();
    this.scheduleSave();
  }
  editGroup(gid, o) {
    const g = this.groups.get(gid);
    if (!g || !o || typeof o !== 'object') return;
    if (typeof o.name === 'string') g.name = groups.cleanName(o.name);
    if (typeof o.color === 'string') g.color = groups.cleanColor(o.color);
    this.pushState();
    this.scheduleSave();
  }
  toggleGroup(gid, collapsed) {
    const g = this.groups.get(gid);
    if (!g) return;
    g.collapsed = typeof collapsed === 'boolean' ? collapsed : !g.collapsed;
    const act = this.active;
    if (g.collapsed && act && act.group === gid) {   // the page you are on is never hidden: move to a tab outside the group
      const other = this.tabs.find(x => x.group !== gid);
      if (other) this.activate(other.id); else g.collapsed = false;
    }
    this.pushState();
    this.scheduleSave();
  }
  ungroup(gid) {
    this.tabs.forEach(t => { if (t.group === gid) t.group = null; });
    this.pruneGroups();
    this.pushState();
    this.scheduleSave();
  }
  closeGroup(gid) { this.tabs.filter(t => t.group === gid).map(t => t.id).forEach(id => this.closeTab(id)); }
  pruneGroups() {
    const used = new Set(this.tabs.map(t => t.group).filter(Boolean));
    for (const id of Array.from(this.groups.keys())) if (!used.has(id)) this.groups.delete(id);
  }

  moveTab(id, index) {
    const i = this.tabs.findIndex(t => t.id === id);
    if (i < 0 || !Number.isInteger(index)) return;
    const [t] = this.tabs.splice(i, 1);
    const pc = this.pinnedCount();                       // other tabs only: t is out of the list
    const lo = t.pinned ? 0 : pc, hi = t.pinned ? pc : this.tabs.length;
    this.tabs.splice(Math.max(lo, Math.min(index, hi)), 0, t);
    if (t.group) {   // dropped between two tabs of another group: join it; dropped outside its own group: leave it
      const n = this.tabs[this.tabs.indexOf(t) - 1], m = this.tabs[this.tabs.indexOf(t) + 1];
      const g = (n && m && n.group && n.group === m.group) ? n.group : ((n && n.group === t.group) || (m && m.group === t.group) ? t.group : null);
      t.group = g;
    } else {
      const n = this.tabs[this.tabs.indexOf(t) - 1], m = this.tabs[this.tabs.indexOf(t) + 1];
      if (n && m && n.group && n.group === m.group) t.group = n.group;
    }
    this.tabs = groups.normalizeOrder(this.tabs);
    this.pushState();
    this.scheduleSave();
  }

  cycleTab(dir) {
    if (this.tabs.length < 2) return;
    const i = this.tabs.findIndex(t => t.id === this.activeId);
    this.activate(this.tabs[(i + dir + this.tabs.length) % this.tabs.length].id);
  }

  sleepTick() {
    const mins = S.settings.data.sleepMinutes;
    if (!mins) return;
    const cutoff = Date.now() - mins * 60000;
    for (const t of this.tabs) {
      if (t.id !== this.activeId && !(this.split && (t.id === this.split.a || t.id === this.split.b)) && t.view && t.lastActive < cutoff) t.sleep();
    }
    this.pushState();
  }

  // ---------- commands ----------
  command(name, arg) {
    const a = this.active;
    switch (name) {
      case 'newTab': this.newTab(NEWTAB); break;
      case 'closeTab': this.closeTab(Number.isInteger(arg) ? arg : this.activeId); break;
      case 'reopenTab': { const c = this.closedTabs.pop(); if (c) this.newTab(c.url, { title: c.title }); break; }
      case 'cycleTab': this.cycleTab(arg); break;
      case 'gotoTab': { const t = arg >= 9 ? this.tabs[this.tabs.length - 1] : this.tabs[arg - 1]; if (t) this.activate(t.id); break; }
      case 'showToolbar': this.setToolbarHidden(false); break;
      case 'focusAddress': if (this.tbHidden) this.setToolbarHidden(false); this.ui.webContents.focus(); this.send('cmd', { name: 'focusAddress' }); break;
      case 'find': this.ui.webContents.focus(); this.send('cmd', { name: 'find' }); break;
      case 'screenshot': if (!this.isFullscreen() && a) { this.ui.webContents.focus(); this.send('cmd', { name: 'screenshot' }); } break;
      case 'tabsearch': this.ui.webContents.focus(); this.send('cmd', { name: 'tabsearch' }); break;
      case 'panel': this.ui.webContents.focus(); this.send('cmd', { name: 'panel', arg }); break;
      case 'bookmark': if (a && /^https?:/i.test(a.url)) { const on = S.toggleBookmark(a.url, a.title); this.toast(on ? 'Bookmarked' : 'Bookmark removed'); this.pushState(); } break;
      case 'reload': if (a) a.reload(!!arg); break;
      case 'stop': if (a) a.stop(); break;
      case 'back': if (a) a.back(); break;
      case 'forward': if (a) a.forward(); break;
      case 'home': if (a) a.navigate(S.settings.data.homePage); break;
      case 'zoom': if (a) { a.setZoom(arg); } break;
      case 'fullscreen': this.bw.setFullScreen(!this.bw.isFullScreen()); break;
      case 'devtools': if (a && a.wc) a.wc.toggleDevTools(); break;
      case 'print': if (a && a.wc) a.wc.print(); break;
      case 'reader': if (a) a.toggleReader(); break;
      case 'split': if (this.split) this.endSplit(); else this.startSplit(arg); break;
      case 'newWindow': new Win({}); break;
      case 'newPrivateWindow': new Win({ isPrivate: true }); break;
      default: break;
    }
  }

  handleKey(input, event) {
    if (input.type !== 'keyDown') return false;
    const ctrl = input.control || input.meta;
    const shift = input.shift;
    const alt = input.alt;
    const k = String(input.key || '').toLowerCase();
    const run = (n, a) => { this.command(n, a); return true; };
    // Match the physical R key, so it works on any keyboard layout (Cyrillic, AltGr layouts and so on).
    if (ctrl && alt && !shift && (input.code === 'KeyR' || k === 'r')) return run('reader');
    if (ctrl && !alt && shift && (input.code === 'KeyA' || k === 'a')) return run('tabsearch');
    if (ctrl && !alt && shift && (input.code === 'KeyS' || k === 's')) return run('screenshot');
    if (ctrl && !alt && shift && (input.code === 'KeyE' || k === 'e')) return run('split');
    if (ctrl && !alt) {
      switch (k) {
        case 't': return shift ? run('reopenTab') : run('newTab');
        case 'w': return run('closeTab');
        case 'n': return shift ? run('newPrivateWindow') : run('newWindow');
        case 'l': return run('focusAddress');
        case 'f': return run('find');
        case 'd': return run('bookmark');
        case 'h': return run('panel', 'history');
        case 'j': return run('panel', 'downloads');
        case 'r': return run('reload', shift);
        case 'p': return run('print');
        case '=': case '+': return run('zoom', 'in');
        case '-': case '_': return run('zoom', 'out');
        case '0': return run('zoom', 'reset');
        case 'tab': return run('cycleTab', shift ? -1 : 1);
        case 'pageup': return run('cycleTab', -1);
        case 'pagedown': return run('cycleTab', 1);
        case ',': return run('panel', 'settings');
        case 'i': if (shift) return run('devtools'); break;
        case 'delete': if (shift) return run('panel', 'settings'); break;
        default: if (/^[1-9]$/.test(k)) return run('gotoTab', parseInt(k, 10));
      }
    }
    if (alt && !ctrl) {
      if (k === 'arrowleft') return run('back');
      if (k === 'arrowright') return run('forward');
      if (k === 'home') return run('home');
      if (k === 'd') return run('focusAddress');
    }
    if (k === 'f5') return run('reload', ctrl);
    if (k === 'f6') return run('focusAddress');
    if (k === 'f11') return run('fullscreen');
    if (k === 'f12') return run('devtools');
    if (k === 'f9') return run('reader');
    return false;
  }

  // ---------- UI messaging ----------
  send(channel, payload) {
    if (channel === 'state' && this.side && this.sideReady) {
      const sw = this.side.webContents;
      if (!sw.isDestroyed()) sw.send(channel, payload);
    }
    const wc = this.ui && this.ui.webContents;
    if (this.closed || !wc || wc.isDestroyed() || !this.uiReady) return;
    wc.send(channel, payload);
  }
  toast(text) { this.send('toast', { text }); }
  // Saved-login hints for the active tab (site usernames and a pending "save?" question, never a password).
  pushPw(open) { this.send('pw:state', Object.assign({ tabId: this.activeId, open: !!open }, require('./passwords').stateFor(this.active))); }

  snapshot() {
    const a = this.active;
    const url = a ? a.url : '';
    const f = a ? a.zoomFactor() : 1;
    let canBack = false, canFwd = false;
    if (a && a.wc) { const h = a.wc.navigationHistory; canBack = h.canGoBack(); canFwd = h.canGoForward(); }
    return {
      winId: this.id, isPrivate: this.isPrivate, sideW: this.sideW(),
      caption: C.NATIVE_CAPTION_BUTTONS ? 'native' : 'custom', captionW: C.CAPTION_W,
      maximized: this.bw.isMaximized(), fullscreen: this.isFullscreen(),
      activeId: this.activeId,
      groups: Array.from(this.groups.values()),
      split: this.splitTabs() ? { a: this.split.a, b: this.split.b } : null,
      tabs: this.tabs.map(t => t.info()),
      nav: {
        url: url === NEWTAB ? '' : url,
        canBack, canFwd, loading: !!(a && a.loading),
        secure: isSecureUrl(url),
        bookmarked: !!url && S.isBookmarked(url),
        bookmarkable: /^https?:/i.test(url),
        zoom: f
      },
      tbHidden: !!(this.tbHidden && S.settings.data.collapseToolbar), stripH: this.stripH(), barRev: S.barRev, barOn: !!S.settings.data.bookmarksBar,
      size: this.bw.getContentSize()
    };
  }
  pushState(now) {
    if (now) { clearTimeout(this.stateTimer); this.stateTimer = null; this.send('state', this.snapshot()); return; }
    if (this.stateTimer) return;
    this.stateTimer = setTimeout(() => { this.stateTimer = null; this.send('state', this.snapshot()); }, 24);
  }

  // ---------- context menu ----------
  showContext(tab, params) {
    this.onPaneFocus(tab);   // a right-click in the other split page makes it the active one first
    if (tab !== this.active) return;
    const items = ctxmenu.build(tab, params);
    if (!items.length) return;
    const top = (S.settings.data.underlay || this.isFullscreen()) ? 0 : this.stripH();
    this.ctx = { tab, params };
    this.send('ctx:show', { x: params.x + (tab.view ? tab.view.getBounds().x : this.sideW()), y: params.y + top, items });
  }
  runContext(id) {
    const c = this.ctx;
    this.ctx = null;
    if (c && this.tabs.includes(c.tab)) ctxmenu.run(this, c.tab, c.params, id);
  }

  // ---------- permissions ----------
  askPermission(origin, permission, label) {
    return new Promise((resolve) => {
      const id = ++this.permSeq;
      this.perms.set(id, resolve);
      this.send('perm:ask', { id, origin, permission, label });
    });
  }
  answerPermission(id, allow, remember) {
    const r = this.perms.get(id);
    if (r) { this.perms.delete(id); r({ allow: !!allow, remember: !!remember }); }
  }

  // ---------- glass frame capture ----------
  captureSoon() {
    if (this.closed) return;
    clearTimeout(this.capTimer);
    this.capTimer = setTimeout(() => this.captureTick(), 25);
  }
  async captureTick() {
    if (this.closed) return;
    clearTimeout(this.capTimer);
    let next = 120;
    try {
      const set = S.view();
      const a = this.active;
      const wc = a && a.wc;
      const awake = !this.bw.isMinimized() && this.bw.isVisible() && this.bw.isFocused();
      if (set.glassMode === 'off' || this.isFullscreen() || !wc || !awake || !this.uiReady) {
        next = 500;
      } else {
        const [w, h] = this.bw.getContentSize();
        const uiH = this.uiHeight();
        // Page under the toolbar: capture exactly what is behind the glass.
        // Page below the toolbar: capture the top of the page and let the shader mirror it upward.
        let pw = Math.max(1, w - this.sideW());   // the page may start to the right of the tabs list
        if (this.splitTabs()) pw = Math.max(1, a.view ? a.view.getBounds().width : pw);   // split view: only the active page is captured
        let rect, ch, mirror = 0;
        if (set.underlay) { rect = { x: 0, y: 0, width: pw, height: uiH }; ch = uiH; }
        else {
          ch = Math.max(1, Math.min(h - this.stripH(), Math.max(this.stripH(), uiH - this.stripH())));
          rect = { x: 0, y: 0, width: pw, height: ch }; mirror = this.stripH();
        }
        const img = await wc.capturePage(rect);
        if (!this.closed && this.active === a && !img.isEmpty()) {
          const scaled = img.resize({ width: Math.max(1, Math.round(w * 0.5)), quality: 'good' });
          const size = scaled.getSize();
          const buf = scaled.toBitmap(); // BGRA
          let hsh = 0, lum = 0, n = 0;
          for (let i = 0; i < buf.length - 3; i += 52) {
            const b = buf[i], g = buf[i + 1], r = buf[i + 2];
            hsh = (hsh * 31 + ((r << 16) | (g << 8) | b)) | 0;
            lum += 0.2126 * r + 0.7152 * g + 0.0722 * b; n++;
          }
          const key = hsh + ':' + size.width + 'x' + size.height;
          if (key !== this.lastHash) {
            this.lastHash = key; this.capSame = 0;
            this.send('frame', { w: size.width, h: size.height, cw: w, ch, mirror, lum: n ? lum / n / 255 : 0.5, buf });
          } else { this.capSame++; }
        }
        next = this.capSame > 8 ? 800 : (this.capSame > 2 ? 300 : 120);
      }
    } catch (e) {
      next = 600;
    }
    if (!this.closed) this.capTimer = setTimeout(() => this.captureTick(), next);
  }

  // ---------- session ----------
  sessionData() {
    const tabs = this.tabs.filter(t => /^(https?|file|lumen):/i.test(t.url));
    const act = this.active;
    const idx = Math.max(0, tabs.indexOf(act));
    const used = new Set(tabs.map(t => t.group).filter(Boolean));
    return {
      tabs: tabs.map(t => ({ url: t.url, title: t.title, pinned: !!t.pinned, group: t.group || null })), active: idx,
      groups: Array.from(this.groups.values()).filter(g => used.has(g.id))
    };
  }
  scheduleSave() {
    if (this.isPrivate) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => Win.saveSession(), 800);
  }
  static saveSession() {
    const wins = Array.from(S.windows).filter(w => !w.isPrivate && !w.closing).map(w => w.sessionData()).filter(d => d.tabs.length);
    if (!wins.length) return;
    S.sessionStore.data.windows = wins;
    S.sessionStore.save();
  }

  onClosed() {
    this.closed = true;
    clearTimeout(this.capTimer); clearTimeout(this.stateTimer); clearTimeout(this.saveTimer);
    for (const r of this.perms.values()) r({ allow: false, remember: false });
    this.perms.clear();
    this.split = null;
    try { this.removeDivider(); } catch (e) { /* ignore */ }
    this.tabs.forEach(t => { try { t.dispose(); } catch (e) { /* ignore */ } });
    this.tabs = [];
    S.windows.delete(this);
    S.uiToWin.delete(this.uiId);
    if (this.sideId) S.uiToWin.delete(this.sideId);
    if (this.dividerId) S.uiToWin.delete(this.dividerId);
    this.autofill.dispose();
  }

  // ---------- settings ----------
  static onSettingsChanged(key) {
    if (key === 'theme') nativeTheme.themeSource = S.settings.data.theme;
    for (const w of S.windows) {
      if (w.closed) continue;
      w.send('settings', S.view());
      if (key === 'collapseToolbar' && !S.settings.data.collapseToolbar) w.tbHidden = false;
      if (key === 'underlay' || key === 'bookmarksBar' || key === 'verticalTabs' || key === 'collapseToolbar') { w.layout(); w.tabs.forEach(t => t.applyInset()); w.lastHash = null; w.captureSoon(); }
      if (key === 'glassMode') { w.lastHash = null; w.captureSoon(); }
      if (key === 'theme') w.updateAppearance();
    }
  }
}

module.exports = { Win, splitLayout, ratioFromX };
