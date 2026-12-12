/* TEST UNIQUEMENT : faux stockage S3 en mémoire. Vérifie la signature V4 présignée avant d'accepter PUT/GET/HEAD/DELETE. */
const http = require('http');
const s3 = require('../api/_lib/s3');
const store = new Map();
function start(port) {
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', '*'); res.setHeader('Access-Control-Allow-Methods', '*'); res.setHeader('Access-Control-Expose-Headers', '*');
    if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
    const u = new URL(req.url, 'http://x');
    const key = decodeURIComponent(u.pathname.split('/').slice(2).join('/'));
    const given = u.searchParams.get('X-Amz-Signature');
    const copy = new URL(u); copy.searchParams.delete('X-Amz-Signature');
    const stamp = u.searchParams.get('X-Amz-Date');
    const d = new Date(Date.UTC(+stamp.slice(0, 4), +stamp.slice(4, 6) - 1, +stamp.slice(6, 8), +stamp.slice(9, 11), +stamp.slice(11, 13), +stamp.slice(13, 15)));
    const expected = s3.presign(req.method, key, Number(u.searchParams.get('X-Amz-Expires')), { now: d }).match(/X-Amz-Signature=(\w+)/)[1];
    if (given !== expected) { res.statusCode = 403; return res.end('SignatureDoesNotMatch'); }
    if (Date.now() > d.getTime() + Number(u.searchParams.get('X-Amz-Expires')) * 1000) { res.statusCode = 403; return res.end('Expired'); }
    res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', '*'); res.setHeader('Access-Control-Allow-Methods', '*');
    if (req.method === 'PUT') { const ch = []; req.on('data', c => ch.push(c)); req.on('end', () => { store.set(key, { body: Buffer.concat(ch), type: req.headers['content-type'] || '' }); res.end(); }); return; }
    const o = store.get(key);
    if (req.method === 'DELETE') { store.delete(key); res.statusCode = 204; return res.end(); }
    if (!o) { res.statusCode = 404; return res.end(); }
    res.setHeader('Content-Type', o.type); res.setHeader('Content-Length', o.body.length);
    res.end(req.method === 'HEAD' ? undefined : o.body);
  });
  return new Promise(r => server.listen(port, () => r({ server, store })));
}
module.exports = { start };
