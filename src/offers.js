// Offers for price groups: which ones a customer may use right now, and what they leave to pay.
import { priceWith } from '../public/js/offers.js';

const USED = `('pending','paid','review','refund_due')`; // a failed or closed order gives the offer back

// The offers this customer can still use, with how many discounted orders they have left on each.
export async function offersFor(db, userId) {
  const { rows } = await db.query(
    `SELECT o.id, o.category_id AS "categoryId", o.percent, o.max_orders AS max,
            o.max_orders - (SELECT count(*) FROM orders x WHERE x.user_id = u.id AND x.offer_id = o.id AND x.status IN ${USED})::int AS left
       FROM users u JOIN offers o ON o.price_group = u.price_group AND o.active
      WHERE u.id = $1 ORDER BY o.id`, [userId]);
  return rows.map((o) => ({ ...o, categoryId: o.categoryId === null ? null : Number(o.categoryId), id: Number(o.id) })).filter((o) => o.left > 0);
}

// The price after an item deal (a supervisor's percentage or money off), worked out in the database. Needs the item table as "i".
export const SALE_SQL = `(SELECT CASE WHEN d.percent IS NOT NULL THEN greatest(1, round(i.price_kes * (100 - d.percent) / 100.0))::int ELSE greatest(1, i.price_kes - d.off_kes) END FROM item_deals d WHERE d.item_id = i.id AND d.active) AS sale,
       (SELECT CASE WHEN d.percent IS NOT NULL THEN d.percent || '% off' ELSE 'KES ' || d.off_kes || ' off' END FROM item_deals d WHERE d.item_id = i.id AND d.active) AS "saleLabel"`;

// Prices for the items being bought: a Map of item id -> { price, list, percent, offerId }.
export async function priceItems(db, userId, items) {
  return priceWith(await offersFor(db, userId), items.map((i) => ({ id: Number(i.id), categoryId: Number(i.category_id), price: i.price_kes, sale: i.sale ?? null, label: i.saleLabel ?? null })));
}
