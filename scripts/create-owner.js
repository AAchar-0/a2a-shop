// Creates (or resets) the main admin. Only someone with access to the database settings can run this,
// so there is no web page an attacker could use to become the owner.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { pool, migrate, query, one } from '../src/db.js';
import { hashPassword } from '../src/security/crypto.js';
import * as v from '../src/security/validate.js';

let hidden = false;
const output = new Writable({ write(chunk, enc, cb) { if (!hidden) process.stdout.write(chunk, enc); cb(); } });
const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
const lines = rl[Symbol.asyncIterator]();
async function ask(label, secret = false) {
  process.stdout.write(label);
  hidden = secret;
  const { value } = await lines.next();
  hidden = false;
  if (secret) process.stdout.write('\n');
  return value ?? '';
}

try {
  await migrate();
  const email = v.email(await ask('Your email: '));
  const name = v.str(await ask('Your name: '), 'Name', { min: 2, max: 60 });
  const password = v.newPassword(await ask('New password (12+ characters, typing is hidden): ', true), 12);
  const hash = await hashPassword(password);
  const existing = await one(`SELECT id FROM users WHERE lower(email) = $1 AND kind = 'staff'`, [email]);
  if (existing) {
    // Also the recovery path if the owner loses their phone: it clears two-step sign-in so you can set it up again.
    await query(`UPDATE users SET role='owner', status='active', name=$2, password_hash=$3, totp_enabled=false, totp_secret=NULL, totp_last_step=0 WHERE id=$1`, [existing.id, name, hash]);
    await query('DELETE FROM sessions WHERE user_id = $1', [existing.id]);
    await query('DELETE FROM recovery_codes WHERE user_id = $1', [existing.id]);
  } else {
    await query(`INSERT INTO users (kind, role, email, name, password_hash) VALUES ('staff','owner',$1,$2,$3)`, [email, name, hash]);
  }
  console.log('Main admin ready. Sign in at /admin.html and set up two-step sign-in.');
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  rl.close();
  await pool.end();
}
