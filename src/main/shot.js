'use strict';
// Screenshot helper (pure, no Electron): turns the area the person dragged in the toolbar overlay into a rectangle inside one page view.
// bounds = the page view's rectangle in window coordinates; sel = { x, y, w, h } in the same coordinates.
const MIN = 6;

function pickView(views, sel) {
  const cx = sel.x + sel.w / 2, cy = sel.y + sel.h / 2;
  return views.find(v => v.bounds && cx >= v.bounds.x && cx <= v.bounds.x + v.bounds.width && cy >= v.bounds.y && cy <= v.bounds.y + v.bounds.height) || null;
}

function clipToView(bounds, sel) {
  const nums = [sel.x, sel.y, sel.w, sel.h];
  if (!bounds || nums.some(n => typeof n !== 'number' || !Number.isFinite(n))) return null;
  const x = Math.max(0, Math.round(sel.x - bounds.x));
  const y = Math.max(0, Math.round(sel.y - bounds.y));
  const right = Math.min(bounds.width, Math.round(sel.x + sel.w - bounds.x));
  const bottom = Math.min(bounds.height, Math.round(sel.y + sel.h - bounds.y));
  if (right - x < MIN || bottom - y < MIN) return null;
  return { x, y, width: right - x, height: bottom - y };
}

function fileName(d) {
  const p = (n) => String(n).padStart(2, '0');
  return 'Lumen-screenshot-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.png';
}

module.exports = { MIN, pickView, clipToView, fileName };
