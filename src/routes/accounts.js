// Sign-up, sign-in, two-step sign-in, password reset and profile.
import express, { Router } from 'express';
import { randomInt } from 'node:crypto';
import QRCode from 'qrcode';
import { config } from '../config.js';
import { query, one, tx } from '../db.js';
import { client, staff, staffSetup, startSession, endSession, findSession, publicUser, audit } from '../auth.js';
import { hashPassword, verifyPassword, randomToken, sha256, hmac, encrypt, decrypt, newTotpSecret, matchTotp, newRecoveryCodes } from '../security/crypto.js';
import { hit, clearHits, limit, mailBudget } from '../security/http.js';
import * as v from '../security/validate.js';
import { avatarImage } from '../images.js';
import { sendMail } from '../mailer.js';
import { issueTicket, checkHuman, checkPlace } from '../human.js';
import { publish } from '../events.js';
import { goOffline } from '../turns.js';

export const accounts = Router();
const upload = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '5mb' });
const WRONG = 'Email, password or code is not correct';

async function emailLink(user, purpose, minutes) {
  const token = randomToken();
  await query(`INSERT INTO email_tokens VALUES ($1, $2, $3, now() + make_interval(mins => $4))`, [sha256(token), user.id, purpose, minutes]);
  // The token sits after "#", which browsers never send to servers, so it cannot end up in logs.
  return `${config.publicUrl}/#/${purpose}/${token}`;
}
const useToken = async (token, purpose) =>
  (await one('DELETE FROM email_tokens WHERE token_hash = $1 AND purpose = $2 AND expires_at > now() RETURNING user_id', [sha256(String(token)), purpose]))?.user_id;

// A device that has signed in before carries a signed marker, so strangers' wrong guesses cannot lock it out.
const deviceName = (email) => `a2a_dev_${sha256(email).slice(0, 12)}`;
const knownDevice = (req, email) => (req.headers.cookie || '').includes(`${deviceName(email)}=${hmac(`device:${email}`)}`);
const rememberDevice = (res, email) => res.cookie(deviceName(email), hmac(`device:${email}`), { httpOnly: true, secure: config.production, sameSite: 'strict', path: '/', maxAge: 180 * 86_400_000 });

async function throttleLogin(req, email) {
  await hit(`login-ip:${req.ip}`, 100, 900); // generous: many phone users share one address
  await hit(`login:${email}:${req.ip}`, 8, 900); // guessing one account from one place
  if (!knownDevice(req, email)) await hit(`login-acct:${email}`, 60, 900); // guessing one account from many places
}

// ---------- clients ----------
// The optional address: plain values only (they are shown to the customer and used to find the place on the map).
const addressOf = (b) => ({
  country: v.str(b.country, 'Country', { max: 80 }), county: v.str(b.county, 'County', { max: 80 }), town: v.str(b.town, 'Town', { max: 80 }),
  street: v.str(b.street, 'Street', { max: 120 }), house: v.str(b.house, 'House or description', { max: 160 }),
});
accounts.get('/api/auth/human', limit('human', 60, 3600), (req, res) => { res.set('cache-control', 'no-store'); res.json(issueTicket()); });
accounts.post('/api/auth/register', limit('register', 30, 3600), async (req, res) => {
  const email = v.email(req.body.email);
  const name = v.str(req.body.name, 'Name', { min: 2, max: 60 });
  const hash = await hashPassword(v.newPassword(req.body.password, 10));
  const ad = addressOf(req.body);
  await checkPlace(ad.country, ad.county); // country (and county where the country has a list) are required at sign-up
  await checkHuman(req.body.human);
  const mayEmail = await mailBudget(email);
  const user = await one(
    `INSERT INTO users (kind, role, email, name, password_hash, addr_country, addr_county, addr_town, addr_street, addr_house) VALUES ('client','client',$1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT DO NOTHING RETURNING id`, [email, name, hash, ad.country, ad.county, ad.town, ad.street, ad.house]);
  // Same answer either way, so nobody can find out which emails have accounts.
  if (user) { if (mayEmail) await sendMail(email, 'Confirm your A2A Shop email', `Welcome, ${name}.\nConfirm your email: ${await emailLink(user, 'verify', 24 * 60)}`); }
  else if (mayEmail) await sendMail(email, 'A2A Shop sign-up', `You already have an account. Reset your password here if you forgot it: ${config.publicUrl}/#/forgot`);
  res.status(202).json({ message: 'Check your email, then sign in.' });
});

accounts.post('/api/auth/login', async (req, res) => {
  const email = v.email(req.body.email);
  await throttleLogin(req, email);
  const user = await one(`SELECT *, (avatar IS NOT NULL) AS has_avatar FROM users WHERE lower(email) = $1 AND kind = 'client'`, [email]);
  const ok = await verifyPassword(String(req.body.password || '').slice(0, 128), user?.password_hash);
  if (!ok || user.status !== 'active') throw new v.HttpError(401, WRONG);
  await clearHits(`login:${email}:${req.ip}`);
  rememberDevice(res, email);
  await endSession(req, res, 'client');
  const csrf = await startSession(res, user);
  res.json({ user: publicUser(user), csrf });
});

accounts.post('/api/auth/logout', client, async (req, res) => { await endSession(req, res, 'client'); res.sendStatus(204); });

accounts.get('/api/me', async (req, res) => {
  const u = await findSession(req, 'client');
  res.json(u ? { user: publicUser(u), csrf: u.csrf } : { user: null });
});

accounts.post('/api/auth/resend', client, limit('resend', 3, 3600), async (req, res) => {
  if (!req.user.email_verified_at && await mailBudget(req.user.email)) await sendMail(req.user.email, 'Confirm your A2A Shop email', `Confirm your email: ${await emailLink(req.user, 'verify', 24 * 60)}`);
  res.sendStatus(204);
});

accounts.post('/api/auth/verify', limit('verify', 20, 3600), async (req, res) => {
  const userId = await useToken(req.body.token, 'verify');
  if (!userId) throw new v.HttpError(400, 'This link has expired');
  await query('UPDATE users SET email_verified_at = now() WHERE id = $1', [userId]);
  res.sendStatus(204);
});

// Password reset with a 6-digit code. The shop was asked to say plainly when an email has no account. That lets
// someone test whether an address is registered, so the number of tries per internet address is kept small.
const NO_ACCOUNT = 'There is no account with that email. Please create an account.';
const resetAccount = (email) => one(`SELECT id FROM users WHERE lower(email) = $1 AND kind = 'client' AND status = 'active'`, [email]);
const codeHash = (userId, code) => hmac(`reset:${userId}:${code}`); // keyed, so a copied database cannot reveal codes

accounts.post('/api/auth/forgot', limit('forgot', 5, 3600), async (req, res) => {
  const email = v.email(req.body.email);
  const user = await resetAccount(email);
  if (!user) throw new v.HttpError(404, NO_ACCOUNT);
  if (!(await mailBudget(email))) throw new v.HttpError(429, 'Too many emails were sent to this address. Please try again in an hour.');
  const code = String(randomInt(1_000_000)).padStart(6, '0');
  await tx(async (db) => {
    await db.query(`DELETE FROM email_tokens WHERE user_id = $1 AND purpose = 'reset'`, [user.id]); // only the newest code works
    await db.query(`INSERT INTO email_tokens VALUES ($1, $2, 'reset', now() + interval '10 minutes')`, [codeHash(user.id, code), user.id]);
  });
  const sent = await sendMail(email, 'Your A2A Shop password code', `Your code is ${code}\nIt works once, for 10 minutes. If you did not ask for it, you can ignore this message.`);
  if (!sent) return res.status(502).json({ error: 'We could not send the email just now. Please try again later.' });
  res.json({ message: `Check ${email} for your 6-digit code.` });
});

accounts.post('/api/auth/reset', limit('reset', 10, 3600), async (req, res) => {
  const email = v.email(req.body.email);
  const password = v.newPassword(req.body.password, 10);
  const user = await resetAccount(email);
  if (!user) throw new v.HttpError(404, NO_ACCOUNT);
  // A 6-digit code is short, so guesses are counted per account, wherever they come from.
  await hit(`reset-code:${user.id}`, 5, 900);
  await hit(`reset-code-day:${user.id}`, 20, 86400);
  const used = await one(`DELETE FROM email_tokens WHERE token_hash = $1 AND user_id = $2 AND purpose = 'reset' AND expires_at > now() RETURNING user_id`,
    [codeHash(user.id, String(req.body.code || '').replace(/\s/g, '')), user.id]);
  if (!used) throw new v.HttpError(400, 'That code is not correct or has expired');
  await query(`UPDATE users SET password_hash = $2, email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1`, [user.id, await hashPassword(password)]);
  await query('DELETE FROM sessions WHERE user_id = $1', [user.id]); // sign out everywhere
  await clearHits(`reset-code:${user.id}`);
  res.sendStatus(204);
});

// ---------- staff ----------
accounts.post('/api/admin/auth/request', limit('staff-request', 5, 3600), async (req, res) => {
  const email = v.email(req.body.email);
  const name = v.str(req.body.name, 'Name', { min: 2, max: 60 });
  const hash = await hashPassword(v.newPassword(req.body.password, 12));
  const mayEmail = await mailBudget(email);
  // A newer request replaces an unconfirmed one, so nobody can "reserve" another person's email.
  const row = await one(
    `INSERT INTO users (kind, role, status, email, name, password_hash) VALUES ('staff','admin','pending',$1,$2,$3)
     ON CONFLICT (lower(email), kind) DO UPDATE SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash
       WHERE users.status = 'pending' AND users.email_verified_at IS NULL
     RETURNING id`, [email, name, hash]);
  if (row) {
    await query('DELETE FROM email_tokens WHERE user_id = $1', [row.id]);
    const token = randomToken();
    await query(`INSERT INTO email_tokens VALUES ($1, $2, 'verify', now() + interval '24 hours')`, [sha256(token), row.id]);
    if (mayEmail) await sendMail(email, 'Confirm your A2A Shop admin request', `Only if YOU asked to be an admin, confirm here with the password you chose: ${config.publicUrl}/admin.html#/confirm/${token}`);
    await audit(req, 'admin.requested', row.id, row.id);
  }
  res.status(202).json({ message: 'Check your email to confirm. Then the main admin must approve you.' });
});

accounts.post('/api/admin/auth/confirm', limit('staff-confirm', 10, 3600), async (req, res) => {
  const found = await one(
    `SELECT u.id, u.password_hash FROM email_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 AND t.expires_at > now() AND u.kind = 'staff'`, [sha256(String(req.body.token))]);
  if (!(await verifyPassword(String(req.body.password || '').slice(0, 128), found?.password_hash))) throw new v.HttpError(400, 'Link expired or password not correct');
  await query('UPDATE users SET email_verified_at = now() WHERE id = $1', [found.id]);
  await query('DELETE FROM email_tokens WHERE user_id = $1', [found.id]);
  res.sendStatus(204);
});

accounts.post('/api/admin/auth/login', async (req, res) => {
  const email = v.email(req.body.email);
  await throttleLogin(req, `staff:${email}`);
  const user = await one(`SELECT *, (avatar IS NOT NULL) AS has_avatar FROM users WHERE lower(email) = $1 AND kind = 'staff'`, [email]);
  let ok = await verifyPassword(String(req.body.password || '').slice(0, 128), user?.password_hash);
  ok = ok && user.status === 'active';
  const passwordRight = ok;
  const code = String(req.body.code || '').replace(/\s/g, '').toUpperCase();
  // Step 1 of 2: the password is right, so the page may now ask for the code. Nobody is signed in yet, and the
  // attempt counters are deliberately not cleared, so codes cannot be guessed without limit.
  if (ok && user.totp_enabled && !code) return res.json({ codeRequired: true });
  if (ok && user.totp_enabled) {
    const step = /^\d{6}$/.test(code) ? matchTotp(decrypt(user.totp_secret), code, user.totp_last_step) : 0;
    if (step) {
      // The WHERE clause makes sure a code is accepted only once, even if sent twice at the same moment.
      ok = (await query('UPDATE users SET totp_last_step = $2 WHERE id = $1 AND totp_last_step < $2', [user.id, step])).rowCount === 1;
    } else {
      ok = (await query('DELETE FROM recovery_codes WHERE user_id = $1 AND code_hash = $2', [user.id, sha256(code)])).rowCount === 1;
    }
  }
  if (!ok) { if (user) await audit(req, 'admin.login_failed', user.id, null); throw new v.HttpError(401, passwordRight ? 'That code is not correct or was already used. Wait for your app to show a new one.' : 'Email or password is not correct'); }
  await clearHits(`login:staff:${email}:${req.ip}`);
  rememberDevice(res, `staff:${email}`);
  await endSession(req, res, 'staff');
  const csrf = await startSession(res, user, { mfaPending: !user.totp_enabled });
  await audit(req, 'admin.login', user.id, user.id);
  res.json({ user: publicUser(user), csrf, setupRequired: !user.totp_enabled });
});

accounts.post('/api/admin/auth/logout', staffSetup, async (req, res) => {
  await endSession(req, res, 'staff');
  await goOffline(req.user.id); // no more chats for someone who signed out
  res.sendStatus(204);
});

accounts.get('/api/admin/me', async (req, res) => {
  const u = await findSession(req, 'staff');
  res.json(u ? { user: publicUser(u), csrf: u.csrf, setupRequired: u.mfa_pending, mpesaTest: config.mpesa.env !== 'production' } : { user: null });
});

// A key that is not switched on yet is stored (encrypted) with the time it was made, and dropped after 30 minutes.
const KEY_MINUTES = 30;
function pendingKey(stored) {
  if (!stored) return null;
  const [secret, made] = decrypt(stored).split(':');
  return Date.now() - Number(made) < KEY_MINUTES * 60_000 ? { secret } : null;
}

accounts.post('/api/admin/auth/mfa/setup', staffSetup, async (req, res) => {
  if (!req.user.mfa_pending) throw new v.HttpError(409, 'Two-step sign-in is already on');
  // Show the SAME key again for a while. A new key on every reload (a phone often reloads the page after you
  // switch to the authenticator app and back) would silently break the entry the person had just added.
  const saved = pendingKey((await one('SELECT totp_secret FROM users WHERE id = $1', [req.user.id])).totp_secret);
  const secret = saved?.secret || newTotpSecret();
  if (!saved) await query('UPDATE users SET totp_secret = $2 WHERE id = $1 AND NOT totp_enabled', [req.user.id, encrypt(`${secret}:${Date.now()}`)]);
  // A different name for the copy on your own computer, so the two entries in the app cannot be mixed up.
  const app = encodeURIComponent(config.production ? 'A2A Shop' : 'A2A Shop (this computer)');
  const url = `otpauth://totp/${app}:${encodeURIComponent(req.user.email)}?secret=${secret}&issuer=${app}`;
  res.json({ secret, qr: await QRCode.toDataURL(url, { margin: 1 }) });
});

accounts.post('/api/admin/auth/mfa/enable', staffSetup, limit('mfa', 10, 900), async (req, res) => {
  const user = await one('SELECT totp_secret, totp_enabled FROM users WHERE id = $1', [req.user.id]);
  const pending = !user.totp_enabled && pendingKey(user.totp_secret);
  if (!user.totp_enabled && !pending) throw new v.HttpError(400, 'This key has expired. Reload the page and add the new key to your app.');
  const step = pending && matchTotp(pending.secret, String(req.body.code || '').replace(/\s/g, ''));
  if (!step) throw new v.HttpError(400, 'That code does not match this key. In your app, delete any older A2A Shop entries, add the key shown here again, and use its code.');
  const codes = newRecoveryCodes();
  await tx(async (db) => {
    await db.query('UPDATE users SET totp_enabled = true, totp_last_step = $2, totp_secret = $3 WHERE id = $1', [req.user.id, step, encrypt(pending.secret)]);
    await db.query('INSERT INTO recovery_codes SELECT $1, unnest($2::text[])', [req.user.id, codes.map(sha256)]);
    await db.query('DELETE FROM sessions WHERE user_id = $1', [req.user.id]);
  });
  const csrf = await startSession(res, req.user);
  await audit(req, 'admin.mfa_enabled', req.user.id);
  res.json({ recoveryCodes: codes, csrf });
});

// ---------- profile (same actions for clients and staff) ----------
for (const [base, guard, minLength] of [['/api/profile', client, 10], ['/api/admin/profile', staff, 12]]) {
  accounts.patch(base, guard, async (req, res) => {
    await query('UPDATE users SET name = $2 WHERE id = $1', [req.user.id, v.str(req.body.name, 'Name', { min: 2, max: 60 })]);
    res.sendStatus(204);
  });
  accounts.put(`${base}/avatar`, guard, limit('avatar', 20, 3600), upload, async (req, res) => {
    await query('UPDATE users SET avatar = $2 WHERE id = $1', [req.user.id, await avatarImage(req.body)]);
    res.sendStatus(204);
  });
  accounts.delete(`${base}/avatar`, guard, async (req, res) => {
    await query('UPDATE users SET avatar = NULL WHERE id = $1', [req.user.id]);
    res.sendStatus(204);
  });
  accounts.post(`${base}/password`, guard, limit('password', 8, 900), async (req, res) => {
    const next = v.newPassword(req.body.next, minLength);
    const { password_hash } = await one('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!(await verifyPassword(String(req.body.current || '').slice(0, 128), password_hash))) throw new v.HttpError(400, 'Current password is not correct');
    await query('UPDATE users SET password_hash = $2 WHERE id = $1', [req.user.id, await hashPassword(next)]);
    await query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [req.user.id, req.user.token_hash]);
    await publish({ type: 'revoke', userId: req.user.id });
    res.sendStatus(204);
  });
}

accounts.patch('/api/profile/address', client, async (req, res) => {
  const ad = addressOf(req.body);
  await query('UPDATE users SET addr_country = $2, addr_county = $3, addr_town = $4, addr_street = $5, addr_house = $6 WHERE id = $1', [req.user.id, ad.country, ad.county, ad.town, ad.street, ad.house]);
  res.sendStatus(204);
});

// Profile pictures are private: you see your own, and shop staff and customers can see each other in chat.
accounts.get('/media/avatar/:id', async (req, res) => {
  const targetId = v.id(req.params.id);
  const viewer = (await findSession(req, 'staff')) || null;
  const buyer = await findSession(req, 'client');
  const target = await one('SELECT kind, avatar FROM users WHERE id = $1', [targetId]);
  // View only admins do not see customers' pictures.
  const allowed = target && ((viewer && !viewer.mfa_pending && !(viewer.view_only && target.kind === 'client')) || (buyer && (buyer.id === targetId || target.kind === 'staff')));
  res.set('Cache-Control', 'private, no-cache');
  if (!allowed || !target.avatar) return res.redirect('/img/avatar.svg');
  res.type('image/webp').send(target.avatar);
});
