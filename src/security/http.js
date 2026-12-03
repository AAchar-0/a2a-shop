// Protections applied to web requests: headers, cross-site request checks, rate limits, access log.
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from '../config.js';
import { query, one } from '../db.js';
import { HttpError } from './validate.js';
import { sha256 } from './crypto.js';

export function securityHeaders(req, res, next) {
  res.set({
    // Content Security Policy: only our own scripts and styles may run, which blocks most injected code (XSS).
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self'; frame-src https://www.openstreetmap.org; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(self), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  if (config.production) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// CSRF (Cross-Site Request Forgery) defence, part 1: changes must come from our own pages.
// Part 2 is the secret token checked in auth.js.
export function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  const site = req.get('sec-fetch-site');
  if ((origin && origin !== config.publicUrl) || (site && site !== 'same-origin')) {
    return next(new HttpError(403, 'Request blocked: it did not come from this shop'));
  }
  // Without an Origin header, require a custom header, which other websites cannot add.
  if (!origin && !req.get('x-requested-with')) return next(new HttpError(403, 'Request blocked'));
  next();
}

// Counters live in the database, so limits still work with several server copies.
export async function hit(key, max, seconds) {
  const row = await one(
    `INSERT INTO rate_limits AS r (key, hits, window_ends) VALUES ($1, 1, now() + make_interval(secs => $2))
     ON CONFLICT (key) DO UPDATE SET
       hits = CASE WHEN r.window_ends < now() THEN 1 ELSE r.hits + 1 END,
       window_ends = CASE WHEN r.window_ends < now() THEN now() + make_interval(secs => $2) ELSE r.window_ends END
     RETURNING hits`, [key, seconds]);
  if (row.hits > max) throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
}
export const clearHits = (key) => query('DELETE FROM rate_limits WHERE key = $1', [key]);

// Stops one person's inbox being flooded with emails from this shop, even by an attacker using many addresses.
// It is checked for every request, whether or not the account exists, and it never changes what the visitor
// is told, so it cannot be used to find out which emails have accounts. When the budget is used up the email
// is simply not sent. The address is stored only as a hash.
export async function mailBudget(email, max = 5, seconds = 3600) {
  try {
    await hit(`mail:${sha256(email)}`, max, seconds);
    return true;
  } catch (e) {
    if (e.status === 429) return false;
    throw e;
  }
}

export const limit = (name, max, seconds) => async (req, res, next) => {
  await hit(`${name}:${req.user?.id ?? req.ip}`, max, seconds);
  next();
};

// A simple in-memory flood guard per address (cheap: no database work for abusive traffic).
export function floodGuard(max = 1500, windowMs = 60_000) {
  const buckets = new Map(); // each guard counts on its own
  setInterval(() => buckets.clear(), windowMs).unref();
  return (req, res, next) => {
    const n = (buckets.get(req.ip) || 0) + 1;
    buckets.set(req.ip, n);
    if (n > max) return res.status(429).set('Retry-After', '60').json({ error: 'Too many requests' });
    next();
  };
}

// Access log: the common web server format, plus the response time in milliseconds.
// ip - - [28/Nov/2026:10:15:32 +0000] "GET /api/items HTTP/1.1" 200 1532 18
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');
export function logLine(ip, method, path, status, bytes, ms, d = new Date()) {
  const time = `${two(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${d.getUTCFullYear()}:${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000`;
  // Query strings and the M-Pesa callback secret are never written to logs.
  const clean = path.split('?')[0].replace(/^(\/api\/pay\/callback\/)[^/]+/, '$1hidden').replace(/[\s"\\]/g, '_').slice(0, 200);
  return `${ip || '-'} - - [${time}] "${method} ${clean} HTTP/1.1" ${status} ${bytes || '-'} ${ms}`;
}

export function accessLog() {
  let file;
  if (config.accessLogFile) {
    mkdirSync(dirname(config.accessLogFile), { recursive: true });
    file = createWriteStream(config.accessLogFile, { flags: 'a' });
  }
  return (req, res, next) => {
    const start = performance.now();
    const path = req.originalUrl;
    const ip = req.ip;
    res.on('finish', () => {
      const line = logLine(ip, req.method, path, res.statusCode, Number(res.getHeader('content-length')) || 0, Math.round(performance.now() - start));
      if (process.env.NODE_ENV !== 'test') process.stdout.write(`${line}\n`);
      file?.write(`${line}\n`);
    });
    next();
  };
}
