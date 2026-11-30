// Exchange rates for prices in US dollars and British pounds.
// Source: https://www.exchangerate-api.com (free, no key; it publishes new rates about once a day).
import { config } from './config.js';
import { query, many } from './db.js';

// A rate outside these bounds is treated as a fault at the source and ignored.
const SANE = { USD: [50, 500], GBP: [70, 700] };

export async function getRates() {
  const rows = await many('SELECT code, kes::float AS kes, fetched_at FROM fx_rates');
  return {
    kes: Object.fromEntries(rows.map((r) => [r.code, r.kes])),
    updatedAt: rows.length ? rows[0].fetched_at : null,
  };
}

// Fetches new rates (at most about once an hour) and moves the shilling price of dollar and pound items with them.
export async function refreshRates({ force = false } = {}) {
  if (!force && (await many(`SELECT 1 FROM fx_rates WHERE fetched_at > now() - interval '55 minutes' LIMIT 1`)).length) return false;
  const r = await fetch(config.ratesUrl, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`rate service answered ${r.status}`);
  const data = await r.json();
  for (const [code, [low, high]] of Object.entries(SANE)) {
    const kes = 1 / Number(data?.rates?.[code]); // the service says how much of "code" one shilling buys
    if (data.result !== 'success' || !(kes >= low && kes <= high)) throw new Error(`unusable ${code} rate`);
    await query(`INSERT INTO fx_rates (code, kes) VALUES ($1, $2)
                 ON CONFLICT (code) DO UPDATE SET kes = EXCLUDED.kes, fetched_at = now()`, [code, kes.toFixed(6)]);
  }
  await query(`UPDATE items i SET price_kes = least(250000, greatest(1, round(i.price_amount * f.kes)))::int
                 FROM fx_rates f WHERE f.code = i.price_currency AND i.price_amount IS NOT NULL AND i.status <> 'removed'`);
  return true;
}
