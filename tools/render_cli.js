#!/usr/bin/env node
/* Headless renderer: the same engine as the web app (src/engine.js), used by the Python backend and for quick checks.
   node tools/render_cli.js --config cfg.json --seed 7 --out img.png [--format png|tiff] [--summary]
   node tools/render_cli.js --job job.json --start 0 --count 100 --outdir out/   (dataset slice; prints one JSON line per image) */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const Myco = require(path.join(__dirname, '..', 'src', 'engine.js'));
const Codecs = require(path.join(__dirname, '..', 'src', 'codecs.js'));
const args = {}; for (let i = 2; i < process.argv.length; i++) { const a = process.argv[i]; if (a.startsWith('--')) { const k = a.slice(2); const v = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true; args[k] = v; } }
const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcT[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function png(img) { // RGB 8-bit PNG via zlib
  const { width: w, height: h, data } = img; const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const s = (y * w + x) * 4, d = y * (w * 3 + 1) + 1 + x * 3; raw[d] = data[s]; raw[d + 1] = data[s + 1]; raw[d + 2] = data[s + 2]; } }
  const chunk = (t, b) => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length); const tb = Buffer.from(t); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([tb, b]))); return Buffer.concat([l, tb, b, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
function encode(img, fmt) { return fmt === 'tiff' || fmt === 'tif' ? Buffer.from(Codecs.encodeTIFF(img)) : png(img); }
function readJSON(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
if (args.job) {
  const job = readJSON(args.job); const start = +args.start || 0, count = +args.count || job.count || 1; const fmt = (args.format || job.format || 'png').toLowerCase(); const ext = fmt === 'tiff' ? 'tif' : 'png';
  fs.mkdirSync(args.outdir, { recursive: true });
  for (let i = start; i < start + count; i++) {
    const cfg = Myco.datasetItemConfig(job.config, job, i); const t0 = Date.now(); const img = Myco.generate(cfg, cfg.seed);
    const name = `${job.prefix || 'myco'}_${String(i).padStart(7, '0')}.${ext}`; fs.writeFileSync(path.join(args.outdir, name), encode(img, fmt));
    process.stdout.write(JSON.stringify({ index: i, file: name, seed: cfg.seed, scenario: cfg.scenario, stage: img.summary.stage, ms: Date.now() - t0, config: cfg, plausibility: args.summary ? img.summary : undefined }) + '\n');
  }
} else {
  const cfg = args.config ? readJSON(args.config) : Myco.defaultConfig(); if (args.width) cfg.width = +args.width; if (args.height) cfg.height = +args.height; if (args.mag) cfg.magnification = +args.mag;
  if (args.scenario) Object.assign(cfg, Myco.applyScenario(Myco.normalizeConfig(cfg), args.scenario, new Myco.RNG(+args.seed || 1)));
  const seed = args.seed != null ? +args.seed : (cfg.seed || 1); const t0 = Date.now(); const img = Myco.generate(cfg, seed);
  fs.writeFileSync(args.out || 'out.png', encode(img, (args.format || path.extname(args.out || '.png').slice(1) || 'png').toLowerCase()));
  if (args.summary) console.error(JSON.stringify(img.summary), `${Date.now() - t0} ms`);
}
