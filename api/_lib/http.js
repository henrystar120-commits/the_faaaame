const crypto = require('crypto');
function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}
function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) { const i=part.indexOf('='); if(i>0 && part.slice(0,i).trim()===name) return decodeURIComponent(part.slice(i+1).trim()); }
  return '';
}
function tokenHash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
function newToken() { return crypto.randomBytes(32).toString('base64url'); }
function setSessionCookie(res, token, remember) {
  const maxAge = remember ? 60*60*24*30 : 60*60*24*7;
  res.setHeader('Set-Cookie', `fame_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`);
}
function clearSessionCookie(res) { res.setHeader('Set-Cookie','fame_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'); }
function validEmail(v) { return typeof v==='string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length<=254; }
async function rawBody(req) {
  if (typeof req.rawBody === 'string') return req.rawBody;
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 1e6) throw Object.assign(new Error('Corps trop volumineux'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}
async function readJson(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const raw = typeof req.body === 'string' ? req.body : await rawBody(req);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (e) { throw Object.assign(new Error('JSON invalide'), { status: 400 }); }
}
function query(req) {
  if (req.query) return req.query;
  return Object.fromEntries(new URL(req.url, 'http://x').searchParams);
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = v => UUID_RE.test(String(v || ''));
module.exports={rawBody,readJson,query,isUuid,send,readCookie,tokenHash,newToken,setSessionCookie,clearSessionCookie,validEmail};
