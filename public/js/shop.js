// The customer side. The part of the address after "#" chooses the page.
import { callPanel } from './call.js';
import { addressFields, addressLine, countryCode } from './address.js';
import { startHuman } from './human.js';
import { h, api, session, money, when, ago, codeDigits, stars, starInput, toast, form, stepper, field, act, avatar, footer, chatBox, codeField, foreign, SIGNS, ratesCredit, locationLinks, pickMap, icon, tabbar, tabName, mapBox, navItem, profileIcon } from './lib.js';
import { createBell } from './bell.js';
import { priceWith } from './offers.js';
import { startAssistant } from './assistant.js';
import { openViewer } from './viewer.js';

const view = document.getElementById('view');
const nav = document.getElementById('nav');
let config = {};
let earlyCategories = null;
let live;            // live-update connection
let onLive = () => {};
const bell = createBell('/api/notifications');
let pollTimer = null;
// The offers this customer can still use. Prices are worked out with the same code the server charges with.
let myOffers = [];
const dealsFor = (items) => priceWith(myOffers, items.map((i) => ({ id: i.id, categoryId: i.categoryId, price: i.price, sale: i.sale ?? null, label: i.saleLabel ?? null })));
const dealOf = (i) => dealsFor([i]).get(i.id);
// Several of one item: each unit is priced on its own, with the same numbering the server uses (item number x 100 + its place).
const expand = (items, qtyOf = () => 1) => items.flatMap((i) => Array.from({ length: qtyOf(i) }, (_, k) => ({ ...i, id: i.id * 100 + k })));
// How many of each cart item the customer wants (kept while the page is open). The item page and the cart share it.
const cartQty = new Map();
const qtyOf = (i) => Math.min(Math.max(i.most || 1, 1), Math.max(1, cartQty.get(i.id) || 1));
const totalOf = (items) => [...dealsFor(items).values()].reduce((n, d) => n + d.price, 0);
const offerLeft = (deal) => myOffers.find((o) => o.id === deal.offerId)?.left ?? 0;
let page = 0;        // changes on navigation, so old timers stop
let aboutItem = null;
const filters = { q: '', category: '', sort: 'new' };

const go = (hash) => { location.hash = hash; };
const show = (...els) => view.replaceChildren(...els.filter(Boolean));

async function refreshMe() {
  const me = await api('/api/me');
  session.user = me.user;
  session.csrf = me.csrf || '';
  live?.close();
  live = null;
  if (me.user) {
    live = new EventSource('/api/events');
    live.onmessage = () => { onLive(); drawNav(); };
    live.onopen = () => onLive();
  }
}
async function drawNav() {
  const here = location.hash;
  const tabs = (cartCount) => tabbar([
    { label: 'Home', icon: icon('home'), href: '#/', match: (p) => p === '' || p === '/' },
    { label: 'Cart', icon: icon('cart'), badge: cartCount, href: session.user ? '#/cart' : '#/login', match: (p) => p.startsWith('/cart') },
    { label: session.user ? tabName(session.user.name) : 'Profile', icon: profileIcon(session.user), href: session.user ? '#/account' : '#/login', match: (p) => p.startsWith('/account') || (!session.user && p.startsWith('/login')) },
  ]);
  // Share: the phone's own share sheet when there is one, otherwise the link is copied.
  const share = navItem({ icon: icon('share'), label: 'Share', cls: 'n-share', onclick: async (e) => {
    const label = e.currentTarget.querySelector('.nav-label');
    const data = { title: 'A2A Shop', url: location.origin + '/' };
    try { if (navigator.share) await navigator.share(data); else { await navigator.clipboard.writeText(data.url); label.textContent = 'Link copied'; setTimeout(() => { label.textContent = 'Share'; }, 2000); } } catch { /* cancelled */ }
  } });
  if (!session.user) {
    tabs(0); bell.show(false);
    return nav.replaceChildren(h('a', { href: '#/login', class: 'n-auth', 'aria-current': here.startsWith('#/login') && 'page' }, 'Sign in'), h('a', { href: '#/register', class: 'n-auth', 'aria-current': here.startsWith('#/register') && 'page' }, 'Create account'), share);
  }
  bell.show(true);
  const { unread } = await api('/api/chat/unread').catch(() => ({ unread: 0 }));
  const cart = await api('/api/cart').catch(() => []);
  tabs(cart.length);
  // On phones the cart and the profile are in the bar at the bottom, so they are hidden in the drop-down.
  const out = h('button', { type: 'button', class: 'nav-act mobile-only danger-text', onclick: async () => { await api('/api/auth/logout', { method: 'POST' }); await refreshMe(); go('#/'); drawNav(); } }, 'Sign out');
  // Drop-down on phones: Chat, My orders, Share, Sign out (the cart and the profile are in the bottom bar).
  nav.replaceChildren(
    navItem({ href: '#/cart', icon: icon('cart'), label: 'Cart', cls: 'n-cart', badge: cart.length, current: here.startsWith('#/cart') }),
    navItem({ href: '#/chat', icon: icon('chat'), label: 'Chat', cls: 'n-chat', badge: unread, current: here.startsWith('#/chat') }),
    navItem({ href: '#/orders', icon: icon('basket'), label: 'My orders', cls: 'n-orders', current: here.startsWith('#/orders') }),
    navItem({ href: '#/account', icon: profileIcon(session.user), label: tabName(session.user.name), cls: 'n-profile profile-link', current: here.startsWith('#/account') }),
    share, out);
}

// The normal price struck through next to the offer price, when this customer has an offer on the item.
const priceText = (i) => { const d = dealOf(i); return d.percent ? [h('s', { class: 'was', 'aria-label': 'Normal price' }, money(i.price)), ' ', money(d.price), h('span', { class: 'tag offer' }, d.label || `${d.percent}% off`)] : money(i.price); };
const card = (i) => h('a', { class: 'card', href: `#/item/${i.id}` },
  h('div', { class: `photo ${i.soldOut ? 'sold' : ''}` }, i.image && h('img', { src: i.image, alt: i.title, loading: 'lazy', decoding: 'async' })),
  h('div', { class: 'body' }, h('div', {}, i.title), h('div', { class: 'price' }, priceText(i)), i.rating !== null && i.ratings > 0 && stars(i.rating), h('div', { class: 'muted' }, i.category)));

async function home() {
  const mine = page;
  const grid = h('div', { class: 'grid' });
  const more = h('div', { class: 'row actions' });
  const note = h('p', { class: 'muted' });
  let request = 0;
  async function load(after) {
    const n = ++request;
    const params = new URLSearchParams({ sort: filters.sort });
    if (filters.q) params.set('q', filters.q);
    if (filters.category) params.set('category', filters.category);
    if (after) params.set('after', after);
    const data = await api(`/api/items?${params}`);
    if (n !== request || mine !== page) return; // a newer search has started
    if (!after) grid.replaceChildren();
    grid.append(...data.items.map(card));
    note.textContent = grid.children.length ? '' : 'We could not find anything for that. Try another word or pick a different category.';
    more.replaceChildren(data.next ? act('Show more', () => load(data.next)) : '');
  }
  let timer;
  const search = h('input', { type: 'search', class: 'grow', placeholder: 'Search for an item', 'aria-label': 'Search', value: filters.q, maxlength: '80',
    oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { filters.q = e.target.value; load(); }, 250); } });
  const sort = h('select', { 'aria-label': 'Sort', onchange: (e) => { filters.sort = e.target.value; load(); } },
    [['new', 'Newest first'], ['cheap', 'Price, lowest first'], ['dear', 'Price, highest first']].map(([v, t]) => h('option', { value: v }, t)));
  sort.value = filters.sort;
  const chips = h('div', { class: 'chips' });
  const categories = (await earlyCategories) || await api('/api/categories');
  earlyCategories = null;
  const drawChips = () => chips.replaceChildren(...[{ id: '', name: 'All' }, ...categories].map((c) =>
    h('button', { type: 'button', 'aria-pressed': String(String(c.id) === filters.category), onclick: () => { filters.category = String(c.id); drawChips(); load(); } }, c.name)));
  drawChips();
  show(h('section', { class: 'intro' }, h('h1', {}, 'What are you looking for?'), h('p', {}, 'Search by name or pick a category. When you find something you like, you can pay for it right here.'),
    h('div', { class: 'row' }, search, h('div', {}, sort))), chips, grid, note, more);
  await load();
}

// The extra button an admin can add to an item (for example "View live website"). It appears only when
// the admin has set a link. The server already checks the link; this check is a second safety net.
function linkButton(action) {
  if (!action?.url || !action?.label || !/^(https?:\/\/|mailto:|tel:)/i.test(action.url)) return null;
  const web = /^https?:/i.test(action.url);
  return h('p', {}, h('a', { class: 'button second', href: action.url, target: web && '_blank', rel: web && 'noopener noreferrer' }, action.label));
}

// The price, with KES, $ and £ buttons. KES is the real price; the others convert it at today's rate.
function priceBlock(data, rates, deal) {
  const shown = h('span', { class: 'price', 'aria-live': 'polite' });
  const note = h('p', { class: 'muted' });
  let current = 'KES';
  // If the admin set the price in this currency, show exactly what they typed.
  const inCurrency = (c) => (data.currency === c ? data.amount : data.price / rates.kes[c]);
  const names = { KES: 'Show price in Kenyan shillings', USD: 'Show price in US dollars', GBP: 'Show price in British pounds' };
  const buttons = ['KES', 'USD', 'GBP'].filter((c) => c === 'KES' || rates?.kes[c]).map((c) => h('button', { type: 'button', class: 'currency', 'data-currency': c,
    'aria-label': names[c], onclick: () => { current = c; draw(); } }, SIGNS[c]));
  function draw() {
    const base = current === 'KES' ? data.price : inCurrency(current);
    const now = current === 'KES' ? deal.price : base * (deal.price / data.price);
    const fmt = (n) => (current === 'KES' ? money(n) : foreign(n, current));
    shown.replaceChildren(...(deal.percent ? [h('s', { class: 'was', 'aria-label': 'Normal price' }, fmt(base)), ' ', fmt(now)] : [fmt(base)]));
    buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.currency === current)));
    note.replaceChildren(...(current === 'KES' ? [] : [`You pay ${money(deal.price)} ${config.provider === 'paystack' ? 'in Kenya shillings' : 'with M-Pesa'}. `, ratesCredit()]));
  }
  draw();
  return h('div', {}, h('div', { class: 'row' }, shown, buttons), deal.percent > 0 && h('p', { class: 'safety' }, `Your offer: ${deal.percent}% off. ${offerLeft(deal)} discounted ${offerLeft(deal) === 1 ? 'order' : 'orders'} left, including this one.`), note);
}

// The reviews other customers wrote for this product, shown under the item.
async function reviewsBox(id) {
  const r = await api(`/api/items/${id}/reviews`).catch(() => null);
  if (!r || !r.items.length) return null;
  return h('section', { class: 'panel' }, h('h2', {}, 'Reviews'),
    ...r.items.map((x) => h('div', { class: 'review' }, h('div', { class: 'row' }, h('strong', {}, x.name), x.rating !== null && stars(x.rating), h('span', { class: 'muted' }, when(x.createdAt))),
      x.body && h('p', { class: 'pre' }, x.body))));
}

// After delivery the customer can rate the product. Sliding the stars gives a decimal; a tap fills a whole star.
async function reviewPanel(ref) {
  const r = await api(`/api/orders/${encodeURIComponent(ref)}/review`).catch(() => null);
  if (!r || !r.eligible) return null;
  if (r.review) return h('div', { class: 'panel' }, h('h2', {}, 'Your review'), stars(r.review.rating), r.review.body && h('p', { class: 'pre' }, r.review.body));
  const pick = starInput(0);
  const box = h('div', { class: 'panel' });
  const body = form([h('label', {}, `How was "${r.title}"?`), pick.el, field('Your review (optional)', 'body', { tag: 'textarea', maxlength: '1000' })], 'Send review', async (f) => {
    if (!pick.get()) throw new Error('Slide or tap the stars to rate it');
    await api(`/api/orders/${encodeURIComponent(ref)}/review`, { method: 'POST', body: { rating: pick.get(), body: f.body } });
    toast('Thank you for your review');
    box.replaceChildren(h('h2', {}, 'Your review'), stars(pick.get()), f.body && h('p', { class: 'pre' }, f.body));
  });
  box.append(h('h2', {}, 'Rate this product'), body);
  return box;
}

async function item(id) {
  const data = await api(`/api/items/${id}`);
  const deal = dealOf(data);
  const pay = deal.price; // what M-Pesa will be asked for
  const rates = await api('/api/rates').catch(() => null);
  const main = h('img', { alt: data.title });
  const caption = h('p', { class: 'muted pre' });
  const thumbs = h('div', { class: data.soldOut ? 'thumbs soldout' : 'thumbs' });
  let current = 0;
  const pick = (n) => {
    if (!data.images[n]) return;
    current = n;
    main.src = data.images[n].url;
    caption.textContent = data.images[n].description;
    [...thumbs.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === n)));
  };
  // Pressing the big picture opens every photo at full width, with swiping.
  main.tabIndex = 0;
  main.setAttribute('role', 'button');
  main.setAttribute('aria-label', 'Open photos at full size');
  main.addEventListener('click', () => openViewer(data.images, current));
  main.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openViewer(data.images, current); } });
  thumbs.append(...data.images.map((im, n) => h('button', { type: 'button', 'aria-label': `Photo ${n + 1}`, onclick: () => pick(n) }, h('img', { src: im.url, alt: '', loading: 'lazy' }))));

  const online = data.deliveryMode === 'online';
  const inCart = session.user && !data.soldOut ? (await api('/api/cart')).some((i) => i.id === data.id) : false;
  const cartButton = () => (inCart ? h('a', { class: 'button ghost', href: '#/cart' }, 'In your cart: view cart')
    : act('Add to cart', async () => { await api(`/api/cart/${data.id}`, { method: 'PUT' }); cartQty.set(data.id, qty); await drawNav(); await route(); }, 'second'));
  let action;
  let payButton = null;
  const picker = online ? null : deliveryPicker({ onState: (ok) => { if (payButton) payButton.hidden = !ok; } });
  let qty = Math.min(Math.max(1, data.most), cartQty.get(data.id) || 1);
  const unitsTotal = () => totalOf(expand([data], () => qty));
  const sum = h('span', { class: 'qty-sum' }, `= ${money(unitsTotal())}`);
  const qtyUi = stepper({ max: Math.max(1, data.most), value: qty, onChange: (n) => { qty = n; cartQty.set(data.id, n); sum.textContent = `= ${money(unitsTotal())}`; payButton.textContent = `Pay ${money(unitsTotal())}`; } });
  const payForm = form([h('div', { class: 'qty-row' }, h('span', {}, 'Quantity'), qtyUi.el, sum, data.most < 10 && h('span', { class: 'muted' }, `${data.most} left`)),
    field(phoneLabel(), 'phone', { type: 'tel', required: true, placeholder: '0712 345 678', autocomplete: 'tel' }),
    online ? h('p', { class: 'muted' }, 'This item is sent to you online, so no delivery details are needed.') : picker.el],
  () => `Pay ${money(unitsTotal())}`, async (f) => {
    const where = picker?.get() ?? { delivery: '', location: null };
    const order = await buy('/api/orders', { itemId: data.id, quantity: qty, expected: unitsTotal(), phone: f.phone, delivery: where.delivery, location: where.location });
    if (order) afterOrder(order, qty > 1 ? `#/order/${order.ref}/all` : `#/order/${order.ref}`);
  });
  payButton = payForm.querySelector('button[type=submit]');
  payButton.hidden = Boolean(picker); // the Pay button appears once the location step is done
  if (data.soldOut) {
    action = [h('p', { class: 'tag' }, 'Out of stock'), h('p', {}, 'Someone has already bought this item.'),
      act('Request a similar product', () => { aboutItem = data; go('#/chat'); }, 'second')];
  } else if (!session.user) {
    action = [h('a', { class: 'button', href: '#/login' }, 'Sign in to buy')];
  } else if (!config.payments) {
    action = [h('p', { class: 'safety' }, 'Payments are not available yet. Send us a message in chat and we will help.')];
  } else {
    action = [config.paymentsTestMode && h('p', { class: 'safety' }, 'Payments are running in test mode. No real money is taken and nothing is delivered yet.'),
      data.onHold && h('p', { class: 'safety' }, 'Another customer is paying for this item right now.'),
      payForm];
  }
  if (session.user && !data.soldOut) action = [h('p', { class: 'row' }, cartButton()), ...action];
  show(h('div', { class: 'two' },
    h('div', {}, h('div', { class: `photo big ${data.soldOut ? 'sold' : ''}` }, data.images.length > 0 && main), thumbs, caption),
    h('div', {}, h('p', { class: 'muted' }, data.category), h('h1', {}, data.title), priceBlock(data, rates, deal),
      data.rating !== null && data.ratings > 0 && h('p', {}, stars(data.rating), ` (${data.ratings} review${data.ratings === 1 ? '' : 's'})`),
      h('p', { class: 'pre' }, data.description), linkButton(data.action), h('div', { class: 'panel' }, action),
      session.user && !data.soldOut && h('p', {}, act('Ask about this item', () => { aboutItem = data; go('#/chat'); })))));
  pick(0);
  const reviews = await reviewsBox(id); // what other customers said about this product
  if (reviews) view.append(h('div', { class: 'narrow' }, reviews));
}

// The delivery details box and the location choices under it. Typing a place and pressing Enter shows it on a map you can tap:
// tap or drag the pin to choose the exact spot (enlarge the map for more detail) and the address in the box follows it.
// Nothing is sent until the customer confirms: "Confirm to use this location" saves it (the button blurs and says
// "Location saved"), then an "Edit location" button takes its place. "Pay without location" sits beside "Use my live location"
// so nobody is asked to skip a choice we already offered, and it works even with an empty box.
// onState(ready) tells the page when the Pay button may appear. In saveMode (editing a placed order) onConfirm saves it.
function deliveryPicker({ delivery = '', location: start = null, onState = () => {}, saveMode = false, onConfirm = null } = {}) {
  let state = start ? 'confirmed' : 'typing'; // typing | previewing | confirmed | none
  let location = start;
  let pinned = false; // true once the customer chose the spot on the map (or the phone gave a precise one)
  let map = null;
  let browsing = false; // the map is open for tapping a spot, though nothing was found
  let cc = '';
  const saved = session.user?.address;
  const savedLine = addressLine(saved);
  if (saved?.country) countryCode(saved.country).then((c) => { cc = c.toLowerCase(); }).catch(() => {});
  const [label, area] = field('Delivery details', 'delivery', { tag: 'textarea', maxlength: '300', placeholder: 'Town, street or pickup point. Press Enter to see it on a map.' });
  area.value = delivery;
  const preview = h('div', { class: 'loc-preview' });
  const said = h('p', { class: 'muted', 'aria-live': 'polite' });
  const busy = (b, text) => { b.dataset.label ||= b.textContent; b.textContent = text; b.disabled = true; };
  const idle = (b, text) => { b.textContent = text ?? b.dataset.label; b.disabled = false; delete b.dataset.label; };

  const find = h('button', { type: 'button', class: 'ghost', onclick: () => lookup() }, 'Show on map');
  const live = h('button', { type: 'button', class: 'second', onclick: () => locate() }, 'Use my live location');
  const none = h('button', { type: 'button', class: 'ghost', 'aria-pressed': 'false', onclick: () => skip() }, saveMode ? 'Keep written details only' : 'Pay without location');
  const sure = h('button', { type: 'button', hidden: true, onclick: () => confirm() }, 'Confirm to use this location');
  const edit = h('button', { type: 'button', class: 'ghost', hidden: true, onclick: () => reopen() }, 'Edit location');
  const done = h('button', { type: 'button', class: 'ghost', hidden: true, disabled: true }, '✓ Location confirmed');
  const choices = h('div', { class: 'row actions pair' }, live, none, find);
  const useSaved = savedLine && h('div', { class: 'saved-addr' }, h('div', { class: 'grow' }, h('strong', {}, 'Your saved address'), h('div', {}, savedLine)),
    h('button', { type: 'button', class: 'second', onclick: () => { area.value = savedLine; area.dispatchEvent(new Event('input')); lookup(); } }, 'Use this location'));
  const el = h('div', { class: 'picker' }, useSaved, label, area, choices, preview, said, h('div', { class: 'row actions pair' }, sure, edit, done));

  function draw() {
    const confirmed = state === 'confirmed';
    area.disabled = confirmed;
    choices.hidden = confirmed;
    if (useSaved) useSaved.hidden = confirmed;
    sure.hidden = state !== 'previewing';
    edit.hidden = !confirmed;
    done.hidden = !confirmed;
    none.setAttribute('aria-pressed', String(state === 'none'));
    none.classList.toggle('chosen', state === 'none');
    preview.hidden = (!location && !browsing) || state === 'none';
    onState(state === 'confirmed' || state === 'none');
  }
  // Show the pin on the interactive map. A pin that is not exact opens the big map and asks for a closer spot.
  function show(lat, lon, text, zoom = 16) {
    if (!map) map = pickMap(lat, lon, { zoom, onPick: picked });
    else map.move(lat, lon, zoom);
    preview.replaceChildren(map.el, locationLinks(lat, lon));
    said.textContent = text;
  }
  async function picked(lat, lon, zoom) {
    location = { lat, lon }; pinned = true; state = 'previewing';
    preview.lastChild.replaceWith(locationLinks(lat, lon));
    said.textContent = 'Looking up that spot…';
    draw();
    const r = await api(`/api/place?lat=${lat}&lon=${lon}`).catch(() => ({}));
    if (r.name) area.value = r.name; // the address in the box follows the pin
    said.textContent = zoom < 17 && !r.specific ? 'That is still a wide area. Zoom in and tap your exact spot, then confirm.' : 'Pin set. Add a house number or a short description in the box if you like, then confirm.';
  }
  async function lookup() {
    const q = area.value.trim();
    if (q.length < 3) { said.textContent = 'Write where to deliver (at least 3 letters), then press Enter.'; area.focus(); return; }
    busy(find, 'Searching…');
    const r = await api(`/api/place?q=${encodeURIComponent(q)}&cc=${cc || 'ke'}`).catch(() => ({ found: false }));
    idle(find);
    location = r.found ? { lat: r.lat, lon: r.lon } : null;
    pinned = false;
    browsing = false;
    state = 'previewing';
    preview.replaceChildren();
    if (location) {
      show(location.lat, location.lon, r.specific ? `Found: ${r.name}. Check it, then confirm.` : `Found: ${r.name}. That is a general place, not an exact spot. Tap the map where the order should go, then confirm.`, r.specific ? 17 : 15);
      if (!r.specific) map.enlarge();
    } else if ((cc || 'ke') === 'ke') {
      // Nothing matched, so the map opens on Nairobi: tap the exact spot, or confirm to use the written details alone.
      browsing = true;
      show(-1.2921, 36.8219, r.busy ? 'The place search is busy right now. Tap the map on your exact spot, or confirm to use your written details.'
        : 'We could not find that name. Tap the map on your exact spot, or confirm to use your written details.', 11);
      map.enlarge();
    } else said.textContent = r.busy ? 'The place search is busy right now. Try again in a minute, or confirm to use your written details.' : 'We could not find that on the map. Try a nearby landmark, or confirm to use your written details.';
    draw();
  }
  function locate() {
    busy(live, 'Finding your location…');
    const failed = (err) => {
      idle(live, 'Try location again');
      said.textContent = err?.code === 1
        ? 'Location is blocked for this site. Click the padlock (or location) icon at the left of the address bar, open Site settings, set Location to Allow, then press the button again. In the browser\'s pop-up, choose "Allow while visiting the site" or "Allow this time". Or type the place and press Enter.'
        : err?.code === 2 ? 'Your computer could not work out where it is. Turn on location in your system settings (on Windows: Settings, Privacy and security, Location), then try again, or type the place and press Enter.'
          : err?.code === 3 ? 'Finding your location took too long. Try again, or type the place and press Enter.'
            : 'We could not get your location. Allow location in your browser and try again, or type the place and press Enter.';
    };
    if (!navigator.geolocation) return failed();
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      browsing = false;
      const lat = Number(coords.latitude.toFixed(6));
      const lon = Number(coords.longitude.toFixed(6));
      location = { lat, lon };
      pinned = coords.accuracy <= 60;
      state = 'previewing';
      idle(live, 'Find again');
      show(lat, lon, pinned ? `This is where you are now (accurate to about ${Math.round(coords.accuracy)} m). Check it, then confirm.`
        : `Your phone only knows this to about ${Math.round(coords.accuracy)} m. Tap the map on your exact spot, then confirm.`, pinned ? 18 : 16);
      if (!pinned) map.enlarge();
      let name = null;
      try { name = (await api(`/api/place?lat=${lat}&lon=${lon}`)).name; } catch { /* the map is enough */ }
      if (name) said.textContent += ` Nearest place: ${name}.`;
      if (!area.value.trim()) area.value = name || 'My live location (map pin)'; // so nobody has to type after sharing it
      draw();
    }, failed, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  }
  // Works with an empty box: the saved address is used, or a note that the meeting point will be agreed in the order chat.
  function skip() {
    if (area.value.trim().length < 3) area.value = savedLine.length >= 3 ? savedLine : 'No address given: I will agree a meeting point with the deliverer in the order chat';
    location = null; pinned = false; state = 'none'; said.textContent = 'No map location will be sent. The deliverer gets your written details only.'; preview.replaceChildren(); draw();
  }
  async function confirm() {
    if (area.value.trim().length < 3) { said.textContent = 'Write a few words about where to deliver, or use Pay without location.'; area.focus(); return; }
    sure.disabled = true; sure.classList.add('blurred'); sure.textContent = 'Location saved';
    try { if (saveMode && onConfirm) await onConfirm({ delivery: area.value.trim(), location }); } catch (e) {
      sure.classList.remove('blurred'); sure.disabled = false; sure.textContent = 'Confirm to use this location'; said.textContent = e.message; return;
    }
    setTimeout(() => { sure.classList.remove('blurred'); sure.disabled = false; sure.textContent = 'Confirm to use this location'; state = 'confirmed'; said.textContent = 'Location confirmed. Your deliverer will see it with your order.'; draw(); }, 900);
  }
  function reopen() {
    state = location || area.value ? 'previewing' : 'typing'; said.textContent = '';
    if (location) show(location.lat, location.lon, 'Tap the map or drag the pin to change the spot, then confirm.', 17);
    draw(); area.focus();
  }
  area.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); lookup(); } });
  area.addEventListener('input', () => {
    if (state === 'previewing' && !pinned) { location = null; browsing = false; preview.replaceChildren(); said.textContent = 'Press Enter to see this place on the map, or confirm to use the written details.'; draw(); }
    if (state === 'none') { state = 'typing'; said.textContent = ''; draw(); }
  });
  if (start || (saveMode && delivery)) { state = 'confirmed'; said.textContent = ''; if (start) preview.replaceChildren(mapBox(start.lat, start.lon), locationLinks(start.lat, start.lon)); }
  draw();
  return { el, get: () => ({ delivery: area.value.trim(), location: state === 'confirmed' ? location : null }), ready: () => state === 'confirmed' || state === 'none' };
}

// Until the deliverer collects the order from the shop, the customer can still change where it goes.
function locationEditor(ref, o) {
  if (o.mode === 'online' || !['pending', 'paid'].includes(o.status) || ['out', 'delivered'].includes(o.dispatch)) return null;
  const picker = deliveryPicker({ delivery: o.delivery || '', location: o.lat !== null && o.lat !== undefined ? { lat: o.lat, lon: o.lon } : null, saveMode: true,
    onConfirm: (w) => api(`/api/orders/${encodeURIComponent(ref)}/location`, { method: 'PATCH', body: w }) });
  return h('div', { class: 'panel' }, h('h2', {}, 'Delivery location'), h('p', { class: 'muted' }, 'You can change this until the deliverer collects your order from the shop.'), picker.el);
}

// Buying again soon after a paid purchase: the shop asks first. Resolves true (go ahead) or false (cancel).
function askRepeat(info) {
  return new Promise((resolve) => {
    const box = h('dialog', { class: 'confirm', 'aria-labelledby': 'repeat-title' });
    const done = (yes) => { window.removeEventListener('hashchange', cancel); if (box.open) box.close(); box.remove(); resolve(yes); };
    const cancel = () => done(false);
    const names = (info.titles || []).map((t) => `"${t}"`).join(', ');
    box.append(h('h2', { id: 'repeat-title' }, 'Buy again?'),
      h('p', {}, `You just made a successful purchase of ${names} ${info.minutes} minute${info.minutes === 1 ? '' : 's'} ago. Are you sure you want to buy it again?`),
      h('div', { class: 'row actions repeat-actions' },
        h('button', { type: 'button', onclick: () => done(true) }, 'Confirm another purchase'),
        h('button', { type: 'button', class: 'ghost', onclick: cancel }, 'Cancel')));
    box.addEventListener('cancel', (e) => { e.preventDefault(); cancel(); });
    window.addEventListener('hashchange', cancel);
    document.body.append(box);
    box.showModal();
  });
}
// Sends a purchase. If the shop says it is a repeat of a recent paid purchase, the customer is asked and the same request is sent again
// with their answer. Returns the order, or null when the customer cancelled.
async function buy(path, body) {
  try { return await api(path, { method: 'POST', body }); } catch (e) {
    if (e.data?.code !== 'repeat') throw e;
    if (!(await askRepeat(e.data))) return null;
    return api(path, { method: 'POST', body: { ...body, confirmRepeat: true } });
  }
}

// Paystack's own payment page is the only outside address a customer is ever sent to. It must look exactly like one.
const PAY_URL = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.paystack\.com\/[A-Za-z0-9_\-./?=&%]{1,300}$/;
const afterOrder = (order, orderPage) => (PAY_URL.test(order.payUrl || '') ? window.location.assign(order.payUrl) : go(orderPage));
const phoneLabel = () => (config.provider === 'paystack' ? 'Phone number (for delivery)' : 'M-Pesa phone number');

// Pay for one cart item or several at once: one phone number and one M-Pesa prompt for everything chosen.
function checkout(items) {
  const deals = dealsFor(items);
  const qtys = new Map(items.map((i) => [i.id, qtyOf(i)]));
  const total = () => totalOf(expand(items, (i) => qtys.get(i.id)));
  const totalLine = h('p', { class: 'price' }, `Total: ${money(total())}`);
  const refresh = () => { totalLine.textContent = `Total: ${money(total())}`; if (payButton) payButton.textContent = `Pay ${money(total())}`; };
  const sums = new Map();
  const lineSum = (i) => { if (!sums.has(i.id)) sums.set(i.id, h('span', { class: 'qty-sum' }, `= ${money(totalOf(expand([i], () => qtys.get(i.id))))}`)); return sums.get(i.id); };
  const physical = items.some((i) => i.mode !== 'online');
  const box = h('dialog', { class: 'confirm', 'aria-labelledby': 'checkout-title' });
  const close = () => { window.removeEventListener('hashchange', close); if (box.open) box.close(); box.remove(); };
  let payButton = null;
  const picker = physical ? deliveryPicker({ onState: (ok) => { if (payButton) payButton.hidden = !ok; } }) : null;
  const pay = form([
    field(phoneLabel(), 'phone', { type: 'tel', required: true, placeholder: '0712 345 678', autocomplete: 'tel' }),
    physical ? picker.el : h('p', { class: 'muted' }, 'These items are sent to you online, so no delivery details are needed.'),
  ], () => `Pay ${money(total())}`, async (f) => {
    const where = picker?.get() ?? { delivery: '', location: null };
    const body = { phone: f.phone, delivery: where.delivery, location: where.location };
    const count = [...qtys.values()].reduce((a, b) => a + b, 0);
    const made = items.length === 1
      ? await buy('/api/orders', { itemId: items[0].id, quantity: qtys.get(items[0].id), expected: total(), ...body })
      : await buy('/api/orders/batch', { itemIds: items.map((i) => i.id), quantities: Object.fromEntries(qtys), expected: total(), ...body });
    if (!made) return; // the customer cancelled the "buy again?" question
    close();
    afterOrder(made, count === 1 ? `#/order/${made.ref}` : `#/order/${made.ref}/all`);
  });
  payButton = pay.querySelector('button[type=submit]');
  payButton.hidden = Boolean(picker); // the Pay button appears once the location step is done
  box.append(h('h2', { id: 'checkout-title' }, config.provider === 'paystack' ? 'Pay by card, M-Pesa or bank' : 'Pay with M-Pesa'),
    h('ul', { class: 'list' }, items.map((i) => h('li', { class: 'row' }, h('span', { class: 'grow' }, i.title), stepper({ max: Math.max(1, i.most), value: qtys.get(i.id), label: `Quantity of ${i.title}`, onChange: (n) => { qtys.set(i.id, n); cartQty.set(i.id, n); lineSum(i).textContent = `= ${money(totalOf(expand([i], () => n)))}`; refresh(); } }).el, lineSum(i), h('span', { class: 'price' }, deals.get(i.id).percent ? [h('s', { class: 'was' }, money(i.price)), ' ', money(deals.get(i.id).price)] : money(i.price))))),
    totalLine,
    config.paymentsTestMode && h('p', { class: 'safety' }, 'Payments are running in test mode. No real money is taken and nothing is delivered yet.'),
    pay, h('div', { class: 'row actions' }, h('button', { type: 'button', class: 'ghost', onclick: close }, 'Cancel')));
  box.addEventListener('cancel', (e) => { e.preventDefault(); close(); }); // the Escape key
  window.addEventListener('hashchange', close);
  document.body.append(box);
  box.showModal();
}

async function cart() {
  const list = await api('/api/cart');
  const buyable = list.filter((i) => i.available);
  const picked = new Set();
  const sum = (items) => totalOf(expand(items, qtyOf)); // offers are worked out for exactly the things being paid, every unit counted
  const units = (items) => items.reduce((n, i) => n + qtyOf(i), 0);
  const shownDeals = dealsFor(buyable);
  // The total is always at the bottom. Tick items to pay for only those; otherwise pay for everything at once.
  const bar = h('div', { class: 'cart-bar' });
  const drawBar = () => {
    const chosen = buyable.filter((i) => picked.has(i.id));
    bar.replaceChildren(...[
      h('div', { class: 'row' }, h('strong', { class: 'grow price' }, `Total: ${money(sum(buyable))}`), h('span', { class: 'muted' }, `${units(buyable)} ${units(buyable) === 1 ? 'item' : 'items'}`)),
      chosen.length > 0 && h('div', { class: 'muted' }, `Selected: ${money(sum(chosen))}`),
      config.payments
        ? h('div', { class: 'row' },
          chosen.length > 0 && h('button', { type: 'button', onclick: () => checkout(chosen) },
            chosen.length === 1 ? `Pay for this item: ${money(sum(chosen))}` : `Pay for selected (${chosen.length}): ${money(sum(chosen))}`),
          (chosen.length === 0 || chosen.length < buyable.length) && h('button', { type: 'button', class: chosen.length ? 'ghost' : '', onclick: () => checkout(buyable) },
            `Pay for everything: ${money(sum(buyable))}`))
        : h('p', { class: 'safety' }, 'Payments are not available yet. Send us a message in chat and we will help.'),
    ].filter(Boolean)); // leave out the parts that do not apply, or the page shows the word "false"
  };
  const rows = list.map((i) => {
    const box = h('input', { type: 'checkbox', disabled: !i.available, 'aria-label': `Select ${i.title}`,
      onchange: (e) => { if (e.target.checked) picked.add(i.id); else picked.delete(i.id); li.classList.toggle('picked', e.target.checked); drawBar(); } });
    const rowSum = h('span', { class: 'qty-sum' }, `= ${money(totalOf(expand([i], qtyOf)))}`);
    const li = h('li', { class: 'row cart-row', onclick: (e) => { if (i.available && !e.target.closest('a, button, input, label')) box.click(); } },
      h('label', { class: 'pick' }, box),
      h('div', { class: 'cart-pic' }, i.image && h('img', { src: i.image, alt: '' })),
      h('div', { class: 'grow' }, h('a', { href: `#/item/${i.id}` }, i.title), h('div', { class: 'price' }, shownDeals.get(i.id)?.percent && i.available ? [h('s', { class: 'was' }, money(i.price)), ' ', money(shownDeals.get(i.id).price), h('span', { class: 'tag offer' }, `-${shownDeals.get(i.id).percent}%`)] : money(i.price)),
        !i.available && h('span', { class: 'tag' }, i.soldOut ? 'Out of stock' : 'No longer available')),
      i.available && h('div', { class: 'qty-row' }, stepper({ max: Math.max(1, i.most), value: qtyOf(i), label: `Quantity of ${i.title}`, onChange: (n) => { cartQty.set(i.id, n); rowSum.textContent = `= ${money(totalOf(expand([i], () => n)))}`; drawBar(); } }).el, rowSum),
      act('Remove', async () => { await api(`/api/cart/${i.id}`, { method: 'DELETE' }); cartQty.delete(i.id); await drawNav(); await route(); }));
    return li;
  });
  if (buyable.length) { drawBar(); document.documentElement.classList.add('has-bar'); }
  show(h('h1', {}, 'My cart'), list.length ? h('div', {}, h('ul', { class: 'list' }, rows),
    h('p', { class: 'muted' }, 'Tick an item to pay for just that one. Adding to the cart does not reserve items.'), buyable.length > 0 && bar)
    : h('p', {}, 'Your cart is empty. ', h('a', { href: '#/' }, 'Browse items')));
}

const DISPATCH = { new: 'Being prepared', ready: 'Packed, waiting for a deliverer', assigned: 'Assigned, leaving the store soon', out: 'On its way', delivered: 'Delivered' };
const STATUS = { pending: 'Waiting for payment', paid: 'Paid', failed: 'Not paid', review: 'Being checked', refund_due: 'Refund due', refunded: 'Refunded' };
const orderLine = (o) => [h('div', { class: 'row' }, h('strong', { class: 'grow' }, o.title), h('span', { class: `tag ${o.status}` }, STATUS[o.status])),
  h('div', { class: 'muted' }, `${o.ref} · ${money(o.amount)} · ${when(o.createdAt)}${o.receipt ? ` · Receipt ${o.receipt}` : ''}${o.fulfilledAt ? ' · Delivered' : ''}`),
  o.dispatch && o.dispatch !== 'none' && h('div', { class: 'row' }, h('span', { class: 'tag' }, DISPATCH[o.dispatch]), ['assigned', 'out', 'delivered'].includes(o.dispatch) && h('a', { class: 'button ghost', href: `#/track/${o.ref}` }, 'Track order'))].filter(Boolean);

const groupLines = (o) => [h('div', { class: 'muted' }, `${o.ref} · ${money(o.amount)} · ${when(o.createdAt)}${o.receipt ? ` · Receipt ${o.receipt}` : ''}`),
  h('ul', { class: 'list' }, o.items.map((i) => h('li', { class: 'row' }, h('span', { class: 'grow' }, i.title), h('span', { class: `tag ${i.status}` }, STATUS[i.status]), h('span', {}, money(i.amount)))))];

async function order(ref, extra) {
  const group = extra === 'all'; // one payment that covered several items
  const mine = page;
  const box = h('div', { class: 'panel narrow' });
  const editBox = h('div', { class: 'narrow' });
  show(box, editBox);
  let editor = false;
  for (let tries = 0; mine === page; tries += 1) {
    const o = await api(`/api/orders/${encodeURIComponent(ref)}${group ? '?group=1' : ''}`);
    if (mine !== page) return;
    if (!editor) { editor = true; const e = locationEditor(ref, o); if (e) editBox.append(e); }
    box.replaceChildren(...[h('h1', {}, STATUS[o.status]), ...(group ? groupLines(o) : orderLine(o).flat()),
      o.delivery && h('p', { class: 'pre' }, `Deliver to: ${o.delivery}`), o.lat !== null && locationLinks(o.lat, o.lon),
      h('p', {}, o.status === 'pending' ? (config.provider === 'paystack' ? 'We are waiting for your payment. This page will update on its own.' : 'Check your phone and enter your M-Pesa PIN. This page will update on its own.')
        : o.status === 'paid' ? (o.mode === 'online' ? 'Thank you. We will send it to you in chat.' : 'Thank you. We will arrange delivery with you in chat.')
          : o.status === 'failed' ? 'The payment did not go through. If money left your account, please message us in chat.' : 'An admin will message you in chat.'),
      o.status === 'pending' && PAY_URL.test(o.payUrl || '') && h('p', {}, h('a', { class: 'button', href: o.payUrl, rel: 'noopener' }, 'Continue to payment')),
      h('div', { class: 'row' }, h('a', { class: 'button', href: '#/chat' }, 'Open chat'), group ? h('a', { class: 'button ghost', href: '#/orders' }, 'My orders') : h('a', { class: 'button ghost', href: `#/item/${o.itemId}` }, 'Back to item'))].filter(Boolean));
    if (o.fulfilledAt && !group && !box.querySelector('.panel')) { const p = await reviewPanel(ref); if (p) box.append(p); }
    if (o.status !== 'pending' || tries > 100) return;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

async function orders() {
  const list = await api('/api/orders');
  show(h('h1', {}, 'My orders'), list.length ? h('ul', { class: 'list' }, list.map((o) => h('li', {}, orderLine(o), h('a', { href: `#/order/${o.ref}` }, 'Details')))) : h('p', {}, 'You have not placed any orders yet.'));
}

async function track(ref) {
  const mine = page;
  const steps = h('ol', { class: 'steps' });
  const where = h('div', {});
  const talk = h('div', {});
  const rate = h('div', {});
  const editBox = h('div', {});
  let editing = null; // the location editor, there until the deliverer collects the order
  let rated = false;
  let callUi = null;
  show(h('div', { class: 'panel narrow' }, h('h1', {}, 'Track order'), steps, where, editBox, talk, rate));
  let chatUi = null;
  const draw = async () => {
    const t = await api(`/api/orders/${encodeURIComponent(ref)}/track`);
    if (mine !== page) return;
    const order = ['new', 'ready', 'assigned', 'out', 'delivered'];
    const at = order.indexOf(t.dispatch);
    const list = [['Paid', true], [t.handler ? `Being prepared by ${t.handler}` : 'Being prepared', at >= 0], ['Assigned to a deliverer', at >= 2],
      [t.deliverer ? `On its way with ${t.deliverer}` : 'On its way', at >= 3], ['Delivered', at >= 4]];
    const last = list.map(([, done]) => done).lastIndexOf(true); // the step the order is at now
    steps.replaceChildren(...list.map(([text, done], i) => h('li', { class: done ? 'done' : '', 'aria-current': i === last && at < 4 ? 'step' : false }, `${done ? '✓ ' : ''}${text}`)));
    where.replaceChildren(...[h('p', {}, h('strong', {}, t.title), ` · ${t.ref}`),
      t.deliveryCode && [h('div', { class: 'panel' }, h('h2', {}, 'Your delivery code'), codeDigits(t.deliveryCode),
        h('p', { class: 'warn' }, 'Only give this code to the rider once you have seen your order. Never share it before.'))],
      t.dispatch === 'out' && t.delivererPhone && h('p', {}, 'Call your deliverer: ', h('a', { href: `tel:+${t.delivererPhone}` }, `0${t.delivererPhone.slice(3)}`)),
      t.dispatch === 'out' && (t.courier ? [h('p', { class: 'muted' }, `Your deliverer's live location, last seen ${ago(t.courier.at)}.`),
        mapBox(t.courier.lat, t.courier.lon, t.destination ? [t.destination] : [])] : h('p', { class: 'muted' }, 'Waiting for your deliverer\'s location.')),
      !['out', 'delivered'].includes(t.dispatch) && h('p', {}, 'You will be notified when your order leaves the store. ', h('a', { href: '#/chat' }, 'Chat with the shop')),
    ].flat().filter(Boolean));
    if (t.dispatch === 'out' && t.delivererPhone !== undefined && !callUi) { callUi = callPanel(`/api/orders/${encodeURIComponent(ref)}/call`); where.before(callUi); }
    if (t.dispatch !== 'out' && callUi) { callUi.remove(); callUi = null; }
    if (['out', 'delivered'].includes(t.dispatch)) { editBox.replaceChildren(); editing = false; }
    else if (editing === null) { editing = true; const o = await api(`/api/orders/${encodeURIComponent(ref)}`).catch(() => null); const e = o && locationEditor(ref, o); if (e) editBox.append(e); }
    if (t.dispatch === 'delivered' && !rated) { rated = true; const p = await reviewPanel(ref); if (p) rate.replaceChildren(p); }
    if (t.canChat && !chatUi) {
      chatUi = chatBox(`/api/orders/${encodeURIComponent(ref)}/chat`, false, session.user.id);
      const send = form([field('Message to your deliverer', 'body', { tag: 'textarea', required: true, maxlength: '500' })], 'Send', async (f, el) => {
        await api(`/api/orders/${encodeURIComponent(ref)}/chat`, { method: 'POST', body: f });
        el.reset();
        await chatUi.refresh();
      });
      talk.replaceChildren(h('h2', {}, 'Chat with your deliverer'), chatUi.box, send);
    }
    if (!t.canChat) { chatUi = null; talk.replaceChildren(); }
    if (chatUi) await chatUi.refresh();
  };
  onLive = draw;
  pollTimer = setInterval(() => draw().catch(() => {}), 10000);
  await draw();
}

async function chat() {
  const { box, refresh } = chatBox('/api/chat', false);
  const about = aboutItem;
  aboutItem = null;
  const text = about ? (about.soldOut ? `Hello, I would like a product similar to "${about.title}".` : `Hello, I have a question about "${about.title}".`) : '';
  let itemId = about?.id;
  const send = form([field('Message', 'body', { tag: 'textarea', required: true, maxlength: '2000', value: text })], 'Send', async (f, el) => {
    await api('/api/chat', { method: 'POST', body: { body: f.body, itemId } });
    itemId = undefined;
    el.reset();
    el.querySelector('textarea').value = '';
    await refresh();
  });
  show(h('h1', {}, 'Chat with A2A Shop'), h('p', { class: 'muted' }, 'Please only pay with the Pay button on an item page. We will never ask for your M-Pesa PIN or your password.'), box, send);
  onLive = () => refresh().then(drawNav);
  await refresh();
  drawNav();
}

// The saved address (optional). It is shown at the top when ordering, as plain values.
function addressPanel(u) {
  const where = addressFields(u.address);
  return form([h('p', { class: 'muted' }, addressLine(u.address) ? `Saved: ${addressLine(u.address)}` : 'Nothing saved yet. This is optional.'), where.el], 'Save address',
    async () => { await api('/api/profile/address', { method: 'PATCH', body: where.get() }); await refreshMe(); }, { lock: true, editLabel: 'Edit address' });
}

function account() {
  if (!session.user) return go('#/login');
  const u = session.user;
  const picture = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', 'aria-label': 'Choose profile picture',
    onchange: async (e) => {
      try {
        await api('/api/profile/avatar', { method: 'PUT', file: e.target.files[0] });
        await refreshMe(); location.reload();
      } catch (err) { alert(err.message); }
    } });
  show(h('div', { class: 'narrow' }, h('h1', {}, 'My account'),
    h('div', { class: 'panel' }, avatar(u.hasAvatar && u.id, true), h('p', {}, picture),
      u.hasAvatar && act('Remove picture', async () => { await api('/api/profile/avatar', { method: 'DELETE' }); await refreshMe(); location.reload(); }),
      h('p', { class: 'muted' }, u.email, u.verified ? ' (confirmed)' : ' (not confirmed)'),
      !u.verified && act('Email me the confirmation link', async () => { await api('/api/auth/resend', { method: 'POST' }); alert('Sent. Check your email.'); }),
      form(field('Name', 'name', { required: true, value: u.name }), 'Save name', async (f) => { await api('/api/profile', { method: 'PATCH', body: f }); await refreshMe(); drawNav(); }, { lock: true, editLabel: 'Edit name' })),
    h('h2', {}, 'My address'),
    h('div', { class: 'panel' }, addressPanel(u)),
    h('h2', {}, 'Change password'),
    h('div', { class: 'panel' }, form([field('Current password', 'current', { type: 'password', required: true, autocomplete: 'current-password' }),
      field('New password', 'next', { type: 'password', required: true, minlength: '10', autocomplete: 'new-password' })], 'Change password',
    async (f, el) => { await api('/api/profile/password', { method: 'POST', body: f }); el.reset(); alert('Password changed.'); })),
    h('p', {}, act('Sign out', async () => { await api('/api/auth/logout', { method: 'POST' }); await refreshMe(); go('#/'); drawNav(); }, 'danger'))));
}

const authPage = (title, ...content) => show(h('div', { class: 'panel narrow' }, h('h1', {}, title), content));
const emailField = () => field('Email', 'email', { type: 'email', required: true, autocomplete: 'email' });

function login() {
  authPage('Sign in', form([emailField(), field('Password', 'password', { type: 'password', required: true, autocomplete: 'current-password' })], 'Sign in', async (f) => {
    await api('/api/auth/login', { method: 'POST', body: f });
    await refreshMe(); go('#/');
  }), h('p', {}, h('a', { href: '#/forgot' }, 'Forgot password?'), ' · ', h('a', { href: '#/register' }, 'Create account')));
}
const done = (message) => authPage('Almost there', h('p', {}, message), h('a', { class: 'button', href: '#/login' }, 'Sign in'));
function register() {
  const where = addressFields({}, { required: true });
  const human = startHuman(where.selects);
  authPage('Create account', form([field('Name', 'name', { required: true, autocomplete: 'name' }), emailField(),
    field('Password', 'password', { type: 'password', required: true, minlength: '10', autocomplete: 'new-password', hint: 'At least 10 characters. A few unrelated words work well.' }),
    h('div', { class: 'optional' }, h('p', {}, h('strong', {}, 'Where are you?')), h('p', { class: 'muted' }, 'Country and county (or province) are required. The rest is optional, fills in the delivery details when you order, and helps the map find you. You can change it later in your account.'), where.el)],
  'Create account', async (f) => done((await api('/api/auth/register', { method: 'POST', body: { name: f.name, email: f.email, password: f.password, ...where.get(), human: await human.proof() } })).message)));
}
function forgot() {
  const noAccount = h('p', {});
  authPage('Reset password', form(emailField(), 'Send me a code', async (f) => {
    noAccount.replaceChildren();
    try {
      const r = await api('/api/auth/forgot', { method: 'POST', body: f });
      enterCode(f.email.trim(), r.message);
    } catch (err) {
      if (err.status === 404) noAccount.replaceChildren(h('a', { class: 'button second', href: '#/register' }, 'Create account'));
      throw err;
    }
  }), noAccount);
}
function enterCode(email, message) {
  authPage('Enter your code', h('p', {}, message), form([
    codeField('6-digit code', 6),
    field('New password', 'password', { type: 'password', required: true, minlength: '10', autocomplete: 'new-password' }),
  ], 'Change password', async (f) => {
    await api('/api/auth/reset', { method: 'POST', body: { email, ...f } });
    done('Password changed.');
  }), h('p', {}, act('Use a different email or send a new code', () => forgot())));
}
async function verify(token) {
  await api('/api/auth/verify', { method: 'POST', body: { token } });
  authPage('Email confirmed', h('a', { class: 'button', href: '#/' }, 'Go to the shop'));
}

const routes = { '': home, item, order, orders, track, cart, chat, account, login, register, forgot, verify };
async function route() {
  page += 1;
  onLive = () => {};
  clearInterval(pollTimer);
  document.documentElement.classList.remove('has-bar'); // only the cart has a bar at the bottom
  const [, name = '', arg, extra] = location.hash.split('/');
  myOffers = session.user ? (await api('/api/offers').catch(() => ({ offers: [] }))).offers : [];
  const needsUser = ['order', 'orders', 'cart', 'chat', 'account', 'track'].includes(name);
  if (needsUser && !session.user) return go('#/login');
  try { await (Object.hasOwn(routes, name) ? routes[name] : home)(arg, extra); }
  catch (e) { show(h('div', { class: 'panel narrow' }, h('p', {}, e.message), h('a', { href: '#/' }, 'Back to the shop'))); }
  window.scrollTo(0, 0);
  drawNav();
}

for (const link of document.querySelectorAll('a[href="#/"]')) {
  link.addEventListener('click', () => { if (location.hash === '#/') window.scrollTo(0, 0); });
}

earlyCategories = api('/api/categories').catch(() => null); // the home page needs these, so they are asked for while the rest loads
config = await Promise.all([api('/api/config'), refreshMe()]).then(([c]) => c); // asked together, not one after the other
footer(config);
window.addEventListener('hashchange', route);
await route();
startAssistant();
