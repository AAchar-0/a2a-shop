// Safaricom Daraja: "M-Pesa Express" (STK push = the PIN prompt on the customer's phone).
import { config } from './config.js';

let cached = { token: '', until: 0 };

async function call(path, { method = 'POST', headers = {}, body } = {}) {
  const r = await fetch(config.mpesa.baseUrl + path, {
    method, headers: { 'content-type': 'application/json', ...headers },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}
async function accessToken() {
  if (Date.now() < cached.until) return cached.token;
  const { consumerKey, consumerSecret } = config.mpesa;
  const { status, data } = await call('/oauth/v1/generate?grant_type=client_credentials', {
    method: 'GET', headers: { authorization: `Basic ${Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64')}` },
  });
  if (status !== 200 || !data.access_token) throw Object.assign(new Error('M-Pesa sign-in failed'), { definite: true });
  cached = { token: data.access_token, until: Date.now() + (Number(data.expires_in) - 60) * 1000 };
  return cached.token;
}
// Safaricom expects East Africa Time as YYYYMMDDHHmmss.
export const timestamp = (now = new Date()) => new Date(now.getTime() + 3 * 3600_000).toISOString().replace(/\D/g, '').slice(0, 14);
const password = (ts) => Buffer.from(config.mpesa.shortcode + config.mpesa.passkey + ts).toString('base64');

export async function stkPush({ amount, phone, ref }) {
  const token = await accessToken().catch((e) => { throw Object.assign(e, { definite: true }); }); // nothing was sent yet
  const ts = timestamp();
  const m = config.mpesa;
  const { status, data } = await call('/mpesa/stkpush/v1/processrequest', {
    headers: { authorization: `Bearer ${token}` },
    body: {
      BusinessShortCode: m.shortcode, Password: password(ts), Timestamp: ts, TransactionType: m.transactionType,
      Amount: amount, PartyA: phone, PartyB: m.till || m.shortcode, PhoneNumber: phone,
      CallBackURL: `${config.publicUrl}/api/pay/callback/${m.callbackSecret}/${ref}`,
      AccountReference: ref.slice(0, 12), TransactionDesc: 'A2A Shop',
    },
  });
  if (status === 200 && data.ResponseCode === '0' && data.CheckoutRequestID) return data.CheckoutRequestID;
  // A 4xx answer means "definitely not sent". Anything else is unknown, and unknown must not be treated as failed.
  throw Object.assign(new Error(data.errorMessage || data.ResponseDescription || `M-Pesa answered ${status}`), { definite: status >= 400 && status < 500 });
}

// Codes that clearly mean "no money moved": low balance, cancelled, wrong PIN, timeout and similar.
const FAILED = new Set(['1', '17', '1001', '1019', '1025', '1032', '1037', '2001', '9999']);
export async function stkQuery(checkoutId) {
  try {
    const token = await accessToken();
    const ts = timestamp();
    const { status, data } = await call('/mpesa/stkpushquery/v1/query', {
      headers: { authorization: `Bearer ${token}` },
      body: { BusinessShortCode: config.mpesa.shortcode, Password: password(ts), Timestamp: ts, CheckoutRequestID: checkoutId },
    });
    if (status !== 200 || data.ResultCode === undefined) return { state: 'unknown' };
    const code = String(data.ResultCode);
    if (code === '0') return { state: 'success' };
    return { state: FAILED.has(code) ? 'failed' : 'unknown', reason: String(data.ResultDesc || code).slice(0, 200) };
  } catch {
    return { state: 'unknown' };
  }
}
export const resetTokenCache = () => { cached = { token: '', until: 0 }; };
