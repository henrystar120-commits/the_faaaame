const db = require('../_lib/db');
const bcrypt = require('bcryptjs');
const {ensureSchema}=require('../_lib/schema');
const {send,newToken,tokenHash,setSessionCookie,validEmail}=require('../_lib/http');
module.exports = async (req,res) => {
  if(req.method!=='POST') return send(res,405,{error:'Méthode non autorisée.'});
  try {
    await ensureSchema();
    const {email,password,username,ageConfirmed,termsVersion='1.0'}=req.body||{};
    const e=String(email||'').trim().toLowerCase(), u=String(username||'').trim().toLowerCase();
    if(!validEmail(e)) return send(res,400,{error:'Adresse e-mail invalide.'});
    if(!/^[a-z0-9_.]{3,24}$/.test(u)) return send(res,400,{error:'Pseudo : 3 à 24 caractères (lettres, chiffres, _ ou .).'});
    if(typeof password!=='string'||password.length<8||password.length>128) return send(res,400,{error:'Le mot de passe doit contenir au moins 8 caractères.'});
    if(ageConfirmed!==true) return send(res,400,{error:'Confirme que tu as 13 ans ou plus et accepte les conditions.'});
    const hash=await bcrypt.hash(password,12);
    const result=await db.query(`INSERT INTO fame_users(handle,email,password_hash,display_name,age_confirmed_at,terms_version,terms_accepted_at) VALUES($1,$2,$3,$4,now(),$5,now()) RETURNING id,handle,email,display_name,created_at`,[u,e,hash,u,termsVersion]);
    const user=result.rows[0], token=newToken();
    await db.query(`INSERT INTO fame_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '30 days')`,[user.id,tokenHash(token)]);
    setSessionCookie(res,token,true);
    return send(res,201,{ok:true,user});
  } catch(err) {
    if(err.code==='23505') return send(res,409,{error:'Cet e-mail ou ce pseudo est déjà utilisé.'});
    console.error('FAME register:',err.message); return send(res,500,{error:'Impossible de créer le compte pour le moment.'});
  }
};
