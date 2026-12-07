// Creates .env with fresh random secrets. It never touches an existing file.
import { writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const db = randomBytes(18).toString('base64url');
const text = `# SECRET FILE. Never commit or share it.
DATABASE_URL=postgres://a2a:${db}@localhost:5434/a2a
POSTGRES_PASSWORD=${db}
APP_KEY=${randomBytes(32).toString('base64')}
PUBLIC_URL=http://localhost:3000

# M-Pesa (values come from your Safaricom Daraja account)
PAYMENT_PROVIDER=mpesa
PAYSTACK_SECRET_KEY=
PAYSTACK_WEBHOOK_SECRET=
MPESA_ENV=sandbox
MPESA_CONSUMER_KEY=
MPESA_CONSUMER_SECRET=
MPESA_SHORTCODE=
MPESA_PASSKEY=
MPESA_TRANSACTION_TYPE=CustomerPayBillOnline
MPESA_TILL=
MPESA_CALLBACK_SECRET=${randomBytes(24).toString('base64url')}

ACCESS_LOG_FILE=logs/access.log
`;
try {
  writeFileSync('.env', text, { flag: 'wx', mode: 0o600 });
  console.log('Created .env with new secrets.');
} catch (e) {
  if (e.code !== 'EEXIST') throw e;
  console.log('.env already exists; left unchanged.');
}
