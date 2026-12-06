// Clicking the dim area outside a pop-up closes it, the same as its own Cancel or Close button.
// A press that starts inside the pop-up and ends outside (for example while selecting text) does not close it.
(() => {
  let startedOutside = false;
  const outside = (d, x, y) => { const r = d.getBoundingClientRect(); return x < r.left || x > r.right || y < r.top || y > r.bottom; };
  document.addEventListener('pointerdown', (e) => {
    startedOutside = e.target instanceof HTMLDialogElement && e.target.open && outside(e.target, e.clientX, e.clientY);
  }, true);
  document.addEventListener('click', (e) => {
    const d = e.target;
    if (!startedOutside || !(d instanceof HTMLDialogElement) || !d.open || !outside(d, e.clientX, e.clientY)) return;
    startedOutside = false;
    const ask = new Event('cancel', { cancelable: true }); // the pop-up's own "cancel" handling runs first, as for the Escape key
    d.dispatchEvent(ask);
    if (!ask.defaultPrevented && d.open) d.close();
  });
})();
