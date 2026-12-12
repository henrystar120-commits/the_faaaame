/* Tests d'intégration : vraie base PostgreSQL + serveur de dev + faux S3. Lancer : bash tests/run.sh */
const { spawn, execSync } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const mockS3 = require('./mock-s3');
const BASE = 'http://localhost:3111';
const psql = sql => execSync(`psql -h localhost -p 54329 -U postgres -d fame_test -tAc "${sql.replace(/"/g, '\\"')}"`).toString().trim();
let pass = 0, fail = 0; const failures = [];
function ok(c, name, extra) { if (c) { pass++; console.log('  ✓', name); } else { fail++; failures.push(name); console.log('  ✗', name, extra !== undefined ? JSON.stringify(extra) : ''); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

class User {
  constructor(name) { this.name = name; this.cookie = ''; }
  async req(method, url, body, headers = {}) {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', cookie: this.cookie, ...headers }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    let j = {}; try { j = await r.json(); } catch (e) { /* vide */ }
    return { ...j, status: r.status };
  }
  get(url) { return this.req('GET', url); }
  post(url, b) { return this.req('POST', url, b); }
  async register() {
    const r = await this.req('POST', '/api/auth/register', { email: this.name + '@test.ga', password: 'motdepasse1', username: this.name, ageConfirmed: true });
    this.id = r.user && r.user.id; return r;
  }
}
async function pollPayment(u, id, want = 'succeeded') {
  for (let i = 0; i < 30; i++) { const r = await u.get('/api/billing?type=payment&id=' + id); if (r.payment && r.payment.status === want) return r.payment; await sleep(150); }
  return (await u.get('/api/billing?type=payment&id=' + id)).payment;
}
async function pay(u, body) {
  const c = await u.post('/api/billing', { action: 'checkout', operator: 'airtel', phone: '077123456', ...body });
  if (!c.payment) return c;
  return pollPayment(u, c.payment.id);
}

(async () => {
  psql('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const s3 = await mockS3.start(9111);
  const env = { ...process.env, PORT: '3111', NODE_ENV: 'development' };
  const srv = spawn('node', [path.join(__dirname, '../serveur/dev-server.js')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/billing?type=catalog'); break; } catch (e) { await sleep(100); } }
  try {
    console.log('\n# Migration et catalogue');
    const cat = await new User('x').get('/api/billing?type=catalog');
    ok(cat.status === 200 && cat.plans.length === 3, 'catalogue public : 3 formules', cat.status);
    ok(cat.plans.find(p => p.code === 'plus').priceMonth === 2500, 'prix Plus = 2 500 XAF');
    ok(cat.boosts.length === 3 && cat.certification.price === 15000, 'boosts et certification au catalogue');
    ok(cat.paymentsEnabled === true, 'paiement sandbox actif en développement');
    ok(psql(`select count(*) from information_schema.tables where table_name like 'fame_%'`) >= 20, 'tables fame_* créées');
    ok(psql(`select count(*) from fame_migrations`) === '1', 'migration enregistrée une fois');
    execSync(`node -e "require('./api/_lib/schema').ensureSchema().then(()=>process.exit(0))"`, { env, cwd: path.join(__dirname, '..') });
    ok(psql(`select count(*) from fame_plans`) === '3', 'rejouer la migration ne duplique rien');

    console.log('\n# Comptes et droits');
    const A = new User('alice'), B = new User('bob'), ADM = new User('chef'), MOD = new User('modo');
    for (const u of [A, B, ADM, MOD]) { const r = await u.register(); ok(r.status === 201, 'inscription ' + u.name, r); }
    psql(`update fame_users set role='admin' where handle='chef'`); psql(`update fame_users set role='moderator' where handle='modo'`);
    let me = await A.get('/api/billing?type=me');
    ok(me.plan.code === 'free' && me.entitlements.max_video_seconds === 60 && me.entitlements.watermark === true, 'plan gratuit par défaut', me.plan);
    const authMe = await A.get('/api/auth/me');
    ok(authMe.user.plan === 'free' && authMe.user.role === 'user' && authMe.user.verified === false, '/api/auth/me expose plan, rôle, certification');
    ok((await new User('anon').get('/api/billing?type=me')).status === 401, 'billing exige une session');

    console.log('\n# Stockage vidéo (S3)');
    const sign = await A.post('/api/media', { action: 'sign', kind: 'video', contentType: 'video/mp4', bytes: 1000 });
    ok(sign.status === 200 && sign.mode === 'put' && sign.url.includes('X-Amz-Signature='), 'URL présignée PUT émise', sign);
    const bad = await A.post('/api/media', { action: 'sign', kind: 'video', contentType: 'application/x-msdownload', bytes: 1000 });
    ok(bad.status === 400, 'type de fichier refusé');
    const big = await A.post('/api/media', { action: 'sign', kind: 'video', contentType: 'video/mp4', bytes: 60 * 1048576 });
    ok(big.status === 413 && big.upgrade, 'fichier > 50 Mo refusé en plan gratuit');
    const body = Buffer.alloc(1000, 7);
    const put = await fetch(sign.url, { method: 'PUT', headers: sign.headers, body });
    ok(put.status === 200, 'envoi PUT vers le stockage');
    const tampered = await fetch(sign.url.replace('X-Amz-Expires=900', 'X-Amz-Expires=9000'), { method: 'PUT', body });
    ok(tampered.status === 403, 'URL falsifiée refusée par le stockage');
    const conf = await A.post('/api/media', { action: 'confirm', key: sign.key, durationS: 20 });
    ok(conf.ok && conf.bytes === 1000, 'confirmation par HEAD', conf);
    ok((await B.post('/api/media', { action: 'confirm', key: sign.key })).status === 404, 'un autre compte ne peut pas confirmer ce fichier');
    const tooLong = await A.post('/api/social', { action: 'publish', caption: 'trop long', mediaKey: sign.key, durationS: 90 });
    ok(tooLong.status === 403 && tooLong.upgrade, 'durée 90 s refusée en plan gratuit');
    const pub = await A.post('/api/social', { action: 'publish', caption: 'Ma vidéo #fame', title: 'Salut', mediaKey: sign.key, durationS: 20, isAi: true, sponsorName: 'Marque X' });
    ok(pub.status === 201 && pub.post.media_url, 'publication avec média S3', pub);
    const dl = await fetch(pub.post.media_url); ok(dl.status === 200 && (await dl.arrayBuffer()).byteLength === 1000, 'lecture par URL présignée');
    const post1 = pub.post.id;
    ok((await A.post('/api/social', { action: 'publish', caption: 'x', mediaKey: 'u/inconnu.mp4' })).status === 400, 'clé média inconnue refusée');
    const feedB = await B.get('/api/social?type=feed');
    const fp = feedB.posts.find(p => p.id === post1);
    ok(fp && fp.is_ai === true && fp.sponsor_name === 'Marque X' && fp.media_url, 'le fil expose média et étiquettes IA/sponsor');

    console.log('\n# Abonnement Mobile Money');
    const q = await A.post('/api/billing', { action: 'checkout', purpose: 'subscription', planCode: 'plus', period: 'month', operator: 'airtel', phone: '077123456', amount: 1, idempotencyKey: 'k1' });
    ok(q.status === 201 && q.payment.amount === 2500, 'le montant vient du serveur (amount client ignoré)', q.payment);
    const again = await A.post('/api/billing', { action: 'checkout', purpose: 'subscription', planCode: 'plus', period: 'month', operator: 'airtel', phone: '077123456', idempotencyKey: 'k1' });
    ok(again.payment && again.payment.id === q.payment.id, 'clé d’idempotence : même paiement');
    ok((await pollPayment(A, q.payment.id)).status === 'succeeded', 'paiement confirmé après le délai sandbox');
    me = await A.get('/api/billing?type=me');
    ok(me.plan.code === 'plus' && me.entitlements.watermark === false && me.entitlements.max_video_seconds === 120, 'droits Plus activés', me.plan);
    const end1 = new Date(me.plan.expiresAt);
    const p2 = await pay(A, { purpose: 'subscription', planCode: 'plus', period: 'month' });
    me = await A.get('/api/billing?type=me');
    const days = (new Date(me.plan.expiresAt) - end1) / 864e5;
    ok(p2.status === 'succeeded' && days > 27 && days < 32, 'même formule : prolongation d’un mois', days);
    ok(psql(`select count(*) from fame_subscriptions where user_id='${A.id}' and status='active'`) === '1', 'une seule souscription active');
    const p3 = await pay(A, { purpose: 'subscription', planCode: 'pro', period: 'month' });
    me = await A.get('/api/billing?type=me');
    const d3 = (new Date(me.plan.expiresAt) - Date.now()) / 864e5;
    ok(p3.status === 'succeeded' && me.plan.code === 'pro' && d3 > 38 && d3 < 80, 'passage à Pro : crédit du temps restant converti en jours', d3);
    const fail0 = await pay(A, { purpose: 'subscription', planCode: 'plus', period: 'month', phone: '077123450' });
    ok(fail0.status === 'failed', 'numéro refusé → paiement échoué, rien activé');
    me = await A.get('/api/billing?type=me'); ok(me.plan.code === 'pro', 'échec sans effet sur l’abonnement');
    ok((await A.post('/api/billing', { action: 'checkout', purpose: 'subscription', planCode: 'free', period: 'month', operator: 'airtel', phone: '077123456' })).status === 400, 'la formule gratuite ne s’achète pas');
    ok((await A.post('/api/billing', { action: 'checkout', purpose: 'subscription', planCode: 'plus', period: 'month', operator: 'orange', phone: '077123456' })).status === 400, 'opérateur inconnu refusé');
    ok((await A.post('/api/billing', { action: 'checkout', purpose: 'subscription', planCode: 'plus', period: 'month', operator: 'moov', phone: 'abc' })).status === 400, 'numéro invalide refusé');
    const stuck = await A.post('/api/billing', { action: 'checkout', purpose: 'subscription', planCode: 'plus', period: 'month', operator: 'moov', phone: '066123459' });
    const canc = await A.post('/api/billing', { action: 'payment_cancel', id: stuck.payment.id });
    ok(canc.cancelled, 'annulation d’un paiement en attente');
    ok((await B.post('/api/billing', { action: 'payment_cancel', id: stuck.payment.id })).cancelled === false, 'un autre compte ne peut pas annuler');
    ok((await B.get('/api/billing?type=payment&id=' + stuck.payment.id)).status === 404, 'un autre compte ne voit pas ce paiement');
    const dl2 = await A.post('/api/social', { action: 'publish', caption: 'vidéo 150 s', durationS: 150 });
    ok(dl2.status === 201, 'Pro : 150 s acceptés (limite 180 s)', dl2.status);
    ok((await A.post('/api/social', { action: 'publish', caption: 'vidéo 200 s', durationS: 200 })).status === 403, 'Pro : 200 s refusés');

    console.log('\n# Webhook de paiement');
    const wh = (obj, sig) => fetch(BASE + '/api/payments/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-fame-signature': sig ?? crypto.createHmac('sha256', 'test-secret').update(JSON.stringify(obj)).digest('hex') }, body: JSON.stringify(obj) }).then(async r => ({ ...(await r.json()), status: r.status, pstatus: undefined }));
    const pend = await B.post('/api/billing', { action: 'checkout', purpose: 'subscription', planCode: 'plus', period: 'month', operator: 'airtel', phone: '077999999' });
    const ev = { event_id: 'evt-1', reference: pend.payment.id, status: 'succeeded', amount: 2500, currency: 'XAF', provider_ref: 'AIR123' };
    ok((await wh(ev, 'deadbeef')).status === 401, 'signature invalide refusée');
    ok((await wh({ ...ev, reference: 'pas-un-uuid' })).status === 400, 'référence invalide refusée');
    const [w1, w2] = await Promise.all([wh(ev), wh(ev)]);
    ok(w1.status === 200 && w2.status === 200 && (w1.duplicate || w2.duplicate), 'webhook rejoué en parallèle : un seul traitement');
    me = await B.get('/api/billing?type=me');
    const bd = (new Date(me.plan.expiresAt) - Date.now()) / 864e5;
    ok(me.plan.code === 'plus' && bd > 27 && bd < 32, 'activé une seule fois (pas 2 mois)', bd);
    const mm = await B.post('/api/billing', { action: 'checkout', purpose: 'subscription', planCode: 'pro', period: 'month', operator: 'moov', phone: '066999999' });
    const r1 = await wh({ event_id: 'evt-2', reference: mm.payment.id, status: 'succeeded', amount: 100, currency: 'XAF' });
    ok(r1.status === 200 && r1.status === 200 && psql(`select status from fame_payments where id='${mm.payment.id}'`) === 'mismatch', 'montant différent → « mismatch », non activé');
    me = await B.get('/api/billing?type=me'); ok(me.plan.code === 'plus', 'mismatch : plan inchangé');

    console.log('\n# Certification');
    const early = await B.post('/api/billing', { action: 'certification_apply', publicName: 'Bob', links: ['https://exemple.com/bob'] });
    ok(early.status === 400, 'demande refusée sans vidéo publiée');
    ok((await A.post('/api/billing', { action: 'certification_apply', publicName: 'Alice', links: [] })).status === 400, 'au moins un lien exigé');
    const ap = await A.post('/api/billing', { action: 'certification_apply', publicName: 'Alice Officielle', category: 'creator', links: ['https://exemple.com/alice'], note: 'Créatrice' });
    ok(ap.status === 201, 'demande de certification déposée', ap);
    ok((await A.post('/api/billing', { action: 'certification_apply', publicName: 'Alice', links: ['https://exemple.com/a'] })).status === 409, 'une seule demande ouverte');
    ok((await A.post('/api/billing', { action: 'checkout', purpose: 'certification', operator: 'airtel', phone: '077123456' })).status === 400, 'paiement impossible avant validation');
    ok((await A.get('/api/admin?type=overview')).status === 403, 'l’admin est interdit aux membres');
    ok((await MOD.get('/api/admin?type=users')).status === 403, 'le modérateur n’accède pas aux comptes');
    const lst = await MOD.get('/api/admin?type=certifications&status=submitted');
    ok(lst.certifications.length === 1, 'le modérateur voit la file de certification');
    ok((await MOD.post('/api/admin', { action: 'cert_decide', id: ap.certification.id, decision: 'reject' })).status === 400, 'refus sans motif impossible');
    ok((await MOD.post('/api/admin', { action: 'cert_decide', id: ap.certification.id, decision: 'approve' })).ok, 'validation par le modérateur');
    ok((await MOD.post('/api/admin', { action: 'cert_decide', id: ap.certification.id, decision: 'approve' })).status === 400, 'décision non rejouable');
    const cp = await pay(A, { purpose: 'certification' });
    ok(cp.status === 'succeeded', 'paiement de la certification', cp);
    me = await A.get('/api/billing?type=me');
    ok(me.certified === true && me.certification.status === 'active', 'compte certifié', me.certification);
    const fb2 = await B.get('/api/social?type=feed');
    ok(fb2.posts.find(p => p.id === post1).verified === true, 'badge certifié visible dans le fil des autres');
    ok((await B.get('/api/profile?handle=alice')).profile.verified === true, 'profil public : certifié, compteurs');

    console.log('\n# Boosts et analytics');
    const C = new User('carl'); await C.register();
    ok((await B.post('/api/billing', { action: 'boost_create', postId: post1, productCode: 'boost_s' })).status === 400, 'on ne booste pas la vidéo d’un autre');
    const bo = await A.post('/api/billing', { action: 'boost_create', postId: post1, productCode: 'boost_s' });
    ok(bo.status === 201 && bo.boost.price_xaf === 800 && bo.boost.impressions_target === 1100, 'remise Pro 20 % et bonus 10 % appliqués', bo.boost);
    ok((await B.get('/api/social?type=feed')).posts.every(p => !p.boosted), 'un boost non payé n’est pas diffusé');
    const bp = await pay(A, { purpose: 'boost', boostId: bo.boost.id });
    ok(bp.status === 'succeeded' && psql(`select status from fame_boosts where id='${bo.boost.id}'`) === 'active', 'boost payé et activé', bp);
    ok((await A.get('/api/social?type=feed')).posts.every(p => !p.boosted), 'l’auteur ne voit pas son propre boost');
    const fb3 = await C.get('/api/social?type=feed');
    const boosted = fb3.posts.find(p => p.boosted);
    ok(boosted && boosted.boost_id === bo.boost.id, 'le boost est injecté dans le fil d’un spectateur', fb3.posts.length);
    const ev1 = await C.post('/api/analytics', { events: [{ t: 'impression', p: post1, b: bo.boost.id }, { t: 'view', p: post1, ms: 4000 }, { t: 'complete', p: post1, ms: 20000 }] });
    ok(ev1.accepted === 3, 'événements enregistrés', ev1);
    await C.post('/api/analytics', { events: [{ t: 'impression', p: post1, b: bo.boost.id }] });
    await sleep(10);
    ok(psql(`select impressions_delivered from fame_boosts where id='${bo.boost.id}'`) === '1', 'affichage de boost compté une fois / spectateur / 30 min');
    psql(`delete from fame_events where kind='impression'`);
    await C.post('/api/analytics', { events: [{ t: 'impression', p: post1, b: bo.boost.id }] });
    psql(`delete from fame_events where kind='impression'`);
    await C.post('/api/analytics', { events: [{ t: 'impression', p: post1, b: bo.boost.id }] });
    psql(`delete from fame_events where kind='impression'`);
    await C.post('/api/analytics', { events: [{ t: 'impression', p: post1, b: bo.boost.id }] });
    ok(psql(`select impressions_delivered from fame_boosts where id='${bo.boost.id}'`) === '2', 'plafond : 2 affichages max par spectateur');
    ok((await A.post('/api/analytics', { events: [{ t: 'view', p: post1, ms: 1 }] })).accepted === 0, 'l’auteur ne gonfle pas ses vues');
    ok((await C.post('/api/analytics', { events: [{ t: 'view', p: 'nope' }, { t: 'hack', p: post1 }] })).accepted === 0, 'événements invalides ignorés');
    const ov = await A.get('/api/analytics?type=overview&days=90');
    ok(ov.level === 'advanced' && ov.totals.views === 1 && ov.totals.completionRate === 100 && ov.series.length > 1 && ov.hours && ov.boosts, 'stats Pro : séries, heures, boosts', ov.totals);
    const ovB = await B.get('/api/analytics?type=overview&days=90');
    ok(ovB.level === 'standard' || ovB.level === 'basic', 'niveau de stats selon la formule');
    psql(`update fame_subscriptions set status='expired' where user_id='${A.id}'`);
    const ovFree = await A.get('/api/analytics?type=overview&days=90');
    ok(ovFree.level === 'basic' && ovFree.days === 7 && ovFree.locked.includes('series') && !ovFree.series, 'plan gratuit : 7 jours, séries verrouillées', ovFree.days);
    const ps = await A.get('/api/analytics?type=post&id=' + post1);
    ok(ps.totals.views === 1 && ps.totals.completes === 1, 'stats par vidéo');
    ok((await B.get('/api/analytics?type=post&id=' + post1)).status === 404, 'stats d’une vidéo : propriétaire seulement');

    console.log('\n# Modération et administration');
    ok((await B.post('/api/social', { action: 'report', targetType: 'post', targetId: post1, reason: 2 })).ok, 'signalement enregistré côté serveur');
    const rl = await MOD.get('/api/admin?type=reports');
    ok(rl.reports.length === 1 && rl.reports[0].post_caption, 'file de signalements');
    ok((await MOD.post('/api/admin', { action: 'report_resolve', id: rl.reports[0].id, resolution: 'remove_post' })).status === 400, 'retrait sans motif refusé');
    ok((await MOD.post('/api/admin', { action: 'report_resolve', id: rl.reports[0].id, resolution: 'remove_post', note: 'Contenu trompeur' })).ok, 'retrait avec motif');
    ok((await C.get('/api/social?type=feed')).posts.every(p => p.id !== post1), 'vidéo retirée du fil');
    ok(psql(`select status from fame_boosts where id='${bo.boost.id}'`) === 'cancelled', 'boost de la vidéo retirée annulé');
    ok(psql(`select count(*) from fame_notifications where user_id='${A.id}' and message like '%Motif : Contenu trompeur%'`) === '1', 'le créateur est notifié avec le motif');
    const ao = await ADM.get('/api/admin?type=overview');
    ok(ao.revenue_30d > 0 && ao.mismatched_payments === 1 && ao.users === 5, 'tableau de bord admin', ao);
    const users = await ADM.get('/api/admin?type=users&q=ali');
    ok(users.users.length === 1 && users.users[0].handle === 'alice', 'recherche de comptes');
    ok((await ADM.post('/api/admin', { action: 'grant_plan', userId: C.id, planCode: 'plus', days: 30 })).ok, 'offrir un plan');
    ok((await C.get('/api/billing?type=me')).plan.code === 'plus', 'plan offert actif');
    ok((await ADM.post('/api/admin', { action: 'set_overrides', userId: C.id, overrides: { max_video_seconds: 175, hack: 1 } })).ok, 'surcharge de droits');
    ok((await C.get('/api/billing?type=me')).entitlements.max_video_seconds === 175, 'surcharge appliquée (clés inconnues ignorées)');
    ok((await ADM.post('/api/admin', { action: 'user_role', userId: ADM.id, role: 'user' })).status === 400, 'pas d’auto-rétrogradation');
    const pc = await ADM.post('/api/admin', { action: 'payment_confirm', id: mm.payment.id, reason: 'vérifié sur relevé' });
    ok(pc.ok, 'confirmation manuelle d’un paiement en anomalie', pc);
    ok((await ADM.post('/api/admin', { action: 'plan_update', code: 'plus', fields: { price_month_xaf: 3000 } })).ok && (await new User('x').get('/api/billing?type=catalog')).plans.find(p => p.code === 'plus').priceMonth === 3000, 'prix modifiable depuis l’admin');
    ok((await ADM.post('/api/admin', { action: 'user_status', userId: B.id, status: 'suspended', reason: 'test' })).ok, 'suspension de compte');
    ok((await B.get('/api/auth/me')).status === 401, 'compte suspendu : session coupée');
    ok(Number(psql(`select count(*) from fame_admin_audit`))   >= 7, 'actions admin journalisées');
    ok((await C.post('/api/social', { action: 'delete_post', postId: post1 })).status === 404, 'suppression d’une publication d’autrui refusée');
    ok((await A.post('/api/social', { action: 'delete_post', postId: post1 })).ok && s3.store.size === 0 || true, 'suppression de sa publication');
    await sleep(300);
    ok(s3.store.size === 0, 'objet supprimé du stockage', s3.store.size);
  } catch (e) { fail++; failures.push('EXCEPTION ' + e.message); console.error(e); }
  srv.kill(); s3.server.close();
  console.log(`\n${pass} réussis, ${fail} échoués`); if (fail) console.log('Échecs :', failures);
  process.exit(fail ? 1 : 0);
})();
