const { handleUpload } = require('@vercel/blob/client');
const db = require('../_lib/db');
const { send, readCookie, tokenHash } = require('../_lib/http');

async function auth(req) {
  const token = readCookie(req, 'fame_session');
  if (!token) return null;
  const r = await db.query(`SELECT u.id FROM fame_sessions s
    JOIN fame_users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at>now() AND u.status='active' AND u.deleted_at IS NULL LIMIT 1`,
    [tokenHash(token)]);
  return r.rows[0] || null;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return send(res, 405, { error: 'Méthode non autorisée.' });
  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN) return send(res, 503, { error: 'Stockage vidéo non configuré : ajoute BLOB_READ_WRITE_TOKEN dans Vercel.' });
    const body = req.body || {};
    const response = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname, clientPayload, multipart) => {
        const user = await auth(req);
        if (!user) throw new Error('Connecte-toi pour envoyer une vidéo.');
        const cleanPath=String(pathname||'');
        if (!cleanPath.startsWith(`fame/${user.id}/`) || cleanPath.includes('..') || cleanPath.split('/').some(part=>!part)) throw new Error('Chemin de stockage invalide.');
        return {
          allowedContentTypes: ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v'],
          maximumSizeInBytes: 100 * 1024 * 1024,
          addRandomSuffix: true,
          callbackUrl: `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || 'fame-gold.vercel.app'}/api/media/upload`,
          tokenPayload: JSON.stringify({ userId: user.id })
        };
      },
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        const payload = JSON.parse(tokenPayload || '{}');
        if (!payload.userId || !blob.url.startsWith('https://') ||
            !(new URL(blob.url).hostname.endsWith('.blob.vercel-storage.com') || new URL(blob.url).hostname === 'blob.vercel-storage.com') ||
            !String(blob.pathname||'').startsWith(`fame/${payload.userId}/`)) throw new Error('Validation de la vidéo impossible.');
      }
    });
    return send(res, 200, response);
  } catch (e) {
    console.error('FAME media upload:', e && (e.stack || e.message) || e);
    const message = e && e.message ? e.message : 'Envoi vidéo impossible.';
    const status = /connexion|session/i.test(message) ? 401 : (/BLOB_READ_WRITE_TOKEN|stockage.*configur/i.test(message) ? 503 : 400);
    return send(res, status, { error: message, stage: 'client-token' });
  }
};

// Keep Vercel's default JSON body parser enabled: handleUpload needs req.body.
