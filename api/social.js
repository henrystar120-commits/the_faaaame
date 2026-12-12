const db = require('./_lib/db');
const { send, readCookie, tokenHash } = require('./_lib/http');
const { ensureSchema } = require('./_lib/schema');
const { loadEntitlements } = require('./_lib/entitlements');
const boosts = require('./_lib/boosts');
const s3 = require('./_lib/s3');
const VERIFIED = a => `EXISTS(SELECT 1 FROM fame_certifications cc WHERE cc.user_id=${a} AND cc.status='active' AND cc.active_until>now())`;
const BADGE = a => `(SELECT s.plan_code FROM fame_subscriptions s WHERE s.user_id=${a} AND s.status='active' AND s.current_period_end>now())`;
/** Ajoute l'URL de lecture du stockage objet et les champs de transparence. */
function shape(p) {
  const out = { ...p };
  out.media_url = p.media_key ? s3.readUrl(p.media_key) : null;
  out.poster_url = p.poster_key ? s3.readUrl(p.poster_key) : null;
  delete out.media_key; delete out.poster_key;
  return out;
}

async function auth(req) {
  const token = readCookie(req, 'fame_session');
  if (!token) return null;
  const r = await db.query(`SELECT u.id,u.handle,u.display_name FROM fame_sessions s
    JOIN fame_users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at>now() AND u.status='active' AND u.deleted_at IS NULL LIMIT 1`,
    [tokenHash(token)]);
  return r.rows[0] || null;
}
const uuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(v||''));
module.exports = async (req,res) => {
  if (!['GET','POST','PATCH'].includes(req.method)) return send(res,405,{error:'Méthode non autorisée.'});
  try {
    await ensureSchema();
    const me = await auth(req);
    if (!me) return send(res,401,{error:'Connexion requise.'});
    if (req.method === 'GET') {
      const type = String(req.query?.type || 'feed');
      if (type === 'feed') {
        const r = await db.query(`
          SELECT p.id,p.author_id,p.caption,p.title,p.media_data,p.media_type,p.media_key,p.poster_key,p.duration_s,p.is_ai,p.sponsor_name,p.source_note,
            p.visibility,p.comments_on,p.created_at,
            u.handle,u.display_name,u.profile_color,u.avatar_data,${VERIFIED('p.author_id')} AS verified,${BADGE('p.author_id')} AS plan,
            (SELECT count(*)::int FROM fame_post_likes l WHERE l.post_id=p.id) AS likes,
            EXISTS(SELECT 1 FROM fame_post_likes l WHERE l.post_id=p.id AND l.user_id=$1) AS liked,
            (SELECT count(*)::int FROM fame_post_comments c WHERE c.post_id=p.id) AS comments,
            EXISTS(SELECT 1 FROM fame_follows f WHERE f.follower_id=$1 AND f.followee_id=p.author_id) AS following
          FROM fame_posts p JOIN fame_users u ON u.id=p.author_id
          WHERE (p.status='active' OR p.author_id=$1) AND (p.visibility='all' OR p.author_id=$1 OR (p.visibility='followers' AND EXISTS(
            SELECT 1 FROM fame_follows f WHERE f.follower_id=$1 AND f.followee_id=p.author_id)))
          ORDER BY p.created_at DESC LIMIT 100`,[me.id]);
        let posts=r.rows.map(shape);
        try{
          const b=await boosts.pickForViewer(db,me.id,2);
          const ids=new Set(b.map(x=>x.id));posts=posts.filter(x=>!ids.has(x.id));
          b.forEach((x,i)=>{const at=Math.min(posts.length,2+i*6);posts.splice(at,0,{...shape(x),boosted:true});});
        }catch(e){console.error('FAME boosts:',e.message);}
        return send(res,200,{ok:true,posts});
      }
      if (type === 'notifications') {
        const r=await db.query(`SELECT n.id,n.kind,n.message,n.read_at,n.created_at,u.handle,u.display_name
          FROM fame_notifications n LEFT JOIN fame_users u ON u.id=n.actor_id
          WHERE n.user_id=$1 ORDER BY n.created_at DESC LIMIT 100`,[me.id]);
        return send(res,200,{ok:true,notifications:r.rows});
      }
      if (type === 'messages') {
        const r=await db.query(`SELECT DISTINCT ON (peer) peer,handle,display_name,last_message,last_at
          FROM (
            SELECT CASE WHEN m.sender_id=$1 THEN m.recipient_id ELSE m.sender_id END peer,
              u.handle,u.display_name,m.body last_message,m.created_at last_at
            FROM fame_messages m
            JOIN fame_users u ON u.id=CASE WHEN m.sender_id=$1 THEN m.recipient_id ELSE m.sender_id END
            WHERE m.sender_id=$1 OR m.recipient_id=$1
          ) q ORDER BY peer,last_at DESC`,[me.id]);
        return send(res,200,{ok:true,threads:r.rows});
      }
      if (type === 'thread') {
        const peer=String(req.query?.peer||'');
        if(!uuid(peer)||peer===me.id) return send(res,400,{error:'Destinataire invalide.'});
        const r=await db.query(`SELECT id,sender_id,recipient_id,body,created_at FROM fame_messages
          WHERE (sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1)
          ORDER BY created_at ASC LIMIT 200`,[me.id,peer]);
        await db.query(`UPDATE fame_messages SET read_at=now() WHERE sender_id=$2 AND recipient_id=$1 AND read_at IS NULL`,[me.id,peer]);
        return send(res,200,{ok:true,messages:r.rows});
      }
      if (type === 'comments') {
        const post=String(req.query?.post||'');
        if(!uuid(post)) return send(res,400,{error:'Publication invalide.'});
        const r=await db.query(`SELECT c.id,c.body,c.created_at,c.author_id,u.handle,u.display_name,u.profile_color
          FROM fame_post_comments c JOIN fame_users u ON u.id=c.author_id
          WHERE c.post_id=$1 ORDER BY c.created_at ASC LIMIT 200`,[post]);
        return send(res,200,{ok:true,comments:r.rows});
      }
      if (type === 'users') {
        const qq=String(req.query?.q||'').trim().toLowerCase().replace(/[%_]/g,'').slice(0,30);
        if(qq.length<2) return send(res,200,{ok:true,users:[]});
        const r=await db.query(`SELECT u.id,u.handle,u.display_name,u.profile_color,u.avatar_data,${VERIFIED('u.id')} AS verified,
            (SELECT count(*)::int FROM fame_follows f WHERE f.followee_id=u.id) AS followers,
            EXISTS(SELECT 1 FROM fame_follows f WHERE f.follower_id=$1 AND f.followee_id=u.id) AS following
          FROM fame_users u WHERE u.status='active' AND u.deleted_at IS NULL AND (lower(u.handle::text) LIKE $2 OR lower(u.display_name) LIKE $2)
          ORDER BY followers DESC LIMIT 20`,[me.id,qq+'%']);
        return send(res,200,{ok:true,users:r.rows});
      }
      return send(res,400,{error:'Type de lecture inconnu.'});
    }
    const b=req.body||{}, action=String(b.action||'');
    if(action==='publish'){
      const caption=String(b.caption||'').trim(), title=String(b.title||'').trim();
      const visibility=['all','followers','me'].includes(b.visibility)?b.visibility:'all';
      const media=typeof b.mediaData==='string'?b.mediaData:'';
      const mediaType=String(b.mediaType||'');
      const mediaKey=b.mediaKey?String(b.mediaKey):null, posterKey=b.posterKey?String(b.posterKey):null;
      const duration=Math.round(Number(b.durationS))||null;
      const isAi=b.isAi===true, sponsor=b.sponsorName?String(b.sponsorName).trim().slice(0,40):null, source=b.sourceNote?String(b.sourceNote).trim().slice(0,80):null;
      if(!caption && !media && !mediaKey) return send(res,400,{error:'Ajoute un texte ou un média.'});
      if(caption.length>2200||title.length>120) return send(res,400,{error:'Publication trop longue.'});
      if(media.length>3000000) return send(res,413,{error:'Média trop volumineux (limite 2,2 Mo environ).'});
      if(media && !/^data:(image\/(jpeg|png|webp|gif)|video\/mp4);base64,/.test(media)) return send(res,400,{error:'Format média non pris en charge.'});
      const {ent}=await loadEntitlements(db,me.id);
      if(duration && duration>ent.max_video_seconds) return send(res,403,{error:`Durée maximale avec ta formule : ${ent.max_video_seconds} s.`,upgrade:true});
      const today=await db.query(`SELECT count(*)::int n FROM fame_posts WHERE author_id=$1 AND created_at>now()-interval '24 hours'`,[me.id]);
      if(today.rows[0].n>=ent.posts_per_day) return send(res,429,{error:`Limite de ${ent.posts_per_day} publications par 24 h atteinte.`,upgrade:true});
      for(const [k,kind] of [[mediaKey,'video'],[posterKey,'poster']]){
        if(!k) continue;
        const m=await db.query(`SELECT 1 FROM fame_media WHERE storage_key=$1 AND owner_id=$2 AND kind=$3 AND status='ready'`,[k,me.id,kind]);
        if(!m.rowCount) return send(res,400,{error:'Fichier média introuvable ou non confirmé.'});
      }
      const r=await db.query(`INSERT INTO fame_posts(author_id,caption,title,media_data,media_type,visibility,media_key,poster_key,duration_s,is_ai,sponsor_name,source_note)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id,author_id,caption,title,media_data,media_type,media_key,poster_key,duration_s,is_ai,sponsor_name,source_note,visibility,created_at`,
        [me.id,caption,title,media||null,mediaType||(mediaKey?'video/mp4':null),visibility,mediaKey,posterKey,duration,isAi,sponsor,source]);
      return send(res,201,{ok:true,post:shape(r.rows[0])});
    }
    if(action==='delete_post'){
      if(!uuid(b.postId)) return send(res,400,{error:'Publication invalide.'});
      const r=await db.query('DELETE FROM fame_posts WHERE id=$1 AND author_id=$2 RETURNING media_key,poster_key',[b.postId,me.id]);
      if(!r.rowCount) return send(res,404,{error:'Publication introuvable.'});
      for(const k of [r.rows[0].media_key,r.rows[0].poster_key]) if(k){await db.query(`UPDATE fame_media SET status='deleted' WHERE storage_key=$1`,[k]);s3.remove(k).catch(()=>{});}
      return send(res,200,{ok:true});
    }
    if(action==='report'){
      const type=['post','comment','user'].includes(b.targetType)?b.targetType:null;
      if(!type||!uuid(b.targetId)) return send(res,400,{error:'Signalement invalide.'});
      const reason=Math.max(0,Math.min(20,Math.floor(Number(b.reason))||0));
      const dup=await db.query(`SELECT 1 FROM fame_reports WHERE reporter_id=$1 AND target_type=$2 AND target_id=$3 AND status='open'`,[me.id,type,b.targetId]);
      if(!dup.rowCount) await db.query(`INSERT INTO fame_reports(reporter_id,target_type,target_id,reason_code,details) VALUES($1,$2,$3,$4,$5)`,[me.id,type,b.targetId,reason,String(b.details||'').slice(0,300)||null]);
      return send(res,200,{ok:true});
    }
    if(action==='like'){
      if(!uuid(b.postId)) return send(res,400,{error:'Publication invalide.'});
      const exists=await db.query('SELECT author_id FROM fame_posts WHERE id=$1',[b.postId]);
      if(!exists.rowCount) return send(res,404,{error:'Publication introuvable.'});
      const old=await db.query('DELETE FROM fame_post_likes WHERE user_id=$1 AND post_id=$2 RETURNING post_id',[me.id,b.postId]);
      let liked=false;
      if(!old.rowCount){await db.query('INSERT INTO fame_post_likes(user_id,post_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[me.id,b.postId]);liked=true;
        if(exists.rows[0].author_id!==me.id) await db.query(`INSERT INTO fame_notifications(user_id,actor_id,kind,post_id,message) VALUES($1,$2,'like',$3,$4)`,[exists.rows[0].author_id,me.id,b.postId,me.display_name+' aime ta publication.']);}
      return send(res,200,{ok:true,liked});
    }
    if(action==='comment'){
      const body=String(b.body||'').trim();
      if(!uuid(b.postId)||!body||body.length>300) return send(res,400,{error:'Commentaire invalide (300 caractères maximum).'});
      const p=await db.query('SELECT author_id,comments_on FROM fame_posts WHERE id=$1',[b.postId]);
      if(!p.rowCount) return send(res,404,{error:'Publication introuvable.'});
      if(!p.rows[0].comments_on) return send(res,403,{error:'Les commentaires sont désactivés.'});
      const r=await db.query(`INSERT INTO fame_post_comments(post_id,author_id,body) VALUES($1,$2,$3)
        RETURNING id,body,created_at,author_id`,[b.postId,me.id,body]);
      if(p.rows[0].author_id!==me.id) await db.query(`INSERT INTO fame_notifications(user_id,actor_id,kind,post_id,message) VALUES($1,$2,'comment',$3,$4)`,[p.rows[0].author_id,me.id,b.postId,me.display_name+' a commenté ta publication.']);
      return send(res,201,{ok:true,comment:r.rows[0]});
    }
    if(action==='follow'){
      if(!uuid(b.userId)||b.userId===me.id) return send(res,400,{error:'Compte invalide.'});
      const old=await db.query('DELETE FROM fame_follows WHERE follower_id=$1 AND followee_id=$2 RETURNING follower_id',[me.id,b.userId]);
      let following=false;
      if(!old.rowCount){await db.query('INSERT INTO fame_follows(follower_id,followee_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[me.id,b.userId]);following=true;
        await db.query(`INSERT INTO fame_notifications(user_id,actor_id,kind,message) VALUES($1,$2,'follow',$3)`,[b.userId,me.id,me.display_name+' a commencé à te suivre.']);}
      return send(res,200,{ok:true,following});
    }
    if(action==='message'){
      if(!uuid(b.userId)||b.userId===me.id) return send(res,400,{error:'Destinataire invalide.'});
      const body=String(b.body||'').trim();
      if(!body||body.length>500) return send(res,400,{error:'Message invalide (500 caractères maximum).'});
      const exists=await db.query(`SELECT id FROM fame_users WHERE id=$1 AND status='active' AND deleted_at IS NULL`,[b.userId]);
      if(!exists.rowCount) return send(res,404,{error:'Compte introuvable.'});
      const r=await db.query(`INSERT INTO fame_messages(sender_id,recipient_id,body) VALUES($1,$2,$3)
        RETURNING id,sender_id,recipient_id,body,created_at`,[me.id,b.userId,body]);
      await db.query(`INSERT INTO fame_notifications(user_id,actor_id,kind,message) VALUES($1,$2,'message',$3)`,[b.userId,me.id,'Nouveau message de '+me.display_name+'.']);
      return send(res,201,{ok:true,message:r.rows[0]});
    }
    if(action==='read_notification'){
      if(!uuid(b.id)) return send(res,400,{error:'Notification invalide.'});
      await db.query('UPDATE fame_notifications SET read_at=now() WHERE id=$1 AND user_id=$2',[b.id,me.id]);
      return send(res,200,{ok:true});
    }
    return send(res,400,{error:'Action inconnue.'});
  } catch(e) {
    console.error('FAME social:',e.message);
    return send(res,500,{error:'Le service social est momentanément indisponible.'});
  }
};
