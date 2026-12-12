const db = require('./_lib/db');
const {send,readCookie,tokenHash} = require('./_lib/http');
const {ensureSchema}=require('./_lib/schema');
const VERIFIED=a=>`EXISTS(SELECT 1 FROM fame_certifications cc WHERE cc.user_id=${a} AND cc.status='active' AND cc.active_until>now())`;
const COUNTS=a=>`(SELECT count(*)::int FROM fame_follows f WHERE f.followee_id=${a}) AS followers,(SELECT count(*)::int FROM fame_follows f WHERE f.follower_id=${a}) AS following,(SELECT count(*)::int FROM fame_posts p WHERE p.author_id=${a} AND p.status='active' AND p.visibility='all') AS posts`;
async function currentUser(req){
  const token=readCookie(req,'fame_session');
  if(!token) return null;
  const r=await db.query(`SELECT u.id FROM fame_sessions s JOIN fame_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.status='active' AND u.deleted_at IS NULL LIMIT 1`,[tokenHash(token)]);
  return r.rows[0]||null;
}
module.exports=async(req,res)=>{
  if(!['GET','PUT'].includes(req.method)) return send(res,405,{error:'Méthode non autorisée.'});
  try{
    await ensureSchema();
    const user=await currentUser(req);
    if(!user) return send(res,401,{error:'Connexion requise.'});
    if(req.method==='GET'){
      const who=String(req.query?.handle||'').toLowerCase();
      if(who){ // profil public d'un autre membre
        const r=await db.query(`SELECT u.id,u.handle,u.display_name,u.bio,u.profile_color,u.avatar_data,${VERIFIED('u.id')} AS verified,
            (SELECT s.plan_code FROM fame_subscriptions s WHERE s.user_id=u.id AND s.status='active' AND s.current_period_end>now()) AS plan,${COUNTS('u.id')},
            EXISTS(SELECT 1 FROM fame_follows f WHERE f.follower_id=$2 AND f.followee_id=u.id) AS i_follow
          FROM fame_users u WHERE lower(u.handle::text)=$1 AND u.status='active' AND u.deleted_at IS NULL`,[who,user.id]);
        if(!r.rows[0]) return send(res,404,{error:'Profil introuvable.'});
        const posts=await db.query(`SELECT id,title,left(caption,150) AS caption,media_type,(media_key IS NOT NULL OR media_data IS NOT NULL) AS has_media,created_at FROM fame_posts WHERE author_id=$1 AND status='active' AND visibility='all' ORDER BY created_at DESC LIMIT 30`,[r.rows[0].id]);
        return send(res,200,{ok:true,profile:r.rows[0],posts:posts.rows});
      }
      const r=await db.query(`SELECT handle,display_name,bio,profile_color,avatar_data,role,${VERIFIED('id')} AS verified,${COUNTS('id')} FROM fame_users WHERE id=$1`,[user.id]);
      return send(res,200,{ok:true,profile:r.rows[0]});
    }
    const body=req.body||{};
    const name=String(body.name||'').trim(), handle=String(body.handle||'').trim().toLowerCase();
    const bio=String(body.bio||'').trim(), color=String(body.color||'#7b61ff');
    const avatar=body.avatar==null?'':String(body.avatar);
    if(!name||name.length>30) return send(res,400,{error:'Le nom doit contenir de 1 à 30 caractères.'});
    if(!/^[a-z0-9_.]{3,24}$/.test(handle)) return send(res,400,{error:'Identifiant invalide (3 à 24 caractères).'});
    if(bio.length>120) return send(res,400,{error:'La bio est limitée à 120 caractères.'});
    if(!/^#[0-9a-fA-F]{6}$/.test(color)) return send(res,400,{error:'Couleur invalide.'});
    if(avatar.length>900000) return send(res,400,{error:'Photo trop volumineuse. Choisis une image plus légère.'});
    const r=await db.query(`UPDATE fame_users SET handle=$2,display_name=$3,bio=$4,profile_color=$5,avatar_data=$6 WHERE id=$1 RETURNING handle,display_name,bio,profile_color,avatar_data`,[user.id,handle,name,bio,color,avatar||null]);
    return send(res,200,{ok:true,profile:r.rows[0]});
  }catch(e){
    if(e.code==='23505') return send(res,409,{error:'Cet identifiant est déjà utilisé.'});
    console.error('FAME profile:',e.message);
    return send(res,500,{error:'Impossible de synchroniser le profil.'});
  }
};
