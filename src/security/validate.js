// Every value from the browser is checked here before it is used.
export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.expose = true; this.extra = extra; }
}
const bad = (m) => new HttpError(400, m);

export function str(v, name, { min = 0, max = 200, multiline = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(`${name} must be text`);
  const s = v.trim();
  if (s.length < min) throw bad(min === 1 ? `${name} is required` : `${name} needs at least ${min} characters`);
  if (s.length > max) throw bad(`${name} can have at most ${max} characters`);
  // Reject control characters (new lines are allowed in long text).
  if ((multiline ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/ : /[\u0000-\u001F\u007F]/).test(s)) throw bad(`${name} contains invalid characters`);
  return s;
}
// An optional link an admin pastes in. Only web, email and phone links are accepted, so "javascript:" and
// "data:" style links (which can run code) are refused. Returns the cleaned link, or '' when left empty.
export function link(v, name = 'Link') {
  const s = str(v, name, { max: 500 });
  if (!s) return '';
  if (/\s/.test(s)) throw bad(`${name} cannot contain spaces`);
  let u;
  try { u = new URL(s); } catch { throw bad(`${name} must be a full address, for example https://example.com`); }
  if (!['https:', 'http:', 'mailto:', 'tel:'].includes(u.protocol)) throw bad(`${name} must start with https://, http://, mailto: or tel:`);
  const web = u.protocol === 'https:' || u.protocol === 'http:';
  // A name or password before the "@" is a known trick for disguising where a link really goes.
  if (web && (!u.hostname || u.username || u.password)) throw bad(`${name} is not a valid web address`);
  if (u.href.length > 500) throw bad(`${name} is too long`);
  return u.href;
}
export function int(v, name, min, max) {
  const n = typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}
export const id = (v) => int(v, 'id', 1, Number.MAX_SAFE_INTEGER);

export function email(v) {
  const s = str(v, 'Email', { min: 3, max: 254 }).toLowerCase();
  if (!/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/.test(s)) throw bad('Enter a valid email address');
  return s;
}
const COMMON = ['password', '12345678', '123456789', 'qwerty', 'iloveyou', 'letmein', 'admin', 'welcome', 'a2ashop', '11111111'];
export function newPassword(v, minLength) {
  if (typeof v !== 'string' || v.length < minLength) throw bad(`Password needs at least ${minLength} characters`);
  if (v.length > 128) throw bad('Password can have at most 128 characters');
  const low = v.toLowerCase();
  if (new Set(low).size < 5 || COMMON.some((c) => low.includes(c) && low.length < c.length + 5)) {
    throw bad('That password is too easy to guess. Try several unrelated words.');
  }
  return v;
}
// Kenyan mobile numbers in any common form -> 2547XXXXXXXX or 2541XXXXXXXX
export function phone(v) {
  const s = str(v, 'Phone number', { min: 9, max: 20 }).replace(/[\s-]/g, '');
  const m = /^(?:\+?254|0)?([17]\d{8})$/.exec(s);
  if (!m) throw bad('Enter a Safaricom number such as 0712 345 678');
  return `254${m[1]}`;
}
