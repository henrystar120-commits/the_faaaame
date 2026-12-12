/* Tests Chromium : interface Premium, paiement, éditeur vidéo, envoi S3, boost, certification, admin. Lancer : bash tests/run-browser.sh */
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const { spawn, execSync } = require('child_process');
const fs = require('fs'), path = require('path');
const mockS3 = require('./mock-s3');
const BASE = 'http://localhost:3112';
const psql = sql => execSync(`psql -h localhost -p 54329 -U postgres -d fame_test -tAc "${sql.replace(/"/g, '\\"')}"`).toString().trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0; const failures = [];
const ok = (c, n, x) => { if (c) { pass++; console.log('  ✓', n); } else { fail++; failures.push(n); console.log('  ✗', n, x !== undefined ? JSON.stringify(x) : ''); } };
const SHOT = path.join(__dirname, 'screens');

async function newUser(browser, handle, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 900 }, acceptDownloads: true });
  await ctx.addInitScript(() => { try { if (!localStorage.getItem('fame.v1')) localStorage.setItem('fame.v1', JSON.stringify({ ob: 0, acc: { t: 1, v: '1.0.0' } })); } catch (e) {} });
  const r = await ctx.request.post(BASE + '/api/auth/register', { data: { email: handle + '@test.ga', password: 'motdepasse1', username: handle, ageConfirmed: true } });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|fonts\.g|ERR_TUNNEL_CONNECTION_FAILED|Failed to load resource.*(40[134]|net::ERR_FAILED|ERR_TUNNEL_CONNECTION_FAILED)/.test(m.text())) page.errors.push('console: ' + m.text()); });
  return { ctx, page, id: (await r.json()).user.id };
}
const tap = (page, sel) => page.locator(sel).first().click();

(async () => {
  psql('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const s3 = await mockS3.start(9111);
  const env = { ...process.env, PORT: '3112', NODE_ENV: 'development', CSP_EXTRA: 'http://localhost:9111' };
  const srv = spawn('node', [path.join(__dirname, '../serveur/dev-server.js')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/billing?type=catalog'); break; } catch (e) { await sleep(100); } }
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'] });
  try {
    console.log('\n# Chargement et Premium');
    const A = await newUser(browser, 'alice'); const p = A.page;
    await p.goto(BASE + '/app'); await p.waitForSelector('.tabbar button', { timeout: 10000 });
    await tap(p, '.tabbar button[data-t=profile]');
    await p.waitForSelector('.pm-bar', { timeout: 8000 });
    ok(await p.locator('.pm-bar').isVisible(), 'barre « Passer à Fame Premium » dans le profil');
    await p.screenshot({ path: SHOT + '/01-profil.png' });
    await tap(p, '.pm-bar');
    await p.waitForSelector('.pm-plan', { timeout: 8000 });
    ok(await p.locator('.pm-plan').count() === 3, 'trois formules affichées');
    ok((await p.locator('.pm-plan.hl .pm-price').innerText()).includes('2 500'), 'prix Plus 2 500 FCFA');
    await p.waitForTimeout(500); await p.screenshot({ path: SHOT + '/02-tarifs.png' });
    await tap(p, '.pm-seg button[data-p=year]');
    ok((await p.locator('.pm-plan.hl .pm-price').innerText()).includes('25 000'), 'bascule annuelle 25 000 FCFA');
    await tap(p, '.pm-seg button[data-p=month]');

    console.log('\n# Éditeur vidéo (formule gratuite)');
    await p.evaluate(() => { document.querySelectorAll('.page').forEach(x => x.remove()); });
    await p.evaluate(() => FameApp.A.create());
    await p.waitForSelector('#vf', { state: 'attached' });
    await p.setInputFiles('#vf', path.join(__dirname, 'fixtures/clip.mp4'));
    await p.waitForSelector('#edcv', { timeout: 10000 });
    await sleep(800);
    const lit = await p.evaluate(() => { const c = document.querySelector('#edcv'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 40) if (d[i] + d[i + 1] + d[i + 2] > 60) n++; return n; });
    ok(lit > 500, 'aperçu : image de la vidéo dessinée sur le canvas', lit);
    await p.screenshot({ path: SHOT + '/03-editeur.png' });
    await p.evaluate(() => { const s = document.querySelector('#edstart'); s.value = 0.5; s.dispatchEvent(new Event('input', { bubbles: true })); const e = document.querySelector('#edend'); e.value = 2.5; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await tap(p, '.ed-tabs button[data-tab=filter]');
    await tap(p, '[data-filter=eclat]');
    await tap(p, '[data-filter=vintage]');
    ok(await p.locator('.pm-ov, .page').count() > 0, 'filtre Plus : invitation à passer à Plus (sheet)');
    await p.evaluate(() => document.querySelector('.alertwrap [data-x="0"]')?.click());
    await tap(p, '.ed-tabs button[data-tab=text]');
    await tap(p, '#edaddtxt');
    await p.locator('.ed-txt input[data-k=text]').fill('Salut Fame');
    await tap(p, '.ed-tabs button[data-tab=sound]');
    await p.screenshot({ path: SHOT + '/04-editeur-texte.png' });
    const t0 = Date.now();
    await tap(p, '#edexp');
    await p.waitForSelector('textarea#dc', { timeout: 30000 });
    console.log('    export en', Math.round((Date.now() - t0) / 100) / 10, 's');
    const info = await p.evaluate(async () => { const b = FameApp.D.blob; const buf = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192)); return { type: b.type, size: b.size, dur: FameApp.D.dur, b64: btoa(s) }; });
    ok(info.size > 5000 && /^video\/(mp4|webm)/.test(info.type), 'export : fichier vidéo produit', { type: info.type, size: info.size });
    const ext = info.type.includes('mp4') ? 'mp4' : 'webm'; const out = '/tmp/export.' + ext; fs.writeFileSync(out, Buffer.from(info.b64, 'base64'));
    const pr = JSON.parse(execSync(`ffprobe -v error -show_streams -show_format -of json ${out}`).toString());
    const vs = pr.streams.find(s => s.codec_type === 'video'), as = pr.streams.find(s => s.codec_type === 'audio');
    const dur = parseFloat(pr.format.duration);
    ok(vs && vs.width === 720 && vs.height === 1280, 'export 9:16 en 720×1280', vs && [vs.width, vs.height]);
    ok(as, 'piste audio conservée', pr.streams.map(s => s.codec_type));
    ok(dur > 1.5 && dur < 3.2, 'durée ≈ 2 s après découpe 0,5→2,5 s', dur);
    execSync(`ffmpeg -y -loglevel error -i ${out} -ss 1 -frames:v 1 /tmp/frame.png`);
    fs.copyFileSync('/tmp/frame.png', SHOT + '/05-frame-export.png');

    console.log('\n# Publication (stockage S3)');
    await p.locator('textarea#dc').fill('Mon premier montage #fame');
    const pub = p.waitForResponse(r => r.url().includes('/api/social') && r.request().method() === 'POST');
    await tap(p, '[data-act=publish]');
    const pr2 = await pub; ok(pr2.status() === 201, 'publication acceptée par l’API', pr2.status());
    await p.waitForSelector('#t-profile.on', { timeout: 15000 });
    await sleep(500);
    ok(s3.store.size === 1, 'vidéo présente sur le stockage S3 (simulé)', s3.store.size);
    ok(psql(`select (media_key is not null and duration_s=2)::text from fame_posts limit 1`) === 'true', 'post en base avec media_key et durée 2 s');
    ok(psql(`select count(*) from fame_posts where media_data is not null`) === '0', 'aucun média en base64 dans PostgreSQL');
    await p.screenshot({ path: SHOT + '/06-profil-publie.png' });
    const postId = psql(`select id from fame_posts limit 1`);

    console.log('\n# Lecture par un autre compte + analytics');
    const B = await newUser(browser, 'bob'); const q = B.page;
    await q.goto(BASE + '/app'); await q.waitForSelector('.item video', { timeout: 15000 });
    const src = await q.locator('.item video').first().getAttribute('src');
    ok(src && src.startsWith('http://localhost:9111/'), 'le fil lit la vidéo depuis le stockage (URL présignée)', src && src.slice(0, 30));
    await sleep(2500); await q.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await q.evaluate(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true })); await q.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await sleep(1000);
    ok(Number(psql(`select count(*) from fame_events where kind='impression' and viewer_id='${B.id}'`)) >= 1, 'affichage enregistré côté serveur');
    await q.screenshot({ path: SHOT + '/07-fil-bob.png' });
    ok(await q.locator('.item video').first().evaluate(v => v.readyState >= 2 || v.networkState > 0), 'la vidéo du stockage se charge');

    console.log('\n# Paiement par l’interface');
    await p.evaluate(() => FameApp.A.openpremium());
    await p.waitForSelector('.pm-plan [data-act=pm_buy]');
    await p.locator('[data-act=pm_buy][data-plan=plus]').click();
    await p.waitForSelector('#pmphone');
    await p.screenshot({ path: SHOT + '/08-paiement.png' });
    await p.fill('#pmphone', '077123456');
    await tap(p, '.pm-op.moov');
    await p.fill('#pmphone', '077123456');
    await tap(p, '[data-act=pm_pay]');
    await p.waitForSelector('.pm-spin', { timeout: 5000 }); ok(true, 'écran « Valide sur ton téléphone »');
    await p.screenshot({ path: SHOT + '/09-attente.png' });
    await p.waitForSelector('.pm-ok', { timeout: 20000 }); ok(true, 'paiement confirmé affiché');
    ok(psql(`select plan_code from fame_subscriptions where status='active'`) === 'plus', 'formule Plus active en base');
    await p.screenshot({ path: SHOT + '/10-paye.png' });
    await tap(p, '[data-act=pm_close]'); await sleep(600);
    ok((await p.locator('.pm-plan.cur h3').first().innerText()).includes('Fame Plus'), 'la page affiche « Ta formule » = Plus');
    // paiement refusé
    await p.locator('[data-act=pm_buy][data-plan=pro]').click(); await p.waitForSelector('#pmphone');
    await p.fill('#pmphone', '077123450'); await tap(p, '[data-act=pm_pay]');
    await p.waitForSelector('.pm-ko', { timeout: 20000 }); ok(true, 'paiement refusé : écran d’échec');
    await tap(p, '[data-act=pm_retrypay]'); await p.evaluate(() => FameApp.closeSheet());

    console.log('\n# Boost');
    await p.evaluate(() => { document.querySelectorAll('.page').forEach(x => x.remove()); FameApp.A.openboost(); });
    await p.waitForSelector('.pm-vid', { timeout: 8000 });
    await tap(p, '.pm-vid'); await tap(p, '.pm-pack[data-code=boost_m]');
    ok((await p.locator('.pm-pack.on').innerText()).includes('4 500'), 'remise Plus 10 % sur le boost (5 000 → 4 500)');
    await p.screenshot({ path: SHOT + '/11-boost.png' });
    await tap(p, '[data-act=bo_go]'); await p.waitForSelector('#pmphone');
    await p.fill('#pmphone', '077123456'); await tap(p, '[data-act=pm_pay]');
    await p.waitForSelector('.pm-ok', { timeout: 20000 });
    ok(psql(`select status from fame_boosts limit 1`) === 'active', 'boost actif après paiement');
    await tap(p, '[data-act=pm_close]'); await sleep(600);
    ok((await p.locator('.pm-st.active').count()) === 1, 'boost « En cours » dans la liste');

    console.log('\n# Statistiques');
    await p.evaluate(() => { document.querySelectorAll('.page').forEach(x => x.remove()); FameApp.A.creator(); });
    await p.waitForSelector('.pm-kpis', { timeout: 8000 });
    ok((await p.locator('.pm-kpi').count()) === 8, '8 indicateurs affichés');
    ok(await p.locator('.pm-bars').count() >= 1, 'courbe des vues (Plus)');
    await p.screenshot({ path: SHOT + '/12-stats.png' });

    console.log('\n# Certification');
    await p.evaluate(() => { document.querySelectorAll('.page').forEach(x => x.remove()); FameApp.A.opencert(); });
    await p.waitForSelector('#ctname');
    await p.fill('#ctname', 'Alice Officielle'); await p.fill('#ctl1', 'https://exemple.com/alice');
    await tap(p, '[data-act=ct_submit]'); await p.waitForSelector('text=Demande en cours d’examen', { timeout: 8000 });
    ok(psql(`select status from fame_certifications`) === 'submitted', 'demande enregistrée');
    await p.screenshot({ path: SHOT + '/13-certification.png' });

    console.log('\n# Page d’administration');
    execSync(`psql -h localhost -p 54329 -U postgres -d fame_test -qc "insert into fame_users(handle,email,password_hash,display_name,role) select 'chef','chef@test.ga',password_hash,'chef','admin' from fame_users where handle='alice'"`);
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    await ctx.request.post(BASE + '/api/auth/login', { data: { email: 'chef@test.ga', password: 'motdepasse1' } });
    const ad = await ctx.newPage(); ad.errors = []; ad.on('pageerror', e => ad.errors.push(e.message));
    await ad.goto(BASE + '/admin'); await ad.waitForSelector('.kpis', { timeout: 8000 });
    ok((await ad.locator('.kpi').count()) >= 9, 'tableau de bord admin');
    await ad.screenshot({ path: SHOT + '/14-admin.png' });
    await ad.click('nav button:has-text("Certifications")'); await ad.waitForSelector('text=Alice Officielle');
    await ad.click('button:has-text("Valider")'); await ad.waitForSelector('#dlg[open]'); await ad.click('#ok');
    await sleep(800);
    ok(psql(`select status from fame_certifications`) === 'approved', 'certification validée depuis l’interface admin');
    await ad.click('nav button:has-text("Paiements")'); await ad.waitForSelector('table'); await ad.screenshot({ path: SHOT + '/15-admin-paiements.png' });
    ok(ad.errors.length === 0, 'aucune erreur JavaScript sur la page admin', ad.errors);
    const ctxU = await browser.newContext(); await ctxU.request.post(BASE + '/api/auth/login', { data: { email: 'bob@test.ga', password: 'motdepasse1' } });
    const nad = await ctxU.newPage(); await nad.goto(BASE + '/admin'); await nad.waitForSelector('#main p');
    ok((await nad.locator('#main').innerText()).includes('Accès réservé'), 'un membre ordinaire est refusé sur /admin');

    console.log('\n# Erreurs JavaScript');
    ok(A.page.errors.length === 0, 'aucune erreur console sur l’appli (compte Alice)', A.page.errors);
    ok(B.page.errors.length === 0, 'aucune erreur console sur l’appli (compte Bob)', B.page.errors);
  } catch (e) { fail++; failures.push('EXCEPTION ' + e.message); console.error(e); }
  await browser.close(); srv.kill(); s3.server.close();
  console.log(`\n${pass} réussis, ${fail} échoués`); if (fail) console.log('Échecs :', failures);
  process.exit(fail ? 1 : 0);
})();
