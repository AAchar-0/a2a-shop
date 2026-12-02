// Offers: what a customer in a price group can use, and where the main admin sets them up.
import { Router } from 'express';
import { query, one, many } from '../db.js';
import { client, owner, audit } from '../auth.js';
import { offersFor } from '../offers.js';
import * as v from '../security/validate.js';

export const offers = Router();
const GROUPS = ['admin', 'supervisor', 'deliverer'];
const group = (g) => { if (!GROUPS.includes(g)) throw new v.HttpError(400, 'Choose admins, supervisors or deliverers'); return g; };

// For the customer: the offers they can still use (the page applies them with the same code the server charges with).
offers.get('/api/offers', client, async (req, res) => {
  res.json({ offers: await offersFor({ query }, req.user.id) });
});

offers.get('/api/admin/offers', owner, async (req, res) => {
  const list = await many(
    `SELECT o.id, o.price_group AS "group", o.category_id AS "categoryId", c.name AS category, o.percent, o.max_orders AS "maxOrders", o.active,
            (SELECT count(*)::int FROM orders x WHERE x.offer_id = o.id AND x.status IN ('pending','paid','review','refund_due')) AS used
       FROM offers o LEFT JOIN categories c ON c.id = o.category_id ORDER BY o.id DESC`);
  const linked = await many(`SELECT id, name, email, price_group AS "group" FROM users WHERE kind = 'client' AND price_group IS NOT NULL ORDER BY name LIMIT 200`);
  res.json({ offers: list, linked });
});
offers.post('/api/admin/offers', owner, async (req, res) => {
  const b = req.body;
  const categoryId = b.categoryId ? v.id(b.categoryId) : null;
  if (categoryId && !(await one('SELECT 1 AS ok FROM categories WHERE id = $1', [categoryId]))) throw new v.HttpError(400, 'Unknown category');
  const made = await one(`INSERT INTO offers (price_group, category_id, percent, max_orders) VALUES ($1,$2,$3,$4) RETURNING id`,
    [group(b.group), categoryId, v.int(b.percent, 'Percent off', 1, 90), v.int(b.maxOrders, 'Number of orders', 1, 100)]);
  await audit(req, 'offer.create', made.id);
  res.status(201).json({ id: made.id });
});
offers.patch('/api/admin/offers/:id', owner, async (req, res) => {
  const done = await query('UPDATE offers SET active = $2 WHERE id = $1', [v.id(req.params.id), req.body.active === true]);
  if (!done.rowCount) throw new v.HttpError(404, 'Offer not found');
  await audit(req, 'offer.toggle', req.params.id);
  res.sendStatus(204);
});
offers.delete('/api/admin/offers/:id', owner, async (req, res) => {
  await query('DELETE FROM offers WHERE id = $1', [v.id(req.params.id)]);
  await audit(req, 'offer.delete', req.params.id);
  res.sendStatus(204);
});
// Put a customer account into a price group (or take it out). Only the main admin can, so nobody can claim a discount.
offers.put('/api/admin/price-groups', owner, async (req, res) => {
  const email = v.email(req.body.email);
  const g = req.body.group ? group(req.body.group) : null;
  const done = await query(`UPDATE users SET price_group = $2 WHERE lower(email) = $1 AND kind = 'client'`, [email.toLowerCase(), g]);
  if (!done.rowCount) throw new v.HttpError(404, 'There is no customer account with that email');
  await audit(req, 'price-group', `${email}: ${g || 'none'}`);
  res.sendStatus(204);
});
