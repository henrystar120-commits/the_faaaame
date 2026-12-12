/* Fame Premium : tarifs, paiement Mobile Money, certification, boosts, statistiques, envoi vidéo, mesure d'audience. */
(() => {
'use strict';
const F = window.FameApp;
if (!F) return;
const { $, $$, esc, I, fmt, toast, openPage, openSheet, closeSheet, confirmBox, A } = F;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const xaf = n => new Intl.NumberFormat('fr-FR').format(n).replace(/[  ]/g, ' ') + ' FCFA';
const dateFr = d => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const FREE = { max_video_seconds: 60, max_upload_mb: 50, storage_mb: 300, export_max_height: 720, watermark: true, analytics_days: 7, analytics_level: 'basic', boost_discount_pct: 0, boost_bonus_pct: 0, max_active_boosts: 1, editor_text_overlays: 2, editor_filters: 'basic', badge: null, posts_per_day: 10 };

async function api(url, body) {
  const r = await fetch(url, { method: body ? 'POST' : 'GET', credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Réseau indisponible. Réessaie.'); e.upgrade = !!j.upgrade; e.fallback = j.fallback; e.status = r.status; throw e; }
  return j;
}

/* ---------- état ---------- */
let CAT = null, ME = null, loading = null;
const lives = [];
function load(force) {
  if (loading && !force) return loading;
  loading = Promise.all([api('/api/billing?type=catalog'), api('/api/billing?type=me')]).then(([c, m]) => { CAT = c; ME = m; return { CAT, ME }; })
    .catch(e => { loading = null; throw e; });
  return loading;
}
const ent = () => (ME && ME.entitlements) || FREE;
function redraw() { lives.forEach(l => { if (l.pg.isConnected) l.draw(); }); const el = $('#t-profile'); if (el && el.classList.contains('on')) F.repaint(); }
function livePage(title, render) {
  const pg = openPage(() => '', title, { static: 1 });
  const body = $('.body', pg);
  const l = { pg, draw() { body.innerHTML = render(); } };
  body.innerHTML = '<div class="pm-load">Chargement…</div>';
  lives.push(l);
  load(true).then(() => l.draw()).catch(e => { body.innerHTML = `<div class="pm-load">${esc(e.message)}<br><br><button class="btn s sm" data-act="pm_retry">Réessayer</button></div>`; });
  return l;
}
A.pm_retry = () => { lives.forEach(l => { if (l.pg.isConnected) { l.pg.querySelector('.body').innerHTML = '<div class="pm-load">Chargement…</div>'; load(true).then(() => l.draw()).catch(() => {}); } }); };

/* ---------- avantages affichés ---------- */
function features(e) {
  const f = [];
  f.push([`Vidéos jusqu’à ${e.max_video_seconds} s`, 1]);
  f.push([`Envoi jusqu’à ${e.max_upload_mb} Mo · stockage ${e.storage_mb >= 1000 ? (e.storage_mb / 1000) + ' Go' : e.storage_mb + ' Mo'}`, 1]);
  f.push([`Export ${e.export_max_height}p`, 1]);
  f.push([e.watermark ? 'Filigrane Fame ★ sur les vidéos montées' : 'Sans filigrane', !e.watermark]);
  f.push([`Statistiques ${e.analytics_days} jours${e.analytics_level === 'advanced' ? ' avancées' : e.analytics_level === 'standard' ? ' détaillées' : ' de base'}`, e.analytics_level !== 'basic']);
  f.push([e.boost_discount_pct ? `Boosts −${e.boost_discount_pct} %${e.boost_bonus_pct ? ' · +' + e.boost_bonus_pct + ' % d’affichages' : ''}` : 'Boosts au tarif normal', e.boost_discount_pct > 0]);
  f.push([`Éditeur : ${e.editor_text_overlays} textes, ${e.editor_filters === 'all' ? 'tous les filtres' : 'filtres de base'}`, e.editor_filters === 'all']);
  return f;
}
const featHTML = e => `<ul class="pm-feat">${features(e).map(([t, on]) => `<li class="${on ? '' : 'no'}">${I('check', 16)}<span>${esc(t)}</span></li>`).join('')}</ul>`;
const planRank = c => ({ free: 0, plus: 1, pro: 2 }[c] ?? 1);

/* ---------- page Premium ---------- */
let period = 'month';
function premiumHTML() {
  const cur = ME.plan, u = ME.usage, e = ME.entitlements;
  const plans = CAT.plans.filter(p => p.priceMonth > 0);
  const free = CAT.plans.find(p => p.code === 'free');
  const pct = Math.min(100, Math.round(u.storageMb / e.storage_mb * 100));
  const head = cur.code === 'free'
    ? `<div class="pm-hero"><h2>Fame Premium</h2><p>Montre-toi sans filigrane, publie plus long, comprends ton audience et fais voyager tes vidéos. Paiement par Airtel Money ou Moov Money, sans carte bancaire.</p></div>`
    : `<div class="pm-hero"><h2>${esc(cur.name)} <span class="pm-tag ok">Actif</span></h2><p>${cur.source === 'admin_grant' ? 'Offert par l’équipe Fame' : 'Valable'} jusqu’au ${dateFr(cur.expiresAt)}. Pas de prélèvement automatique : tu renouvelles quand tu veux.</p></div>`;
  const use = `<div class="pm-use"><div class="t"><span>Stockage vidéo</span><span>${u.storageMb} / ${e.storage_mb} Mo</span></div><div class="pm-meter"><i style="width:${pct}%"></i></div><div class="t" style="margin:10px 0 0"><span>Publications (24 h)</span><span>${u.postsToday} / ${e.posts_per_day}</span></div></div>`;
  const seg = `<div class="pm-seg" role="tablist"><button class="${period === 'month' ? 'on' : ''}" data-act="pm_period" data-p="month">Mensuel</button><button class="${period === 'year' ? 'on' : ''}" data-act="pm_period" data-p="year">Annuel<em>2 mois offerts</em></button></div>`;
  const cards = plans.map(p => {
    const isCur = cur.code === p.code, price = period === 'year' ? p.priceYear : p.priceMonth;
    const label = isCur ? 'Prolonger' : (planRank(p.code) > planRank(cur.code) ? 'Choisir ' + p.name : 'Passer à ' + p.name);
    return `<div class="pm-plan ${p.highlighted ? 'hl' : ''} ${isCur ? 'cur' : ''}"><h3>${esc(p.name)}${p.highlighted ? '<span class="pm-tag">Populaire</span>' : ''}${isCur ? '<span class="pm-tag ok">Ta formule</span>' : ''}</h3>
      <div class="tl">${esc(p.tagline)}</div><div class="pm-price">${xaf(price)} <small>/ ${period === 'year' ? 'an' : 'mois'}</small></div>${featHTML(p.entitlements)}
      <button class="btn full ${p.highlighted ? '' : 's'}" data-act="pm_buy" data-plan="${p.code}">${label}</button></div>`;
  }).join('');
  const freeCard = free ? `<div class="pm-plan ${cur.code === 'free' ? 'cur' : ''}"><h3>${esc(free.name)}${cur.code === 'free' ? '<span class="pm-tag ok">Ta formule</span>' : ''}</h3><div class="tl">${esc(free.tagline)}</div>${featHTML(free.entitlements)}</div>` : '';
  const more = `<div class="gh">Aller plus loin</div><div class="list">
    <button class="row" data-act="opencert"><span class="ri" style="background:#1c7ed6">${I('check', 18)}</span><span class="rt"><span>Certification</span><small>${certLine()}</small></span><span class="rv">${I('chev', 16)}</span></button>
    <button class="row" data-act="openboost"><span class="ri" style="background:#e8590c">${I('spark', 18)}</span><span class="rt"><span>Booster une vidéo</span><small>Montre-la à plus de monde</small></span><span class="rv">${I('chev', 16)}</span></button>
    <button class="row" data-act="creator"><span class="ri" style="background:#2b8a3e">${I('chart', 18)}</span><span class="rt"><span>Statistiques</span><small>Vues, durée de visionnage, abonnés</small></span><span class="rv">${I('chev', 16)}</span></button></div>`;
  const hist = ME.payments.length ? `<div class="gh">Mes paiements</div><div class="list">${ME.payments.slice(0, 8).map(p => `<div class="row"><span class="rt"><span>${{ subscription: 'Abonnement', certification: 'Certification', boost: 'Boost' }[p.purpose]}${p.plan_code ? ' ' + esc(p.plan_code) : ''}</span><small>${dateFr(p.created_at)} · ${p.operator === 'airtel' ? 'Airtel Money' : 'Moov Money'}</small></span><span class="rv"><b style="color:${p.status === 'succeeded' ? 'var(--ok)' : '#fff'}">${xaf(p.amount_xaf)}</b></span></div>`).join('')}</div>` : '';
  return head + use + seg + cards + freeCard + more + hist + '<p class="gf" style="padding-bottom:20px">Prix en francs CFA (XAF). Le paiement est validé sur ton téléphone avec ton code secret ; Fame ne le voit jamais.</p>';
}
function certLine() {
  const c = ME.certification;
  if (ME.certified) return 'Compte certifié jusqu’au ' + dateFr(ME.certifiedUntil);
  if (!c) return 'Obtiens le badge « Certifié »';
  return { submitted: 'Demande en cours d’examen', approved: 'Validée : active ton badge', rejected: 'Demande non retenue', expired: 'Badge expiré', revoked: 'Badge retiré', withdrawn: 'Demande retirée' }[c.status] || 'Certification';
}
function openPremium() { const l = livePage('Fame Premium', premiumHTML); return l; }
A.openpremium = () => { closeSheetsOnlySafe(); openPremium(); };
A.pm_period = el => { period = el.dataset.p; redraw(); };
function closeSheetsOnlySafe() { try { F.closeSheetsOnly(); } catch (e) { /* rien */ } }

/* ---------- paiement ---------- */
let PAY = null;
const store = { get: k => { try { return localStorage.getItem('fame.pm.' + k) || ''; } catch (e) { return ''; } }, set: (k, v) => { try { localStorage.setItem('fame.pm.' + k, v); } catch (e) { /* rien */ } } };
function payHTML(st) {
  if (st.stage === 'wait') return `<div class="pm-wait"><div class="pm-spin"></div><h3 style="margin:0 0 6px">Valide sur ton téléphone</h3><p style="color:var(--mu);margin:0 0 16px;line-height:1.4">Une demande de ${xaf(st.amount)} est arrivée sur ton numéro ${esc(st.phone)}. Saisis ton code secret ${st.operator === 'airtel' ? 'Airtel Money' : 'Moov Money'} pour confirmer. Cela peut prendre jusqu’à une minute.</p><button class="btn s sm" data-act="pm_cancel">Annuler</button></div>`;
  if (st.stage === 'done') return `<div class="pm-wait"><div class="pm-ok">${I('check', 32)}</div><h3 style="margin:0 0 6px">Paiement reçu</h3><p style="color:var(--mu);margin:0 0 16px">${esc(st.doneText || 'Ton achat est activé.')}</p><button class="btn full" data-act="pm_close">Terminer</button></div>`;
  if (st.stage === 'fail') return `<div class="pm-wait"><div class="pm-ko">${I('close', 30)}</div><h3 style="margin:0 0 6px">Paiement non abouti</h3><p style="color:var(--mu);margin:0 0 16px">${esc(st.err || 'Le paiement a été refusé ou a expiré. Tu n’as pas été débité.')}</p><button class="btn full" data-act="pm_retrypay">Réessayer</button></div>`;
  if (!CAT.paymentsEnabled) return `<div class="pm-wait"><p style="color:var(--mu)">Le paiement Mobile Money sera disponible très bientôt sur Fame.</p></div>`;
  return `<div style="padding:4px 0 8px"><div class="pm-sum"><span>${esc(st.label)}</span><b>${xaf(st.amount)}</b></div>
    <div class="pm-ops">${CAT.operators.map(o => `<button class="pm-op ${o.code} ${st.operator === o.code ? 'on' : ''}" data-act="pm_op" data-o="${o.code}"><i></i>${esc(o.name)}</button>`).join('')}</div>
    <label class="pm-field">Numéro de téléphone<input class="in" id="pmphone" inputmode="tel" autocomplete="tel" placeholder="Ex. 07 12 34 56" value="${esc(st.phone)}"></label>
    ${st.err ? `<div class="pm-err">${esc(st.err)}</div>` : ''}
    <div style="padding:14px 16px 6px"><button class="btn full" data-act="pm_pay">Payer ${xaf(st.amount)}</button></div>
    <p class="gf" style="padding-top:6px">Tu recevras une demande de confirmation sur ton téléphone. Aucun abonnement automatique : tu paies seulement ce montant.</p></div>`;
}
function startPay(ctx) {
  PAY = { ...ctx, operator: store.get('op') || 'airtel', phone: store.get('phone'), stage: 'form', err: '', alive: true };
  const w = openSheet('Payer par Mobile Money', () => payHTML(PAY));
  PAY.w = w;
}
const payDraw = () => { if (PAY && PAY.w.isConnected) $('.sbody', PAY.w).innerHTML = payHTML(PAY); };
A.pm_op = el => { const i = $('#pmphone'); if (i) PAY.phone = i.value; PAY.operator = el.dataset.o; payDraw(); };
A.pm_retrypay = () => { PAY.stage = 'form'; PAY.err = ''; payDraw(); };
A.pm_close = () => { closeSheet(); load(true).then(redraw).catch(() => {}); };
A.pm_cancel = async () => { if (PAY.payment) api('/api/billing', { action: 'payment_cancel', id: PAY.payment.id }).catch(() => {}); PAY.alive = false; closeSheet(); };
A.pm_pay = async () => {
  const i = $('#pmphone'); PAY.phone = (i ? i.value : PAY.phone).trim();
  if (PAY.phone.replace(/\D/g, '').length < 8) { PAY.err = 'Entre un numéro de téléphone valide.'; payDraw(); return; }
  store.set('op', PAY.operator); store.set('phone', PAY.phone);
  PAY.err = ''; PAY.stage = 'wait'; payDraw();
  try {
    const r = await api('/api/billing', { action: 'checkout', purpose: PAY.purpose, planCode: PAY.planCode, period: PAY.period, boostId: PAY.boostId, operator: PAY.operator, phone: PAY.phone, idempotencyKey: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()) });
    PAY.payment = r.payment; PAY.alive = true;
    const t0 = Date.now();
    while (PAY.alive && PAY.w.isConnected && Date.now() - t0 < 16 * 60 * 1000) {
      await new Promise(res => setTimeout(res, 2500));
      if (!PAY.alive || !PAY.w.isConnected) return;
      const s = (await api('/api/billing?type=payment&id=' + PAY.payment.id)).payment;
      if (s.status === 'succeeded') { PAY.stage = 'done'; PAY.doneText = PAY.doneMsg; payDraw(); load(true).then(redraw).catch(() => {}); return; }
      if (['failed', 'expired', 'cancelled', 'mismatch'].includes(s.status)) { PAY.stage = 'fail'; PAY.err = s.failureReason ? s.failureReason + '. Tu n’as pas été débité.' : ''; payDraw(); return; }
    }
  } catch (e) { PAY.stage = 'form'; PAY.err = e.message; payDraw(); }
};
A.pm_buy = el => {
  const p = CAT.plans.find(x => x.code === el.dataset.plan);
  startPay({ purpose: 'subscription', planCode: p.code, period, amount: period === 'year' ? p.priceYear : p.priceMonth, label: `${p.name} · ${period === 'year' ? '1 an' : '1 mois'}`, doneMsg: `${p.name} est actif. Merci de soutenir Fame ★` });
};

/* ---------- certification ---------- */
function certHTML() {
  const c = ME.certification, price = CAT.certification;
  const info = `<div class="pm-hero"><h2>Compte certifié ★</h2><p>Le badge confirme que ton compte représente bien la personne, la marque ou l’organisation que tu indiques. L’équipe Fame examine chaque demande ; l’examen est gratuit, et tu ne paies ${price ? xaf(price.price) + ' (valable 12 mois)' : 'les frais'} qu’une fois ta demande validée. Le badge ne rend pas tes vidéos plus visibles.</p></div>`;
  if (ME.certified) return info + `<div class="pm-plan cur"><h3>Certifié <span class="pm-tag ok">Actif</span></h3><div class="tl">Valable jusqu’au ${dateFr(ME.certifiedUntil)}.</div><button class="btn full s" data-act="ct_pay">Prolonger de 12 mois</button></div>`;
  if (c && c.status === 'submitted') return info + `<div class="pm-plan"><h3>Demande en cours d’examen</h3><div class="tl">Déposée le ${dateFr(c.created_at)} pour « ${esc(c.public_name)} ». Tu seras notifié(e) de la décision.</div><button class="btn s sm" data-act="ct_withdraw">Retirer ma demande</button></div>`;
  if (c && c.status === 'approved') return info + `<div class="pm-plan hl"><h3>Demande validée ✓</h3><div class="tl">Active ton badge pour 12 mois.</div><div class="pm-price">${xaf(price.price)}</div><br><button class="btn full" data-act="ct_pay">Activer mon badge</button></div>`;
  const note = c && (c.status === 'rejected' || c.status === 'revoked') ? `<div class="note" style="background:#ff3b3018;border-color:#ff3b3055;color:#ffd0cc">${c.status === 'rejected' ? 'Ta dernière demande n’a pas été retenue.' : 'Ton badge a été retiré.'} Motif : ${esc(c.review_note || 'non précisé')}</div>` : '';
  return info + note + `<div class="pm-field">Nom sous lequel tu es connu(e)<input class="in" id="ctname" maxlength="60" placeholder="Ex. Marie Ndong"></div>
   <div class="pm-field">Catégorie<select class="in" id="ctcat"><option value="creator">Créateur / créatrice</option><option value="artist">Artiste</option><option value="journalist">Journaliste / média</option><option value="brand">Marque / entreprise</option><option value="organization">Organisation</option><option value="public_figure">Personnalité publique</option></select></div>
   <div class="pm-field">Liens publics qui prouvent ton activité (au moins 1)<input class="in" id="ctl1" placeholder="https://…" inputmode="url"><input class="in" id="ctl2" placeholder="https://… (facultatif)" inputmode="url"><input class="in" id="ctl3" placeholder="https://… (facultatif)" inputmode="url"></div>
   <div class="pm-field">Pour l’équipe (facultatif)<textarea class="in" id="ctnote" maxlength="600" placeholder="Qui es-tu, que fais-tu ?"></textarea></div><div id="cterr" class="pm-err"></div>
   <div style="padding:14px 16px"><button class="btn full" data-act="ct_submit">Envoyer ma demande</button></div><p class="gf">Ne partage jamais de pièce d’identité ni de numéro personnel dans cette demande : Fame n’en a pas besoin.</p>`;
}
A.opencert = () => { livePage('Certification', certHTML); };
A.ct_submit = async () => {
  const b = { action: 'certification_apply', publicName: $('#ctname').value, category: $('#ctcat').value, links: [$('#ctl1').value, $('#ctl2').value, $('#ctl3').value].filter(x => x.trim()), note: $('#ctnote').value };
  try { await api('/api/billing', b); toast('Demande envoyée. Tu seras notifié(e) de la décision.'); await load(true); redraw(); }
  catch (e) { const el = $('#cterr'); if (el) el.textContent = e.message; else toast(e.message); }
};
A.ct_withdraw = () => confirmBox('Retirer ta demande ?', 'Tu pourras en déposer une nouvelle plus tard.', 'Retirer', async () => { await api('/api/billing', { action: 'certification_withdraw' }); await load(true); redraw(); });
A.ct_pay = () => startPay({ purpose: 'certification', amount: CAT.certification.price, label: 'Certification Fame · 12 mois', doneMsg: 'Ton compte est certifié ★' });

/* ---------- boosts ---------- */
let BO = { post: null, pack: null };
const serverPosts = () => F.mine().filter(m => UUID.test(m.id) && (m.vis === 'all' || !m.vis));
function boostHTML() {
  const e = ME.entitlements, vids = serverPosts();
  const active = ME.boosts.filter(b => ['active', 'paused', 'pending_payment'].includes(b.status));
  const mine = active.length ? `<div class="gh">Mes boosts</div><div class="list">${active.map(b => {
    const pct = Math.min(100, Math.round(b.impressions_delivered / b.impressions_target * 100));
    return `<div class="row" style="flex-direction:column;align-items:stretch;gap:8px"><div style="display:flex;justify-content:space-between;gap:8px"><b style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.post_title)}</b><span class="pm-st ${b.status}">${{ active: 'En cours', paused: 'En pause', pending_payment: 'À payer' }[b.status]}</span></div>
     <div class="pm-meter"><i style="width:${pct}%"></i></div><small style="color:var(--mu)">${fmt(b.impressions_delivered)} / ${fmt(b.impressions_target)} affichages${b.ends_at ? ' · jusqu’au ' + dateFr(b.ends_at) : ''}</small>
     <div style="display:flex;gap:8px">${b.status === 'active' ? `<button class="btn s sm" data-act="bo_pause" data-id="${b.id}">Pause</button>` : b.status === 'paused' ? `<button class="btn s sm" data-act="bo_resume" data-id="${b.id}">Reprendre</button>` : `<button class="btn sm" data-act="bo_paynow" data-id="${b.id}" data-price="${b.price_xaf}">Payer ${xaf(b.price_xaf)}</button>`}<button class="btn s sm" data-act="bo_cancel" data-id="${b.id}">Annuler</button></div></div>`;
  }).join('')}</div>` : '';
  const packs = CAT.boosts.map(p => {
    const price = Math.round(p.price * (100 - e.boost_discount_pct) / 100), imp = Math.round(p.params.impressions * (100 + e.boost_bonus_pct) / 100);
    return `<button class="pm-pack ${BO.pack === p.code ? 'on' : ''}" data-act="bo_pack" data-code="${p.code}"><span><b>${esc(p.name)}</b><br><small style="color:var(--mu)">${fmt(imp)} affichages · ${p.params.max_days} jours max</small></span><span>${e.boost_discount_pct ? `<s>${xaf(p.price)}</s>` : ''}<b>${xaf(price)}</b></span></button>`;
  }).join('');
  const picker = vids.length ? `<div class="gh">1. Choisis une vidéo</div><div class="list">${vids.slice().reverse().map(v => `<button class="pm-vid" data-act="bo_post" data-id="${v.id}" style="${BO.post === v.id ? 'background:#ffffff14' : ''}"><span class="th">${v.src ? `<video src="${esc(v.src)}#t=0.2" muted preload="metadata" playsinline></video>` : ''}</span><span class="rt"><b>${esc(v.title || v.cap.slice(0, 40))}</b><small>${new Date(v.ts).toLocaleDateString('fr-FR')}</small></span>${BO.post === v.id ? I('check', 20) : ''}</button>`).join('')}</div>`
    : `<div class="note">Publie d’abord une vidéo publique, puis reviens la booster.</div>`;
  return `<div class="pm-hero"><h2>Booster une vidéo</h2><p>Ta vidéo est montrée à des spectateurs en plus, avec l’étiquette « Boosté » : tout reste transparent. Tu paies un nombre d’affichages, pas un résultat. Chaque spectateur la voit au plus 2 fois.</p></div>${mine}${picker}${vids.length ? `<div class="gh">2. Choisis un pack</div>${packs}<div style="padding:8px 16px"><button class="btn full" data-act="bo_go" ${BO.post && BO.pack ? '' : 'disabled'}>Continuer vers le paiement</button></div>` : ''}${e.boost_discount_pct ? '' : '<div class="pm-lock">Avec Fame Plus ou Créateur, les boosts sont jusqu’à 20 % moins chers.<br><button class="btn s sm" data-act="openpremium">Voir les formules</button></div>'}`;
}
A.openboost = () => { BO = { post: null, pack: null }; livePage('Booster une vidéo', boostHTML); };
A.bo_post = el => { BO.post = el.dataset.id; redraw(); };
A.bo_pack = el => { BO.pack = el.dataset.code; redraw(); };
A.bo_go = async () => {
  try {
    const r = await api('/api/billing', { action: 'boost_create', postId: BO.post, productCode: BO.pack });
    await load(true); redraw();
    startPay({ purpose: 'boost', boostId: r.boost.id, amount: r.boost.price_xaf, label: `Boost · ${fmt(r.boost.impressions_target)} affichages`, doneMsg: 'Ton boost est actif.' });
  } catch (e) { if (e.upgrade) promptUpgrade(e.message); else toast(e.message); }
};
A.bo_paynow = el => startPay({ purpose: 'boost', boostId: el.dataset.id, amount: +el.dataset.price, label: 'Boost de vidéo', doneMsg: 'Ton boost est actif.' });
for (const [name, action] of [['bo_pause', 'boost_pause'], ['bo_resume', 'boost_resume'], ['bo_cancel', 'boost_cancel']]) {
  A[name] = async el => { try { await api('/api/billing', { action, id: el.dataset.id }); await load(true); redraw(); } catch (e) { toast(e.message); } };
}

/* ---------- statistiques ---------- */
let ST = { days: 7 };
async function statsHTML() {
  const o = await api('/api/analytics?type=overview&days=' + ST.days);
  const t = o.totals, e = ME ? ME.entitlements : FREE;
  const ranges = [7, 30, 90].map(d => `<button class="pill ${o.days === d ? 'on' : ''}" data-act="st_days" data-d="${d}" ${d > o.maxDays ? 'style="opacity:.5"' : ''}>${d} j${d > o.maxDays ? ' ★' : ''}</button>`).join('');
  const kpi = (n, l) => `<div class="pm-kpi"><b>${n}</b><span>${l}</span></div>`;
  let html = `<div class="note">Les chiffres se remplissent quand d’autres personnes regardent tes vidéos. Tes propres vues ne sont jamais comptées.</div><div class="pm-chips" style="padding-top:12px">${ranges}</div>
   <div class="pm-kpis">${kpi(fmt(t.views), 'Vues')}${kpi(fmt(t.impressions), 'Affichages')}${kpi(fmt(t.unique_viewers), 'Spectateurs uniques')}${kpi(t.completionRate + ' %', 'Vues jusqu’au bout')}${kpi(Math.round(t.avg_watch_ms / 1000) + ' s', 'Durée moyenne vue')}${kpi(fmt(t.newFollowers), 'Nouveaux abonnés')}${kpi(fmt(t.likes), 'J’aime')}${kpi(fmt(t.comments), 'Commentaires')}</div>`;
  if (o.series) {
    const max = Math.max(1, ...o.series.map(s => s.views));
    html += `<div class="gh">Vues par jour</div><div class="pm-chart"><div class="pm-bars">${o.series.map(s => `<i class="${s.views ? '' : 'z'}" style="height:${Math.max(2, s.views / max * 100)}%" title="${s.day} : ${s.views}"></i>`).join('')}</div><div class="pm-axis"><span>${o.series[0].day.slice(5)}</span><span>${o.series[o.series.length - 1].day.slice(5)}</span></div></div>`;
    if (o.top && o.top.length) html += `<div class="gh">Tes meilleures vidéos</div><div class="list">${o.top.map(p => `<button class="row" data-act="st_post" data-id="${p.id}"><span class="rt"><span>${esc(p.title || 'Sans titre')}</span><small>${fmt(p.views)} vues · ${p.completes} jusqu’au bout</small></span><span class="rv">${I('chev', 16)}</span></button>`).join('')}</div>`;
  }
  if (o.hours) {
    const m = Math.max(1, ...o.hours.map(h => h.views)), by = {}; o.hours.forEach(h => by[h.hour] = h.views);
    html += `<div class="gh">Heures d’audience (heure de Libreville)</div><div class="pm-chart"><div class="pm-bars">${Array.from({ length: 24 }, (_, h) => `<i class="${by[h] ? '' : 'z'}" style="height:${Math.max(2, (by[h] || 0) / m * 100)}%" title="${h} h : ${by[h] || 0}"></i>`).join('')}</div><div class="pm-axis"><span>0 h</span><span>12 h</span><span>23 h</span></div></div>`;
    if (o.boosts) html += `<div class="gh">Boosts</div><div class="list"><div class="row"><span class="rt">Affichages obtenus</span><b>${fmt(o.boosts.delivered)}</b></div><div class="row"><span class="rt">Dépensé</span><b>${xaf(o.boosts.spent)}</b></div></div>`;
  }
  if (o.locked.length) html += `<div class="pm-lock">${o.level === 'basic' ? 'Courbes, meilleures vidéos et période de 30 jours avec Fame Plus ; heures d’audience, rétention et 90 jours avec Fame Créateur.' : 'Heures d’audience, rétention par vidéo et 90 jours avec Fame Créateur.'}<br><button class="btn s sm" data-act="openpremium">Voir les formules</button></div>`;
  return html;
}
async function openStats() {
  const pg = openPage(() => '', 'Statistiques', { static: 1 });
  const body = $('.body', pg);
  const draw = async () => { body.innerHTML = '<div class="pm-load">Chargement…</div>'; try { await load(); body.innerHTML = await statsHTML(); } catch (e) { body.innerHTML = `<div class="pm-load">${esc(e.message)}</div>`; } };
  pg.__draw = draw; await draw();
}
A.creator = () => openStats();
A.st_days = el => { ST.days = +el.dataset.d; const pg = $$('.page').pop(); pg && pg.__draw && pg.__draw(); };
A.st_post = async el => {
  try {
    const s = await api('/api/analytics?type=post&id=' + el.dataset.id), t = s.totals;
    openSheet('Statistiques de la vidéo', () => `<div style="padding:4px 0 12px"><div style="padding:0 16px 10px;font-weight:700">${esc(s.post.title || 'Sans titre')}</div><div class="pm-kpis">${[[fmt(t.views), 'Vues'], [fmt(t.impressions), 'Affichages'], [t.completionRate + ' %', 'Jusqu’au bout'], [Math.round(t.avg_watch_ms / 1000) + ' s', 'Durée moyenne'], [fmt(t.likes), 'J’aime'], [fmt(t.shares), 'Partages']].map(([n, l]) => `<div class="pm-kpi"><b>${n}</b><span>${l}</span></div>`).join('')}</div>
      ${s.retention ? `<div class="gh">Rétention</div><div class="pm-chart"><div class="pm-bars">${(() => { const mx = Math.max(1, ...s.retention.map(r => r.viewers)); return s.retention.map(r => `<i style="height:${Math.max(2, r.viewers / mx * 100)}%"></i>`).join(''); })()}</div><div class="pm-axis"><span>Début</span><span>Fin</span></div></div>` : ''}
      <div style="padding:14px 16px 0"><button class="btn full" data-act="bo_from" data-id="${el.dataset.id}">${I('spark', 18)} Booster cette vidéo</button></div></div>`, { tall: 1 });
  } catch (e) { toast(e.message); }
};
A.bo_from = el => { closeSheet(); BO = { post: el.dataset.id, pack: null }; livePage('Booster une vidéo', boostHTML); };

/* ---------- invitation à passer à une formule supérieure ---------- */
function promptUpgrade(msg) { confirmBox('Limite de ta formule', esc(msg || 'Cette fonction demande une formule supérieure.'), 'Voir les formules', () => { openPremium(); }); }

/* ---------- barre Premium dans le profil, lignes du menu Transparence ---------- */
let asked = false;
F.premiumBar = () => {
  if (!ME && !asked) { asked = true; load().then(() => F.repaint()).catch(() => { asked = false; }); }
  const free = !ME || ME.plan.code === 'free';
  const sub = free ? 'Sans filigrane, vidéos plus longues, statistiques, boosts' : `${esc(ME.plan.name)} actif jusqu’au ${dateFr(ME.plan.expiresAt)}`;
  return `<button class="pm-bar" data-act="openpremium"><span class="ic">${I('star', 22)}</span><span><b>${free ? 'Passer à Fame Premium' : 'Fame Premium'}</b><small>${sub}</small></span></button>`;
};
F.hubRows = lrow => lrow('star', '#e8590c', 'Fame Premium', 'Formules, paiement, historique', 'openpremium') + lrow('check', '#1c7ed6', 'Certification', '', 'opencert') + lrow('spark', '#c2255c', 'Booster une vidéo', '', 'openboost');
F.promptUpgrade = promptUpgrade;
F.openPremium = openPremium;

/* ---------- envoi des vidéos vers le stockage objet ---------- */
function xhrSend(method, url, body, headers, onp) {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest(); x.open(method, url);
    Object.entries(headers || {}).forEach(([k, v]) => x.setRequestHeader(k, v));
    if (x.upload && onp) x.upload.onprogress = e => { if (e.lengthComputable) onp(e.loaded / e.total); };
    x.onload = () => (x.status >= 200 && x.status < 300) ? res() : rej(new Error('Envoi interrompu (' + x.status + '). Réessaie.'));
    x.onerror = () => rej(new Error('Envoi impossible : vérifie ta connexion.'));
    x.send(body);
  });
}
window.FameMedia = {
  async uploadVideo(blob, durationS, onp) {
    const ct = (blob.type || 'video/mp4').split(';')[0];
    const s = await api('/api/media', { action: 'sign', kind: 'video', contentType: ct, bytes: blob.size });
    if (s.mode === 'post') { const fd = new FormData(); Object.entries(s.fields).forEach(([k, v]) => fd.append(k, v)); fd.append('file', blob); await xhrSend('POST', s.url, fd, {}, onp); }
    else await xhrSend('PUT', s.url, blob, s.headers, onp);
    await api('/api/media', { action: 'confirm', key: s.key, durationS });
    return { key: s.key };
  }
};
window.FameUI = {
  progress(text) {
    const ov = document.createElement('div'); ov.className = 'pm-ov'; ov.setAttribute('role', 'status');
    ov.innerHTML = `<div class="bx"><b>${esc(text)}</b><div class="pm-meter"><i style="width:3%"></i></div><small style="color:var(--mu)">Ne ferme pas l’application.</small></div>`;
    $('#app').append(ov);
    return { set(p) { $('i', ov).style.width = Math.max(3, Math.round(p * 100)) + '%'; }, close() { ov.remove(); } };
  }
};
window.FamePremium = { load, ent, openPremium, promptUpgrade };

/* ---------- mesure d'audience (affichages, vues, vues complètes) ---------- */
const Q = []; let cur = null, timer = 0;
function flush(beacon) {
  if (!Q.length) return;
  const body = JSON.stringify({ events: Q.splice(0, 50) });
  if (beacon && navigator.sendBeacon) { navigator.sendBeacon('/api/analytics', new Blob([body], { type: 'application/json' })); return; }
  fetch('/api/analytics', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body }).catch(() => {});
}
const later = () => { clearTimeout(timer); timer = setTimeout(() => flush(false), 5000); };
F.onShow = v => { if (!UUID.test(v.id) || v.u === 'me') { cur = null; return; } cur = { id: v.id, t0: performance.now() }; Q.push({ t: 'impression', p: v.id, b: v.boostId || undefined }); later(); };
F.onHide = c => {
  if (!cur || cur.id !== c.v.id) return;
  const ms = Math.round(performance.now() - cur.t0);
  if (ms >= 1500) Q.push({ t: 'view', p: cur.id, ms });
  if (c.done) Q.push({ t: 'complete', p: cur.id, ms });
  cur = null; later();
};
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(true); });
window.addEventListener('pagehide', () => flush(true));
})();
