// Who answers which customer. Chats take turns among the admins who are online. The main admin supervises and
// view only admins cannot see chats, so neither of them is ever given one.
import { query, many, tx } from './db.js';
import { publish } from './events.js';

// "Online" means a signed-in admin page has been open within the last minute.
export const ONLINE_ADMIN = (u = 'u') => `${u}.kind = 'staff' AND ${u}.role = 'admin' AND ${u}.status = 'active'
  AND NOT ${u}.view_only AND ${u}.seen_at > now() - interval '60 seconds'`;

export const beat = (userId) => query('UPDATE users SET seen_at = now() WHERE id = $1', [userId]);
export const goOffline = (userId) => query('UPDATE users SET seen_at = NULL WHERE id = $1', [userId]);

// Keeps the chat with its admin while they are online; otherwise gives it to the online admin who has waited
// longest for a turn. With nobody online it is left unassigned. The caller has locked the thread row.
export async function giveTurn(db, clientId) {
  await db.query('SELECT pg_advisory_xact_lock(727003)'); // one hand-out at a time, so turns stay fair
  const { rows: [now] } = await db.query(
    `SELECT t.assigned_to FROM threads t JOIN users u ON u.id = t.assigned_to WHERE t.client_id = $1 AND ${ONLINE_ADMIN()}`, [clientId]);
  if (now) return now.assigned_to;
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
