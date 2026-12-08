// Everything on the admin side. Each route states who may use it: "staff" or "owner".
import express, { Router } from 'express';
import { query, one, many, tx } from '../db.js';
import { staff, owner, audit, needs, can, checkRole, ROLES, GROUPS } from '../auth.js';
import { limit } from '../security/http.js';
import * as v from '../security/validate.js';
import { productImages } from '../images.js';
import { closeOrder, recheck, markRefundDue, refundOrder, markRefunded, postMessage } from '../orders.js';
import { openStream, publish } from '../events.js';
import { imageUrl, threadMessages, afterParam } from './shop.js';
import { getRates } from '../rates.js';
import { ONLINE_ADMIN, beat, shareOut, recordMissed } from '../turns.js';
import { performance } from '../performance.js';
import { assignWaiting } from '../delivery.js';

export const admin = Router();
const upload = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '8mb' });
const MAX_PHOTOS = 15;
const NO_PHOTO = 'Add at least one photo before publishing';
const changed = () => new v.HttpError(409, 'Another admin changed this just now. Reload and try again.');
const HELD = 'You cannot publish: you are on view only mode. Your changes are saved and can be published once the main admin gives you publishing mode.';
const PHOTOS_HELD = 'You are on view only mode. You can only change photos on items you created that are not published yet.';
// May this person change this item's photos? View only admins: only on their own unpublished items.
const mayEditPhotos = (user, item) => !user.view_only || (item.status === 'draft' && String(item.created_by) === String(user.id));

// ---------- categories ----------
admin.post('/api/admin/categories', owner, async (req, res) => {
  const name = v.str(req.body.name, 'Category name', { min: 2, max: 40 });
  const row = await one('INSERT INTO categories (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id', [name]);
  if (!row) throw new v.HttpError(409, 'That category already exists');
  await audit(req, 'category.created', name);
  res.status(201).json(row);
});
admin.delete('/api/admin/categories/:id', owner, async (req, res) => {
  const categoryId = v.id(req.params.id);
  const done = await query('DELETE FROM categories c WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM items WHERE category_id = c.id)', [categoryId]);
  if (!done.rowCount) throw new v.HttpError(409, 'Only an empty category can be deleted');
  await audit(req, 'category.deleted', categoryId);
  res.sendStatus(204);
});

// ---------- items ----------
function itemInput(b) {
  // The button needs both a link and its words. With no link there is no button, so any words are dropped.
  const actionUrl = v.link(b.actionUrl, 'Button link');
  const actionLabel = v.str(b.actionLabel, 'Button text', { max: 40 });
  if (actionUrl && !actionLabel) throw new v.HttpError(400, 'Add the button text, or clear the button link');
  return {
    categoryId: v.id(b.categoryId),
    title: v.str(b.title, 'Title', { min: 3, max: 100 }),
    description: v.str(b.description, 'Main description', { min: 10, max: 4000, multiline: true }), // compulsory
    keywords: v.str(b.keywords, 'Search words', { max: 200 }),
    stock: v.int(b.stock, 'Quantity', 0, 100000),
    status: ['draft', 'published'].includes(b.status) ? b.status : 'draft',
    actionUrl,
    actionLabel: actionUrl ? actionLabel : '',
    deliveryMode: b.deliveryMode === 'online' ? 'online' : 'physical',
  };
}
// The price can be given in shillings, US dollars or pounds. M-Pesa is always charged in shillings.
async function priceInput(b) {
  const currency = ['USD', 'GBP'].includes(b.currency) ? b.currency : 'KES';
  if (currency === 'KES') return { currency, amount: null, price: v.int(b.price, 'Price (KES)', 1, 250000) };
  const amount = Math.round(Number(b.price) * 100) / 100;
  if (!(amount > 0 && amount <= 100000)) throw new v.HttpError(400, 'Enter a price');
  const rate = (await getRates()).kes[currency];
  if (!rate) throw new v.HttpError(503, 'Exchange rates are not available right now. Try again shortly, or give the price in KES.');
  const price = Math.round(amount * rate);
  if (price < 1 || price > 250000) throw new v.HttpError(400, 'In shillings the price must be between KES 1 and KES 250,000 (the M-Pesa limit)');
  return { currency, amount, price };
}
const ensureCategory = async (categoryId) => {
  if (!(await one('SELECT 1 FROM categories WHERE id = $1', [categoryId]))) throw new v.HttpError(400, 'Choose a category');
};

admin.get('/api/admin/items', needs('items'), async (req, res) => {
  const before = req.query.before ? v.id(req.query.before) : Number.MAX_SAFE_INTEGER;
  const q = v.str(req.query.q, 'Search', { max: 80 });
  res.json(await many(
    `SELECT i.id, i.sku, i.title, i.price_kes AS price, i.price_currency AS currency, i.price_amount::float AS amount, i.stock, i.reserved, i.status, i.hide_rating AS "hideRating",
            (SELECT round(avg(rating), 1)::float FROM reviews WHERE item_id = i.id) AS rating, (SELECT count(*)::int FROM reviews WHERE item_id = i.id) AS ratings, c.name AS category, (i.pending IS NOT NULL) AS waiting, i.delivery_mode AS "deliveryMode",
            (SELECT count(*)::int FROM item_images WHERE item_id = i.id) AS photos
       FROM items i JOIN categories c ON c.id = i.category_id
      WHERE i.id < $1 AND ($2 = '' OR position(lower($2) in lower(i.title)) > 0) ORDER BY i.id DESC LIMIT 50`, [before, q]));
});
// Show or hide the star rating of one product in the shop.
admin.post('/api/admin/items/:id/rating', needs('items'), async (req, res) => {
  if (req.user.view_only) throw new v.HttpError(403, HELD);
  const itemId = v.id(req.params.id);
  if (!(await query('UPDATE items SET hide_rating = $2 WHERE id = $1', [itemId, req.body.hidden === true])).rowCount) throw new v.HttpError(404, 'Item not found');
  await audit(req, req.body.hidden === true ? 'item.rating.hidden' : 'item.rating.shown', String(itemId));
  res.sendStatus(204);
});
admin.get('/api/admin/items/:id', needs('items'), async (req, res) => {
  const itemId = v.id(req.params.id);
  const item = await one(`SELECT id, category_id AS "categoryId", sku, title, description, keywords, action_label AS "actionLabel", action_url AS "actionUrl", price_kes AS price, price_currency AS currency, price_amount::float AS amount, stock, reserved, status, hide_rating AS "hideRating", version, pending, delivery_mode AS "deliveryMode" FROM items WHERE id = $1`, [itemId]);
  if (!item) throw new v.HttpError(404, 'Item not found');
  Object.assign(item, await one('SELECT round(avg(rating), 1)::float AS rating, count(*)::int AS ratings FROM reviews WHERE item_id = $1', [itemId]));
  const images = await many('SELECT id, description FROM item_images WHERE item_id = $1 ORDER BY id', [itemId]);
  // Saved but unpublished changes are shown in the form. A quantity saved earlier is ignored if the real
  // quantity has changed since (for example by a sale), so it can never put a sold item back by accident.
  if (item.pending) {
    const { by, stockWas, ...fields } = item.pending;
    if (stockWas !== item.stock) delete fields.stock;
    item.pending = { ...fields, by };
  }
  item.images = images.map((i) => ({ id: i.id, description: i.description, url: imageUrl(i.id, 'thumb') }));
  res.json(item);
});
admin.post('/api/admin/items', needs('items'), async (req, res) => {
  const i = { ...itemInput(req.body), ...await priceInput(req.body) };
  await ensureCategory(i.categoryId);
  const held = req.user.view_only && i.status === 'published';
  // A new item has no photos yet, so it is saved as a draft first and published once one is added.
  if (!req.user.view_only && i.status === 'published') throw new v.HttpError(400, NO_PHOTO);
  if (req.user.view_only) i.status = 'draft';
  const row = await one(
    `INSERT INTO items (category_id, title, description, keywords, price_kes, stock, status, created_by, sold_out_at, action_label, action_url, price_currency, price_amount, delivery_mode)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $6::int = 0 THEN now() END, $9, $10, $11, $12, $13) RETURNING id, version`,
    [i.categoryId, i.title, i.description, i.keywords, i.price, i.stock, i.status, req.user.id, i.actionLabel, i.actionUrl, i.currency, i.amount, i.deliveryMode]);
  // Remember that they wanted it published, so the next person who may publish sees that.
  if (held) await query('UPDATE items SET pending = $2 WHERE id = $1', [row.id, { ...i, status: 'published', stockWas: i.stock, by: req.user.name }]);
  await audit(req, 'item.created', row.id);
  res.status(201).json(held ? { ...row, held: HELD } : row);
});
admin.put('/api/admin/items/:id', needs('items'), async (req, res) => {
  const itemId = v.id(req.params.id);
  const i = { ...itemInput(req.body), ...await priceInput(req.body) };
  const version = v.int(req.body.version, 'version', 1, 1e9);
  await ensureCategory(i.categoryId);
  // Stock of an item linked to the inventory comes from the inventory only.
  const linked = await one('SELECT sku, stock FROM items WHERE id = $1', [itemId]);
  if (linked?.sku && i.stock !== linked.stock) throw new v.HttpError(409, 'The stock of this item comes from the inventory. Change it there.');
  if (req.user.view_only) {
    const item = await one('SELECT status, stock, created_by FROM items WHERE id = $1', [itemId]);
    if (!item || item.status === 'removed') throw new v.HttpError(404, 'Item not found');
    const ownDraft = item.status === 'draft' && String(item.created_by) === String(req.user.id);
    // Their own unpublished item, kept unpublished, is saved normally below. Everything else is only set aside.
    if (!ownDraft || i.status === 'published') {
      const row = await one(`UPDATE items SET pending = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version`,
        [itemId, version, { ...i, stockWas: item.stock, by: req.user.name }]);
      if (!row) throw changed();
      await audit(req, 'item.changes_saved', itemId);
      return res.json({ ...row, held: i.status === 'published' ? HELD : 'You are on view only mode. Your changes are saved but have not changed the shop.' });
    }
  }
  if (i.status === 'published' && !(await one('SELECT 1 FROM item_images WHERE item_id = $1 LIMIT 1', [itemId]))) throw new v.HttpError(400, NO_PHOTO);
  // Admins cannot mark anything "sold": only a confirmed M-Pesa payment starts the sold-out countdown.
  // Setting quantity to 0 by hand therefore hides the item as a draft instead.
  const row = await one(
    `UPDATE items SET category_id=$3, title=$4, description=$5, keywords=$6, price_kes=$7, stock=$8,
            status = CASE WHEN $8::int = 0 AND sold_out_at IS NULL THEN 'draft' ELSE $9 END,
            sold_out_at = CASE WHEN $8::int > 0 THEN NULL ELSE sold_out_at END, version = version + 1,
            action_label=$10, action_url=$11, price_currency=$13, price_amount=$14, delivery_mode=$15, pending = NULL
      WHERE id=$1 AND version=$2 AND reserved <= $8 AND (NOT $12 OR status = 'draft') RETURNING version`,
    [itemId, version, i.categoryId, i.title, i.description, i.keywords, i.price, i.stock, i.status, i.actionLabel, i.actionUrl, req.user.view_only, i.currency, i.amount, i.deliveryMode]);
  if (!row) throw changed();
  await audit(req, 'item.updated', itemId);
  res.json(row);
});
// Throw away changes that were saved but not published.
admin.delete('/api/admin/items/:id/pending', needs('items'), async (req, res) => {
  const itemId = v.id(req.params.id);
  await query('UPDATE items SET pending = NULL, version = version + 1 WHERE id = $1 AND pending IS NOT NULL', [itemId]);
  await audit(req, 'item.changes_discarded', itemId);
  res.sendStatus(204);
});
admin.delete('/api/admin/items/:id', needs('items'), async (req, res) => {
  const itemId = v.id(req.params.id);
  // Soft delete keeps the history of past orders intact.
  const done = await query(`UPDATE items SET status = 'removed', version = version + 1 WHERE id = $1 AND reserved = 0`, [itemId]);
  if (!done.rowCount) throw new v.HttpError(409, 'A customer is paying for this item right now');
  await audit(req, 'item.removed', itemId);
  res.sendStatus(204);
});

admin.post('/api/admin/items/:id/images', needs('items'), limit('upload', 200, 3600), upload, async (req, res) => {
  const itemId = v.id(req.params.id);
  const description = v.str(req.query.description, 'Photo description', { max: 300 }); // optional
  const pictures = await productImages(req.body);
  const row = await tx(async (db) => {
    const { rows: [item] } = await db.query('SELECT id, status, created_by FROM items WHERE id = $1 FOR UPDATE', [itemId]);
    if (!item) throw new v.HttpError(404, 'Item not found');
    if (!mayEditPhotos(req.user, item)) throw new v.HttpError(403, PHOTOS_HELD);
    const { rows: [c] } = await db.query('SELECT count(*)::int AS n FROM item_images WHERE item_id = $1', [itemId]);
    if (c.n >= MAX_PHOTOS) throw new v.HttpError(409, `An item can have at most ${MAX_PHOTOS} photos`);
    return (await db.query('INSERT INTO item_images (item_id, description, full_img, thumb_img, blur_img) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [itemId, description, pictures.full, pictures.thumb, pictures.blur])).rows[0];
  });
  await audit(req, 'item.photo_added', itemId);
  res.status(201).json(row);
});
// The item row is locked while a photo changes, so it cannot be published in between the check and the change.
async function changePhoto(user, imageId, work) {
  await tx(async (db) => {
    const { rows: [item] } = await db.query(
      'SELECT i.status, i.created_by FROM item_images m JOIN items i ON i.id = m.item_id WHERE m.id = $1 FOR UPDATE OF i', [imageId]);
    if (!item) return;
    if (!mayEditPhotos(user, item)) throw new v.HttpError(403, PHOTOS_HELD);
    await work(db);
  });
}
admin.patch('/api/admin/images/:id', needs('items'), async (req, res) => {
  const imageId = v.id(req.params.id);
  const description = v.str(req.body.description, 'Photo description', { max: 300 });
  await changePhoto(req.user, imageId, (db) => db.query('UPDATE item_images SET description = $2 WHERE id = $1', [imageId, description]));
  res.sendStatus(204);
});
admin.delete('/api/admin/images/:id', needs('items'), async (req, res) => {
  const imageId = v.id(req.params.id);
  await changePhoto(req.user, imageId, async (db) => {
    const { rows: [c] } = await db.query('SELECT count(*)::int AS n FROM item_images WHERE item_id = (SELECT item_id FROM item_images WHERE id = $1)', [imageId]);
    if (c.n <= 1) throw new v.HttpError(409, 'An item needs at least one photo. Add the new one first, then delete this one.');
    await db.query('DELETE FROM item_images WHERE id = $1', [imageId]);
  });
  await audit(req, 'item.photo_removed', imageId);
  res.sendStatus(204);
});

// ---------- orders ----------
admin.get('/api/admin/orders', needs('delivery', 'payments'), async (req, res) => {
  const before = req.query.before ? v.id(req.query.before) : Number.MAX_SAFE_INTEGER;
  // open=1 lists everything still needing action, however old.
  const filter = req.query.open ? `(o.status IN ('review','refund_due') OR (o.status = 'paid' AND o.fulfilled_at IS NULL))` : 'true';
  const rows = await many(
    `SELECT o.id, o.ref, o.status, o.amount_kes AS amount, o.phone, o.delivery, coalesce(o.receipt, (SELECT l.receipt FROM orders l WHERE l.batch_ref = o.batch_ref AND l.receipt IS NOT NULL LIMIT 1)) AS receipt, o.note, o.created_at AS "createdAt",
            o.fulfilled_at AS "fulfilledAt", o.delivery_mode AS mode, o.lat, o.lon, i.title, u.name AS customer, u.id AS "clientId",
            o.dispatch, o.list_kes AS "listPrice", o.handler_id AS "handlerId", hd.name AS handler, dl.name AS deliverer, o.code_tries AS "codeTries"
       FROM orders o JOIN items i ON i.id = o.item_id JOIN users u ON u.id = o.user_id LEFT JOIN users hd ON hd.id = o.handler_id LEFT JOIN users dl ON dl.id = o.deliverer_id
      WHERE o.id < $1 AND ${filter}
        AND (o.dispatch NOT IN ('out','delivered') OR o.handler_id = $2 OR $3) -- once an order has left the shop, only its admin, supervisors and the main admin see it
      ORDER BY o.id DESC LIMIT ${req.query.open ? 500 : 50}`, [before, req.user.id, req.user.role === 'owner']);
  // View only admins see what was sold, never who bought it. The details are removed here, on the server.
  res.json(req.user.view_only ? rows.map(({ phone, delivery, receipt, note, customer, clientId, lat, lon, ...rest }) => rest) : rows);
});
// Note what is missing: there is no "mark as paid" button. A sale happens only through the app.
admin.post('/api/admin/orders/:id/:action', needs('delivery', 'payments'), limit('order-action', 60, 600), async (req, res) => {
  const orderId = v.id(req.params.id);
  const { action } = req.params;
  checkRole(req.user, action === 'fulfil' ? 'delivery' : 'payments');
  let result = 'done';
  if (action === 'recheck') result = await recheck(orderId);
  else if (action === 'release') {
    if (!(await closeOrder(orderId, 'failed', 'Closed by admin after checking the payment records', ['review']))) throw changed();
  } else if (action === 'owe-refund') {
    if (!(await markRefundDue(orderId))) throw changed();
  } else if (action === 'fulfil') {
    if (!(await query(`UPDATE orders SET fulfilled_at = now() WHERE id = $1 AND status = 'paid' AND fulfilled_at IS NULL`, [orderId])).rowCount) throw changed();
  } else if (action === 'refund' || action === 'refund-restock') {
    if (!(await refundOrder(orderId, { restock: action === 'refund-restock' }))) throw changed();
  } else if (action === 'refunded') {
    if (!(await markRefunded(orderId))) throw changed();
  } else throw new v.HttpError(404, 'Not found');
  await audit(req, `order.${action}`, orderId);
  res.json({ result });
});

// ---------- chat ----------
// Chats are personal, so view only admins cannot open them at all.
const customerPrivacy = (req, res, next) => {
  if (req.user.view_only) throw new v.HttpError(403, 'Customer chats are private. They are hidden in view only mode.');
  next();
};
admin.get('/api/admin/threads', needs('chats'), customerPrivacy, async (req, res) => {
  res.json(await many(
    `SELECT t.client_id AS "clientId", u.name, m.body AS last, m.created_at AS at, (t.last_id > t.staff_read_id AND NOT m.from_staff) AS unread,
            t.needs_reply AS "needsReply", who.name AS assignee
       FROM threads t JOIN users u ON u.id = t.client_id JOIN messages m ON m.id = t.last_id LEFT JOIN users who ON who.id = t.assigned_to
      ORDER BY t.last_id DESC LIMIT 100`));
});
// Who has this chat, and may this person answer it? The main admin only watches.
async function turnOf(db, clientId, user) {
  const { rows: [t] } = await db.query(
    `SELECT t.assigned_to, t.needs_reply, who.name, coalesce((${ONLINE_ADMIN('who')}), false) AS online
       FROM threads t LEFT JOIN users who ON who.id = t.assigned_to WHERE t.client_id = $1`, [clientId]);
  const mine = t?.assigned_to === user.id;
  return {
    assignee: t?.name ?? null, needsReply: Boolean(t?.needs_reply), mine, online: Boolean(t?.online),
    // An admin may answer their own chat, or one that nobody online is looking after.
    canReply: user.role !== 'owner' && (mine || !t?.online),
  };
}
admin.get('/api/admin/threads/:id/turn', needs('chats'), customerPrivacy, async (req, res) => {
  res.json(await turnOf({ query }, v.id(req.params.id), req.user));
});
admin.get('/api/admin/threads/:id', needs('chats'), customerPrivacy, async (req, res) => {
  const clientId = v.id(req.params.id);
  const messages = await threadMessages(clientId, afterParam(req.query.after));
  // Only the admin whose turn it is clears the "new" mark: others looking changes nothing.
  if (messages.length) await query('UPDATE threads SET staff_read_id = greatest(staff_read_id, $2) WHERE client_id = $1 AND assigned_to = $3', [clientId, messages.at(-1).id, req.user.id]);
  res.json(messages);
});
admin.post('/api/admin/threads/:id', needs('chats'), limit('staff-chat', 60, 60), async (req, res) => {
  const clientId = v.id(req.params.id);
  if (req.user.role === 'owner') throw new v.HttpError(403, 'You are supervising this chat. Only admins reply to customers.');
  if (!(await one(`SELECT 1 FROM users WHERE id = $1 AND kind = 'client'`, [clientId]))) throw new v.HttpError(404, 'Customer not found');
  const body = v.str(req.body.body, 'Message', { min: 1, max: 2000, multiline: true });
  await tx(async (db) => {
    await db.query('INSERT INTO threads (client_id) VALUES ($1) ON CONFLICT DO NOTHING', [clientId]);
    await db.query('SELECT 1 FROM threads WHERE client_id = $1 FOR UPDATE', [clientId]);
    const turn = await turnOf(db, clientId, req.user);
    if (!turn.canReply) throw new v.HttpError(403, `It is ${turn.assignee}'s turn to answer this chat.`);
    const { rows: [t] } = await db.query('SELECT assigned_to, waiting_since FROM threads WHERE client_id = $1', [clientId]);
    if (t.waiting_since) {
      if (t.assigned_to && t.assigned_to !== req.user.id) await recordMissed(db, clientId);
      await db.query(`INSERT INTO chat_events (admin_id, client_id, kind, seconds)
        SELECT $2, client_id, 'answered', greatest(0, extract(epoch FROM now() - waiting_since))::int FROM threads WHERE client_id = $1`, [clientId, req.user.id]);
    }
    await db.query('UPDATE threads SET assigned_to = $2 WHERE client_id = $1', [clientId, req.user.id]);
    await postMessage(db, { clientId, senderId: req.user.id, fromStaff: true, body });
  });
  res.sendStatus(201);
});
// The main admin's private reminder to whoever has the chat.
admin.post('/api/admin/threads/:id/remind', owner, limit('remind', 30, 600), async (req, res) => {
  const clientId = v.id(req.params.id);
  const body = v.str(req.body.body, 'Message', { min: 1, max: 500, multiline: true });
  const sent = await one(
    `INSERT INTO staff_notes (to_user, client_id, body)
     SELECT t.assigned_to, t.client_id, $2 FROM threads t JOIN users u ON u.id = t.assigned_to
      WHERE t.client_id = $1 AND u.status = 'active' AND NOT u.view_only AND (cardinality(u.roles) = 0 OR 'chats' = ANY(u.roles)) RETURNING id`, [clientId, body]);
  if (!sent) throw new v.HttpError(409, 'No admin has this chat yet. It is given out when an admin comes online.');
  await audit(req, 'chat.reminder_sent', clientId);
  await publish({ type: 'message', clientId });
  res.sendStatus(201);
});
admin.get('/api/admin/notes', staff, async (req, res) => {
  res.json(req.user.view_only || !can(req.user, 'chats') ? [] : await many(
    `SELECT n.id, n.body, n.client_id AS "clientId", u.name AS customer, n.created_at AS at
       FROM staff_notes n JOIN users u ON u.id = n.client_id WHERE n.to_user = $1 AND n.read_at IS NULL ORDER BY n.id LIMIT 20`, [req.user.id]));
});
admin.post('/api/admin/notes/:id/read', needs('chats'), async (req, res) => {
  await query('UPDATE staff_notes SET read_at = now() WHERE id = $1 AND to_user = $2', [v.id(req.params.id), req.user.id]);
  res.sendStatus(204);
});
// The live connection doubles as the "I am online" signal.
admin.get('/api/admin/events', staff, async (req, res) => {
  await beat(req.user.id);
  openStream(req, res, () => beat(req.user.id).catch((e) => console.error('online signal:', e.message)));
  shareOut().catch((e) => console.error('chat turns:', e.message));
  assignWaiting().catch((e) => console.error('order hand-out:', e.message));
});

// ---------- main admin only ----------
admin.get('/api/admin/staff', owner, async (req, res) => {
  res.json(await many(`SELECT id, name, email, role, status, view_only AS "viewOnly", roles, sectors, totp_enabled AS "twoStep", (email_verified_at IS NOT NULL) AS confirmed, created_at AS "createdAt" FROM users WHERE kind = 'staff' ORDER BY id LIMIT 500`));
});
// Which parts of the shop an admin works on. Nothing ticked means all of them.
admin.put('/api/admin/staff/:id/roles', owner, async (req, res) => {
  const userId = v.id(req.params.id);
  const given = req.body.roles;
  if (!Array.isArray(given) || given.some((r) => ![...ROLES, ...GROUPS].includes(r))) throw new v.HttpError(400, 'Unknown role');
  const roles = [...ROLES, ...GROUPS].filter((r) => given.includes(r));
  if (roles.some((r) => GROUPS.includes(r)) && roles.length > 1) throw new v.HttpError(400, 'A supervisor or a deliverer cannot have any other role.');
  // Sectors (item categories) only matter to admins who prepare orders.
  const sectorsGiven = Array.isArray(req.body.sectors) ? req.body.sectors.map((n) => v.id(n)) : [];
  const sectors = roles.length && !roles.includes('delivery') ? [] : sectorsGiven;
  if (sectors.length && (await one('SELECT count(*)::int AS n FROM categories WHERE id = ANY($1)', [sectors])).n !== new Set(sectors).size) throw new v.HttpError(400, 'Unknown sector');
  await tx(async (db) => {
    const done = await db.query(`UPDATE users SET roles = $2, sectors = $3 WHERE id = $1 AND kind = 'staff' AND role = 'admin' AND status <> 'removed'`, [userId, roles, [...new Set(sectors)]]);
    if (!done.rowCount) throw changed();
    // Without the chats role, their chats go to someone else.
    if (roles.length && !roles.includes('chats')) await db.query('UPDATE threads SET assigned_to = NULL WHERE assigned_to = $1', [userId]);
  });
  await audit(req, 'admin.roles', `${userId}: ${roles.join(', ') || 'all'}${sectors.length ? ` · sectors ${sectors.join(',')}` : ''}`);
  await shareOut();
  res.sendStatus(204);
});

// ---------- performance: main admin only, until published ----------
const periodDays = (value) => ([1, 7, 30].includes(Number(value)) ? Number(value) : 7);
admin.get('/api/admin/performance', owner, async (req, res) => {
  const days = periodDays(req.query.days);
  const latest = await one('SELECT days, published_at AS "publishedAt" FROM performance_reports ORDER BY id DESC LIMIT 1');
  res.json({ days, admins: await performance(days), published: latest || null });
});
admin.post('/api/admin/performance', owner, async (req, res) => {
  const days = periodDays(req.body.days);
  await query('INSERT INTO performance_reports (days, data) VALUES ($1, $2)', [days, JSON.stringify(await performance(days))]);
  await audit(req, 'performance.published', `${days} days`);
  res.sendStatus(201);
});
admin.delete('/api/admin/performance', owner, async (req, res) => {
  await query('DELETE FROM performance_reports');
  await audit(req, 'performance.unpublished');
  res.sendStatus(204);
});
// An admin sees their own published figures and nobody else's.
admin.get('/api/admin/my-performance', staff, async (req, res) => {
  const latest = await one('SELECT days, data, published_at AS "publishedAt" FROM performance_reports ORDER BY id DESC LIMIT 1');
  const mine = latest?.data.find((r) => String(r.id) === String(req.user.id));
  res.json(mine ? { days: latest.days, publishedAt: latest.publishedAt, figures: mine } : null);
});

// viewOnly: true or false sets the mode, null leaves it as it is.
const MOVES = {
  approve: { from: ['pending'], to: 'active', viewOnly: false },
  'approve-view': { from: ['pending'], to: 'active', viewOnly: true },
  'view-only': { from: ['active', 'suspended'], to: null, viewOnly: true },
  publishing: { from: ['active', 'suspended'], to: null, viewOnly: false },
  suspend: { from: ['active'], to: 'suspended', viewOnly: null },
  restore: { from: ['suspended'], to: 'active', viewOnly: null },
  remove: { from: ['pending', 'active', 'suspended'], to: 'removed', viewOnly: null },
};
admin.post('/api/admin/staff/:id/:action', owner, async (req, res) => {
  const userId = v.id(req.params.id);
  const move = Object.hasOwn(MOVES, req.params.action) && MOVES[req.params.action];
  if (!move) throw new v.HttpError(404, 'Not found');
  await tx(async (db) => {
    const done = await db.query(`UPDATE users SET status = coalesce($2, status), view_only = coalesce($4, view_only)
      WHERE id = $1 AND kind = 'staff' AND role = 'admin' AND status = ANY($3)
        AND ($2 IS DISTINCT FROM 'active' OR email_verified_at IS NOT NULL)`, [userId, move.to, move.from, move.viewOnly]);
    if (!done.rowCount) throw changed();
    if (move.to && move.to !== 'active') {
      await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
      await publish({ type: 'revoke', userId }, db);
    }
    // A removed admin's email is freed, so they could be invited again with a fresh account.
    if (move.to === 'removed') await db.query(`UPDATE users SET email = email || '.removed.' || id, totp_secret = NULL WHERE id = $1`, [userId]);
  });
  await audit(req, `admin.${req.params.action}`, userId);
  res.sendStatus(204);
});
admin.get('/api/admin/audit', owner, async (req, res) => {
  res.json(await many(`SELECT a.action, a.target, a.ip, a.at, u.name AS actor FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 200`));
});
