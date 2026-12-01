// The drop-down menu in the header. It is only a drop-down on small screens; on large screens the same
// links sit in the header row and this file has nothing to do.
(() => {
  const btn = document.querySelector('.menu-btn');
  const menu = document.getElementById('menu');
  if (!btn || !menu) return;
  const open = (yes) => { menu.hidden = !yes; btn.setAttribute('aria-expanded', String(yes)); };
  btn.addEventListener('click', () => open(menu.hidden));
  // Close after choosing a link or a theme, after tapping anywhere else, on Escape, and on a new page.
  menu.addEventListener('click', (e) => { if (e.target.closest('a, [data-theme-set]')) open(false); });
  document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) open(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { open(false); btn.focus(); } });
  window.addEventListener('hashchange', () => open(false));
})();
