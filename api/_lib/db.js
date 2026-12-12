const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL manquant : configure la connexion PostgreSQL F&T DATABASE dans Vercel.');
}

const globalForPg = globalThis;
const pool = globalForPg.__famePool || new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  max: 3, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000
});
if (process.env.NODE_ENV !== 'production') globalForPg.__famePool = pool;
/** Transaction : tx(async client => {...}) — COMMIT si succès, ROLLBACK si exception. */
pool.tx = async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  } finally { client.release(); }
};
module.exports = pool;
