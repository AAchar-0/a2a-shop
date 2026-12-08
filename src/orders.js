// The order life cycle. All changes happen inside database transactions with row locks,
// so two buyers can never both get the last item, and a repeated callback cannot sell it twice.
import { query, one, many, tx } from './db.js';
import { config } from './config.js';
import { HttpError } from './security/validate.js';
import { randomToken } from './security/crypto.js';
import { stkPush, stkQuery } from './mpesa.js';
import { paystackOn, initialize as psInit, verify as psVerify } from './paystack.js';
import { publish } from './events.js';
import { giveTurn } from './turns.js';
import { enterDispatch } from './delivery.js';
import { priceItems, SALE_SQL } from './offers.js';
import { ensureInStock } from './inventory.js';

export const VISIBLE = (a = 'i') => `${a}.status = 'published' AND (${a}.sold_out_at IS NULL OR ${a}.sold_out_at > now() - make_interval(days => ${Number(config.soldOutDays)}))`;

const newRef = () => `A2A${randomToken(9).replace(/[-_]/g, '').toUpperCase().slice(0, 9)}`;

export async function postMessage(db, { clientId, senderId = null, fromStaff, body, itemId = null }) {
  // The thread row is locked first, so message numbers within one chat are always in order.
  await db.query('INSERT INTO threads (client_id) VALUES ($1) ON CONFLICT DO NOTHING', [clientId]);
  await db.query('SELECT 1 FROM threads WHERE client_id = $1 FOR UPDATE', [clientId]);
  const { rows } = await db.query(
    `INSERT INTO messages (client_id, sender_id, from_staff, item_id, body) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [clientId, senderId, fromStaff, itemId, body]);
  // Only an admin's own message answers a chat. Automatic shop messages promise a follow-up, so they wait too.
  const waiting = !(fromStaff && senderId);
  await db.query(`UPDATE threads SET last_id = $2, needs_reply = $3::boolean,
      waiting_since = CASE WHEN $3::boolean THEN coalesce(waiting_since, now()) END WHERE client_id = $1`, [clientId, rows[0].id, waiting]);
  if (waiting) await giveTurn(db, clientId);
  else await db.query('UPDATE staff_notes SET read_at = now() WHERE client_id = $1 AND to_user = $2 AND read_at IS NULL', [clientId, senderId]);
  await publish({ type: 'message', clientId }, db);
  return rows[0].id;
}

// Buying the same product again: right after a paid purchase it is refused (probably a double click or a mistake); later, until
// config.repeat.warnHours have passed, the customer must confirm it. An unpaid order never counts, and nothing is ever blocked for good.
async function checkRepeat(userId, itemIds, confirmed) {
  const { blockMinutes, warnHours } = config.repeat;
  if (!warnHours) return;
  const rows = (await query(
    `SELECT i.title, extract(epoch FROM now() - max(o.paid_at))::int AS secs FROM orders o JOIN items i ON i.id = o.item_id
      WHERE o.user_id = $1 AND o.item_id = ANY($2::bigint[]) AND o.status = 'paid' AND o.paid_at > now() - make_interval(hours => $3)
      GROUP BY i.id, i.title ORDER BY max(o.paid_at) DESC`, [userId, itemIds, warnHours])).rows;
  if (!rows.length) return;
  const youngest = Math.min(...rows.map((r) => r.secs));
  const names = rows.map((r) => `"${r.title}"`).join(', ');
  if (youngest < blockMinutes * 60) {
    const wait = Math.ceil((blockMinutes * 60 - youngest) / 60);
    throw new HttpError(409, `You just bought ${names}. To stop accidental double purchases, please wait ${wait} more minute${wait === 1 ? '' : 's'} before buying it again.`, { code: 'repeat_wait', wait });
  }
  if (!confirmed) throw new HttpError(409, `You bought ${names} ${Math.max(1, Math.round(youngest / 60))} minutes ago.`, { code: 'repeat', minutes: Math.max(1, Math.round(youngest / 60)), titles: rows.map((r) => r.title) });
}

export async function createOrder(user, { itemId, phone, delivery, location, expected, quantity = 1, confirmRepeat = false }) {
  if (quantity > 1) return createBatch(user, { itemIds: [itemId], quantities: { [itemId]: quantity }, phone, delivery, location, expected, confirmRepeat });
  await checkRepeat(user.id, [itemId], confirmRepeat);
  await ensureInStock([itemId]); // the inventory must confirm the stock before anything is reserved or charged
  // 1) Reserve one unit.
  const order = await tx(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(727002, $1)', [user.id % 2147483647]);
    const { rows: [item] } = await db.query(`SELECT id, category_id, price_kes, ${SALE_SQL}, stock, reserved, delivery_mode FROM items i WHERE id = $1 AND ${VISIBLE()} FOR UPDATE`, [itemId]);
    if (!item) throw new HttpError(404, 'This item is no longer available');
    // Dollar and pound prices move with the exchange rate: never charge a different amount from the one shown.
    const deal = (await priceItems(db, user.id, [item])).get(Number(item.id)); // the customer's offer, if they have one
    if (expected && expected !== deal.price) throw new HttpError(409, 'The price has changed. Reload the page to see the new price.');
    // Online items are sent to the customer, so no delivery details or location are kept.
    const online = item.delivery_mode === 'online';
    if (!online && delivery.length < 3) throw new HttpError(400, 'Delivery details are required');
    const where = online ? null : location;
    if (item.stock - item.reserved < 1) throw new HttpError(409, item.stock === 0 ? 'Sorry, this item is out of stock' : 'Someone is paying for this item right now. Try again in a few minutes.');
    const { rows: [mine] } = await db.query(`SELECT count(DISTINCT coalesce(batch_ref, id::text))::int AS n, count(*) FILTER (WHERE item_id = $2)::int AS same FROM orders WHERE user_id = $1 AND status = 'pending'`, [user.id, itemId]);
    if (mine.same > 0 || mine.n >= 2) throw new HttpError(409, 'Finish the payment prompt already on your phone first');
    await db.query('UPDATE items SET reserved = reserved + 1 WHERE id = $1', [item.id]);
    const { rows: [o] } = await db.query(
      `INSERT INTO orders (ref, user_id, item_id, amount_kes, phone, delivery, status, delivery_mode, lat, lon, offer_id, list_kes) VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9,$10,$11) RETURNING *`,
      [newRef(), user.id, item.id, deal.price, phone, online ? '' : delivery, item.delivery_mode, where?.lat ?? null, where?.lon ?? null, deal.offerId, item.price_kes]); // the price always comes from the database
    return o;
  });
  // 2) Ask the payment company to take the payment (outside the transaction: never hold locks while waiting on a network).
  const payUrl = await beginPayment(user, order, order.amount_kes, phone);
  return { ...(await one('SELECT ref, status, amount_kes FROM orders WHERE id = $1', [order.id])), payUrl };
}

// Starts the payment of an order (or of the first order of a group). Paystack: returns the address of its payment page.
// M-Pesa direct: the PIN prompt appears on the phone and nothing is returned. An unknown outcome keeps the reservation,
// and the checker settles it later.
const PS = 'ps:';
async function beginPayment(user, lead, total, phone) {
  try {
    if (paystackOn()) {
      // The reference is saved first, so even if Paystack's answer is lost the order can still be checked.
      await query('UPDATE orders SET checkout_id = $2, checked_at = now() WHERE id = $1', [lead.id, PS + lead.ref]);
      const url = await psInit({ email: user.email, amountKes: total, ref: lead.ref });
      await query('UPDATE orders SET pay_url = $2 WHERE id = $1', [lead.id, url]);
      return url;
    }
    const checkoutId = await stkPush({ amount: total, phone, ref: lead.ref });
    await query('UPDATE orders SET checkout_id = $2, checked_at = now() WHERE id = $1', [lead.id, checkoutId]);
  } catch (e) {
    console.error(`order ${lead.ref}: ${e.message}`);
    if (e.definite) {
      await closeOrder(lead.id, 'failed', 'The payment request could not be sent');
      throw new HttpError(502, paystackOn() ? 'The payment page could not be opened. Please try again.' : 'M-Pesa did not accept the request. Check the number and try again.');
    }
  }
  return null;
}

// Asks whoever holds the money whether an order was paid. For Paystack the amount and currency must also match what we charged.
async function ask(checkoutId) {
  if (!checkoutId.startsWith(PS)) return stkQuery(checkoutId);
  const ref = checkoutId.slice(PS.length);
  const r = await psVerify(ref);
  if (r.state !== 'success') return r;
  const o = await one('SELECT amount_kes, batch_ref FROM orders WHERE ref = $1', [ref]);
  const total = o?.batch_ref ? (await one('SELECT sum(amount_kes)::int AS n FROM orders WHERE batch_ref = $1', [o.batch_ref])).n : o?.amount_kes;
  if (!o || r.currency !== 'KES' || r.amountKes !== total) return { state: 'mismatch', receipt: r.receipt };
  return r;
}

// Several items from the cart paid with ONE M-Pesa prompt. Each item still becomes its own order (so delivery,
// refunds and stock work exactly as before); the orders share a "batch_ref". The first order of the group carries
// the M-Pesa payment (its ref is the one Safaricom calls back, and it holds the receipt), and the group is always
// settled, closed or sent for review together.
export async function createBatch(user, { itemIds, phone, delivery, location, expected, quantities = {}, confirmRepeat = false }) {
  const qty = (id) => Math.min(config.repeat.maxQuantity, Math.max(1, Number(quantities[id]) || 1));
  await checkRepeat(user.id, [...new Set(itemIds)], confirmRepeat);
  await ensureInStock([...new Set(itemIds)], Object.fromEntries(itemIds.map((id) => [id, qty(id)])));
  const orders = await tx(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(727002, $1)', [user.id % 2147483647]);
    const ids = [...new Set(itemIds)].sort((a, b) => a - b); // a fixed order prevents deadlocks
    const items = [];
    for (const id of ids) {
      const { rows: [item] } = await db.query(`SELECT id, category_id, title, price_kes, ${SALE_SQL}, stock, reserved, delivery_mode FROM items i WHERE id = $1 AND ${VISIBLE()} FOR UPDATE`, [id]);
      if (!item) throw new HttpError(404, 'One of these items is no longer available. Reload your cart.');
      const left = item.stock - item.reserved;
      if (left < qty(id)) throw new HttpError(409, item.stock === 0 ? `Sorry, "${item.title}" is out of stock` : left < 1 ? `Someone is paying for "${item.title}" right now. Try again in a few minutes.` : `Only ${left} of "${item.title}" left`);
      items.push(item);
    }
    // One order per unit. A unit gets its own number (item id x 100 + its place) so each one is priced on its own; an offer only
    // covers as many orders as the main admin set, so past that number the normal price applies.
    const units = items.flatMap((item) => Array.from({ length: qty(item.id) }, (_, k) => ({ ...item, unit: Number(item.id) * 100 + k })));
    const deals = await priceItems(db, user.id, units.map((u) => ({ ...u, id: u.unit })));
    const total = units.reduce((sum, u) => sum + deals.get(u.unit).price, 0);
    if (expected && expected !== total) throw new HttpError(409, 'The total has changed. Reload your cart to see the new total.');
    if (items.some((i) => i.delivery_mode !== 'online') && delivery.length < 3) throw new HttpError(400, 'Delivery details are required');
    const { rows: [mine] } = await db.query(`SELECT count(DISTINCT coalesce(batch_ref, id::text))::int AS n, count(*) FILTER (WHERE item_id = ANY($2::bigint[]))::int AS same FROM orders WHERE user_id = $1 AND status = 'pending'`, [user.id, ids]);
    if (mine.same > 0 || mine.n >= 2) throw new HttpError(409, 'Finish the payment prompt already on your phone first');
    const batchRef = newRef();
    const made = [];
    for (const item of items) await db.query('UPDATE items SET reserved = reserved + $2 WHERE id = $1', [item.id, qty(item.id)]);
    for (const item of units) {
      const online = item.delivery_mode === 'online';
      const { rows: [o] } = await db.query(
        `INSERT INTO orders (ref, user_id, item_id, amount_kes, phone, delivery, status, delivery_mode, lat, lon, batch_ref, offer_id, list_kes) VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9,$10,$11,$12) RETURNING *`,
        [newRef(), user.id, item.id, deals.get(item.unit).price, phone, online ? '' : delivery, item.delivery_mode, online ? null : (location?.lat ?? null), online ? null : (location?.lon ?? null), batchRef, deals.get(item.unit).offerId, item.price_kes]); // prices always come from the database
      made.push(o);
    }
    return { lead: made[0], total };
  });
  const payUrl = await beginPayment(user, orders.lead, orders.total, phone);
  return one('SELECT ref, status FROM orders WHERE id = $1', [orders.lead.id]).then((o) => ({ ...o, amount_kes: orders.total, payUrl }));
}

// Every order paid together with this one (just itself when it was paid alone), in a fixed order.
const groupIds = async (db, orderId) => (await db.query(
  `SELECT o.id FROM orders o WHERE o.id = $1 OR (o.batch_ref IS NOT NULL AND o.batch_ref = (SELECT batch_ref FROM orders WHERE id = $1)) ORDER BY o.item_id, o.id`, [orderId])).rows.map((r) => r.id);

async function releaseHold(db, order) {
  if (!order.holds_stock) return;
  await db.query('UPDATE items SET reserved = reserved - 1 WHERE id = $1', [order.item_id]);
  await db.query('UPDATE orders SET holds_stock = false WHERE id = $1', [order.id]);
}
const lockOrder = async (db, orderId) => {
  // Always lock the item first, then the order: a fixed order prevents deadlocks.
  const { rows: [o] } = await db.query('SELECT item_id FROM orders WHERE id = $1', [orderId]);
  if (!o) return null;
  await db.query('SELECT 1 FROM items WHERE id = $1 FOR UPDATE', [o.item_id]);
  return (await db.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
};

export function closeOrder(orderId, status, note, from = ['pending']) {
  return tx(async (db) => {
    let changed = false;
    for (const id of await groupIds(db, orderId)) {
      const order = await lockOrder(db, id);
      if (!order || !from.includes(order.status)) continue;
      await releaseHold(db, order);
      await db.query('UPDATE orders SET status = $2, note = $3 WHERE id = $1', [order.id, status, note]);
      changed = true;
    }
    return changed;
  });
}

// The only road to "paid". It is reached only after Safaricom itself confirms the payment.
export function settlePaid(orderId, receipt = null) {
  return tx(async (db) => {
    const ids = await groupIds(db, orderId);
    const lead = Math.min(...ids); // the order that carries the M-Pesa payment keeps the receipt
    for (const id of ids) await settleOne(db, id, id === lead ? receipt : null);
  });
}
async function settleOne(db, orderId, receipt) {
  const order = await lockOrder(db, orderId);
  if (!order) return;
  if (['paid', 'refund_due', 'refunded'].includes(order.status)) {
    if (receipt && !order.receipt) await db.query('UPDATE orders SET receipt = $2 WHERE id = $1', [order.id, receipt]);
    return;
  }
  const { rows: [item] } = await db.query('SELECT * FROM items WHERE id = $1', [order.item_id]);
  // A late payment (after we gave up) is honoured only if a unit is still free.
  if (!order.holds_stock && (item.stock - item.reserved < 1 || item.status !== 'published')) {
    await db.query(`UPDATE orders SET status = 'refund_due', receipt = $2, paid_at = now(), note = 'Paid late; item already gone' WHERE id = $1`, [order.id, receipt]);
    await postMessage(db, { clientId: order.user_id, fromStaff: true, itemId: item.id, body: `We received your payment for order ${order.ref}, but the item was already sold. An admin will arrange your refund here.` });
    return;
  }
  await db.query(
    `UPDATE items SET stock = stock - 1, reserved = reserved - $2, version = version + 1,
            sold_out_at = CASE WHEN stock - 1 = 0 THEN now() ELSE sold_out_at END WHERE id = $1`,
    [item.id, order.holds_stock ? 1 : 0]);
  await db.query(`UPDATE orders SET status = 'paid', holds_stock = false, receipt = coalesce($2, receipt), paid_at = now(), note = '' WHERE id = $1`, [order.id, receipt]);
  // An item linked to the inventory: queue the sale in the same step (so it can never be lost), to be sent by the inventory job.
  await db.query(`INSERT INTO inventory_outbox (reference, sku, quantity) SELECT $2, sku, 1 FROM items WHERE id = $1 AND sku IS NOT NULL ON CONFLICT (reference) DO NOTHING`, [item.id, `a2a-${order.ref}`]);
  await postMessage(db, { clientId: order.user_id, fromStaff: true, itemId: item.id, body: `Payment received for "${item.title}" (order ${order.ref}). ${order.delivery_mode === 'online' ? 'We will send it to you here in chat.' : 'We will arrange delivery with you here.'}` });
  await db.query('DELETE FROM cart_items WHERE user_id = $1 AND item_id = $2', [order.user_id, order.item_id]);
  if (order.delivery_mode === 'physical') await enterDispatch(db, order.id); // goes to the admin of its sector
}

// An admin refunds a PAID order: it becomes "refund due" and the money is then sent back by hand (by "I have refunded it").
// restock = the item is coming back to the shop: the shop's stock goes up by one and the inventory is told (an IN movement), unless
// the sale had not reached the inventory yet, in which case that sale is simply cancelled there. Nothing is restocked for an item
// that has left the shop. An order already on its way cannot be refunded until it is delivered or comes back.
export function refundOrder(orderId, { restock }) {
  return tx(async (db) => {
    const order = await lockOrder(db, orderId);
    if (!order || order.status !== 'paid') return false;
    if (order.dispatch === 'out') throw new HttpError(409, 'This order is on its way. Refund it after it is delivered or comes back.');
    const gone = order.dispatch === 'delivered' || order.fulfilled_at;
    if (restock && gone) throw new HttpError(409, 'This item was delivered, so it cannot be put back in stock. Use "Refund, do not restock".');
    await db.query(`UPDATE orders SET status = 'refund_due', note = $2, dispatch = CASE WHEN dispatch IN ('new','ready','assigned') THEN 'none' ELSE dispatch END WHERE id = $1`,
      [order.id, restock ? 'Refund started; item put back in stock' : 'Refund started; item not put back in stock']);
    if (restock) {
      await db.query(`UPDATE items SET stock = stock + 1, sold_out_at = NULL, version = version + 1 WHERE id = $1`, [order.item_id]);
      const sale = (await db.query(`SELECT id, done_at FROM inventory_outbox WHERE reference = $1`, [`a2a-${order.ref}`])).rows[0];
      if (sale && !sale.done_at) await db.query('DELETE FROM inventory_outbox WHERE id = $1', [sale.id]); // never sent: nothing to put back there
      else if (sale) await db.query(`INSERT INTO inventory_outbox (reference, sku, quantity, type) SELECT $2, sku, 1, 'IN' FROM items WHERE id = $1 AND sku IS NOT NULL ON CONFLICT (reference) DO NOTHING`, [order.item_id, `a2a-refund-${order.ref}`]);
    }
    await postMessage(db, { clientId: order.user_id, fromStaff: true, itemId: order.item_id, body: `We have started a refund for order ${order.ref}. We will message you here when the money has been sent back.` });
    return true;
  });
}

// The money has been sent back by hand: close the refund and tell the customer.
export function markRefunded(orderId) {
  return tx(async (db) => {
    const { rows: [o] } = await db.query(`UPDATE orders SET status = 'refunded' WHERE id = $1 AND status = 'refund_due' RETURNING ref, user_id, item_id`, [orderId]);
    if (!o) return false;
    await postMessage(db, { clientId: o.user_id, fromStaff: true, itemId: o.item_id, body: `Your refund for order ${o.ref} has been sent. It can take a little while to show in your account.` });
    return true;
  });
}

const toReview = (orderId, note) => query(`UPDATE orders SET status = 'review', note = $2 WHERE (id = $1 OR (batch_ref IS NOT NULL AND batch_ref = (SELECT batch_ref FROM orders WHERE id = $1))) AND status IN ('pending','failed')`, [orderId, note]);

// Callbacks are not signed by Safaricom, so one is treated as a hint and then verified by asking Safaricom.
export async function handleCallback(ref, body) {
  const cb = body?.Body?.stkCallback;
  if (!cb || typeof cb.CheckoutRequestID !== 'string') return;
  const order = await one('SELECT * FROM orders WHERE ref = $1', [ref]);
  if (!order || (order.checkout_id && order.checkout_id !== cb.CheckoutRequestID)) return;

  // If Safaricom's first answer to us was lost, we learn the payment's number from this callback.
  // It must be saved, or the order could never be checked again. (UNIQUE stops reuse on a second order.)
  if (!order.checkout_id) {
    const saved = await query('UPDATE orders SET checkout_id = $2 WHERE id = $1 AND checkout_id IS NULL AND NOT EXISTS (SELECT 1 FROM orders WHERE checkout_id = $2)', [order.id, cb.CheckoutRequestID]);
    if (!saved.rowCount) return;
    order.checkout_id = cb.CheckoutRequestID;
  }
  const check = await stkQuery(order.checkout_id);
  if (Number(cb.ResultCode) !== 0) {
    if (check.state === 'failed') await closeOrder(order.id, 'failed', String(cb.ResultDesc || 'Payment not completed').slice(0, 200));
    return; // otherwise the checker decides later
  }
  const meta = Object.fromEntries((cb.CallbackMetadata?.Item || []).map((i) => [i.Name, i.Value]));
  const receipt = /^[A-Z0-9]{8,15}$/.test(meta.MpesaReceiptNumber) ? meta.MpesaReceiptNumber : null;
  const total = order.batch_ref ? (await one('SELECT sum(amount_kes)::int AS n FROM orders WHERE batch_ref = $1', [order.batch_ref])).n : order.amount_kes;
  const amountOk = Number(meta.Amount) === total;
  if (check.state === 'success' && amountOk) return settlePaid(order.id, receipt);
  if (receipt) await query('UPDATE orders SET receipt = $2 WHERE id = $1 AND receipt IS NULL AND NOT EXISTS (SELECT 1 FROM orders WHERE receipt = $2)', [order.id, receipt]);
  if (check.state === 'unknown' && order.status === 'pending') return; // checker will ask again
  await toReview(order.id, `Check M-Pesa statement. Receipt ${receipt || 'none'}, amount ${amountOk ? 'matches' : 'differs'}, status check: ${check.state}`);
}

// Asks Safaricom about payments that never called back. "FOR UPDATE SKIP LOCKED" lets several servers share the work.
export async function reconcile({ minAgeSeconds = 30, giveUpMinutes = 15 } = {}) {
  const due = await many(
    `UPDATE orders SET checked_at = now() WHERE id IN (
       SELECT o2.id FROM orders o2 WHERE o2.status = 'pending' AND o2.checked_at <= now() - make_interval(secs => $1)
          AND (o2.batch_ref IS NULL OR o2.id = (SELECT min(x.id) FROM orders x WHERE x.batch_ref = o2.batch_ref))
       ORDER BY o2.checked_at LIMIT 10 FOR UPDATE SKIP LOCKED)
     RETURNING id, checkout_id, created_at <= now() - make_interval(mins => $2) AS old`, [minAgeSeconds, giveUpMinutes]);
  for (const o of due) {
    if (!o.checkout_id) {
      if (o.old) await toReview(o.id, 'M-Pesa never answered; check your statement before freeing the item');
      continue;
    }
    const r = await ask(o.checkout_id);
    if (r.state === 'success') await settlePaid(o.id, r.receipt ?? null);
    else if (r.state === 'failed') await closeOrder(o.id, 'failed', r.reason);
    else if (r.state === 'abandoned') { if (o.old) await closeOrder(o.id, 'failed', 'The payment was not completed'); }
    else if (r.state === 'mismatch') await toReview(o.id, `The amount paid differs from the order. Check your payment records. Receipt ${r.receipt}`);
    else if (o.old) await toReview(o.id, 'The payment company gave no clear answer; check your payment records');
  }
}

// For a "review" order where your statement shows money arrived but it cannot be confirmed automatically.
export function markRefundDue(orderId) {
  return tx(async (db) => {
    let changed = false;
    for (const id of await groupIds(db, orderId)) {
      const order = await lockOrder(db, id);
      if (order?.status !== 'review') continue;
      await releaseHold(db, order);
      await db.query(`UPDATE orders SET status = 'refund_due', note = 'Money received; refund the customer' WHERE id = $1`, [order.id]);
      changed = true;
    }
    return changed;
  });
}

export async function recheck(orderId) {
  const me = await one('SELECT * FROM orders WHERE id = $1', [orderId]);
  // In a group paid with one prompt, the first order carries the M-Pesa payment.
  const o = me?.batch_ref ? await one('SELECT * FROM orders WHERE batch_ref = $1 ORDER BY id LIMIT 1', [me.batch_ref]) : me;
  if (!o?.checkout_id || !['pending', 'review', 'failed'].includes(me.status)) throw new HttpError(409, 'Nothing to check for this order');
  const r = await ask(o.checkout_id);
  if (r.state === 'success') await settlePaid(o.id, r.receipt ?? null);
  else if (r.state === 'mismatch') await toReview(o.id, `The amount paid differs from the order. Check your payment records. Receipt ${r.receipt}`);
  return r.state;
}

// Paystack tells us a payment happened. The message is only a hint: the payment is asked about at Paystack again
// (with the amount checked) before anything is marked paid, so a forged message can never sell anything.
export async function handlePaystackEvent(event) {
  if (event?.event !== 'charge.success') return;
  const ref = String(event.data?.reference || '');
  if (!/^A2A[A-Z0-9]{1,12}$/.test(ref)) return;
  const order = await one('SELECT id, checkout_id FROM orders WHERE ref = $1', [ref]);
  if (!order || order.checkout_id !== PS + ref) return;
  const r = await ask(order.checkout_id);
  if (r.state === 'success') return settlePaid(order.id, r.receipt);
  if (r.state === 'mismatch') await toReview(order.id, `The amount paid differs from the order. Check your payment records. Receipt ${r.receipt}`);
}
