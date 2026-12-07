// Paystack: one hosted payment page that offers card, M-Pesa and bank (PesaLink). Card numbers and PINs are typed on
// Paystack's own page and never reach this server. Paystack is licensed by the Central Bank of Kenya.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

export const paystackOn = () => config.pay.provider === 'paystack' && Boolean(config.paystack.secretKey);

async function call(path, { method = 'GET', body } = {}) {
  const r = await fetch(config.paystack.baseUrl + path, {
    method, headers: { authorization: `Bearer ${config.paystack.secretKey}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

// Only Paystack's own page is ever used as a place to send a customer.
export const PAY_URL = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.paystack\.com\/[A-Za-z0-9_\-./?=&%]{1,300}$/;

// The price always comes from our database. Paystack counts in cents: 100 cents = 1 shilling.
export async function initialize({ email, amountKes, ref }) {
  const { status, data } = await call('/transaction/initialize', {
    method: 'POST',
    body: { email, amount: String(Math.round(amountKes * 100)), currency: 'KES', reference: ref, callback_url: `${config.publicUrl}/api/pay/return` },
  });
  const url = data?.data?.authorization_url;
  if (status === 200 && data.status === true && typeof url === 'string' && PAY_URL.test(url)) return url;
  throw Object.assign(new Error(data.message || `Paystack answered ${status}`), { definite: status >= 400 && status < 500 && status !== 429 });
}

// "Did this reference really get paid?" Always asked of Paystack itself, never taken from the customer's browser.
export async function verify(ref) {
  try {
    const { status, data } = await call(`/transaction/verify/${encodeURIComponent(ref)}`);
    if (status === 404 || (status === 400 && /not found/i.test(String(data.message)))) return { state: 'abandoned' };
    const d = data?.data;
    if (status !== 200 || data.status !== true || !d || d.reference !== ref) return { state: 'unknown' };
    const s = String(d.status);
    if (s === 'success') return { state: 'success', amountKes: Number(d.amount) / 100, currency: String(d.currency), receipt: `PSK${Number(d.id)}` };
    if (s === 'failed' || s === 'reversed') return { state: 'failed', reason: String(d.gateway_response || s).slice(0, 200) };
    if (s === 'abandoned') return { state: 'abandoned' };
    return { state: 'unknown' }; // pending, ongoing, processing...
  } catch {
    return { state: 'unknown' };
  }
}

const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const sign = (key, ...parts) => { const h = createHmac('sha512', key); for (const p of parts) h.update(p); return h.digest('hex'); };

// Paystack signs every webhook with a secret that only they and we know. The newer header also carries a time,
// so a recorded message cannot be replayed later. The older header is accepted while Paystack still sends it.
export function webhookValid(raw, headers, nowMs = Date.now()) {
  if (!Buffer.isBuffer(raw)) return false;
  const { secretKey, webhookSecret } = config.paystack;
  const fresh = headers['paystack-signature'];
  if (fresh && webhookSecret) {
    const parts = String(fresh).split(',').map((p) => p.trim());
    const t = parts.find((p) => p.startsWith('t='))?.slice(2) || '';
    if (!/^\d{9,12}$/.test(t) || Math.abs(nowMs / 1000 - Number(t)) > 300) return false;
    const want = sign(webhookSecret, `${t}.`, raw);
    return parts.filter((p) => p.startsWith('v1=')).some((p) => same(p.slice(3).split(':').pop(), want));
  }
  const old = headers['x-paystack-signature'];
  return Boolean(old && secretKey && same(String(old), sign(secretKey, raw)));
}
