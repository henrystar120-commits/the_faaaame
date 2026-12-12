// Donne un rôle à un compte existant : DATABASE_URL=... node serveur/make-admin.js email@exemple.com [admin|moderator|user]
const db = require('../api/_lib/db');
const [email, role = 'admin'] = process.argv.slice(2);
if (!email || !['admin', 'moderator', 'user'].includes(role)) { console.error('Usage : node serveur/make-admin.js <email> [admin|moderator|user]'); process.exit(1); }
db.query('UPDATE fame_users SET role=$2 WHERE lower(email::text)=lower($1) RETURNING handle', [email, role])
  .then(r => { console.log(r.rowCount ? `@${r.rows[0].handle} est maintenant ${role}.` : 'Aucun compte avec cet e-mail.'); process.exit(r.rowCount ? 0 : 1); })
  .catch(e => { console.error(e.message); process.exit(1); });
