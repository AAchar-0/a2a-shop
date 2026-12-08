// Routes for deliveries: notifications, tracking, the deliverer's page, the handover and the customer-deliverer chat.
import { Router } from 'express';
import { query, one, many, tx } from '../db.js';
import { client, staff, audit, checkRole } from '../auth.js';
import { limit, hit } from '../security/http.js';
import * as v from '../security/validate.js';
import { publish } from '../events.js';
import { twoNames, codeFor, onDuty, claim, handover, arrive, delivered, deliveryCodeFor, markReady, setLocation, clearLocation, notify, MAX_JOBS } from '../delivery.js';
import { config } from '../config.js';

export const delivery = Router();

const first = (name) => String(name || '').trim().split(/\s+/)[0] || '';
const coords = (b) => {
  const { lat, lon } = b || {};
  if (typeof lat !== 'number' || typeof lon !== 'number' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) throw new v.HttpError(400, 'That location is not valid');
  return { lat, lon };
};
const isDeliverer = (u) => u.roles.includes('deliverer');
const courier = [staff, (req, res, next) => { if (!isDeliverer(req.user)) throw new v.HttpError(403, 'This page is for deliverers.'); next(); }];
const watcher = [staff, (req, res, next) => { if (req.user.role !== 'owner' && !req.user.roles.includes('supervisor')) throw new v.HttpError(403, 'This page is for supervisors.'); next(); }];

// ---------- notifications (the bell) ----------
const bell = (base, who) => {
  delivery.get(`${base}`, ...who, async (req, res) => {
    const items = await many(`SELECT id, title, body, link, read_at IS NULL AS unread, created_at AS "createdAt" FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 30`, [req.user.id]);
    res.json({ unread: items.filter((n) => n.unread).length, items });
  });
  delivery.post(`${base}/read`, ...who, async (req, res) => {
    await query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
    res.sendStatus(204);
  });
};
bell('/api/notifications', [client]);
bell('/api/admin/notifications', [staff]);

// ---------- the nearest place name for a location (OpenStreetMap's free lookup) ----------
const placeCache = new Map();
// A place the customer typed: where it is on the map, so they get the same preview as with their live location.
const searchCache = new Map();
const UA = () => ({ 'user-agent': `A2AShop/1.0 (${config.publicUrl})`, 'accept-language': 'en' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// OpenStreetMap's free service allows about one question a second, so ours are spaced out (and skipped if the queue is long).
let nextSlot = 0;
async function slot() {
  const wait = Math.max(0, nextSlot - Date.now());
  if (wait > 6000) return false;
  nextSlot = Math.max(Date.now(), nextSlot) + config.place.gapMs;
  if (wait) await sleep(wait);
  return true;
}
const NAMED = /\b(school|academy|campus|university|college|institute|hospital|clinic|church|mosque|mall|market|stage|stage|hotel|plaza|estate|sacco|bank|station|centre|center|apartments?|gardens?|court|towers?|stadium|airport|polytechnic)\b/i;
// People write places in many orders ("Kawangware, Daggoreti Road, Highpeak Preparatory Academy"), and the search wants one
// matching name. So if the text as written finds nothing, other forms of the same text are tried: reversed, and the named place
// (a school, campus...) alone or with each other part.
export function placeVariants(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  const parts = t.split(',').map((s) => s.trim()).filter(Boolean);
  const out = [t];
  if (parts.length > 1) {
    out.push([...parts].reverse().join(', '));
    const named = parts.filter((p) => NAMED.test(p));
    for (const n of named.length ? named : [parts.reduce((a, b) => (b.length > a.length ? b : a))]) {
      out.push(n);
      for (const other of parts.filter((p) => p !== n).slice(0, 2)) out.push(`${n}, ${other}`);
    }
  } else if (NAMED.test(t) && !/kenya/i.test(t)) out.push(`${t}, Kenya`);
  return [...new Set(out.map((s) => s.slice(0, 200)))].slice(0, 5);
}
const rounded = (n) => Number(Number(n).toFixed(6));
async function nominatimSearch(q, cc, stat) {
  if (!(await slot())) { stat.skipped = true; return null; }
  try {
    const r = await fetch(`${config.place.nominatim}/search?format=jsonv2&limit=3&addressdetails=1&countrycodes=${cc}&q=${encodeURIComponent(q)}`, { headers: UA(), signal: AbortSignal.timeout(4000) });
    if (!r.ok) { stat.refused = r.status; console.error(`place search (nominatim) answered ${r.status}`); return null; }
    stat.answered = true;
    const [h1] = await r.json();
    return h1 ? { found: true, lat: rounded(h1.lat), lon: rounded(h1.lon), name: String(h1.display_name || '').split(',').slice(0, 3).join(',').slice(0, 120), specific: Number(h1.place_rank) >= 28 } : null;
  } catch (e) { stat.refused ||= 'error'; console.error(`place search (nominatim): ${e.message}`); return null; }
}
// Photon forgives spelling mistakes and word breaks ("Highpeak" or "High Peak"). It is the second try.
const SPECIFIC_KEYS = new Set(['amenity', 'building', 'shop', 'tourism', 'office', 'leisure', 'craft', 'healthcare', 'historic', 'man_made', 'aeroway', 'railway']);
async function photonSearch(q, cc, stat) {
  try {
    const r = await fetch(`${config.place.photon}/api/?q=${encodeURIComponent(q)}&limit=5&lang=en&lat=-1.2921&lon=36.8219`, { headers: UA(), signal: AbortSignal.timeout(4000) });
    if (!r.ok) { stat.refused = r.status; console.error(`place search (photon) answered ${r.status}`); return null; }
    stat.answered = true;
    const hit2 = ((await r.json()).features || []).find((f) => String(f.properties?.countrycode || '').toLowerCase() === cc && Array.isArray(f.geometry?.coordinates));
    if (!hit2) return null;
    const p = hit2.properties;
    const [lon, lat] = hit2.geometry.coordinates;
    return { found: true, lat: rounded(lat), lon: rounded(lon), name: [p.name, p.street, p.district || p.locality, p.city].filter(Boolean).slice(0, 3).join(', ').slice(0, 120) || 'That place', specific: SPECIFIC_KEYS.has(p.osm_key) || Boolean(p.housenumber) };
  } catch (e) { stat.refused ||= 'error'; console.error(`place search (photon): ${e.message}`); return null; }
}
async function findTyped(req, res) {
  const text = v.str(req.query.q, 'Place', { min: 3, max: 300 });
  const cc = /^[a-z]{2}$/i.test(req.query.cc || '') ? req.query.cc.toLowerCase() : 'ke';
  const key = `${cc}:${text.toLowerCase()}`;
  if (searchCache.has(key)) return res.json(searchCache.get(key));
  let found = { found: false };
  const stat = {};
  if (config.place.enabled) {
    const allowed = await hit('place-global', 60, 60).then(() => true, () => false); // stays under the free services' fair-use limits
    if (!allowed) stat.skipped = true;
    const deadline = Date.now() + 12_000;
    const variants = placeVariants(text);
    for (const q of allowed ? variants.slice(0, 3) : []) {
      if (Date.now() > deadline) break;
      found = (await nominatimSearch(q, cc, stat)) || found;
      if (found.found) break;
    }
    // The second service gets the text as written, then the named place alone.
    for (const q of allowed ? [variants[0], variants[2] || variants[1]].filter((q, i, a) => q && a.indexOf(q) === i) : []) {
      if (found.found || Date.now() > deadline) break;
      found = (await photonSearch(q, cc, stat)) || found;
    }
    // "busy" means the services themselves failed (blocked, slow), which is different from "no such place".
    if (!found.found && !stat.answered && (stat.refused || stat.skipped)) found = { found: false, busy: true };
  }
  if (searchCache.size > 500) searchCache.clear();
  if (found.found) searchCache.set(key, found);
  res.json(found);
}
delivery.get('/api/place', client, limit('place', 20, 60), async (req, res) => {
  if (req.query.q) return findTyped(req, res);
  const lat = Number(req.query.lat), lon = Number(req.query.lon);
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) throw new v.HttpError(400, 'That location is not valid');
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  if (placeCache.has(key)) return res.json(placeCache.get(key));
  let name = null, specific = false;
  if (config.place.enabled) {
    try {
      await hit('place-global', 60, 60); // stays under the free service's fair-use limit
      if (!(await slot())) throw new Error('busy');
      const r = await fetch(`${config.place.nominatim}/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lon}`,
        { headers: UA(), signal: AbortSignal.timeout(4000) });
      if (r.ok) {
        const j = await r.json();
        const a = j.address || {};
        specific = Number(j.place_rank) >= 28;
        const parts = [a.house_number && a.road ? `${a.house_number} ${a.road}` : a.road || a.neighbourhood || j.name, a.suburb || a.city_district, a.city || a.town || a.village || a.county].filter(Boolean);
        name = [...new Set(parts)].join(', ').slice(0, 120) || null;
      }
    } catch { /* no name; the map still works */ }
  }
  if (placeCache.size > 500) placeCache.clear();
  if (name) placeCache.set(key, { name, specific });
  res.json({ name, specific });
});

// ---------- the customer: tracking and chat ----------
const myOrder = async (userId, ref) => {
  const o = await one(`SELECT o.id, o.ref, o.dispatch, o.lat, o.lon, o.deliver_nonce, o.arrived_at, i.title, d.contact_phone AS dphone, h.name AS handler, d.name AS deliverer, d.id AS "delivererId", d.lat AS dlat, d.lon AS dlon, d.located_at AS dat
      FROM orders o JOIN items i ON i.id = o.item_id LEFT JOIN users h ON h.id = o.handler_id LEFT JOIN users d ON d.id = o.deliverer_id
     WHERE o.ref = $1 AND o.user_id = $2`, [String(ref), userId]);
  if (!o) throw new v.HttpError(404, 'Order not found');
  return o;
};
delivery.get('/api/orders/:ref/track', client, async (req, res) => {
  const o = await myOrder(req.user.id, req.params.ref);
  const out = o.dispatch === 'out';
  res.json({
    ref: o.ref, title: o.title, dispatch: o.dispatch,
    handler: o.dispatch === 'none' ? null : twoNames(o.handler),
    deliverer: ['out', 'delivered'].includes(o.dispatch) ? twoNames(o.deliverer) : null, // shown only after it has left the store
    courier: out && o.dlat !== null && Date.now() - new Date(o.dat).getTime() < 10 * 60_000 ? { lat: o.dlat, lon: o.dlon, at: o.dat } : null,
    destination: o.lat !== null ? { lat: o.lat, lon: o.lon } : null,
    canChat: out,
    delivererPhone: out ? o.dphone : null,                     // the customer may call the deliverer; never the other way round
    arrived: out && Boolean(o.arrived_at),
    deliveryCode: out && o.deliver_nonce ? deliveryCodeFor(o) : null,
  });
});
const orderChat = async (orderId, after) => many(
  `SELECT m.id, m.sender_id AS "senderId", u.name AS "senderName", m.body, m.created_at AS "createdAt" FROM order_messages m JOIN users u ON u.id = m.sender_id
    WHERE m.order_id = $1 AND m.id > $2 ORDER BY m.id DESC LIMIT 100`, [orderId, after]).then((r) => r.reverse());
async function postOrderChat(order, senderId, toUserId, body, link) {
  await tx(async (db) => {
    const { rows: [recent] } = await db.query(`SELECT 1 FROM order_messages WHERE order_id = $1 AND sender_id = $2 AND created_at > now() - interval '5 minutes' LIMIT 1`, [order.id, senderId]);
    await db.query('INSERT INTO order_messages (order_id, sender_id, body) VALUES ($1,$2,$3)', [order.id, senderId, body]);
    if (!recent) await notify(db, toUserId, 'New message about your order', `Order ${order.ref}`, link); // one alert per burst of messages
    await publish({ type: 'order', clientId: toUserId }, db);
  });
}
delivery.get('/api/orders/:ref/chat', client, async (req, res) => {
  const o = await myOrder(req.user.id, req.params.ref);
  if (!o.delivererId || !['out', 'delivered'].includes(o.dispatch)) throw new v.HttpError(403, 'You can chat once your order has left the store.');
  res.json(await orderChat(o.id, req.query.after ? v.id(req.query.after) : 0));
});
delivery.post('/api/orders/:ref/chat', client, limit('order-chat', 30, 60), async (req, res) => {
  const o = await myOrder(req.user.id, req.params.ref);
  if (o.dispatch !== 'out') throw new v.HttpError(403, 'You can chat while your order is on its way.');
  await postOrderChat(o, req.user.id, o.delivererId, v.str(req.body.body, 'Message', { min: 1, max: 500, multiline: true }), '#/deliveries');
  res.sendStatus(204);
});

// ---------- the admin who prepares the order ----------
delivery.post('/api/admin/orders/:id/ready', staff, limit('order-action', 60, 600), async (req, res) => {
  checkRole(req.user, 'delivery');
  const o = await one('SELECT id, handler_id FROM orders WHERE id = $1', [v.id(req.params.id)]);
  if (!o || !(await tx((db) => markReady(db, o, req.user)))) throw new v.HttpError(409, 'This order is not waiting to be packed, or it is another admin\'s.');
  await audit(req, 'order.ready', o.id);
  res.sendStatus(204);
});
delivery.post('/api/admin/orders/:id/handover', staff, limit('handover', 20, 600), async (req, res) => {
  checkRole(req.user, 'delivery');
  const r = await handover(req.user, v.id(req.params.id), req.body.code);
  if (r.error) throw new v.HttpError(r.locked ? 423 : 409, r.error);
  await audit(req, 'order.handover', req.params.id);
  res.sendStatus(204);
});

// ---------- the deliverer ----------
delivery.post('/api/admin/courier/location', ...courier, limit('courier-location', 40, 60), async (req, res) => {
  const { lat, lon } = coords(req.body);
  await setLocation(req.user.id, lat, lon);
  res.sendStatus(204);
});
delivery.post('/api/admin/courier/off', ...courier, async (req, res) => { await clearLocation(req.user.id); res.sendStatus(204); });
delivery.get('/api/admin/courier/jobs', ...courier, async (req, res) => {
  const me = await one('SELECT located_at, lat, lon, contact_phone FROM users WHERE id = $1', [req.user.id]);
  const on = onDuty(me);
  const fields = `o.id, o.ref, o.dispatch, o.delivery, o.lat, o.lon, i.title, h.name AS handler, c.name AS customer, o.code_nonce, o.arrived_at`;
  const rows = await many(`SELECT ${fields} FROM orders o JOIN items i ON i.id = o.item_id JOIN users c ON c.id = o.user_id LEFT JOIN users h ON h.id = o.handler_id
      WHERE (o.deliverer_id = $1 AND o.dispatch IN ('assigned','out')) OR ($2 AND o.dispatch = 'ready' AND o.deliverer_id IS NULL) ORDER BY o.id LIMIT 60`, [req.user.id, on]);
  const shape = (o) => ({ id: o.id, ref: o.ref, dispatch: o.dispatch, title: o.title, handler: twoNames(o.handler), customer: first(o.customer),
    delivery: o.delivery, lat: o.lat, lon: o.lon, arrived: Boolean(o.arrived_at), code: on && o.dispatch === 'assigned' ? codeFor(o) : null });
  res.json({ onDuty: on, max: MAX_JOBS, phone: me.contact_phone || '', mine: rows.filter((o) => o.dispatch !== 'ready').map(shape), open: rows.filter((o) => o.dispatch === 'ready').map(shape) });
});
delivery.post('/api/admin/courier/orders/:id/claim', ...courier, limit('claim', 30, 600), async (req, res) => {
  const r = await claim(req.user.id, v.id(req.params.id));
  if (r.error) throw new v.HttpError(409, r.error);
  await audit(req, 'order.claimed', req.params.id);
  res.sendStatus(204);
});
delivery.post('/api/admin/courier/orders/:id/arrived', ...courier, limit('arrived', 30, 600), async (req, res) => {
  if (!(await arrive(req.user.id, v.id(req.params.id)))) throw new v.HttpError(409, 'This order is not out with you.');
  await audit(req, 'order.arrived', req.params.id);
  res.sendStatus(204);
});
delivery.post('/api/admin/courier/orders/:id/delivered', ...courier, limit('delivered', 30, 600), async (req, res) => {
  const r = await delivered(req.user.id, v.id(req.params.id), req.body.code);
  if (r.error) throw new v.HttpError(r.status, r.error);
  await audit(req, 'order.delivered', req.params.id);
  res.sendStatus(204);
});
// The deliverer's own phone number, which customers see while their order is on its way.
delivery.get('/api/admin/courier/phone', ...courier, async (req, res) => res.json({ phone: (await one('SELECT contact_phone FROM users WHERE id = $1', [req.user.id]))?.contact_phone || '' }));
delivery.post('/api/admin/courier/phone', ...courier, limit('courier-phone', 10, 600), async (req, res) => {
  const p = v.phone(req.body.phone);
  await query('UPDATE users SET contact_phone = $2 WHERE id = $1', [req.user.id, p]);
  res.sendStatus(204);
});
// The customer can change where their order goes until the deliverer has collected it from the shop.
delivery.patch('/api/orders/:ref/location', client, limit('order-location', 20, 600), async (req, res) => {
  const text = v.str(req.body.delivery, 'Delivery details', { min: 3, max: 300, multiline: true });
  const where = req.body.location ? coords(req.body.location) : null;
  const done = await query(
    `UPDATE orders SET delivery = $3, lat = $4, lon = $5
      WHERE user_id = $2 AND delivery_mode = 'physical' AND status IN ('pending', 'paid') AND coalesce(dispatch, 'none') IN ('none', 'new', 'ready', 'assigned')
        AND (ref = $1 OR (batch_ref IS NOT NULL AND batch_ref = (SELECT batch_ref FROM orders WHERE ref = $1 AND user_id = $2)))`,
    [String(req.params.ref), req.user.id, text, where?.lat ?? null, where?.lon ?? null]);
  if (!done.rowCount) throw new v.HttpError(409, 'The deliverer has already collected this order, so the location can no longer be changed.');
  res.sendStatus(204);
});

// ---------- in-shop voice call ----------
// Only the customer and the deliverer of an order that is on its way can call each other, and only through the shop:
// neither sees the other's phone number. The server passes the set-up messages along; the voice goes phone to phone.
const KINDS = ['offer', 'answer', 'ice', 'hangup'];
const callSides = async (where, params) => {
  const o = await one(`SELECT id, ref, user_id AS "clientId", deliverer_id AS "delivererId" FROM orders WHERE ${where} AND dispatch = 'out'`, params);
  if (!o) throw new v.HttpError(409, 'Calling works while your order is on its way.');
  return o;
};
const callApi = (path, auth, find) => {
  // GET .../ice: the servers the phones use to find each other.
  delivery.get(`${path}/ice`, ...auth, async (req, res) => {
    await find(req);
    const { turnUrls, turnUser, turnPass } = config.call;
    const servers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
    if (turnUrls.length) servers.push({ urls: turnUrls, username: turnUser, credential: turnPass });
    res.json({ servers, relayOnly: turnUrls.length > 0 }); // with a relay, the phones never see each other's internet address
  });
  // GET .../call?after=N: messages for me from the other side, from the last minute only.
  delivery.get(path, ...auth, limit('call-poll', 200, 60), async (req, res) => {
    const { me } = await find(req);
    const after = Math.max(0, Number.parseInt(req.query.after, 10) || 0);
    const rows = await many(`SELECT id, kind, payload FROM call_signals WHERE to_user = $1 AND id > $2 AND created_at > now() - interval '60 seconds' ORDER BY id LIMIT 50`, [me.id, after]);
    res.set('Cache-Control', 'no-store');
    res.json({ signals: rows.map((r) => ({ id: r.id, kind: r.kind, payload: JSON.parse(r.payload) })) });
  });
  delivery.post(path, ...auth, limit('call-send', 200, 60), async (req, res) => {
    const { me, other, orderId, ref, ring } = await find(req);
    if (!KINDS.includes(req.body.kind)) throw new v.HttpError(400, 'Unknown call message');
    const payload = JSON.stringify(req.body.payload && typeof req.body.payload === 'object' ? req.body.payload : {});
    if (payload.length > 8000) throw new v.HttpError(400, 'That call message is too large');
    await query('INSERT INTO call_signals (order_id, from_user, to_user, kind, payload) VALUES ($1, $2, $3, $4, $5)', [orderId, me.id, other, req.body.kind, payload]);
    if (req.body.kind === 'offer' && ring) await notify({ query }, other, ring.title, ring.body, ring.link);
    else if (req.body.kind === 'offer' && ref) await notify({ query }, other, 'Your deliverer is calling', 'Open your order to answer the call.', `#/track/${ref}`);
    if (Math.random() < 0.02) await query(`DELETE FROM call_signals WHERE created_at < now() - interval '10 minutes'`);
    res.sendStatus(204);
  });
};
callApi('/api/orders/:ref/call', [client], async (req) => {
  const o = await callSides('ref = $1 AND user_id = $2', [String(req.params.ref), req.user.id]);
  if (!o.delivererId) throw new v.HttpError(409, 'Calling works while your order is on its way.');
  return { me: req.user, other: o.delivererId, orderId: o.id, ref: null }; // the deliverer is already on the page; only the customer needs a nudge
});
callApi('/api/admin/courier/orders/:id/call', courier, async (req) => {
  const o = await callSides('id = $1 AND deliverer_id = $2', [v.id(req.params.id), req.user.id]);
  return { me: req.user, other: o.clientId, orderId: o.id, ref: o.ref };
});

// Staff calls: the main admin and supervisors can call any active staff member (never a customer), and that person can answer.
// Only they can START a call; everyone else can only answer. The call goes through the shop like all the others.
const leads = (u) => u.role === 'owner' || (u.roles || []).includes('supervisor');
callApi('/api/admin/staff/:id/call', [staff], async (req) => {
  const other = await one(`SELECT id, role, roles FROM users WHERE id = $1 AND kind = 'staff' AND status = 'active'`, [v.id(req.params.id)]);
  if (!other || String(other.id) === String(req.user.id)) throw new v.HttpError(404, 'That person is not available.');
  if (!leads(req.user) && !leads(other)) throw new v.HttpError(403, 'Only the main admin and supervisors can call admins.');
  if (req.method === 'POST' && req.body?.kind === 'offer' && !leads(req.user)) throw new v.HttpError(403, 'Only the main admin and supervisors can start a call.');
  return { me: req.user, other: other.id, orderId: null, ref: null, ring: { title: `${req.user.name} is calling you`, body: 'Open this to answer the call.', link: `#/call/${req.user.id}` } };
});

const jobOrder = async (userId, id) => {
  const o = await one(`SELECT id, ref, user_id AS "clientId", dispatch FROM orders WHERE id = $1 AND deliverer_id = $2`, [v.id(id), userId]);
  if (!o) throw new v.HttpError(404, 'Order not found');
  return o;
};
delivery.get('/api/admin/courier/orders/:id/chat', ...courier, async (req, res) => {
  const o = await jobOrder(req.user.id, req.params.id);
  res.json(await orderChat(o.id, req.query.after ? v.id(req.query.after) : 0));
});
delivery.post('/api/admin/courier/orders/:id/chat', ...courier, limit('order-chat', 30, 60), async (req, res) => {
  const o = await jobOrder(req.user.id, req.params.id);
  if (o.dispatch !== 'out') throw new v.HttpError(403, 'You can chat once the order has left the store.');
  await postOrderChat(o, req.user.id, o.clientId, v.str(req.body.body, 'Message', { min: 1, max: 500, multiline: true }), `#/track/${o.ref}`);
  res.sendStatus(204);
});

// ---------- supervisors and the main admin: who is where, and every order's state ----------
delivery.get('/api/admin/tracking', ...watcher, async (req, res) => {
  const couriers = await many(
    `SELECT u.id, u.name, u.lat, u.lon, u.located_at AS "locatedAt", (u.located_at > now() - interval '2 minutes') AS "onDuty",
            (SELECT count(*)::int FROM orders x WHERE x.deliverer_id = u.id AND x.dispatch IN ('assigned','out')) AS jobs
       FROM users u WHERE u.kind = 'staff' AND u.status = 'active' AND 'deliverer' = ANY(u.roles) ORDER BY u.name LIMIT 200`);
  const orders = await many(
    `SELECT o.id, o.ref, o.dispatch, i.title, h.name AS handler, d.name AS deliverer, c.name AS customer, o.created_at AS "createdAt", o.ready_at AS "readyAt",
            o.assigned_at AS "assignedAt", o.left_at AS "leftAt", o.delivered_at AS "deliveredAt"
       FROM orders o JOIN items i ON i.id = o.item_id JOIN users c ON c.id = o.user_id LEFT JOIN users h ON h.id = o.handler_id LEFT JOIN users d ON d.id = o.deliverer_id
      WHERE o.dispatch <> 'none' AND (o.dispatch <> 'delivered' OR o.delivered_at > now() - interval '24 hours') ORDER BY o.id DESC LIMIT 300`);
  res.json({ couriers: couriers.map((c) => ({ ...c, locatedAt: c.onDuty ? c.locatedAt : c.locatedAt, lat: c.onDuty ? c.lat : null, lon: c.onDuty ? c.lon : null })),
    orders: orders.map((o) => ({ ...o, customer: first(o.customer) })) });
});
