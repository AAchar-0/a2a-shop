import cluster from 'node:cluster';
import { config } from './config.js';
import { pool, migrate } from './db.js';
import { createApp } from './app.js';
import { startListener, stopListener } from './events.js';
import { startJobs } from './jobs.js';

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
