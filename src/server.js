import cluster from 'node:cluster';
import { config } from './config.js';
import { pool, migrate } from './db.js';
import { createApp } from './app.js';
import { startListener, stopListener } from './events.js';
import { startJobs } from './jobs.js';

// Warnings for live settings that work but are easy to get wrong. They print once, when the server starts.
function checkLiveSettings() {
  if (!config.production) return;
  if (config.trustProxyHops === 0) {
    console.warn('WARNING: TRUST_PROXY_HOPS is 0. Behind a host such as Render every visitor can look like one person, so the limits would block everyone together. Set it to 1.');
  }
  try {
    const db = new URL(config.databaseUrl);
    const local = ['localhost', '127.0.0.1', '::1', '[::1]', 'db'].includes(db.hostname);
    const mode = db.searchParams.get('sslmode');
    if (!local && (!mode || mode === 'disable')) console.warn('WARNING: DATABASE_URL has no sslmode=require, so the connection to a remote database may not be encrypted.');
  } catch { /* the connection itself will report a bad address */ }
}
checkLiveSettings();

// WEB_CONCURRENCY > 1 runs one copy of the server per processor core.
if (cluster.isPrimary && config.workers > 1) {
  await migrate();
  await pool.end();
  for (let i = 0; i < config.workers; i++) cluster.fork();
  cluster.on('exit', (w, code) => { if (code !== 0) setTimeout(() => cluster.fork(), 1000); });
} else {
  await migrate();
  await startListener();
  const stopJobs = startJobs();
  const server = createApp().listen(config.port, () => console.log(`A2A Shop on ${config.publicUrl} (port ${config.port})`));
  server.headersTimeout = 15_000;  // drops "slow request" attacks
  server.requestTimeout = 30_000;
  const stop = async () => {
    stopJobs();
    server.close();
    await stopListener();
    await pool.end();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
