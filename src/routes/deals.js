// Item deals: a supervisor or the main admin lowers the price of one item for everyone, either by a percentage or by a fixed
// amount of money. Customers see the real price struck through and the deal. Admins who manage items can see the deals but
// cannot make or change them. Supervisors and the main admin share all deals. The list says who made and who last changed each
// one, and the activity log records who really did each change, so nobody can be blamed for something they did not do.
import { Router } from 'express';
import { query, one, many } from '../db.js';
import { staff, audit, can, VIEW_ONLY_MESSAGE } from '../auth.js';
import { VISIBLE } from '../orders.js';
import * as v from '../security/validate.js';

export const deals = Router();
const allowed = [staff, (req, res, next) => {
  const maker = req.user.role === 'owner' || req.user.roles.includes('supervisor');
  if (req.method === 'GET' ? !(maker || can(req.user, 'items')) : !maker) throw new v.HttpError(403, 'Only supervisors and the main admin can make or change deals.');
  if (req.method !== 'GET' && req.user.view_only) throw new v.HttpError(403, VIEW_ONLY_MESSAGE);
  next();
}];

const LIST = `SELECT d.id, d.item_id AS "itemId", i.title, i.price_kes AS price, d.percent, d.off_kes AS "offKes", d.active,
                     cu.name AS "createdBy", uu.name AS "changedBy", d.updated_at AS "updatedAt",
                     CASE WHEN d.percent IS NOT NULL THEN greatest(1, round(i.price_kes * (100 - d.percent) / 100.0))::int ELSE greatest(1, i.price_kes - d.off_kes) END AS sale
                FROM item_deals d JOIN items i ON i.id = d.item_id LEFT JOIN users cu ON cu.id = d.created_by LEFT JOIN users uu ON uu.id = d.updated_by`;

// What the person typed: a percentage (1 to 90) or an amount of money off (less than the price).
function readDeal(body, price) {
  if (body.kind === 'amount') {
    const off = v.int(body.value, 'Money off', 1, 250000);
    if (off >= price) throw new v.HttpError(400, `Money off must be less than the price (KES ${price})`);
    return { percent: null, off };
  }
  return { percent: v.int(body.value, 'Percent off', 1, 90), off: null };
}

deals.get('/api/admin/deals', ...allowed, async (req, res) => res.json(await many(`${LIST} ORDER BY d.id DESC LIMIT 200`)));

// Find an item to put on offer (supervisors do not have the items page, so they search here).
deals.get('/api/admin/deals/items', ...allowed, async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  res.json(await many(
    `SELECT i.id, i.title, i.price_kes AS price FROM items i WHERE ${VISIBLE()} AND ($1 = '' OR i.title ILIKE '%' || $1 || '%') ORDER BY i.id DESC LIMIT 20`, [q.replace(/[%_\\]/g, '')]));
});

deals.post('/api/admin/deals', ...allowed, async (req, res) => {
  const item = await one('SELECT id, title, price_kes FROM items WHERE id = $1', [v.id(req.body.itemId)]);
  if (!item) throw new v.HttpError(404, 'Item not found');
  const d = readDeal(req.body, item.price_kes);
  const made = await query('INSERT INTO item_deals (item_id, percent, off_kes, created_by, updated_by) VALUES ($1, $2, $3, $4, $4) ON CONFLICT (item_id) DO NOTHING RETURNING id', [item.id, d.percent, d.off, req.user.id]);
  if (!made.rowCount) throw new v.HttpError(409, 'This item already has a deal. Change that one instead.');
  await audit(req, 'deal.create', `item #${item.id} ${item.title}: ${d.percent ? `${d.percent}%` : `KES ${d.off}`} off`);
  res.status(201).json({ id: made.rows[0].id });
});

deals.patch('/api/admin/deals/:id', ...allowed, async (req, res) => {
  const cur = await one(`SELECT d.id, i.title, i.price_kes AS price, i.id AS "itemId", d.active, cu.name AS "createdBy" FROM item_deals d JOIN items i ON i.id = d.item_id LEFT JOIN users cu ON cu.id = d.created_by WHERE d.id = $1`, [v.id(req.params.id)]);
  if (!cur) throw new v.HttpError(404, 'Deal not found');
  let action = 'deal.switch';
  let detail = req.body.active === false ? 'off' : 'on';
  if (req.body.kind) {
    const d = readDeal(req.body, cur.price);
    await query('UPDATE item_deals SET percent = $2, off_kes = $3, updated_by = $4, updated_at = now() WHERE id = $1', [cur.id, d.percent, d.off, req.user.id]);
    action = 'deal.edit';
    detail = d.percent ? `${d.percent}% off` : `KES ${d.off} off`;
  } else {
    await query('UPDATE item_deals SET active = $2, updated_by = $3, updated_at = now() WHERE id = $1', [cur.id, req.body.active === true, req.user.id]);
  }
  await audit(req, action, `item #${cur.itemId} ${cur.title} (deal made by ${cur.createdBy || 'someone who has left'}): ${detail}`);
  res.sendStatus(204);
});

deals.delete('/api/admin/deals/:id', ...allowed, async (req, res) => {
  const gone = await one(`DELETE FROM item_deals d USING items i WHERE d.id = $1 AND i.id = d.item_id RETURNING i.id AS "itemId", i.title, (SELECT name FROM users WHERE id = d.created_by) AS "createdBy"`, [v.id(req.params.id)]);
  if (!gone) throw new v.HttpError(404, 'Deal not found');
  await audit(req, 'deal.delete', `item #${gone.itemId} ${gone.title} (deal made by ${gone.createdBy || 'someone who has left'})`);
  res.sendStatus(204);
});
