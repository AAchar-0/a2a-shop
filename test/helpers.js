// Test set-up: a real PostgreSQL database and a FAKE Safaricom (used only by tests; the app never contains it).
import http from 'node:http';
import { existsSync } from 'node:fs';

// A fake Paystack lives on the same fake server: ps.paid maps a reference to what Paystack would say about it.
const ps = { inits: [], paid: new Map(), fail: null };
// Fake map-search services: places.nominatim / places.photon map a search text to an answer; asked lists every search made.
const places = { nominatim: new Map(), photon: new Map(), asked: [], refuse: null };
const mpesa = { ps, places, query: { ResultCode: '0' }, push: null, pushes: [], server: null,
  rates: { result: 'success', rates: { USD: 1 / 130, GBP: 1 / 170 } } };
mpesa.server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (s, d) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (req.url === '/rates') return send(200, mpesa.rates); // made-up exchange rates
    if (req.url.startsWith('/oauth')) return send(200, { access_token: 't', expires_in: '3599' });
    if (req.url.startsWith('/search?') || req.url.startsWith('/api/?')) {
      const u = new URL(req.url, 'http://x');
      const q = u.searchParams.get('q');
      const which = req.url.startsWith('/search?') ? 'nominatim' : 'photon';
      places.asked.push(`${which}:${q}`);
      if (places.refuse) return send(places.refuse, {});
      const hit = places[which].get(q);
      if (which === 'nominatim') return send(200, hit ? [hit] : []);
      return send(200, { features: hit ? [hit] : [] });
    }
    if (req.url === '/transaction/initialize') {
      if (ps.fail) return send(...ps.fail);
      const b = JSON.parse(body);
      ps.inits.push({ ...b, authorization: req.headers.authorization });
      return send(200, { status: true, data: { authorization_url: 'https://checkout.paystack.com/acc123', access_code: 'acc123', reference: b.reference } });
    }
    if (req.url.startsWith('/transaction/verify/')) {
      const ref = decodeURIComponent(req.url.split('/').pop());
      const p = ps.paid.get(ref);
      if (!p) return send(404, { status: false, message: 'Transaction reference not found' });
      return send(200, { status: true, data: { reference: ref, status: 'success', amount: p.amount, currency: p.currency || 'KES', id: p.id ?? 1000 + ps.paid.size + [...ps.paid.keys()].indexOf(ref), gateway_response: 'Successful' } });
    }
    if (req.url.endsWith('processrequest')) {
      if (mpesa.push) return send(...mpesa.push);
      const b = JSON.parse(body);
      const id = `ws_CO_${mpesa.pushes.push(b)}_${Date.now()}`;
      b.id = id;
      return send(200, { ResponseCode: '0', CheckoutRequestID: id });
    }
    return send(200, mpesa.query);
  });
});
await new Promise((r) => mpesa.server.listen(0, r));

// A FAKE inventory API (tests only). It behaves like the real one: each reference is applied once, too few in stock is 409,
// and /api/sync/changes lists what changed since a cursor.
const INV_PASSWORD = 'test-inventory-password-0123456789';
const inventory = { server: null, products: new Map(), log: [], seq: 0, refs: new Map(), down: false, logins: 0, calls: [] };
inventory.set = (sku, quantity) => { inventory.products.set(sku, quantity); inventory.log.push({ sku, quantity, seq: (inventory.seq += 1) }); };
inventory.server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (s, d) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); };
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/auth/login') {
      const b = JSON.parse(body);
      if (b.username !== 'shop-service' || b.password !== INV_PASSWORD) return send(401, { title: 'Unauthorized' });
      inventory.logins += 1;
      return send(200, { token: 'inv-token', tokenType: 'Bearer', expiresInSeconds: 3600 });
    }
    if (req.headers.authorization !== 'Bearer inv-token') return send(401, { title: 'Unauthorized' });
    if (inventory.down) return send(503, { title: 'Down' });
    inventory.calls.push(`${req.method} ${url.pathname}`);
    if (url.pathname === '/api/sync/movements') {
      const m = JSON.parse(body);
      if (!inventory.products.has(m.sku)) return send(404, { title: 'Not found', detail: `No product with SKU ${m.sku}` });
      if (inventory.refs.has(m.reference)) return send(201, { resultingQuantity: inventory.products.get(m.sku), reference: m.reference });
      const left = inventory.products.get(m.sku) + (m.type === 'IN' ? m.quantity : -m.quantity);
      if (left < 0) return send(409, { title: 'Conflict', detail: `Not enough stock for ${m.sku}` });
      inventory.refs.set(m.reference, m);
      inventory.set(m.sku, left);
      return send(201, { resultingQuantity: left, reference: m.reference });
    }
    if (url.pathname === '/api/sync/catalog') {
      if (inventory.noCatalog) return send(404, { title: 'Not Found', detail: 'No static resource api/sync/catalog.' });
      return send(200, { items: [...inventory.products].map(([sku, quantity]) => ({ sku, name: `Product ${sku}`, description: `About ${sku}`, quantity })), more: false });
    }
    const stockOf = url.pathname.match(/^\/api\/sync\/stock\/(.+)$/);
    if (stockOf) {
      const sku = decodeURIComponent(stockOf[1]);
      if (inventory.noRoute) return send(404, { title: 'Not Found', detail: `No static resource api/sync/stock/${sku}.` }); // an inventory that lacks this door
      return inventory.products.has(sku) ? send(200, { sku, quantity: inventory.products.get(sku) }) : send(404, { title: 'Not found', detail: `No product with SKU ${sku}` });
    }
    if (url.pathname === '/api/sync/changes') {
      const after = Number((url.searchParams.get('after') || '0_0').split('_')[1] || 0);
      const items = inventory.log.filter((c) => c.seq > after).slice(0, Number(url.searchParams.get('size')) || 100);
      return send(200, { items: items.map(({ sku, quantity }) => ({ sku, quantity })), next: items.length ? `2026-01-01T00:00:00Z_${items.at(-1).seq}` : (url.searchParams.get('after') || '') });
    }
    return send(404, {});
  });
});
await new Promise((r) => inventory.server.listen(0, r));

// The tests ERASE their database, so they only ever use one whose name ends in "_test".
let testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl) {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const url = new URL(process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/a2a');
  url.pathname = '/a2a_test';
  testUrl = url.href;
}
if (!new URL(testUrl).pathname.endsWith('_test')) throw new Error('TEST_DATABASE_URL must name a database ending in _test');

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: testUrl, APP_KEY: Buffer.alloc(32, 7).toString('base64'), REQUIRE_VERIFIED_EMAIL: 'false', TRUST_PROXY_HOPS: '0', ACCESS_LOG_FILE: '', SOLD_OUT_DAYS: '3', MPESA_ENV: 'sandbox', MPESA_TILL: '',
  MPESA_BASE_URL: `http://127.0.0.1:${mpesa.server.address().port}`,
  RATES_URL: `http://127.0.0.1:${mpesa.server.address().port}/rates`,
  PLACE_NOMINATIM_URL: `http://127.0.0.1:${mpesa.server.address().port}`, PLACE_PHOTON_URL: `http://127.0.0.1:${mpesa.server.address().port}`,
  MPESA_CONSUMER_KEY: 'k', MPESA_CONSUMER_SECRET: 's', MPESA_SHORTCODE: '174379', MPESA_PASSKEY: 'p',
  MPESA_CALLBACK_SECRET: 'test-callback-secret-0123456789',
  INVENTORY_URL: `http://127.0.0.1:${inventory.server.address().port}`, INVENTORY_USER: 'shop-service', INVENTORY_PASSWORD: INV_PASSWORD,
});

const { config } = await import('../src/config.js');
const db = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const events = await import('../src/events.js');
const inventoryLink = await import('../src/inventory.js');
const crypto = await import('../src/security/crypto.js');

export async function start() {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  await events.startListener();
  const server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  config.publicUrl = base;
  return {
    base, db, mpesa, crypto, config, inventory, syncInventory: inventoryLink.syncInventory,
    async stop() { await events.stopListener(); server.closeAllConnections(); server.close(); mpesa.server.close(); inventory.server.close(); await db.pool.end(); },
  };
}

// A tiny browser: remembers cookies and the CSRF token.
// Sign-up needs a country, a county and the invisible human check; tests solve it the way a real page does.
async function humanFields(base) {
  const { createHash } = await import('node:crypto');
  const t = await (await fetch(`${base}/api/auth/human`)).json();
  for (let i = 0; ; i += 1) {
    const d = createHash('sha256').update(`${t.token}:${i}`).digest();
    if (d[0] === 0) return { country: 'Kenya', county: 'Nairobi', human: { token: t.token, answer: String(i), touches: 4 } };
  }
}
export function browser(base) {
  const jar = new Map();
  const b = {
    csrf: '',
    jar,
    async req(method, path, { body, file, type = 'image/png', headers = {} } = {}) {
      if (path === '/api/auth/register' && body && body.human === undefined) body = { ...(await humanFields(base)), ...body };
      const h = { origin: base, cookie: [...jar].map((c) => c.join('=')).join('; '), 'x-csrf-token': b.csrf, ...headers };
      if (body) h['content-type'] = 'application/json';
      if (file) h['content-type'] = type;
      const r = await fetch(base + path, { method, headers: h, redirect: 'manual', body: file || (body && (typeof body === 'string' ? body : JSON.stringify(body))) });
      for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); v ? jar.set(k, v) : jar.delete(k); }
      const buf = Buffer.from(await r.arrayBuffer());
      let data = buf;
      if (r.headers.get('content-type')?.includes('json')) data = JSON.parse(buf);
      if (data?.csrf) b.csrf = data.csrf;
      return { status: r.status, data, headers: r.headers };
    },
    get: (p, o) => b.req('GET', p, o), post: (p, body, o) => b.req('POST', p, { body, ...o }), put: (p, body, o) => b.req('PUT', p, { body, ...o }), patch: (p, body, o) => b.req('PATCH', p, { body, ...o }), del: (p) => b.req('DELETE', p),
  };
  return b;
}
