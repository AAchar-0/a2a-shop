// Sends email through Brevo's web API (free hosts often block normal email ports).
import { config } from './config.js';

export const outbox = []; // used by tests
// Returns true when the message was handed over, so a page never says "check your email" when nothing was sent.
export async function sendMail(to, subject, text) {
  if (process.env.NODE_ENV === 'test') { outbox.push({ to, subject, text }); return true; }
  if (!config.mail.brevoKey) {
    if (config.production) console.warn('Email is not configured (BREVO_API_KEY); message not sent.');
    else console.log(`\n--- email to ${to}: ${subject}\n${text}\n---`); // local computer only
    return !config.production;
  }
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': config.mail.brevoKey, 'content-type': 'application/json' },
    body: JSON.stringify({ sender: { name: 'A2A Shop', email: config.mail.from }, to: [{ email: to }], subject, textContent: text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) console.error('Email service answered', r.status);
  return r.ok;
}
