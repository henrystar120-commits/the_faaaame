const db = require('./db');
const { readCookie, tokenHash, send } = require('./http');
async function currentUser(req) {
  const token = readCookie(req, 'fame_session');
  if (!token) return null;
  const r = await db.query(`SELECT u.id,u.handle,u.display_name,
      COALESCE(NULLIF(u.account_role,'member'),NULLIF(u.account_role,''),NULLIF(u.role,''),'member') AS role,
      u.email,u.ft_id,u.account_role
    FROM fame_sessions s JOIN fame_users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at>now() AND u.status='active' AND u.deleted_at IS NULL LIMIT 1`, [tokenHash(token)]);
  return r.rows[0] || null;
}
async function requireUser(req,res){const u=await currentUser(req);if(!u){send(res,401,{error:'Connexion requise.'});return null;}return u;}
async function requireRole(req,res,roles){const u=await requireUser(req,res);if(!u)return null;if(!roles.includes(u.role)){send(res,403,{error:'Accès réservé à l’équipe Fame.'});return null;}return u;}
module.exports={currentUser,requireUser,requireRole};
