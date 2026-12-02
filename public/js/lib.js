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

// Small line icons, built as real SVG elements (never from text), so the strict page policy allows them.
const SVG_NS = 'http://www.w3.org/2000/svg';
const EYE = ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'];
const ICONS = {
  eye: EYE, 'eye-off': [...EYE, 'M4 4l16 16'],
  home: ['M3 11.5 12 4l9 7.5', 'M5.5 10v10h4.5v-6h4v6h4.5V10'],
  user: ['M12 11.5a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5z', 'M4.5 20.5c1-3.900 3.900-5.800 7.500-5.800s6.500 1.900 7.500 5.800'],
  chat: ['M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  basket: ['M4 9h16l-1.600 10a2 2 0 0 1-2 1.700H7.600a2 2 0 0 1-2-1.700z', 'M8 9l3.200-5.500M16 9l-3.200-5.500', 'M10 13v4M14 13v4'],
  share: ['M21 5a3 3 0 1 0-6 0 3 3 0 0 0 6 0z', 'M9 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0z', 'M21 19a3 3 0 1 0-6 0 3 3 0 0 0 6 0z', 'M8.600 13.500l6.800 4M15.400 6.500l-6.800 4'],
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.9 1.9 0 0 0 3.4 0'],
  cart: ['M3 4h2.2l2.3 10.6a1 1 0 0 0 1 .8h8.6a1 1 0 0 0 1-.8L19.8 7.5H6', 'M9.5 20h.01M17 20h.01'],
};
export function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  for (const d of ICONS[name]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export const session = { csrf: '', user: null };

// The bar fixed at the bottom of phone screens. Each tab: { label, icon, href | onclick, badge, match(hash) }.
// The Ask AI tab is added in third place by the assistant when it is switched on.
let tabList = [];
let askOpen = null;
// What shows for a person: their picture in a circle when they have one, otherwise just a person outline.
export const profileIcon = (user) => (user?.hasAvatar ? avatar(user.id) : icon('user'));
// An item of the top bar: an icon with its name under it (on phones, in the drop-down, they sit side by side).
export function navItem({ href, onclick, icon: ic, label, cls = '', badge = 0, current = false }) {
  return h(href ? 'a' : 'button', { class: `nav-item ${cls}`, href, type: href ? null : 'button', onclick, 'aria-current': current && 'page' },
    h('span', { class: 'nav-icon' }, ic, badge ? h('span', { class: 'tab-badge' }, String(badge)) : null), h('span', { class: 'nav-label' }, label));
}
export const tabName = (name) => String(name || '').split(/\s+/).filter(Boolean).sort((a, b) => a.length - b.length)[0] || 'Profile';
let askShown = false; // the assistant's panel is open
// While the assistant is open, its tab is the chosen one, whatever page is underneath.
export function setAskShown(yes) { askShown = yes; markTabs(); }
function markTabs() {
  const here = location.hash.replace(/^#/, '');
  document.querySelectorAll('#tabbar .tab').forEach((el) => {
    const t = el.__tab;
    const chosen = askShown ? t?.id === 'ask-ai' : Boolean(t?.match && t.match(here));
    if (chosen) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
  });
}
function drawTabs() {
  const bar = document.getElementById('tabbar');
  if (!bar) return;
  const all = [...tabList];
  if (askOpen && all.length) all.splice(Math.min(2, all.length - 1), 0, { label: 'Ask AI', id: 'ask-ai', icon: h('img', { src: '/img/cat.svg', alt: '' }), onclick: askOpen });
  bar.replaceChildren(...all.map((t) => {
    const el = h(t.href ? 'a' : 'button', { class: 'tab', id: t.id, href: t.href, type: t.href ? null : 'button', onclick: t.onclick },
      h('span', { class: 'tab-icon' }, t.icon, t.badge ? h('span', { class: 'tab-badge' }, String(t.badge)) : null),
      h('span', { class: 'tab-label' }, t.label));
    el.__tab = t;
    return el;
  }));
  markTabs();
}
export function tabbar(tabs) { tabList = tabs; drawTabs(); }
export function setAskTab(open) { askOpen = open; drawTabs(); }
window.addEventListener('hashchange', markTabs);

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
export const SIGNS = { KES: 'KES', USD: '$', GBP: '£' };
export const foreign = (n, currency) => `${SIGNS[currency]}${Number(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const ratesCredit = () => h('a', { href: 'https://www.exchangerate-api.com', target: '_blank', rel: 'noopener noreferrer' }, 'Rates By Exchange Rate API');

// A code typed into rounded squares, one square per character. One real (invisible) box lies on top, so
// pasting, phone keyboards and screen readers work normally.
export function codeField(label, length = 6, { letters = false } = {}) {
  const id = `f${++ids}`;
  const squares = Array.from({ length }, () => h('span', { class: 'square', 'aria-hidden': 'true' }));
  const input = h('input', { id, name: 'code', required: true, autocomplete: 'one-time-code', inputmode: letters ? 'text' : 'numeric',
    autocapitalize: 'characters', spellcheck: 'false', pattern: letters ? `[A-Z2-7]{${length}}` : `[0-9]{${length}}`, title: `${length} characters` });
  const draw = () => {
    input.value = input.value.toUpperCase().replace(letters ? /[^A-Z2-7]/g : /[^0-9]/g, '').slice(0, length);
    squares.forEach((s, i) => { s.textContent = input.value[i] || ''; s.classList.toggle('next', i === Math.min(input.value.length, length - 1)); });
  };
  const box = h('div', { class: 'code' }, squares, input);
  input.addEventListener('input', () => {
    box.classList.remove('wrong');
    draw();
    // The last character sends the form by itself. The button still works too.
    if (input.value.length === length) input.form?.requestSubmit();
  });
  draw();
  return [h('label', { for: id }, label), box];
}
// "3 min ago" for a time that is close, so "last seen" reads at a glance.
export function ago(d) {
  const s = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} days ago`;
}
export const when = (d) => new Date(d).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' });
export const avatar = (id, large) => h('img', { class: large ? 'avatar large' : 'avatar', src: id ? `/media/avatar/${id}` : '/img/avatar.svg', alt: 'Profile picture' });

// A form that shows its own errors and cannot be double-submitted.
export function form(fields, submitLabel, onSubmit) {
  const error = h('p', { class: 'error', role: 'alert' });
  const button = h('button', { type: 'submit' }, submitLabel);
  const el = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (button.disabled) return;
      error.textContent = '';
      button.disabled = true;
      try { await onSubmit(Object.fromEntries(new FormData(el)), el); } catch (err) {
        error.textContent = err.message;
        // A wrong code turns its boxes red and shakes them; the person can type again straight away.
        const code = el.querySelector('.code');
        if (code && el.querySelector('input[name="code"]')?.value) {
          code.classList.remove('wrong'); void code.offsetWidth; code.classList.add('wrong');
          const box = el.querySelector('input[name="code"]'); box.value = ''; box.dispatchEvent(new Event('input', { bubbles: false })); code.classList.add('wrong'); box.focus();
        }
      }
      button.disabled = false;
    },
  }, fields, h('div', { class: 'row actions' }, button), error);
  // After a reset (for example once a password was changed), any password that was shown goes back to hidden.
  el.addEventListener('reset', () => el.querySelectorAll('.pw-toggle[aria-pressed="true"]').forEach((b) => b.click()));
  return el;
}
// A password box with an eye button that shows or hides what has been typed.
function withEye(control) {
  const toggle = h('button', { type: 'button', class: 'pw-toggle', 'aria-label': 'Show password', 'aria-pressed': 'false', title: 'Show password' }, icon('eye'));
  toggle.addEventListener('click', () => {
    const reveal = control.type === 'password';
    control.type = reveal ? 'text' : 'password';
    const text = reveal ? 'Hide password' : 'Show password';
    toggle.setAttribute('aria-pressed', String(reveal));
    toggle.setAttribute('aria-label', text);
    toggle.title = text;
    toggle.replaceChildren(icon(reveal ? 'eye-off' : 'eye'));
  });
  return h('div', { class: 'pw' }, control, toggle);
}
let ids = 0;
export function field(label, name, attrs = {}) {
  const id = `f${++ids}`;
  const { tag = 'input', value, options, hint, ...rest } = attrs;
  const control = h(tag, { id, name, ...rest }, options?.map(([v, text]) => h('option', { value: String(v) }, text)));
  if (value !== undefined && value !== null) control.value = value;
  return [h('label', { for: id }, label), rest.type === 'password' ? withEye(control) : control, hint && h('div', { class: 'hint' }, hint)];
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

// kind: 'customer' (also for visitors), 'admin' (admins, supervisors, main admin) or 'deliverer': each sees only its own privacy page.
export function footer(config, kind = 'customer') {
  document.querySelector('footer').replaceChildren(
    `© ${new Date().getFullYear()} Anade A'Acharo · `,
    h('a', { href: config.portfolioUrl, rel: 'noopener' }, 'Portfolio'), ' · ',
    h('a', { href: config.sourceUrl, rel: 'noopener' }, 'Source code'), ' · ',
    h('a', { href: { admin: '/privacy-admins.html', deliverer: '/privacy-deliverers.html' }[kind] || '/privacy.html' }, 'Privacy'));
}

// A delivery location: a link that opens it in Google Maps, and a button that shares or copies that link.
export const mapUrl = (lat, lon) => `https://www.google.com/maps/search/?api=1&query=${Number(lat)},${Number(lon)}`;
export function locationLinks(lat, lon) {
  const url = mapUrl(lat, lon);
  const said = h('span', { class: 'muted', 'aria-live': 'polite' });
  return h('div', { class: 'row loc-box' }, h('a', { class: 'button ghost', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Open location'),
    act('Share location', async () => {
      if (navigator.share) { await navigator.share({ title: 'Delivery location', url }).catch(() => {}); return; }
      await navigator.clipboard.writeText(url);
      said.textContent = 'Link copied';
    }), said);
}

// A live map in a rounded square. The marker is at (lat, lon); other points only widen the view.
export function mapBox(lat, lon, others = []) {
  const pts = [[lat, lon], ...others.map((o) => [o.lat, o.lon])];
  const lats = pts.map((p) => p[0]), lons = pts.map((p) => p[1]);
  const area = [Math.min(...lons) - 0.004, Math.min(...lats) - 0.0025, Math.max(...lons) + 0.004, Math.max(...lats) + 0.0025].map((n) => n.toFixed(6)).join(',');
  return h('div', { class: 'loc-box' }, h('iframe', { title: 'Map', loading: 'lazy', sandbox: 'allow-scripts allow-same-origin',
    src: `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(area)}&layer=mapnik&marker=${Number(lat)}%2C${Number(lon)}` }));
}
// The digits of a code in rounded squares.
export const codeDigits = (code) => h('div', { class: 'code-digits', 'aria-label': `Code ${code.split('').join(' ')}` }, [...code].map((d) => h('span', { class: 'square' }, d)));

export function chatBox(messages, mineIsStaff, meId = null) {
  const box = h('div', { class: 'chat', 'aria-live': 'polite' });
  let last = 0;
  let busy = false;
  const add = (list) => {
    for (const m of list) {
      if (m.id <= last) continue;
      last = m.id;
      box.append(h('div', { class: `msg ${(meId ? m.senderId === meId : m.fromStaff === mineIsStaff) ? 'mine' : ''}` },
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
