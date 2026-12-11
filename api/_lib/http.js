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
module.exports={send,readCookie,tokenHash,newToken,setSessionCookie,clearSessionCookie,validEmail};
