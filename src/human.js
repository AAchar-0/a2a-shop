// An invisible "are you a person" check for sign-up. Nothing is shown to the visitor. It combines:
//  1. a signed ticket from the server that must be at least a few seconds old (a script that fills the form instantly fails),
//  2. a small puzzle the visitor's browser solves in the background while the form is filled (it costs a bot real work for every sign-up),
//  3. real touches or key presses on the country and county fields (the page counts only genuine, browser-made events),
//  4. a country and county that really exist in the lists the form offers.
// A ticket works once. This is a light check, not a replacement for a full captcha service.
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { config } from './config.js';
import { hmac, randomToken } from './security/crypto.js';
import { hit } from './security/http.js';
import { HttpError } from './security/validate.js';

const MAX_AGE_MS = 60 * 60 * 1000;
const MIN_TOUCHES = 2;

export function issueTicket() {
  const stamp = Date.now();
  const nonce = randomToken(9);
  const sig = hmac(`human:${stamp}.${nonce}`).slice(0, 32);
  return { token: `${stamp}.${nonce}.${sig}`, bits: config.human.bits, minMs: config.human.minMs };
}

const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const refuse = () => new HttpError(400, 'Something went wrong. Reload the page and try again.');

function leadingZeroBits(buf) {
  let n = 0;
  for (const byte of buf) {
    if (byte === 0) { n += 8; continue; }
    n += Math.clz32(byte) - 24;
    break;
  }
  return n;
}

export async function checkHuman(proof) {
  if (!proof || typeof proof !== 'object') throw refuse();
  const { token, answer, touches } = proof;
  if (typeof token !== 'string' || token.length > 100 || typeof answer !== 'string' || answer.length > 30) throw refuse();
  const [stamp, nonce, sig, extra] = token.split('.');
  if (!stamp || !nonce || !sig || extra !== undefined) throw refuse();
  if (!same(sig, hmac(`human:${stamp}.${nonce}`).slice(0, 32))) throw refuse();
  const age = Date.now() - Number(stamp);
  if (!(age >= config.human.minMs && age <= MAX_AGE_MS)) throw refuse();
  if (!Number.isInteger(touches) || touches < MIN_TOUCHES || touches > 1000) throw refuse();
  const digest = createHash('sha256').update(`${token}:${answer}`).digest();
  if (leadingZeroBits(digest) < config.human.bits) throw refuse();
  await hit(`human:${nonce}`, 1, 3600); // one ticket, one sign-up
}

// Country and county must be real entries of the lists the form shows (the county only where that country has a list).
const GEO = new URL('../public/data/geo/', import.meta.url);
let countryList = null;
const places = new Map();
export async function checkPlace(country, county) {
  countryList ||= JSON.parse(await readFile(new URL('countries.json', GEO), 'utf8'));
  const row = countryList.find(([, name]) => name === country);
  if (!row) throw new HttpError(400, 'Choose your country');
  const iso = row[0];
  if (!places.has(iso)) places.set(iso, await readFile(new URL(`${iso}.json`, GEO), 'utf8').then(JSON.parse).catch(() => ({})));
  const counties = Object.keys(places.get(iso));
  if (counties.length && !counties.includes(county)) throw new HttpError(400, 'Choose your county, province or state');
}
