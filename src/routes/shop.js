// What customers can do: browse, search, buy, chat.
import { Router } from 'express';
import { config, paymentsConfigured, paymentsTest } from '../config.js';
import { paystackOn, webhookValid } from '../paystack.js';
import { query, one, many, tx } from '../db.js';
import { client, findSession } from '../auth.js';
import { limit, floodGuard, hit } from '../security/http.js';
import { safeEqual } from '../security/crypto.js';
import * as v from '../security/validate.js';
import { VISIBLE, createOrder, createBatch, handleCallback, handlePaystackEvent, postMessage } from '../orders.js';
import { SALE_SQL } from '../offers.js';
import { openStream } from '../events.js';
import { getRates } from '../rates.js';

export const shop = Router();

export const imageUrl = (imageId, variant) => `/media/item/${imageId}/${variant}`;

shop.get('/api/config', (req, res) => res.json({
  portfolioUrl: config.portfolioUrl, sourceUrl: config.sourceUrl, soldOutDays: config.soldOutDays,
  payments: paymentsConfigured(), paymentsTestMode: paymentsTest(), provider: config.pay.provider,
}));

shop.get('/api/rates', async (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json(await getRates());
});

shop.get('/api/categories', async (req, res) => {
  res.set('Cache-Control', 'public, max-age=30');
  res.json(await many('SELECT id, name FROM categories ORDER BY name'));
});

const SORTS = {
  new: { order: 'i.id DESC', after: (a, b) => `i.id < ${b}`, key: (r) => `0_${r.id}` },
  cheap: { order: 'i.price_kes, i.id', after: (a, b) => `(i.price_kes, i.id) > (${a}, ${b})`, key: (r) => `${r.price}_${r.id}` },
  dear: { order: 'i.price_kes DESC, i.id DESC', after: (a, b) => `(i.price_kes, i.id) < (${a}, ${b})`, key: (r) => `${r.price}_${r.id}` },
};

// The public list is the same for everyone, so a page asked for many times within 5 seconds is worked out once (and
// requests that arrive while it is being worked out wait for that one answer). This keeps the database for real changes.
const listCache = new Map();
const LIST_KEEP_MS = process.env.NODE_ENV === 'test' ? 0 : 5000;
const listOnce = (key, work) => {
  const now = Date.now();
  const kept = listCache.get(key);
  if (kept && now - kept.at < LIST_KEEP_MS) return kept.answer;
  if (listCache.size > 500) listCache.clear();
  const answer = work().catch((e) => { listCache.delete(key); throw e; });
  listCache.set(key, { at: now, answer });
  return answer;
};
async function listItems(req) {
  const sort = SORTS[Object.hasOwn(SORTS, req.query.sort) ? req.query.sort : 'new']; // only fixed SQL pieces are used
  const params = [];
  const p = (value) => `$${params.push(value)}`;
  const where = [VISIBLE()];
  if (req.query.category) where.push(`i.category_id = ${p(v.id(req.query.category))}`);
  const words = v.str(req.query.q, 'Search', { max: 80 }).toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 6);
  if (words) {
    const q = p(words.map((w) => `${w}:*`).join(' & '));
    const like = p(`%${words.join('%')}%`);
    where.push(`(i.search @@ to_tsquery('english', ${q}) OR i.category_id IN (SELECT id FROM categories WHERE name ILIKE ${like}))`);
  }
  const cursor = /^(\d{1,9})_(\d{1,15})$/.exec(req.query.after || '');
  if (cursor) { // keyset paging: page 10,000 is as fast as page 1
    const a = sort === SORTS.new ? null : `${p(Number(cursor[1]))}::int`;
    where.push(sort.after(a, `${p(Number(cursor[2]))}::bigint`));
  }
  const rows = await many(
    `SELECT i.id, i.title, i.price_kes AS price, ${SALE_SQL}, (i.stock = 0) AS "soldOut", c.name AS category, c.id AS "categoryId",
            CASE WHEN i.hide_rating THEN NULL ELSE (SELECT round(avg(r.rating), 1)::float FROM reviews r JOIN items s ON s.id = r.item_id WHERE s.category_id = i.category_id AND lower(s.title) = lower(i.title)) END AS rating,
            CASE WHEN i.hide_rating THEN 0 ELSE (SELECT count(*)::int FROM reviews r JOIN items s ON s.id = r.item_id WHERE s.category_id = i.category_id AND lower(s.title) = lower(i.title)) END AS ratings,
            (SELECT id FROM item_images WHERE item_id = i.id ORDER BY id LIMIT 1) AS image
       FROM items i JOIN categories c ON c.id = i.category_id
      WHERE ${where.join(' AND ')} ORDER BY ${sort.order} LIMIT 25`, params);
  const page = rows.slice(0, 24);
  return {
    items: page.map((r) => ({ ...r, image: r.image && imageUrl(r.image, r.soldOut ? 'blur' : 'thumb') })),
    next: rows.length > 24 ? sort.key(page.at(-1)) : null,
  };
}
shop.get('/api/items', async (req, res) => {
  res.set('Cache-Control', 'public, max-age=5');
  res.json(await listOnce(req.url, () => listItems(req)));
});

shop.get('/api/items/:id', async (req, res) => {
  const itemId = v.id(req.params.id);
  const row = await one(
    `SELECT i.id, i.title, i.description, CASE WHEN i.hide_rating THEN NULL ELSE (SELECT round(avg(r.rating), 1)::float FROM reviews r JOIN items s ON s.id = r.item_id WHERE s.category_id = i.category_id AND lower(s.title) = lower(i.title)) END AS rating,
            CASE WHEN i.hide_rating THEN 0 ELSE (SELECT count(*)::int FROM reviews r JOIN items s ON s.id = r.item_id WHERE s.category_id = i.category_id AND lower(s.title) = lower(i.title)) END AS ratings,
            i.price_kes AS price, ${SALE_SQL}, i.price_currency AS currency, i.price_amount::float AS amount, (i.stock = 0) AS "soldOut",
            (i.stock > 0 AND i.stock = i.reserved) AS "onHold", least(greatest(i.stock - i.reserved, 0), ${config.repeat.maxQuantity})::int AS "most", c.id AS "categoryId", c.name AS category,
            i.action_label AS "actionLabel", i.action_url AS "actionUrl", i.delivery_mode AS "deliveryMode"
       FROM items i JOIN categories c ON c.id = i.category_id WHERE i.id = $1 AND ${VISIBLE()}`, [itemId]);
  if (!row) throw new v.HttpError(404, 'This item is no longer available');
  // Customers get the button only when an admin has set a link for it.
  const { actionLabel, actionUrl, ...item } = row;
  item.action = actionUrl && actionLabel ? { label: actionLabel, url: actionUrl } : null;
  const images = await many('SELECT id, description FROM item_images WHERE item_id = $1 ORDER BY id', [itemId]);
  item.images = images.map((i) => ({ url: imageUrl(i.id, item.soldOut ? 'blur' : 'full'), description: i.description }));
  res.json(item);
});

// Reviews of this product. Items with the same title in the same category count as the same product, so a restocked
// listing keeps its past reviews. Where an admin hid the rating, the stars and average are not sent (the words still are).
shop.get('/api/items/:id/reviews', async (req, res) => {
  const itemId = v.id(req.params.id);
  const item = await one(`SELECT category_id, title, hide_rating FROM items i WHERE i.id = $1 AND ${VISIBLE()}`, [itemId]);
  if (!item) throw new v.HttpError(404, 'This item is no longer available');
  const rows = await many(
    `SELECT r.rating::float AS rating, r.body, r.created_at AS "createdAt", split_part(u.name, ' ', 1) AS name
       FROM reviews r JOIN items s ON s.id = r.item_id JOIN users u ON u.id = r.user_id
      WHERE s.category_id = $1 AND lower(s.title) = lower($2) ORDER BY r.id DESC LIMIT 30`, [item.category_id, item.title]);
  res.set('Cache-Control', 'public, max-age=5');
  res.json({ hidden: item.hide_rating, items: rows.map((r) => ({ ...r, rating: item.hide_rating ? null : r.rating })) });
});

// A customer can rate a product once their order is delivered. One review for each order.
shop.get('/api/orders/:ref/review', client, async (req, res) => {
  const o = await one(`SELECT o.id, o.fulfilled_at, o.status, i.title FROM orders o JOIN items i ON i.id = o.item_id WHERE o.ref = $1 AND o.user_id = $2`, [String(req.params.ref), req.user.id]);
  if (!o) throw new v.HttpError(404, 'Order not found');
  const review = await one('SELECT rating::float AS rating, body FROM reviews WHERE order_id = $1', [o.id]);
  res.json({ eligible: o.status === 'paid' && Boolean(o.fulfilled_at), title: o.title, review });
});
shop.post('/api/orders/:ref/review', client, limit('review', 10, 600), async (req, res) => {
  const rating = Math.round(Number(req.body.rating) * 10) / 10;
  if (!Number.isFinite(rating) || rating < 0.5 || rating > 5) throw new v.HttpError(400, 'Choose a rating from 0.5 to 5 stars');
  const body = v.str(req.body.body, 'Review', { max: 1000, multiline: true });
  const o = await one(`SELECT o.id, o.item_id FROM orders o WHERE o.ref = $1 AND o.user_id = $2 AND o.status = 'paid' AND o.fulfilled_at IS NOT NULL`, [String(req.params.ref), req.user.id]);
  if (!o) throw new v.HttpError(409, 'You can review a product after you have received it.');
  const made = await query('INSERT INTO reviews (item_id, order_id, user_id, rating, body) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (order_id) DO NOTHING', [o.item_id, o.id, req.user.id, rating, body]);
  if (!made.rowCount) throw new v.HttpError(409, 'You have already reviewed this order.');
  res.sendStatus(204);
});

// The server, not the browser, decides whether you get the sharp or the blurred picture.
shop.get('/media/item/:id/:variant', async (req, res) => {
  const variant = ['full', 'thumb', 'blur'].includes(req.params.variant) ? req.params.variant : null;
  if (!variant) throw new v.HttpError(404, 'Not found');
  const row = await one(
    `SELECT (i.stock = 0) AS sold, (${VISIBLE()}) AS visible, i.id AS item_id FROM item_images m JOIN items i ON i.id = m.item_id WHERE m.id = $1`,
    [v.id(req.params.id)]);
  let isStaff = false;
  let owns = false;
  if (row && (!row.visible || row.sold)) { // only look up sessions when it matters
    const s = await findSession(req, 'staff');
    isStaff = Boolean(s && !s.mfa_pending);
    const c = await findSession(req, 'client');
    owns = Boolean(c && await one(`SELECT 1 FROM orders WHERE user_id = $1 AND item_id = $2 AND status = 'paid'`, [c.id, row.item_id]));
  }
  if (!row || (!row.visible && !isStaff && !owns)) throw new v.HttpError(404, 'Not found');
  const effective = row.sold && !isStaff ? 'blur' : variant;
  const column = { full: 'full_img', thumb: 'thumb_img', blur: 'blur_img' }[effective];
  const img = await one(`SELECT ${column} AS data FROM item_images WHERE id = $1`, [req.params.id]);
  // Short cache for public pictures, because an item can be sold at any moment. Staff views are never shared.
  res.set('Cache-Control', isStaff || owns ? 'private, no-store' : 'public, max-age=60');
  res.type('image/webp').send(img.data);
});

// ---------- shopping cart ----------
shop.get('/api/cart', client, async (req, res) => {
  const rows = await many(
    `SELECT i.id, i.title, i.price_kes AS price, ${SALE_SQL}, i.category_id AS "categoryId", i.delivery_mode AS mode, (i.stock = 0) AS "soldOut", (${VISIBLE()}) AS visible, least(greatest(i.stock - i.reserved, 0), ${config.repeat.maxQuantity})::int AS most,
            (SELECT id FROM item_images WHERE item_id = i.id ORDER BY id LIMIT 1) AS image
       FROM cart_items c JOIN items i ON i.id = c.item_id WHERE c.user_id = $1 ORDER BY c.added_at`, [req.user.id]);
  res.json(rows.map(({ visible, image, ...r }) => ({
    ...r, available: visible && !r.soldOut,
    image: visible && image ? imageUrl(image, r.soldOut ? 'blur' : 'thumb') : null,
  })));
});
shop.put('/api/cart/:id', client, limit('cart', 60, 60), async (req, res) => {
  const itemId = v.id(req.params.id);
  if (!(await one(`SELECT 1 FROM items i WHERE i.id = $1 AND i.stock > 0 AND ${VISIBLE()}`, [itemId]))) throw new v.HttpError(404, 'This item is no longer available');
  const { n } = await one('SELECT count(*)::int AS n FROM cart_items WHERE user_id = $1', [req.user.id]);
  if (n >= 50) throw new v.HttpError(409, 'Your cart is full');
  await query('INSERT INTO cart_items (user_id, item_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.user.id, itemId]);
  res.sendStatus(204);
});
shop.delete('/api/cart/:id', client, async (req, res) => {
  await query('DELETE FROM cart_items WHERE user_id = $1 AND item_id = $2', [req.user.id, v.id(req.params.id)]);
  res.sendStatus(204);
});

// ---------- buying ----------
// A location is optional. Anything that is not a real point on the map is refused.
function place(value) {
  if (value === undefined || value === null) return null;
  const { lat, lon } = value;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) throw new v.HttpError(400, 'That location is not valid');
  return { lat, lon };
}
shop.post('/api/orders', client, limit('order', 10, 600), async (req, res) => {
  if (!paymentsConfigured()) throw new v.HttpError(503, 'Payments are not set up yet');
  if (config.requireVerifiedEmail && !req.user.email_verified_at) throw new v.HttpError(403, 'Confirm your email first');
  const input = {
    itemId: v.id(req.body.itemId), phone: v.phone(req.body.phone),
    expected: req.body.expected ? v.int(req.body.expected, 'Price', 1, 250000) : null, // the price the customer saw
    delivery: v.str(req.body.delivery, 'Delivery details', { max: 300, multiline: true }), // required for physical items
    location: place(req.body.location),
    quantity: req.body.quantity === undefined ? 1 : v.int(req.body.quantity, 'Quantity', 1, config.repeat.maxQuantity),
    confirmRepeat: req.body.confirmRepeat === true,
  };
  // Nobody can flood one phone with PIN prompts, even using many accounts.
  await hit(`stk-phone:${input.phone}`, 5, 3600);
  await hit(`stk-ip:${req.ip}`, 30, 3600);
  const order = await createOrder(req.user, input);
  res.status(201).json(order);
});

// Pay for several cart items with one M-Pesa prompt.
shop.post('/api/orders/batch', client, limit('order', 10, 600), async (req, res) => {
  if (!paymentsConfigured()) throw new v.HttpError(503, 'Payments are not set up yet');
  if (config.requireVerifiedEmail && !req.user.email_verified_at) throw new v.HttpError(403, 'Confirm your email first');
  if (!Array.isArray(req.body.itemIds) || req.body.itemIds.length < 1 || req.body.itemIds.length > 20) throw new v.HttpError(400, 'Choose between 1 and 20 items');
  const itemIds = req.body.itemIds.map((n) => v.id(n));
  if (new Set(itemIds).size !== itemIds.length) throw new v.HttpError(400, 'Each item can only be chosen once');
  const input = {
    itemIds, phone: v.phone(req.body.phone),
    expected: req.body.expected ? v.int(req.body.expected, 'Total', 1, 5000000) : null, // the total the customer saw
    delivery: v.str(req.body.delivery, 'Delivery details', { max: 300, multiline: true }),
    location: place(req.body.location),
    quantities: {}, confirmRepeat: req.body.confirmRepeat === true,
  };
  const wanted = req.body.quantities && typeof req.body.quantities === 'object' ? req.body.quantities : {};
  for (const id of itemIds) input.quantities[id] = wanted[id] === undefined ? 1 : v.int(wanted[id], 'Quantity', 1, config.repeat.maxQuantity);
  if (Object.values(input.quantities).reduce((a, b) => a + b, 0) > 30) throw new v.HttpError(400, 'You can buy at most 30 things at once');
  await hit(`stk-phone:${input.phone}`, 5, 3600);
  await hit(`stk-ip:${req.ip}`, 30, 3600);
  const order = await createBatch(req.user, input);
  res.status(201).json(order);
});

// The receipt of a payment made for several items is kept on the first order of the group; every order shows it.
const ORDER_FIELDS = `o.ref, o.status, o.amount_kes AS amount, coalesce(o.receipt, (SELECT l.receipt FROM orders l WHERE l.batch_ref = o.batch_ref AND l.receipt IS NOT NULL LIMIT 1)) AS receipt, o.created_at AS "createdAt", o.fulfilled_at AS "fulfilledAt", i.id AS "itemId", i.title, o.delivery_mode AS mode, o.delivery, o.lat, o.lon, o.dispatch,
  CASE WHEN o.status = 'pending' THEN coalesce(o.pay_url, (SELECT l.pay_url FROM orders l WHERE l.batch_ref = o.batch_ref AND l.pay_url IS NOT NULL LIMIT 1)) END AS "payUrl"`;
shop.get('/api/orders', client, async (req, res) => {
  res.json(await many(`SELECT ${ORDER_FIELDS} FROM orders o JOIN items i ON i.id = o.item_id WHERE o.user_id = $1 ORDER BY o.id DESC LIMIT 50`, [req.user.id]));
});
shop.get('/api/orders/:ref', client, async (req, res) => {
  if (req.query.group) { // everything that was paid with the same M-Pesa prompt
    const rows = await many(`SELECT ${ORDER_FIELDS}, o.id FROM orders o JOIN items i ON i.id = o.item_id
      WHERE o.user_id = $2 AND o.batch_ref = (SELECT batch_ref FROM orders WHERE ref = $1 AND user_id = $2) ORDER BY o.id`, [String(req.params.ref), req.user.id]);
    if (!rows.length) throw new v.HttpError(404, 'Order not found');
    const has = (s) => rows.some((r) => r.status === s);
    const every = (s) => rows.every((r) => r.status === s);
    const status = every('paid') ? 'paid' : has('pending') ? 'pending' : every('failed') ? 'failed' : has('review') ? 'review' : has('refund_due') ? 'refund_due' : every('refunded') ? 'refunded' : 'paid';
    return res.json({ ref: rows[0].ref, status, amount: rows.reduce((n, r) => n + r.amount, 0), receipt: rows.find((r) => r.receipt)?.receipt || null,
      createdAt: rows[0].createdAt, delivery: rows.find((r) => r.delivery)?.delivery || '', lat: rows.find((r) => r.lat !== null)?.lat ?? null, lon: rows.find((r) => r.lon !== null)?.lon ?? null,
      mode: rows.every((r) => r.mode === 'online') ? 'online' : 'physical', items: rows.map(({ id, ...r }) => r) });
  }
  // "AND o.user_id = $2" is what stops one customer reading another's order.
  const order = await one(`SELECT ${ORDER_FIELDS} FROM orders o JOIN items i ON i.id = o.item_id WHERE o.ref = $1 AND o.user_id = $2`, [String(req.params.ref), req.user.id]);
  if (!order) throw new v.HttpError(404, 'Order not found');
  res.json(order);
});

// ---------- chat ----------
const messageFields = `m.id, m.from_staff AS "fromStaff", m.body, m.created_at AS "createdAt", m.item_id AS "itemId", i.title AS "itemTitle", m.sender_id AS "senderId", u.name AS "senderName"`;
export async function threadMessages(clientId, after) {
  const rows = await many(
    `SELECT ${messageFields} FROM messages m LEFT JOIN items i ON i.id = m.item_id LEFT JOIN users u ON u.id = m.sender_id
      WHERE m.client_id = $1 AND m.id > $2 ORDER BY m.id DESC LIMIT 100`, [clientId, after]);
  return rows.reverse();
}
export const afterParam = (q) => (q ? v.id(q) : 0);

shop.get('/api/chat', client, async (req, res) => {
  const messages = await threadMessages(req.user.id, afterParam(req.query.after));
  if (messages.length) await query('UPDATE threads SET client_read_id = greatest(client_read_id, $2) WHERE client_id = $1', [req.user.id, messages.at(-1).id]);
  res.json(messages);
});
shop.get('/api/chat/unread', client, async (req, res) => {
  const row = await one(`SELECT count(*)::int AS n FROM messages m JOIN threads t USING (client_id) WHERE m.client_id = $1 AND m.from_staff AND m.id > t.client_read_id`, [req.user.id]);
  res.json({ unread: row.n });
});
shop.post('/api/chat', client, limit('chat', 20, 60), async (req, res) => {
  if (config.requireVerifiedEmail && !req.user.email_verified_at) throw new v.HttpError(403, 'Confirm your email first');
  const body = v.str(req.body.body, 'Message', { min: 1, max: 2000, multiline: true });
  let itemId = req.body.itemId ? v.id(req.body.itemId) : null;
  if (itemId && !(await one('SELECT 1 FROM items i WHERE id = $1 AND status <> \'draft\'', [itemId]))) itemId = null;
  await tx((db) => postMessage(db, { clientId: req.user.id, senderId: req.user.id, fromStaff: false, body, itemId }));
  res.sendStatus(201);
});
shop.get('/api/events', client, (req, res) => openStream(req, res));

// ---------- Safaricom calls this ----------
export const mpesaCallback = Router();
mpesaCallback.post('/api/pay/callback/:secret/:ref', floodGuard(300), async (req, res) => {
  const { callbackSecret } = config.mpesa;
  if (!callbackSecret || !safeEqual(req.params.secret, callbackSecret)) return res.sendStatus(404);
  await handleCallback(String(req.params.ref), req.body);
  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

// ---------- Paystack calls this ----------
export const paystackRoutes = Router();
paystackRoutes.post('/api/pay/paystack/webhook', floodGuard(300), async (req, res) => {
  if (!paystackOn() || !webhookValid(req.rawBody, req.headers)) return res.sendStatus(401);
  await handlePaystackEvent(req.body);
  res.sendStatus(200);
});
// After paying, Paystack sends the customer's browser here. Nothing is trusted from it: it only forwards to the order page,
// which shows what the server itself knows. The reference must look like one of ours.
paystackRoutes.get('/api/pay/return', floodGuard(300), async (req, res) => {
  const ref = String(req.query.reference || req.query.trxref || '');
  const order = /^A2A[A-Z0-9]{1,12}$/.test(ref) ? await one('SELECT batch_ref FROM orders WHERE ref = $1', [ref]) : null;
  res.redirect(302, order ? `/#/order/${ref}${order.batch_ref ? '/all' : ''}` : '/#/orders');
});
