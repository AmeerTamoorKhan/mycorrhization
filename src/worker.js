/* Generation / analysis worker. build.py inlines engine.js, codecs.js and analysis.js above this file and starts it from a Blob URL. */
/* global Myco, Codecs, Analysis */
'use strict';
const sceneCache = { key: null, sc: null };
function sceneFor(cfg, seed) { const key = JSON.stringify([cfg, seed]); if (sceneCache.key !== key) { sceneCache.sc = Myco.buildScene(cfg, seed); sceneCache.key = key; } return sceneCache.sc; }
async function encode(img, fmt, quality) {
  if (fmt === 'tiff') return { bytes: Codecs.encodeTIFF(img), mime: 'image/tiff', ext: 'tif' };
  const oc = new OffscreenCanvas(img.width, img.height); oc.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  const mime = fmt === 'jpeg' ? 'image/jpeg' : 'image/png'; const blob = await oc.convertToBlob({ type: mime, quality: quality || 0.95 });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime, ext: fmt === 'jpeg' ? 'jpg' : 'png' };
}
async function thumb(img, maxSide) {
  const s = Math.min(1, maxSide / Math.max(img.width, img.height)); const w = Math.max(1, Math.round(img.width * s)), h = Math.max(1, Math.round(img.height * s));
  const src = new OffscreenCanvas(img.width, img.height); src.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  const oc = new OffscreenCanvas(w, h); const cx = oc.getContext('2d'); cx.imageSmoothingQuality = 'high'; cx.drawImage(src, 0, 0, w, h); return oc.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
}
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'tiles') { // render a subset of tiles of one image
      const cfg = Myco.normalizeConfig(m.cfg); const sc = sceneFor(cfg, m.seed); const spec = Myco.spectra(cfg);
      for (const t of m.tiles) { const out = new Uint8ClampedArray(t[2] * t[3] * 4); Myco.renderTile(sc, cfg, t[0], t[1], t[2], t[3], out, t[2], spec, t[0], t[1]); self.postMessage({ type: 'tile', id: m.id, rect: t, data: out }, [out.buffer]); }
      self.postMessage({ type: 'tilesDone', id: m.id, summary: Myco.sceneSummary(sc), plausibility: Analysis.plausibility(Myco.sceneSummary(sc), cfg) });
    } else if (m.type === 'item') { // one dataset image, fully encoded
      const t0 = Date.now(); const cfg = Myco.datasetItemConfig(m.base, m.job, m.index); const img = Myco.generate(cfg, cfg.seed);
      const enc = await encode(img, m.job.format || 'png', m.job.quality); const th = m.thumbs ? await thumb(img, 256) : null; const feat = m.features ? Analysis.features(img) : null;
      const pl = Analysis.plausibility(img.summary, cfg);
      self.postMessage({ type: 'item', id: m.id, index: m.index, cfg, seed: cfg.seed, bytes: enc.bytes, ext: enc.ext, thumb: th, feat, plausibility: pl, stage: img.summary.stage, ms: Date.now() - t0 }, [enc.bytes.buffer]);
    } else if (m.type === 'single') { // whole image (export at any resolution)
      const cfg = Myco.normalizeConfig(m.cfg); const img = Myco.generate(cfg, m.seed); const enc = m.format ? await encode(img, m.format, m.quality) : null; const feat = m.features ? Analysis.features(img) : null; const th = m.thumbs ? await thumb(img, 256) : null;
      self.postMessage({ type: 'single', id: m.id, width: img.width, height: img.height, data: m.raw ? img.data : null, bytes: enc && enc.bytes, ext: enc && enc.ext, feat, thumb: th, summary: img.summary, plausibility: Analysis.plausibility(img.summary, cfg) }, [enc ? enc.bytes.buffer : img.data.buffer].filter(Boolean));
    } else if (m.type === 'analyze') {
      const img = { width: m.width, height: m.height, data: new Uint8ClampedArray(m.data) }; const profile = Analysis.analyzeImage(img, m.opts || {}); const feat = Analysis.features(img);
      self.postMessage({ type: 'analyzed', id: m.id, profile, feat });
    } else if (m.type === 'decodeTiff') {
      const r = await Codecs.decodeTIFF(m.buffer); self.postMessage({ type: 'decoded', id: m.id, width: r.width, height: r.height, data: r.data, bits: r.bits }, [r.data.buffer]);
    } else if (m.type === 'calibrate') { // iterative appearance calibration against an aggregate reference profile
      const ref = m.ref; let cfg = Myco.normalizeConfig(m.cfg); Myco.deepMerge(cfg, Analysis.profileToConfig(ref, cfg)); cfg.width = 640; cfg.height = Math.round(640 / (ref.aspect && ref.aspect.mean || 4 / 3));
      const log = []; const tgtT = Math.max(...ref.odTissue), tgtD = Math.max(...ref.odDense), tgtBg = 0.299 * ref.background[0] + 0.587 * ref.background[1] + 0.114 * ref.background[2];
      for (let it = 0; it < (m.iterations || 4); it++) {
        const ps = []; for (let s = 0; s < 4; s++) { const img = Myco.generate(cfg, 1000 + it * 10 + s); ps.push(Analysis.analyzeImage(img, { magnification: cfg.magnification })); }
        const ag = Analysis.aggregate(ps); const gT = Math.max(...ag.odTissue), gD = Math.max(...ag.odDense), gBg = 0.299 * ag.background[0] + 0.587 * ag.background[1] + 0.114 * ag.background[2];
        const O = cfg.optics; const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
        O.bgStain = clamp(O.bgStain * Math.pow(tgtT / Math.max(gT, 1e-3), 0.8), 0, 1); O.transparency = clamp(O.transparency - (tgtT - gT) * 0.8, 0, 1);
        O.stainIntensity = clamp(O.stainIntensity * Math.pow(tgtD / Math.max(gD, 1e-3), 0.7), 0.05, 1); O.background = clamp(O.background + (tgtBg - gBg) / 255 * 1.5, 0, 1);
        if (ref.thicknessUm && ref.thicknessUm.mean > 40 && ag.thicknessUm.mean > 0) cfg.bio.rootDiameter = clamp(cfg.bio.rootDiameter * ref.thicknessUm.mean / ag.thicknessUm.mean, 60, 1200);
        log.push({ it, tissueOD: [gT, tgtT], denseOD: [gD, tgtD], background: [gBg, tgtBg], diameter: [ag.thicknessUm.mean, ref.thicknessUm && ref.thicknessUm.mean] });
        self.postMessage({ type: 'calibProgress', id: m.id, it, log });
      }
      self.postMessage({ type: 'calibrated', id: m.id, optics: cfg.optics, bio: { rootDiameter: cfg.bio.rootDiameter }, log });
    }
  } catch (err) { self.postMessage({ type: 'error', id: m.id, error: String(err && err.stack || err) }); }
};
