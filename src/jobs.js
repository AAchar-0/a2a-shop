// Background housekeeping.
import { query } from './db.js';
import { config } from './config.js';
import { reconcile } from './orders.js';
import { refreshRates } from './rates.js';
import { shareOut } from './turns.js';
import { syncInventory } from './inventory.js';

export async function sweep() {
  // Sold-out items are already hidden by the queries after the set number of days; this makes it permanent.
  await query(`UPDATE items SET status = 'removed', version = version + 1
                WHERE status = 'published' AND stock = 0 AND sold_out_at <= now() - make_interval(days => $1)`, [config.soldOutDays]);
  await query('DELETE FROM sessions WHERE expires_at < now()');
  await query('DELETE FROM email_tokens WHERE expires_at < now()');
  await query('DELETE FROM rate_limits WHERE window_ends < now()');
}
export function startJobs() {
  const safe = (name, fn) => () => fn().catch((e) => console.error(`${name} job:`, e.message));
  const timers = [setInterval(safe('payments', reconcile), 15_000), setInterval(safe('cleanup', sweep), 10 * 60_000), setInterval(safe('rates', refreshRates), 15 * 60_000), setInterval(safe('chat turns', shareOut), 15_000), setInterval(safe('inventory', syncInventory), 30_000)];
  safe('rates', refreshRates)();
  safe('cleanup', sweep)();
  return () => timers.forEach(clearInterval);
}
