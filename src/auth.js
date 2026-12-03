// Sessions and "who are you / what may you do" checks.
import { config } from './config.js';
import { query, one } from './db.js';
import { randomToken, sha256, hmac, safeEqual } from './security/crypto.js';
import { HttpError } from './security/validate.js';

// Clients and staff use different cookies, so one can never stand in for the other.
const prefix = config.production ? '__Host-' : '';
const COOKIE = { client: `${prefix}a2a_client`, staff: `${prefix}a2a_staff` };
// People stay signed in on their device. idleMin: signed out after this long without visiting.
// maxHours: signed out after this long whatever happens. Admins have the shorter limits.
const LIFE = { client: { idleMin: 30 * 24 * 60, maxHours: 90 * 24 }, staff: { idleMin: 7 * 24 * 60, maxHours: 30 * 24 } };

const cookieOptions = () => ({ httpOnly: true, secure: config.production, sameSite: 'strict', path: '/' });
const readCookie = (req, name) => {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
};
export const csrfFor = (token) => hmac(`csrf:${token}`);

export async function startSession(res, user, { mfaPending = false } = {}) {
  const token = randomToken(); // a fresh token at every sign-in (prevents "session fixation")
  const hours = mfaPending ? 1 : LIFE[user.kind].maxHours; // an unfinished sign-in does not last
  await query(
    `INSERT INTO sessions (token_hash, user_id, mfa_pending, expires_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))`,
    [sha256(token), user.id, mfaPending, hours]);
  res.cookie(COOKIE[user.kind], token, { ...cookieOptions(), maxAge: hours * 3600_000 });
  return csrfFor(token);
}

export async function endSession(req, res, kind) {
  const token = readCookie(req, COOKIE[kind]);
  if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  res.clearCookie(COOKIE[kind], cookieOptions());
}

export async function findSession(req, kind, { touch = true } = {}) {
  const token = readCookie(req, COOKIE[kind]);
  if (!token) return null;
  const row = await one(
    `SELECT s.token_hash, s.mfa_pending, s.last_seen < now() - interval '1 minute' AS stale,
            u.id, u.kind, u.role, u.view_only, u.roles, u.name, u.email, u.totp_enabled, u.email_verified_at, (u.avatar IS NOT NULL) AS has_avatar,
            u.addr_country, u.addr_county, u.addr_town, u.addr_street, u.addr_house
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND u.kind = $2 AND u.status = 'active'
        AND s.expires_at > now() AND s.last_seen > now() - make_interval(mins => $3)`,
    [sha256(token), kind, LIFE[kind].idleMin]);
  if (!row) return null;
  if (row.stale && touch) await query('UPDATE sessions SET last_seen = now() WHERE token_hash = $1', [row.token_hash]);
  return { ...row, csrf: csrfFor(token) };
}

// View only admins may only read. The few exceptions are their own account, and the item and photo routes,
// which check for themselves that nothing customers can see is changed. Anything not listed is refused,
// so a new route is closed to them until someone decides otherwise.
export const VIEW_ONLY_MESSAGE = 'You are on view only mode, so you cannot do this.';
const VIEW_ONLY_MAY = [
  ['POST', /^\/api\/admin\/auth\/(logout|mfa\/setup|mfa\/enable)$/],
  ['PATCH', /^\/api\/admin\/profile$/],
  ['PUT', /^\/api\/admin\/profile\/avatar$/],
  ['DELETE', /^\/api\/admin\/profile\/avatar$/],
  ['POST', /^\/api\/admin\/profile\/password$/],
  ['POST', /^\/api\/admin\/items$/],
  ['PUT', /^\/api\/admin\/items\/\d+$/],
  ['POST', /^\/api\/admin\/items\/\d+\/images$/],
  ['PATCH', /^\/api\/admin\/images\/\d+$/],
  ['DELETE', /^\/api\/admin\/images\/\d+$/],
];
const viewOnlyMay = (req) => VIEW_ONLY_MAY.some(([method, path]) => method === req.method && path.test(req.path));

// Middleware factory. status is re-read from the database on every request,
// so an admin you remove loses access immediately.
function requireKind(kind, { allowMfaPending = false, owner = false } = {}) {
  return async (req, res, next) => {
    const user = await findSession(req, kind, { touch: !req.path.endsWith('/events') });
    if (!user) throw new HttpError(401, 'Please sign in');
    if (user.mfa_pending && !allowMfaPending) throw new HttpError(403, 'Finish setting up two-step sign-in first');
    if (owner && user.role !== 'owner') throw new HttpError(403, 'Only the main admin can do this');
    if (!['GET', 'HEAD'].includes(req.method) && !safeEqual(req.get('x-csrf-token') || '', user.csrf)) {
      throw new HttpError(403, 'Your page is out of date. Refresh and try again.');
    }
    if (user.view_only && !['GET', 'HEAD'].includes(req.method) && !viewOnlyMay(req)) throw new HttpError(403, VIEW_ONLY_MESSAGE);
    req.user = user;
    next();
  };
}
export const client = requireKind('client');
export const staff = requireKind('staff');
export const staffSetup = requireKind('staff', { allowMfaPending: true });
export const owner = requireKind('staff', { owner: true });

// What an admin may work on. No roles ticked means all of them; the main admin always has all.
export const ROLES = ['items', 'chats', 'delivery', 'payments'];
// Supervisors and deliverers are groups of their own: someone in one of them has no other role.
export const GROUPS = ['supervisor', 'deliverer'];
export const can = (user, ...roles) => user.role === 'owner' || !user.roles.length || roles.some((r) => user.roles.includes(r));
export function checkRole(user, ...roles) {
  if (!can(user, ...roles)) throw new HttpError(403, 'The main admin has not given you this role.');
}
// A signed-in admin holding at least one of these roles.
export const needs = (...roles) => [staff, (req, res, next) => { checkRole(req.user, ...roles); next(); }];

export const publicUser = (u) => ({
  id: u.id, name: u.name, email: u.email, role: u.role, viewOnly: Boolean(u.view_only), roles: u.roles || [], hasAvatar: u.has_avatar,
  verified: Boolean(u.email_verified_at),
  address: { country: u.addr_country || '', county: u.addr_county || '', town: u.addr_town || '', street: u.addr_street || '', house: u.addr_house || '' },
});

export const audit = (req, action, target = '', actorId = req.user?.id ?? null) =>
  query('INSERT INTO audit_log (actor_id, action, target, ip) VALUES ($1, $2, $3, $4)', [actorId, action, String(target), req.ip || '']);
