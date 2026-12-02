// The admin side. The server checks every action; hiding a button here is only for convenience.
import { h, api, session, money, when, form, field, act, avatar, footer, chatBox, codeField, foreign, SIGNS, ratesCredit, locationLinks, icon, tabbar, tabName } from './lib.js';

const view = document.getElementById('view');
const ROLES = [['items', 'Items'], ['chats', 'Chats'], ['delivery', 'Delivery'], ['payments', 'Payments']];
// What this person may work on. No roles ticked means all of them. The server checks the same thing.
const can = (...roles) => session.user.role === 'owner' || !session.user.roles.length || roles.some((r) => session.user.roles.includes(r));
const isOwner = () => session.user.role === 'owner';
const nav = document.getElementById('nav');
// Home and Profile sit in the bar at the bottom of phone screens.
const drawWho = () => tabbar(session.user ? [
  { label: 'Home', icon: icon('home'), href: '#/', match: (p) => p === '' || p === '/' },
  { label: tabName(session.user.name), icon: avatar(session.user.hasAvatar && session.user.id), href: '#/profile', match: (p) => p.startsWith('/profile') },
] : []);
let live;
let onLive = () => {};
const banner = h('p', { class: 'safety mode', hidden: true }, 'View only mode: you can look at everything, but you cannot publish or change the live shop.');
view.before(banner);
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
      h('span', { class: `tag ${i.status}` }, i.status), i.waiting && h('span', { class: 'tag' }, 'changes waiting'))));
    more.replaceChildren(rows.length === 50 ? act('Show more', () => load(rows.at(-1).id)) : '');
  }
  show(h('h1', {}, 'Items'), h('div', { class: 'row' }, h('input', { class: 'grow', type: 'search', placeholder: 'Search titles', 'aria-label': 'Search titles',
    oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { q = e.target.value; load(); }, 250); } }), h('a', { class: 'button second', href: '#/item/new' }, 'Add item')), h('p'), list, more);
  await load();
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
    field('Quantity', 'stock', { type: 'number', required: true, min: '0', value: data.stock }),
    field('Visibility', 'status', { tag: 'select', options: [['draft', 'Draft (hidden)'], ['published', 'Published (customers see it)']], value: data.status === 'published' ? 'published' : 'draft' }),
  ], isNew ? 'Create item' : 'Save changes', async (f) => {
    const body = { ...f, categoryId: Number(f.categoryId), price: Number(f.price), stock: Number(f.stock), version: data.version };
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
        }
        if (created.held) alert(created.held);
      } catch (err) { alert(`The item was saved as a draft, but: ${err.message}`); }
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
        data.images.length > 1 &&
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
  if (!isOwner()) return go('#/items');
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
    h('div', { class: 'pre' }, o.mode === 'online' ? 'Online item: send it in chat.' : o.delivery), o.lat !== null && o.lat !== undefined && locationLinks(o.lat, o.lon), o.note && h('div', {}, o.note),
    h('div', { class: 'row' }, o.clientId && can('chats') && h('a', { class: 'button ghost', href: `#/chat/${o.clientId}` }, 'Chat'),
      can('delivery') && o.status === 'paid' && !o.fulfilledAt && run(o, 'fulfil', 'Mark delivered'),
      can('payments') && ['pending', 'review', 'failed'].includes(o.status) && run(o, 'recheck', 'Check with M-Pesa'),
      can('payments') && o.status === 'review' && run(o, 'release', 'Close and free the item', 'Only do this if your M-Pesa statement shows NO money for this order. Continue?'),
      can('payments') && o.status === 'review' && run(o, 'owe-refund', 'Money received: refund it', 'Use this if your statement shows the money arrived. Continue?'),
      can('payments') && o.status === 'refund_due' && run(o, 'refunded', 'I have refunded it', 'Confirm you sent the money back?')))));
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
    form(field('Name', 'name', { required: true, value: u.name }), 'Save name', async (f) => { await api('/api/admin/profile', { method: 'PATCH', body: f }); await start(); })),
  h('h2', {}, 'Change password'), h('div', { class: 'panel' }, form([field('Current password', 'current', { type: 'password', required: true }),
    field('New password', 'next', { type: 'password', required: true, minlength: '12', autocomplete: 'new-password' })], 'Change', async (f, el) => {
    await api('/api/admin/profile/password', { method: 'POST', body: f }); el.reset(); alert('Password changed.');
  })), mine && [h('h2', {}, 'My performance'), h('div', { class: 'panel' },
    h('p', { class: 'muted' }, `Published ${when(mine.publishedAt)}, covering ${period(mine.days)}.`), figures(mine.figures))], h('p', {}, act('Sign out', async () => { await api('/api/admin/auth/logout', { method: 'POST' }); await start(); }, 'danger'))));
}

async function team() {
  const rows = await api('/api/admin/staff');
  // Tick what an admin works on, then save. Nothing ticked means everything.
  const roles = (s) => {
    const boxes = ROLES.map(([value, text]) => h('label', {}, h('input', { type: 'checkbox', value, checked: s.roles.includes(value) }), text));
    const said = h('span', { class: 'muted', 'aria-live': 'polite' }, s.roles.length ? '' : 'All roles');
    return h('div', { class: 'roles', role: 'group', 'aria-label': `Roles for ${s.name}` }, boxes, act('Save roles', async () => {
      const chosen = boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value);
      await api(`/api/admin/staff/${s.id}/roles`, { method: 'PUT', body: { roles: chosen } });
      said.textContent = chosen.length ? 'Saved' : 'Saved: all roles';
    }), said);
  };
  const run = (s, action, label, cls) => act(label, async () => {
    if (action === 'remove' && !confirm(`Remove ${s.name}? They are signed out at once.`)) return;
    await api(`/api/admin/staff/${s.id}/${action}`, { method: 'POST' }); go('#/team');
  }, cls);
  show(h('h1', {}, 'Admins'), h('p', { class: 'muted' }, 'Approve only people you know. Check the email with them first. Leave all roles unticked to give an admin every role.'), h('ul', { class: 'list' }, rows.map((s) => h('li', {}, h('div', { class: 'row' },
    avatar(s.id), h('span', { class: 'grow' }, `${s.name} · ${s.email}`), h('span', { class: `tag ${s.status}` }, `${s.role} · ${s.status}`),
    s.role === 'admin' && s.status !== 'pending' && s.status !== 'removed' && h('span', { class: 'tag' }, s.viewOnly ? 'view only' : 'publishing'),
    s.role === 'admin' && [s.status === 'pending' && (s.confirmed ? [run(s, 'approve', 'Approve for publishing', ''), run(s, 'approve-view', 'Approve as view only', 'second')] : h('span', { class: 'muted' }, 'waiting for email confirmation')), s.status === 'active' && run(s, 'suspend', 'Suspend'),
      ['active', 'suspended'].includes(s.status) && (s.viewOnly ? run(s, 'publishing', 'Allow publishing') : run(s, 'view-only', 'Make view only')),
      s.status === 'suspended' && run(s, 'restore', 'Restore'), s.status !== 'removed' && run(s, 'remove', 'Remove', 'danger')]),
    s.role === 'admin' && s.status !== 'removed' && roles(s)))));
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
        await api('/api/admin/performance', { method: 'POST', body: { days: periodChosen } }); await draw();
      }, ''), data.published && act('Unpublish', async () => { await api('/api/admin/performance', { method: 'DELETE' }); await draw(); })),
      h('p'),
      data.admins.length > 1 && h('p', { class: 'muted' }, 'Ranked from best to worst performing admin for this period.'),
      h('details', {}, h('summary', {}, 'How the score is worked out'), h('p', { class: 'muted pre' }, 'Each admin gets a score out of 100.\nAnswer speed (35): how fast chats are answered, against the 10 minute limit.\nChat reliability (25): chats answered in time, out of chats answered, passed on or overdue.\nWork done (25): items added, edited, orders delivered and payment actions. Six points a day is full marks.\nTime online (15): time with the admin page open. Three hours a day is full marks.\nOnly the parts that fit an admin\'s roles count, so nobody is marked down for work they cannot do. Admins in view only mode are not scored on work done.')),
      h('ul', { class: 'list' }, data.admins.map((r) => ({ r, score: score(r, periodChosen) })).sort((a, b) => b.score - a.score || b.r.answered - a.r.answered || a.r.name.localeCompare(b.r.name))
        .map(({ r, score: points }, place) => h('li', {}, h('div', { class: 'row' }, h('strong', {}, `#${place + 1}`), avatar(r.id), h('strong', { class: 'grow' }, r.name), h('span', { class: 'tag' }, `Score ${points}/100`),
        h('span', { class: `tag ${r.online ? 'active' : ''}` }, r.online ? 'online' : r.lastSeen ? `last seen ${when(r.lastSeen)}` : 'offline'),
        h('span', { class: 'tag' }, r.roles.length ? r.roles.join(', ') : 'all roles'), r.viewOnly && h('span', { class: 'tag' }, 'view only')), figures(r)))),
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

const routes = { items, item, categories, orders, chats, chat, profile, team, performance, activity };
async function route() {
  onLive = () => {};
  clearInterval(timer);
  const [, first, token] = location.hash.split('/');
  if (first === 'confirm') return confirmRequest(token);
  if (!session.user) { banner.hidden = true; return signedOut(); }
  const [, asked, arg] = location.hash.split('/');
  // The main admin can change someone's mode at any time, so ask again on every page.
  const me = await api('/api/admin/me');
  if (!me.user) return start();
  session.user = me.user;
  banner.hidden = !me.user.viewOnly;
  const links = [can('items') && ['items', 'Items'], isOwner() && ['categories', 'Categories'], can('delivery', 'payments') && ['orders', 'Orders'], can('chats') && ['chats', 'Chats'],
    ...(isOwner() ? [['team', 'Admins'], ['performance', 'Performance'], ['activity', 'Activity']] : []), ['profile', 'Profile']].filter(Boolean);
  const name = asked || links[0][0];
  nav.replaceChildren(...links.map(([r, t]) => h('a', { href: `#/${r}`, 'aria-current': r === name && 'page', class: r === 'profile' && 'profile-link' }, t)),
    h('button', { type: 'button', class: 'nav-act mobile-only danger-text', onclick: async () => { await api('/api/admin/auth/logout', { method: 'POST' }); await start(); } }, 'Sign out'));
  drawWho();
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
  live?.close();
  drawWho();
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
