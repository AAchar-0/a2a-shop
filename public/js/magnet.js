// Magnetic buttons: while a mouse pointer is over a button, the button leans a little toward it, and settles back
// when the pointer leaves. Phones (touch) and people who asked their device for less motion get nothing.
(() => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const PULL = 0.22; // how much of the pointer's distance from the centre the button follows
  const MAX = 5;     // never more than this many pixels
  let current = null;
  const rest = () => { if (current) { current.style.translate = ''; current = null; } };
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const b = e.target instanceof Element ? e.target.closest('button, a.button') : null;
    if (b !== current) rest();
    if (!b || b.disabled) return;
    current = b;
    const r = b.getBoundingClientRect();
    const dx = Math.max(-MAX, Math.min(MAX, (e.clientX - (r.left + r.width / 2)) * PULL));
    const dy = Math.max(-MAX, Math.min(MAX, (e.clientY - (r.top + r.height / 2)) * PULL));
    b.style.translate = `${dx.toFixed(1)}px ${dy.toFixed(1)}px`;
  }, { passive: true });
  document.addEventListener('pointerleave', rest);
  window.addEventListener('blur', rest);
  window.addEventListener('scroll', rest, { passive: true });
})();
