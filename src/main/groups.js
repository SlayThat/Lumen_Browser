'use strict';
// Tab groups: pure helpers (no Electron), so they can be tested. A group is { id, name, color, collapsed }; a tab carries group = id or null.
const COLORS = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
const MAX_GROUPS = 24;

// Members of a group always sit next to each other. The first member keeps its place and the others gather behind it.
function normalizeOrder(tabs) {
  const out = [], done = new Set();
  for (const t of tabs) {
    if (!t.group) { out.push(t); continue; }
    if (done.has(t.group)) continue;
    done.add(t.group);
    for (const m of tabs) if (m.group === t.group) out.push(m);
  }
  return out;
}

const cleanName = (n) => String(n == null ? '' : n).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 40);
const cleanColor = (c) => (COLORS.includes(c) ? c : COLORS[0]);

// Saved sessions are read back from disk, so check them like any other input.
function sanitizeGroups(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const g of raw) {
    if (out.length >= MAX_GROUPS) break;
    if (!g || typeof g !== 'object' || !Number.isInteger(g.id) || g.id < 1 || out.some(x => x.id === g.id)) continue;
    out.push({ id: g.id, name: cleanName(g.name), color: cleanColor(g.color), collapsed: !!g.collapsed });
  }
  return out;
}

module.exports = { COLORS, MAX_GROUPS, normalizeOrder, cleanName, cleanColor, sanitizeGroups };
