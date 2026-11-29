// Password hashing, random tokens, encryption and two-factor codes, using only Node's built-in crypto.
import { randomBytes, scrypt, timingSafeEqual, createHash, createHmac, createCipheriv, createDecipheriv, randomInt } from 'node:crypto';
import { promisify } from 'node:util';
import { config } from '../config.js';

const scryptAsync = promisify(scrypt);
// scrypt is deliberately slow and memory-hungry, which makes guessing stolen hashes expensive.
const PARAMS = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password.normalize('NFKC'), salt, 32, PARAMS);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

let dummy; // used when an email does not exist, so both cases take the same time
export async function verifyPassword(password, stored) {
  dummy ??= await hashPassword(randomToken());
  const [, salt, hash] = (stored || dummy).split('$');
  const got = await scryptAsync(password.normalize('NFKC'), Buffer.from(salt, 'base64'), 32, PARAMS);
  return timingSafeEqual(got, Buffer.from(hash, 'base64')) && Boolean(stored);
}

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const hmac = (s) => createHmac('sha256', config.appKey).update(s).digest('base64url');

export function safeEqual(a, b) {
  const x = createHash('sha256').update(String(a)).digest();
  const y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
}

// AES-256-GCM: encrypts and detects tampering.
export function encrypt(text) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', config.appKey, iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function decrypt(blob) {
  const b = Buffer.from(blob, 'base64');
  const d = createDecipheriv('aes-256-gcm', config.appKey, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

// TOTP (Time-based One-Time Password, RFC 6238): the codes shown by Google Authenticator and similar apps.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return bits ? out + B32[(value << (5 - bits)) & 31] : out;
}
function base32Decode(str) {
  let bits = 0, value = 0; const out = [];
  for (const ch of str) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export const newTotpSecret = () => base32Encode(randomBytes(20));

export function totpCode(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const offset = mac[19] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
// Returns the matching time step (allows 30 seconds of clock drift), or 0.
export function matchTotp(secret, code, lastStep = 0, now = Date.now()) {
  const current = Math.floor(now / 30_000);
  for (const step of [current - 1, current, current + 1]) {
    if (step > lastStep && safeEqual(totpCode(secret, step), code)) return step;
  }
  return 0;
}
export const newRecoveryCodes = () =>
  Array.from({ length: 8 }, () => Array.from({ length: 12 }, () => B32[randomInt(32)]).join(''));
