/*
 * Paiements Mobile Money (XAF) : fournisseurs, application du résultat, activation des achats.
 *
 * PAYMENT_PROVIDER = "sandbox" (tests, jamais en production sauf ALLOW_SANDBOX=1) ou "generic"
 * (agrégateur HTTP : PAYMENT_API_URL, PAYMENT_API_KEY). PAYMENT_WEBHOOK_SECRET signe les webhooks (HMAC-SHA256 hex,
 * en-tête x-fame-signature). Le contrat « generic » est décrit dans DOCUMENTATION-MONETISATION.md : il doit être
 * adapté à l'API réelle de l'agrégateur choisi (E-Billing, SingPay, PVit, pawaPay...) — non testé avec un opérateur réel.
 */
const crypto = require('crypto');

const OPERATORS = [{ code: 'airtel', name: 'Airtel Money' }, { code: 'moov', name: 'Moov Money' }];
const PENDING_MINUTES = 15;

function providerName() {
  const p = (process.env.PAYMENT_PROVIDER || '').toLowerCase();
  if (p === 'sandbox') return (process.env.NODE_ENV === 'production' && process.env.ALLOW_SANDBOX !== '1') ? null : 'sandbox';
  if (p === 'generic') return process.env.PAYMENT_API_URL ? 'generic' : null;
  if (!p && process.env.NODE_ENV !== 'production') return 'sandbox';
  return null;
}

/** Numéro international sans « + ». Gabon par défaut (indicatif 241). */
function normalizeMsisdn(input) {
  const cc = process.env.PAYMENT_COUNTRY_CODE || '241';
  let d = String(input || '').replace(/[\s.\-()]/g, '');
  if (d.startsWith('+')) d = d.slice(1); else if (d.startsWith('00')) d = d.slice(2);
  if (!/^\d+$/.test(d)) return null;
  if (d.startsWith(cc) && d.length >= cc.length + 7 && d.length <= 15) return d;
  if (d.length >= 7 && d.length <= 9) return cc + d;
  if (d.length >= 10 && d.length <= 15) return d;
  return null;
}

/* ---------- fournisseurs ---------- */
const sandbox = {
  async initiate(p) { return { providerRef: 'sbx_' + p.id.replace(/-/g, '').slice(0, 16), status: 'pending' }; },
  /* Numéro finissant par 0 : refusé ; par 9 : reste en attente ; sinon accepté après SANDBOX_DELAY_MS (3 s). */
  async status(p) {
    const last = p.msisdn.slice(-1);
    if (last === '0') return { status: 'failed', reason: 'Paiement refusé (sandbox)' };
    if (last === '9') return { status: 'pending' };
    const delay = Number(process.env.SANDBOX_DELAY_MS ?? 3000);
    return Date.now() - new Date(p.created_at).getTime() >= delay ? { status: 'succeeded', providerRef: p.provider_ref } : { status: 'pending' };
  }
};
const generic = {
  async call(path, init) {
    const r = await fetch(process.env.PAYMENT_API_URL.replace(/\/+$/, '') + path, Object.assign({
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (process.env.PAYMENT_API_KEY || '') }
    }, init));
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || j.error || 'Fournisseur de paiement : erreur ' + r.status);
    return j;
  },
  async initiate(p) {
    const j = await this.call('/charges', { method: 'POST', body: JSON.stringify({
      reference: p.id, amount: p.amount_xaf, currency: p.currency, operator: p.operator, msisdn: p.msisdn,
      description: 'Fame ★ — ' + p.purpose, callback_url: (process.env.PUBLIC_BASE_URL || '') + '/api/payments/webhook'
    }) });
    return { providerRef: String(j.id || j.reference || ''), status: 'pending' };
  },
  async status(p) {
    if (!p.provider_ref) return { status: 'pending' };
    const j = await this.call('/charges/' + encodeURIComponent(p.provider_ref), { method: 'GET' });
    const s = String(j.status || '').toLowerCase();
    if (['succeeded', 'success', 'paid', 'completed'].includes(s)) return { status: 'succeeded', providerRef: p.provider_ref, amount: j.amount, currency: j.currency };
    if (['failed', 'declined', 'cancelled', 'rejected'].includes(s)) return { status: 'failed', reason: j.reason || 'Paiement refusé' };
    return { status: 'pending' };
  }
};
const providers = { sandbox, generic };
const provider = () => { const n = providerName(); return n ? { name: n, impl: providers[n] } : null; };

function verifySignature(raw, signature) {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET || '';
  if (!secret || !signature) return false;
  const a = Buffer.from(crypto.createHmac('sha256', secret).update(raw).digest('hex'));
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------- application d'un résultat (webhook, sondage ou confirmation admin) ---------- */
/**
 * result = { status:'succeeded'|'failed'|'pending', providerRef?, amount?, currency?, eventId?, reason?, source }
 * Idempotent : un paiement n'est activé qu'une fois (fulfilled_at), même si le webhook est rejoué.
 */
async function applyResult(db, paymentId, result) {
  return db.tx(async c => {
    const r = await c.query('SELECT * FROM fame_payments WHERE id=$1 FOR UPDATE', [paymentId]);
    const p = r.rows[0];
    if (!p) return { error: 'not_found' };
    if (result.eventId) {
      const ins = await c.query(`INSERT INTO fame_payment_events(payment_id,event_id,kind,payload) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`,
        [p.id, String(result.eventId), result.status, JSON.stringify(result)]);
      if (!ins.rowCount) return { payment: p, duplicate: true };
    } else {
      await c.query(`INSERT INTO fame_payment_events(payment_id,kind,payload) VALUES($1,$2,$3)`, [p.id, result.status, JSON.stringify(result)]);
    }
    if (p.status === 'succeeded' || p.status === 'refunded') return { payment: p };
    if (result.status === 'pending') return { payment: p };
    if (result.status === 'failed') {
      if (['pending'].includes(p.status)) {
        const u = await c.query(`UPDATE fame_payments SET status='failed',failure_reason=$2,updated_at=now() WHERE id=$1 RETURNING *`, [p.id, result.reason || 'Paiement refusé']);
        await onFailure(c, u.rows[0]);
        return { payment: u.rows[0] };
      }
      return { payment: p };
    }
    // succès : l'argent est reçu, même si le paiement avait expiré ou été annulé côté appli
    if ((result.amount != null && Number(result.amount) !== p.amount_xaf) || (result.currency && result.currency !== p.currency)) {
      const u = await c.query(`UPDATE fame_payments SET status='mismatch',failure_reason=$2,updated_at=now() WHERE id=$1 RETURNING *`,
        [p.id, `Montant reçu ${result.amount} ${result.currency || ''} ≠ attendu ${p.amount_xaf} ${p.currency}`]);
      return { payment: u.rows[0], mismatch: true };
    }
    const u = await c.query(`UPDATE fame_payments SET status='succeeded',paid_at=now(),updated_at=now(),
      provider_ref=COALESCE(provider_ref,$2),failure_reason=NULL WHERE id=$1 RETURNING *`, [p.id, result.providerRef || null]);
    const pay = u.rows[0];
    await fulfill(c, pay);
    await c.query('UPDATE fame_payments SET fulfilled_at=now() WHERE id=$1 AND fulfilled_at IS NULL', [pay.id]);
    return { payment: pay, fulfilled: true };
  });
}

async function notify(c, userId, message) {
  await c.query(`INSERT INTO fame_notifications(user_id,kind,message) VALUES($1,'system',$2)`, [userId, message]);
}
async function onFailure(c, p) {
  if (p.purpose === 'certification') return;
  if (p.purpose === 'boost' && p.ref_id) await c.query(`UPDATE fame_boosts SET updated_at=now() WHERE id=$1`, [p.ref_id]);
}

async function fulfill(c, p) {
  if (p.purpose === 'subscription') return activateSubscription(c, p);
  if (p.purpose === 'certification') return activateCertification(c, p);
  if (p.purpose === 'boost') return activateBoost(c, p);
}

/** Abonnement prépayé : même plan = prolongation ; autre plan = on démarre maintenant et on convertit le temps restant en jours de crédit. */
async function activateSubscription(c, p) {
  await c.query(`UPDATE fame_subscriptions SET status='expired' WHERE user_id=$1 AND status='active' AND current_period_end<=now()`, [p.user_id]);
  const plan = (await c.query('SELECT * FROM fame_plans WHERE code=$1', [p.plan_code])).rows[0];
  const interval = p.period === 'year' ? '1 year' : '1 month';
  const cur = (await c.query(`SELECT s.*, pl.price_month_xaf FROM fame_subscriptions s JOIN fame_plans pl ON pl.code=s.plan_code
    WHERE s.user_id=$1 AND s.status='active' FOR UPDATE OF s`, [p.user_id])).rows[0];
  let extraDays = 0;
  if (cur && cur.plan_code === p.plan_code) {
    await c.query(`UPDATE fame_subscriptions SET current_period_end = current_period_end + $2::interval, period=$3, payment_id=$4 WHERE id=$1`, [cur.id, interval, p.period, p.id]);
  } else {
    if (cur) {
      const remainingDays = Math.max(0, (new Date(cur.current_period_end) - Date.now()) / 864e5);
      const creditXaf = remainingDays * (cur.price_month_xaf / 30);
      const newDaily = Math.max(1, plan.price_month_xaf / 30);
      extraDays = Math.min(365, Math.floor(creditXaf / newDaily));
      await c.query(`UPDATE fame_subscriptions SET status='replaced' WHERE id=$1`, [cur.id]);
    }
    await c.query(`INSERT INTO fame_subscriptions(user_id,plan_code,period,source,current_period_end,payment_id,meta)
      VALUES($1,$2,$3,'payment', now() + $4::interval + ($5 || ' days')::interval, $6, $7)`,
      [p.user_id, p.plan_code, p.period, interval, String(extraDays), p.id, JSON.stringify({ credit_days: extraDays })]);
  }
  await notify(c, p.user_id, `Ton abonnement ${plan.name} est actif. Merci !`);
}

async function activateCertification(c, p) {
  const prod = (await c.query('SELECT params FROM fame_products WHERE code=$1', [p.product_code])).rows[0];
  const days = Number(prod?.params?.days) || 365;
  const cert = (await c.query('SELECT * FROM fame_certifications WHERE id=$1 FOR UPDATE', [p.ref_id])).rows[0];
  if (!cert) return;
  await c.query(`UPDATE fame_certifications SET status='active', payment_id=$2, active_until=GREATEST(COALESCE(active_until,now()),now()) + ($3 || ' days')::interval, updated_at=now() WHERE id=$1`, [cert.id, p.id, String(days)]);
  await c.query('UPDATE fame_users SET verified=true WHERE id=$1', [p.user_id]);
  await notify(c, p.user_id, 'Ton compte est maintenant certifié ★');
}

async function activateBoost(c, p) {
  const b = (await c.query('SELECT * FROM fame_boosts WHERE id=$1 FOR UPDATE', [p.ref_id])).rows[0];
  if (!b || b.status !== 'pending_payment') return;
  await c.query(`UPDATE fame_boosts SET status='active', payment_id=$2, starts_at=now(), ends_at=now() + ($3 || ' days')::interval, updated_at=now() WHERE id=$1`, [b.id, p.id, String(b.max_days)]);
  await notify(c, p.user_id, 'Ton boost est actif : ta vidéo est maintenant poussée auprès de nouveaux spectateurs.');
}

/** Interroge le fournisseur pour un paiement en attente, applique le résultat, gère l'expiration. */
async function reconcile(db, payment) {
  if (payment.status !== 'pending') return payment;
  const prov = providers[payment.provider];
  let res = { status: 'pending' };
  try { if (prov) res = await prov.status(payment); } catch (e) { console.error('FAME paiement status:', e.message); }
  if (res.status !== 'pending') {
    const out = await applyResult(db, payment.id, Object.assign({ source: 'poll' }, res));
    return out.payment || payment;
  }
  if (new Date(payment.expires_at) <= new Date()) {
    const u = await db.query(`UPDATE fame_payments SET status='expired',failure_reason='Délai dépassé',updated_at=now() WHERE id=$1 AND status='pending' RETURNING *`, [payment.id]);
    return u.rows[0] || payment;
  }
  return payment;
}

module.exports = { OPERATORS, PENDING_MINUTES, provider, providerName, normalizeMsisdn, verifySignature, applyResult, reconcile };
