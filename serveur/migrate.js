// Applique la migration (idempotente) : DATABASE_URL=... npm run migrate
require('../api/_lib/schema').ensureSchema().then(() => { console.log('Migration appliquée.'); process.exit(0); }).catch(e => { console.error(e.message); process.exit(1); });
