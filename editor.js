/*
 * Éditeur vidéo Fame (100 % dans le navigateur, aucun serveur) :
 * découpage, vitesse, volume, filtres, textes temporisés, format 9:16 / 1:1 / 16:9, filigrane selon la formule.
 * Le rendu passe par un <canvas> (aperçu = export) enregistré avec MediaRecorder : l'export dure donc la durée de la vidéo montée.
 */
(() => {
'use strict';
const F = window.FameApp;
if (!F) return;
const { $, $$, esc, I, toast, openPage, back } = F;

const FILTERS = {
  normal: { name: 'Normal', b: 1, c: 1, s: 1 },
  eclat: { name: 'Éclat', b: 1.08, c: 1.1, s: 1.25 },
  nb: { name: 'Noir & blanc', b: 1, c: 1.15, s: 0 },
  chaud: { name: 'Chaud', b: 1.04, c: 1.05, s: 1.1, tint: '#ff8a00', ta: .13 },
  froid: { name: 'Froid', b: 1, c: 1.05, s: 1.05, tint: '#2a6bff', ta: .14 },
  vintage: { name: 'Vintage', b: 1.05, c: .9, s: .8, tint: '#a0703c', ta: .2 }
};
const BASIC = ['normal', 'eclat', 'nb'];
const ASPECTS = { '9:16': [9, 16], '1:1': [1, 1], '16:9': [16, 9] };
const COLORS = ['#ffffff', '#ffe066', '#ff5d7a', '#4cc9f0', '#111111'];
const SUPPORTS_FILTER = (() => { try { return typeof document.createElement('canvas').getContext('2d').filter === 'string'; } catch (e) { return false; } })();
const fmtT = s => { s = Math.max(0, s); return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') + '.' + Math.floor((s % 1) * 10); };

function pickMime() {
  const list = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return list.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}

/* ---------- dessin d'une image (même code pour l'aperçu et l'export) ---------- */
function drawFrame(E, ctx, W, H, tOut) {
  const v = E.vid;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  if (v.videoWidth) {
    const k = E.fit === 'cover' ? Math.max(W / v.videoWidth, H / v.videoHeight) : Math.min(W / v.videoWidth, H / v.videoHeight);
    const dw = v.videoWidth * k, dh = v.videoHeight * k, dx = (W - dw) / 2, dy = (H - dh) / 2;
    const f = E.filter;
    if (SUPPORTS_FILTER) { ctx.filter = `brightness(${f.b}) contrast(${f.c}) saturate(${f.s})`; ctx.drawImage(v, dx, dy, dw, dh); ctx.filter = 'none'; }
    else {
      ctx.drawImage(v, dx, dy, dw, dh);
      if (f.b !== 1 || f.c !== 1 || f.s !== 1) {
        const im = ctx.getImageData(0, 0, W, H), d = im.data;
        for (let i = 0; i < d.length; i += 4) {
          let r = d[i] * f.b, g = d[i + 1] * f.b, b = d[i + 2] * f.b;
          const l = .299 * r + .587 * g + .114 * b;
          r = l + (r - l) * f.s; g = l + (g - l) * f.s; b = l + (b - l) * f.s;
          d[i] = (r - 128) * f.c + 128; d[i + 1] = (g - 128) * f.c + 128; d[i + 2] = (b - 128) * f.c + 128;
        }
        ctx.putImageData(im, 0, 0);
      }
    }
    if (f.tint) { ctx.globalAlpha = f.ta; ctx.fillStyle = f.tint; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
  }
  for (const t of E.texts) {
    if (!t.text.trim() || tOut < t.from || tOut > t.to) continue;
    const px = Math.round(H * t.size / 100);
    ctx.font = `800 ${px}px -apple-system,"SF Pro Text",Inter,system-ui,sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,.65)'; ctx.shadowBlur = px * .25; ctx.shadowOffsetY = px * .06;
    ctx.fillStyle = t.color;
    const maxW = W * .9; let line = t.text.trim();
    while (ctx.measureText(line).width > maxW && line.length > 3) line = line.slice(0, -1);
    ctx.fillText(line, W / 2, H * t.y / 100);
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  }
  if (E.ent.watermark) {
    const px = Math.round(H * .035);
    ctx.font = `italic 800 ${px}px system-ui,sans-serif`; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
    ctx.globalAlpha = .8; ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = px * .3;
    ctx.fillText('Fame ★', W - px, H - px); ctx.globalAlpha = 1; ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
  }
}
const outSize = E => { const [a, b] = ASPECTS[E.aspect], S = E.quality; return a === b ? [S, S] : a < b ? [S, Math.round(S * b / a / 2) * 2] : [Math.round(S * a / b / 2) * 2, S]; };

/* ---------- ouverture ---------- */
async function open(D, next) {
  if (D.mode !== 'file' || !D.blob) { next(); return; }
  let ent = (window.FamePremium && FamePremium.ent()) || {};
  try { if (window.FamePremium) { await FamePremium.load(); ent = FamePremium.ent(); } } catch (e) { /* hors ligne : droits gratuits par défaut */ }
  ent = Object.assign({ max_video_seconds: 60, export_max_height: 720, watermark: true, editor_text_overlays: 2, editor_filters: 'basic' }, ent);

  const vid = document.createElement('video');
  vid.playsInline = true; vid.preload = 'auto'; vid.src = D.url; vid.crossOrigin = 'anonymous';
  const ok = await new Promise(res => { vid.onloadedmetadata = () => res(true); vid.onerror = () => res(false); });
  if (!ok || !isFinite(vid.duration)) { toast('Cette vidéo ne peut pas être modifiée ici : tu peux la publier telle quelle.'); next(); return; }
  const dur = vid.duration;
  const E = { vid, dur, ent, start: 0, end: dur, speed: 1, vol: 1, fit: 'cover', aspect: '9:16', quality: 720, filterKey: 'normal', filter: { ...FILTERS.normal }, texts: [], tab: 'trim', playing: false, alive: true, edited: false };
  const outLen = () => (E.end - E.start) / E.speed;
  const maxSrc = () => ent.max_video_seconds * E.speed;
  if (outLen() > ent.max_video_seconds) E.end = Math.min(dur, E.start + maxSrc());

  const pg = openPage(() => '', 'Modifier la vidéo', { static: 1 });
  const body = $('.body', pg); body.style.overflow = 'hidden';
  body.innerHTML = `<div class="ed-wrap"><div class="ed-stage" id="edst"><canvas id="edcv"></canvas><button class="ed-play" id="edplay" aria-label="Lecture"><span>${I('play', 28)}</span></button></div>
   <div style="text-align:center;font-size:13px;color:var(--mu);margin-top:6px" id="edinfo"></div>
   <div class="ed-tabs" role="tablist">${[['trim', 'Découper'], ['filter', 'Filtres'], ['text', 'Texte'], ['sound', 'Son & vitesse'], ['format', 'Format']].map(([k, l]) => `<button role="tab" data-tab="${k}" class="${k === 'trim' ? 'on' : ''}">${l}</button>`).join('')}</div>
   <div class="ed-panel" id="edpanel"></div></div>`;
  pg.insertAdjacentHTML('beforeend', `<div class="ed-foot"><button class="btn s" id="edskip" style="flex:0 0 auto">Passer</button><button class="btn full" id="edexp">Terminer</button></div>`);
  const cv = $('#edcv', pg), cx = cv.getContext('2d', { willReadFrequently: !SUPPORTS_FILTER });
  const stage = $('#edst', pg);

  function sizePreview() { const [W, H] = outSize({ ...E, quality: 360 }); cv.width = W; cv.height = H; stage.style.aspectRatio = W + '/' + H; }
  sizePreview();

  /* audio (créé au premier clic, nécessaire à l'export) */
  let AC = null, gain = null, dest = null;
  function audioGraph() {
    if (AC) return;
    const Ctor = window.AudioContext || window.webkitAudioContext; if (!Ctor) return;
    try { AC = new Ctor(); const src = AC.createMediaElementSource(vid); gain = AC.createGain(); dest = AC.createMediaStreamDestination(); src.connect(gain); gain.connect(dest); gain.connect(AC.destination); gain.gain.value = E.vol; } catch (e) { AC = null; }
  }
  const setVol = () => { vid.muted = false; if (gain) gain.gain.value = E.vol; else vid.volume = Math.min(1, E.vol); };

  /* boucle d'aperçu */
  let raf = 0;
  function loop() {
    if (!E.alive) return;
    if (E.playing && (vid.currentTime >= E.end - .03 || vid.ended)) { vid.currentTime = E.start; if (vid.paused) vid.play().catch(() => {}); }
    const tOut = (vid.currentTime - E.start) / E.speed;
    drawFrame(E, cx, cv.width, cv.height, Math.max(0, tOut));
    const info = $('#edinfo', pg);
    if (info) info.textContent = `Durée finale ${outLen().toFixed(1)} s${outLen() > ent.max_video_seconds + .05 ? ` — trop long (max ${ent.max_video_seconds} s)` : ''}`;
    raf = requestAnimationFrame(loop);
  }
  const setPlay = on => { E.playing = on; if (on) { audioGraph(); if (AC && AC.state === 'suspended') AC.resume(); setVol(); if (vid.currentTime < E.start || vid.currentTime >= E.end) vid.currentTime = E.start; vid.playbackRate = E.speed; vid.play().catch(() => {}); } else vid.pause(); $('#edplay', pg).style.display = on ? 'none' : 'grid'; };
  $('#edplay', pg).onclick = () => setPlay(true);
  cv.onclick = () => setPlay(!E.playing);
  vid.currentTime = 0; raf = requestAnimationFrame(loop);
  pg.__onclose = () => { E.alive = false; cancelAnimationFrame(raf); vid.pause(); if (AC) AC.close().catch(() => {}); };

  /* ---------- panneaux ---------- */
  const slider = (id, label, min, max, step, val, fmtv) => `<label><b><span>${label}</span><span id="${id}v">${fmtv ? fmtv(val) : val}</span></b><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}"></label>`;
  const panels = {
    trim: () => `${slider('edstart', 'Début', 0, dur.toFixed(1), .1, E.start.toFixed(1), fmtT)}${slider('edend', 'Fin', 0, dur.toFixed(1), .1, E.end.toFixed(1), fmtT)}<p class="gf" style="padding:0">Ta formule permet ${ent.max_video_seconds} s de vidéo finale.</p>`,
    filter: () => `<div class="ed-row">${Object.entries(FILTERS).map(([k, f]) => { const lock = ent.editor_filters !== 'all' && !BASIC.includes(k); return `<button class="pill ${E.filterKey === k ? 'on' : ''} ${lock ? 'ed-lock' : ''}" data-filter="${k}">${f.name}</button>`; }).join('')}</div>
      ${ent.editor_filters === 'all' ? `${slider('edb', 'Luminosité', .5, 1.5, .01, E.filter.b, v => Math.round(v * 100) + ' %')}${slider('edc', 'Contraste', .5, 1.5, .01, E.filter.c, v => Math.round(v * 100) + ' %')}${slider('eds', 'Saturation', 0, 2, .01, E.filter.s, v => Math.round(v * 100) + ' %')}` : '<p class="gf" style="padding:0">Les réglages fins (luminosité, contraste, saturation) et tous les filtres arrivent avec Fame Plus.</p>'}`,
    text: () => `${E.texts.map((t, i) => `<div class="ed-txt" data-i="${i}"><div class="r"><input class="in" data-k="text" maxlength="40" placeholder="Ton texte" value="${esc(t.text)}"><button class="btn s sm" data-del="${i}" aria-label="Supprimer">${I('trash', 16)}</button></div>
        <div class="ed-row" style="margin:0">${COLORS.map(c => `<button class="pill" data-color="${c}" style="width:34px;height:34px;padding:0;background:${c};${t.color === c ? 'outline:3px solid #fff' : ''}" aria-label="Couleur ${c}"></button>`).join('')}</div>
        <label style="margin:0"><b><span>Taille</span></b><input type="range" data-k="size" min="3" max="14" step=".5" value="${t.size}"></label>
        <label style="margin:0"><b><span>Position verticale</span></b><input type="range" data-k="y" min="8" max="92" step="1" value="${t.y}"></label>
        <label style="margin:0"><b><span>Apparaît de</span><span>${t.from.toFixed(1)} s à ${Math.min(t.to, outLen()).toFixed(1)} s</span></b><input type="range" data-k="from" min="0" max="${outLen().toFixed(1)}" step=".1" value="${t.from}"><input type="range" data-k="to" min="0" max="${outLen().toFixed(1)}" step=".1" value="${Math.min(t.to, outLen())}"></label></div>`).join('')}
      <button class="btn s full" id="edaddtxt" ${E.texts.length >= ent.editor_text_overlays ? 'disabled' : ''}>${I('plus', 18)} Ajouter un texte (${E.texts.length}/${ent.editor_text_overlays})</button>${E.texts.length >= ent.editor_text_overlays ? '<p class="gf" style="padding:8px 0 0">Plus de textes avec Fame Plus ou Créateur.</p>' : ''}`,
    sound: () => `${slider('edvol', 'Volume', 0, 1.5, .05, E.vol, v => Math.round(v * 100) + ' %')}<div class="ed-row">${[.5, 1, 1.5, 2].map(s => `<button class="pill ${E.speed === s ? 'on' : ''}" data-speed="${s}">×${String(s).replace('.', ',')}</button>`).join('')}</div><p class="gf" style="padding:0">La vitesse change la durée finale. Le son suit la vitesse.</p>`,
    format: () => `<div class="ed-row">${Object.keys(ASPECTS).map(a => `<button class="pill ${E.aspect === a ? 'on' : ''}" data-aspect="${a}">${a}</button>`).join('')}</div>
      <div class="ed-row">${[['cover', 'Remplir (recadrer)'], ['contain', 'Tout afficher (bandes noires)']].map(([k, l]) => `<button class="pill ${E.fit === k ? 'on' : ''}" data-fit="${k}">${l}</button>`).join('')}</div>
      <div class="ed-row">${[720, 1080].map(q => `<button class="pill ${E.quality === q ? 'on' : ''} ${q > ent.export_max_height ? 'ed-lock' : ''}" data-quality="${q}">${q}p</button>`).join('')}</div>
      ${ent.watermark ? '<p class="gf" style="padding:0">Les vidéos montées avec la formule gratuite portent un petit filigrane « Fame ★ ». Il disparaît avec Fame Plus.</p>' : ''}`
  };
  const panel = $('#edpanel', pg);
  const draw = () => { panel.innerHTML = panels[E.tab](); };
  draw();
  const upsell = msg => { if (window.FamePremium) FamePremium.promptUpgrade(msg); else toast(msg); };
  const seek = t => { vid.currentTime = Math.min(Math.max(0, t), dur); };

  pg.addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.tab) { E.tab = t.dataset.tab; $$('.ed-tabs button', pg).forEach(b => b.classList.toggle('on', b === t)); draw(); return; }
    if (t.dataset.filter) { const k = t.dataset.filter; if (ent.editor_filters !== 'all' && !BASIC.includes(k)) { upsell('Ce filtre fait partie de Fame Plus.'); return; } E.filterKey = k; E.filter = { ...FILTERS[k] }; E.edited = true; draw(); return; }
    if (t.dataset.speed) { E.speed = +t.dataset.speed; vid.playbackRate = E.speed; if (outLen() > ent.max_video_seconds) E.end = Math.min(dur, E.start + maxSrc()); draw(); return; }
    if (t.dataset.aspect) { E.aspect = t.dataset.aspect; sizePreview(); draw(); return; }
    if (t.dataset.fit) { E.fit = t.dataset.fit; draw(); return; }
    if (t.dataset.quality) { const q = +t.dataset.quality; if (q > ent.export_max_height) { upsell('L’export en 1080p fait partie de Fame Plus.'); return; } E.quality = q; draw(); return; }
    if (t.id === 'edaddtxt') { E.texts.push({ text: 'Ton texte', color: '#ffffff', size: 7, y: 80, from: 0, to: outLen() }); draw(); return; }
    if (t.dataset.del) { E.texts.splice(+t.dataset.del, 1); draw(); return; }
    if (t.dataset.color) { const i = +t.closest('.ed-txt').dataset.i; E.texts[i].color = t.dataset.color; draw(); }
  });
  pg.addEventListener('input', e => {
    const el = e.target, id = el.id, v = +el.value;
    if (id === 'edstart') { E.start = Math.min(v, E.end - 1); if (outLen() > ent.max_video_seconds) E.end = Math.min(dur, E.start + maxSrc()); setPlay(false); seek(E.start); $('#edstartv').textContent = fmtT(E.start); const en = $('#edend'); if (en) { en.value = E.end; $('#edendv').textContent = fmtT(E.end); } el.value = E.start; return; }
    if (id === 'edend') { E.end = Math.max(v, E.start + 1); if (outLen() > ent.max_video_seconds) E.start = Math.max(0, E.end - maxSrc()); setPlay(false); seek(E.end - .1); $('#edendv').textContent = fmtT(E.end); const st = $('#edstart'); if (st) { st.value = E.start; $('#edstartv').textContent = fmtT(E.start); } el.value = E.end; return; }
    if (id === 'edvol') { E.vol = v; $('#edvolv').textContent = Math.round(v * 100) + ' %'; setVol(); return; }
    if (id === 'edb' || id === 'edc' || id === 'eds') { E.filter[{ edb: 'b', edc: 'c', eds: 's' }[id]] = v; $('#' + id + 'v').textContent = Math.round(v * 100) + ' %'; return; }
    const row = el.closest('.ed-txt'); if (!row) return;
    const t = E.texts[+row.dataset.i], k = el.dataset.k;
    t[k] = k === 'text' ? el.value : v;
    if (k === 'from' && t.from > t.to) t.to = t.from; if (k === 'to' && t.to < t.from) t.from = t.to;
  });

  $('#edskip', pg).onclick = () => {
    if (dur > ent.max_video_seconds + .05) { upsell(`Ta vidéo dure ${Math.round(dur)} s : découpe-la à ${ent.max_video_seconds} s ou passe à une formule supérieure.`); return; }
    back(); next();
  };
  $('#edexp', pg).onclick = async () => {
    if (outLen() > ent.max_video_seconds + .05) { upsell(`La vidéo finale dure ${outLen().toFixed(0)} s, ta formule permet ${ent.max_video_seconds} s.`); return; }
    const untouched = E.start === 0 && Math.abs(E.end - dur) < .05 && E.speed === 1 && E.vol === 1 && E.filterKey === 'normal' && !E.texts.length && E.aspect === '9:16' && !E.edited;
    if (untouched) { back(); next(); return; }
    setPlay(false);
    const res = await exportVideo(E, pg, () => AC, () => ({ gain, dest, graph: audioGraph }));
    if (!res) return;
    D.blob = res.blob; D.url = URL.createObjectURL(res.blob); D.dur = Math.max(1, Math.round(outLen()));
    back(); next();
  };
}

/* ---------- export ---------- */
async function exportVideo(E, pg, getAC, getAudio) {
  const mime = pickMime();
  if (!mime || !HTMLCanvasElement.prototype.captureStream) { toast('Ton navigateur ne permet pas l’export dans l’éditeur. Publie la vidéo telle quelle.'); return null; }
  const [W, H] = outSize(E);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const cx = cv.getContext('2d', { willReadFrequently: !SUPPORTS_FILTER });
  getAudio().graph();
  const aud = getAudio();
  const AC = getAC();
  if (AC && AC.state === 'suspended') await AC.resume();
  const stream = cv.captureStream(30);
  if (aud.dest) aud.dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
  if (aud.gain) { try { aud.gain.disconnect(AC.destination); } catch (e) { /* déjà déconnecté */ } aud.gain.gain.value = E.vol; }
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: E.quality >= 1080 ? 6e6 : 3.5e6, audioBitsPerSecond: 128e3 });
  const chunks = []; rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const ov = window.FameUI.progress('Montage de ta vidéo…');
  let cancelled = false;
  const box = $('.bx', $('.pm-ov'));
  const cb = document.createElement('button'); cb.className = 'btn s sm'; cb.style.marginTop = '12px'; cb.textContent = 'Annuler'; cb.onclick = () => { cancelled = true; }; box.append(cb);
  const v = E.vid;
  v.pause(); v.currentTime = E.start;
  await new Promise(r => { const h = () => { v.removeEventListener('seeked', h); r(); }; v.addEventListener('seeked', h); });
  v.muted = false; v.playbackRate = E.speed;
  const total = (E.end - E.start) / E.speed;
  const done = new Promise(r => { rec.onstop = r; });
  rec.start(250);
  try { await v.play(); } catch (e) { rec.stop(); ov.close(); toast('Lecture impossible pendant le montage. Touche l’écran puis réessaie.'); return null; }
  const t0 = performance.now();
  await new Promise(resolve => {
    const step = () => {
      const tOut = (v.currentTime - E.start) / E.speed;
      drawFrame(E, cx, W, H, Math.max(0, tOut));
      ov.set(Math.min(1, tOut / total));
      if (cancelled || v.currentTime >= E.end - .04 || v.ended || (performance.now() - t0) / 1000 > total * 3 + 20) return resolve();
      requestAnimationFrame(step);
    };
    step();
  });
  v.pause(); rec.stop(); await done;
  stream.getTracks().forEach(t => t.stop());
  if (aud.gain && AC) { try { aud.gain.connect(AC.destination); } catch (e) { /* ignore */ } }
  ov.close();
  if (cancelled) return null;
  let blob = new Blob(chunks, { type: mime.split(';')[0] });
  if (window.FameWebm) blob = await FameWebm.fixWebmDuration(blob, Math.round(total * 1000));
  if (blob.size < 1000) { toast('Le montage a échoué. Réessaie ou publie la vidéo telle quelle.'); return null; }
  return { blob };
}

window.FameEditor = { open };
})();
