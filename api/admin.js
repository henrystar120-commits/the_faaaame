/*
 * /api/admin : administration (rôle 'admin' ; 'moderator' limité aux signalements, publications et certifications).
 *   GET  ?type=overview | users&q=&page= | user&id= | payments&status= | certifications&status= | boosts&status= | reports&status= | catalog | audit
 *   POST {action: user_role | user_status | grant_plan | revoke_plan | set_overrides | cert_decide | cert_revoke | payment_confirm |
 *                 boost_status | report_resolve | post_status | plan_update | product_update}
 * Chaque écriture est journalisée dans fame_admin_audit.
 */
const db = require('./_lib/db');
const { send, readJson, query, isUuid } = require('./_lib/http');
const { requireRole } = require('./_lib/session');
const { ensureSchema } = require('./_lib/schema');
const { loadEntitlements } = require('./_lib/entitlements');
const pay = require('./_lib/payments');

const MOD_ACTIONS = ['cert_decide', 'report_resolve', 'post_status'];
const MOD_TYPES = ['overview', 'certifications', 'reports'];
const audit = (c, admin, action, type, id, detail) => c.query(`INSERT INTO fame_admin_audit(admin_id,action,target_type,target_id,detail) VALUES($1,$2,$3,$4,$5)`, [admin.id, action, type, id ? String(id) : null, JSON.stringify(detail || {})]);
const notify = (c, userId, msg) => c.query(`INSERT INTO fame_notifications(user_id,kind,message) VALUES($1,'system',$2)`, [userId, msg]);
const page = q => Math.max(0, (parseInt(q.page, 10) || 0)) * 25;

async function read(q, me) {
  const t = q.type;
  if (t === 'overview') {
    const r = await db.query(`SELECT
      (SELECT count(*)::int FROM fame_users WHERE deleted_at IS NULL) AS users,
      (SELECT count(*)::int FROM fame_users WHERE created_at>now()-interval '7 days') AS new_users_7d,
      (SELECT count(*)::int FROM fame_posts WHERE status='active') AS posts,
      (SELECT count(*)::int FROM fame_reports WHERE status='open') AS open_reports,
      (SELECT count(*)::int FROM fame_certifications WHERE status='submitted') AS pending_certifications,
      (SELECT count(*)::int FROM fame_payments WHERE status='pending') AS pending_payments,
      (SELECT count(*)::int FROM fame_payments WHERE status='mismatch') AS mismatched_payments,
      (SELECT COALESCE(sum(amount_xaf),0)::int FROM fame_payments WHERE status='succeeded' AND paid_at>now()-interval '30 days') AS revenue_30d,
      (SELECT count(*)::int FROM fame_boosts WHERE status='active') AS active_boosts`);
    const subs = await db.query(`SELECT plan_code, count(*)::int AS n FROM fame_subscriptions WHERE status='active' AND current_period_end>now() GROUP BY 1 ORDER BY 1`);
    const rev = await db.query(`SELECT purpose, COALESCE(sum(amount_xaf),0)::int AS xaf FROM fame_payments WHERE status='succeeded' AND paid_at>now()-interval '30 days' GROUP BY 1`);
    return { ...r.rows[0], subscriptions: subs.rows, revenueByPurpose: rev.rows };
  }
  if (t === 'users') {
    const s = '%' + String(q.q || '').trim().toLowerCase().replace(/[%_]/g, '') + '%';
    const r = await db.query(`SELECT u.id,u.handle,u.email,u.display_name,u.role,u.status,u.created_at,u.verified,
        (SELECT plan_code FROM fame_subscriptions s WHERE s.user_id=u.id AND s.status='active' AND s.current_period_end>now()) AS plan
      FROM fame_users u WHERE u.deleted_at IS NULL AND (lower(u.handle::text) LIKE $1 OR lower(u.email::text) LIKE $1 OR lower(u.display_name) LIKE $1)
      ORDER BY u.created_at DESC LIMIT 25 OFFSET $2`, [s, page(q)]);
    return { users: r.rows };
  }
  if (t === 'user') {
    if (!isUuid(q.id)) return { error: 'Compte invalide.' };
    const u = (await db.query(`SELECT id,handle,email,display_name,role,status,created_at,verified,entitlement_overrides FROM fame_users WHERE id=$1`, [q.id])).rows[0];
    if (!u) return { error: 'Compte introuvable.' };
    const [ent, pays, posts] = await Promise.all([loadEntitlements(db, q.id),
      db.query(`SELECT id,purpose,amount_xaf,status,operator,created_at FROM fame_payments WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10`, [q.id]),
      db.query(`SELECT count(*)::int n FROM fame_posts WHERE author_id=$1`, [q.id])]);
    return { user: u, entitlements: ent, payments: pays.rows, posts: posts.rows[0].n };
  }
  if (t === 'payments') {
    const r = await db.query(`SELECT p.id,p.purpose,p.plan_code,p.product_code,p.amount_xaf,p.status,p.operator,p.msisdn,p.provider,p.provider_ref,p.failure_reason,p.created_at,p.paid_at,u.handle
      FROM fame_payments p JOIN fame_users u ON u.id=p.user_id WHERE ($1='' OR p.status=$1) ORDER BY p.created_at DESC LIMIT 25 OFFSET $2`, [String(q.status || ''), page(q)]);
    return { payments: r.rows.map(p => ({ ...p, msisdn: p.msisdn.slice(0, -4).replace(/\d/g, '•') + p.msisdn.slice(-4) })) };
  }
  if (t === 'certifications') {
    const r = await db.query(`SELECT c.*,u.handle,u.display_name,(SELECT count(*)::int FROM fame_posts p WHERE p.author_id=c.user_id) AS posts,
        (SELECT count(*)::int FROM fame_follows f WHERE f.followee_id=c.user_id) AS followers
      FROM fame_certifications c JOIN fame_users u ON u.id=c.user_id WHERE ($1='' OR c.status=$1) ORDER BY c.created_at DESC LIMIT 25 OFFSET $2`, [String(q.status || ''), page(q)]);
    return { certifications: r.rows };
  }
  if (t === 'boosts') {
    const r = await db.query(`SELECT b.*,u.handle,left(p.caption,60) AS caption FROM fame_boosts b JOIN fame_users u ON u.id=b.user_id JOIN fame_posts p ON p.id=b.post_id
      WHERE ($1='' OR b.status=$1) ORDER BY b.created_at DESC LIMIT 25 OFFSET $2`, [String(q.status || ''), page(q)]);
    return { boosts: r.rows };
  }
  if (t === 'reports') {
    const r = await db.query(`SELECT r.*,ru.handle AS reporter,
        CASE WHEN r.target_type='post' THEN (SELECT left(caption,80) FROM fame_posts WHERE id=r.target_id) END AS post_caption,
        CASE WHEN r.target_type='post' THEN (SELECT status FROM fame_posts WHERE id=r.target_id) END AS post_status
      FROM fame_reports r LEFT JOIN fame_users ru ON ru.id=r.reporter_id WHERE ($1='' OR r.status=$1) ORDER BY r.created_at DESC LIMIT 25 OFFSET $2`, [String(q.status || 'open'), page(q)]);
    return { reports: r.rows };
  }
  if (t === 'catalog') {
    return { plans: (await db.query('SELECT * FROM fame_plans ORDER BY sort')).rows, products: (await db.query('SELECT * FROM fame_products ORDER BY sort')).rows };
  }
  if (t === 'audit') return { audit: (await db.query(`SELECT a.*,u.handle FROM fame_admin_audit a LEFT JOIN fame_users u ON u.id=a.admin_id ORDER BY a.id DESC LIMIT 50`)).rows };
  return { error: 'Type de lecture inconnu.' };
}

async function write(me, b) {
  const a = b.action;
  if (a === 'user_role') {
    if (!isUuid(b.userId) || !['user', 'moderator', 'admin'].includes(b.role)) return { error: 'Paramètres invalides.' };
    if (b.userId === me.id) return { error: 'Tu ne peux pas modifier ton propre rôle.' };
    return db.tx(async c => { const r = await c.query('UPDATE fame_users SET role=$2 WHERE id=$1 RETURNING id', [b.userId, b.role]); if (!r.rowCount) return { error: 'Compte introuvable.' }; await audit(c, me, a, 'user', b.userId, { role: b.role }); return { ok: true }; });
  }
  if (a === 'user_status') {
    if (!isUuid(b.userId) || !['active', 'limited', 'suspended'].includes(b.status)) return { error: 'Paramètres invalides.' };
    if (b.userId === me.id) return { error: 'Tu ne peux pas suspendre ton propre compte.' };
    return db.tx(async c => {
      const r = await c.query('UPDATE fame_users SET status=$2 WHERE id=$1 RETURNING id', [b.userId, b.status]);
      if (!r.rowCount) return { error: 'Compte introuvable.' };
      if (b.status !== 'active') await c.query('DELETE FROM fame_sessions WHERE user_id=$1', [b.userId]);
      await audit(c, me, a, 'user', b.userId, { status: b.status, reason: String(b.reason || '').slice(0, 200) });
      return { ok: true };
    });
  }
  if (a === 'grant_plan') {
    const days = Math.floor(Number(b.days));
    if (!isUuid(b.userId) || !(days >= 1 && days <= 3650)) return { error: 'Paramètres invalides.' };
    return db.tx(async c => {
      const plan = (await c.query(`SELECT code,name FROM fame_plans WHERE code=$1 AND price_month_xaf>0`, [String(b.planCode || '')])).rows[0];
      if (!plan) return { error: 'Formule inconnue.' };
      await c.query(`UPDATE fame_subscriptions SET status='replaced' WHERE user_id=$1 AND status='active'`, [b.userId]);
      await c.query(`INSERT INTO fame_subscriptions(user_id,plan_code,period,source,current_period_end,meta) VALUES($1,$2,'grant','admin_grant',now()+($3||' days')::interval,$4)`, [b.userId, plan.code, String(days), JSON.stringify({ by: me.id })]);
      await notify(c, b.userId, `L'équipe Fame t'offre ${plan.name} pendant ${days} jour(s).`);
      await audit(c, me, a, 'user', b.userId, { plan: plan.code, days });
      return { ok: true };
    });
  }
  if (a === 'revoke_plan') {
    if (!isUuid(b.userId)) return { error: 'Compte invalide.' };
    return db.tx(async c => { const r = await c.query(`UPDATE fame_subscriptions SET status='cancelled' WHERE user_id=$1 AND status='active'`, [b.userId]); await audit(c, me, a, 'user', b.userId, {}); return { ok: true, revoked: r.rowCount }; });
  }
  if (a === 'set_overrides') {
    if (!isUuid(b.userId) || typeof b.overrides !== 'object' || Array.isArray(b.overrides)) return { error: 'Paramètres invalides.' };
    const allowed = ['max_video_seconds', 'max_upload_mb', 'storage_mb', 'export_max_height', 'watermark', 'analytics_days', 'analytics_level', 'boost_discount_pct', 'boost_bonus_pct', 'max_active_boosts', 'editor_text_overlays', 'editor_filters', 'badge', 'posts_per_day'];
    const o = {}; for (const k of allowed) if (k in b.overrides) o[k] = b.overrides[k];
    return db.tx(async c => { await c.query('UPDATE fame_users SET entitlement_overrides=$2 WHERE id=$1', [b.userId, JSON.stringify(o)]); await audit(c, me, a, 'user', b.userId, o); return { ok: true }; });
  }
  if (a === 'cert_decide') {
    if (!isUuid(b.id) || !['approve', 'reject'].includes(b.decision)) return { error: 'Paramètres invalides.' };
    const note = String(b.note || '').trim().slice(0, 300);
    if (b.decision === 'reject' && !note) return { error: 'Indique le motif du refus : il est montré au demandeur.' };
    return db.tx(async c => {
      const r = await c.query(`UPDATE fame_certifications SET status=$2,review_note=$3,reviewed_by=$4,reviewed_at=now(),updated_at=now() WHERE id=$1 AND status='submitted' RETURNING user_id`,
        [b.id, b.decision === 'approve' ? 'approved' : 'rejected', note || null, me.id]);
      if (!r.rowCount) return { error: 'Demande introuvable ou déjà traitée.' };
      await notify(c, r.rows[0].user_id, b.decision === 'approve' ? 'Ta demande de certification est validée. Tu peux maintenant activer ton badge dans Fame Premium.' : 'Ta demande de certification n’a pas été retenue. Motif : ' + note);
      await audit(c, me, a, 'certification', b.id, { decision: b.decision, note });
      return { ok: true };
    });
  }
  if (a === 'cert_revoke') {
    if (!isUuid(b.id)) return { error: 'Paramètres invalides.' };
    return db.tx(async c => {
      const r = await c.query(`UPDATE fame_certifications SET status='revoked',review_note=$2,updated_at=now() WHERE id=$1 AND status='active' RETURNING user_id`, [b.id, String(b.note || '').slice(0, 300)]);
      if (!r.rowCount) return { error: 'Certification active introuvable.' };
      await c.query('UPDATE fame_users SET verified=false WHERE id=$1', [r.rows[0].user_id]);
      await notify(c, r.rows[0].user_id, 'Ta certification a été retirée par l’équipe Fame.');
      await audit(c, me, a, 'certification', b.id, {});
      return { ok: true };
    });
  }
  if (a === 'payment_confirm') {
    if (!isUuid(b.id)) return { error: 'Paiement invalide.' };
    const out = await pay.applyResult(db, b.id, { status: 'succeeded', eventId: 'admin-' + me.id + '-' + Date.now(), source: 'admin', providerRef: b.providerRef ? String(b.providerRef).slice(0, 80) : undefined });
    if (out.error) return { error: 'Paiement introuvable.' };
    await audit(db, me, a, 'payment', b.id, { reason: String(b.reason || '').slice(0, 200) });
    return { ok: true, status: out.payment.status };
  }
  if (a === 'boost_status') {
    if (!isUuid(b.id) || !['paused', 'active', 'cancelled'].includes(b.status)) return { error: 'Paramètres invalides.' };
    return db.tx(async c => { await c.query(`UPDATE fame_boosts SET status=$2,updated_at=now() WHERE id=$1 AND status IN ('active','paused')`, [b.id, b.status]); await audit(c, me, a, 'boost', b.id, { status: b.status }); return { ok: true }; });
  }
  if (a === 'post_status') {
    if (!isUuid(b.id) || !['active', 'limited', 'removed'].includes(b.status)) return { error: 'Paramètres invalides.' };
    const reason = String(b.reason || '').trim().slice(0, 300);
    if (b.status !== 'active' && !reason) return { error: 'Indique le motif : il est montré au créateur.' };
    return db.tx(async c => {
      const r = await c.query('UPDATE fame_posts SET status=$2 WHERE id=$1 RETURNING author_id', [b.id, b.status]);
      if (!r.rowCount) return { error: 'Publication introuvable.' };
      if (b.status !== 'active') {
        await c.query(`UPDATE fame_boosts SET status='cancelled',updated_at=now() WHERE post_id=$1 AND status IN ('active','paused','pending_payment')`, [b.id]);
        await notify(c, r.rows[0].author_id, (b.status === 'removed' ? 'Une de tes vidéos a été retirée.' : 'Une de tes vidéos est moins diffusée.') + ' Motif : ' + reason);
      }
      await audit(c, me, a, 'post', b.id, { status: b.status, reason });
      return { ok: true };
    });
  }
  if (a === 'report_resolve') {
    if (!isUuid(b.id) || !['dismiss', 'remove_post', 'limit_post'].includes(b.resolution)) return { error: 'Paramètres invalides.' };
    const reason = String(b.note || '').trim().slice(0, 300);
    return db.tx(async c => {
      const rep = (await c.query('SELECT * FROM fame_reports WHERE id=$1 AND status=$2 FOR UPDATE', [b.id, 'open'])).rows[0];
      if (!rep) return { error: 'Signalement introuvable ou déjà traité.' };
      if (b.resolution !== 'dismiss') {
        if (rep.target_type !== 'post') return { error: 'Cette action ne s’applique qu’aux publications.' };
        if (!reason) return { error: 'Indique le motif : il est montré au créateur.' };
        const st = b.resolution === 'remove_post' ? 'removed' : 'limited';
        const p = await c.query('UPDATE fame_posts SET status=$2 WHERE id=$1 RETURNING author_id', [rep.target_id, st]);
        if (p.rowCount) {
          await c.query(`UPDATE fame_boosts SET status='cancelled',updated_at=now() WHERE post_id=$1 AND status IN ('active','paused','pending_payment')`, [rep.target_id]);
          await notify(c, p.rows[0].author_id, (st === 'removed' ? 'Une de tes vidéos a été retirée.' : 'Une de tes vidéos est moins diffusée.') + ' Motif : ' + reason);
        }
      }
      await c.query(`UPDATE fame_reports SET status=$2,resolution=$3,resolved_by=$4,resolved_at=now() WHERE id=$1`, [b.id, b.resolution === 'dismiss' ? 'dismissed' : 'actioned', b.resolution + (reason ? ': ' + reason : ''), me.id]);
      await audit(c, me, a, 'report', b.id, { resolution: b.resolution, note: reason });
      return { ok: true };
    });
  }
  if (a === 'plan_update') {
    const code = String(b.code || '');
    const f = b.fields || {};
    const sets = [], vals = [code];
    const add = (col, v) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    if (Number.isInteger(f.price_month_xaf) && f.price_month_xaf >= 0) add('price_month_xaf', f.price_month_xaf);
    if (Number.isInteger(f.price_year_xaf) && f.price_year_xaf >= 0) add('price_year_xaf', f.price_year_xaf);
    if (typeof f.active === 'boolean') add('active', f.active);
    if (typeof f.name === 'string' && f.name.trim()) add('name', f.name.trim().slice(0, 40));
    if (typeof f.tagline === 'string') add('tagline', f.tagline.slice(0, 140));
    if (f.entitlements && typeof f.entitlements === 'object') add('entitlements', JSON.stringify(f.entitlements));
    if (!sets.length) return { error: 'Rien à modifier.' };
    return db.tx(async c => { const r = await c.query(`UPDATE fame_plans SET ${sets.join(',')},updated_at=now() WHERE code=$1 RETURNING code`, vals); if (!r.rowCount) return { error: 'Formule inconnue.' }; await audit(c, me, a, 'plan', code, f); return { ok: true }; });
  }
  if (a === 'product_update') {
    const code = String(b.code || ''), f = b.fields || {};
    const sets = [], vals = [code];
    const add = (col, v) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    if (Number.isInteger(f.price_xaf) && f.price_xaf > 0) add('price_xaf', f.price_xaf);
    if (typeof f.active === 'boolean') add('active', f.active);
    if (f.params && typeof f.params === 'object') add('params', JSON.stringify(f.params));
    if (!sets.length) return { error: 'Rien à modifier.' };
    return db.tx(async c => { const r = await c.query(`UPDATE fame_products SET ${sets.join(',')},updated_at=now() WHERE code=$1 RETURNING code`, vals); if (!r.rowCount) return { error: 'Produit inconnu.' }; await audit(c, me, a, 'product', code, f); return { ok: true }; });
  }
  return { error: 'Action inconnue.' };
}

module.exports = async (req, res) => {
  try {
    await ensureSchema();
    const me = await requireRole(req, res, ['owner', 'admin', 'moderator']);
    if (!me) return;
    if (req.method === 'GET') {
      const q = query(req);
      if (!['admin','owner'].includes(me.role) && !MOD_TYPES.includes(q.type)) return send(res, 403, { error: 'Réservé aux administrateurs.' });
      const out = await read(q, me);
      return out.error ? send(res, 400, out) : send(res, 200, { ok: true, me: { id: me.id, handle: me.handle, role: me.role }, ...out });
    }
    if (req.method === 'POST') {
      const b = await readJson(req);
      if (!['admin','owner'].includes(me.role) && !MOD_ACTIONS.includes(b.action)) return send(res, 403, { error: 'Réservé aux administrateurs.' });
      const out = await write(me, b);
      return out.error ? send(res, 400, out) : send(res, 200, out);
    }
    return send(res, 405, { error: 'Méthode non autorisée.' });
  } catch (e) {
    if (e.status) return send(res, e.status, { error: e.message });
    console.error('FAME admin:', e.message);
    return send(res, 500, { error: 'Erreur du service d’administration.' });
  }
};
