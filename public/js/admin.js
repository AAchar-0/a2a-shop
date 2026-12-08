// The admin side. The server checks every action; hiding a button here is only for convenience.
import { callPanel } from './call.js';
import { h, api, session, money, when, ago, toast, stars, saveButton, form, field, act, avatar, footer, chatBox, codeField, foreign, SIGNS, ratesCredit, locationLinks, icon, tabbar, tabName, mapBox, codeDigits, navItem, profileIcon } from './lib.js';
import { createBell } from './bell.js';

const view = document.getElementById('view');
const ROLES = [['items', 'Items'], ['chats', 'Chats'], ['delivery', 'Delivery'], ['payments', 'Payments']];
// Groups of their own: someone in one of these has no other role.
const GROUPS = [['supervisor', 'Supervisor / orders'], ['deliverer', 'Deliverer']];
const DISPATCH = { new: 'Being prepared', ready: 'Packed, waiting for a deliverer', assigned: 'Deliverer assigned, waiting for the code', out: 'Left the store', delivered: 'Delivered' };
// What this person may work on. No roles ticked means all of them. The server checks the same thing.
const can = (...roles) => session.user.role === 'owner' || !session.user.roles.length || roles.some((r) => session.user.roles.includes(r));
const isOwner = () => session.user.role === 'owner';
const nav = document.getElementById('nav');
const bell = createBell('/api/admin/notifications');
const isCourier = () => session.user.roles.includes('deliverer');
const isSupervisor = () => session.user.roles.includes('supervisor');
// Home and Profile sit in the bar at the bottom of phone screens.
// Pages with an icon sit in the top bar on large screens; the others (and any that do not fit) go in the "More" drop-down.
const PAGE_ICON = { items: 'tag', categories: 'grid', offers: 'percent', inventory: 'box', deals: 'coin', orders: 'basket', chats: 'chat', deliveries: 'truck', tracking: 'pin', team: 'users', performance: 'pulse', activity: 'list' };
const ON_BAR = ['items', 'categories', 'inventory', 'orders', 'chats', 'deliveries', 'team', 'performance'];
const PHONE_TABS = ['chats', 'orders', 'items', 'deliveries', 'categories'];
let barPages = [];
const signOut = async () => { await api('/api/admin/auth/logout', { method: 'POST' }); await start(); };
// Home, up to three main pages, and Profile sit in the bar at the bottom of phone screens.
const drawWho = () => tabbar(session.user ? [
  { label: 'Home', icon: icon('home'), href: '#/', match: (p) => p === '' || p === '/' },
  ...PHONE_TABS.filter((r) => barPages.some((p) => p.r === r)).slice(0, 3).map((r) => ({ label: barPages.find((p) => p.r === r).t, icon: icon(PAGE_ICON[r]), href: `#/${r}`, match: (p) => p.startsWith(`/${r}`) })),
  { label: tabName(session.user.name), icon: profileIcon(session.user), href: '#/profile', match: (p) => p.startsWith('/profile') },
] : []);

// Large screens: the icons fill a grid of two rows in the right half of the bar. The last two columns hold
// notifications over More, and theme over Profile; the rest are the pages. Anything that does not fit goes in More.
const COL_REM = 4.4;
const moreBtn = document.getElementById('more');
const morePanel = document.getElementById('more-panel');
const place = (el, row, col) => { if (el) { el.style.gridRow = String(row); el.style.gridColumn = String(col); } };
function layoutBar() {
  const bar = document.querySelector('.bar');
  if (!bar || !session.user) { if (moreBtn) moreBtn.hidden = true; return; }
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const maxCols = Math.max(3, Math.floor(window.innerWidth / 2 / (COL_REM * rem)));
  const onBar = barPages.filter((p) => p.onBar);
  const c = Math.min(maxCols, Math.ceil(onBar.length / 2) + 2);
  const top = c - 2; // pages in the first row; the second row has as many
  // Both rows have the same number of columns, so an empty place in the second row is filled with the next page from More.
  for (const p of barPages.filter((x) => !x.onBar)) { if (onBar.length >= 2 * top) break; onBar.push(p); }
  bar.style.setProperty('--c', String(c));
  onBar.forEach((p, i) => {
    const fits = i < 2 * top;
    p.el.classList.toggle('in-more', !fits);
    if (fits) place(p.el, i < top ? 1 : 2, (i < top ? i : i - top) + 2);
  });
  for (const p of barPages.filter((x) => !onBar.includes(x))) p.el.classList.add('in-more');
  place(document.getElementById('bell'), 1, c);
  place(document.querySelector('.bar>[data-theme-toggle]'), 1, c + 1);
  place(moreBtn, 2, c);
  place(nav.querySelector('.profile-link'), 2, c + 1);
  moreBtn.hidden = false;
  moreBtn.replaceChildren(h('span', { class: 'nav-icon' }, icon('menu')), h('span', { class: 'nav-label' }, 'More'));
  morePanel.replaceChildren(...barPages.filter((p) => p.el.classList.contains('in-more')).map((p) => navItem({ href: `#/${p.r}`, icon: icon(p.ic), label: p.t, cls: 'more-row' })),
    h('button', { type: 'button', class: 'nav-act danger-text', onclick: signOut }, 'Sign out'));
}
const openMore = (yes) => { morePanel.hidden = !yes; moreBtn.setAttribute('aria-expanded', String(yes)); };
moreBtn.addEventListener('click', () => openMore(morePanel.hidden));
document.addEventListener('click', (e) => { if (!morePanel.hidden && !morePanel.contains(e.target) && !moreBtn.contains(e.target)) openMore(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !morePanel.hidden) { openMore(false); moreBtn.focus(); } });
window.addEventListener('hashchange', () => openMore(false));
let relayout = 0;
window.addEventListener('resize', () => { cancelAnimationFrame(relayout); relayout = requestAnimationFrame(layoutBar); });
let live;
let onLive = () => {};
const banner = h('p', { class: 'safety mode', hidden: true }, 'View only mode: you can look at everything, but you cannot publish or change the live shop.');
view.before(banner);
// Safaricom's test environment can report "paid" without any real money moving, so staff are told when the shop is still in it.
const testBanner = h('p', { class: 'safety mode', role: 'alert', hidden: true }, 'Payments are in TEST mode: orders can show as paid without real money. Do not treat them as real sales.');
view.before(testBanner);
// Reminders from the main admin, shown on every page until acknowledged.
const notes = h('div', { class: 'notes' });
view.before(notes);
async function drawNotes() {
  const list = session.user && !isOwner() && can('chats') ? await api('/api/admin/notes').catch(() => []) : [];
  notes.replaceChildren(...list.map((n) => h('div', { class: 'note', role: 'alert' },
    h('strong', {}, `Main admin, about ${n.customer}: `), h('span', { class: 'pre' }, n.body),
    h('div', { class: 'row' }, h('a', { class: 'button ghost', href: `#/chat/${n.clientId}` }, 'Open chat'),
      act('Got it', async () => { await api(`/api/admin/notes/${n.id}/read`, { method: 'POST' }); await drawNotes(); })))));
}
// A notice at the top of the home screen that tells an admin what they were given to do. It stays closed until they open it.
const DUTIES = [
  ['items', 'Items', 'Add and edit items and their photos, set prices and publish them.', () => can('items') && !isCourier() && !isSupervisor()],
  ['chats', 'Chats', 'Answer customers\' chat messages when it is your turn.', () => can('chats') && !isCourier() && !isSupervisor()],
  ['orders', 'Orders', 'Check paid orders, mark them ready and hand them to a deliverer, and make sure payments came in.', () => can('delivery', 'payments') && !isCourier() && !isSupervisor()],
  ['deliveries', 'Deliveries', 'Turn on your live location, pick up orders and deliver them. The customer gives you a code when they get the order.', () => isCourier()],
  ['tracking', 'Tracking', 'Follow orders and deliverers live and step in where an order is stuck.', () => isSupervisor()],
  ['deals', 'Deals', 'Lower the price of an item by a percentage or an amount of money.', () => isSupervisor()],
];
let dutyOpen = false;
const dutyNote = h('div', { class: 'duty-wrap' });
view.before(dutyNote);
function drawDuty(home) {
  const mine = home && session.user && !isOwner() ? DUTIES.filter((d) => d[3]()) : [];
  if (!mine.length) return dutyNote.replaceChildren();
  const body = h('div', { hidden: !dutyOpen },
    h('p', {}, session.user.roles.length ? 'The main admin gave you these responsibilities. In plain words:' : 'You have every role, so you can do all of these. In plain words:'),
    h('ul', {}, ...mine.map(([route, name, text]) => h('li', {}, h('div', { class: 'grow' }, h('strong', {}, name), h('div', {}, text)), h('a', { class: 'button', href: `#/${route}` }, `Go to ${name}`)))));
  const toggle = h('button', { type: 'button', 'aria-expanded': String(dutyOpen), class: 'second' }, dutyOpen ? 'Hide ▴' : 'View my responsibilities ▾');
  toggle.onclick = () => { dutyOpen = !dutyOpen; body.hidden = !dutyOpen; toggle.setAttribute('aria-expanded', String(dutyOpen)); toggle.textContent = dutyOpen ? 'Hide ▴' : 'View my responsibilities ▾'; };
  dutyNote.replaceChildren(h('section', { class: 'duty', 'aria-label': 'Your responsibilities' }, h('div', { class: 'row' }, h('strong', { class: 'grow' }, 'Your responsibilities'), toggle), body));
}
// A red mark for a chat that is waiting, naming whoever should answer it.
const needsReply = (c) => c.needsReply && h('span', { class: 'tag urgent' }, `Needs reply: ${c.assignee || 'no admin online'}`);
const show = (...els) => view.replaceChildren(...els.filter(Boolean));
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

function signedOut() {
  nav.replaceChildren();
  // Step 1: email and password only. The code squares appear after those are right.
  const login = form([
    field('Email', 'email', { type: 'email', required: true, autocomplete: 'username' }),
    field('Password', 'password', { type: 'password', required: true, autocomplete: 'current-password' }),
  ], 'Sign in', async (f) => {
    const r = await api('/api/admin/auth/login', { method: 'POST', body: f });
    if (r.codeRequired) return askCode(f);
    await start();
  });
  const request = form([
    field('Name', 'name', { required: true }), field('Email', 'email', { type: 'email', required: true }),
    field('Password', 'password', { type: 'password', required: true, minlength: '12', autocomplete: 'new-password', hint: 'At least 12 characters.' }),
  ], 'Request access', async (f, el) => { const r = await api('/api/admin/auth/request', { method: 'POST', body: f }); el.reset(); alert(r.message); });
  show(h('div', { class: 'narrow' }, h('div', { class: 'panel' }, h('h1', {}, 'Admin sign in'), login),
    h('details', {}, h('summary', {}, 'New admin? Request access'), h('div', { class: 'panel' }, request))));
}

// Step 2: the code from the authenticator app (or one of the 12-character recovery codes).
function askCode(credentials, recovery = false) {
  const entry = form(codeField(recovery ? 'Recovery code' : '6-digit code from your authenticator app', recovery ? 12 : 6, { letters: recovery }), 'Confirm', async (f) => {
    await api('/api/admin/auth/login', { method: 'POST', body: { ...credentials, ...f } });
    await start();
  });
  show(h('div', { class: 'panel narrow' }, h('h1', {}, 'Enter your code'), entry,
    h('p', { class: 'row' }, act(recovery ? 'Use the authenticator app' : 'Use a recovery code instead', () => askCode(credentials, !recovery)), act('Back', () => signedOut()))));
  entry.querySelector('input').focus();
}

function confirmRequest(token) {
  nav.replaceChildren();
  show(h('div', { class: 'panel narrow' }, h('h1', {}, 'Confirm your request'),
    form(field('The password you chose', 'password', { type: 'password', required: true }), 'Confirm', async (f) => {
      await api('/api/admin/auth/confirm', { method: 'POST', body: { token, ...f } });
      show(h('div', { class: 'panel narrow' }, h('p', {}, 'Confirmed. Now wait for the main admin to approve you.'), h('a', { href: '#/items' }, 'Sign in')));
    })));
}

async function setupTwoStep() {
  const { secret, qr } = await api('/api/admin/auth/mfa/setup', { method: 'POST' });
  show(h('div', { class: 'panel narrow' }, h('h1', {}, 'Set up two-step sign-in'),
    h('p', {}, 'Scan this with Google Authenticator, Microsoft Authenticator or a similar app, or type the key.'),
    h('img', { class: 'qr', src: qr, alt: 'Setup QR code' }), h('p', {}, h('code', {}, secret)),
    form(codeField('6-digit code from the app', 6), 'Turn on', async (f) => {
      const r = await api('/api/admin/auth/mfa/enable', { method: 'POST', body: f });
      session.csrf = r.csrf;
      show(h('div', { class: 'panel narrow' }, h('h1', {}, 'Save your recovery codes'),
        h('p', {}, 'Each works once if you lose your phone. Write them down now: they are not shown again.'),
        h('ul', {}, r.recoveryCodes.map((c) => h('li', {}, h('code', {}, c)))), act('I have saved them', () => start(), '')));
    })));
}

// ---------- items ----------
// Choose KES, $ or £, type the price, and see it in the other two at today's rate.
async function priceField(data) {
  const rates = await api('/api/rates').catch(() => ({ kes: {} }));
  let currency = data.currency || 'KES';
  const input = h('input', { id: 'price', name: 'price', type: 'number', required: true, min: '0.01', step: '0.01' });
  input.value = (currency === 'KES' ? data.price : data.amount) ?? '';
  const preview = h('div', { class: 'hint', 'aria-live': 'polite' });
  const choices = ['KES', 'USD', 'GBP'].map((c) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name: 'currency', value: c, checked: c === currency, disabled: c !== 'KES' && !rates.kes[c] && c !== currency,
      onchange: () => { currency = c; draw(); } }), h('span', {}, SIGNS[c])));
  function draw() {
    input.step = currency === 'KES' ? '1' : '0.01';
    input.min = currency === 'KES' ? '1' : '0.01';
    const kes = currency === 'KES' ? Number(input.value) : Number(input.value) * rates.kes[currency];
    if (!rates.kes.USD) { preview.textContent = 'Exchange rates are not available right now, so use KES.'; return; }
    const others = [currency !== 'KES' && money(Math.round(kes)), ...['USD', 'GBP'].filter((c) => c !== currency).map((c) => foreign(kes / rates.kes[c], c))].filter(Boolean);
    preview.replaceChildren(Number(input.value) > 0 ? `About ${others.join(' or ')}. ` : 'Type a price to see it converted. ',
      `Rates from ${when(rates.updatedAt)}. `, ratesCredit());
  }
  input.addEventListener('input', draw);
  draw();
  return [h('label', { for: 'price' }, 'Price'), h('div', { class: 'choices', role: 'radiogroup', 'aria-label': 'Price currency' }, choices), input, preview];
}

async function items() {
  const list = h('ul', { class: 'list' });
  const more = h('div', { class: 'actions' });
  let q = '';
  let timer;
  async function load(before) {
    const params = new URLSearchParams({ q });
    if (before) params.set('before', before);
    const rows = await api(`/api/admin/items?${params}`);
    if (!before) list.replaceChildren();
    list.append(...rows.map((i) => h('li', { class: 'row' },
      h('a', { class: 'grow', href: `#/item/${i.id}` }, i.title), h('a', { class: 'button ghost', href: `#/item/${i.id}` }, 'Edit'),
      !i.photos && h('span', { class: 'tag urgent' }, 'needs a photo'), i.deliveryMode === 'online' && h('span', { class: 'tag' }, 'online'),
      h('span', {}, `${money(i.price)}${i.currency === 'KES' ? '' : ` (set as ${foreign(i.amount, i.currency)})`} · ${i.category} · qty ${i.stock}${i.reserved ? ` (${i.reserved} being paid)` : ''} · ${i.photos} photo${i.photos === 1 ? '' : 's'}`),
      h('span', { class: `tag ${i.status}` }, i.status), i.stock === 0 && h('span', { class: 'tag urgent' }, 'sold out: add quantity and publish'), i.ratings > 0 && h('span', {}, stars(i.rating), ` (${i.ratings})${i.hideRating ? ' hidden in shop' : ''}`), i.sku && h('span', { class: 'tag' }, `SKU ${i.sku}`), i.waiting && h('span', { class: 'tag' }, 'changes waiting'))));
    more.replaceChildren(rows.length === 50 ? act('Show more', () => load(rows.at(-1).id)) : '');
  }
  show(h('h1', {}, 'Items'), h('div', { class: 'row' }, h('input', { class: 'grow', type: 'search', placeholder: 'Search titles', 'aria-label': 'Search titles',
    oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { q = e.target.value; load(); }, 250); } }), h('a', { class: 'button second', href: '#/item/new' }, 'Add item')), h('p'), list, more);
  await load();
}

// Choosing an inventory code: a drop-down of the products that already exist in the inventory (name, description and stock are
// shown when one is picked), or a new code written by hand. The chosen code travels in the field called "sku".
function codePicker(current, { itemId = null, onPick = () => {} } = {}) {
  const typed = h('input', { name: 'sku', maxlength: '40', value: current || '', hidden: true, placeholder: 'For example SHOE-42-BLACK', 'aria-label': 'New inventory code' });
  const pick = h('select', { id: 'sku-pick', 'aria-label': 'Inventory code' }, h('option', { value: '' }, 'No inventory link'));
  const info = h('div', { class: 'hint', role: 'status' });
  let items = [];
  const describe = (p) => { info.replaceChildren(h('strong', {}, p.name || p.sku), p.description && h('div', {}, p.description), h('div', {}, `${p.quantity} in stock in the inventory. The shop copies this number.`)); };
  const unknown = 'This code is not in the inventory yet. Customers will see "out of stock" until the product is added there.';
  function choose(value) {
    if (value === '__new') {
      if (items.some((x) => x.sku === typed.value)) typed.value = ''; // a code picked a moment ago is not a new one
      typed.hidden = false; typed.focus(); info.textContent = typed.value.trim() ? unknown : 'Write the new code. It must match the code you create in the inventory.'; onPick(null);
      return;
    }
    typed.hidden = true;
    const p = items.find((x) => x.sku === value);
    typed.value = p ? p.sku : '';
    if (p) { describe(p); onPick(p); } else { info.textContent = ''; onPick(null); }
  }
  pick.addEventListener('change', () => choose(pick.value));
  typed.addEventListener('input', () => {
    const p = items.find((x) => x.sku === typed.value.trim());
    if (p) { pick.value = p.sku; choose(p.sku); } else info.textContent = typed.value.trim() ? unknown : 'Write the new code. It must match the code you create in the inventory.';
  });
  const el = h('div', {}, h('label', { for: 'sku-pick' }, 'Inventory code'), pick, typed, info);
  api('/api/admin/inventory/codes').then((r) => {
    if (!r.on) { pick.hidden = true; typed.hidden = false; info.textContent = 'The inventory link is off, so a code cannot be checked yet.'; return; }
    items = r.items;
    for (const p of items) {
      const mine = p.usedBy !== null && String(p.usedBy) !== String(itemId);
      pick.append(h('option', { value: p.sku, disabled: mine }, `${p.sku} · ${p.name}${mine ? ' (used by another item)' : ` (${p.quantity} in stock)`}`));
    }
    pick.append(h('option', { value: '__new' }, 'A new code…'));
    if (r.problem) info.textContent = r.problem;
    if (current) { if (items.some((p) => p.sku === current)) { pick.value = current; choose(current); } else { pick.value = '__new'; typed.hidden = false; info.textContent = unknown; } }
  }).catch(() => { pick.hidden = true; typed.hidden = false; info.textContent = 'The list of inventory codes could not be loaded. You can still write a code.'; });
  return { el };
}

async function item(arg) {
  const categories = await api('/api/categories');
  if (!categories.length) {
    if (isOwner()) return go('#/categories');
    return show(h('p', {}, 'There are no categories yet. Ask the main admin to add one first.'));
  }
  const isNew = arg === 'new';
  const data = isNew ? { stock: 1, status: 'draft', images: [], categoryId: categories[0].id } : await api(`/api/admin/items/${arg}`);
  // Changes saved in view only mode fill the form, ready for someone who may publish.
  const waiting = data.pending;
  // (Changes saved before prices had a currency are in shillings.)
  if (waiting) { const { by, ...fields } = waiting; Object.assign(data, { currency: 'KES', amount: null }, fields); }
  const price = await priceField(data);
  const canLink = isNew && !session.user.viewOnly;
  const picker2 = canLink && codePicker('', { onPick: (p) => {
    const q = details.elements.stock; // a code from the inventory sets the quantity, which then cannot be changed here
    if (!q) return;
    q.readOnly = Boolean(p);
    if (p) q.value = p.quantity;
  } });
  const first = isNew && h('input', { id: 'photos', type: 'file', multiple: true, required: true, accept: 'image/jpeg,image/png,image/webp' });
  const details = form([
    field('Category', 'categoryId', { tag: 'select', options: categories.map((c) => [c.id, c.name]), value: String(data.categoryId) }),
    field('Title', 'title', { required: true, minlength: '3', maxlength: '100', value: data.title }),
    field('Main description (required)', 'description', { tag: 'textarea', required: true, minlength: '10', maxlength: '4000', value: data.description }),
    field('Button text (optional)', 'actionLabel', { maxlength: '40', value: data.actionLabel, placeholder: 'View live website', hint: 'The words on an extra button customers see on this item.' }),
    field('Button link (optional)', 'actionUrl', { type: 'url', maxlength: '500', value: data.actionUrl, placeholder: 'https://', hint: 'Where the button takes them. It can be a website, an app, a download, an email (mailto:) or a phone number (tel:). Leave it empty and customers see no button.' }),
    field('Extra search words', 'keywords', { maxlength: '200', value: data.keywords, hint: 'For example: sneakers, size 42, leather' }),
    price,
    isNew && [h('label', { for: 'photos' }, 'Photos (at least one is required)'), first],
    field('Mode of delivery', 'deliveryMode', { tag: 'select', options: [['physical', 'Physical (we deliver it)'], ['online', 'Online (a website, file or service)']], value: data.deliveryMode || 'physical',
      hint: 'For online items, customers are not asked for delivery details.' }),
    picker2 && picker2.el,
    field('Quantity', 'stock', data.sku ? { type: 'number', required: true, min: '0', value: data.stock, readonly: true, hint: 'This item is linked to the inventory, so its stock comes from there. Change it in the inventory.' }
      : { type: 'number', required: true, min: '0', value: data.stock }),
    field('Visibility', 'status', { tag: 'select', options: [['draft', 'Draft (hidden)'], ['published', 'Published (customers see it)']], value: data.status === 'published' ? 'published' : 'draft' }),
  ], isNew ? 'Create item' : 'Save changes', async (f) => {
    const { sku: code = '', ...rest } = f;
    const body = { ...rest, categoryId: Number(rest.categoryId), price: Number(rest.price), stock: Number(rest.stock), version: data.version };
    if (isNew) {
      // Saved as a draft first, then the photos go up, then it is published if that was chosen.
      // (A view only admin's wish to publish is simply recorded by the server.)
      const wanted = body.status;
      if (!session.user.viewOnly) body.status = 'draft';
      const created = await api('/api/admin/items', { method: 'POST', body });
      try {
        for (const file of [...first.files].slice(0, 10)) await api(`/api/admin/items/${created.id}/images`, { method: 'POST', file });
        if (!session.user.viewOnly && wanted === 'published') {
          await api(`/api/admin/items/${created.id}`, { method: 'PUT', body: { ...body, status: wanted, version: created.version } });
          toast('Published successfully');
        } else if (!created.held) toast('Saved successfully');
        if (created.held) alert(created.held);
        // Linked last, because linking copies the inventory's stock into the item and changes its version.
        if (canLink && code.trim()) {
          const r = await api(`/api/admin/items/${created.id}/sku`, { method: 'PUT', body: { sku: code.trim() } });
          if (r?.found === false) alert('The item was saved. That code is not in the inventory yet, so customers will see "out of stock" until it is added there.');
        }
      } catch (err) { alert(`The item was saved as a draft, but: ${err.message}`); }
      return go(`#/item/${created.id}`);
    }
    const r = await api(`/api/admin/items/${arg}`, { method: 'PUT', body });
    if (r.held) alert(r.held);
    else toast(body.status === 'published' && r.status === 'published' ? 'Published successfully' : 'Saved successfully');
    go(`#/item/${arg}`);
  });

  const note = h('input', { maxlength: '300', placeholder: 'Description for these photos (optional)', 'aria-label': 'Photo description' });
  const progress = h('p', { class: 'muted' });
  const picker = h('input', { type: 'file', multiple: true, accept: 'image/jpeg,image/png,image/webp', 'aria-label': 'Add photos',
    onchange: async (e) => {
      const files = [...e.target.files].slice(0, 10 - data.images.length);
      try {
        for (const [n, file] of files.entries()) {
          progress.textContent = `Uploading ${n + 1} of ${files.length}…`;
          await api(`/api/admin/items/${arg}/images?description=${encodeURIComponent(note.value)}`, { method: 'POST', file });
        }
      } catch (err) { alert(err.message); }
      go(`#/item/${arg}`);
    } });
  const photos = h('div', { class: 'grid' }, data.images.map((im) => {
    const text = h('input', { maxlength: '300', value: im.description, placeholder: 'Description (optional)', 'aria-label': 'Photo description' });
    const body = h('div', { class: 'body' });
    body.append(text,
      h('div', { class: 'row actions' }, saveButton('Save', body, async () => { await api(`/api/admin/images/${im.id}`, { method: 'PATCH', body: { description: text.value } }); }, { editLabel: 'Edit' }),
        data.images.length > 1 &&
        act('Delete', async () => { await api(`/api/admin/images/${im.id}`, { method: 'DELETE' }); go(`#/item/${arg}`); }, 'danger')));
    return h('div', { class: 'card' }, h('div', { class: 'photo' }, h('img', { src: im.url, alt: '' })), body);
  }));
  const notice = waiting && h('div', { class: 'safety' },
    `${waiting.by} saved changes that are not published yet. The form below shows them. `,
    !session.user.viewOnly && ['Press Save changes to apply them, or ', act('Discard them', async () => {
      await api(`/api/admin/items/${arg}/pending`, { method: 'DELETE' }); await route();
    })]);
  const soldNote = !isNew && data.stock === 0 && h('div', { class: 'safety' }, 'This item is sold out. To sell it again, add the new quantity, choose Published and press Save changes.');
  const ratingNote = !isNew && data.ratings > 0 && h('p', { class: 'row' }, stars(data.rating), h('span', { class: 'muted' }, `${data.ratings} review${data.ratings === 1 ? '' : 's'}${data.hideRating ? ', hidden in the shop' : ''}`),
    act(data.hideRating ? 'Show the rating in the shop' : 'Hide the rating in the shop', async () => {
      await api(`/api/admin/items/${arg}/rating`, { method: 'POST', body: { hidden: !data.hideRating } });
      toast(data.hideRating ? 'Rating is now shown' : 'Rating is now hidden'); await route();
    }, 'second'));
  const skuForm = !isNew && !session.user.viewOnly && h('div', { class: 'panel' }, h('h2', {}, 'Inventory link'),
    h('p', { class: 'muted' }, 'Choose this item\'s code from your inventory (its SKU), or write a new one, to link it. Once linked, the inventory decides how many are in stock, and every paid order takes one out of it. Leave it empty if the inventory does not track this item.'),
    form(codePicker(data.sku || '', { itemId: data.id }).el, 'Save code', async (f) => {
      const r = await api(`/api/admin/items/${arg}/sku`, { method: 'PUT', body: { sku: f.sku.trim() } });
      if (r?.found === false) toast('Saved. The inventory has no product with this code yet, so the stock did not change.');
      else if (r?.found) { toast(`Linked. The stock is now ${r.quantity}, from the inventory.`); await route(); }
    }, { lock: true, editLabel: 'Edit code' }));
  show(h('h1', {}, isNew ? 'New item' : 'Edit item'), notice, soldNote, ratingNote, skuForm, h('div', { class: 'two' },
    h('div', { class: 'panel' }, details, !isNew && h('p', {}, act('Remove item from shop', async () => {
      if (!confirm('Remove this item?')) return;
      await api(`/api/admin/items/${arg}`, { method: 'DELETE' }); go('#/items');
    }, 'danger'))),
    !isNew && h('div', {}, h('h2', {}, `Photos (${data.images.length} of 15)`), data.images.length < 15 && h('div', { class: 'panel' }, note, h('p', {}, picker), progress), h('p'), photos)));
}

// The link with the inventory: is it on, what waits to be sent, and what needs a person.
async function inventoryPage() {
  if (!isOwner()) return go('#/items');
  const s = await api('/api/admin/inventory');
  const checked = h('p', { role: 'status' });
  show(h('h1', {}, 'Inventory link'),
    h('div', { class: 'panel narrow' },
      h('p', {}, s.on ? 'The link is on.' : 'The link is off. Set INVENTORY_URL, INVENTORY_USER and INVENTORY_PASSWORD in the shop\'s settings to turn it on.'),
      s.on && h('p', { class: 'muted' }, `Last successful sync: ${s.lastOk ? when(s.lastOk) : 'not yet'}. Sales waiting to be sent: ${s.waiting}.`),
      s.problem && h('p', { class: 'safety' }, `Last problem with the stock check (${when(s.problem.at)}): ${s.problem.text}`)),
    s.on && h('div', { class: 'panel narrow' }, h('h2', {}, 'Check one code'), h('p', { class: 'muted' }, 'Asks the inventory right now what it says about a code.'),
      form(field('Inventory code', 'sku', { required: true, maxlength: '40' }), 'Check now', async (f) => {
        const r = await api(`/api/admin/inventory/check/${encodeURIComponent(f.sku.trim())}`);
        checked.textContent = r.status === 200 ? `The inventory says: ${r.quantity} in stock.`
          : r.status === 404 ? `The inventory answered "not found"${r.detail ? ` (${r.detail})` : ''}.`
            : `The inventory answered ${r.status || 'nothing'}${r.detail ? `: ${r.detail}` : ''}.`;
      }), checked),
    h('h2', {}, `Needs a person (${s.failed.length})`),
    s.failed.length ? h('ul', { class: 'list' }, s.failed.map((f) => h('li', {},
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, `${f.sku} · ${f.reference}`),
        act('Try again', async () => { await api(`/api/admin/inventory/${f.id}/retry`, { method: 'POST' }); go('#/inventory'); }, 'second')),
      h('div', { class: 'muted' }, f.error || '')))) : h('p', { class: 'muted' }, 'Nothing is stuck.'));
}

async function categories() {
  if (!isOwner()) return go('#/items');
  const list = await api('/api/categories');
  show(h('h1', {}, 'Categories'), h('div', { class: 'panel narrow' }, form(field('New category', 'name', { required: true, maxlength: '40' }), 'Add', async (f) => {
    await api('/api/admin/categories', { method: 'POST', body: f }); go('#/categories');
  })), h('ul', { class: 'list' }, list.map((c) => h('li', { class: 'row' }, h('span', { class: 'grow' }, c.name),
    act('Delete', async () => { await api(`/api/admin/categories/${c.id}`, { method: 'DELETE' }); go('#/categories'); }, 'danger')))));
}

async function orders() {
  const draw = async () => {
  const open = await api('/api/admin/orders?open=1');
  const recent = (await api('/api/admin/orders')).filter((r) => !open.some((x) => x.id === r.id));
  const run = (o, action, label, question) => act(label, async () => {
    if (question && !confirm(question)) return;
    const r = await api(`/api/admin/orders/${o.id}/${action}`, { method: 'POST' });
    if (action === 'recheck') alert(`The payment company says: ${r.result}`);
    go('#/orders');
  });
  const list = (rows) => h('ul', { class: 'list' }, rows.map((o) => h('li', {},
    h('div', { class: 'row' }, h('strong', { class: 'grow' }, `${o.title} · ${money(o.amount)}${o.listPrice && o.listPrice !== o.amount ? ` (offer, normal ${money(o.listPrice)})` : ''}`), h('span', { class: `tag ${o.status}` }, o.status.replace('_', ' '))),
    h('div', { class: 'muted' }, `${o.ref}${session.user.viewOnly ? ' · Customer details hidden' : ` · ${o.customer} · ${o.phone}`} · ${when(o.createdAt)}${o.receipt ? ` · Receipt ${o.receipt}` : ''}${o.fulfilledAt ? ' · Delivered' : ''}`),
    h('div', { class: 'pre' }, o.mode === 'online' ? 'Online item: send it in chat.' : o.delivery),
    o.dispatch && o.dispatch !== 'none' && h('div', {}, h('span', { class: 'tag' }, DISPATCH[o.dispatch]), h('span', { class: 'muted' }, `${o.handler ? ` · prepared by ${o.handler}` : ' · waiting for an admin to be online'}${o.deliverer ? ` · deliverer ${o.deliverer}` : ''}`)),
    can('delivery') && o.dispatch === 'new' && (o.handlerId === session.user.id || isOwner()) && h('div', {}, run(o, 'ready', 'Packed: call a deliverer')),
    can('delivery') && o.dispatch === 'assigned' && (o.handlerId === session.user.id || isOwner()) && form(codeField('Code the deliverer gives you', 6), 'Hand over', async (f) => {
      await api(`/api/admin/orders/${o.id}/handover`, { method: 'POST', body: { code: f.code } });
      go('#/orders');
    }),
    o.lat !== null && o.lat !== undefined && locationLinks(o.lat, o.lon), o.note && h('div', {}, o.note),
    h('div', { class: 'row' }, o.clientId && can('chats') && h('a', { class: 'button ghost', href: `#/chat/${o.clientId}` }, 'Chat'),
      can('delivery') && o.status === 'paid' && !o.fulfilledAt && (!o.dispatch || o.dispatch === 'none') && run(o, 'fulfil', 'Mark delivered'),
      can('payments') && ['pending', 'review', 'failed'].includes(o.status) && run(o, 'recheck', 'Check the payment'),
      can('payments') && o.status === 'review' && run(o, 'release', 'Close and free the item', 'Only do this if your payment records show NO money for this order. Continue?'),
      can('payments') && o.status === 'review' && run(o, 'owe-refund', 'Money received: refund it', 'Use this if your payment records show the money arrived. Continue?'),
      can('payments') && o.status === 'paid' && o.dispatch !== 'out' && !o.fulfilledAt && o.dispatch !== 'delivered' && run(o, 'refund-restock', 'Refund and put back in stock', 'Start a refund and put the item back in stock? The money is sent back afterwards.'),
      can('payments') && o.status === 'paid' && o.dispatch !== 'out' && run(o, 'refund', 'Refund, do not restock', 'Start a refund WITHOUT putting the item back in stock (for an item that was delivered or damaged)?'),
      can('payments') && o.status === 'refund_due' && run(o, 'refunded', 'I have refunded it', 'Confirm you sent the money back?')))));
  show(h('h1', {}, 'Orders'), h('p', { class: 'muted' }, 'Only a payment confirmed by the payment company can mark an order paid.'), h('h2', {}, `Needs action (${open.length})`), list(open), h('h2', {}, 'Other recent orders'), list(recent));
  };
  // New orders and handovers show up on their own, unless the admin is typing (a code, say).
  onLive = () => { if (!['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) draw().catch(() => {}); };
  await draw();
}

// ---- Deliverers: live location, orders to take, the handover code, chat with the customer ----
const duty = { watch: null, timer: null, last: null, error: '', wake: null };
// Keeps the screen awake while the page is open. A website cannot track once the page is closed or the screen is off.
async function keepAwake() { try { duty.wake = await navigator.wakeLock?.request('screen'); } catch { /* not supported or refused */ } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && duty.watch !== null) keepAwake(); });
const sendPosition = () => { if (duty.last) api('/api/admin/courier/location', { method: 'POST', body: duty.last }).catch(() => {}); };
function dutyOn() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) { duty.error = 'This device cannot share its location.'; return resolve(false); }
    let first = true;
    duty.watch = navigator.geolocation.watchPosition(({ coords }) => {
      duty.last = { lat: Number(coords.latitude.toFixed(6)), lon: Number(coords.longitude.toFixed(6)) };
      duty.error = '';
      sendPosition();
      if (first) { first = false; duty.timer = setInterval(sendPosition, 30000); keepAwake(); resolve(true); }
    }, () => { duty.error = 'Allow location for this site in your browser, then try again.'; if (first) { first = false; dutyOff(false); resolve(false); } },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  });
}
async function dutyOff(tell = true) {
  if (duty.watch !== null) navigator.geolocation.clearWatch(duty.watch);
  clearInterval(duty.timer);
  duty.wake?.release().catch(() => {}); duty.wake = null;
  duty.watch = duty.timer = duty.last = null;
  if (tell) await api('/api/admin/courier/off', { method: 'POST' }).catch(() => {});
}

// The pop-up where the deliverer types the code the customer reads out. It sends itself on the last character.
function askCustomerCode(o, done) {
  const dialog = h('dialog', { class: 'popup', 'aria-label': 'Customer\'s code' });
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.append(h('h2', {}, 'Input customer\'s code here'),
    h('p', { class: 'muted' }, `The customer was sent a code for ${o.ref}. They give it to you once they have seen their order.`),
    form(codeField('Customer\'s code', 6), 'Verify', async (f) => {
      await api(`/api/admin/courier/orders/${o.id}/delivered`, { method: 'POST', body: { code: f.code } });
      close();
      await done();
    }),
    h('button', { type: 'button', class: 'ghost', onclick: close }, 'Cancel'));
  dialog.addEventListener('cancel', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector('input[name="code"]').focus();
}

async function deliveries() {
  const box = h('div', {});
  const chats = new Map(); // order id -> refresh function, so live updates never wipe a message being typed
  const calls = new Map(); // order id -> its call panel, kept so redrawing the page never cuts a call
  let seen = '';
  const jobCard = (o, mine) => {
    const details = h('div', {}, h('p', { class: 'muted' }, `Customer: ${o.customer} · from ${o.handler}`), h('p', { class: 'pre' }, o.delivery || 'No written details'),
      o.lat !== null && o.lat !== undefined && locationLinks(o.lat, o.lon));
    if (o.lat !== null && o.lat !== undefined) {
      const maps = h('details', { ontoggle: (e) => { if (e.target.open && !maps.dataset.done) { maps.dataset.done = '1'; maps.append(mapBox(o.lat, o.lon)); } } }, h('summary', {}, 'Show the customer\'s location on a map'));
      details.append(maps);
    }
    const parts = [h('strong', {}, o.title), h('span', { class: 'muted' }, ` · ${o.ref}`)];
    if (!mine) return h('li', {}, ...parts, h('details', {}, h('summary', {}, `Ready with ${o.handler}: details`), details),
      act('Take this order', async () => { await api(`/api/admin/courier/orders/${o.id}/claim`, { method: 'POST' }); await draw(true); }, ''));
    const extra = [];
    if (o.dispatch === 'assigned') extra.push(h('p', {}, `Give this code to ${o.handler}. They type it in to hand you the order:`), codeDigits(o.code || '------'));
    if (o.dispatch === 'out') {
      const ui = chatBox(`/api/admin/courier/orders/${o.id}/chat`, false, session.user.id);
      chats.set(o.id, ui.refresh);
      if (!calls.has(o.id)) calls.set(o.id, callPanel(`/api/admin/courier/orders/${o.id}/call`));
      extra.push(calls.get(o.id));
      extra.push(h('details', { ontoggle: (e) => { if (e.target.open) ui.refresh(); } }, h('summary', {}, 'Chat with the customer'), ui.box,
        form([field('Message', 'body', { tag: 'textarea', required: true, maxlength: '500' })], 'Send', async (f, el) => {
          await api(`/api/admin/courier/orders/${o.id}/chat`, { method: 'POST', body: f }); el.reset(); await ui.refresh();
        })),
      act(o.arrived ? 'Enter customer\'s code' : 'Deliver product', async () => {
        if (!o.arrived) await api(`/api/admin/courier/orders/${o.id}/arrived`, { method: 'POST' }); // the customer now gets the code
        askCustomerCode(o, () => draw(true));
        if (!o.arrived) await draw(true);
      }, ''));
    }
    return h('li', {}, ...parts, h('div', {}, h('span', { class: 'tag' }, DISPATCH[o.dispatch])), details, ...extra);
  };
  async function draw(force) {
    const j = await api('/api/admin/courier/jobs');
    const sig = JSON.stringify([j, duty.watch !== null, duty.error]);
    if (!force && sig === seen) { for (const r of chats.values()) r().catch(() => {}); return; }
    if (!force && box.contains(document.activeElement) && ['TEXTAREA', 'INPUT'].includes(document.activeElement.tagName)) return; // never wipe a message being typed
    seen = sig;
    chats.clear();
    const live = duty.watch !== null;
    box.replaceChildren(
      h('div', { class: 'panel' }, h('h2', {}, live ? 'Your live location is on' : 'Your live location is off'),
        h('p', { class: 'muted' }, live ? 'The shop can see where you are while this page stays open. Keep this page open and your screen on: when the page is closed or the screen is off, your phone stops sharing and you show as offline.' : 'Turn it on to see ready orders and to get the handover code. The shop and your supervisors can see it while it is on.'),
        duty.error && h('p', { class: 'error' }, duty.error),
        live ? act('Turn off', async () => { await dutyOff(); await draw(true); }) : act('Turn on live location', async () => { await dutyOn(); await draw(true); }, '')),
      h('div', { class: 'panel' }, h('h2', {}, 'Your phone number'), h('p', { class: 'muted' }, 'Customers see this number while their order is with you, so they can call you. Yours is never shown to anyone else.'),
        form([field('Phone number', 'phone', { type: 'tel', required: true, value: j.phone ? `0${j.phone.slice(3)}` : '' })], 'Save', async (f) => {
          await api('/api/admin/courier/phone', { method: 'POST', body: f });
        }, { lock: true, editLabel: 'Edit number' })),
      h('h2', {}, `My orders (${j.mine.length} of ${j.max})`),
      j.mine.length ? h('ul', { class: 'list' }, j.mine.map((o) => jobCard(o, true))) : h('p', { class: 'muted' }, 'Nothing assigned to you.'),
      h('h2', {}, 'Ready to take'),
      !j.onDuty ? h('p', { class: 'muted' }, 'Turn on your live location to see them.') : j.open.length ? h('ul', { class: 'list' }, j.open.map((o) => jobCard(o, false))) : h('p', { class: 'muted' }, 'No orders are waiting.'));
  }
  show(h('h1', {}, 'Deliveries'), box);
  onLive = () => draw().catch(() => {});
  timer = setInterval(() => draw().catch(() => {}), 20000);
  await draw(true);
}

// ---- Supervisors and the main admin: where deliverers are and what state every order is in ----
async function tracking() {
  const callBoxes = new Map(); // kept between redraws so the page refreshing never cuts a call
  const callFor = (c) => { if (!callBoxes.has(c.id)) callBoxes.set(c.id, callRow(`/api/admin/staff/${c.id}/call`, `Call ${c.name}`)); return callBoxes.get(c.id); };
  const draw = async () => {
    const t = await api('/api/admin/tracking');
    const court = h('ul', { class: 'list' }, t.couriers.length ? t.couriers.map((c) => h('li', {},
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, c.name), h('span', { class: 'tag' }, c.onDuty ? 'Location on' : 'Offline'), h('span', { class: 'muted' }, `${c.jobs} carrying`)),
      callFor(c),
      c.onDuty && c.lat !== null ? [h('div', { class: 'muted' }, `Updated ${ago(c.locatedAt)}`), locationLinks(c.lat, c.lon),
        h('details', { ontoggle: (e) => { if (e.target.open && !e.target.dataset.done) { e.target.dataset.done = '1'; e.target.append(mapBox(c.lat, c.lon)); } } }, h('summary', {}, 'Show on a map'))]
        : h('div', { class: 'muted' }, c.locatedAt ? `Last seen ${ago(c.locatedAt)}` : 'Has not been on duty yet')))
      : h('li', { class: 'muted' }, 'No deliverers yet. Add them in Admins.'));
    const states = ['new', 'ready', 'assigned', 'out', 'delivered'];
    const rows = h('ul', { class: 'list' }, t.orders.length ? t.orders.map((o) => h('li', {},
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, `${o.title}`), h('span', { class: 'tag' }, DISPATCH[o.dispatch])),
      h('div', { class: 'muted' }, `${o.ref} · customer ${o.customer} · ${when(o.createdAt)}`),
      h('div', { class: 'muted' }, `Prepared by ${o.handler || 'nobody yet'} · deliverer ${o.deliverer || 'not yet'}${o.leftAt ? ` · left ${when(o.leftAt)}` : ''}${o.deliveredAt ? ` · delivered ${when(o.deliveredAt)}` : ''}`)))
      : h('li', { class: 'muted' }, 'No deliveries right now.'));
    const counts = h('p', { class: 'muted' }, states.map((s) => `${DISPATCH[s]}: ${t.orders.filter((o) => o.dispatch === s).length}`).join(' · '));
    show(h('h1', {}, 'Tracking'), h('h2', {}, 'Deliverers'), court, h('h2', {}, 'Orders'), counts, rows);
  };
  onLive = () => draw().catch(() => {});
  timer = setInterval(() => draw().catch(() => {}), 15000);
  await draw();
}

// ---- Offers (main admin): a percentage off for admins, supervisors or deliverers who buy from the shop ----
const GROUP_NAMES = { admin: 'Admins', supervisor: 'Supervisors', deliverer: 'Deliverers' };
// Item deals: a supervisor, or an admin who manages items, lowers one item's price for everyone.
async function dealsPage() {
  const list = await api('/api/admin/deals');
  const maker = isOwner() || isSupervisor(); // other admins can look at deals but not change them
  let chosen = null;
  const picked = h('p', { class: 'muted', 'aria-live': 'polite' }, 'No item chosen yet.');
  const results = h('ul', { class: 'list' });
  const search = h('input', { type: 'search', placeholder: 'Search items by name', 'aria-label': 'Search items' });
  let wait = null;
  const look = async () => {
    const found = await api(`/api/admin/deals/items?q=${encodeURIComponent(search.value.trim())}`);
    results.replaceChildren(...found.map((i) => h('li', { class: 'row' }, h('span', { class: 'grow' }, `${i.title} · ${money(i.price)}`),
      h('button', { type: 'button', class: 'second', onclick: () => { chosen = i; picked.textContent = `Chosen: ${i.title} (${money(i.price)})`; results.replaceChildren(); } }, 'Choose'))));
    if (!found.length) results.replaceChildren(h('li', { class: 'muted' }, 'No items match.'));
  };
  search.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(() => look().catch(() => {}), 300); });
  const make = form([
    field('Type of deal', 'kind', { tag: 'select', options: [['percent', 'Percent off'], ['amount', 'Money off (KES)']] }),
    field('How much (percent 1 to 90, or KES)', 'value', { type: 'number', required: true, min: '1', value: '10' }),
  ], 'Add deal', async (f) => {
    if (!chosen) throw new Error('Choose an item first');
    await api('/api/admin/deals', { method: 'POST', body: { itemId: chosen.id, kind: f.kind, value: Number(f.value) } });
    toast('Published successfully');
    go('#/deals');
  });
  const row = (d) => {
    const edit = form([
      field('Type of deal', 'kind', { tag: 'select', options: [['percent', 'Percent off'], ['amount', 'Money off (KES)']], value: d.percent ? 'percent' : 'amount' }),
      field('How much', 'value', { type: 'number', required: true, min: '1', value: String(d.percent || d.offKes) }),
    ], 'Save deal', async (f) => { await api(`/api/admin/deals/${d.id}`, { method: 'PATCH', body: { kind: f.kind, value: Number(f.value) } }); toast('Published successfully'); }, { lock: true, editLabel: 'Edit deal' });
    return h('li', {},
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, d.title), h('span', { class: 'tag' }, d.active ? 'on' : 'off')),
      h('div', { class: 'price' }, h('s', { class: 'was' }, money(d.price)), ' ', money(d.sale), h('span', { class: 'tag offer' }, d.percent ? `${d.percent}% off` : `KES ${d.offKes} off`)),
      h('div', { class: 'muted' }, `Made by ${d.createdBy || 'someone who has left'} · last changed by ${d.changedBy || 'someone who has left'}, ${when(d.updatedAt)}`),
      maker && h('details', {}, h('summary', {}, 'Change this deal'), edit),
      maker && h('div', { class: 'row' }, act(d.active ? 'Switch off' : 'Switch on', async () => { await api(`/api/admin/deals/${d.id}`, { method: 'PATCH', body: { active: !d.active } }); go('#/deals'); }),
        act('Delete', async () => { if (confirm('Delete this deal?')) { await api(`/api/admin/deals/${d.id}`, { method: 'DELETE' }); go('#/deals'); } }, 'danger')));
  };
  show(h('h1', {}, 'Item deals'),
    h('p', { class: 'muted' }, maker ? 'Lower the price of one item for everyone. Customers see the real price struck through, the new price and the deal. Supervisors and the main admin share the same deals. The activity log records who made each change.' : 'These are the deals supervisors and the main admin have made. You can look at them but not change them.'),
    maker && h('div', { class: 'panel' }, h('h2', {}, 'New deal'), search, results, picked, make),
    h('h2', {}, 'Current deals'),
    h('ul', { class: 'list' }, list.length ? list.map(row) : h('li', { class: 'muted' }, 'No deals yet.')));
  if (maker) look().catch(() => {});
}

async function offersPage() {
  const [{ offers: list, linked }, cats] = await Promise.all([api('/api/admin/offers'), api('/api/categories')]);
  const groupOptions = Object.entries(GROUP_NAMES);
  const make = form([
    field('Who gets it', 'group', { tag: 'select', options: groupOptions }),
    field('Category', 'categoryId', { tag: 'select', options: [['', 'All categories'], ...cats.map((c) => [c.id, c.name])] }),
    field('Percent off (1 to 90)', 'percent', { type: 'number', required: true, min: '1', max: '90', value: '10' }),
    field('Discounted orders per person (then the normal price applies)', 'maxOrders', { type: 'number', required: true, min: '1', max: '100', value: '3' }),
  ], 'Add offer', async (f) => {
    await api('/api/admin/offers', { method: 'POST', body: { group: f.group, categoryId: f.categoryId ? Number(f.categoryId) : null, percent: Number(f.percent), maxOrders: Number(f.maxOrders) } });
    go('#/offers');
  });
  const link = form([
    field('Customer account email', 'email', { type: 'email', required: true }),
    field('Group', 'group', { tag: 'select', options: [...groupOptions, ['', 'None (remove)']] }),
  ], 'Save', async (f) => {
    await api('/api/admin/price-groups', { method: 'PUT', body: { email: f.email, group: f.group || null } });
    go('#/offers');
  });
  show(h('h1', {}, 'Offers'),
    h('p', { class: 'muted' }, 'A person in a group sees the normal price struck through and the offer price. In a cart, only as many items as the person has discounted orders left get the offer (the dearest first). Staff buy with a normal customer account: link that account to a group below.'),
    h('div', { class: 'panel' }, h('h2', {}, 'New offer'), make),
    h('h2', {}, 'Current offers'),
    h('ul', { class: 'list' }, list.length ? list.map((o) => h('li', {},
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, `${GROUP_NAMES[o.group]} · ${o.category || 'all categories'} · ${o.percent}% off`), h('span', { class: 'tag' }, o.active ? 'on' : 'off')),
      h('div', { class: 'muted' }, `First ${o.maxOrders} orders per person · ${o.used} used so far`),
      h('div', { class: 'row' }, act(o.active ? 'Switch off' : 'Switch on', async () => { await api(`/api/admin/offers/${o.id}`, { method: 'PATCH', body: { active: !o.active } }); go('#/offers'); }),
        act('Delete', async () => { if (confirm('Delete this offer?')) { await api(`/api/admin/offers/${o.id}`, { method: 'DELETE' }); go('#/offers'); } }, 'danger'))))
      : h('li', { class: 'muted' }, 'No offers yet.')),
    h('div', { class: 'panel' }, h('h2', {}, 'Customer accounts in a group'), link),
    h('ul', { class: 'list' }, linked.map((u) => h('li', { class: 'row' }, h('span', { class: 'grow' }, `${u.name} · ${u.email}`), h('span', { class: 'tag' }, GROUP_NAMES[u.group])))));
}

async function chats() {
  const draw = async () => {
    const rows = await api('/api/admin/threads');
    show(h('h1', {}, 'Customer chats'),
      h('p', { class: 'muted' }, session.user.role === 'owner' ? 'You are supervising: you can read chats and remind admins, but only admins reply to customers.'
        : 'New chats take turns among the admins who are online.'),
      h('ul', { class: 'list' }, rows.map((t) => h('li', { class: 'row' }, avatar(t.clientId),
        h('a', { class: 'grow', href: `#/chat/${t.clientId}` }, `${t.name}: ${t.last.slice(0, 90)}`), t.unread && h('span', { class: 'tag' }, 'new'),
        needsReply(t) || (t.assignee && h('span', { class: 'muted' }, `With ${t.assignee}`)), h('span', { class: 'muted' }, when(t.at))))));
  };
  onLive = draw;
  await draw();
}
async function chat(clientId) {
  if (!/^\d+$/.test(clientId)) return go('#/chats');
  const { box, refresh } = chatBox(`/api/admin/threads/${clientId}`, true);
  const status = h('div', { class: 'row', 'aria-live': 'polite' });
  // The forms are made once and only hidden or shown, so live updates never wipe what is being typed.
  const reply = form(field('Reply', 'body', { tag: 'textarea', required: true, maxlength: '2000' }), 'Send', async (f, el) => {
    await api(`/api/admin/threads/${clientId}`, { method: 'POST', body: f }); el.reset(); await update();
  });
  const sent = h('p', { class: 'muted' });
  const remind = form(field('Message to the admin (the customer cannot see this)', 'body', { tag: 'textarea', required: true, maxlength: '500', value: 'Please reply to this chat.' }), 'Send to admin', async (f) => {
    await api(`/api/admin/threads/${clientId}/remind`, { method: 'POST', body: f }); sent.textContent = 'Sent. They will see it on their admin page.';
  });
  reply.hidden = true;
  remind.hidden = true;
  async function update() {
    await refresh();
    const turn = await api(`/api/admin/threads/${clientId}/turn`);
    status.replaceChildren(...[needsReply(turn), turn.assignee && h('span', { class: 'muted' }, turn.mine ? 'This chat is yours.' : `With ${turn.assignee}${turn.online ? '' : ' (offline)'}.`),
      !isOwner() && !turn.canReply && h('span', { class: 'muted' }, 'You can read it, but it is not your turn.')].filter(Boolean));
    reply.hidden = !turn.canReply;
    remind.hidden = !(isOwner() && turn.assignee);
  }
  show(h('h1', {}, 'Chat'), status, box, reply, remind, isOwner() && sent);
  onLive = update;
  await update();
}

async function profile() {
  const u = session.user;
  const mine = isOwner() ? null : await api('/api/admin/my-performance');
  const picture = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', 'aria-label': 'Choose profile picture',
    onchange: async (e) => {
      try { await api('/api/admin/profile/avatar', { method: 'PUT', file: e.target.files[0] }); location.reload(); } catch (err) { alert(err.message); }
    } });
  show(h('div', { class: 'narrow' }, h('h1', {}, 'My profile'), h('div', { class: 'panel' }, avatar(u.hasAvatar && u.id, true), h('p', {}, picture),
    form(field('Name', 'name', { required: true, value: u.name }), 'Save name', async (f) => { await api('/api/admin/profile', { method: 'PATCH', body: f }); session.user.name = f.name; drawWho(); }, { lock: true, editLabel: 'Edit name' })),
  h('h2', {}, 'Change password'), h('div', { class: 'panel' }, form([field('Current password', 'current', { type: 'password', required: true }),
    field('New password', 'next', { type: 'password', required: true, minlength: '12', autocomplete: 'new-password' })], 'Change', async (f, el) => {
    await api('/api/admin/profile/password', { method: 'POST', body: f }); el.reset(); alert('Password changed.');
  })), mine && [h('h2', {}, 'My performance'), h('div', { class: 'panel' },
    h('p', { class: 'muted' }, `Published ${when(mine.publishedAt)}, covering ${period(mine.days)}.`), figures(mine.figures))], h('p', {}, act('Sign out', async () => { await api('/api/admin/auth/logout', { method: 'POST' }); await start(); }, 'danger'))));
}

async function team() {
  const rows = await api('/api/admin/staff');
  // Tick what an admin works on, then save. Nothing ticked means everything.
  const cats = await api('/api/categories');
  const roles = (s) => {
    const mk = ([value, text]) => h('label', {}, h('input', { type: 'checkbox', value, checked: s.roles.includes(value) }), text);
    const boxes = ROLES.map(mk);
    const groups = GROUPS.map(mk);
    const sectors = cats.map((c) => h('label', {}, h('input', { type: 'checkbox', value: String(c.id), checked: (s.sectors || []).includes(c.id) }), c.name));
    const inputs = (list) => list.map((b) => b.querySelector('input'));
    const said = h('span', { class: 'muted', 'aria-live': 'polite' }, s.roles.length ? '' : 'All roles');
    const sectorRow = h('div', { class: 'roles', role: 'group', 'aria-label': `Sectors for ${s.name}` }, h('span', { class: 'muted' }, 'Sectors (item categories) this admin prepares orders for; none ticked = all:'), sectors);
    // A group excludes every other role, and a role excludes the groups.
    const sync = (e) => {
      const t = e?.target;
      if (t?.checked && GROUPS.some(([v]) => v === t.value)) { for (const i of [...inputs(boxes), ...inputs(groups)]) { if (i !== t) i.checked = false; } }
      else if (t?.checked) { for (const i of inputs(groups)) i.checked = false; }
      const all = [...inputs(boxes), ...inputs(groups)];
      sectorRow.hidden = !(all.find((i) => i.value === 'delivery').checked || !all.some((i) => i.checked));
    };
    const el = h('div', { 'aria-label': `Roles for ${s.name}`, onchange: sync },
      h('div', { class: 'roles', role: 'group' }, h('span', { class: 'muted' }, 'Roles:'), boxes),
      h('div', { class: 'roles', role: 'group' }, h('span', { class: 'muted' }, 'Or a group of its own:'), groups), sectorRow,
      h('div', { class: 'row' }, saveButton('Save roles', () => el, async () => {
        const chosen = [...inputs(boxes), ...inputs(groups)].filter((i) => i.checked).map((i) => i.value);
        const picked = sectorRow.hidden ? [] : inputs(sectors).filter((i) => i.checked).map((i) => Number(i.value));
        await api(`/api/admin/staff/${s.id}/roles`, { method: 'PUT', body: { roles: chosen, sectors: picked } });
        return chosen.length ? 'Saved' : 'Saved: all roles';
      }, { editLabel: 'Edit roles' }), said));
    sync();
    return el;
  };
  const run = (s, action, label, cls) => act(label, async () => {
    if (action === 'remove' && !confirm(`Remove ${s.name}? They are signed out at once.`)) return;
    await api(`/api/admin/staff/${s.id}/${action}`, { method: 'POST' }); go('#/team');
  }, cls);
  // Each row shows only the name, email and status. Everything else opens when the row's "Manage" is pressed.
  show(h('h1', {}, 'Admins'), h('p', { class: 'muted' }, 'Approve only people you know. Check the email with them first. Leave all roles unticked to give an admin every role.'), h('ul', { class: 'list' }, rows.map((s) => h('li', {}, h('div', { class: 'row' },
    avatar(s.id), h('span', { class: 'grow' }, `${s.name} · ${s.email}`), h('span', { class: `tag ${s.status}` }, `${s.role} · ${s.status}`)),
    s.status === 'active' && String(s.id) !== String(session.user.id) && callRow(`/api/admin/staff/${s.id}/call`, `Call ${s.name}`),
    s.role === 'admin' && s.status !== 'removed' && h('details', { open: s.status === 'pending' }, h('summary', {}, s.status === 'pending' ? 'Approve or remove' : 'Manage this admin'), h('div', { class: 'row' },
    s.status !== 'pending' && h('span', { class: 'tag' }, s.viewOnly ? 'view only' : 'publishing'),
    s.role === 'admin' && [s.status === 'pending' && (s.confirmed ? [run(s, 'approve', 'Approve for publishing', ''), run(s, 'approve-view', 'Approve as view only', 'second')] : h('span', { class: 'muted' }, 'waiting for email confirmation')), s.status === 'active' && run(s, 'suspend', 'Suspend'),
      ['active', 'suspended'].includes(s.status) && (s.viewOnly ? run(s, 'publishing', 'Allow publishing') : run(s, 'view-only', 'Make view only')),
      s.status === 'suspended' && run(s, 'restore', 'Restore'), s.status !== 'removed' && run(s, 'remove', 'Remove', 'danger')]), s.status !== 'pending' && roles(s))))));
}

const period = (days) => (days === 1 ? 'today' : `the last ${days} days`);
const duration = (seconds) => {
  if (seconds === null || seconds === undefined) return '-';
  const minutes = Math.round(seconds / 60);
  return minutes < 1 ? `${seconds} s` : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
function figures(r) {
  const pairs = [['Time online', duration(r.onlineSeconds)], ['Chats answered', r.answered], ['Slow (over 10 min)', r.slow],
    ['Passed on unanswered', r.missed], ['Average answer time', duration(r.averageSeconds)], ['Longest wait', duration(r.longestSeconds)],
    ['Waiting now', r.waitingNow], ['Overdue now', r.overdueNow], ['Reminders from you', r.reminders], ['Sign-ins', r.signIns],
    ['Items added', r.itemsAdded], ['Item edits', r.itemsEdited], ['Items removed', r.itemsRemoved], ['Orders delivered', r.ordersDelivered], ['Payment actions', r.paymentActions]];
  return h('dl', { class: 'figures' }, pairs.map(([name, value]) => h('div', {}, h('dt', {}, name === 'Reminders from you' && !isOwner() ? 'Reminders received' : name), h('dd', {}, String(value)))));
}

// A score out of 100 for ranking admins from best to worst. Only the parts that apply to an admin count, so
// someone who only works on items is not marked down for having no chats, and the other way round.
//   Answer speed   35: average time to answer a chat, against the 10 minute limit
//   Chat reliability 25: chats answered in time, out of everything answered, passed on or overdue
//   Work done      25: items added (3 points), edits (1), orders delivered (3), payment actions (2); 6 points a day is full marks
//   Time online    15: time with the admin page open, 3 hours a day is full marks
const score = (r, days) => {
  const has = (role) => !r.roles.length || r.roles.includes(role);
  const part = (weight, value) => (value === null ? null : { weight, value: Math.min(1, Math.max(0, value)) });
  const handled = r.answered + r.missed + r.overdueNow;
  const points = r.itemsAdded * 3 + r.itemsEdited + r.ordersDelivered * 3 + r.paymentActions * 2;
  const parts = [
    part(35, has('chats') && r.answered > 0 ? 1 - r.averageSeconds / 600 : null),
    part(25, has('chats') && handled > 0 ? (r.answered - r.slow) / handled : null),
    part(25, !r.viewOnly && (has('items') || has('delivery') || has('payments')) ? points / (6 * days) : null),
    part(15, r.onlineSeconds / (3 * 3600 * days)),
  ].filter(Boolean);
  const weights = parts.reduce((n, p) => n + p.weight, 0);
  return Math.round((100 * parts.reduce((n, p) => n + p.weight * p.value, 0)) / weights);
};

let periodChosen = 7;
let timer;
async function performance() {
  if (!isOwner()) return go('#/items');
  const body = h('div');
  const choose = h('select', { 'aria-label': 'Period', onchange: (e) => { periodChosen = Number(e.target.value); draw(); } },
    [1, 7, 30].map((d) => h('option', { value: String(d) }, d === 1 ? 'Today' : `Last ${d} days`)));
  choose.value = String(periodChosen);
  async function draw() {
    const data = await api(`/api/admin/performance?days=${periodChosen}`);
    body.replaceChildren(...[
      h('p', { class: 'muted' }, data.published ? `Published ${when(data.published.publishedAt)}, covering ${period(data.published.days)}. Each admin sees only their own figures, on their Profile page.` : 'Not published: only you can see this.'),
      h('div', { class: 'row' }, act('Publish these figures', async () => {
        if (!confirm('Show each admin their own figures for this period?')) return;
        await api('/api/admin/performance', { method: 'POST', body: { days: periodChosen } }); toast('Published successfully'); await draw();
      }, ''), data.published && act('Unpublish', async () => { await api('/api/admin/performance', { method: 'DELETE' }); await draw(); })),
      h('p'),
      data.admins.length > 1 && h('p', { class: 'muted' }, 'Ranked from best to worst performing admin for this period.'),
      h('details', {}, h('summary', {}, 'How the score is worked out'), h('p', { class: 'muted pre' }, 'Each admin gets a score out of 100.\nAnswer speed (35): how fast chats are answered, against the 10 minute limit.\nChat reliability (25): chats answered in time, out of chats answered, passed on or overdue.\nWork done (25): items added, edited, orders delivered and payment actions. Six points a day is full marks.\nTime online (15): time with the admin page open. Three hours a day is full marks.\nOnly the parts that fit an admin\'s roles count, so nobody is marked down for work they cannot do. Admins in view only mode are not scored on work done.')),
      h('ul', { class: 'list' }, data.admins.map((r) => ({ r, score: score(r, periodChosen) })).sort((a, b) => b.score - a.score || b.r.answered - a.r.answered || a.r.name.localeCompare(b.r.name))
        .map(({ r, score: points }, place) => h('li', {}, h('div', { class: 'row' }, h('strong', {}, `#${place + 1}`), avatar(r.id), h('strong', { class: 'grow' }, r.name), h('span', { class: 'tag' }, `Score ${points}/100`),
        h('span', { class: `tag ${r.online ? 'active' : ''}` }, r.online ? 'online' : r.lastSeen ? `last seen ${when(r.lastSeen)}` : 'offline')),
        h('details', {}, h('summary', {}, 'Show details'), h('div', { class: 'row' }, h('span', { class: 'tag' }, r.roles.length ? r.roles.join(', ') : 'all roles'), r.viewOnly && h('span', { class: 'tag' }, 'view only')), figures(r))))),
      !data.admins.length && h('p', {}, 'There are no admins yet.')].filter(Boolean));
  }
  show(h('h1', {}, 'Admin performance'), h('p', { class: 'muted' }, 'Updates on its own. "Time online" is time with the admin page open.'), h('div', { class: 'narrow' }, choose), body);
  onLive = draw;
  clearInterval(timer);
  timer = setInterval(() => draw().catch(() => {}), 30000);
  await draw();
}
async function activity() {
  const rows = await api('/api/admin/audit');
  show(h('h1', {}, 'Recent activity'), h('ul', { class: 'list' }, rows.map((a) => h('li', {}, `${when(a.at)} · ${a.actor || 'unknown'} · ${a.action} ${a.target} · ${a.ip}`))));
}

// A call to one staff member. The call panel is made only while the drop-down is open, so closed rows never listen for calls.
function callRow(base, label) {
  const box = h('details', { ontoggle: (e) => {
    const d = e.currentTarget;
    d.querySelector('.call')?.remove(); // a closed drop-down stops listening
    if (d.open) d.append(callPanel(base));
  } }, h('summary', {}, label));
  return box;
}
// The page a staff member lands on when someone calls them.
async function incomingCall(id) {
  if (!/^\d+$/.test(id || '')) return go('#/');
  show(h('h1', {}, 'Call'), h('p', { class: 'muted' }, 'Press Answer when it rings.'), callPanel(`/api/admin/staff/${id}/call`));
}
const routes = { items, item, call: incomingCall, categories, offers: offersPage, deals: dealsPage, inventory: inventoryPage, orders, chats, chat, deliveries, tracking, profile, team, performance, activity };
async function route() {
  onLive = () => {};
  clearInterval(timer);
  const [, first, token] = location.hash.split('/');
  if (first === 'confirm') return confirmRequest(token);
  if (!session.user) { banner.hidden = true; testBanner.hidden = true; dutyNote.replaceChildren(); return signedOut(); }
  const [, asked, arg] = location.hash.split('/');
  // The main admin can change someone's mode at any time, so ask again on every page.
  const me = await api('/api/admin/me');
  if (!me.user) return start();
  session.user = me.user;
  banner.hidden = !me.user.viewOnly;
  testBanner.hidden = !me.mpesaTest;
  const links = [can('items') && ['items', 'Items'], isOwner() && ['categories', 'Categories'], isOwner() && ['offers', 'Offers'], isOwner() && ['inventory', 'Inventory'], (can('items') || isSupervisor()) && ['deals', 'Deals'], can('delivery', 'payments') && ['orders', 'Orders'], can('chats') && ['chats', 'Chats'], isCourier() && ['deliveries', 'Deliveries'], (isOwner() || isSupervisor()) && ['tracking', 'Tracking'],
    ...(isOwner() ? [['team', 'Admins'], ['performance', 'Performance'], ['activity', 'Activity']] : []), ['profile', 'Profile']].filter(Boolean);
  const name = asked || links[0][0];
  barPages = links.filter(([r]) => r !== 'profile').map(([r, t]) => ({ r, t, ic: PAGE_ICON[r], onBar: ON_BAR.includes(r) }));
  for (const p of barPages) p.el = navItem({ href: `#/${p.r}`, icon: icon(p.ic), label: p.t, cls: 'n-page', current: p.r === name });
  nav.replaceChildren(...barPages.map((p) => p.el),
    navItem({ href: '#/profile', icon: profileIcon(session.user), label: tabName(session.user.name), cls: 'n-profile profile-link', current: name === 'profile' }),
    h('button', { type: 'button', class: 'nav-act mobile-only danger-text', onclick: signOut }, 'Sign out'));
  layoutBar();
  drawWho();
  drawDuty(!asked);
  try { await (Object.hasOwn(routes, name) ? routes[name] : routes[links[0][0]])(arg); }
  catch (e) {
    if (e.status === 401) return start();
    show(h('p', {}, e.message));
  }
}

async function start() {
  const me = await api('/api/admin/me');
  session.csrf = me.csrf || '';
  session.user = me.user && !me.setupRequired ? me.user : null;
  footer(siteConfig, session.user?.roles.includes('deliverer') ? 'deliverer' : 'admin'); // deliverers get their own privacy page
  live?.close();
  drawWho();
  bell.show(Boolean(session.user));
  await drawNotes();
  if (me.user && me.setupRequired) { nav.replaceChildren(); return setupTwoStep(); }
  if (session.user) {
    live = new EventSource('/api/admin/events');
    live.onmessage = () => { onLive(); drawNotes(); bell.refresh(); };
    live.onopen = () => { onLive(); drawNotes(); };
  }
  return route();
}

const siteConfig = await api('/api/config');
footer(siteConfig, 'admin');
window.addEventListener('hashchange', route);
await start();
