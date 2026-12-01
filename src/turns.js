// Who answers which customer. Chats take turns among the admins who are online. The main admin supervises and
// view only admins cannot see chats, so neither of them is ever given one.
import { query, many, tx } from './db.js';
import { publish } from './events.js';

// "Online" means a signed-in admin page has been open within the last minute.
export const ONLINE_ADMIN = (u = 'u') => `${u}.kind = 'staff' AND ${u}.role = 'admin' AND ${u}.status = 'active'
  AND NOT ${u}.view_only
  AND (cardinality(${u}.roles) = 0 OR 'chats' = ANY(${u}.roles)) AND ${u}.seen_at > now() - interval '60 seconds'`;

// Each sign of life also adds the time since the last one to today's total.
export const beat = (userId) => tx(async (db) => {
  const { rows: [u] } = await db.query(`SELECT round(extract(epoch FROM now() - seen_at))::int AS gap FROM users WHERE id = $1 FOR UPDATE`, [userId]);
  await db.query('UPDATE users SET seen_at = now() WHERE id = $1', [userId]);
  if (u?.gap > 0 && u.gap <= 60) {
    await db.query(`INSERT INTO admin_time (user_id, day, seconds) VALUES ($1, (now() AT TIME ZONE 'Africa/Nairobi')::date, $2)
      ON CONFLICT (user_id, day) DO UPDATE SET seconds = admin_time.seconds + excluded.seconds`, [userId, u.gap]);
  }
});

// A waiting chat is leaving this admin without their answer.
export const recordMissed = (db, clientId) => db.query(
  `INSERT INTO chat_events (admin_id, client_id, kind, seconds)
   SELECT assigned_to, client_id, 'missed', greatest(0, extract(epoch FROM now() - waiting_since))::int
     FROM threads WHERE client_id = $1 AND assigned_to IS NOT NULL AND waiting_since IS NOT NULL`, [clientId]);
export const goOffline = (userId) => query('UPDATE users SET seen_at = NULL WHERE id = $1', [userId]);

// Keeps the chat with its admin while they are online; otherwise gives it to the online admin who has waited
// longest for a turn. With nobody online it is left unassigned. The caller has locked the thread row.
export async function giveTurn(db, clientId) {
  await db.query('SELECT pg_advisory_xact_lock(727003)'); // one hand-out at a time, so turns stay fair
  const { rows: [now] } = await db.query(
    `SELECT t.assigned_to FROM threads t JOIN users u ON u.id = t.assigned_to WHERE t.client_id = $1 AND ${ONLINE_ADMIN()}`, [clientId]);
  if (now) return now.assigned_to;
  await recordMissed(db, clientId);
  const { rows: [next] } = await db.query(`SELECT id FROM users u WHERE ${ONLINE_ADMIN()} ORDER BY turn_at NULLS FIRST, id LIMIT 1`);
  if (next) await db.query('UPDATE users SET turn_at = clock_timestamp() WHERE id = $1', [next.id]);
  await db.query('UPDATE threads SET assigned_to = $2 WHERE client_id = $1', [clientId, next?.id ?? null]);
  return next?.id ?? null;
}

// Hands on every unanswered chat whose admin is not online (or that has none yet).
export async function shareOut() {
  const waiting = await many(
    `SELECT t.client_id, t.assigned_to FROM threads t
      WHERE t.needs_reply AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = t.assigned_to AND ${ONLINE_ADMIN()})
      ORDER BY t.last_id LIMIT 100`);
  for (const w of waiting) {
    await tx(async (db) => {
      const { rows: [t] } = await db.query('SELECT needs_reply FROM threads WHERE client_id = $1 FOR UPDATE', [w.client_id]);
      if (!t?.needs_reply) return;
      if ((await giveTurn(db, w.client_id)) !== w.assigned_to) await publish({ type: 'message', clientId: w.client_id }, db);
    });
  }
}
