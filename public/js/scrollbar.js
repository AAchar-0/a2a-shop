// Page scroll handle for people using a mouse: a round handle with the A2A logo that can be dragged to
// scroll the page. It has no track. Phones and tablets (touch screens) are left alone and keep their
// normal scrolling. It shows only when the page is long enough to scroll, on every page that loads this file.
(() => {
  const root = document.documentElement;
  const mouse = matchMedia('(hover: hover) and (pointer: fine)');
  const GAP = 8;            // space kept above and below the handle's travel
  let thumb = null;
  let drag = null;
  let queued = false;

  const maxScroll = () => Math.max(0, root.scrollHeight - window.innerHeight);
  // The handle travels below the sticky header, so it never covers the header buttons.
  const bounds = () => {
    const top = (document.querySelector('header')?.offsetHeight || 0) + GAP;
    const bottom = window.innerHeight - (thumb?.offsetHeight || 40) - GAP;
    return { top, bottom: Math.max(top, bottom) };
  };

  function update() {
    queued = false;
    if (!thumb) return;
    const max = maxScroll();
    thumb.hidden = !mouse.matches || max <= 1;
    if (thumb.hidden) return;
    const { top, bottom } = bounds();
    const ratio = Math.min(1, Math.max(0, window.scrollY / max));
    thumb.style.transform = `translate3d(0, ${Math.round(top + ratio * (bottom - top))}px, 0)`;
  }
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };

  function build() {
    thumb = document.createElement('div');
    thumb.className = 'scroll-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    thumb.hidden = true;
    const logo = document.createElement('span');
    logo.className = 'scroll-thumb-logo';
    thumb.append(logo);
    document.body.append(thumb);

    const end = () => { drag = null; root.classList.remove('scroll-dragging'); };
    thumb.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      drag = { y: e.clientY, from: window.scrollY };
      thumb.setPointerCapture(e.pointerId);
      root.classList.add('scroll-dragging');
    });
    thumb.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const { top, bottom } = bounds();
      if (bottom <= top) return;
      window.scrollTo({ top: drag.from + ((e.clientY - drag.y) / (bottom - top)) * maxScroll(), behavior: 'instant' });
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) thumb.addEventListener(type, end);

    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    // Pages draw their content after loading, so watch for the page getting taller or shorter.
    new ResizeObserver(schedule).observe(document.body);
    schedule();
  }

  function apply() {
    root.classList.toggle('custom-scroll', mouse.matches);
    schedule();
  }

  // Set early (before the page is drawn) so the normal scrollbar never flashes on screen.
  root.classList.toggle('custom-scroll', mouse.matches);
  mouse.addEventListener('change', apply);
  document.addEventListener('DOMContentLoaded', () => {
    try { build(); } catch { root.classList.remove('custom-scroll'); }
  });
})();
