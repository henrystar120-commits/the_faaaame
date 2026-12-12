/*
 * TEST UNIQUEMENT — mini-pilote PostgreSQL (protocole réseau v3, authentification « trust ») exposant l'API
 * Pool/Client de `pg` utilisée par Fame. Sert quand `npm install pg` est impossible (environnement sans réseau).
 * En production, c'est le vrai paquet `pg` (package.json) qui est utilisé.
 */
const net = require('net');
const cstr = s => Buffer.concat([Buffer.from(String(s), 'utf8'), Buffer.from([0])]);
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const i16 = n => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const msg = (t, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from(t), i32(body.length + 4), body]); };

function parseArray(txt) {
  const out = []; let i = 1, cur = '', q = false, was = false;
  for (; i < txt.length - 1; i++) {
    const ch = txt[i];
    if (q) { if (ch === '\\') cur += txt[++i]; else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') { q = true; was = true; }
    else if (ch === ',') { out.push(!was && cur === 'NULL' ? null : cur); cur = ''; was = false; }
    else cur += ch;
  }
  if (txt.length > 2) out.push(!was && cur === 'NULL' ? null : cur);
  return out;
}
function convert(oid, v) {
  if (v === null) return null;
  switch (oid) {
    case 16: return v === 't';
    case 21: case 23: case 26: return parseInt(v, 10);
    case 700: case 701: return parseFloat(v);
    case 114: case 3802: return JSON.parse(v);
    case 1082: return new Date(v + 'T00:00:00');
    case 1114: return new Date(v.replace(' ', 'T'));
    case 1184: { let s = v.replace(' ', 'T'); if (/[+-]\d\d$/.test(s)) s += ':00'; return new Date(s); }
    case 1009: case 1015: return parseArray(v);
    default: return v;
  }
}
function encParam(p) {
  if (p === null || p === undefined) return null;
  if (p instanceof Date) return p.toISOString();
  if (Array.isArray(p)) return '{' + p.map(x => '"' + String(x).replace(/(["\\])/g, '\\$1') + '"').join(',') + '}';
  if (typeof p === 'object') return JSON.stringify(p);
  return String(p);
}

class Client {
  constructor(cfg) { this.cfg = cfg; this.buf = Buffer.alloc(0); this.q = Promise.resolve(); this.waiter = null; }
  connect() {
    const u = new URL(this.cfg.connectionString);
    return new Promise((resolve, reject) => {
      this.sock = net.connect({ host: u.hostname || 'localhost', port: Number(u.port) || 5432 });
      this.sock.on('data', d => { this.buf = Buffer.concat([this.buf, d]); this.pump(); });
      this.sock.on('error', e => { if (this.waiter) this.waiter.reject(e); else reject(e); });
      this.sock.on('close', () => { if (this.waiter) this.waiter.reject(new Error('connexion fermée')); });
      this.sock.on('connect', () => {
        const body = Buffer.concat([i32(196608), cstr('user'), cstr(decodeURIComponent(u.username || 'postgres')), cstr('database'), cstr(u.pathname.slice(1) || 'postgres'), Buffer.from([0])]);
        this.sock.write(Buffer.concat([i32(body.length + 4), body]));
        this.waiter = { onReady: () => { this.waiter = null; resolve(); }, reject, state: null };
      });
    });
  }
  pump() {
    for (;;) {
      if (this.buf.length < 5) return;
      const len = this.buf.readInt32BE(1);
      if (this.buf.length < len + 1) return;
      const type = String.fromCharCode(this.buf[0]); const body = this.buf.subarray(5, len + 1);
      this.buf = this.buf.subarray(len + 1);
      this.onMsg(type, body);
    }
  }
  onMsg(type, b) {
    const w = this.waiter; if (!w) return;
    if (type === 'R') { if (b.readInt32BE(0) !== 0) w.reject(new Error('Auth PostgreSQL non supportée par le mini-pilote de test (utiliser trust)')); }
    else if (type === 'T') { const n = b.readInt16BE(0); let o = 2; w.fields = []; for (let i = 0; i < n; i++) { const e = b.indexOf(0, o); const name = b.toString('utf8', o, e); o = e + 1; const oid = b.readInt32BE(o + 6); o += 18; w.fields.push({ name, oid }); } }
    else if (type === 'D') { const n = b.readInt16BE(0); let o = 2; const row = {}; for (let i = 0; i < n; i++) { const l = b.readInt32BE(o); o += 4; let v = null; if (l >= 0) { v = b.toString('utf8', o, o + l); o += l; } const f = w.fields[i]; row[f.name] = convert(f.oid, v); } w.rows.push(row); }
    else if (type === 'C') { const tag = b.toString('utf8', 0, b.length - 1); w.rowCount = parseInt(tag.split(' ').pop(), 10) || 0; w.command = tag.split(' ')[0]; }
    else if (type === 'E') { const f = {}; let o = 0; while (b[o]) { const k = String.fromCharCode(b[o]); const e = b.indexOf(0, o + 1); f[k] = b.toString('utf8', o + 1, e); o = e + 1; } w.err = Object.assign(new Error(f.M), { code: f.C, detail: f.D }); }
    else if (type === 'Z') { const done = w.err ? () => w.reject(w.err) : (w.onReady ? w.onReady : () => w.resolve({ rows: w.rows, rowCount: w.rowCount ?? w.rows.length, command: w.command })); done(); }
  }
  query(text, params) {
    const run = () => new Promise((resolve, reject) => {
      this.waiter = { resolve: r => { this.waiter = null; resolve(r); }, reject: e => { this.waiter = null; reject(e); }, rows: [], fields: [] };
      if (params && params.length) {
        this.sock.write(Buffer.concat([
          msg('P', cstr(''), cstr(text), i16(0)),
          msg('B', cstr(''), cstr(''), i16(0), i16(params.length), ...params.map(p => { const v = encParam(p); return v === null ? i32(-1) : Buffer.concat([i32(Buffer.byteLength(v)), Buffer.from(v)]); }), i16(0)),
          msg('D', Buffer.from('P'), cstr('')), msg('E', cstr(''), i32(0)), msg('S')]));
      } else this.sock.write(msg('Q', cstr(text)));
    });
    this.q = this.q.then(run, run); return this.q;
  }
  release() { if (this.pool) this.pool._release(this); }
  end() { this.sock && this.sock.end(); }
}
class Pool {
  constructor(cfg) { this.cfg = cfg; this.idle = []; this.all = 0; this.max = cfg.max || 5; this.wait = []; }
  async connect() {
    if (this.idle.length) return this.idle.pop();
    if (this.all < this.max) { this.all++; const c = new Client(this.cfg); c.pool = this; try { await c.connect(); } catch (e) { this.all--; throw e; } return c; }
    return new Promise(r => this.wait.push(r));
  }
  _release(c) { const w = this.wait.shift(); if (w) w(c); else this.idle.push(c); }
  async query(t, p) { const c = await this.connect(); try { return await c.query(t, p); } finally { c.release(); } }
  async end() { this.idle.forEach(c => c.end()); }
}
module.exports = { Pool, Client };
