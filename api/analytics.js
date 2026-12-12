/*
 * /api/analytics
 *   POST {events:[{t:'impression'|'view'|'complete'|'share', p:postId, ms?, b?:boostId}]}  (≤ 50, spectateur connecté)
 *   GET  ?type=overview&days=7|30|90   statistiques du créateur (profondeur selon la formule)
 *   GET  ?type=post&id=                statistiques d'une vidéo
 */
const db = require('./_lib/db');
const { send, readJson, query, isUuid } = require('./_lib/http');
const { requireUser } = require('./_lib/session');
const { ensureSchema } = require('./_lib/schema');
const { loadEntitlements } = require('./_lib/entitlements');
const boosts = require('./_lib/boosts');

const KINDS = ['impression', 'view', 'complete', 'share'];

async function record(user, events) {
  let accepted = 0;
  await db.tx(async c => {
    for (const e of events.slice(0, 50)) {
      if (!e || !KINDS.includes(e.t) || !isUuid(e.p)) continue;
      const ms = Math.max(0, Math.min(3600000, Math.round(Number(e.ms) || 0)));
      const post = (await c.query(`SELECT author_id FROM fame_posts WHERE id=$1 AND status='active' AND (visibility='all' OR author_id=$2 OR EXISTS(SELECT 1 FROM fame_follows f WHERE f.follower_id=$2 AND f.followee_id=author_id))`, [e.p, user.id])).rows[0];
      if (!post || post.author_id === user.id) continue;       // pas d'auto-comptage
      if (e.t !== 'share') {
        const dup = await c.query(`SELECT 1 FROM fame_events WHERE viewer_id=$1 AND post_id=$2 AND kind=$3 AND created_at>now()-interval '30 minutes' LIMIT 1`, [user.id, e.p, e.t]);
        if (dup.rowCount) { if (e.t === 'view' && ms > 0) await c.query(`UPDATE fame_events SET watch_ms=GREATEST(watch_ms,$4) WHERE id=(SELECT id FROM fame_events WHERE viewer_id=$1 AND post_id=$2 AND kind=$3 ORDER BY id DESC LIMIT 1)`, [user.id, e.p, e.t, ms]); continue; }
      }
      let boostId = null;
      if (e.t === 'impression' && isUuid(e.b)) {
        if (await boosts.countImpression(c, e.b, e.p, user.id)) boostId = e.b;
      }
      await c.query(`INSERT INTO fame_events(post_id,viewer_id,kind,watch_ms,boost_id) VALUES($1,$2,$3,$4,$5)`, [e.p, user.id, e.t, ms, boostId]);
      if (e.t === 'view') await c.query('UPDATE fame_posts SET views=views+1 WHERE id=$1', [e.p]);
      accepted++;
    }
  });
  return accepted;
}

async function overview(user, daysReq) {
  const { ent } = await loadEntitlements(db, user.id);
  const days = Math.max(1, Math.min(Number(daysReq) || 7, ent.analytics_days));
  const level = ent.analytics_level;
  const since = `now() - ($2 || ' days')::interval`;
  const base = `FROM fame_events e JOIN fame_posts p ON p.id=e.post_id WHERE p.author_id=$1 AND e.created_at>${since}`;
  const tot = (await db.query(`SELECT count(*) FILTER (WHERE e.kind='impression')::int AS impressions, count(*) FILTER (WHERE e.kind='view')::int AS views,
      count(DISTINCT e.viewer_id) FILTER (WHERE e.kind='view')::int AS unique_viewers, count(*) FILTER (WHERE e.kind='complete')::int AS completes,
      count(*) FILTER (WHERE e.kind='share')::int AS shares, COALESCE(round(avg(e.watch_ms) FILTER (WHERE e.kind='view' AND e.watch_ms>0)),0)::int AS avg_watch_ms ${base}`, [user.id, String(days)])).rows[0];
  const likes = (await db.query(`SELECT count(*)::int n FROM fame_post_likes l JOIN fame_posts p ON p.id=l.post_id WHERE p.author_id=$1 AND l.created_at>${since}`, [user.id, String(days)])).rows[0].n;
  const comments = (await db.query(`SELECT count(*)::int n FROM fame_post_comments c JOIN fame_posts p ON p.id=c.post_id WHERE p.author_id=$1 AND c.created_at>${since}`, [user.id, String(days)])).rows[0].n;
  const followers = (await db.query(`SELECT count(*)::int n FROM fame_follows WHERE followee_id=$1 AND created_at>${since}`, [user.id, String(days)])).rows[0].n;
  const out = { days, maxDays: ent.analytics_days, level, totals: { ...tot, likes, comments, newFollowers: followers, completionRate: tot.views ? Math.round(tot.completes / tot.views * 100) : 0 }, locked: [] };
  if (level === 'basic') out.locked.push('series', 'top', 'advanced'); else {
    out.series = (await db.query(`SELECT to_char(d,'YYYY-MM-DD') AS day, COALESCE(v.views,0)::int AS views, COALESCE(v.impressions,0)::int AS impressions
      FROM generate_series((now() - ($2 || ' days')::interval)::date + 1, now()::date, '1 day') d
      LEFT JOIN (SELECT e.created_at::date AS day, count(*) FILTER (WHERE e.kind='view') AS views, count(*) FILTER (WHERE e.kind='impression') AS impressions
        ${base} GROUP BY 1) v ON v.day=d::date ORDER BY d`, [user.id, String(days)])).rows;
    out.top = (await db.query(`SELECT p.id, COALESCE(NULLIF(p.title,''),left(p.caption,40)) AS title, count(*) FILTER (WHERE e.kind='view')::int AS views,
        count(*) FILTER (WHERE e.kind='complete')::int AS completes ${base} GROUP BY p.id,p.title,p.caption ORDER BY views DESC LIMIT 5`, [user.id, String(days)])).rows;
    if (level !== 'advanced') out.locked.push('advanced');
  }
  if (level === 'advanced') {
    out.hours = (await db.query(`SELECT extract(hour FROM e.created_at AT TIME ZONE 'Africa/Libreville')::int AS hour, count(*)::int AS views ${base} AND e.kind='view' GROUP BY 1 ORDER BY 1`, [user.id, String(days)])).rows;
    out.boosts = (await db.query(`SELECT count(*)::int AS boosts, COALESCE(sum(impressions_delivered),0)::int AS delivered, COALESCE(sum(price_xaf),0)::int AS spent FROM fame_boosts WHERE user_id=$1 AND status IN ('active','paused','completed') AND created_at>${since}`, [user.id, String(days)])).rows[0];
  }
  return out;
}

async function postStats(user, id) {
  const { ent } = await loadEntitlements(db, user.id);
  const p = (await db.query(`SELECT id,COALESCE(NULLIF(title,''),left(caption,40)) AS title,duration_s,views FROM fame_posts WHERE id=$1 AND author_id=$2`, [id, user.id])).rows[0];
  if (!p) return null;
  const t = (await db.query(`SELECT count(*) FILTER (WHERE kind='impression')::int AS impressions, count(*) FILTER (WHERE kind='view')::int AS views,
      count(*) FILTER (WHERE kind='complete')::int AS completes, count(*) FILTER (WHERE kind='share')::int AS shares,
      COALESCE(round(avg(watch_ms) FILTER (WHERE kind='view' AND watch_ms>0)),0)::int AS avg_watch_ms,
      count(*) FILTER (WHERE boost_id IS NOT NULL)::int AS boosted_impressions
    FROM fame_events WHERE post_id=$1 AND created_at>now() - ($2 || ' days')::interval`, [id, String(ent.analytics_days)])).rows[0];
  const likes = (await db.query('SELECT count(*)::int n FROM fame_post_likes WHERE post_id=$1', [id])).rows[0].n;
  const comments = (await db.query('SELECT count(*)::int n FROM fame_post_comments WHERE post_id=$1', [id])).rows[0].n;
  const out = { post: p, totals: { ...t, likes, comments, completionRate: t.views ? Math.round(t.completes / t.views * 100) : 0 }, level: ent.analytics_level };
  if (ent.analytics_level === 'advanced' && p.duration_s) {
    out.retention = (await db.query(`SELECT width_bucket(LEAST(watch_ms/1000.0,$2::float8-0.001),0,$2::float8,5) AS bucket, count(*)::int AS viewers
      FROM fame_events WHERE post_id=$1 AND kind='view' GROUP BY 1 ORDER BY 1`, [id, p.duration_s])).rows;
  }
  return out;
}

module.exports = async (req, res) => {
  try {
    await ensureSchema();
    const user = await requireUser(req, res);
    if (!user) return;
    if (req.method === 'POST') {
      const b = await readJson(req);
      if (!Array.isArray(b.events)) return send(res, 400, { error: 'Événements invalides.' });
      return send(res, 200, { ok: true, accepted: await record(user, b.events) });
    }
    if (req.method === 'GET') {
      const q = query(req);
      if (q.type === 'overview') return send(res, 200, { ok: true, ...(await overview(user, q.days)) });
      if (q.type === 'post') {
        if (!isUuid(q.id)) return send(res, 400, { error: 'Publication invalide.' });
        const s = await postStats(user, q.id);
        return s ? send(res, 200, { ok: true, ...s }) : send(res, 404, { error: 'Publication introuvable.' });
      }
      return send(res, 400, { error: 'Type de lecture inconnu.' });
    }
    return send(res, 405, { error: 'Méthode non autorisée.' });
  } catch (e) {
    if (e.status) return send(res, e.status, { error: e.message });
    console.error('FAME analytics:', e.message);
    return send(res, 500, { error: 'Les statistiques sont momentanément indisponibles.' });
  }
};
