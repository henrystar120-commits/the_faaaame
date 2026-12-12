const db=require('../_lib/db');
const {send,readCookie,tokenHash}=require('../_lib/http');
const {ensureSchema}=require('../_lib/schema');
const {loadEntitlements}=require('../_lib/entitlements');
module.exports=async(req,res)=>{
 if(req.method!=='GET')return send(res,405,{error:'Méthode non autorisée.'});
 try{
  await ensureSchema();
  const token=readCookie(req,'fame_session');
  if(!token)return send(res,401,{authenticated:false});
  const q=await db.query(`SELECT u.id,u.handle,u.email,u.display_name,u.created_at,u.ft_id,u.account_role,
    COALESCE(NULLIF(u.account_role,'member'),NULLIF(u.account_role,''),NULLIF(u.role,''),'member') AS role
    FROM fame_sessions s JOIN fame_users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at>now() AND u.status='active' AND u.deleted_at IS NULL LIMIT 1`,[tokenHash(token)]);
  if(!q.rows[0])return send(res,401,{authenticated:false});
  const e=await loadEntitlements(db,q.rows[0].id);
  return send(res,200,{authenticated:true,user:{...q.rows[0],verified:e.certified,plan:e.planCode,planName:e.planName,badge:e.ent.badge}});
 }catch(err){console.error('FAME session:',err.message);return send(res,500,{error:'Impossible de vérifier la session.'});}
};
