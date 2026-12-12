// Écrit serveur/migrations/001_monetisation.sql à partir de api/_lib/schema.js
const fs = require('fs'), path = require('path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const { exportSql } = require('../api/_lib/schema');
const out = path.join(__dirname, 'migrations', '001_monetisation.sql');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, exportSql());
console.log('écrit', out);
process.exit(0);
