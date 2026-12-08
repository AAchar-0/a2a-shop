// Figures for judging how each admin is doing. "Days" counts calendar days in Nairobi, including today.
import { many } from './db.js';

export const SLOW_MINUTES = 10;

export const performance = (days) => many(
  `WITH since AS (SELECT ((now() AT TIME ZONE 'Africa/Nairobi')::date - ($1::int - 1)) AS day),
        start AS (SELECT (day::timestamp AT TIME ZONE 'Africa/Nairobi') AS at FROM since)
   SELECT u.id, u.name, u.roles, u.view_only AS "viewOnly", u.seen_at AS "lastSeen",
          coalesce(u.seen_at > now() - interval '60 seconds', false) AS online,
          (SELECT coalesce(sum(seconds), 0)::int FROM admin_time, since WHERE user_id = u.id AND admin_time.day >= since.day) AS "onlineSeconds",
          c.*, w.*, a.*,
          (SELECT count(*)::int FROM staff_notes, start WHERE to_user = u.id AND created_at >= start.at) AS reminders
     FROM users u
     CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE kind = 'answered')::int AS answered,
            count(*) FILTER (WHERE kind = 'answered' AND seconds > $2)::int AS slow,
            count(*) FILTER (WHERE kind = 'missed')::int AS missed,
            round(avg(seconds) FILTER (WHERE kind = 'answered'))::int AS "averageSeconds",
            max(seconds) FILTER (WHERE kind = 'answered') AS "longestSeconds"
       FROM chat_events, start WHERE admin_id = u.id AND chat_events.at >= start.at) c
     CROSS JOIN LATERAL (SELECT count(*)::int AS "waitingNow",
            count(*) FILTER (WHERE waiting_since < now() - make_interval(secs => $2))::int AS "overdueNow"
       FROM threads WHERE assigned_to = u.id AND needs_reply) w
     CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE action = 'admin.login')::int AS "signIns",
            count(*) FILTER (WHERE action = 'item.created')::int AS "itemsAdded",
            count(*) FILTER (WHERE action IN ('item.updated','item.changes_saved'))::int AS "itemsEdited",
            count(*) FILTER (WHERE action = 'item.removed')::int AS "itemsRemoved",
            count(*) FILTER (WHERE action = 'order.fulfil')::int AS "ordersDelivered",
            count(*) FILTER (WHERE action IN ('order.recheck','order.release','order.owe-refund','order.refund','order.refund-restock','order.refunded'))::int AS "paymentActions"
       FROM audit_log, start WHERE actor_id = u.id AND audit_log.at >= start.at) a
    WHERE u.kind = 'staff' AND u.role = 'admin' AND u.status IN ('active','suspended')
    ORDER BY u.name`, [days, SLOW_MINUTES * 60]);
