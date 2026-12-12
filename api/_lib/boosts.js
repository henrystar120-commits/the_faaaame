/* Boosts : sélection des vidéos poussées dans un fil et comptage des affichages livrés. */
async function pickForViewer(db, viewerId, limit = 2) {
  await db.query(`UPDATE fame_boosts SET status='completed',updated_at=now()
    WHERE status='active' AND (ends_at<=now() OR impressions_delivered>=impressions_target)`);
  const r = await db.query(`
    SELECT b.id AS boost_id, p.id,p.author_id,p.caption,p.title,p.media_data,p.media_type,p.media_key,p.poster_key,p.duration_s,p.is_ai,p.sponsor_name,p.source_note,
      p.visibility,p.comments_on,p.created_at,u.handle,u.display_name,u.profile_color,u.avatar_data,
      (SELECT count(*)::int FROM fame_post_likes l WHERE l.post_id=p.id) AS likes,
      EXISTS(SELECT 1 FROM fame_post_likes l WHERE l.post_id=p.id AND l.user_id=$1) AS liked,
      (SELECT count(*)::int FROM fame_post_comments c WHERE c.post_id=p.id) AS comments,
      EXISTS(SELECT 1 FROM fame_follows f WHERE f.follower_id=$1 AND f.followee_id=p.author_id) AS following,
      EXISTS(SELECT 1 FROM fame_certifications c WHERE c.user_id=p.author_id AND c.status='active' AND c.active_until>now()) AS verified
    FROM fame_boosts b
    JOIN fame_posts p ON p.id=b.post_id AND p.status='active' AND p.visibility='all'
    JOIN fame_users u ON u.id=p.author_id AND u.status='active' AND u.deleted_at IS NULL
    LEFT JOIN fame_boost_impressions i ON i.boost_id=b.id AND i.viewer_id=$1
    WHERE b.status='active' AND b.ends_at>now() AND b.impressions_delivered<b.impressions_target
      AND b.user_id<>$1 AND COALESCE(i.n,0)<2
    ORDER BY (b.impressions_target-b.impressions_delivered)::float8 / GREATEST(extract(epoch FROM (b.ends_at-now())),60) DESC, random()
    LIMIT $2`, [viewerId, limit]);
  return r.rows;
}
/** Compte un affichage de boost (max 2 par spectateur et par boost). Retourne true si compté. */
async function countImpression(c, boostId, postId, viewerId) {
  const b = (await c.query(`SELECT id FROM fame_boosts WHERE id=$1 AND post_id=$2 AND status='active' AND user_id<>$3 FOR UPDATE`, [boostId, postId, viewerId])).rows[0];
  if (!b) return false;
  const i = await c.query(`INSERT INTO fame_boost_impressions(boost_id,viewer_id,n) VALUES($1,$2,1)
    ON CONFLICT (boost_id,viewer_id) DO UPDATE SET n=fame_boost_impressions.n+1,last_at=now() WHERE fame_boost_impressions.n<2 RETURNING n`, [boostId, viewerId]);
  if (!i.rowCount) return false;
  await c.query(`UPDATE fame_boosts SET impressions_delivered=impressions_delivered+1,
    status=CASE WHEN impressions_delivered+1>=impressions_target THEN 'completed' ELSE status END, updated_at=now() WHERE id=$1`, [boostId]);
  return true;
}
module.exports = { pickForViewer, countImpression };
