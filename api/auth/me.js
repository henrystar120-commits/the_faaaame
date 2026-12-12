const db = require('../_lib/db');
const { send, readCookie, tokenHash } = require('../_lib/http');

module.exports = async (req, res) => {
  if (req.method !== 'GET') return send(res, 405, { error: 'Méthode non autorisée.' });
  try {
    const token = readCookie(req, 'fame_session');
    if (!token) return send(res, 401, { authenticated: false });
    const result = await db.query(`
      SELECT u.id, u.handle, u.email, u.display_name, u.created_at,
             u.ft_id, u.account_role AS role, u.account_role
      FROM fame_sessions s
      JOIN fame_users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()
        AND u.status = 'active' AND u.deleted_at IS NULL
      LIMIT 1`, [tokenHash(token)]);
    if (!result.rows[0]) return send(res, 401, { authenticated: false });
    return send(res, 200, { authenticated: true, user: result.rows[0] });
  } catch (err) {
    console.error('FAME session:', err.message);
    return send(res, 500, { error: 'Impossible de vérifier la session.' });
  }
};
