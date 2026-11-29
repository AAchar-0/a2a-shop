// Small helpers shared by the shop and the admin pages.
// SECURITY RULE: text from users is only ever inserted as text (never innerHTML), so it cannot run as code.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export const session = { csrf: '', user: null };

export async function api(path, { method = 'GET', body, file } = {}) {
  const headers = { 'x-requested-with': 'a2a' };
  if (session.csrf) headers['x-csrf-token'] = session.csrf;
  if (body) headers['content-type'] = 'application/json';
  if (file) headers['content-type'] = file.type;
  const r = await fetch(path, { method, headers, body: file || (body && JSON.stringify(body)), credentials: 'same-origin' });
  const data = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(data?.error || 'Request failed'), { status: r.status });
  return data;
}

export const money = (n) => `KES ${Number(n).toLocaleString('en-KE')}`;
export const when = (d) => new Date(d).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' });
export const avatar = (id, large) => h('img', { class: large ? 'avatar large' : 'avatar', src: id ? `/media/avatar/${id}` : '/img/avatar.svg', alt: 'Profile picture' });

// A form that shows its own errors and cannot be double-submitted.
export function form(fields, submitLabel, onSubmit) {
  const error = h('p', { class: 'error', role: 'alert' });
  const button = h('button', { type: 'submit' }, submitLabel);
  const el = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = '';
      button.disabled = true;
      try { await onSubmit(Object.fromEntries(new FormData(el)), el); } catch (err) { error.textContent = err.message; }
      button.disabled = false;
    },
  }, fields, h('div', { class: 'row actions' }, button), error);
  return el;
}
let ids = 0;
export function field(label, name, attrs = {}) {
  const id = `f${++ids}`;
  const { tag = 'input', value, options, hint, ...rest } = attrs;
  const control = h(tag, { id, name, ...rest }, options?.map(([v, text]) => h('option', { value: String(v) }, text)));
  if (value !== undefined && value !== null) control.value = value;
  return [h('label', { for: id }, label), control, hint && h('div', { class: 'hint' }, hint)];
}
export const act = (label, fn, cls = 'ghost') => h('button', {
  type: 'button', class: cls,
  onclick: async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await fn(); } catch (err) { alert(err.message); }
    b.disabled = false;
  },
}, label);

export function footer(config) {
  document.querySelector('footer').replaceChildren(
    `© ${new Date().getFullYear()} Anade A'Acharo. Created by Anade A'Acharo · `,
    h('a', { href: config.portfolioUrl, rel: 'noopener' }, 'Portfolio'), ' · ',
    h('a', { href: config.sourceUrl, rel: 'noopener' }, 'Source code'), ' · ',
    h('a', { href: '/privacy.html' }, 'Privacy'));
}

export function chatBox(messages, mineIsStaff) {
  const box = h('div', { class: 'chat', 'aria-live': 'polite' });
  let last = 0;
  let busy = false;
  const add = (list) => {
    for (const m of list) {
      if (m.id <= last) continue;
      last = m.id;
      box.append(h('div', { class: `msg ${m.fromStaff === mineIsStaff ? 'mine' : ''}` },
        avatar(m.senderId),
        h('div', {},
          h('div', { class: 'muted' }, `${m.senderName || 'A2A Shop'} · ${when(m.createdAt)}`),
          m.itemId && h('a', { href: `#/item/${m.itemId}` }, `About: ${m.itemTitle}`),
          h('div', { class: 'pre' }, m.body))));
    }
    if (list.length) box.scrollTop = box.scrollHeight;
  };
  const refresh = async () => {
    if (busy) return;
    busy = true;
    try { add(await api(`${messages}${last ? `?after=${last}` : ''}`)); } finally { busy = false; }
  };
  return { box, refresh };
}
