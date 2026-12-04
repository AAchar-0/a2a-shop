// Deliveries: who prepares an order, who carries it, the handover code, notifications and live tracking.
import { query, one, many, tx } from './db.js';
import { hmac, randomToken, safeEqual } from './security/crypto.js';
import { publish } from './events.js';
import { sendMail } from './mailer.js';
import { config } from './config.js';

export const MAX_JOBS = 5;              // orders one deliverer may carry at once
export const MAX_CODE_TRIES = 5;
const LOCATION_FRESH = "interval '2 minutes'"; // a deliverer's location counts as "on" for this long

// "Two names": the first two words of a name ("Jane Wanjiru Kamau" -> "Jane Wanjiru").
export const twoNames = (name) => String(name || '').trim().split(/\s+/).slice(0, 2).join(' ') || 'your deliverer';

// The handover code is worked out from a secret and a per-order value, so it is never stored.
export const codeFor = (order) => {
  const n = parseInt(Buffer.from(hmac(`handover:${order.id}:${order.code_nonce}`), 'base64url').subarray(0, 4).toString('hex'), 16);
  return String(n % 1_000_000).padStart(6, '0');
};

// The delivery code the customer gives the deliverer once they have seen their order. Also never stored.
export const deliveryCodeFor = (order) => {
  const n = parseInt(Buffer.from(hmac(`delivery:${order.id}:${order.deliver_nonce}`), 'base64url').subarray(0, 4).toString('hex'), 16);
  return String(n % 1_000_000).padStart(6, '0');
};

export async function notify(db, userId, title, body = '', link = '') {
  await db.query('INSERT INTO notifications (user_id, title, body, link) VALUES ($1,$2,$3,$4)', [userId, title, body, link]);
  await publish({ type: 'notify', clientId: userId }, db);
}

// A paid, physical order goes to the admin of its sector with the fewest open orders (online admins first).
export async function assignHandler(db, orderId) {
  const { rows: [o] } = await db.query(
    `SELECT o.id, o.ref, o.handler_id, i.category_id, i.title FROM orders o JOIN items i ON i.id = o.item_id WHERE o.id = $1 FOR UPDATE OF o`, [orderId]);
  if (!o || o.handler_id) return null;
  const { rows: [h] } = await db.query(
    `SELECT u.id FROM users u
      WHERE u.kind = 'staff' AND u.role = 'admin' AND u.status = 'active' AND NOT u.view_only
        AND (cardinality(u.roles) = 0 OR 'delivery' = ANY(u.roles))
        AND (cardinality(u.sectors) = 0 OR $1 = ANY(u.sectors))
        AND u.seen_at > now() - interval '60 seconds'
      ORDER BY (SELECT count(*) FROM orders x WHERE x.handler_id = u.id AND x.dispatch IN ('new','ready','assigned')), u.id LIMIT 1`, [o.category_id]);
  if (!h) return null;
  await db.query('UPDATE orders SET handler_id = $2 WHERE id = $1', [o.id, h.id]);
  await notify(db, h.id, 'New order to prepare', `${o.title} (${o.ref}). Open Orders and mark it ready when it is packed.`, '#/orders');
  return h.id;
}
export const enterDispatch = async (db, orderId) => {
  await db.query(`UPDATE orders SET dispatch = 'new' WHERE id = $1 AND delivery_mode = 'physical' AND dispatch = 'none'`, [orderId]);
  await assignHandler(db, orderId);
};
// Orders still waiting for an admin (nobody was online) are handed out whenever an admin shows up.
export async function assignWaiting() {
  const rows = await many(`SELECT id FROM orders WHERE dispatch = 'new' AND handler_id IS NULL ORDER BY id LIMIT 50`);
  for (const r of rows) await tx((db) => assignHandler(db, r.id));
}

export const onDuty = (u) => Boolean(u?.located_at) && Date.now() - new Date(u.located_at).getTime() < 120_000;

// The admin has packed the order: free deliverers are told.
export async function markReady(db, order, actor) {
  const done = await db.query(`UPDATE orders SET dispatch = 'ready', ready_at = now() WHERE id = $1 AND dispatch = 'new' AND status = 'paid' AND (handler_id = $2 OR $3) RETURNING ref`, [order.id, actor.id, actor.role === 'owner']);
  if (!done.rowCount) return false;
  const { rows: free } = await db.query(
    `SELECT u.id FROM users u WHERE u.status = 'active' AND 'deliverer' = ANY(u.roles) AND u.located_at > now() - ${LOCATION_FRESH}
        AND (SELECT count(*) FROM orders x WHERE x.deliverer_id = u.id AND x.dispatch IN ('assigned','out')) < ${MAX_JOBS}`);
  const { rows: [h] } = await db.query('SELECT name FROM users WHERE id = $1', [order.handler_id ?? actor.id]);
  for (const f of free) await notify(db, f.id, 'An order is ready for pickup', `Ready with ${twoNames(h?.name)}. Open Deliveries to take it.`, '#/deliveries');
  return true;
}

// A deliverer takes a ready order. They must have their live location on first.
export async function claim(userId, orderId) {
  return tx(async (db) => {
    const { rows: [me] } = await db.query('SELECT id, name, located_at FROM users WHERE id = $1 FOR UPDATE', [userId]);
    if (!onDuty(me)) return { error: 'Turn on your live location first.' };
    const { rows: [{ n }] } = await db.query(`SELECT count(*)::int AS n FROM orders WHERE deliverer_id = $1 AND dispatch IN ('assigned','out')`, [userId]);
    if (n >= MAX_JOBS) return { error: `You are already carrying ${MAX_JOBS} orders.` };
    const { rows: [o] } = await db.query(
      `UPDATE orders SET deliverer_id = $2, dispatch = 'assigned', assigned_at = now(), code_nonce = $3, code_tries = 0
        WHERE id = $1 AND dispatch = 'ready' AND status = 'paid' AND deliverer_id IS NULL RETURNING id, ref, user_id, handler_id, item_id`, [orderId, userId, randomToken(12)]);
    if (!o) return { error: 'Someone else took this order.' };
    const { rows: [h] } = await db.query('SELECT name FROM users WHERE id = $1', [o.handler_id]);
    const { rows: [i] } = await db.query('SELECT title FROM items WHERE id = $1', [o.item_id]);
    await notify(db, o.user_id, 'Your order has been assigned', `"${i.title}" has been assigned to ${twoNames(h?.name)}. You will be notified once it leaves the store. You can chat with the shop here.`, '#/chat');
    if (o.handler_id) await notify(db, o.handler_id, 'A deliverer is coming', `${twoNames(me.name)} took ${o.ref}. They will give you a code. Enter it to hand the order over.`, '#/orders');
    return { ok: true };
  });
}

// The admin types the code the deliverer gave them. Only then does the order leave and the customer can track it.
export async function handover(actor, orderId, code) {
  const result = await tx(async (db) => {
    const { rows: [o] } = await db.query(
      `SELECT o.*, i.title, u.email, d.name AS deliverer FROM orders o JOIN items i ON i.id = o.item_id JOIN users u ON u.id = o.user_id LEFT JOIN users d ON d.id = o.deliverer_id
        WHERE o.id = $1 FOR UPDATE OF o`, [orderId]);
    if (!o || o.dispatch !== 'assigned' || o.status !== 'paid') return { error: 'This order is not waiting for a handover.' };
    if (o.handler_id !== actor.id && actor.role !== 'owner') return { error: 'This order belongs to another admin.' };
    if (o.code_tries >= MAX_CODE_TRIES) return { error: 'Too many wrong codes. Ask the main admin.', locked: true };
    if (!safeEqual(String(code || '').trim(), codeFor(o))) {
      await db.query('UPDATE orders SET code_tries = code_tries + 1 WHERE id = $1', [o.id]);
      return { error: 'Wrong code, try again', wrong: true };
    }
    await db.query(`UPDATE orders SET dispatch = 'out', left_at = now() WHERE id = $1`, [o.id]);
    await notify(db, o.user_id, 'Your order has left the store', `"${o.title}" (order ${o.ref}) is on its way with ${twoNames(o.deliverer)}. Open the app to track your order.`, `#/track/${o.ref}`);
    await notify(db, o.deliverer_id, 'Handover done', `You are carrying ${o.ref}. Mark it delivered when it arrives.`, '#/deliveries');
    return { ok: true, email: o.email, deliverer: o.deliverer, ref: o.ref };
  });
  if (result.ok) {
    // The email says very little on purpose: the details stay in the app.
    await sendMail(result.email, 'Your A2A Shop order has left the store',
      `Your order has left the store. Your deliverer is ${twoNames(result.deliverer)}.\nTrack your order in the app: ${config.publicUrl}/#/track/${result.ref}`).catch(() => {});
  }
  return result;
}

// The deliverer is at the door: the customer gets a code (in the app and by email) to give once they have seen their order.
export async function arrive(userId, orderId) {
  const result = await tx(async (db) => {
    const { rows: [o] } = await db.query(
      `SELECT o.*, i.title, u.email FROM orders o JOIN items i ON i.id = o.item_id JOIN users u ON u.id = o.user_id
        WHERE o.id = $1 AND o.deliverer_id = $2 AND o.dispatch = 'out' FOR UPDATE OF o`, [orderId, userId]);
    if (!o) return null;
    if (!o.deliver_nonce) {
      o.deliver_nonce = randomToken(12);
      await db.query('UPDATE orders SET deliver_nonce = $2, deliver_tries = 0, arrived_at = now() WHERE id = $1', [o.id, o.deliver_nonce]);
    }
    await notify(db, o.user_id, 'Your deliverer has arrived', 'Your delivery code is ready. Open the order to see it. Only give it to the rider once you have seen your order.', `#/track/${o.ref}`);
    return { email: o.email, code: deliveryCodeFor(o), title: o.title, ref: o.ref };
  });
  if (result) {
    await sendMail(result.email, 'Your A2A Shop delivery code',
      `Your deliverer has arrived with "${result.title}".\nYour delivery code is ${result.code}\nOnly give this code to the rider once you have seen your order. Never share it before.\nIt is also in the app: ${config.publicUrl}/#/track/${result.ref}`).catch(() => {});
  }
  return result;
}

// The deliverer types the customer's code. A right code marks the order delivered; five wrong ones lock it.
export async function delivered(userId, orderId, code) {
  return tx(async (db) => {
    const { rows: [o] } = await db.query(
      `SELECT o.*, i.title FROM orders o JOIN items i ON i.id = o.item_id WHERE o.id = $1 AND o.deliverer_id = $2 AND o.dispatch = 'out' FOR UPDATE OF o`, [orderId, userId]);
    if (!o) return { error: 'This order is not out with you.', status: 409 };
    if (!o.deliver_nonce) return { error: 'Tap "I have arrived" first. The customer then gets a code.', status: 409 };
    if (o.deliver_tries >= MAX_CODE_TRIES) return { error: 'Too many wrong codes. Ask the main admin.', status: 423 };
    if (!safeEqual(String(code || '').trim(), deliveryCodeFor(o))) {
      await db.query('UPDATE orders SET deliver_tries = deliver_tries + 1 WHERE id = $1', [o.id]);
      return { error: 'Wrong code, try again', status: 409, wrong: true };
    }
    await db.query(`UPDATE orders SET dispatch = 'delivered', delivered_at = now(), fulfilled_at = coalesce(fulfilled_at, now()) WHERE id = $1`, [o.id]);
    await notify(db, o.user_id, 'Delivered', `"${o.title}" (${o.ref}) was delivered. Thank you for shopping with A2A Shop. You can now rate it.`, '#/orders');
    return { ok: true };
  });
}

export const setLocation = (userId, lat, lon) => query('UPDATE users SET lat = $2, lon = $3, located_at = now() WHERE id = $1', [userId, lat, lon]);
export const clearLocation = (userId) => query('UPDATE users SET located_at = NULL WHERE id = $1', [userId]);
