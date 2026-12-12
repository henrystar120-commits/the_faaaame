/*
 * /api/media : envoi direct des vidéos vers le stockage objet (S3 compatible) par URL présignée.
 *   POST {action:'sign', kind:'video'|'poster', contentType, bytes}  → {key, mode:'put'|'post', url, fields?}
 *   POST {action:'confirm', key, durationS?}                         → vérifie l'objet (HEAD) et le marque prêt
 *   POST {action:'delete', key}
 *   GET  ?type=status → {configured}
 * Sans stockage configuré, répond 503 + fallback:'inline' (le client retombe sur l'envoi intégré ≤ 2,2 Mo).
 */
const crypto = require('crypto');
const db = require('./_lib/db');
const { send, readJson, query } = require('./_lib/http');
const { requireUser } = require('./_lib/session');
const { ensureSchema } = require('./_lib/schema');
const { loadEntitlements } = require('./_lib/entitlements');
const s3 = require('./_lib/s3');

const TYPES = { video: { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' }, poster: { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } };

module.exports = async (req, res) => {
  try {
    await ensureSchema();
    const q = query(req);
    if (req.method === 'GET' && q.type === 'status') return send(res, 200, { ok: true, configured: s3.isConfigured() });
    if (req.method !== 'POST') return send(res, 405, { error: 'Méthode non autorisée.' });
    const user = await requireUser(req, res);
    if (!user) return;
    const b = await readJson(req), action = String(b.action || '');
    if (!s3.isConfigured()) return send(res, 503, { error: 'Le stockage vidéo n’est pas configuré sur ce serveur.', fallback: 'inline' });

    if (action === 'sign') {
      const kind = b.kind === 'poster' ? 'poster' : 'video';
      const ct = String(b.contentType || '').split(';')[0].toLowerCase();
      const ext = TYPES[kind][ct];
      const bytes = Math.floor(Number(b.bytes));
      if (!ext) return send(res, 400, { error: kind === 'video' ? 'Format vidéo accepté : MP4, WebM ou MOV.' : 'Image de couverture : JPEG, PNG ou WebP.' });
      if (!(bytes > 0)) return send(res, 400, { error: 'Taille invalide.' });
      const { ent } = await loadEntitlements(db, user.id);
      const maxBytes = (kind === 'video' ? ent.max_upload_mb : 5) * 1048576;
      if (bytes > maxBytes) return send(res, 413, { error: `Fichier trop lourd : ${kind === 'video' ? ent.max_upload_mb : 5} Mo maximum avec ta formule.`, upgrade: kind === 'video' });
      const used = (await db.query(`SELECT COALESCE(sum(bytes),0)::float8 AS b FROM fame_media WHERE owner_id=$1 AND status='ready'`, [user.id])).rows[0].b;
      if (used + bytes > ent.storage_mb * 1048576) return send(res, 403, { error: 'Ton espace de stockage est plein. Supprime des vidéos ou passe à une formule supérieure.', upgrade: true });
      const key = `u/${user.id}/${kind}/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
      await db.query(`INSERT INTO fame_media(owner_id,kind,storage_key,content_type,bytes) VALUES($1,$2,$3,$4,$5)`, [user.id, kind, key, ct, bytes]);
      if (process.env.S3_UPLOAD_MODE === 'post') {
        const p = s3.presignPost(key, ct, maxBytes);
        return send(res, 200, { ok: true, mode: 'post', key, url: p.url, fields: p.fields });
      }
      return send(res, 200, { ok: true, mode: 'put', key, url: s3.presign('PUT', key, 900), headers: { 'Content-Type': ct } });
    }

    if (action === 'confirm') {
      const key = String(b.key || '');
      const m = (await db.query(`SELECT * FROM fame_media WHERE storage_key=$1 AND owner_id=$2`, [key, user.id])).rows[0];
      if (!m) return send(res, 404, { error: 'Fichier inconnu.' });
      if (m.status === 'ready') return send(res, 200, { ok: true, key });
      const info = await s3.head(key);
      if (!info) return send(res, 400, { error: 'Le fichier n’est pas arrivé sur le stockage. Réessaie l’envoi.' });
      const { ent } = await loadEntitlements(db, user.id);
      const max = (m.kind === 'video' ? ent.max_upload_mb : 5) * 1048576;
      if (info.bytes <= 0 || info.bytes > max) {
        await s3.remove(key).catch(() => {});
        await db.query(`UPDATE fame_media SET status='deleted' WHERE id=$1`, [m.id]);
        return send(res, 413, { error: 'Fichier trop lourd pour ta formule.' });
      }
      if (info.contentType && info.contentType.split(';')[0].toLowerCase() !== m.content_type) {
        await s3.remove(key).catch(() => {});
        await db.query(`UPDATE fame_media SET status='deleted' WHERE id=$1`, [m.id]);
        return send(res, 400, { error: 'Type de fichier inattendu.' });
      }
      const dur = Math.min(3600, Math.max(0, Math.round(Number(b.durationS) || 0))) || null;
      await db.query(`UPDATE fame_media SET status='ready',bytes=$2,duration_s=$3,ready_at=now() WHERE id=$1`, [m.id, info.bytes, dur]);
      return send(res, 200, { ok: true, key, bytes: info.bytes });
    }

    if (action === 'delete') {
      const m = (await db.query(`UPDATE fame_media SET status='deleted' WHERE storage_key=$1 AND owner_id=$2 AND status<>'deleted' RETURNING storage_key`, [String(b.key || ''), user.id])).rows[0];
      if (m) await s3.remove(m.storage_key).catch(e => console.error('FAME media delete:', e.message));
      return send(res, 200, { ok: true, deleted: !!m });
    }
    return send(res, 400, { error: 'Action inconnue.' });
  } catch (e) {
    if (e.status) return send(res, e.status, { error: e.message });
    console.error('FAME media:', e.message);
    return send(res, 500, { error: 'Le service média est momentanément indisponible.' });
  }
};
