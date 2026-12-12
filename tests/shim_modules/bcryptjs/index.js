/* TEST UNIQUEMENT : remplace bcryptjs (indisponible hors ligne) par scrypt. Production : vrai paquet bcryptjs. */
const crypto = require('crypto');
module.exports = {
  async hash(pw) { const salt = crypto.randomBytes(16); const h = crypto.scryptSync(pw, salt, 32); return 'scrypt$' + salt.toString('hex') + '$' + h.toString('hex'); },
  async compare(pw, stored) { const [, s, h] = String(stored).split('$'); return crypto.timingSafeEqual(crypto.scryptSync(pw, Buffer.from(s, 'hex'), 32), Buffer.from(h, 'hex')); }
};
