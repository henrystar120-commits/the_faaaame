/*
 * Serveur de développement local qui imite Vercel : fichiers statiques + fonctions /api/*.
 *   DATABASE_URL=postgres://... DATABASE_SSL=false node serveur/dev-server.js   (port 3000, PORT=...)
 * Les réécritures de vercel.json (/, /app, /admin, /api/payments/webhook) sont reproduites.
 */
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8' };
// Reproduit les en-têtes de sécurité de vercel.json (dont la CSP) pour tester le site comme en production.
const VJ = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const SEC = (VJ.headers.find(h => h.source === '/(.*)') || { headers: [] }).headers;
const CSP_EXTRA = process.env.CSP_EXTRA || '';
const REWRITES = { '/': '/auth.html', '/app': '/index.html', '/admin': '/admin.html' };

function handler(file) {
  return require(file);
}
async function serveApi(req, res, u) {
  let name = u.pathname.replace(/^\/api\//, '');
  if (name === 'payments/webhook') { name = 'billing'; u.searchParams.set('hook', '1'); }
  const file = path.join(root, 'api', name + '.js');
  if (!file.startsWith(path.join(root, 'api')) || name.startsWith('_lib') || !fs.existsSync(file)) { res.statusCode = 404; return res.end('{"error":"Route inconnue"}'); }
  const mod = handler(file);
  req.query = Object.fromEntries(u.searchParams);
  req.url = u.pathname + u.search;
  if (!(mod.config && mod.config.api && mod.config.api.bodyParser === false) && ['POST', 'PUT', 'PATCH'].includes(req.method)) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    try { req.body = raw ? JSON.parse(raw) : {}; } catch (e) { req.body = {}; }
  }
  await mod(req, res);
}
http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname.startsWith('/api/')) return await serveApi(req, res, u);
    let p = REWRITES[u.pathname] || u.pathname;
    if (!path.extname(p)) p += '.html';
    const file = path.join(root, p);
    if (!file.startsWith(root) || /\/(\.env|api\/|serveur\/|tests\/)/.test(p) || !fs.existsSync(file)) { res.statusCode = 404; return res.end('Introuvable'); }
    for (const h of SEC) res.setHeader(h.key, h.key === 'Content-Security-Policy' && CSP_EXTRA ? h.value.replace(/connect-src 'self'/, "connect-src 'self' " + CSP_EXTRA).replace(/media-src 'self'/, "media-src 'self' " + CSP_EXTRA) : h.value);
    res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch (e) { console.error(e); res.statusCode = 500; res.end('Erreur serveur'); }
}).listen(process.env.PORT || 3000, () => console.log('Fame dev sur http://localhost:' + (process.env.PORT || 3000)));
