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
module.exports = pool;
