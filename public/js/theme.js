// Loaded in <head> so the saved theme is applied before the page is drawn.
// Three choices: light (sun), dark (moon) and default (half moon), which follows the device's own light or dark setting.
const read = () => { try { return localStorage.getItem('a2a-theme'); } catch { return null; } };
const write = (value) => { try { value ? localStorage.setItem('a2a-theme', value) : localStorage.removeItem('a2a-theme'); } catch { /* private window */ } };
const device = matchMedia('(prefers-color-scheme: dark)');
const root = document.documentElement;
const choice = () => { const saved = read(); return saved === 'dark' || saved === 'light' ? saved : 'default'; };
function apply() {
  const chosen = choice();
  root.dataset.theme = chosen === 'default' ? (device.matches ? 'dark' : 'light') : chosen;
  for (const b of document.querySelectorAll('[data-theme-set]')) b.setAttribute('aria-pressed', String(b.dataset.themeSet === chosen));
}
apply();
device.addEventListener('change', apply);
document.addEventListener('DOMContentLoaded', apply);
document.addEventListener('click', (e) => {
  const set = e.target.closest('[data-theme-set]');
  if (set) { write(set.dataset.themeSet === 'default' ? null : set.dataset.themeSet); apply(); return; }
  if (!e.target.closest('[data-theme-toggle]')) return;
  write(root.dataset.theme === 'dark' ? 'light' : 'dark');
  apply();
});
