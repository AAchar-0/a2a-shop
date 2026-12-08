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
  phone: ['M22 16.920v3a2 2 0 0 1-2.180 2 19.790 19.790 0 0 1-8.630-3.070 19.500 19.500 0 0 1-6-6 19.790 19.790 0 0 1-3.070-8.670A2 2 0 0 1 4.110 2h3a2 2 0 0 1 2 1.720 12.840 12.840 0 0 0 .7 2.810 2 2 0 0 1-.45 2.110L8.090 9.910a16 16 0 0 0 6 6l1.270-1.270a2 2 0 0 1 2.110-.45 12.840 12.840 0 0 0 2.810.7A2 2 0 0 1 22 16.920z'],
  share: ['M21 5a3 3 0 1 0-6 0 3 3 0 0 0 6 0z', 'M9 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0z', 'M21 19a3 3 0 1 0-6 0 3 3 0 0 0 6 0z', 'M8.600 13.500l6.800 4M15.400 6.500l-6.800 4'],
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.9 1.9 0 0 0 3.4 0'],
  pulse: ['M3 12h4l2.500-6 4 12 2.500-6H21'],
  grid: ['M4 4h6v6H4z', 'M14 4h6v6h-6z', 'M4 14h6v6H4z', 'M14 14h6v6h-6z'],
  users: ['M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7z', 'M2.500 20c.6-3.400 3-5.200 6.500-5.200s5.900 1.800 6.500 5.200', 'M16 4.300a3.500 3.500 0 0 1 0 6.600', 'M18 14.900c2 .6 3.200 2.300 3.500 5.100'],
  box: ['M3 8l9-5 9 5v8l-9 5-9-5z', 'M3 8l9 5 9-5', 'M12 13v8'],
  tag: ['M20.600 13.400l-7.200 7.200a2 2 0 0 1-2.800 0L3 13V3h10l7.600 7.600a2 2 0 0 1 0 2.800z', 'M7.500 7.500h.01'],
  truck: ['M2 6h11v10H2z', 'M13 9h4l3 3v4h-7', 'M7 19a1.500 1.500 0 1 0 0-.01', 'M17 19a1.500 1.500 0 1 0 0-.01'],
  percent: ['M19 5L5 19', 'M7 7h.01', 'M17 17h.01'],
  coin: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M14.500 9.500c-.4-1-1.400-1.500-2.500-1.500-1.400 0-2.500.8-2.500 2s1.100 1.700 2.500 2 2.500.8 2.500 2-1.100 2-2.500 2c-1.100 0-2.100-.5-2.500-1.500', 'M12 6.500V8M12 16v1.500'],
  pin: ['M12 21s7-6.100 7-11.500a7 7 0 0 0-14 0C5 14.900 12 21 12 21z', 'M12 12a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z'],
  list: ['M8 6h13M8 12h13M8 18h13', 'M3 6h.01M3 12h.01M3 18h.01'],
  menu: ['M4 7h16M4 12h16M4 17h16'],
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

// "signed-in" on the page lets the stylesheet show the right header before and after sign-in.
let currentUser = null;
export const session = {
  csrf: '',
  get user() { return currentUser; },
  set user(u) { currentUser = u; document.documentElement.classList.toggle('signed-in', Boolean(u)); },
};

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
  if (!r.ok) throw Object.assign(new Error(data?.error || 'Request failed'), { status: r.status, data });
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
// Five stars showing a rating such as 4.8: the gold layer is cut to value/5 of the width.
export function stars(value, { label = true } = {}) {
  const fill = h('span', { class: 'stars-fill', 'aria-hidden': 'true' }, '★★★★★');
  fill.style.width = `${Math.max(0, Math.min(5, value)) * 20}%`; // set from script: the page's security policy blocks style attributes in markup
  const el = h('span', { class: 'stars', role: 'img', 'aria-label': `${value} out of 5 stars` }, h('span', { class: 'stars-base', 'aria-hidden': 'true' }, '★★★★★'), fill);
  return label ? h('span', { class: 'stars-line' }, el, h('span', { class: 'muted' }, ` ${value.toFixed(1)}`)) : el;
}

// A star picker that can be slid: drag across the stars for a rating such as 4.8 or 3.2. A plain tap fills the
// whole star it lands on, plus every star before it. Arrow keys change it by 0.1. Returns { el, get }.
export function starInput(start = 0, onChange = () => {}) {
  let value = start;
  const fill = h('span', { class: 'stars-fill', 'aria-hidden': 'true' }, '★★★★★');
  const track = h('span', { class: 'stars-track', role: 'slider', tabindex: '0', 'aria-label': 'Your rating', 'aria-valuemin': '0.5', 'aria-valuemax': '5', 'aria-valuenow': String(start) },
    h('span', { class: 'stars-base', 'aria-hidden': 'true' }, '★★★★★'), fill);
  const out = h('span', { class: 'muted', 'aria-live': 'polite' });
  const set = (n) => {
    value = Math.round(Math.max(0.5, Math.min(5, n)) * 10) / 10;
    fill.style.width = `${value * 20}%`;
    track.setAttribute('aria-valuenow', String(value));
    out.textContent = ` ${value.toFixed(1)} of 5`;
    onChange(value);
  };
  const at = (e) => { const r = track.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * 5; };
  let down = null;
  track.addEventListener('pointerdown', (e) => { down = { x: e.clientX, moved: false }; track.setPointerCapture(e.pointerId); set(at(e)); });
  track.addEventListener('pointermove', (e) => { if (!down) return; if (Math.abs(e.clientX - down.x) > 4) down.moved = true; set(at(e)); });
  track.addEventListener('pointerup', (e) => { if (!down) return; if (!down.moved) set(Math.ceil(at(e))); down = null; }); // a tap: the whole star
  track.addEventListener('pointercancel', () => { down = null; });
  track.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 0.1, ArrowUp: 0.1, ArrowLeft: -0.1, ArrowDown: -0.1 }[e.key];
    if (step) { e.preventDefault(); set((value || 0) + step); }
  });
  if (start) set(start);
  return { el: h('span', { class: 'stars-line' }, track, out), get: () => value };
}

// A short message that confirms an action ("Published successfully"). It stays a few seconds, then goes.
export function toast(text) {
  document.querySelector('.toast')?.remove();
  const el = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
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
// Locks or unlocks every field inside root, leaving alone the ones that were disabled to begin with.
function lockFields(root, on) {
  for (const c of root.querySelectorAll('input, textarea, select')) {
    if (on) { if (!c.disabled) { c.disabled = true; c.dataset.locked = '1'; } } else if (c.dataset.locked) { c.disabled = false; delete c.dataset.locked; }
  }
}
const SAVED_FOR = 1500; // how long "Saved" shows before the Edit button takes its place

// After a save the Save button becomes a short "Saved" message, then an Edit button, so nobody wonders whether it worked.
// saveButton is the button that saves, root holds the fields to lock, editLabel names the Edit button ("Edit roles").
export function settleAfterSave(saveButton, root, { editLabel = 'Edit', text = 'Saved' } = {}) {
  lockFields(root, true);
  saveButton.hidden = true;
  const status = h('span', { class: 'saved', role: 'status' }, `✓ ${text}`);
  const again = h('button', { type: 'button', class: 'ghost', onclick: () => { again.remove(); lockFields(root, false); saveButton.hidden = false; root.querySelector('input:not([type=hidden]), textarea, select')?.focus(); } }, editLabel);
  saveButton.after(status);
  setTimeout(() => status.replaceWith(again), SAVED_FOR);
}

// A Save button that is not part of a form (for example one that sits beside a list of ticks).
export function saveButton(label, root, save, { editLabel = 'Edit' } = {}) {
  const b = h('button', { type: 'button', onclick: async () => {
    b.disabled = true;
    try { const text = await save(); settleAfterSave(b, typeof root === 'function' ? root() : root, { editLabel, text: text || 'Saved' }); } catch (err) { alert(err.message); }
    b.disabled = false;
  } }, label);
  return b;
}

export function form(fields, submitLabel, onSubmit, { lock = false, editLabel = 'Edit' } = {}) {
  const error = h('p', { class: 'error', role: 'alert' });
  const label = () => (typeof submitLabel === 'function' ? submitLabel() : submitLabel); // a function lets the label follow, say, a total
  const button = h('button', { type: 'submit' }, label());
  const el = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (button.disabled) return;
      error.textContent = '';
      button.disabled = true;
      button.textContent = 'Please wait…';
      try { await onSubmit(Object.fromEntries(new FormData(el)), el); if (lock) settleAfterSave(button, el, { editLabel }); } catch (err) {
        error.textContent = err.message;
        // A wrong code turns its boxes red and shakes them; the person can type again straight away.
        const code = el.querySelector('.code');
        if (code && el.querySelector('input[name="code"]')?.value) {
          code.classList.remove('wrong'); void code.offsetWidth; code.classList.add('wrong');
          const box = el.querySelector('input[name="code"]'); box.value = ''; box.dispatchEvent(new Event('input', { bubbles: false })); code.classList.add('wrong'); box.focus();
        }
      }
      button.textContent = label();
      button.disabled = false;
    },
  }, fields, h('div', { class: 'row actions' }, button), error);
  // After a reset (for example once a password was changed), any password that was shown goes back to hidden.
  el.addEventListener('reset', () => el.querySelectorAll('.pw-toggle[aria-pressed="true"]').forEach((b) => b.click()));
  return el;
}
// How many to buy: a number box with a left and a right button. Typing works too, and the keyboard's up and down arrows.
// The number is always kept between 1 and max.
export function stepper({ max = 10, value = 1, label = 'Quantity', onChange = () => {} } = {}) {
  const clamp = (n) => Math.min(max, Math.max(1, Math.floor(Number(n)) || 1));
  const input = h('input', { type: 'number', inputmode: 'numeric', min: 1, max, step: 1, value, class: 'qty-input', 'aria-label': label });
  const get = () => clamp(input.value);
  const less = h('button', { type: 'button', class: 'qty-btn', 'aria-label': 'One less' }, '‹');
  const more = h('button', { type: 'button', class: 'qty-btn', 'aria-label': 'One more' }, '›');
  const sync = () => { less.disabled = get() <= 1; more.disabled = get() >= max; };
  const set = (n) => { input.value = String(clamp(n)); sync(); onChange(get()); };
  less.addEventListener('click', () => set(get() - 1));
  more.addEventListener('click', () => set(get() + 1));
  input.addEventListener('input', () => { if (input.value !== '') { sync(); onChange(get()); } }); // while typing, an empty box is allowed
  input.addEventListener('change', () => set(get())); // when leaving the box, a missing or wrong number is corrected
  sync();
  return { el: h('div', { class: 'qty' }, less, input, more), get, set };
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
    // The status is shown inside the button itself: working, then done or failed, then the label comes back.
    const b = e.currentTarget;
    b.disabled = true;
    b.setAttribute('aria-busy', 'true');
    const original = [...b.childNodes];
    b.textContent = 'Please wait…';
    let result = '✓ Done';
    try { await fn(); } catch (err) { result = 'Failed, try again'; alert(err.message); }
    if (!b.isConnected) return; // the page moved on
    b.removeAttribute('aria-busy');
    b.textContent = result;
    b.classList.add(result === '✓ Done' ? 'is-done' : 'is-failed'); // the colour shows the result too
    setTimeout(() => { b.classList.remove('is-done', 'is-failed'); b.replaceChildren(...original); b.disabled = false; }, result === '✓ Done' ? 900 : 2200);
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
// An interactive map for choosing an exact spot: tap the map or drag the pin. The map library is loaded only when a map is needed.
let leafletReady = null;
function loadLeaflet() {
  leafletReady ||= new Promise((ok, no) => {
    document.head.append(h('link', { rel: 'stylesheet', href: '/vendor/leaflet/leaflet.css' }));
    document.head.append(h('script', { src: '/vendor/leaflet/leaflet.js',
      onload: () => { window.L.Icon.Default.prototype.options.imagePath = '/vendor/leaflet/images/'; ok(window.L); },
      onerror: () => { leafletReady = null; no(new Error('The map could not load')); } }));
  });
  return leafletReady;
}
const six = (n) => Number(n.toFixed(6));
export function pickMap(lat, lon, { zoom = 16, onPick = () => {} } = {}) {
  const mapEl = h('div', { class: 'pickmap', role: 'application', 'aria-label': 'Map. Tap it to choose the exact spot, or drag the pin.' });
  const size = h('button', { type: 'button', class: 'ghost' }, 'Enlarge map');
  const el = h('div', { class: 'loc-box pickbox' }, mapEl, h('div', { class: 'row actions' }, size));
  let map = null, marker = null, big = false;
  size.onclick = () => {
    big = !big; el.classList.toggle('enlarged', big); size.textContent = big ? 'Shrink map' : 'Enlarge map';
    map?.invalidateSize(); if (map) map.scrollWheelZoom[big ? 'enable' : 'disable']();
  };
  loadLeaflet().then((L) => {
    map = L.map(mapEl, { scrollWheelZoom: false }).setView([lat, lon], zoom);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap', referrerPolicy: 'origin' } /* OpenStreetMap blocks map pictures that arrive with no Referer; only our web address is sent, never a page or a place */).addTo(map);
    marker = L.marker([lat, lon], { draggable: true }).addTo(map);
    const picked = (ll) => { marker.setLatLng(ll); onPick(six(ll.lat), six(ll.lng), map.getZoom()); };
    map.on('click', (e) => picked(e.latlng));
    marker.on('dragend', () => picked(marker.getLatLng()));
  }).catch(() => { el.replaceChildren(mapBox(lat, lon)); });
  return {
    el,
    enlarge: () => { if (!big) size.click(); },
    move: (la, lo, z) => { if (map) { map.setView([la, lo], z || map.getZoom()); marker.setLatLng([la, lo]); } },
  };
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

// ---------- tidy buttons ----------
// Buttons that sit together get one size and room between them. The button keeps its size: it is the writing that shrinks to fit
// (down to a small but readable size), never the button that grows. Icon buttons, tabs, chips and photo buttons are left alone.
const LEAVE = '.qty-btn, .pw-toggle, .thumbs button, .chip, [role=tab], [role=menuitem], .icon-btn, [aria-pressed]';
const isButton = (el) => (el.tagName === 'BUTTON' || (el.tagName === 'A' && el.classList.contains('button'))) && !el.matches(LEAVE) && !el.hidden;
function fitText(b) {
  b.style.fontSize = ''; b.style.whiteSpace = 'nowrap';
  let size = parseFloat(getComputedStyle(b).fontSize);
  while (b.scrollWidth > b.clientWidth + 1 && size > 11) { size -= 0.5; b.style.fontSize = `${size}px`; }
  if (b.scrollWidth > b.clientWidth + 1) b.style.whiteSpace = 'normal'; // still too long at the smallest size: use two lines
}
function tidy(root = document) {
  for (const el of root.querySelectorAll('.row, .actions, .btn-row')) {
    if (el.closest('nav, .tabbar, .thumbs, .chips, .qty')) continue;
    const buttons = [...el.children].filter(isButton);
    if (buttons.length < 2) { buttons.forEach((b) => fitText(b)); continue; }
    el.classList.add('btn-group');
    buttons.forEach((b) => { b.classList.add('btn-in-group'); fitText(b); });
  }
}
if (typeof document !== 'undefined') {
  let queued = false;
  const later = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; try { tidy(); } catch { /* looks only */ } }); };
  new MutationObserver(later).observe(document.documentElement, { childList: true, subtree: true }); // only added or removed parts, so fitting never re-triggers itself
  window.addEventListener('resize', later);
  later();
}
