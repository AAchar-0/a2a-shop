import express from 'express';
import compression from 'compression';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { one } from './db.js';
import { securityHeaders, sameOrigin, floodGuard, accessLog } from './security/http.js';
import { accounts } from './routes/accounts.js';
import { shop, mpesaCallback, paystackRoutes } from './routes/shop.js';
import { admin } from './routes/admin.js';
import { delivery } from './routes/delivery.js';
import { offers } from './routes/offers.js';
import { deals } from './routes/deals.js';
import { inventory } from './routes/inventory.js';
import { assistant } from './routes/assistant.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops); // how many proxies sit in front (for the visitor's real address)
  app.set('query parser', 'simple');

  app.use(accessLog(), securityHeaders);
  app.use(compression({ filter: (req, res) => !String(res.getHeader('content-type')).startsWith('text/event-stream') && compression.filter(req, res) }));
  app.get('/health', async (req, res) => { await one('SELECT 1'); res.json({ ok: true }); });
  // Pages and scripts are rechecked every 5 minutes (they have no version in their name). Libraries, place lists and pictures
  // never change under the same name, so browsers keep them for a week.
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url)), {
    maxAge: config.production ? '5m' : 0,
    setHeaders: (res, file) => { if (config.production && /[\\/](vendor|data|img)[\\/]/.test(file)) res.setHeader('Cache-Control', 'public, max-age=604800'); },
  }));

  app.use(express.json({ limit: '32kb', verify: (req, res, buf) => { if (req.url.startsWith('/api/pay/paystack/')) req.rawBody = buf; } })); // the webhook signature covers the exact bytes
  app.use(paystackRoutes); // Paystack is not a browser either
  app.use(mpesaCallback); // Safaricom is not a browser, so it comes before the browser-origin check
  app.use(floodGuard(), sameOrigin);
  app.use((req, res, next) => {
    req.body ??= {};
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(accounts, shop, assistant, delivery, offers, deals, inventory, admin);

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  // Errors: say what the visitor needs to know; keep internal details in the server log only.
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500 && !err.expose) console.error(err.stack || err);
    const message = err.expose && err.type === undefined ? err.message
      : status === 413 ? 'That upload is too large' : status < 500 ? 'Request not understood' : 'Something went wrong. Please try again.';
    if (res.headersSent) return res.end();
    res.status(status).json(err.expose && err.extra ? { error: message, ...err.extra } : { error: message });
  });
  return app;
}
