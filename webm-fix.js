/* MediaRecorder produit des WebM sans durée : on ajoute l'élément Duration dans Info pour que lecteurs et serveurs la connaissent. */
(function (root) {
  function readVint(b, o) {
    const first = b[o]; let len = 1, mask = 0x80;
    while (len <= 8 && !(first & mask)) { len++; mask >>= 1; }
    if (len > 8) throw new Error('vint');
    let v = first & (mask - 1), unknown = (first & (mask - 1)) === mask - 1;
    for (let i = 1; i < len; i++) { v = v * 256 + b[o + i]; if (b[o + i] !== 255) unknown = false; }
    return { len, value: v, unknown };
  }
  function readId(b, o) { let len = 1, mask = 0x80; while (len <= 4 && !(b[o] & mask)) { len++; mask >>= 1; } let id = 0; for (let i = 0; i < len; i++) id = id * 256 + b[o + i]; return { len, id }; }
  function encSize(n, len) { const out = new Uint8Array(len); let v = n; for (let i = len - 1; i >= 0; i--) { out[i] = v % 256; v = Math.floor(v / 256); } out[0] |= 1 << (8 - len); return out; }
  async function fixWebmDuration(blob, durationMs) {
    try {
      if (!/webm/.test(blob.type)) return blob;
      const head = new Uint8Array(await blob.slice(0, 8192).arrayBuffer());
      let o = 0; const eh = readId(head, 0); if (eh.id !== 0x1A45DFA3) return blob;
      const es = readVint(head, eh.len); o = eh.len + es.len + es.value;
      const seg = readId(head, o); if (seg.id !== 0x18538067) return blob;
      const ss = readVint(head, o + seg.len); if (!ss.unknown) return blob; // Segment de taille connue : on ne touche à rien
      let p = o + seg.len + ss.len;
      while (p < head.length - 12) {
        const id = readId(head, p), sz = readVint(head, p + id.len);
        if (id.id === 0x1549A966) {
          const ps = p + id.len + sz.len, pe = ps + sz.value;
          let q = ps; while (q < pe) { const i2 = readId(head, q), s2 = readVint(head, q + i2.len); if (i2.id === 0x4489) return blob; q += i2.len + s2.len + s2.value; }
          const dur = new Uint8Array(11); dur.set([0x44, 0x89, 0x88]); new DataView(dur.buffer).setFloat64(3, durationMs);
          let L = sz.len; while (sz.value + 11 >= Math.pow(2, 7 * L) - 1) L++;
          return new Blob([head.slice(0, p + id.len), encSize(sz.value + 11, L), head.slice(ps, pe), dur, blob.slice(pe)], { type: blob.type });
        }
        if (sz.unknown) return blob;
        p += id.len + sz.len + sz.value;
      }
    } catch (e) { /* on garde le fichier d'origine */ }
    return blob;
  }
  root.FameWebm = { fixWebmDuration };
  if (typeof module !== 'undefined') module.exports = root.FameWebm;
})(typeof window !== 'undefined' ? window : globalThis);
