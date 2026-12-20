'use strict';
const assert = require('assert');
const g = require('../src/main/groups');
const shot = require('../src/main/shot');

// --- groups ---
const T = (id, group) => ({ id, group: group || null });
let o = g.normalizeOrder([T(1), T(2, 7), T(3), T(4, 7), T(5)]);
assert.deepStrictEqual(o.map(t => t.id), [1, 2, 4, 3, 5], 'group members gather behind the first member');
o = g.normalizeOrder([T(1, 2), T(2, 3), T(3, 2), T(4, 3)]);
assert.deepStrictEqual(o.map(t => t.id), [1, 3, 2, 4], 'two groups both end up contiguous');
assert.deepStrictEqual(g.normalizeOrder([T(1), T(2)]).map(t => t.id), [1, 2], 'no groups: order unchanged');
assert.strictEqual(g.normalizeOrder([]).length, 0);

assert.ok(!/[\u0000-\u001f]/.test(g.cleanName('a\u0000b\nc')), 'control characters are removed');
assert.strictEqual(g.cleanName('x'.repeat(100)).length, 40, 'names are capped');
assert.strictEqual(g.cleanName(null), '');
assert.strictEqual(g.cleanColor('purple'), 'purple');
assert.strictEqual(g.cleanColor('url(javascript:1)'), 'blue', 'unknown colours fall back');

const s = g.sanitizeGroups([{ id: 1, name: 'A', color: 'red', collapsed: 1 }, { id: 1, name: 'dup' }, { id: 'x' }, null, { id: 0 }, { id: 2, color: 'nope' }]);
assert.deepStrictEqual(s, [{ id: 1, name: 'A', color: 'red', collapsed: true }, { id: 2, name: '', color: 'blue', collapsed: false }]);
assert.deepStrictEqual(g.sanitizeGroups('junk'), []);
assert.ok(g.sanitizeGroups(Array.from({ length: 100 }, (_, i) => ({ id: i + 1 }))).length <= g.MAX_GROUPS);

// --- screenshot geometry ---
const b = { x: 100, y: 90, width: 800, height: 500 };
assert.deepStrictEqual(shot.clipToView(b, { x: 150, y: 140, w: 200, h: 100 }), { x: 50, y: 50, width: 200, height: 100 });
assert.deepStrictEqual(shot.clipToView(b, { x: 0, y: 0, w: 2000, h: 2000 }), { x: 0, y: 0, width: 800, height: 500 }, 'clipped to the page');
assert.strictEqual(shot.clipToView(b, { x: 0, y: 0, w: 50, h: 50 }), null, 'selection outside the page');
assert.strictEqual(shot.clipToView(b, { x: 150, y: 140, w: 3, h: 100 }), null, 'too thin');
assert.strictEqual(shot.clipToView(b, { x: NaN, y: 0, w: 10, h: 10 }), null);
assert.strictEqual(shot.clipToView(null, { x: 1, y: 1, w: 10, h: 10 }), null);
const L = { t: 'left', bounds: { x: 0, y: 90, width: 495, height: 500 } }, R = { t: 'right', bounds: { x: 505, y: 90, width: 495, height: 500 } };
assert.strictEqual(shot.pickView([L, R], { x: 600, y: 200, w: 100, h: 100 }).t, 'right', 'the page under the middle of the selection');
assert.strictEqual(shot.pickView([L, R], { x: 100, y: 200, w: 100, h: 100 }).t, 'left');
assert.strictEqual(shot.pickView([L, R], { x: 100, y: 5, w: 10, h: 10 }), null);
assert.strictEqual(shot.fileName(new Date(2026, 11, 20, 9, 5, 7)), 'Lumen-screenshot-2026-12-20-090507.png');
console.log('groups and screenshot tests passed');
