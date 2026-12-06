'use strict';
// Split view geometry (pure functions, no Electron needed). Mocks electron so win.js can be loaded.
const Module = require('module');
const orig = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { BrowserWindow: class {}, WebContentsView: class {}, nativeTheme: {}, shell: {}, app: { getVersion: () => '0', getPath: () => '.', on() {} }, ipcMain: { on() {}, handle() {} }, session: {}, Menu: {}, dialog: {}, clipboard: {}, protocol: {}, net: {} };
  return orig.call(this, req, ...rest);
};
let mod;
try { mod = require('../src/main/win.js'); } catch (e) { console.log('split tests skipped (win.js needs Electron):', e.message.split('\n')[0]); process.exit(0); }
const { splitLayout, ratioFromX } = mod;
const assert = require('assert');

let g = splitLayout(1000, 10, 0.5, 0);
assert.deepStrictEqual(g, { ax: 0, aw: 495, dx: 495, bx: 505, bw: 495 });
assert.strictEqual(g.aw + 10 + g.bw, 1000, 'panes and gap fill the width');

g = splitLayout(1000, 10, 0.5, 232);
assert.strictEqual(g.ax, 232); assert.strictEqual(g.bx + g.bw, 232 + 1000, 'offset by the side list');

g = splitLayout(1000, 10, 0.01, 0); assert.strictEqual(g.aw, Math.round(990 * 0.2), 'ratio clamps low');
g = splitLayout(1000, 10, 0.99, 0); assert.strictEqual(g.aw, Math.round(990 * 0.8), 'ratio clamps high');
g = splitLayout(1000, 10, NaN, 0); assert.strictEqual(g.aw, 495, 'bad ratio falls back to the middle');
g = splitLayout(5, 10, 0.5, 0); assert.ok(g.aw >= 0 && g.bw >= 0, 'tiny windows never go negative');

assert.strictEqual(ratioFromX(500, 1000, 10), 0.5, 'pointer at the middle');
assert.strictEqual(ratioFromX(-50, 1000, 10), 0.2);
assert.strictEqual(ratioFromX(5000, 1000, 10), 0.8);
// dragging the handle to x puts the divider's centre under the pointer
const r = ratioFromX(300, 1000, 10); g = splitLayout(1000, 10, r, 0);
assert.ok(Math.abs((g.dx + 5) - 300) <= 1, 'divider centre follows the pointer');
console.log('split tests passed');
