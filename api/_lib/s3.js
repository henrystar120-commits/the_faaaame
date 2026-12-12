/*
 * Stockage objet compatible S3 (AWS S3, Cloudflare R2, Scaleway, Wasabi, MinIO...) sans dépendance :
 * URL présignées AWS Signature V4 calculées avec le module crypto de Node.
 *
 * Variables d'environnement :
 *   S3_ENDPOINT          ex. https://s3.eu-west-3.amazonaws.com  ou  https://<compte>.r2.cloudflarestorage.com
 *   S3_REGION            ex. eu-west-3 (R2 : auto)
 *   S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
 *   S3_PATH_STYLE        "true" (défaut) : endpoint/bucket/clé ; "false" : bucket.endpoint/clé
 *   S3_PUBLIC_BASE_URL   (facultatif) CDN public : si défini, la lecture n'est pas signée
 */
const crypto = require('crypto');

const cfg = () => ({
  endpoint: (process.env.S3_ENDPOINT || '').replace(/\/+$/, ''),
  region: process.env.S3_REGION || 'auto',
  bucket: process.env.S3_BUCKET || '',
  key: process.env.S3_ACCESS_KEY_ID || '',
  secret: process.env.S3_SECRET_ACCESS_KEY || '',
  pathStyle: process.env.S3_PATH_STYLE !== 'false',
  publicBase: (process.env.S3_PUBLIC_BASE_URL || '').replace(/\/+$/, '')
});
const isConfigured = () => { const c = cfg(); return !!(c.endpoint && c.bucket && c.key && c.secret); };

const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const sha256 = d => crypto.createHash('sha256').update(d).digest('hex');
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = p => p.split('/').map(enc).join('/');

function target(c, key) {
  const u = new URL(c.endpoint);
  if (c.pathStyle) return { host: u.host, protocol: u.protocol, path: '/' + enc(c.bucket) + '/' + encPath(key) };
  return { host: c.bucket + '.' + u.host, protocol: u.protocol, path: '/' + encPath(key) };
}
function signingKey(secret, date, region) {
  return hmac(hmac(hmac(hmac('AWS4' + secret, date), region), 's3'), 'aws4_request');
}
const amzDate = d => d.toISOString().replace(/[:-]|\.\d{3}/g, '');

/** URL présignée (méthode GET, PUT, HEAD ou DELETE). Paramètres `now` et `config` : surtout pour les tests. */
function presign(method, key, expires = 3600, opts = {}) {
  const c = opts.config || cfg();
  const now = opts.now || new Date();
  const t = target(c, key);
  const stamp = amzDate(now), date = stamp.slice(0, 8);
  const scope = `${date}/${c.region}/s3/aws4_request`;
  const q = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${c.key}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host'
  };
  const canonQuery = Object.keys(q).sort().map(k => `${enc(k)}=${enc(q[k])}`).join('&');
  const canonical = [method, t.path, canonQuery, `host:${t.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const sts = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonical)].join('\n');
  const sig = crypto.createHmac('sha256', signingKey(c.secret, date, c.region)).update(sts).digest('hex');
  return `${t.protocol}//${t.host}${t.path}?${canonQuery}&X-Amz-Signature=${sig}`;
}

/** Formulaire POST présigné (applique content-length-range et Content-Type côté stockage : AWS, Scaleway, MinIO... pas R2). */
function presignPost(key, contentType, maxBytes, expires = 900, opts = {}) {
  const c = opts.config || cfg();
  const now = opts.now || new Date();
  const t = target(c, key);
  const stamp = amzDate(now), date = stamp.slice(0, 8);
  const cred = `${c.key}/${date}/${c.region}/s3/aws4_request`;
  const policy = {
    expiration: new Date(now.getTime() + expires * 1000).toISOString(),
    conditions: [
      { bucket: c.bucket }, { key }, { 'Content-Type': contentType },
      ['content-length-range', 1, maxBytes],
      { 'x-amz-algorithm': 'AWS4-HMAC-SHA256' }, { 'x-amz-credential': cred }, { 'x-amz-date': stamp }
    ]
  };
  const b64 = Buffer.from(JSON.stringify(policy)).toString('base64');
  const sig = crypto.createHmac('sha256', signingKey(c.secret, date, c.region)).update(b64).digest('hex');
  const url = c.pathStyle ? `${t.protocol}//${t.host}/${enc(c.bucket)}` : `${t.protocol}//${t.host}/`;
  return {
    url,
    fields: { key, 'Content-Type': contentType, 'x-amz-algorithm': 'AWS4-HMAC-SHA256', 'x-amz-credential': cred, 'x-amz-date': stamp, policy: b64, 'x-amz-signature': sig }
  };
}

/** URL de lecture : CDN public si configuré, sinon URL présignée. */
function readUrl(key, expires = 6 * 3600) {
  if (!key) return null;
  const c = cfg();
  if (c.publicBase) return `${c.publicBase}/${encPath(key)}`;
  if (!isConfigured()) return null;
  return presign('GET', key, expires);
}
async function head(key) {
  const r = await fetch(presign('HEAD', key, 120), { method: 'HEAD' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('Stockage : HEAD ' + r.status);
  return { bytes: Number(r.headers.get('content-length') || 0), contentType: r.headers.get('content-type') || '' };
}
async function remove(key) {
  const r = await fetch(presign('DELETE', key, 120), { method: 'DELETE' });
  if (!r.ok && r.status !== 404) throw new Error('Stockage : DELETE ' + r.status);
}
module.exports = { isConfigured, presign, presignPost, readUrl, head, remove, cfg };
