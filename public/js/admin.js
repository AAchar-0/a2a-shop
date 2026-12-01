// The admin side. The server checks every action; hiding a button here is only for convenience.
import { h, api, session, money, when, form, field, act, avatar, footer, chatBox, codeField, foreign, SIGNS, ratesCredit } from './lib.js';

const view = document.getElementById('view');
const nav = document.getElementById('nav');
let live;
let onLive = () => {};
const banner = h('p', { class: 'safety mode', hidden: true }, 'View only mode: you can look at everything, but you cannot publish or change the live shop.');
view.before(banner);
// Reminders from the main admin, shown on every page until acknowledged.
const notes = h('div', { class: 'notes' });
view.before(notes);
async function drawNotes() {
  const list = session.user && session.user.role !== 'owner' ? await api('/api/admin/notes').catch(() => []) : [];
  notes.replaceChildren(...list.map((n) => h('div', { class: 'note', role: 'alert' },
    h('strong', {}, `Main admin, about ${n.customer}: `), h('span', { class: 'pre' }, n.body),
    h('div', { class: 'row' }, h('a', { class: 'button ghost', href: `#/chat/${n.clientId}` }, 'Open chat'),
      act('Got it', async () => { await api(`/api/admin/notes/${n.id}/read`, { method: 'POST' }); await drawNotes(); })))));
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
      h('a', { class: 'grow', href: `#/item/${i.id}` }, i.title),
      h('span', {}, `${money(i.price)}${i.currency === 'KES' ? '' : ` (set as ${foreign(i.amount, i.currency)})`} · ${i.category} · qty ${i.stock}${i.reserved ? ` (${i.reserved} being paid)` : ''} · ${i.photos} photos`),
      h('span', { class: `tag ${i.status}` }, i.status), i.waiting && h('span', { class: 'tag' }, 'changes waiting'))));
    more.replaceChildren(rows.length === 50 ? act('Show more', () => load(rows.at(-1).id)) : '');
  }
  show(h('h1', {}, 'Items'), h('div', { class: 'row' }, h('input', { class: 'grow', type: 'search', placeholder: 'Search titles', 'aria-label': 'Search titles',
    oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { q = e.target.value; load(); }, 250); } }), h('a', { class: 'button second', href: '#/item/new' }, 'Add item')), h('p'), list, more);
  await load();
}

async function item(arg) {
  const categories = await api('/api/categories');
  if (!categories.length) return go('#/categories');
  const isNew = arg === 'new';
  const data = isNew ? { stock: 1, status: 'draft', images: [], categoryId: categories[0].id } : await api(`/api/admin/items/${arg}`);
  // Changes saved in view only mode fill the form, ready for someone who may publish.
  const waiting = data.pending;
  // (Changes saved before prices had a currency are in shillings.)
  if (waiting) { const { by, ...fields } = waiting; Object.assign(data, { currency: 'KES', amount: null }, fields); }
  const price = await priceField(data);
  const details = form([
    field('Category', 'categoryId', { tag: 'select', options: categories.map((c) => [c.id, c.name]), value: String(data.categoryId) }),
    field('Title', 'title', { required: true, minlength: '3', maxlength: '100', value: data.title }),
    field('Main description (required)', 'description', { tag: 'textarea', required: true, minlength: '10', maxlength: '4000', value: data.description }),
    field('Button text (optional)', 'actionLabel', { maxlength: '40', value: data.actionLabel, placeholder: 'View live website', hint: 'The words on an extra button customers see on this item.' }),
    field('Button link (optional)', 'actionUrl', { type: 'url', maxlength: '500', value: data.actionUrl, placeholder: 'https://', hint: 'Where the button takes them. It can be a website, an app, a download, an email (mailto:) or a phone number (tel:). Leave it empty and customers see no button.' }),
    field('Extra search words', 'keywords', { maxlength: '200', value: data.keywords, hint: 'For example: sneakers, size 42, leather' }),
    price,
    field('Quantity', 'stock', { type: 'number', required: true, min: '0', value: data.stock }),
    field('Visibility', 'status', { tag: 'select', options: [['draft', 'Draft (hidden)'], ['published', 'Published (customers see it)']], value: data.status === 'published' ? 'published' : 'draft' }),
  ], isNew ? 'Create item, then add photos' : 'Save changes', async (f) => {
    const body = { ...f, categoryId: Number(f.categoryId), price: Number(f.price), stock: Number(f.stock), version: data.version };
    if (isNew) {
      const created = await api('/api/admin/items', { method: 'POST', body });
      if (created.held) alert(created.held);
      return go(`#/item/${created.id}`);
    }
    const r = await api(`/api/admin/items/${arg}`, { method: 'PUT', body });
    if (r.held) alert(r.held);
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
    return h('div', { class: 'card' }, h('div', { class: 'photo' }, h('img', { src: im.url, alt: '' })), h('div', { class: 'body' }, text,
      h('div', { class: 'row actions' }, act('Save', async () => { await api(`/api/admin/images/${im.id}`, { method: 'PATCH', body: { description: text.value } }); }),
        act('Delete', async () => { await api(`/api/admin/images/${im.id}`, { method: 'DELETE' }); go(`#/item/${arg}`); }, 'danger'))));
  }));
  const notice = waiting && h('div', { class: 'safety' },
    `${waiting.by} saved changes that are not published yet. The form below shows them. `,
    !session.user.viewOnly && ['Press Save changes to apply them, or ', act('Discard them', async () => {
      await api(`/api/admin/items/${arg}/pending`, { method: 'DELETE' }); await route();
    })]);
  show(h('h1', {}, isNew ? 'New item' : 'Edit item'), notice, h('div', { class: 'two' },
    h('div', { class: 'panel' }, details, !isNew && h('p', {}, act('Remove item from shop', async () => {
      if (!confirm('Remove this item?')) return;
      await api(`/api/admin/items/${arg}`, { method: 'DELETE' }); go('#/items');
    }, 'danger'))),
    !isNew && h('div', {}, h('h2', {}, `Photos (${data.images.length} of 10)`), data.images.length < 10 && h('div', { class: 'panel' }, note, h('p', {}, picker), progress), h('p'), photos)));
}

async function categories() {
  const list = await api('/api/categories');
  show(h('h1', {}, 'Categories'), h('div', { class: 'panel narrow' }, form(field('New category', 'name', { required: true, maxlength: '40' }), 'Add', async (f) => {
    await api('/api/admin/categories', { method: 'POST', body: f }); go('#/categories');
  })), h('ul', { class: 'list' }, list.map((c) => h('li', { class: 'row' }, h('span', { class: 'grow' }, c.name),
    act('Delete', async () => { await api(`/api/admin/categories/${c.id}`, { method: 'DELETE' }); go('#/categories'); }, 'danger')))));
}

async function orders() {
  const open = await api('/api/admin/orders?open=1');
  const recent = (await api('/api/admin/orders')).filter((r) => !open.some((x) => x.id === r.id));
  const run = (o, action, label, question) => act(label, async () => {
    if (question && !confirm(question)) return;
    const r = await api(`/api/admin/orders/${o.id}/${action}`, { method: 'POST' });
    if (action === 'recheck') alert(`M-Pesa says: ${r.result}`);
    go('#/orders');
  });
  const list = (rows) => h('ul', { class: 'list' }, rows.map((o) => h('li', {},
    h('div', { class: 'row' }, h('strong', { class: 'grow' }, `${o.title} · ${money(o.amount)}`), h('span', { class: `tag ${o.status}` }, o.status.replace('_', ' '))),
    h('div', { class: 'muted' }, `${o.ref}${session.user.viewOnly ? ' · Customer details hidden' : ` · ${o.customer} · ${o.phone}`} · ${when(o.createdAt)}${o.receipt ? ` · M-Pesa ${o.receipt}` : ''}${o.fulfilledAt ? ' · Delivered' : ''}`),
    h('div', { class: 'pre' }, o.delivery), o.note && h('div', {}, o.note),
    h('div', { class: 'row' }, o.clientId && h('a', { class: 'button ghost', href: `#/chat/${o.clientId}` }, 'Chat'),
      o.status === 'paid' && !o.fulfilledAt && run(o, 'fulfil', 'Mark delivered'),
      ['pending', 'review', 'failed'].includes(o.status) && run(o, 'recheck', 'Check with M-Pesa'),
      o.status === 'review' && run(o, 'release', 'Close and free the item', 'Only do this if your M-Pesa statement shows NO money for this order. Continue?'),
      o.status === 'review' && run(o, 'owe-refund', 'Money received: refund it', 'Use this if your statement shows the money arrived. Continue?'),
      o.status === 'refund_due' && run(o, 'refunded', 'I have refunded it', 'Confirm you sent the money back?')))));
  show(h('h1', {}, 'Orders'), h('p', { class: 'muted' }, 'Only M-Pesa can mark an order paid.'), h('h2', {}, `Needs action (${open.length})`), list(open), h('h2', {}, 'Other recent orders'), list(recent));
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
  const isOwner = session.user.role === 'owner';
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
      !isOwner && !turn.canReply && h('span', { class: 'muted' }, 'You can read it, but it is not your turn.')].filter(Boolean));
    reply.hidden = !turn.canReply;
    remind.hidden = !(isOwner && turn.assignee);
  }
  show(h('h1', {}, 'Chat'), status, box, reply, remind, isOwner && sent);
  onLive = update;
  await update();
}

function profile() {
  const u = session.user;
  const picture = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', 'aria-label': 'Choose profile picture',
    onchange: async (e) => {
      try { await api('/api/admin/profile/avatar', { method: 'PUT', file: e.target.files[0] }); location.reload(); } catch (err) { alert(err.message); }
    } });
  show(h('div', { class: 'narrow' }, h('h1', {}, 'My profile'), h('div', { class: 'panel' }, avatar(u.hasAvatar && u.id, true), h('p', {}, picture),
    form(field('Name', 'name', { required: true, value: u.name }), 'Save name', async (f) => { await api('/api/admin/profile', { method: 'PATCH', body: f }); await start(); })),
  h('h2', {}, 'Change password'), h('div', { class: 'panel' }, form([field('Current password', 'current', { type: 'password', required: true }),
    field('New password', 'next', { type: 'password', required: true, minlength: '12', autocomplete: 'new-password' })], 'Change', async (f, el) => {
    await api('/api/admin/profile/password', { method: 'POST', body: f }); el.reset(); alert('Password changed.');
  })), h('p', {}, act('Sign out', async () => { await api('/api/admin/auth/logout', { method: 'POST' }); await start(); }, 'danger'))));
}

async function team() {
  const rows = await api('/api/admin/staff');
  const run = (s, action, label, cls) => act(label, async () => {
    if (action === 'remove' && !confirm(`Remove ${s.name}? They are signed out at once.`)) return;
    await api(`/api/admin/staff/${s.id}/${action}`, { method: 'POST' }); go('#/team');
  }, cls);
  show(h('h1', {}, 'Admins'), h('p', { class: 'muted' }, 'Approve only people you know. Check the email with them first.'), h('ul', { class: 'list' }, rows.map((s) => h('li', { class: 'row' },
    avatar(s.id), h('span', { class: 'grow' }, `${s.name} · ${s.email}`), h('span', { class: `tag ${s.status}` }, `${s.role} · ${s.status}`),
    s.role === 'admin' && s.status !== 'pending' && s.status !== 'removed' && h('span', { class: 'tag' }, s.viewOnly ? 'view only' : 'publishing'),
    s.role === 'admin' && [s.status === 'pending' && (s.confirmed ? [run(s, 'approve', 'Approve for publishing', ''), run(s, 'approve-view', 'Approve as view only', 'second')] : h('span', { class: 'muted' }, 'waiting for email confirmation')), s.status === 'active' && run(s, 'suspend', 'Suspend'),
      ['active', 'suspended'].includes(s.status) && (s.viewOnly ? run(s, 'publishing', 'Allow publishing') : run(s, 'view-only', 'Make view only')),
      s.status === 'suspended' && run(s, 'restore', 'Restore'), s.status !== 'removed' && run(s, 'remove', 'Remove', 'danger')]))));
}
async function activity() {
  const rows = await api('/api/admin/audit');
  show(h('h1', {}, 'Recent activity'), h('ul', { class: 'list' }, rows.map((a) => h('li', {}, `${when(a.at)} · ${a.actor || 'unknown'} · ${a.action} ${a.target} · ${a.ip}`))));
}

const routes = { items, item, categories, orders, chats, chat, profile, team, activity };
async function route() {
  onLive = () => {};
  const [, first, token] = location.hash.split('/');
  if (first === 'confirm') return confirmRequest(token);
  if (!session.user) { banner.hidden = true; return signedOut(); }
  const [, name = 'items', arg] = location.hash.split('/');
  // The main admin can change someone's mode at any time, so ask again on every page.
  const me = await api('/api/admin/me');
  if (!me.user) return start();
  session.user = me.user;
  banner.hidden = !me.user.viewOnly;
  const links = [['items', 'Items'], ['categories', 'Categories'], ['orders', 'Orders'], ['chats', 'Chats'],
    ...(session.user.role === 'owner' ? [['team', 'Admins'], ['activity', 'Activity']] : []), ['profile', 'Profile']];
  nav.replaceChildren(...links.map(([r, t]) => h('a', { href: `#/${r}`, 'aria-current': r === name && 'page' }, t)));
  try { await (Object.hasOwn(routes, name) ? routes[name] : items)(arg); }
  catch (e) {
    if (e.status === 401) return start();
    show(h('p', {}, e.message));
  }
}

async function start() {
  const me = await api('/api/admin/me');
  session.csrf = me.csrf || '';
  session.user = me.user && !me.setupRequired ? me.user : null;
  live?.close();
  document.querySelector('header .home').hidden = !session.user;
  await drawNotes();
  if (me.user && me.setupRequired) { nav.replaceChildren(); return setupTwoStep(); }
  if (session.user) {
    live = new EventSource('/api/admin/events');
    live.onmessage = () => { onLive(); drawNotes(); };
    live.onopen = () => { onLive(); drawNotes(); };
  }
  return route();
}

footer(await api('/api/config'));
window.addEventListener('hashchange', route);
await start();
