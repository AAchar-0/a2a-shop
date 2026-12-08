// Linking items to the inventory (by SKU, the shop's own product code) and watching the link.
import { Router } from 'express';
import { query, many } from '../db.js';
import { needs, owner, staff, audit, VIEW_ONLY_MESSAGE } from '../auth.js';
import { limit } from '../security/http.js';
import { inventoryStatus, inventoryOn, pullOne, probe, catalog } from '../inventory.js';
import * as v from '../security/validate.js';

export const inventory = Router();

// An item's SKU. Empty removes the link. After it is set, the inventory decides the stock number of this item.
inventory.put('/api/admin/items/:id/sku', needs('items'), async (req, res) => {
  if (req.user.view_only) throw new v.HttpError(403, VIEW_ONLY_MESSAGE);
  const itemId = v.id(req.params.id);
  const sku = v.str(req.body.sku, 'Inventory code', { max: 40 });
  if (sku && !/^[A-Za-z0-9_.-]+$/.test(sku)) throw new v.HttpError(400, 'The inventory code may use letters, digits, dot, dash and underscore only.');
  try {
    if (!(await query('UPDATE items SET sku = $2, version = version + 1 WHERE id = $1', [itemId, sku || null])).rowCount) throw new v.HttpError(404, 'Item not found');
  } catch (e) {
    if (e.code === '23505') throw new v.HttpError(409, 'Another item already uses that inventory code.');
    throw e;
  }
  await audit(req, sku ? 'item.sku.set' : 'item.sku.cleared', `item #${itemId}${sku ? ` ${sku}` : ''}`);
  // Linking copies the inventory's number at once (found: true), says the code is unknown there (false), or could not look (null).
  res.json(sku ? await pullOne(sku) : { found: null });
});

// The main admin sees whether the link is on, what waits to be sent, and what needs a person.
inventory.get('/api/admin/inventory', owner, async (req, res) => res.json(await inventoryStatus()));
// The codes that exist in the inventory, for the drop-down every admin sees when defining an item. "usedBy" is the shop item that
// already uses a code, because one inventory product must not be sold from two shop items.
inventory.get('/api/admin/inventory/codes', staff, limit('inv-codes', 40, 60), async (req, res) => {
  const list = await catalog();
  const used = new Map((await many('SELECT id, sku FROM items WHERE sku IS NOT NULL')).map((r) => [r.sku, r.id]));
  res.json({ ...list, items: list.items.map((p) => ({ ...p, usedBy: used.get(p.sku) ?? null })) });
});
inventory.get('/api/admin/inventory/check/:sku', owner, async (req, res) => {
  const sku = String(req.params.sku);
  if (!/^[A-Za-z0-9_.-]{1,40}$/.test(sku)) throw new v.HttpError(400, 'The inventory code may use letters, digits, dot, dash and underscore only.');
  res.json(await probe(sku));
});
inventory.post('/api/admin/inventory/:id/retry', owner, async (req, res) => {
  const id = v.id(req.params.id);
  await query('UPDATE inventory_outbox SET failed_at = NULL, next_try_at = now(), tries = 0 WHERE id = $1 AND done_at IS NULL', [id]);
  await audit(req, 'inventory.retry', `outbox #${id}`);
  res.sendStatus(204);
});
export { inventoryOn };
