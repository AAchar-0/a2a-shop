// Full-width photo viewer. One picture at a time, taking the whole width of the screen, with its description
// under it. Swipe (touch) or drag (mouse) left and right, or use the arrow keys. After the last picture it
// goes round to the first again, and the top shows where you are, like 3/10.
import { h } from './lib.js';

export function openViewer(images, start = 0) {
  if (!images.length) return;
  const total = images.length;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let n = Math.min(Math.max(start, 0), total - 1);

  const count = h('span', { class: 'viewer-count', 'aria-live': 'polite' });
  const img = h('img', { alt: '', draggable: false });
  const text = h('p', { class: 'viewer-text pre' });
  const slide = h('div', { class: 'viewer-slide' }, img, text);
  const stage = h('div', { class: 'viewer-stage' }, slide);
  const box = h('dialog', { class: 'viewer', 'aria-label': 'Photos' },
    h('div', { class: 'viewer-top' }, count, h('button', { type: 'button', class: 'ghost', onclick: () => end() }, 'Close')), stage);

  function draw() {
    const photo = images[n];
    img.src = photo.url;
    img.alt = photo.description || `Photo ${n + 1}`;
    text.textContent = photo.description || '';
    text.hidden = !photo.description;
    count.textContent = `${n + 1}/${total}`;
    stage.scrollTop = 0;
    // Quietly load the neighbours so the next swipe is instant.
    for (const k of [1, -1]) new Image().src = images[(n + k + total) % total].url;
  }
  function move(step) {
    n = (n + step + total) % total; // after the last picture comes the first, and the other way round
    draw();
    if (!reduce.matches && slide.animate) slide.animate([{ transform: `translateX(${step * 48}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 180, easing: 'ease-out' });
  }

  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    if (total < 2 || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag = { x: e.clientX, y: e.clientY, moving: false };
    try { stage.setPointerCapture(e.pointerId); } catch { /* not needed everywhere */ }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moving && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - drag.y)) drag.moving = true;
    if (drag.moving) slide.style.transform = `translateX(${dx}px)`;
  });
  const release = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const moved = drag.moving;
    drag = null;
    slide.style.transform = '';
    if (moved && Math.abs(dx) > Math.min(80, stage.clientWidth / 4)) move(dx < 0 ? 1 : -1);
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', () => { drag = null; slide.style.transform = ''; });

  box.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') move(1);
    else if (e.key === 'ArrowLeft') move(-1);
  });
  function end() { if (box.open) box.close(); }
  const leave = () => end();
  box.addEventListener('close', () => { box.remove(); document.documentElement.classList.remove('viewer-open'); window.removeEventListener('hashchange', leave); });
  box.addEventListener('cancel', () => {}); // the Escape key closes it normally
  window.addEventListener('hashchange', leave);
  document.body.append(box);
  document.documentElement.classList.add('viewer-open');
  box.showModal();
  draw();
}
