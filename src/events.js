// Live updates (Server-Sent Events). PostgreSQL LISTEN/NOTIFY carries a signal between server copies,
// so a message sent through one copy reaches a browser connected to another.
import pg from 'pg';
import { config } from './config.js';
import { query } from './db.js';

const streams = new Set(); // { res, userId, kind }
let listener;

export const publish = (event, db = { query }) => db.query("SELECT pg_notify('a2a', $1)", [JSON.stringify(event)]);

const close = (s) => { streams.delete(s); s.res.end(); }; // forget it first, then end it

function deliver(event) {
  for (const s of streams) {
    if (event.type === 'revoke') {
      if (s.userId === event.userId) close(s);
    } else if (!s.res.writableEnded && (s.kind === 'staff' || s.userId === event.clientId)) {
      s.res.write(`data: ${JSON.stringify({ type: event.type, clientId: event.clientId })}\n\n`);
    }
  }
}

export async function startListener() {
  listener = new pg.Client({ connectionString: config.databaseUrl });
  listener.on('notification', (n) => deliver(JSON.parse(n.payload)));
  listener.on('error', (e) => {
    console.error('live updates lost, reconnecting:', e.message);
    setTimeout(() => startListener().catch(console.error), 2000).unref();
  });
  await listener.connect();
  await listener.query('LISTEN a2a');
}
export async function stopListener() {
  for (const s of streams) close(s);
  await listener?.end();
}

export function openStream(req, res, onPing) {
  const mine = [...streams].filter((s) => s.userId === req.user.id);
  if (mine.length >= 4) close(mine[0]); // limit open tabs per person
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  res.write('retry: 5000\n\n');
  const stream = { res, userId: req.user.id, kind: req.user.kind };
  streams.add(stream);
  // Close after a few minutes; the browser reconnects and its session is checked again.
  const ping = setInterval(() => { if (!res.writableEnded) { res.write(': ping\n\n'); onPing?.(); } }, 25_000);
  const end = setTimeout(() => close(stream), 5 * 60_000);
  res.on('error', () => streams.delete(stream));
  res.on('close', () => { clearInterval(ping); clearTimeout(end); streams.delete(stream); });
}
