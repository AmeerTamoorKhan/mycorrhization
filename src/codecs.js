/* Image codecs without dependencies: TIFF read (strips/tiles; none, LZW, PackBits, Deflate; 8/16-bit; gray/RGB/RGBA/palette)
   and TIFF write (baseline RGB 8-bit, optional 16-bit), plus a store-only streaming ZIP writer.
   Used by the page, the workers and tools/render_cli.js. */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.Codecs = factory(); })(typeof self !== 'undefined' ? self : this, function () {
'use strict';
// ───────── TIFF write ─────────
function encodeTIFF(img, opts) {
  opts = opts || {}; const w = img.width, h = img.height, d = img.data; const bits16 = !!opts.bits16 && img.data16;
  const bps = bits16 ? 2 : 1; const rowBytes = w * 3 * bps; const rowsPerStrip = Math.max(1, Math.floor(65536 / rowBytes)); const nStrips = Math.ceil(h / rowsPerStrip);
  const desc = opts.description ? new TextEncoder().encode(opts.description + '\0') : null; const sw = new TextEncoder().encode('Mycorrhization simulator\0');
  const entries = []; const extra = [];
  const add = (tag, type, count, value) => entries.push({ tag, type, count, value });
  const pixBytes = rowBytes * h;
  // layout: header(8) | pixel data | extra blobs | IFD
  let off = 8 + pixBytes; const blob = (bytes) => { const o = off; extra.push(bytes); off += bytes.length + (bytes.length & 1); return o; };
  const offs = new Uint32Array(nStrips), cnts = new Uint32Array(nStrips); for (let s = 0; s < nStrips; s++) { offs[s] = 8 + s * rowsPerStrip * rowBytes; cnts[s] = Math.min(rowsPerStrip, h - s * rowsPerStrip) * rowBytes; }
  const u32arr = (a) => { const b = new Uint8Array(a.length * 4); const v = new DataView(b.buffer); a.forEach((x, i) => v.setUint32(i * 4, x, true)); return b; };
  const bpsBlob = blob(new Uint8Array([bps * 8, 0, bps * 8, 0, bps * 8, 0]));
  const offB = nStrips > 1 ? blob(u32arr(offs)) : null, cntB = nStrips > 1 ? blob(u32arr(cnts)) : null;
  const resB = blob(u32arr([720000, 10000])); const swB = blob(sw); const descB = desc ? blob(desc) : null;
  add(256, 4, 1, w); add(257, 4, 1, h); add(258, 3, 3, bpsBlob); add(259, 3, 1, 1); add(262, 3, 1, 2);
  if (desc) add(270, 2, desc.length, descB);
  add(273, 4, nStrips, nStrips > 1 ? offB : offs[0]); add(277, 3, 1, 3); add(278, 4, 1, rowsPerStrip); add(279, 4, nStrips, nStrips > 1 ? cntB : cnts[0]);
  add(282, 5, 1, resB); add(283, 5, 1, resB); add(284, 3, 1, 1); add(296, 3, 1, 2); add(305, 2, sw.length, swB);
  entries.sort((a, b) => a.tag - b.tag);
  const ifdOff = off; const total = ifdOff + 2 + entries.length * 12 + 4; const out = new Uint8Array(total); const v = new DataView(out.buffer);
  out[0] = 0x49; out[1] = 0x49; v.setUint16(2, 42, true); v.setUint32(4, ifdOff, true);
  let p = 8; if (bits16) { const d16 = img.data16; for (let i = 0; i < w * h; i++) { v.setUint16(p, d16[i * 3], true); v.setUint16(p + 2, d16[i * 3 + 1], true); v.setUint16(p + 4, d16[i * 3 + 2], true); p += 6; } }
  else for (let i = 0; i < w * h; i++) { out[p++] = d[i * 4]; out[p++] = d[i * 4 + 1]; out[p++] = d[i * 4 + 2]; }
  let q = 8 + pixBytes; for (const b of extra) { out.set(b, q); q += b.length + (b.length & 1); }
  v.setUint16(ifdOff, entries.length, true); let e = ifdOff + 2;
  for (const en of entries) { v.setUint16(e, en.tag, true); v.setUint16(e + 2, en.type, true); v.setUint32(e + 4, en.count, true); if (en.type === 3 && en.count === 1) v.setUint16(e + 8, en.value, true); else v.setUint32(e + 8, en.value, true); e += 12; }
  v.setUint32(e, 0, true); return out;
}
// ───────── TIFF read ─────────
function lzwDecode(src, expected) {
  const out = new Uint8Array(expected); let op = 0; const dict = new Array(4096); let dictLen = 258; let bitPos = 0; let codeLen = 9; let prev = null;
  for (let i = 0; i < 256; i++) dict[i] = new Uint8Array([i]);
  const read = () => { let v = 0; for (let i = 0; i < codeLen; i++) { const byte = src[(bitPos >> 3)]; const bit = (byte >> (7 - (bitPos & 7))) & 1; v = (v << 1) | bit; bitPos++; } return v; };
  while ((bitPos + codeLen) <= src.length * 8) {
    const code = read(); if (code === 257) break;
    if (code === 256) { dictLen = 258; codeLen = 9; prev = null; continue; }
    let entry; if (code < dictLen) { entry = dict[code]; if (prev) { const ne = new Uint8Array(prev.length + 1); ne.set(prev); ne[prev.length] = entry[0]; dict[dictLen++] = ne; } }
    else { const ne = new Uint8Array(prev.length + 1); ne.set(prev); ne[prev.length] = prev[0]; dict[dictLen++] = ne; entry = ne; }
    const n = Math.min(entry.length, expected - op); out.set(entry.subarray(0, n), op); op += n; prev = entry;
    if (dictLen + 1 >= (1 << codeLen) && codeLen < 12) codeLen++;
    if (op >= expected) break;
  }
  return out;
}
function packbitsDecode(src, expected) { const out = new Uint8Array(expected); let i = 0, o = 0; while (i < src.length && o < expected) { const n = (src[i] << 24) >> 24; i++; if (n >= 0) { for (let k = 0; k <= n && o < expected; k++) out[o++] = src[i++]; } else if (n !== -128) { const b = src[i++]; for (let k = 0; k < 1 - n && o < expected; k++) out[o++] = b; } } return out; }
async function inflate(src) {
  if (typeof DecompressionStream !== 'undefined') { const ds = new DecompressionStream('deflate'); const s = new Blob([src]).stream().pipeThrough(ds); return new Uint8Array(await new Response(s).arrayBuffer()); }
  if (typeof require === 'function') return new Uint8Array(require('zlib').inflateSync(Buffer.from(src)));
  throw new Error('Deflate-compressed TIFF not supported here');
}
async function decodeTIFF(buf) {
  const u8 = new Uint8Array(buf); const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); const le = u8[0] === 0x49; if (!(u8[0] === 0x49 || u8[0] === 0x4d) || v.getUint16(2, le) !== 42) throw new Error('not a TIFF (or BigTIFF, unsupported)');
  const ifd = v.getUint32(4, le); const n = v.getUint16(ifd, le); const T = {};
  const tsz = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12; const tag = v.getUint16(e, le), type = v.getUint16(e + 2, le), cnt = v.getUint32(e + 4, le); const sz = (tsz[type] || 1) * cnt; const vo = sz <= 4 ? e + 8 : v.getUint32(e + 8, le); const vals = [];
    for (let k = 0; k < Math.min(cnt, 1 << 20); k++) { if (type === 3) vals.push(v.getUint16(vo + k * 2, le)); else if (type === 4) vals.push(v.getUint32(vo + k * 4, le)); else if (type === 1 || type === 7) vals.push(u8[vo + k]); else if (type === 5) vals.push(v.getUint32(vo + k * 8, le) / (v.getUint32(vo + k * 8 + 4, le) || 1)); else if (type === 2) { vals.push(String.fromCharCode(...u8.subarray(vo, vo + cnt)).replace(/\0+$/, '')); break; } else break; }
    T[tag] = vals;
  }
  const w = T[256][0], h = T[257][0]; const bps = (T[258] || [8])[0]; const spp = (T[277] || [1])[0]; const comp = (T[259] || [1])[0]; const photo = (T[262] || [2])[0]; const planar = (T[284] || [1])[0]; const pred = (T[317] || [1])[0];
  if (planar !== 1) throw new Error('planar TIFF not supported'); if (![8, 16].includes(bps)) throw new Error(`TIFF with ${bps}-bit samples not supported`);
  const B = bps / 8; const pix = new Uint8Array(w * h * spp * B);
  const decodeChunk = async (data, expected) => { if (comp === 1) return data; if (comp === 5) return lzwDecode(data, expected); if (comp === 32773) return packbitsDecode(data, expected); if (comp === 8 || comp === 32946) return inflate(data); throw new Error('TIFF compression ' + comp + ' not supported'); };
  const unpredict = (chunk, cw, rows) => { if (pred !== 2) return; const rb = cw * spp * B; for (let r = 0; r < rows; r++) { const o = r * rb; if (B === 1) for (let i = spp; i < cw * spp; i++) chunk[o + i] = (chunk[o + i] + chunk[o + i - spp]) & 255; else { const dv = new DataView(chunk.buffer, chunk.byteOffset); for (let i = spp; i < cw * spp; i++) dv.setUint16(o + i * 2, (dv.getUint16(o + i * 2, le) + dv.getUint16(o + (i - spp) * 2, le)) & 65535, le); } } };
  if (T[322]) { // tiled
    const tw = T[322][0], th = T[323][0]; const to = T[324], tc = T[325]; const across = Math.ceil(w / tw);
    for (let t = 0; t < to.length; t++) { const tx = (t % across) * tw, ty = Math.floor(t / across) * th; const raw = await decodeChunk(u8.subarray(to[t], to[t] + tc[t]), tw * th * spp * B); unpredict(raw, tw, th); for (let y = 0; y < th && ty + y < h; y++) { const n2 = Math.min(tw, w - tx) * spp * B; pix.set(raw.subarray(y * tw * spp * B, y * tw * spp * B + n2), ((ty + y) * w + tx) * spp * B); } }
  } else {
    const so = T[273], sc = T[279] || [u8.length - so[0]]; const rps = (T[278] || [h])[0]; let off = 0;
    for (let s = 0; s < so.length; s++) { const rows = Math.min(rps, h - s * rps); const raw = await decodeChunk(u8.subarray(so[s], so[s] + sc[s]), rows * w * spp * B); unpredict(raw, w, rows); const n2 = Math.min(raw.length, rows * w * spp * B, pix.length - off); pix.set(raw.subarray(0, n2), off); off += n2; }
  }
  const out = new Uint8ClampedArray(w * h * 4); const get = B === 1 ? (i) => pix[i] : (() => { const dv = new DataView(pix.buffer); let mx = 0; for (let i = 0; i < w * h * spp; i += 97) mx = Math.max(mx, dv.getUint16(i * 2, le)); const sc_ = mx > 4095 ? 257 : mx > 1023 ? 16 : 4; return (i) => Math.min(255, dv.getUint16(i * 2, le) / sc_); })();
  const cmap = T[320];
  for (let i = 0; i < w * h; i++) {
    const o = i * 4, s = i * spp;
    if (photo === 3 && cmap) { const k = get(s); out[o] = cmap[k] >> 8; out[o + 1] = cmap[k + (1 << bps)] >> 8; out[o + 2] = cmap[k + 2 * (1 << bps)] >> 8; }
    else if (spp >= 3) { out[o] = get(s); out[o + 1] = get(s + 1); out[o + 2] = get(s + 2); }
    else { let g = get(s); if (photo === 0) g = 255 - g; out[o] = out[o + 1] = out[o + 2] = g; }
    out[o + 3] = 255;
  }
  return { width: w, height: h, data: out, bits: bps, compression: comp };
}
// ───────── ZIP (store-only, streaming-friendly) ─────────
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b, c) { c = c == null ? 0xffffffff : c; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8); return c; }
class ZipWriter { // add(name, bytes) → Uint8Array chunks; finish() → central directory chunk. Concatenate all chunks for the archive.
  constructor() { this.files = []; this.offset = 0; }
  add(name, data) {
    const nm = new TextEncoder().encode(name); const crc = (crc32(data) ^ 0xffffffff) >>> 0; const h = new Uint8Array(30 + nm.length); const v = new DataView(h.buffer);
    const d = new Date(); const dt = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(), tm = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x0800, true); v.setUint16(8, 0, true); v.setUint16(10, tm, true); v.setUint16(12, dt, true); v.setUint32(14, crc, true); v.setUint32(18, data.length, true); v.setUint32(22, data.length, true); v.setUint16(26, nm.length, true); h.set(nm, 30);
    this.files.push({ nm, crc, size: data.length, off: this.offset, tm, dt }); this.offset += h.length + data.length; return [h, data];
  }
  finish() {
    let sz = 0; for (const f of this.files) sz += 46 + f.nm.length; const out = new Uint8Array(sz + 22); const v = new DataView(out.buffer); let p = 0;
    for (const f of this.files) { v.setUint32(p, 0x02014b50, true); v.setUint16(p + 4, 20, true); v.setUint16(p + 6, 20, true); v.setUint16(p + 8, 0x0800, true); v.setUint16(p + 12, f.tm, true); v.setUint16(p + 14, f.dt, true); v.setUint32(p + 16, f.crc, true); v.setUint32(p + 20, f.size, true); v.setUint32(p + 24, f.size, true); v.setUint16(p + 28, f.nm.length, true); v.setUint32(p + 42, f.off, true); out.set(f.nm, p + 46); p += 46 + f.nm.length; }
    v.setUint32(p, 0x06054b50, true); v.setUint16(p + 8, this.files.length, true); v.setUint16(p + 10, this.files.length, true); v.setUint32(p + 12, sz, true); v.setUint32(p + 16, this.offset, true); return out;
  }
}
return { encodeTIFF, decodeTIFF, ZipWriter, crc32 };
});
