const db = require('../_lib/db');
const bcrypt = require('bcryptjs');
const {ensureSchema}=require('../_lib/schema');
const {send,newToken,tokenHash,setSessionCookie,validEmail}=require('../_lib/http');
module.exports = async (req,res) => {
  if(req.method!=='POST') return send(res,405,{error:'Méthode non autorisée.'});
  try {
    await ensureSchema();
    const {email,password,remember=false}=req.body||{};
    const e=String(email||'').trim().toLowerCase();
    if(!validEmail(e)||typeof password!=='string'||!password) return send(res,400,{error:'E-mail ou mot de passe invalide.'});
    const result=await db.query(`SELECT id,handle,email,password_hash,display_name,status FROM fame_users WHERE email=$1 AND deleted_at IS NULL LIMIT 1`,[e]);
    const user=result.rows[0];
    if(!user||user.status!=='active'||!await bcrypt.compare(password,user.password_hash)) return send(res,401,{error:'E-mail ou mot de passe incorrect.'});
    const token=newToken(), days=remember?30:7;
    await db.query(`INSERT INTO fame_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+($3||' days')::interval)`,[user.id,tokenHash(token),days]);
    setSessionCookie(res,token,!!remember);
    delete user.password_hash; return send(res,200,{ok:true,user});
  } catch(err) { console.error('FAME login:',err.message); return send(res,500,{error:'Impossible de se connecter pour le moment.'}); }
};
