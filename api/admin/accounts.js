const db = require('../_lib/db');
const { send, readCookie, tokenHash } = require('../_lib/http');

module.exports = async (req, res) => {
  if (req.method !== 'GET') return send(res, 405, { error: 'Méthode non autorisée.' });
  try {
    const token = readCookie(req, 'fame_session');
    if (!token) return send(res, 401, { error: 'Connexion requise.' });
    const session = await db.query(`
      SELECT u.id, u.account_role
      FROM fame_sessions s JOIN fame_users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()
        AND u.status = 'active' AND u.deleted_at IS NULL
      LIMIT 1`, [tokenHash(token)]);
    const me = session.rows[0];
    if (!me || !['owner', 'admin'].includes(String(me.account_role || '').toLowerCase()))
      return send(res, 403, { error: 'Accès administrateur refusé.' });

    const result = await db.query(`
      SELECT id, COALESCE(ft_id, handle::text) AS identifier, handle AS username,
             display_name AS "displayName", account_role AS role, status
      FROM fame_users
      WHERE deleted_at IS NULL
      ORDER BY CASE account_role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
               created_at ASC
      LIMIT 200`);
    return send(res, 200, { accounts: result.rows });
  } catch (err) {
    console.error('FAME admin accounts:', err.message);
    return send(res, 500, { error: 'Impossible de charger les comptes FAME.' });
  }
};
