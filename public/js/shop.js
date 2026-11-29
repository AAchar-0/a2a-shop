// The customer side. The part of the address after "#" chooses the page.
import { h, api, session, money, when, form, field, act, avatar, footer, chatBox } from './lib.js';

const view = document.getElementById('view');
const nav = document.getElementById('nav');
let config = {};
let live;            // live-update connection
let onLive = () => {};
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
  const link = (hash, text) => h('a', { href: hash, 'aria-current': location.hash.startsWith(hash) && 'page' }, text);
  if (!session.user) return nav.replaceChildren(link('#/login', 'Sign in'), link('#/register', 'Create account'));
  const { unread } = await api('/api/chat/unread').catch(() => ({ unread: 0 }));
  nav.replaceChildren(link('#/chat', unread ? `Chat (${unread})` : 'Chat'), link('#/orders', 'My orders'),
    h('a', { href: '#/account', class: 'row' }, avatar(session.user.hasAvatar && session.user.id), session.user.name.split(' ')[0]));
}

const card = (i) => h('a', { class: 'card', href: `#/item/${i.id}` },
  h('div', { class: `photo ${i.soldOut ? 'sold' : ''}` }, i.image && h('img', { src: i.image, alt: i.title, loading: 'lazy', decoding: 'async' })),
  h('div', { class: 'body' }, h('div', {}, i.title), h('div', { class: 'price' }, money(i.price)), h('div', { class: 'muted' }, i.category)));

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
    note.textContent = grid.children.length ? '' : 'Nothing matches yet. Try another word or category.';
    more.replaceChildren(data.next ? act('Show more', () => load(data.next)) : '');
  }
  let timer;
  const search = h('input', { type: 'search', class: 'grow', placeholder: 'Search shoes, phones, bags…', 'aria-label': 'Search', value: filters.q, maxlength: '80',
    oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { filters.q = e.target.value; load(); }, 250); } });
  const sort = h('select', { 'aria-label': 'Sort', onchange: (e) => { filters.sort = e.target.value; load(); } },
    [['new', 'Newest'], ['cheap', 'Price: low first'], ['dear', 'Price: high first']].map(([v, t]) => h('option', { value: v }, t)));
  sort.value = filters.sort;
  const chips = h('div', { class: 'chips' });
  const categories = await api('/api/categories');
  const drawChips = () => chips.replaceChildren(...[{ id: '', name: 'All' }, ...categories].map((c) =>
    h('button', { type: 'button', 'aria-pressed': String(String(c.id) === filters.category), onclick: () => { filters.category = String(c.id); drawChips(); load(); } }, c.name)));
  drawChips();
  show(h('section', { class: 'hero' }, h('h1', {}, 'Find it. Pay with M-Pesa. Done.'), h('p', {}, 'Every sale is completed inside A2A Shop, so you are protected.'),
    h('div', { class: 'row' }, search, h('div', {}, sort))), chips, grid, note, more);
  await load();
}

async function item(id) {
  const data = await api(`/api/items/${id}`);
  const main = h('img', { alt: data.title });
  const caption = h('p', { class: 'muted pre' });
  const thumbs = h('div', { class: data.soldOut ? 'thumbs soldout' : 'thumbs' });
  const pick = (n) => {
    if (!data.images[n]) return;
    main.src = data.images[n].url;
    caption.textContent = data.images[n].description;
    [...thumbs.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === n)));
  };
  thumbs.append(...data.images.map((im, n) => h('button', { type: 'button', 'aria-label': `Photo ${n + 1}`, onclick: () => pick(n) }, h('img', { src: im.url, alt: '', loading: 'lazy' }))));

  let action;
  if (data.soldOut) {
    action = [h('p', { class: 'tag' }, 'Out of stock'), h('p', {}, 'This one has been bought.'),
      act('Request a similar product', () => { aboutItem = data; go('#/chat'); }, 'second')];
  } else if (!session.user) {
    action = [h('a', { class: 'button', href: '#/login' }, 'Sign in to buy')];
  } else if (!config.payments) {
    action = [h('p', { class: 'safety' }, 'M-Pesa payments are not switched on yet. Message us in chat.')];
  } else {
    action = [config.paymentsTestMode && h('p', { class: 'safety' }, 'M-Pesa is connected to Safaricom’s test system. No real goods are sold yet.'),
      data.onHold && h('p', { class: 'safety' }, 'Another customer is paying for this right now.'),
      form([field('M-Pesa phone number', 'phone', { type: 'tel', required: true, placeholder: '0712 345 678', autocomplete: 'tel' }),
        field('Delivery details', 'delivery', { tag: 'textarea', required: true, maxlength: '300', placeholder: 'Town, street or pickup point' })],
      `Pay ${money(data.price)}`, async (f) => {
        const order = await api('/api/orders', { method: 'POST', body: { itemId: data.id, ...f } });
        go(`#/order/${order.ref}`);
      })];
  }
  show(h('div', { class: 'two' },
    h('div', {}, h('div', { class: `photo big ${data.soldOut ? 'sold' : ''}` }, data.images.length && main), thumbs, caption),
    h('div', {}, h('p', { class: 'muted' }, data.category), h('h1', {}, data.title), h('p', { class: 'price' }, money(data.price)),
      h('p', { class: 'pre' }, data.description), h('div', { class: 'panel' }, action),
      session.user && !data.soldOut && h('p', {}, act('Ask about this item', () => { aboutItem = data; go('#/chat'); })))));
  pick(0);
}

const STATUS = { pending: 'Waiting for payment', paid: 'Paid', failed: 'Not paid', review: 'Being checked', refund_due: 'Refund due', refunded: 'Refunded' };
const orderLine = (o) => [h('div', { class: 'row' }, h('strong', { class: 'grow' }, o.title), h('span', { class: `tag ${o.status}` }, STATUS[o.status])),
  h('div', { class: 'muted' }, `${o.ref} · ${money(o.amount)} · ${when(o.createdAt)}${o.receipt ? ` · M-Pesa ${o.receipt}` : ''}${o.fulfilledAt ? ' · Delivered' : ''}`)];

async function order(ref) {
  const mine = page;
  const box = h('div', { class: 'panel narrow' });
  show(box);
  for (let tries = 0; mine === page; tries += 1) {
    const o = await api(`/api/orders/${encodeURIComponent(ref)}`);
    if (mine !== page) return;
    box.replaceChildren(h('h1', {}, STATUS[o.status]), ...orderLine(o),
      h('p', {}, o.status === 'pending' ? 'Enter your M-Pesa PIN on your phone. This page updates by itself.'
        : o.status === 'paid' ? 'Thank you. We will arrange delivery with you in chat.'
          : o.status === 'failed' ? 'The payment did not complete. If money left your M-Pesa, message us in chat.' : 'An admin will message you in chat.'),
      h('div', { class: 'row' }, h('a', { class: 'button', href: '#/chat' }, 'Open chat'), h('a', { class: 'button ghost', href: `#/item/${o.itemId}` }, 'Back to item')));
    if (o.status !== 'pending' || tries > 100) return;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

async function orders() {
  const list = await api('/api/orders');
  show(h('h1', {}, 'My orders'), list.length ? h('ul', { class: 'list' }, list.map((o) => h('li', {}, orderLine(o), h('a', { href: `#/order/${o.ref}` }, 'Details')))) : h('p', {}, 'No orders yet.'));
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
  show(h('h1', {}, 'Chat with A2A Shop'), h('p', { class: 'safety' }, 'Keep it here. Pay only with the Pay button in this shop. We never ask for your PIN or password.'), box, send);
  onLive = () => refresh().then(drawNav);
  await refresh();
  drawNav();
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
      form(field('Name', 'name', { required: true, value: u.name }), 'Save name', async (f) => { await api('/api/profile', { method: 'PATCH', body: f }); await refreshMe(); drawNav(); })),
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
  authPage('Create account', form([field('Name', 'name', { required: true, autocomplete: 'name' }), emailField(),
    field('Password', 'password', { type: 'password', required: true, minlength: '10', autocomplete: 'new-password', hint: 'At least 10 characters. A few unrelated words work well.' })],
  'Create account', async (f) => done((await api('/api/auth/register', { method: 'POST', body: f })).message)));
}
function forgot() {
  authPage('Reset password', form(emailField(), 'Email me a link', async (f) => done((await api('/api/auth/forgot', { method: 'POST', body: f })).message)));
}
function reset(token) {
  authPage('Choose a new password', form(field('New password', 'password', { type: 'password', required: true, minlength: '10', autocomplete: 'new-password' }), 'Save', async (f) => {
    await api('/api/auth/reset', { method: 'POST', body: { token, ...f } });
    done('Password changed.');
  }));
}
async function verify(token) {
  await api('/api/auth/verify', { method: 'POST', body: { token } });
  authPage('Email confirmed', h('a', { class: 'button', href: '#/' }, 'Go to the shop'));
}

const routes = { '': home, item, order, orders, chat, account, login, register, forgot, reset, verify };
async function route() {
  page += 1;
  onLive = () => {};
  const [, name = '', arg] = location.hash.split('/');
  const needsUser = ['order', 'orders', 'chat', 'account'].includes(name);
  if (needsUser && !session.user) return go('#/login');
  try { await (Object.hasOwn(routes, name) ? routes[name] : home)(arg); }
  catch (e) { show(h('div', { class: 'panel narrow' }, h('p', {}, e.message), h('a', { href: '#/' }, 'Back to the shop'))); }
  window.scrollTo(0, 0);
  drawNav();
}

config = await api('/api/config');
footer(config);
await refreshMe();
window.addEventListener('hashchange', route);
await route();
