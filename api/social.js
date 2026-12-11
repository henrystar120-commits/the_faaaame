const db = require('./_lib/db');
const { send, readCookie, tokenHash } = require('./_lib/http');
const { del: deleteBlob } = require('@vercel/blob');

let schemaPromise;
async function ensureSchema() {
  if (!schemaPromise) schemaPromise = db.query(`
    CREATE TABLE IF NOT EXISTS fame_posts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      author_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
      caption text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 2200),
      title text NOT NULL DEFAULT '',
      media_data text,
      media_type text,
      visibility text NOT NULL DEFAULT 'all' CHECK (visibility IN ('all','followers','me')),
      comments_on boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE fame_posts ADD COLUMN IF NOT EXISTS client_request_id text;
    CREATE UNIQUE INDEX IF NOT EXISTS fame_posts_idempotency_idx ON fame_posts(author_id,client_request_id) WHERE client_request_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS fame_action_limits (
      user_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
      action text NOT NULL,
      window_start timestamptz NOT NULL,
      count integer NOT NULL DEFAULT 0,
      PRIMARY KEY(user_id,action,window_start)
    );
    CREATE INDEX IF NOT EXISTS fame_action_limits_window_idx ON fame_action_limits(window_start);
    CREATE INDEX IF NOT EXISTS fame_posts_created_idx ON fame_posts(created_at DESC);
    CREATE INDEX IF NOT EXISTS fame_posts_author_idx ON fame_posts(author_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS fame_post_likes (
      user_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
      post_id uuid NOT NULL REFERENCES fame_posts(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(user_id, post_id)
    );
    CREATE TABLE IF NOT EXISTS fame_post_comments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      post_id uuid NOT NULL REFERENCES fame_posts(id) ON DELETE CASCADE,
      author_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
      body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 300),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS fame_comments_post_idx ON fame_post_comments(post_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS fame_follows (
      follower_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
      followee_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(follower_id, followee_id),
      CHECK(follower_id <> followee_id)
    );
    CREATE INDEX IF NOT EXISTS fame_follows_followee_idx ON fame_follows(followee_id);
    CREATE TABLE IF NOT EXISTS fame_notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
      actor_id uuid REFERENCES fame_users(id) ON DELETE SET NULL,
      kind text NOT NULL CHECK(kind IN ('like','comment','follow','message','system')),
      post_id uuid REFERENCES fame_posts(id) ON DELETE CASCADE,
      message text NOT NULL DEFAULT '',
      read_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS fame_notifications_user_idx ON fame_notifications(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS fame_messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      sender_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
      recipient_id uuid NOT NULL REFERENCES fame_users(id) ON DELETE CASCADE,
      body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 500),
      read_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK(sender_id <> recipient_id)
    );
    CREATE INDEX IF NOT EXISTS fame_messages_pair_idx ON fame_messages(sender_id, recipient_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS fame_messages_recipient_idx ON fame_messages(recipient_id, created_at DESC);
  `).catch(e => { schemaPromise = null; throw e; });
  return schemaPromise;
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
async function allowAction(userId, action, maxPerMinute) {
  const r = await db.query(`INSERT INTO fame_action_limits(user_id,action,window_start,count)
    VALUES($1,$2,date_trunc('minute',now()),1)
    ON CONFLICT(user_id,action,window_start) DO UPDATE
      SET count=fame_action_limits.count+1
      WHERE fame_action_limits.count < $3
    RETURNING count`, [userId, action, maxPerMinute]);
  return r.rowCount > 0;
}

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
          SELECT p.id,p.author_id,p.caption,p.title,p.media_data,p.media_type,p.visibility,p.comments_on,p.created_at,
            u.handle,u.display_name,u.profile_color,u.avatar_data,
            (SELECT count(*)::int FROM fame_post_likes l WHERE l.post_id=p.id) AS likes,
            EXISTS(SELECT 1 FROM fame_post_likes l WHERE l.post_id=p.id AND l.user_id=$1) AS liked,
            (SELECT count(*)::int FROM fame_post_comments c WHERE c.post_id=p.id) AS comments,
            EXISTS(SELECT 1 FROM fame_follows f WHERE f.follower_id=$1 AND f.followee_id=p.author_id) AS following
          FROM fame_posts p JOIN fame_users u ON u.id=p.author_id
          WHERE p.visibility='all' OR p.author_id=$1 OR (p.visibility='followers' AND EXISTS(
            SELECT 1 FROM fame_follows f WHERE f.follower_id=$1 AND f.followee_id=p.author_id))
          ORDER BY p.created_at DESC LIMIT 100`,[me.id]);
        return send(res,200,{ok:true,posts:r.rows});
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
      return send(res,400,{error:'Type de lecture inconnu.'});
    }
    const b=req.body||{}, action=String(b.action||'');
    if(action==='publish'){
      const caption=String(b.caption||'').trim(), title=String(b.title||'').trim();
      const visibility=['all','followers','me'].includes(b.visibility)?b.visibility:'all';
      const commentsOn=b.commentsOn!==false;
      const media=typeof b.mediaData==='string'?b.mediaData:'';
      const mediaUrl=typeof b.mediaUrl==='string'?b.mediaUrl.trim():'';
      const mediaType=String(b.mediaType||'');
      const requestId=String(b.requestId||'');
      if(!uuid(requestId)) return send(res,400,{error:'Identifiant de publication invalide. Réessaie depuis le bouton Publier.'});
      // A retry with the same request ID returns the original post, never creates a duplicate.
      const prior=await db.query(`SELECT id,author_id,caption,title,media_data,media_type,visibility,created_at
        FROM fame_posts WHERE author_id=$1 AND client_request_id=$2 LIMIT 1`,[me.id,requestId]);
      if(prior.rowCount) return send(res,200,{ok:true,post:prior.rows[0],duplicate:true});
      if(!caption && !media && !mediaUrl) return send(res,400,{error:'Ajoute un texte ou un média.'});
      if(caption.length>2200||title.length>120) return send(res,400,{error:'Publication trop longue.'});
      if(media.length>3000000) return send(res,413,{error:'Média trop volumineux.'});
      if(media && !/^data:(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime));base64,/.test(media)) return send(res,400,{error:'Format média non pris en charge.'});
      if(mediaUrl){let u;try{u=new URL(mediaUrl)}catch(_){return send(res,400,{error:'Adresse vidéo invalide.'})}
        if(u.protocol!=='https:'||!(u.hostname.endsWith('.blob.vercel-storage.com')||u.hostname==='blob.vercel-storage.com')||!['video/mp4','video/webm','video/quicktime','video/x-m4v'].includes(mediaType.split(';')[0].toLowerCase())) return send(res,400,{error:'Vidéo distante non autorisée ou format non pris en charge.'});
      }
      if(!await allowAction(me.id,'publish',2)) return send(res,429,{error:'Tu as déjà publié récemment. Attends un instant avant de republier.'});
      const r=await db.query(`INSERT INTO fame_posts(author_id,caption,title,media_data,media_type,visibility,comments_on,client_request_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT(author_id,client_request_id) WHERE client_request_id IS NOT NULL DO NOTHING
        RETURNING id,author_id,caption,title,media_data,media_type,visibility,created_at`,
        [me.id,caption,title,mediaUrl||media||null,mediaType||null,visibility,commentsOn,requestId]);
      if(r.rowCount) return send(res,201,{ok:true,post:r.rows[0]});
      const same=await db.query(`SELECT id,author_id,caption,title,media_data,media_type,visibility,created_at FROM fame_posts WHERE author_id=$1 AND client_request_id=$2`,[me.id,requestId]);
      return send(res,200,{ok:true,post:same.rows[0],duplicate:true});
    }
    if(action==='delete_post'){
      if(!uuid(b.postId)) return send(res,400,{error:'Publication invalide.'});
      const found=await db.query('SELECT media_data FROM fame_posts WHERE id=$1 AND author_id=$2',[b.postId,me.id]);
      if(!found.rowCount) return send(res,404,{error:'Vidéo introuvable ou tu ne peux pas la supprimer.'});
      const mediaUrl=String(found.rows[0].media_data||'');
      // Do not remove the database record if the remote file could not be deleted:
      // the user can retry and the video remains reachable until cleanup succeeds.
      if(mediaUrl.startsWith('https://')){
        let parsed;
        try{parsed=new URL(mediaUrl)}catch(_){return send(res,409,{error:'Adresse du fichier vidéo invalide. La publication est conservée.'})}
        if(parsed.hostname.endsWith('.blob.vercel-storage.com')||parsed.hostname==='blob.vercel-storage.com'){
          if(!process.env.BLOB_READ_WRITE_TOKEN)return send(res,503,{error:'Le stockage vidéo est temporairement indisponible. La publication est conservée ; réessaie plus tard.'});
          try{await deleteBlob(mediaUrl,{token:process.env.BLOB_READ_WRITE_TOKEN});}
          catch(err){console.error('FAME blob cleanup:',err.message);return send(res,502,{error:'Impossible de supprimer le fichier du stockage. La publication est conservée ; réessaie.'})}
        }
      }
      await db.query('DELETE FROM fame_posts WHERE id=$1 AND author_id=$2',[b.postId,me.id]);
      return send(res,200,{ok:true,deleted:true,storageClean:true});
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
      if(!await allowAction(me.id,'comment',10)) return send(res,429,{error:'Tu commentes trop vite. Attends un peu.'});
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
      if(!await allowAction(me.id,'message',12)) return send(res,429,{error:'Tu envoies trop de messages. Fais une petite pause.'});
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
