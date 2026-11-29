// One shared connection pool, a transaction helper, and the start-up migration.
// Every query in this project uses $1, $2 placeholders: user input is never glued into SQL text.
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { config } from './config.js';

pg.types.setTypeParser(20, Number); // bigint -> number (our ids stay far below 2^53)

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: config.dbPoolSize,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  statement_timeout: 15_000, // a slow query cannot hold the server hostage
});
pool.on('error', (e) => console.error('database pool error:', e.message));

export const query = (text, params) => pool.query(text, params);
export const one = async (text, params) => (await pool.query(text, params)).rows[0];
export const many = async (text, params) => (await pool.query(text, params)).rows;

export async function tx(work) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const result = await work(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export const SEED_CATEGORIES = ['Shoes', 'Clothing', 'Bags', 'Accessories', 'Phones', 'Electronics',
  'Home & Kitchen', 'Beauty', 'Sports & Outdoors', 'Kids', 'Books'];

export async function migrate() {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(727001)'); // only one server process migrates at a time
    await c.query(sql);
    const { rows } = await c.query('SELECT count(*)::int AS n FROM categories');
    if (rows[0].n === 0) {
      await c.query('INSERT INTO categories (name) SELECT unnest($1::text[])', [SEED_CATEGORIES]);
    }
  });
}
