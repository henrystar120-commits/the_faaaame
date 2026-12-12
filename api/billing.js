/*
 * /api/billing : catalogue, abonnement, paiements Mobile Money, certification, boosts, webhook.
 *   GET  ?type=catalog | me | payment&id=
 *   POST {action: checkout | payment_cancel | certification_apply | certification_withdraw | boost_create | boost_pause | boost_resume | boost_cancel}
 *   POST /api/payments/webhook  (réécrit vers /api/billing?hook=1, corps signé HMAC)
 */
const db = require('./_lib/db');
const { send, readJson, rawBody, query, isUuid } = require('./_lib/http');
const { requireUser } = require('./_lib/session');
const { ensureSchema } = require('./_lib/schema');
const { loadEntitlements } = require('./_lib/entitlements');
const pay = require('./_lib/payments');

module.exports.config = { api: { bodyParser: false } };

const planPublic = p => ({ code: p.code, name: p.name, tagline: p.tagline, priceMonth: p.price_month_xaf, priceYear: p.price_year_xaf, highlighted: p.highlighted, entitlements: p.entitlements });
const productPublic = (p, disc = 0) => ({ code: p.code, kind: p.kind, name: p.name, description: p.description, price: p.price_xaf, finalPrice: Math.round(p.price_xaf * (100 - disc) / 100), params: p.params });

async function catalog() {
  const plans = (await db.query('SELECT * FROM fame_plans WHERE active ORDER BY sort')).rows;
  const prods = (await db.query('SELECT * FROM fame_products WHERE active ORDER BY sort')).rows;
  return {
    currency: 'XAF', operators: pay.OPERATORS, paymentsEnabled: !!pay.provider(),
    plans: plans.map(planPublic),
    certification: prods.filter(p => p.kind === 'certification').map(p => productPublic(p))[0] || null,
    boosts: prods.filter(p => p.kind === 'boost').map(p => productPublic(p))
  };
}

async function myState(user) {
  const ent = await loadEntitlements(db, user.id);
  const [pays, cert, boosts, usage] = await Promise.all([
    db.query(`SELECT id,purpose,plan_code,product_code,period,amount_xaf,currency,operator,status,created_at,paid_at FROM fame_payments WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20`, [user.id]),
    db.query(`SELECT id,status,category,public_name,review_note,active_until,created_at FROM fame_certifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [user.id]),
    db.query(`SELECT b.id,b.post_id,b.product_code,b.status,b.price_xaf,b.impressions_target,b.impressions_delivered,b.starts_at,b.ends_at,b.created_at,
        COALESCE(NULLIF(p.title,''),left(p.caption,40)) AS post_title
      FROM fame_boosts b JOIN fame_posts p ON p.id=b.post_id WHERE b.user_id=$1 ORDER BY b.created_at DESC LIMIT 20`, [user.id]),
    db.query(`SELECT (SELECT COALESCE(sum(bytes),0)::float8 FROM fame_media WHERE owner_id=$1 AND status='ready') AS bytes,
      (SELECT count(*)::int FROM fame_posts WHERE author_id=$1 AND created_at>now()-interval '24 hours') AS posts_today`, [user.id])
  ]);
  // rappel d'expiration (une fois tous les 3 jours)
  if (ent.expiresAt && ent.source === 'payment' && new Date(ent.expiresAt) - Date.now() < 3 * 864e5) {
    await db.query(`INSERT INTO fame_notifications(user_id,kind,message)
      SELECT $1,'system',$2 WHERE NOT EXISTS (SELECT 1 FROM fame_notifications WHERE user_id=$1 AND message=$2 AND created_at>now()-interval '3 days')`,
      [user.id, `Ton abonnement ${ent.planName} se termine bientôt. Renouvelle-le dans Fame Premium pour garder tes avantages.`]);
  }
  return {
    entitlements: ent.ent, plan: { code: ent.planCode, name: ent.planName, period: ent.period, source: ent.source, expiresAt: ent.expiresAt },
    certified: ent.certified, certifiedUntil: ent.certifiedUntil, role: ent.role,
    certification: cert.rows[0] || null, boosts: boosts.rows, payments: pays.rows,
    usage: { storageMb: Math.round(usage.rows[0].bytes / 1048576 * 10) / 10, postsToday: usage.rows[0].posts_today }
  };
}

const publicPayment = p => ({ id: p.id, purpose: p.purpose, status: p.status, amount: p.amount_xaf, currency: p.currency, operator: p.operator, failureReason: p.failure_reason, expiresAt: p.expires_at, paidAt: p.paid_at });

/** Calcule le montant côté serveur (le client n'envoie jamais de prix). */
async function quote(user, body) {
  const ent = await loadEntitlements(db, user.id);
  if (body.purpose === 'subscription') {
    const plan = (await db.query(`SELECT * FROM fame_plans WHERE code=$1 AND active AND price_month_xaf>0`, [String(body.planCode || '')])).rows[0];
    if (!plan) return { error: 'Formule inconnue.' };
    const period = body.period === 'year' ? 'year' : 'month';
    return { amount: period === 'year' ? plan.price_year_xaf : plan.price_month_xaf, planCode: plan.code, period };
  }
  if (body.purpose === 'certification') {
    const cert = (await db.query(`SELECT * FROM fame_certifications WHERE user_id=$1 AND status IN ('approved','active') ORDER BY created_at DESC LIMIT 1`, [user.id])).rows[0];
    if (!cert) return { error: 'Ta demande de certification doit d’abord être validée par l’équipe Fame.' };
    const prod = (await db.query(`SELECT * FROM fame_products WHERE kind='certification' AND active ORDER BY sort LIMIT 1`)).rows[0];
    if (!prod) return { error: 'Certification indisponible.' };
    return { amount: prod.price_xaf, productCode: prod.code, refId: cert.id };
  }
  if (body.purpose === 'boost') {
    if (!isUuid(body.boostId)) return { error: 'Boost invalide.' };
    const b = (await db.query(`SELECT * FROM fame_boosts WHERE id=$1 AND user_id=$2 AND status='pending_payment'`, [body.boostId, user.id])).rows[0];
    if (!b) return { error: 'Boost introuvable ou déjà payé.' };
    return { amount: b.price_xaf, productCode: b.product_code, refId: b.id };
  }
  return { error: 'Type d’achat inconnu.' };
}

async function checkout(user, body, res) {
  const prov = pay.provider();
  if (!prov) return send(res, 503, { error: 'Le paiement Mobile Money n’est pas encore activé sur ce serveur.' });
  const operator = String(body.operator || '');
  if (!pay.OPERATORS.some(o => o.code === operator)) return send(res, 400, { error: 'Choisis Airtel Money ou Moov Money.' });
  const msisdn = pay.normalizeMsisdn(body.phone);
  if (!msisdn) return send(res, 400, { error: 'Numéro de téléphone invalide.' });
  const idem = body.idempotencyKey ? String(body.idempotencyKey).slice(0, 80) : null;
  if (idem) {
    const ex = await db.query('SELECT * FROM fame_payments WHERE user_id=$1 AND idempotency_key=$2', [user.id, idem]);
    if (ex.rows[0]) return send(res, 200, { ok: true, payment: publicPayment(ex.rows[0]) });
  }
  const q = await quote(user, body);
  if (q.error) return send(res, 400, { error: q.error });
  const lim = await db.query(`SELECT count(*) FILTER (WHERE status='pending')::int AS pending, count(*) FILTER (WHERE created_at>now()-interval '1 hour')::int AS hour FROM fame_payments WHERE user_id=$1`, [user.id]);
  if (lim.rows[0].pending >= 3 || lim.rows[0].hour >= 10) return send(res, 429, { error: 'Trop de tentatives de paiement. Réessaie dans quelques minutes.' });
  let row;
  try {
    row = (await db.query(`INSERT INTO fame_payments(user_id,purpose,plan_code,product_code,period,ref_id,amount_xaf,provider,operator,msisdn,idempotency_key,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now() + ($12 || ' minutes')::interval) RETURNING *`,
      [user.id, body.purpose, q.planCode || null, q.productCode || null, q.period || null, q.refId || null, q.amount, prov.name, operator, msisdn, idem, String(pay.PENDING_MINUTES)])).rows[0];
  } catch (e) {
    if (e.code === '23505') return send(res, 409, { error: 'Paiement déjà créé.' });
    throw e;
  }
  try {
    const init = await prov.impl.initiate(row);
    row = (await db.query('UPDATE fame_payments SET provider_ref=$2,updated_at=now() WHERE id=$1 RETURNING *', [row.id, init.providerRef || null])).rows[0];
  } catch (e) {
    console.error('FAME paiement initiate:', e.message);
    await db.query(`UPDATE fame_payments SET status='failed',failure_reason=$2,updated_at=now() WHERE id=$1`, [row.id, 'Le fournisseur n’a pas répondu']);
    return send(res, 502, { error: 'Impossible de lancer le paiement. Réessaie dans un instant.' });
  }
  return send(res, 201, { ok: true, payment: publicPayment(row), message: 'Valide le paiement sur ton téléphone (code PIN ' + (operator === 'airtel' ? 'Airtel Money' : 'Moov Money') + ').' });
}

async function webhook(req, res) {
  const raw = await rawBody(req);
  if (!pay.verifySignature(raw, req.headers['x-fame-signature'])) return send(res, 401, { error: 'Signature invalide.' });
  let b; try { b = JSON.parse(raw); } catch (e) { return send(res, 400, { error: 'JSON invalide.' }); }
  if (!isUuid(b.reference)) return send(res, 400, { error: 'Référence invalide.' });
  const status = ['succeeded', 'failed', 'pending'].includes(b.status) ? b.status : null;
  if (!status) return send(res, 400, { error: 'Statut inconnu.' });
  const out = await pay.applyResult(db, b.reference, {
    status, providerRef: b.provider_ref, amount: b.amount, currency: b.currency, eventId: b.event_id, reason: b.reason, source: 'webhook'
  });
  if (out.error) return send(res, 404, { error: 'Paiement introuvable.' });
  return send(res, 200, { ok: true, duplicate: !!out.duplicate, status: out.payment.status });
}

module.exports = async (req, res) => {
  try {
    await ensureSchema();
    const q = query(req);
    if (req.method === 'POST' && q.hook) return await webhook(req, res);
    if (req.method === 'GET' && q.type === 'catalog') return send(res, 200, { ok: true, ...(await catalog()) });
    if (!['GET', 'POST'].includes(req.method)) return send(res, 405, { error: 'Méthode non autorisée.' });
    const user = await requireUser(req, res);
    if (!user) return;

    if (req.method === 'GET') {
      if (q.type === 'me') return send(res, 200, { ok: true, ...(await myState(user)) });
      if (q.type === 'payment') {
        if (!isUuid(q.id)) return send(res, 400, { error: 'Paiement invalide.' });
        const r = await db.query('SELECT * FROM fame_payments WHERE id=$1 AND user_id=$2', [q.id, user.id]);
        if (!r.rows[0]) return send(res, 404, { error: 'Paiement introuvable.' });
        return send(res, 200, { ok: true, payment: publicPayment(await pay.reconcile(db, r.rows[0])) });
      }
      return send(res, 400, { error: 'Type de lecture inconnu.' });
    }

    const b = await readJson(req), action = String(b.action || '');
    if (action === 'checkout') return await checkout(user, b, res);

    if (action === 'payment_cancel') {
      if (!isUuid(b.id)) return send(res, 400, { error: 'Paiement invalide.' });
      const r = await db.query(`UPDATE fame_payments SET status='cancelled',updated_at=now() WHERE id=$1 AND user_id=$2 AND status='pending' RETURNING *`, [b.id, user.id]);
      return send(res, 200, { ok: true, cancelled: !!r.rowCount });
    }

    if (action === 'certification_apply') {
      const name = String(b.publicName || '').trim().slice(0, 60);
      const category = ['creator', 'artist', 'journalist', 'brand', 'public_figure', 'organization'].includes(b.category) ? b.category : 'creator';
      const links = (Array.isArray(b.links) ? b.links : []).map(x => String(x).trim()).filter(x => /^https?:\/\/\S{4,200}$/i.test(x)).slice(0, 5);
      const note = String(b.note || '').trim().slice(0, 600);
      if (!name) return send(res, 400, { error: 'Indique le nom sous lequel tu es connu(e).' });
      if (!links.length) return send(res, 400, { error: 'Ajoute au moins un lien public (site, réseau social, article) qui prouve ton activité.' });
      const old = await db.query(`SELECT 1 FROM fame_users u WHERE u.id=$1 AND (SELECT count(*) FROM fame_posts p WHERE p.author_id=u.id AND p.status='active')>=1`, [user.id]);
      if (!old.rowCount) return send(res, 400, { error: 'Publie au moins une vidéo avant de demander la certification.' });
      try {
        const r = await db.query(`INSERT INTO fame_certifications(user_id,category,public_name,links,note) VALUES($1,$2,$3,$4,$5) RETURNING id,status`, [user.id, category, name, JSON.stringify(links), note]);
        return send(res, 201, { ok: true, certification: r.rows[0] });
      } catch (e) {
        if (e.code === '23505') return send(res, 409, { error: 'Tu as déjà une demande en cours ou une certification active.' });
        throw e;
      }
    }
    if (action === 'certification_withdraw') {
      const r = await db.query(`UPDATE fame_certifications SET status='withdrawn',updated_at=now() WHERE user_id=$1 AND status IN ('submitted','approved') RETURNING id`, [user.id]);
      return send(res, 200, { ok: true, withdrawn: !!r.rowCount });
    }

    if (action === 'boost_create') {
      if (!isUuid(b.postId)) return send(res, 400, { error: 'Publication invalide.' });
      const ent = await loadEntitlements(db, user.id);
      const post = (await db.query(`SELECT id FROM fame_posts WHERE id=$1 AND author_id=$2 AND status='active' AND visibility='all'`, [b.postId, user.id])).rows[0];
      if (!post) return send(res, 400, { error: 'Seule une de tes publications publiques peut être boostée.' });
      const prod = (await db.query(`SELECT * FROM fame_products WHERE code=$1 AND kind='boost' AND active`, [String(b.productCode || '')])).rows[0];
      if (!prod) return send(res, 400, { error: 'Pack de boost inconnu.' });
      const act = await db.query(`SELECT count(*)::int n FROM fame_boosts WHERE user_id=$1 AND status IN ('active','paused')`, [user.id]);
      if (act.rows[0].n >= ent.ent.max_active_boosts) return send(res, 403, { error: `Tu peux avoir ${ent.ent.max_active_boosts} boost(s) actif(s) avec ta formule.`, upgrade: true });
      const dup = await db.query(`SELECT 1 FROM fame_boosts WHERE post_id=$1 AND status IN ('active','paused','pending_payment')`, [post.id]);
      if (dup.rowCount) {
        await db.query(`UPDATE fame_boosts SET status='cancelled',updated_at=now() WHERE post_id=$1 AND status='pending_payment'`, [post.id]);
        const still = await db.query(`SELECT 1 FROM fame_boosts WHERE post_id=$1 AND status IN ('active','paused')`, [post.id]);
        if (still.rowCount) return send(res, 409, { error: 'Cette vidéo est déjà boostée.' });
      }
      const price = Math.round(prod.price_xaf * (100 - ent.ent.boost_discount_pct) / 100);
      const target = Math.round(Number(prod.params.impressions) * (100 + ent.ent.boost_bonus_pct) / 100);
      const r = await db.query(`INSERT INTO fame_boosts(user_id,post_id,product_code,price_xaf,impressions_target,max_days) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,price_xaf,impressions_target,max_days`,
        [user.id, post.id, prod.code, price, target, Number(prod.params.max_days) || 7]);
      return send(res, 201, { ok: true, boost: r.rows[0] });
    }
    if (['boost_pause', 'boost_resume', 'boost_cancel'].includes(action)) {
      if (!isUuid(b.id)) return send(res, 400, { error: 'Boost invalide.' });
      const sql = {
        boost_pause: `UPDATE fame_boosts SET status='paused',updated_at=now() WHERE id=$1 AND user_id=$2 AND status='active' RETURNING status`,
        boost_resume: `UPDATE fame_boosts SET status='active',updated_at=now() WHERE id=$1 AND user_id=$2 AND status='paused' AND ends_at>now() RETURNING status`,
        boost_cancel: `UPDATE fame_boosts SET status='cancelled',updated_at=now() WHERE id=$1 AND user_id=$2 AND status IN ('pending_payment','paused','active') RETURNING status`
      }[action];
      const r = await db.query(sql, [b.id, user.id]);
      return send(res, 200, { ok: true, changed: !!r.rowCount, status: r.rows[0]?.status });
    }
    return send(res, 400, { error: 'Action inconnue.' });
  } catch (e) {
    if (e.status) return send(res, e.status, { error: e.message });
    console.error('FAME billing:', e.message);
    return send(res, 500, { error: 'Le service de facturation est momentanément indisponible.' });
  }
};
module.exports.config = { api: { bodyParser: false } };
