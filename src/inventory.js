// The link with the inventory API. The inventory is the one true stock count.
//  - Push: when an order is paid, the sale is queued in our own database (inventory_outbox) in the same step, then sent as
//    "stock OUT" with a reference. If the inventory is asleep or down, the queue waits and retries, and a repeated send is
//    harmless because the inventory applies each reference only once.
//  - Pull: every 30 seconds we ask the inventory "what changed since last time?" and copy the new stock numbers into the items
//    that have the same SKU. The inventory never calls us, so the shop opens no extra door for it.
// The link is off unless INVENTORY_URL, INVENTORY_USER and INVENTORY_PASSWORD are all set (and the address is https).
import { query, one, many } from './db.js';
import { config } from './config.js';
import { HttpError } from './security/validate.js';

const cfg = config.inventory;
const safeUrl = /^https:\/\//.test(cfg.url) || (!config.production && /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(`${cfg.url}/`));
export const inventoryOn = () => Boolean(cfg.url && cfg.user && cfg.password && safeUrl);
if (cfg.url && !safeUrl) console.error('INVENTORY_URL must start with https:// . The inventory link is switched off.');

let session = { token: null, until: 0 };
async function login() {
  const res = await fetch(`${cfg.url}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ username: cfg.user, password: cfg.password }),
  });
  if (!res.ok) throw new Error(`inventory login answered ${res.status}`);
  const d = await res.json();
  session = { token: String(d.token), until: Date.now() + Math.max(60, Number(d.expiresInSeconds) - 120) * 1000 };
}
// "redirect: error" so the sign-in token can never be sent to another address.
async function call(path, { method = 'GET', body, again = true } = {}) {
  if (!session.token || Date.now() > session.until) await login();
  const res = await fetch(cfg.url + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${session.token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && again) { session.token = null; return call(path, { method, body, again: false }); }
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

// Before a payment prompt is sent, ask the inventory live whether the items are in stock. If it says no, or cannot be reached,
// the order is refused: the shop never takes money for something the inventory cannot confirm. Items without a SKU are not checked.
export async function ensureInStock(itemIds, quantities = {}) {
  if (!inventoryOn()) return;
  const skus = (await many('SELECT id, sku, title FROM items WHERE id = ANY($1::bigint[]) AND sku IS NOT NULL', [itemIds]));
  for (const { id, sku, title } of skus) {
    const want = Number(quantities[id]) || 1;
    let res;
    try { res = await call(`/api/sync/stock/${encodeURIComponent(sku)}`); }
    catch (e) {
      console.error(`inventory stock check: ${e.message}`);
      await note(`The inventory could not be reached: ${e.message}`).catch(() => {});
      throw new HttpError(503, 'We cannot confirm stock right now. Please try again in a minute.');
    }
    // The inventory says "no product with this code" (a real answer) or something else (a missing door, a wrong address...).
    // The exact answer is kept for the main admin, so a problem on the inventory's side can be found without guessing.
    if (res.status === 404 && /^No product with SKU/.test(String(res.data?.detail))) {
      await note(`The inventory has no product with the code "${sku}". Check that it is spelled exactly the same there.`);
      throw new HttpError(409, `Sorry, "${title}" is out of stock`);
    }
    if (res.status !== 200 || !Number.isInteger(res.data?.quantity)) {
      await note(`Asking the inventory about "${sku}" got HTTP ${res.status}: ${String(res.data?.detail || res.data?.message || res.data?.error || 'no message').slice(0, 160)}`);
      throw new HttpError(503, 'We cannot confirm stock right now. Please try again in a minute.');
    }
    // Sales that were paid but not yet sent to the inventory are still in its number.
    const waiting = (await one(`SELECT coalesce(sum(CASE WHEN type = 'IN' THEN -quantity ELSE quantity END), 0)::int AS n FROM inventory_outbox WHERE sku = $1 AND done_at IS NULL AND failed_at IS NULL`, [sku])).n;
    if (res.data.quantity - waiting < want) throw new HttpError(409, res.data.quantity - waiting < 1 ? `Sorry, "${title}" is out of stock` : `Only ${res.data.quantity - waiting} of "${title}" left`);
  }
  await query(`DELETE FROM inventory_sync WHERE key = 'stock_problem'`); // the check works again
}

// The inventory's list of products (code, name, description, stock) for the code drop-down, kept for 30 seconds so many admins
// opening an item cost the inventory one question, not many.
let catalogCache = null;
export async function catalog() {
  if (!inventoryOn()) return { on: false, items: [] };
  if (catalogCache && Date.now() - catalogCache.at < 30_000) return catalogCache.value;
  let value;
  try {
    const items = [];
    for (let page = 0; page < 5; page++) { // up to 1000 products
      const res = await call(`/api/sync/catalog?page=${page}&size=200`);
      if (res.status !== 200 || !Array.isArray(res.data?.items)) {
        value = { on: true, items: [], problem: res.status === 404 ? 'The inventory is an older version that cannot list its codes. Update the inventory, then try again.' : `The inventory could not list its codes (HTTP ${res.status}).` };
        break;
      }
      for (const p of res.data.items) {
        if (typeof p.sku === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(p.sku) && Number.isInteger(p.quantity)) items.push({ sku: p.sku.slice(0, 40), name: String(p.name || '').slice(0, 120), description: String(p.description || '').slice(0, 300), quantity: p.quantity });
      }
      if (!res.data.more) break;
    }
    value ||= { on: true, items };
  } catch (e) {
    value = { on: true, items: [], problem: `The inventory could not be reached: ${String(e.message).slice(0, 120)}` };
  }
  if (!value.problem) catalogCache = { at: Date.now(), value }; // a failure is not remembered
  return value;
}

// Asks the inventory about one code and reports exactly what it said (for the "Check now" box on the Inventory page).
export async function probe(sku) {
  if (!inventoryOn()) return { status: 0, detail: 'The link is off.' };
  try {
    const r = await call(`/api/sync/stock/${encodeURIComponent(sku)}`);
    return { status: r.status, quantity: Number.isInteger(r.data?.quantity) ? r.data.quantity : null, detail: String(r.data?.detail || r.data?.message || r.data?.error || '').slice(0, 160) };
  } catch (e) { return { status: 0, quantity: null, detail: String(e.message).slice(0, 160) }; }
}

// The queue is claimed 5 minutes at a time ("SKIP LOCKED"), so several servers can share it without sending a sale twice.
export async function pushSales(limit = 20) {
  const due = await many(
    `UPDATE inventory_outbox SET tries = tries + 1, next_try_at = now() + interval '5 minutes'
      WHERE id IN (SELECT id FROM inventory_outbox WHERE done_at IS NULL AND failed_at IS NULL AND next_try_at <= now()
                    ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
  RETURNING id, reference, sku, quantity, tries, type`, [limit]);
  for (const r of due) {
    const later = (why) => query(`UPDATE inventory_outbox SET last_error = $2, next_try_at = now() + make_interval(mins => least(60, power(2, least($3, 6)))::int) WHERE id = $1`, [r.id, String(why).slice(0, 200), r.tries]);
    let res;
    try {
      res = await call('/api/sync/movements', { method: 'POST', body: { sku: r.sku, type: r.type, quantity: r.quantity, note: `A2A shop ${r.type === 'IN' ? 'refund ' : ''}${r.reference}`, reference: r.reference } });
    } catch (e) { await later(e.message); continue; }
    if (res.status === 201) await query('UPDATE inventory_outbox SET done_at = now(), last_error = NULL WHERE id = $1', [r.id]);
    // 400, 404 and 409 will never work by waiting (unknown SKU, not enough stock there): a person must look at them.
    else if ([400, 404, 409].includes(res.status)) await query('UPDATE inventory_outbox SET failed_at = now(), last_error = $2 WHERE id = $1', [r.id, `${res.status}: ${String(res.data?.detail || res.data?.title || '').slice(0, 180)}`]);
    else await later(`inventory answered ${res.status}`);
  }
}

// Copies new stock numbers. An item that still has an unsent sale is skipped: the inventory has not heard of that sale yet, and
// its number would be too high. After the sale is sent, the inventory's number changes again and arrives on a later pull.
async function applyChange(c) {
  if (typeof c?.sku !== 'string' || !Number.isInteger(c.quantity) || c.quantity < 0 || c.quantity > 1_000_000) return;
  await query(
    `UPDATE items SET stock = greatest($2, reserved), version = version + 1,
            sold_out_at = CASE WHEN greatest($2, reserved) = 0 THEN coalesce(sold_out_at, now()) ELSE NULL END
      WHERE sku = $1 AND status <> 'removed' AND stock <> greatest($2, reserved)
        AND NOT EXISTS (SELECT 1 FROM inventory_outbox o WHERE o.sku = items.sku AND o.done_at IS NULL AND o.failed_at IS NULL)`,
    [c.sku, c.quantity]);
}
// Reads one product's stock right now. Used when an item is linked: the 30-second "what changed" list has already gone past that
// product, so without this the item would keep its old number until someone changed the product in the inventory.
export async function pullOne(sku) {
  if (!inventoryOn()) return { found: null };
  try {
    const res = await call(`/api/sync/stock/${encodeURIComponent(sku)}`);
    if (res.status === 404) return { found: false };
    if (res.status !== 200 || !Number.isInteger(res.data?.quantity)) return { found: null };
    await applyChange({ sku, quantity: res.data.quantity });
    return { found: true, quantity: res.data.quantity };
  } catch (e) { console.error(`inventory read of ${sku}: ${e.message}`); return { found: null }; }
}
const note = (text) => keep('stock_problem', `${new Date().toISOString()}|${text}`);
const keep = (key, value) => query('INSERT INTO inventory_sync (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
export async function pullStock() {
  let cursor = (await one(`SELECT value FROM inventory_sync WHERE key = 'cursor'`))?.value || '';
  for (let page = 0; page < 20; page++) {
    const res = await call(`/api/sync/changes?size=200&after=${encodeURIComponent(cursor)}`);
    if (res.status !== 200) throw new Error(`inventory changes answered ${res.status}`);
    const items = Array.isArray(res.data.items) ? res.data.items : [];
    for (const c of items) await applyChange(c);
    if (items.length && typeof res.data.next === 'string') { cursor = res.data.next; await keep('cursor', cursor); }
    if (items.length < 200) break;
  }
  await keep('last_ok', new Date().toISOString());
}

let running = false;
export async function syncInventory() {
  if (!inventoryOn() || running) return;
  running = true;
  try { await pushSales(); await pullStock(); } finally { running = false; }
}

export async function inventoryStatus() {
  const [counts, failed, last, problem] = await Promise.all([
    one(`SELECT count(*) FILTER (WHERE done_at IS NULL AND failed_at IS NULL)::int AS waiting, count(*) FILTER (WHERE failed_at IS NOT NULL AND done_at IS NULL)::int AS failed FROM inventory_outbox`),
    many(`SELECT id, reference, sku, last_error AS error, failed_at AS "failedAt" FROM inventory_outbox WHERE failed_at IS NOT NULL AND done_at IS NULL ORDER BY id DESC LIMIT 50`),
    one(`SELECT value FROM inventory_sync WHERE key = 'last_ok'`),
    one(`SELECT value FROM inventory_sync WHERE key = 'stock_problem'`),
  ]);
  const [problemAt, ...problemText] = (problem?.value || '').split('|');
  return { on: inventoryOn(), waiting: counts.waiting, failed, lastOk: last?.value || null, problem: problem ? { at: problemAt, text: problemText.join('|') } : null };
}
