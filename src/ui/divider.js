'use strict';
// The glass handle between two pages in split view. Dragging reports the pointer's screen position; the main
// process turns it into a ratio, so the handle keeps working when the pointer leaves this thin strip.
(function () {
  const grip = document.getElementById('grip');
  let drag = false, raf = 0, lastX = 0;
  const send = (c, ...a) => { try { window.lumen.send(c, ...a); } catch (e) { /* bridge unavailable */ } };
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = true; lastX = e.screenX;
    grip.classList.add('drag');
    try { grip.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    e.preventDefault();
  });
  grip.addEventListener('pointermove', (e) => {
    if (!drag) return;
    lastX = e.screenX;
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; send('split:drag', lastX); });
  });
  const end = () => { drag = false; grip.classList.remove('drag'); };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  grip.addEventListener('lostpointercapture', end);
  grip.addEventListener('dblclick', () => send('split:reset'));
})();
