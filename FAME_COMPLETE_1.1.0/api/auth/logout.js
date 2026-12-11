const db = require('../_lib/db');
const {send,readCookie,tokenHash,clearSessionCookie} = require('../_lib/http');
module.exports = async (req,res) => {
  if (req.method !== 'POST') return send(res,405,{error:'Méthode non autorisée.'});
  try {
    const token = readCookie(req,'fame_session');
    if (token) await db.query('DELETE FROM fame_sessions WHERE token_hash=$1',[tokenHash(token)]);
    clearSessionCookie(res);
    return send(res,200,{ok:true});
  } catch(err) { console.error('FAME logout:',err.message); clearSessionCookie(res); return send(res,200,{ok:true}); }
};
