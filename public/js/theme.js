// Loaded in <head> so the saved theme is applied before the page is drawn. Light is the default.
const read = () => { try { return localStorage.getItem('a2a-theme'); } catch { return null; } };
document.documentElement.dataset.theme = read() === 'dark' ? 'dark' : 'light';
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-theme-toggle]')) return;
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('a2a-theme', next); } catch { /* private window */ }
});
