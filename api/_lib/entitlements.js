/* Droits (entitlements) : plan actif + plan gratuit + surcharges admin. Le plan expire tout seul (calculé à la lecture). */
const { FREE_ENT } = require('./schema');

async function loadEntitlements(q, userId) {
  await q.query(`UPDATE fame_subscriptions SET status='expired' WHERE user_id=$1 AND status='active' AND current_period_end<=now()`, [userId]);
  const r = await q.query(`SELECT u.role, u.entitlement_overrides AS ov,
      s.id AS sub_id, s.plan_code, s.period, s.source, s.current_period_end, p.name AS plan_name, p.entitlements AS ent,
      (SELECT f.entitlements FROM fame_plans f WHERE f.code='free') AS free_ent,
      (SELECT c.active_until FROM fame_certifications c WHERE c.user_id=u.id AND c.status='active' AND c.active_until>now() ORDER BY c.active_until DESC LIMIT 1) AS cert_until
    FROM fame_users u
    LEFT JOIN fame_subscriptions s ON s.user_id=u.id AND s.status='active' AND s.current_period_end>now()
    LEFT JOIN fame_plans p ON p.code=s.plan_code
    WHERE u.id=$1`, [userId]);
  const row = r.rows[0];
  if (!row) return null;
  const ent = Object.assign({}, FREE_ENT, row.free_ent || {}, row.ent || {}, row.ov || {});
  return {
    role: row.role,
    planCode: row.plan_code || 'free',
    planName: row.plan_name || 'Gratuit',
    period: row.period || null,
    source: row.source || null,
    expiresAt: row.current_period_end || null,
    certified: !!row.cert_until,
    certifiedUntil: row.cert_until || null,
    ent
  };
}
module.exports = { loadEntitlements };
