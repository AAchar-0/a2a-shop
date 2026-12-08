// All settings come from environment variables, so no secret is ever written in the code.
import { existsSync } from 'node:fs';

if (existsSync('.env') && process.env.NODE_ENV !== 'test') process.loadEnvFile('.env');

const env = process.env;
const production = env.NODE_ENV === 'production';
const int = (v, d) => (Number.isInteger(Number(v)) && v !== '' && v !== undefined ? Number(v) : d);

function required(name, devDefault) {
  const v = env[name];
  if (v) return v;
  if (!production && devDefault !== undefined) return devDefault;
  throw new Error(`Missing setting ${name}. Run "npm run setup" or add it on your host.`);
}

const appKey = Buffer.from(required('APP_KEY', Buffer.alloc(32, 7).toString('base64')), 'base64');
if (appKey.length !== 32) throw new Error('APP_KEY must be 32 random bytes in base64 (npm run setup makes one).');

const publicUrl = required('PUBLIC_URL', 'http://localhost:3000').replace(/\/$/, '');
if (production && !publicUrl.startsWith('https://')) throw new Error('PUBLIC_URL must start with https:// in production.');

if (production && env.AI_BASE_URL && !env.AI_BASE_URL.startsWith('https://')) throw new Error('AI_BASE_URL must start with https://');

const mpesaEnv = env.MPESA_ENV === 'production' ? 'production' : 'sandbox';
// MPESA_BASE_URL exists only so automated tests can point at a fake Safaricom. It is ignored in production.
const mpesaBase = (!production && env.MPESA_BASE_URL)
  || (mpesaEnv === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke');

export const config = {
  production,
  port: int(env.PORT, 3000),
  publicUrl,
  appKey,
  databaseUrl: required('DATABASE_URL', 'postgres://a2a:a2a@localhost:5434/a2a'),
  dbPoolSize: int(env.DB_POOL_SIZE, 10),
  workers: int(env.WEB_CONCURRENCY, 1),
  trustProxyHops: int(env.TRUST_PROXY_HOPS, 0),
  soldOutDays: int(env.SOLD_OUT_DAYS, 3),
  // On by default when live: unconfirmed accounts cannot buy or chat.
  requireVerifiedEmail: env.REQUIRE_VERIFIED_EMAIL ? env.REQUIRE_VERIFIED_EMAIL === 'true' : production,
  accessLogFile: env.ACCESS_LOG_FILE || '',
  portfolioUrl: env.PORTFOLIO_URL || 'https://aachar-0.github.io/',
  sourceUrl: env.SOURCE_URL || 'https://github.com/AAchar-0/a2a-shop',
  // RATES_URL exists only so automated tests can use made-up rates. It is ignored in production.
  ratesUrl: (!production && env.RATES_URL) || 'https://open.er-api.com/v6/latest/KES',
  // The shop assistant (Groq's free plan by default). Without a key it is simply switched off.
  ai: {
    apiKey: env.AI_API_KEY || '',
    model: env.AI_MODEL || 'openai/gpt-oss-120b',
    baseUrl: (env.AI_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
    dailyLimit: int(env.AI_DAILY_LIMIT, 300),
  },
  // Optional relay (TURN) server for in-shop calls. Without one, calls use free STUN servers and some phone networks cannot connect.
  // TURN_URL may hold several addresses separated by commas, for example turn:turn.example.com:3478,turns:turn.example.com:5349
  call: { turnUrls: (env.TURN_URL || '').split(',').map((s) => s.trim()).filter(Boolean), turnUser: env.TURN_USER || '', turnPass: env.TURN_PASS || '' },
  mail: { brevoKey: env.BREVO_API_KEY || '', from: env.MAIL_FROM || '' },
  // The inventory API (optional). All three must be set for the link to work.
  // The invisible sign-up check (see human.js): puzzle size in bits (a multiple of 4) and how old a ticket must be.
  human: { bits: env.NODE_ENV === 'test' ? 8 : 16, minMs: env.NODE_ENV === 'test' ? 0 : 3000 },
  inventory: { url: (env.INVENTORY_URL || '').replace(/\/+$/, ''), user: env.INVENTORY_USER || '', password: env.INVENTORY_PASSWORD || '' },
  // Buying again: the same product cannot be bought again within blockMinutes of a paid purchase; after that, until warnHours
  // have passed, the customer must confirm. maxQuantity is how many of one product can go in one purchase.
  repeat: { blockMinutes: Math.max(0, int(env.REPEAT_BLOCK_MINUTES, 2)), warnHours: Math.max(0, int(env.REPEAT_WARN_HOURS, 24)), maxQuantity: Math.min(20, Math.max(1, int(env.MAX_QUANTITY, 10))) },
  // Place search (names of schools, campuses, roads). The two addresses can be changed only outside production, for tests.
  place: {
    enabled: env.NODE_ENV !== 'test',
    gapMs: env.NODE_ENV === 'test' ? 0 : 1100, // OpenStreetMap's free service asks for about one question a second
    nominatim: (!production && env.PLACE_NOMINATIM_URL) || 'https://nominatim.openstreetmap.org',
    photon: (!production && env.PLACE_PHOTON_URL) || 'https://photon.komoot.io',
  },
  // Which company takes the money: "paystack" (card, M-Pesa and bank on one page) or "mpesa" (Safaricom directly).
  pay: { provider: env.PAYMENT_PROVIDER === 'paystack' ? 'paystack' : 'mpesa' },
  paystack: {
    secretKey: env.PAYSTACK_SECRET_KEY || '',
    webhookSecret: env.PAYSTACK_WEBHOOK_SECRET || '',
    // PAYSTACK_BASE_URL exists only so automated tests can point at a fake Paystack. It is ignored in production.
    baseUrl: (!production && env.PAYSTACK_BASE_URL) || 'https://api.paystack.co',
  },
  mpesa: {
    env: mpesaEnv,
    baseUrl: mpesaBase,
    consumerKey: env.MPESA_CONSUMER_KEY || '',
    consumerSecret: env.MPESA_CONSUMER_SECRET || '',
    shortcode: env.MPESA_SHORTCODE || '',
    passkey: env.MPESA_PASSKEY || '',
    // Paybill: CustomerPayBillOnline. Till (Buy Goods): CustomerBuyGoodsOnline and set MPESA_TILL.
    transactionType: env.MPESA_TRANSACTION_TYPE || 'CustomerPayBillOnline',
    till: env.MPESA_TILL || '',
    callbackSecret: env.MPESA_CALLBACK_SECRET || '',
  },
};

// Is the chosen payment company fully set up? And is it still in test mode (no real money)?
export const paymentsConfigured = () => (config.pay.provider === 'paystack' ? config.paystack.secretKey.startsWith('sk_') : mpesaConfigured());
export const paymentsTest = () => (config.pay.provider === 'paystack' ? !config.paystack.secretKey.startsWith('sk_live_') : config.mpesa.env !== 'production');

export const mpesaConfigured = () => {
  const m = config.mpesa;
  return Boolean(m.consumerKey && m.consumerSecret && m.shortcode && m.passkey && m.callbackSecret.length >= 24);
};
