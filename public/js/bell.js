// The bell next to the menu button: a red dot when something is new, and a short list of notifications.
import { h, api, when, icon } from './lib.js';

export function createBell(base) {
  const btn = document.getElementById('bell');
  const dot = h('span', { class: 'bell-dot', hidden: true });
  btn.append(h('span', { class: 'nav-icon' }, icon('bell')), h('span', { class: 'nav-label' }, 'Alerts'), dot);
  const panel = h('div', { class: 'bell-panel', hidden: true, role: 'dialog', 'aria-label': 'Notifications' });
  document.querySelector('header').append(panel);
  let state = { unread: 0, items: [] };
  const close = () => { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  const draw = () => {
    dot.hidden = state.unread === 0;
    btn.setAttribute('aria-label', state.unread ? `Notifications, ${state.unread} new` : 'Notifications');
    panel.replaceChildren(h('strong', {}, 'Notifications'), state.items.length
      ? h('ul', { class: 'list' }, state.items.map((n) => h('li', { class: n.unread ? 'unread' : '' },
        n.link ? h('a', { href: n.link, onclick: () => { close(); if (location.hash === n.link) window.dispatchEvent(new HashChangeEvent('hashchange')); } }, n.title) : h('strong', {}, n.title),
        n.body && h('div', {}, n.body), h('div', { class: 'muted' }, when(n.createdAt)))))
      : h('p', { class: 'muted' }, 'Nothing yet.'));
  };
  async function refresh() {
    try { state = await api(base); } catch { return; }
    // The list stays as it is while it is open, so a new entry never moves under a finger.
    if (panel.hidden) draw(); else dot.hidden = true;
  }
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!panel.hidden) return close();
    panel.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    draw();
    if (state.unread) { dot.hidden = true; try { await api(`${base}/read`, { method: 'POST' }); state.unread = 0; } catch { /* try again next time */ } }
  });
  document.addEventListener('click', (e) => { if (!panel.hidden && !panel.contains(e.target)) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  window.addEventListener('hashchange', close);
  return { refresh, show(on) { btn.hidden = !on; if (!on) close(); else refresh(); } };
}
