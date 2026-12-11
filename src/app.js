/* Mycorrhization web app: UI, worker pool, references, compare, datasets, gallery, quality, backend link. */
/* global Myco, Codecs, Analysis, DOCS_HTML */
(() => {
'use strict';
const $ = (s, r) => (r || document).querySelector(s), $$ = (s, r) => [...(r || document).querySelectorAll(s)];
const h = (tag, attrs, ...kids) => { const e = document.createElement(tag); for (const k in attrs || {}) { const v = attrs[k]; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v); } for (const c of kids.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c)); return e; };
const fmt = (v, d = 2) => (+v).toFixed(d);
const toast = (msg, ms = 3200) => { const t = h('div', { class: 'toast', role: 'status' }, msg); document.body.append(t); setTimeout(() => t.remove(), ms); };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const STORE = 'myco.v1.';
const save = (k, v) => { try { localStorage.setItem(STORE + k, JSON.stringify(v)); } catch (e) { /* quota */ } };
const load = (k, d) => { try { const v = localStorage.getItem(STORE + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };

// ───────────── state ─────────────
let cfg = Myco.normalizeConfig(load('cfg', null) || {});
const S = { seed: load('seed', 36), refs: [], gallery: [], lastImg: null, lastSummary: null, profile: null, gpu: { url: '', key: '' } };
const RESOLUTIONS = [[512, 512], [1024, 1024], [1024, 768], [1296, 972], [2048, 2048], [2592, 1944], ['custom']];

// ───────────── worker pool ─────────────
const workerURL = URL.createObjectURL(new Blob([$('#workerSrc').textContent], { type: 'text/javascript' }));
const NW = clamp((navigator.hardwareConcurrency || 4) - 1, 1, 12);
class Pool {
  constructor(n) { this.ws = []; this.idle = []; this.q = []; this.cb = new Map(); this.seq = 1; for (let i = 0; i < n; i++) { const w = new Worker(workerURL); w.onmessage = (e) => this._msg(w, e.data); w.onerror = (e) => console.error(e); this.ws.push(w); this.idle.push(w); } }
  _msg(w, m) { const c = this.cb.get(m.id); if (!c) return; if (m.type === 'error') { this.cb.delete(m.id); this._free(w); c.reject(new Error(m.error)); return; } if (c.onMsg) c.onMsg(m); if (c.final.includes(m.type)) { this.cb.delete(m.id); this._free(w); c.resolve(m); } }
  _free(w) { this.idle.push(w); this._pump(); }
  _pump() { while (this.idle.length && this.q.length) { const job = this.q.shift(); if (job.cancelled) { job.reject(new Error('cancelled')); continue; } const w = this.idle.pop(); this.cb.set(job.msg.id, job); w.postMessage(job.msg, job.transfer || []); } updatePoolStat(); }
  run(msg, final, onMsg, transfer) { msg.id = this.seq++; return new Promise((resolve, reject) => { const job = { msg, final: Array.isArray(final) ? final : [final], onMsg, resolve, reject, transfer }; this.q.push(job); this._pump(); }); }
  cancelQueued(pred) { for (const j of this.q) if (!pred || pred(j)) j.cancelled = true; }
  get busy() { return this.ws.length - this.idle.length; }
}
const pool = new Pool(NW);
function updatePoolStat() { $('#poolStat').textContent = `${pool.busy}/${pool.ws.length} cores busy`; }

// ───────────── viewer (zoom / pan / sync) ─────────────
class Viewer {
  constructor(el) {
    this.el = el; this.cv = $('canvas', el); this.ctx = this.cv.getContext('2d'); this.src = null; this.s = 1; this.tx = 0; this.ty = 0; this.peers = []; this.fitted = false;
    new ResizeObserver(() => this.resize()).observe(el); this.resize();
    let drag = null; el.addEventListener('pointerdown', e => { drag = [e.clientX, e.clientY, this.tx, this.ty]; this.moved = true; el.setPointerCapture(e.pointerId); });
    el.addEventListener('pointermove', e => { if (drag) { this.tx = drag[2] + (e.clientX - drag[0]) * devicePixelRatio; this.ty = drag[3] + (e.clientY - drag[1]) * devicePixelRatio; this.draw(true); } if (this.onPix) this.onPix(this.pixAt(e)); });
    el.addEventListener('pointerup', () => drag = null); el.addEventListener('pointerleave', () => { if (this.onPix) this.onPix(null); });
    el.addEventListener('wheel', e => { e.preventDefault(); const r = el.getBoundingClientRect(); this.zoomAt((e.clientX - r.left) * devicePixelRatio, (e.clientY - r.top) * devicePixelRatio, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    el.addEventListener('dblclick', () => this.fit());
  }
  resize() { const r = this.el.getBoundingClientRect(); this.cv.width = Math.max(1, Math.round(r.width * devicePixelRatio)); this.cv.height = Math.max(1, Math.round(r.height * devicePixelRatio)); if (!this.fitted || !this.moved) this.fit(); else this.draw(); }
  setSource(src, keepView) { const dims = src ? src.width + 'x' + src.height : ''; const changed = !this.src || !src || this.dims !== dims; this.src = src; this.dims = dims; if (!keepView || changed) this.fit(); else this.draw(); }
  fit() { this.moved = false; if (!this.src) { this.draw(); return; } const s = Math.min(this.cv.width / this.src.width, this.cv.height / this.src.height); this.s = s; this.tx = (this.cv.width - this.src.width * s) / 2; this.ty = (this.cv.height - this.src.height * s) / 2; this.fitted = true; this.draw(true); }
  zoomAt(px, py, f) { this.moved = true; const s2 = clamp(this.s * f, 0.02, 40); const k = s2 / this.s; this.tx = px - (px - this.tx) * k; this.ty = py - (py - this.ty) * k; this.s = s2; this.draw(true); }
  zoom(cmd) { if (cmd === 'fit') return this.fit(); if (cmd === '1') { const cx = this.cv.width / 2, cy = this.cv.height / 2; return this.zoomAt(cx, cy, 1 / this.s); } this.zoomAt(this.cv.width / 2, this.cv.height / 2, cmd === 'in' ? 1.5 : 1 / 1.5); }
  pixAt(e) { if (!this.src) return null; const r = this.el.getBoundingClientRect(); const x = Math.floor(((e.clientX - r.left) * devicePixelRatio - this.tx) / this.s), y = Math.floor(((e.clientY - r.top) * devicePixelRatio - this.ty) / this.s); if (x < 0 || y < 0 || x >= this.src.width || y >= this.src.height) return null; return [x, y]; }
  draw(propagate) {
    const c = this.ctx; c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = '#07090d'; c.fillRect(0, 0, this.cv.width, this.cv.height);
    if (this.src) { c.imageSmoothingEnabled = this.s < 2; c.imageSmoothingQuality = 'high'; c.setTransform(this.s, 0, 0, this.s, this.tx, this.ty); c.drawImage(this.src, 0, 0); }
    if (propagate) for (const p of this.peers) if (p.syncOn()) p.v.syncFrom(this);
  }
  syncFrom(o) { if (!this.src || !o.src) return; this.moved = o.moved; const k = o.src.width / this.src.width; this.s = o.s * k; this.tx = o.tx * this.cv.width / o.cv.width; this.ty = o.ty * this.cv.height / o.cv.height; this.draw(false); }
}

// ───────────── control schema ─────────────
const SEL = (o) => Object.entries(o).map(([v, l]) => [v, l]);
const stageOpts = [['auto', 'Random stage']].concat(Myco.STAGE_KEYS.map(k => [k, `${Myco.STAGE_KEYS.indexOf(k) + 1}. ${Myco.STAGES[k].label}`]));
const SCHEMA = [
  { g: 'Colonization', open: true, items: [
    { k: 'bio.morphotype', t: 'select', l: 'Colonization morphotype', o: [['arum', 'Arum-type (intercellular runners)'], ['paris', 'Paris-type (intracellular coils)'], ['intermediate', 'Intermediate'], ['auto', 'Random']] },
    { k: 'bio.stage', t: 'select', l: 'Developmental stage', o: stageOpts },
    { k: 'bio.colonization', t: 'range', l: 'Colonization severity', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'bio.distribution', t: 'select', l: 'Spatial pattern', o: Myco.DISTRIBUTIONS.map(d => [d, d === 'regional' ? 'Concentrated in one region' : d[0].toUpperCase() + d.slice(1)]) },
    { k: 'bio.randomness', t: 'range', l: 'Biological randomness', min: 0, max: 1, step: 0.01, pct: 1 },
  ] },
  { g: 'Fungal structures', open: true, items: [
    { t: 'checks', items: [['bio.arbuscules', 'Arbuscules'], ['bio.vesicles', 'Vesicles'], ['bio.intraradical', 'Intraradical hyphae'], ['bio.extraradical', 'Extraradical hyphae'], ['bio.spores', 'Spores'], ['bio.penetration', 'Hyphopodia & entry'], ['bio.coils', 'Hyphal coils']] },
    { k: 'bio.arbDensity', t: 'range', l: 'Arbuscule density', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'bio.arbMaturity', t: 'range', l: 'Arbuscule maturity', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'bio.vesDensity', t: 'range', l: 'Vesicle density', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'bio.vesSize', t: 'range', l: 'Vesicle size', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.irhDensity', t: 'range', l: 'Intraradical hyphal density', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'bio.erhDensity', t: 'range', l: 'Extraradical hyphal density', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'bio.branching', t: 'range', l: 'Hyphal branching complexity', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.coilFreq', t: 'range', l: 'Hyphal coil frequency', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.sporeDensity', t: 'range', l: 'Spore density', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.penetrationFreq', t: 'range', l: 'Penetration point frequency', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
  ] },
  { g: 'Root anatomy', items: [
    { k: 'bio.rootGeometry', t: 'select', l: 'Root geometry', o: [['auto', 'Random'], ['straight', 'Straight segment'], ['curved', 'Curved segment'], ['tip', 'Root tip'], ['fragment', 'Root fragment (cut end)'], ['lateral', 'With lateral root'], ['overlap', 'Overlapping fragments'], ['multiple', 'Several roots']] },
    { k: 'bio.rootAge', t: 'select', l: 'Tissue', o: [['mature', 'Mature'], ['young', 'Young'], ['damaged', 'Damaged'], ['auto', 'Random']] },
    { k: 'bio.rootDiameter', t: 'range', l: 'Root diameter', min: 80, max: 900, step: 5, unit: ' µm' },
    { k: 'bio.rootComplexity', t: 'range', l: 'Root cellular complexity', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'bio.rootHairs', t: 'range', l: 'Root hairs', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
  ] },
  { g: 'Negatives & look-alikes', items: [
    { k: 'bio.negatives', t: 'range', l: 'Overall frequency', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'bio.neg.darkTissue', t: 'range', l: 'Darkly stained non-colonized cells', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.hairs', t: 'range', l: 'Root hairs resembling hyphae', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.roundBodies', t: 'range', l: 'Round bodies resembling vesicles', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.pigment', t: 'range', l: 'Naturally pigmented tissue', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.damage', t: 'range', l: 'Damaged / collapsed cells', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.debris', t: 'range', l: 'Root debris', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.precipitate', t: 'range', l: 'Stain precipitates', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.bubbles', t: 'range', l: 'Air bubbles', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.folds', t: 'range', l: 'Tissue folds', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.overlap', t: 'range', l: 'Overlapping root fragments', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.oof', t: 'range', l: 'Out-of-focus structures', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.nonAM', t: 'range', l: 'Non-AM fungi (septate)', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.dse', t: 'range', l: 'Dark septate endophytes', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'bio.neg.dust', t: 'range', l: 'Dust & contaminants', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
  ] },
  { g: 'Microscope', open: true, items: [
    { k: 'magnification', t: 'select', l: 'Objective', o: [[4, '4×'], [5, '5×'], [10, '10×'], [20, '20×'], [40, '40×'], [63, '63×']], num: 1 },
    { k: '_res', t: 'select', l: 'Image resolution', o: RESOLUTIONS.map(r => [r.join('x'), r[0] === 'custom' ? 'Custom…' : `${r[0]} × ${r[1]}`]) },
    { k: '_custom', t: 'text', l: 'Custom size (W x H)' },
    { k: 'optics.focus', t: 'range', l: 'Focal plane (top → bottom of root)', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'optics.dof', t: 'range', l: 'Depth of field', min: 0.2, max: 5, step: 0.05, x: 1 },
    { k: 'optics.blur', t: 'range', l: 'Optical blur', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'optics.illumination', t: 'range', l: 'Illumination', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'optics.exposure', t: 'range', l: 'Exposure', min: -2, max: 2, step: 0.05, unit: ' EV' },
    { k: 'optics.contrast', t: 'range', l: 'Contrast', min: 0.5, max: 1.8, step: 0.01, x: 1 },
    { k: 'optics.saturation', t: 'range', l: 'Saturation', min: 0, max: 2, step: 0.01, x: 1 },
    { k: 'optics.noise', t: 'range', l: 'Sensor noise', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'optics.vignetting', t: 'range', l: 'Vignetting', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'optics.gradient', t: 'range', l: 'Illumination gradient', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'optics.colorTemp', t: 'range', l: 'Lamp colour (warm → cool)', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'optics.chromatic', t: 'range', l: 'Chromatic aberration', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'optics.sharpen', t: 'range', l: 'Camera sharpening', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'optics.background', t: 'range', l: 'Background brightness', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'optics.bgTone', t: 'range', l: 'Background tint (neutral → stain)', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'optics.artefacts', t: 'range', l: 'Artefact frequency (focus tilt, mottling)', min: 0, max: 1, step: 0.01, pct: 1 },
  ] },
  { g: 'Staining', open: true, items: [
    { k: 'optics.stain', t: 'select', l: 'Stain', o: Object.entries(Myco.STAINS).map(([k, v]) => [k, v.label]).concat([['ref', 'Reference-derived']]) },
    { k: 'optics.customStain', t: 'color', l: 'Stain colour (custom)' },
    { k: 'optics.stainIntensity', t: 'range', l: 'Stain intensity', min: 0.05, max: 1, step: 0.01, pct: 1 },
    { k: 'optics.stainEvenness', t: 'range', l: 'Staining evenness', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'optics.bgStain', t: 'range', l: 'Background tissue staining', min: 0, max: 1, step: 0.01, pct: 1 },
    { k: 'optics.destain', t: 'range', l: 'Destaining', min: 0, max: 1, step: 0.01, pct: 1, adv: 1 },
    { k: 'optics.transparency', t: 'range', l: 'Tissue transparency (clearing)', min: 0, max: 1, step: 0.01, pct: 1 },
  ] },
];
const getK = (k) => k.split('.').reduce((o, p) => o && o[p], cfg);
const setK = (k, v) => { const ps = k.split('.'); let o = cfg; for (let i = 0; i < ps.length - 1; i++) o = o[ps[i]]; o[ps[ps.length - 1]] = v; };
const ctlEls = {};
function resKey() { return `${cfg.width}x${cfg.height}`; }
function buildControls() {
  const root = $('#controls'); root.innerHTML = '';
  for (const grp of SCHEMA) {
    const d = h('details', { open: grp.open || false }, h('summary', {}, grp.g)); root.append(d);
    for (const it of grp.items) {
      if (it.t === 'checks') { const box = h('div', { class: 'chks' }); for (const [k, l] of it.items) { const inp = h('input', { type: 'checkbox' }); inp.checked = !!getK(k); inp.addEventListener('change', () => { setK(k, inp.checked); changed(); }); ctlEls[k] = inp; box.append(h('label', { class: 'row chk' }, inp, h('span', {}, l))); } d.append(box); continue; }
      let el;
      if (it.t === 'range') { const inp = h('input', { type: 'range', min: it.min, max: it.max, step: it.step, 'aria-label': it.l }); const out = h('output'); const show = () => { const v = +inp.value; out.textContent = it.pct ? Math.round(v * 100) + '%' : it.x ? fmt(v) + '×' : (it.step >= 1 ? Math.round(v) : fmt(v)) + (it.unit || ''); }; inp.value = getK(it.k); show(); inp.addEventListener('input', () => { setK(it.k, +inp.value); show(); changed(true); }); inp.addEventListener('change', () => changed()); ctlEls[it.k] = { inp, show }; el = h('label', { class: 'row' + (it.adv ? ' adv' : '') }, h('span', {}, it.l), out, inp); }
      else if (it.t === 'select') { const sel = h('select', { 'aria-label': it.l }, it.o.map(([v, l]) => h('option', { value: v }, l))); sel.value = it.k === '_res' ? (RESOLUTIONS.some(r => r.join('x') === resKey()) ? resKey() : 'custom') : String(getK(it.k)); sel.addEventListener('change', () => { if (it.k === '_res') { if (sel.value !== 'custom') { const [w, hh] = sel.value.split('x').map(Number); cfg.width = w; cfg.height = hh; } updateCustomVis(); } else setK(it.k, it.num ? +sel.value : sel.value); if (it.k === 'optics.stain' && sel.value === 'ref' && !cfg.optics.fungusVec) toast('Load calibration references first: the reference-derived stain comes from them.'); changed(); }); ctlEls[it.k] = sel; el = h('label', { class: 'row select' + (it.adv ? ' adv' : '') }, h('span', {}, it.l), sel); }
      else if (it.t === 'color') { const inp = h('input', { type: 'color' }); inp.value = getK(it.k); inp.addEventListener('input', () => { setK(it.k, inp.value); if (cfg.optics.stain !== 'custom') { cfg.optics.stain = 'custom'; ctlEls['optics.stain'].value = 'custom'; } changed(true); }); inp.addEventListener('change', () => changed()); ctlEls[it.k] = inp; el = h('label', { class: 'row color' }, h('span', {}, it.l), inp); }
      else if (it.t === 'text') { const inp = h('input', { type: 'text', value: `${cfg.width} x ${cfg.height}` }); inp.addEventListener('change', () => { const m = inp.value.match(/(\d+)\D+(\d+)/); if (m) { cfg.width = clamp(+m[1], 64, 8192); cfg.height = clamp(+m[2], 64, 8192); changed(); } }); ctlEls[it.k] = inp; el = h('label', { class: 'row select', id: 'customRow' }, h('span', {}, it.l), inp); }
      d.append(el);
    }
  }
  updateCustomVis();
}
function updateCustomVis() { const r = $('#customRow'); if (r) r.hidden = ctlEls._res.value !== 'custom'; }
function syncControls() {
  for (const k in ctlEls) { const e = ctlEls[k]; if (k === '_res') { e.value = RESOLUTIONS.some(r => r.join('x') === resKey()) ? resKey() : 'custom'; continue; } if (k === '_custom') { e.value = `${cfg.width} x ${cfg.height}`; continue; } const v = getK(k); if (e.inp) { e.inp.value = v; e.show(); } else if (e.type === 'checkbox') e.checked = !!v; else e.value = String(v); }
  updateCustomVis();
}
// stain choice 'ref' maps to the reference-derived absorbance vectors
function effectiveCfg(c) { const x = Myco.cloneCfg(c); if (x.optics.stain === 'ref') { x.optics.stain = 'custom'; } else { delete x.optics.fungusVec; delete x.optics.tissueVec; } return x; }

// ───────────── simulator render ─────────────
const simV = new Viewer($('#simViewer')); const simCanvas = document.createElement('canvas'); let renderToken = 0; let liveTimer = null, finalTimer = null;
simV.onPix = (p) => { const el = $('#simPix'); if (!p || !simCanvas.width) { el.hidden = true; return; } const d = simCanvas.getContext('2d').getImageData(p[0], p[1], 1, 1).data; el.hidden = false; const F = Myco.frameFor(lastRenderCfg || cfg); const um = F.fieldW / simCanvas.width; el.textContent = `x ${p[0]} y ${p[1]} · ${fmt(p[0] * um, 0)}, ${fmt(p[1] * um, 0)} µm · RGB ${d[0]} ${d[1]} ${d[2]}`; };
$$('#simStage .zoomctl button').forEach(b => b.addEventListener('click', () => simV.zoom(b.dataset.z)));
let lastRenderCfg = null;
async function renderSim(preview) {
  const token = ++renderToken; pool.cancelQueued(j => j.msg.type === 'tiles');
  let c = effectiveCfg(cfg); let seed = S.seed;
  if ($('#domainRand').checked) { c = Myco.randomizeConfig(c, new Myco.RNG(seed ^ 0x5bd1e995), 0.6); }
  if (preview) { const s = Math.min(1, 900 / Math.max(c.width, c.height)); c.width = Math.max(64, Math.round(c.width * s)); c.height = Math.max(64, Math.round(c.height * s)); }
  const W = c.width, H = c.height; lastRenderCfg = c;
  if (simCanvas.width !== W || simCanvas.height !== H) { simCanvas.width = W; simCanvas.height = H; const x = simCanvas.getContext('2d'); x.fillStyle = '#0b0e14'; x.fillRect(0, 0, W, H); }
  simV.setSource(simCanvas, true);
  const T = preview ? 160 : 256; const tiles = []; for (let y = 0; y < H; y += T) for (let x = 0; x < W; x += T) tiles.push([x, y, Math.min(T, W - x), Math.min(T, H - y)]);
  tiles.sort((a, b) => Math.hypot(a[0] + a[2] / 2 - W / 2, a[1] + a[3] / 2 - H / 2) - Math.hypot(b[0] + b[2] / 2 - W / 2, b[1] + b[3] / 2 - H / 2));
  const per = Math.max(1, Math.ceil(tiles.length / pool.ws.length)); const groups = []; for (let i = 0; i < pool.ws.length; i++) { const g = tiles.filter((_, k) => k % pool.ws.length === i); if (g.length) groups.push(g); } void per;
  const ctx = simCanvas.getContext('2d'); let done = 0; const t0 = performance.now(); $('#simProg').style.width = '2%';
  hud([['', preview ? 'preview' : 'rendering…']]);
  let summary = null, plaus = [];
  try {
    await Promise.all(groups.map(g => pool.run({ type: 'tiles', cfg: c, seed, tiles: g }, 'tilesDone', (m) => {
      if (token !== renderToken) return;
      if (m.type === 'tile') { ctx.putImageData(new ImageData(m.data, m.rect[2], m.rect[3]), m.rect[0], m.rect[1]); done++; $('#simProg').style.width = (done / tiles.length * 100) + '%'; simV.draw(); }
      if (m.type === 'tilesDone') { summary = m.summary; plaus = m.plausibility; }
    })));
  } catch (e) { if (String(e).includes('cancelled')) return; console.error(e); toast('Render failed: ' + e.message); return; }
  if (token !== renderToken) return;
  $('#simProg').style.width = '0';
  S.lastSummary = summary; S.lastCfg = c; S.lastPreview = preview;
  const F = Myco.frameFor(c); const ms = performance.now() - t0;
  hud([['seed', seed], ['', `${W}×${H}`], ['', `${c.magnification}× · ${fmt(F.upp, 2)} µm/px`], ['', Myco.STAGES[summary.stage] ? Myco.STAGES[summary.stage].label : summary.stage], ['', (summary.morphotype ? Myco.MORPHOTYPES[summary.morphotype] + ' · ' : '') + summary.geometry], ['', `${(ms / 1000).toFixed(1)} s${preview ? ' (preview)' : ''}`]]);
  $('#plaus').textContent = plaus.length ? '⚠ ' + plaus.join('; ') : '';
  refreshCompareOptions();
}
function hud(items) { $('#simHud').replaceChildren(...items.map(([k, v]) => h('span', { class: 'pill' }, k ? `${k} ${v}` : v))); }
function changed(live) {
  save('cfg', cfg); markScenarioCustom();
  clearTimeout(liveTimer); clearTimeout(finalTimer);
  if (live) { if ($('#live').checked) liveTimer = setTimeout(() => renderSim(true), 120); return; }
  if ($('#live').checked) { renderSim(true).then(() => { finalTimer = setTimeout(() => renderSim(false), 350); }); }
}
function markScenarioCustom() { if (!applyingScenario) $('#scenario').value = 'custom'; }
let applyingScenario = false;
$('#seed').value = S.seed; $('#seed').addEventListener('change', () => { S.seed = (+$('#seed').value) >>> 0; save('seed', S.seed); renderSim(false); });
$('#newSeed').addEventListener('click', () => { S.seed = (Math.random() * 2 ** 31) >>> 0; $('#seed').value = S.seed; save('seed', S.seed); renderSim(false); });
$('#genBtn').addEventListener('click', () => renderSim(false));
$('#domainRand').addEventListener('change', () => renderSim(false));
document.addEventListener('keydown', e => { if (e.target.matches('input,select,textarea')) return; if (e.key === 'n') $('#newSeed').click(); if (e.key === 'g') $('#genBtn').click(); });
// scenario presets
$('#scenario').append(h('option', { value: 'custom' }, 'Custom (current settings)'), ...Object.entries(Myco.SCENARIOS).map(([k, v]) => h('option', { value: k }, v.label)));
$('#scenario').addEventListener('change', () => { const k = $('#scenario').value; if (k === 'custom') return; applyingScenario = true; cfg = Myco.applyScenario(Myco.normalizeConfig(Object.assign(Myco.cloneCfg(cfg), { bio: Myco.defaultConfig().bio })), k, new Myco.RNG(S.seed)); syncControls(); save('cfg', cfg); renderSim(false).then(() => applyingScenario = false); applyingScenario = false; });
// simple / researcher
$$('#modeSeg button').forEach(b => b.addEventListener('click', () => { $$('#modeSeg button').forEach(x => x.setAttribute('aria-pressed', x === b)); document.body.classList.toggle('advanced', b.dataset.mode === 'advanced'); save('mode', b.dataset.mode); }));
if (load('mode', 'simple') === 'advanced') $$('#modeSeg button')[1].click();
// exports
async function renderFull(c, seed, format) { const r = await pool.run({ type: 'single', cfg: c, seed, format, quality: 0.95, features: true, thumbs: true }, 'single'); return r; }
function download(bytes, name, mime) { const a = h('a', { href: URL.createObjectURL(new Blob([bytes], { type: mime || 'application/octet-stream' })), download: name }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); }
$('#expBtn').addEventListener('click', async () => {
  const f = $('#expFmt').value; const c = S.lastCfg && !S.lastPreview ? S.lastCfg : effectiveCfg(cfg); toast(`Rendering ${c.width}×${c.height} ${f.toUpperCase()}…`);
  const r = await renderFull(c, S.seed, f); download(r.bytes, `myco_seed${S.seed}_${c.width}x${c.height}.${r.ext}`, f === 'tiff' ? 'image/tiff' : 'image/' + f);
});
$('#galBtn').addEventListener('click', async () => { const c = S.lastCfg && !S.lastPreview ? S.lastCfg : effectiveCfg(cfg); const r = await renderFull(c, S.seed, null); addGallery({ seed: S.seed, cfg: c, thumb: r.thumb, feat: r.feat, plausibility: r.plausibility, stage: r.summary.stage }); toast('Added to gallery (Dataset tab).'); });

// ───────────── tabs ─────────────
$$('.tabs [role=tab]').forEach(b => b.addEventListener('click', () => { document.body.dataset.tab = b.dataset.tab; $$('.tabs [role=tab]').forEach(x => x.setAttribute('aria-selected', x === b)); if (b.dataset.tab === 'cmp') { refreshCompareOptions(); setTimeout(() => { cmpA.resize(); cmpB.resize(); }, 0); } if (b.dataset.tab === 'sim') setTimeout(() => simV.resize(), 0); document.body.classList.remove('drawer'); }));
$('#menuBtn').addEventListener('click', () => document.body.classList.toggle('drawer'));

// ───────────── references ─────────────
const magSel = $('#refMag'); for (const m of [4, 5, 10, 20, 40, 63]) magSel.append(h('option', { value: m }, m + '×')); magSel.value = 10;
const testHashes = new Set(load('testHashes', []));
const showHashCount = () => { const e = $('#hashCount'); if (e) e.textContent = `${testHashes.size} held-out test image${testHashes.size === 1 ? '' : 's'} registered`; };
setTimeout(() => {
  showHashCount();
  $('#hashFile').addEventListener('change', async e => { const f = e.target.files[0]; if (!f) return; const hs = (await f.text()).match(/[0-9a-f]{64}/gi) || []; for (const x of hs) testHashes.add(x.toLowerCase()); save('testHashes', [...testHashes]); for (const r of S.refs) if (r.role === 'cal' && testHashes.has(r.hash)) r.role = 'test'; renderRefs(); updateProfile(); showHashCount(); toast(`Imported ${hs.length} test hashes. Those images can no longer be used for calibration.`); e.target.value = ''; });
  $('#hashExport').addEventListener('click', () => download(new Blob([[...testHashes].join('\n') + '\n']), 'test_hashes.txt', 'text/plain'));
}, 0);
async function sha256(buf) { const d = await crypto.subtle.digest('SHA-256', buf); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join(''); }
async function decodeFile(file) {
  const buf = await file.arrayBuffer(); const isTiff = /\.tiff?$/i.test(file.name) || /tiff/.test(file.type) || [0x49, 0x4d].includes(new Uint8Array(buf.slice(0, 1))[0]) && new Uint8Array(buf.slice(2, 3))[0] === 42;
  const hash = await sha256(buf);
  if (isTiff) { const r = await pool.run({ type: 'decodeTiff', buffer: buf }, 'decoded', null, [buf]); return { width: r.width, height: r.height, data: r.data, hash }; }
  const bmp = await createImageBitmap(new Blob([buf])); const c = new OffscreenCanvas(bmp.width, bmp.height); const x = c.getContext('2d'); x.drawImage(bmp, 0, 0); const d = x.getImageData(0, 0, bmp.width, bmp.height); return { width: d.width, height: d.height, data: d.data, hash };
}
function imgToCanvas(img) { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0); return c; }
async function addRefFiles(files) {
  const role = $('#refRole').value, mag = +magSel.value; let n = 0;
  for (const f of files) {
    $('#refStatus').textContent = `Reading ${f.name}…`;
    let img; try { img = await decodeFile(f); } catch (e) { toast(`${f.name}: ${e.message}`); continue; }
    if (role === 'cal' && testHashes.has(img.hash)) { toast(`${f.name} is registered as a held-out test image, so it was not added as a calibration reference (evaluation leakage).`, 6000); continue; }
    if (S.refs.some(r => r.hash === img.hash && r.role === role)) continue;
    if (role === 'test') { testHashes.add(img.hash); save('testHashes', [...testHashes]); showHashCount(); const dup = S.refs.find(r => r.hash === img.hash && r.role === 'cal'); if (dup) { dup.role = 'test'; toast(`${f.name} moved from calibration to held-out test.`); } }
    const canvas = imgToCanvas(img); const ref = { id: crypto.randomUUID(), name: f.name, role, mag, hash: img.hash, width: img.width, height: img.height, canvas, profile: null, feat: null };
    S.refs.push(ref); renderRefs(); n++;
    $('#refStatus').textContent = `Analysing ${f.name}…`;
    const a = await pool.run({ type: 'analyze', width: img.width, height: img.height, data: img.data.buffer, opts: { magnification: mag, name: f.name } }, 'analyzed', null, [img.data.buffer]);
    ref.profile = a.profile; ref.feat = a.feat; renderRefs();
  }
  $('#refStatus').textContent = n ? `${n} image(s) added.` : ''; updateProfile(); refreshCompareOptions();
}
const refDrop = $('#refDrop');
['dragenter', 'dragover'].forEach(ev => refDrop.addEventListener(ev, e => { e.preventDefault(); refDrop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => refDrop.addEventListener(ev, () => refDrop.classList.remove('over')));
refDrop.addEventListener('drop', e => { e.preventDefault(); addRefFiles([...e.dataTransfer.files]); });
$('#refFiles').addEventListener('change', e => { addRefFiles([...e.target.files]); e.target.value = ''; });
function renderRefs() {
  const box = $('#refThumbs'); box.replaceChildren(...S.refs.map(r => {
    const th = document.createElement('canvas'); const s = 300 / Math.max(r.width, r.height); th.width = Math.round(r.width * s); th.height = Math.round(r.height * s); th.getContext('2d').drawImage(r.canvas, 0, 0, th.width, th.height);
    const roleSel = h('select', { class: 'mono', style: 'min-height:26px;padding:2px 4px;font-size:11px', onclick: e => e.stopPropagation(), onchange: e => { const v = e.target.value; if (v === 'cal' && testHashes.has(r.hash)) { toast('This image is registered as held-out test; it cannot become a calibration reference.'); e.target.value = 'test'; return; } r.role = v; if (v === 'test') { testHashes.add(r.hash); save('testHashes', [...testHashes]); } renderRefs(); updateProfile(); } }, h('option', { value: 'cal' }, 'calibration'), h('option', { value: 'test' }, 'held-out test')); roleSel.value = r.role;
    return h('div', { class: 'thumb', onclick: () => inspect(r.canvas, r.name) }, th, h('div', { class: 'cap' }, h('b', {}, r.name), h('span', {}, `${r.width}×${r.height} · ${r.mag}× · `, r.profile ? `root ${fmt(r.profile.geometry.thicknessUm, 0)} µm` : 'analysing…'), roleSel), h('button', { class: 'x', title: 'Remove', onclick: e => { e.stopPropagation(); S.refs = S.refs.filter(x => x !== r); renderRefs(); updateProfile(); refreshCompareOptions(); } }, '×'));
  }));
  const rows = S.refs.filter(r => r.profile); if (!rows.length) { $('#refTable').innerHTML = ''; return; }
  const cols = [['Image', p => p.file], ['Role', (p, r) => r.role === 'test' ? 'test' : 'cal'], ['Size', p => `${p.width}×${p.height}`], ['Root µm', p => fmt(p.geometry.thicknessUm, 0)], ['Orient °', p => fmt(p.geometry.orientation, 0)], ['Curv.', p => fmt(p.geometry.curvature, 3)], ['Root %', p => fmt(p.geometry.rootFraction * 100, 0)], ['Cell L×W µm', p => `${fmt(p.cells.lengthUm, 0)}×${fmt(p.cells.widthUm, 0)}`], ['Wall contrast', p => fmt(p.cells.wallContrast, 1)], ['Background', p => p.colour.background.join(',')], ['Tissue', p => p.colour.tissue.join(',')], ['Tissue OD', p => p.colour.odTissue.map(v => fmt(v, 2)).join(' ')], ['Dense OD', p => p.colour.odDense.map(v => fmt(v, 2)).join(' ')], ['Dense %', p => fmt(p.structures.denseFraction * 100, 1)], ['Translucency', p => fmt(p.intensity.translucency, 2)], ['Sat.', p => fmt(p.colour.saturation, 2)], ['Clipped %', p => fmt(p.colour.clippedFraction * 100, 0)], ['Sharpness', p => fmt(p.optics.sharpness, 0)], ['Focus var.', p => fmt(p.optics.focusVariation, 2)], ['Noise σ', p => fmt(p.optics.noiseSigma, 2)], ['Gradient', p => fmt(p.optics.illumination.gradient || 0, 3)], ['Vignetting', p => fmt(p.optics.illumination.vignetting || 0, 3)]];
  $('#refTable').replaceChildren(h('table', { class: 't' }, h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c[0])))), h('tbody', {}, rows.map(r => h('tr', {}, cols.map((c, i) => h('td', { class: i > 2 ? 'n' : '' }, String(c[1](r.profile, r)))))))));
}
function calRefs() { return S.refs.filter(r => r.role === 'cal' && r.profile); }
function updateProfile() {
  const cal = calRefs(); $('#applyProfile').disabled = $('#calibrate').disabled = !cal.length;
  if (!cal.length) { S.profile = null; $('#profileBox').textContent = 'No calibration references yet.'; return; }
  const ag = Analysis.aggregate(cal.map(r => r.profile)); S.profile = ag; const sw = (v) => h('span', { style: `display:inline-block;width:14px;height:14px;border-radius:4px;vertical-align:-2px;border:1px solid #fff3;background:rgb(${v.map(Math.round).join(',')})` });
  const odCol = (v) => v.map(x => 255 * Math.pow(10, -x * 0.9));
  $('#profileBox').replaceChildren(h('div', { class: 'kv' },
    h('b', {}, 'Images'), h('span', {}, `${ag.n} calibration · ${S.refs.filter(r => r.role === 'test').length} held-out test`),
    h('b', {}, 'Resolution'), h('span', {}, ag.resolution.join(', ')),
    h('b', {}, 'Background'), h('span', {}, sw(ag.background), ' ', ag.background.map(v => Math.round(v)).join(', ')),
    h('b', {}, 'Tissue'), h('span', {}, sw(ag.tissue), ' ', ag.tissue.map(v => Math.round(v)).join(', '), ` · translucency ${fmt(ag.translucency.mean)}`),
    h('b', {}, 'Fungal stain'), h('span', {}, sw(odCol(ag.fungusVec)), ` absorbance ${ag.fungusVec.join(' / ')}`),
    h('b', {}, 'Root diameter'), h('span', {}, `${fmt(ag.thicknessUm.mean, 0)} ± ${fmt(ag.thicknessUm.sd, 0)} µm`),
    h('b', {}, 'Cells'), h('span', {}, `${fmt(ag.cellLengthUm.mean, 0)} × ${fmt(ag.cellWidthUm.mean, 0)} µm`),
    h('b', {}, 'Dense structures'), h('span', {}, `${fmt(ag.denseFraction.mean * 100, 1)} % of tissue (± ${fmt(ag.denseFraction.sd * 100, 1)})`),
    h('b', {}, 'Noise / sharpness'), h('span', {}, `σ ${fmt(ag.noiseSigma.mean)} · Laplacian var ${fmt(ag.sharpness.mean, 0)} (focus variation ${fmt(ag.focusVariation.mean)})`),
    h('b', {}, 'Illumination'), h('span', {}, `gradient ${fmt(ag.gradient.mean, 3)} · vignetting ${fmt(ag.vignetting.mean, 3)} · clipped ${fmt(ag.clipped.mean * 100, 0)} %`)));
}
function applyProfileCfg(p) { const pc = Analysis.profileToConfig(p, cfg); Object.assign(cfg.optics, pc.optics); cfg.optics.stain = 'ref'; Object.assign(cfg.bio, pc.bio); cfg.magnification = pc.magnification; return pc; }
$('#applyProfile').addEventListener('click', () => { const cal = calRefs(); applyProfileCfg(S.profile); const r = cal[0]; if (r && cal.every(x => x.width === r.width && x.height === r.height)) { cfg.width = r.width; cfg.height = r.height; } syncControls(); save('cfg', cfg); toast('Reference appearance applied.'); renderSim(false); });
$('#calibrate').addEventListener('click', async () => {
  const st = $('#calibStatus'); st.textContent = 'Calibrating: rendering and re-measuring…'; $('#calibrate').disabled = true;
  try { const r = await pool.run({ type: 'calibrate', cfg: effectiveCfg(Object.assign(Myco.cloneCfg(cfg), { optics: Object.assign(Myco.cloneCfg(cfg.optics), { stain: 'custom' }) })), ref: S.profile, iterations: 4 }, 'calibrated', m => { if (m.type === 'calibProgress') { const l = m.log[m.log.length - 1]; st.textContent = `Iteration ${m.it + 1}/4 · tissue OD ${fmt(l.tissueOD[0])} → ${fmt(l.tissueOD[1])} · dense OD ${fmt(l.denseOD[0])} → ${fmt(l.denseOD[1])} · background ${fmt(l.background[0], 0)} → ${fmt(l.background[1], 0)}`; } });
    Object.assign(cfg.optics, r.optics); cfg.optics.stain = 'ref'; cfg.bio.rootDiameter = r.bio.rootDiameter; syncControls(); save('cfg', cfg); st.textContent += ' · done.'; renderSim(false);
  } catch (e) { st.textContent = 'Calibration failed: ' + e.message; } $('#calibrate').disabled = false;
});
function inspect(canvas, title) { const m = h('div', { class: 'modal' }, h('div', { class: 'mh' }, h('b', {}, title), h('span', { class: 'note' }, `${canvas.width}×${canvas.height} · scroll to zoom, drag to pan`), h('span', { style: 'flex:1' }), h('button', { class: 'btn ghost small', onclick: () => m.remove() }, 'Close')), h('div', { class: 'stage' }, h('div', { class: 'viewer' }, h('canvas')))); document.body.append(m); const v = new Viewer($('.viewer', m)); v.setSource(canvas); const esc = e => { if (e.key === 'Escape') { m.remove(); document.removeEventListener('keydown', esc); } }; document.addEventListener('keydown', esc); }

// ───────────── compare ─────────────
const cmpA = new Viewer($('#cmpA')), cmpB = new Viewer($('#cmpB')); const syncOn = () => $('#cmpSync').checked;
cmpA.peers.push({ v: cmpB, syncOn }); cmpB.peers.push({ v: cmpA, syncOn });
function cmpSources() {
  const o = [['sim', 'Simulator: current image']]; S.refs.forEach(r => o.push(['ref:' + r.id, `${r.role === 'test' ? 'Test' : 'Reference'}: ${r.name}`])); S.gallery.slice(-60).forEach(g => o.push(['gal:' + g.id, `Generated: seed ${g.seed} (${g.scenario || 'custom'})`])); return o;
}
function refreshCompareOptions() { for (const id of ['#cmpLeft', '#cmpRight']) { const sel = $(id); const v = sel.value; sel.replaceChildren(...cmpSources().map(([k, l]) => h('option', { value: k }, l))); if ([...sel.options].some(o => o.value === v)) sel.value = v; else sel.value = id === '#cmpLeft' ? (S.refs[0] ? 'ref:' + S.refs[0].id : 'sim') : 'sim'; } if ($('#cmpLeft').value === 'sim' && $('#cmpRight').value === 'sim' && S.refs[0]) $('#cmpLeft').value = 'ref:' + S.refs[0].id; loadCmp(); }
const galCanvasCache = new Map();
async function cmpCanvas(key) {
  if (key === 'sim') return simCanvas.width ? simCanvas : null; if (key.startsWith('ref:')) { const r = S.refs.find(x => 'ref:' + x.id === key); return r && r.canvas; }
  if (key.startsWith('gal:')) { if (galCanvasCache.has(key)) return galCanvasCache.get(key); const g = S.gallery.find(x => 'gal:' + x.id === key); if (!g) return null; const r = await pool.run({ type: 'single', cfg: g.cfg, seed: g.seed, raw: true }, 'single'); const c = imgToCanvas({ width: r.width, height: r.height, data: r.data }); galCanvasCache.set(key, c); if (galCanvasCache.size > 6) galCanvasCache.delete(galCanvasCache.keys().next().value); return c; }
}
async function loadCmp() {
  const a = await cmpCanvas($('#cmpLeft').value), b = await cmpCanvas($('#cmpRight').value); cmpA.setSource(a, true); cmpB.setSource(b, true); $('#cmpALabel').textContent = $('#cmpLeft').selectedOptions[0] ? $('#cmpLeft').selectedOptions[0].textContent : '—'; $('#cmpBLabel').textContent = $('#cmpRight').selectedOptions[0] ? $('#cmpRight').selectedOptions[0].textContent : '—';
  if (a && b) { const st = (c) => { const s = Analysis.downscale({ width: c.width, height: c.height, data: c.getContext('2d').getImageData(0, 0, c.width, c.height).data }, 256); const m = [0, 0, 0]; for (let i = 0; i < s.data.length; i += 4) for (let k = 0; k < 3; k++) m[k] += s.data[i + k]; return m.map(v => Math.round(v / (s.data.length / 4))); }; const sa = st(a), sb = st(b); $('#cmpStats').textContent = `mean RGB ${sa.join(',')} vs ${sb.join(',')} · ${a.width}×${a.height} vs ${b.width}×${b.height}`; cmpB.syncFrom(cmpA); }
}
$('#cmpLeft').addEventListener('change', loadCmp); $('#cmpRight').addEventListener('change', loadCmp);

// ───────────── gallery (IndexedDB: thumbnails + settings; full images re-render from seed) ─────────────
const DB = (() => { let dbp = null; const open = () => dbp || (dbp = new Promise((res, rej) => { const r = indexedDB.open('mycorrhization', 1); r.onupgradeneeded = () => r.result.createObjectStore('gallery', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); })); const tx = async (mode, f) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction('gallery', mode); const st = t.objectStore('gallery'); const out = f(st); t.oncomplete = () => res(out && out.result !== undefined ? out.result : out); t.onerror = () => rej(t.error); }); }; return { put: (v) => tx('readwrite', s => s.put(v)), all: () => tx('readonly', s => s.getAll()), clear: () => tx('readwrite', s => s.clear()) }; })();
function galRecord(o) { const c = o.cfg; const B = c.bio; return { id: o.id || crypto.randomUUID(), seed: o.seed, cfg: c, scenario: c.scenario || 'custom', stage: o.stage || B.stage, stain: c.optics.stain === 'custom' ? 'custom/ref' : c.optics.stain, mag: c.magnification, colonization: B.stage === 'none' ? 0 : B.colonization, structures: ['arbuscules', 'vesicles', 'intraradical', 'extraradical', 'spores', 'penetration', 'coils'].filter(k => B[k] && B.stage !== 'none'), feat: o.feat || null, flags: o.flags || (o.plausibility || []).map(p => 'biology: ' + p), thumb: o.thumb, size: `${c.width}×${c.height}`, t: Date.now() }; }
function addGallery(o) { const r = galRecord(o); S.gallery.push(r); if (S.gallery.length > 3000) S.gallery.shift(); DB.put(r).catch(() => {}); scheduleGallery(); return r; }
let galT = null; function scheduleGallery() { clearTimeout(galT); galT = setTimeout(renderGallery, 200); }
const thumbURLs = new WeakMap(); const urlOf = (g) => { if (!g.thumb) return ''; let u = thumbURLs.get(g.thumb); if (!u) { u = URL.createObjectURL(g.thumb); thumbURLs.set(g.thumb, u); } return u; };
function galFiltered() {
  const t = $('#fText').value.trim().toLowerCase(), st = $('#fStruct').value, sg = $('#fStage').value, col = $('#fCol').value, stn = $('#fStain').value, mg = $('#fMag').value, q = $('#fQual').value;
  return S.gallery.filter(g => (!t || String(g.seed).includes(t) || g.scenario.toLowerCase().includes(t)) && (!st || g.structures.includes(st)) && (!sg || g.stage === sg) && (!col || (() => { const [a, b] = col.split('-').map(Number); return g.colonization >= a && g.colonization < b; })()) && (!stn || g.stain === stn) && (!mg || String(g.mag) === mg) && (!q || (q === 'ok' ? !g.flags.length : g.flags.length)));
}
function renderGallery() {
  const list = galFiltered(); $('#galCount').textContent = `${list.length} of ${S.gallery.length} images`;
  const stages = new Set(S.gallery.map(g => g.stage)), stains = new Set(S.gallery.map(g => g.stain)), mags = new Set(S.gallery.map(g => g.mag));
  const fill = (sel, vals, lab) => { const v = sel.value; sel.replaceChildren(h('option', { value: '' }, 'Any'), ...[...vals].map(x => h('option', { value: x }, lab ? lab(x) : x))); sel.value = v; };
  fill($('#fStage'), stages, x => Myco.STAGES[x] ? Myco.STAGES[x].label : x); fill($('#fStain'), stains); fill($('#fMag'), mags, x => x + '×');
  $('#galThumbs').replaceChildren(...list.slice(-400).reverse().map(g => h('div', { class: 'thumb', title: 'Open in simulator', onclick: () => openInSim(g) }, h('img', { src: urlOf(g), alt: '', loading: 'lazy' }), h('div', { class: 'cap' }, h('b', {}, `seed ${g.seed}`), h('span', {}, `${g.scenario} · ${Myco.STAGES[g.stage] ? Myco.STAGES[g.stage].label : g.stage}`), h('span', {}, `${g.mag}× · ${g.size} · ${g.stain}`, g.flags.length ? h('span', { class: 'tag flag', title: g.flags.join('\n') }, ' flagged') : null)))));
}
['#fText', '#fStruct', '#fStage', '#fCol', '#fStain', '#fMag', '#fQual'].forEach(id => $(id).addEventListener('input', renderGallery));
function openInSim(g) { cfg = Myco.normalizeConfig(g.cfg); if (cfg.optics.fungusVec) cfg.optics.stain = 'ref'; S.seed = g.seed; $('#seed').value = g.seed; $('#domainRand').checked = false; syncControls(); save('cfg', cfg); $$('.tabs [role=tab]')[0].click(); renderSim(false); }
$('#galClear').addEventListener('click', async () => { if (!confirm('Remove all gallery entries from this browser?')) return; S.gallery = []; await DB.clear(); renderGallery(); });
$('#galZip').addEventListener('click', async () => {
  const list = galFiltered(); if (!list.length) return; if (list.length > 300 && !confirm(`Re-render ${list.length} full-resolution images into a ZIP?`)) return;
  const zw = new Codecs.ZipWriter(); const parts = []; let k = 0; const man = [];
  await Promise.all(list.map(async (g, i) => { const r = await pool.run({ type: 'single', cfg: g.cfg, seed: g.seed, format: 'png' }, 'single'); const name = `myco_${String(i).padStart(5, '0')}_seed${g.seed}.png`; parts.push(...zw.add(name, r.bytes)); man.push({ file: name, seed: g.seed, scenario: g.scenario, config: g.cfg }); k++; $('#galCount').textContent = `Rendering ${k}/${list.length}…`; }));
  parts.push(...zw.add('manifest.jsonl', new TextEncoder().encode(man.map(m => JSON.stringify(m)).join('\n') + '\n'))); parts.push(zw.finish()); download(new Blob(parts), `mycorrhization_gallery_${list.length}.zip`, 'application/zip'); renderGallery();
});

// ───────────── dataset jobs ─────────────
const MIXKEYS = Object.keys(Myco.SCENARIOS); const mixInputs = {};
for (const k of MIXKEYS) { const inp = h('input', { type: 'range', min: 0, max: 10, step: 1, value: load('mix', {})[k] != null ? load('mix', {})[k] : (k === 'hard_negative' || k === 'non_colonized' ? 2 : 1) }); const out = h('output'); const show = () => { out.textContent = inp.value; save('mix', Object.fromEntries(Object.keys(mixInputs).map(x => [x, +mixInputs[x].value]))); }; inp.addEventListener('input', show); mixInputs[k] = inp; $('#mix').append(h('label', { class: 'row' }, h('span', {}, Myco.SCENARIOS[k].label), out, inp)); show(); }
$('#mixEven').addEventListener('click', () => { for (const k of MIXKEYS) { mixInputs[k].value = 1; mixInputs[k].dispatchEvent(new Event('input')); } });
$('#mixZero').addEventListener('click', () => { for (const k of MIXKEYS) { mixInputs[k].value = 0; mixInputs[k].dispatchEvent(new Event('input')); } });
$$('#countSeg button').forEach(b => b.addEventListener('click', () => { $$('#countSeg button').forEach(x => x.setAttribute('aria-pressed', x === b)); $('#dCount').value = b.dataset.n; }));
const dRes = $('#dRes'); dRes.append(h('option', { value: 'sim' }, 'Simulator setting'), ...RESOLUTIONS.map(r => h('option', { value: r.join('x') }, r[0] === 'custom' ? 'Custom (below)' : `${r[0]} × ${r[1]}`)));
const dRand = $('#dRand'); const dRandOut = dRand.previousElementSibling; const showRand = () => dRandOut.textContent = Math.round(dRand.value * 100) + '%'; dRand.addEventListener('input', showRand); showRand();
function buildJob() {
  const base = effectiveCfg(cfg); const rv = dRes.value; if (rv === 'custom') { const m = $('#dCustom').value.match(/(\d+)\D+(\d+)/); if (m) { base.width = +m[1]; base.height = +m[2]; } } else if (rv !== 'sim') { const [w, hh] = rv.split('x').map(Number); base.width = w; base.height = hh; }
  const mix = {}; for (const k of MIXKEYS) if (+mixInputs[k].value > 0) mix[k] = +mixInputs[k].value;
  let profiles = null; const cal = calRefs(); if ($('#dUseRefs').checked && cal.length) { profiles = ($('#perImageProfiles').checked ? cal.map(r => r.profile) : [S.profile]).map(p => { const pc = Analysis.profileToConfig(p, base); return { optics: pc.optics, bio: pc.bio, magnification: pc.magnification }; }); }
  return { v: 1, seed: (+$('#dSeed').value) >>> 0, count: Math.max(1, +$('#dCount').value | 0), format: $('#dFmt').value, quality: 0.95, randomize: +dRand.value, mix, profiles, config: base, prefix: 'myco', partSize: Math.max(10, +$('#dPart').value | 0), dest: $('#dDest').value, created: new Date().toISOString() };
}
const J = { job: null, running: false, paused: false, next: 0, done: 0, part: null, t0: 0, dir: null };
function manifestLine(m) { return JSON.stringify({ file: m.file, index: m.index, seed: m.seed, scenario: m.cfg.scenario, stage_requested: m.cfg.bio.stage, stage_realised: m.stage, config: m.cfg, quality_flags: m.flags }) + '\n'; }
async function startJob(job, resumeFrom) {
  if (J.running) return; J.job = job; J.next = resumeFrom || 0; J.done = J.next; J.running = true; J.paused = false; J.t0 = performance.now(); J.startDone = J.done;
  if (job.dest === 'folder') { if (!window.showDirectoryPicker) { toast('Folder output needs Chrome or Edge; using ZIP downloads.'); job.dest = 'zip'; } else { try { J.dir = await window.showDirectoryPicker({ mode: 'readwrite' }); } catch (e) { J.running = false; return; } } }
  save('job', { job, next: J.next }); setJobButtons();
  const ext = job.format === 'tiff' ? 'tif' : job.format === 'jpeg' ? 'jpg' : 'png';
  const nameOf = (i) => `${job.prefix}_${String(i).padStart(7, '0')}.${ext}`;
  const galEvery = Math.max(1, Math.ceil(job.count / 400));
  while (J.next < job.count && J.running) {
    const partStart = J.next, partEnd = Math.min(job.count, partStart + job.partSize); const zw = job.dest === 'zip' ? new Codecs.ZipWriter() : null; const chunks = []; let man = '';
    const results = new Map(); let written = partStart; const inflight = new Set();
    const flushOrdered = async () => { while (results.has(written)) { const r = results.get(written); results.delete(written); const name = nameOf(r.index); if (zw) chunks.push(...zw.add(name, r.bytes)); else { let exists = false; try { await J.dir.getFileHandle(name); exists = r.skip; } catch (e) { /* new */ } if (!exists) { const fh = await J.dir.getFileHandle(name, { create: true }); const ws = await fh.createWritable(); await ws.write(r.bytes); await ws.close(); } } man += manifestLine({ file: name, index: r.index, seed: r.seed, cfg: r.cfg, stage: r.stage, flags: r.plausibility }); written++; } };
    for (let i = partStart; i < partEnd && J.running; i++) {
      while (J.paused && J.running) await new Promise(r => setTimeout(r, 250));
      while (inflight.size >= pool.ws.length * 2) await Promise.race(inflight);
      if (!J.running) break;
      if (J.dir) { try { await J.dir.getFileHandle(nameOf(i)); results.set(i, { index: i, skip: true, bytes: null, seed: null, cfg: Myco.datasetItemConfig(job.config, job, i), stage: null, plausibility: [] }); results.get(i).seed = results.get(i).cfg.seed; J.done++; await flushOrdered(); J.next = i + 1; continue; } catch (e) { /* not there yet */ } }
      const wantThumb = i % galEvery === 0;
      const p = pool.run({ type: 'item', base: job.config, job, index: i, thumbs: wantThumb, features: wantThumb }, 'item').then(async r => { results.set(r.index, r); J.done++; if (wantThumb) addGallery({ seed: r.seed, cfg: r.cfg, thumb: r.thumb, feat: r.feat, plausibility: r.plausibility, stage: r.stage }); updateJobStat(); await flushOrdered(); }).catch(e => { if (!String(e).includes('cancelled')) console.error(e); }).finally(() => inflight.delete(p));
      inflight.add(p); J.next = i + 1;
    }
    await Promise.all(inflight); await flushOrdered();
    if (written < partEnd) break; // stopped mid-part: the partial part is discarded; resume restarts it
    const partName = `${job.prefix}_${String(partStart).padStart(7, '0')}-${String(partEnd - 1).padStart(7, '0')}`;
    if (zw) { chunks.push(...zw.add('manifest.jsonl', new TextEncoder().encode(man))); chunks.push(...zw.add('job.json', new TextEncoder().encode(JSON.stringify(job, null, 1)))); chunks.push(zw.finish()); download(new Blob(chunks), partName + '.zip', 'application/zip'); }
    else { const fh = await J.dir.getFileHandle(`manifest_${partName}.jsonl`, { create: true }); const ws = await fh.createWritable(); await ws.write(man); await ws.close(); if (partStart === 0) { const jf = await J.dir.getFileHandle('job.json', { create: true }); const w2 = await jf.createWritable(); await w2.write(JSON.stringify(job, null, 1)); await w2.close(); } }
    save('job', { job, next: partEnd }); J.next = partEnd; J.done = partEnd;
  }
  const finished = J.next >= job.count && J.running; J.running = false; setJobButtons(); updateJobStat(); if (finished) { save('job', null); $('#dNote').textContent = `Finished ${job.count.toLocaleString()} images.`; } else $('#dNote').textContent = `Stopped at ${J.next.toLocaleString()} / ${job.count.toLocaleString()}. Resume continues from image ${load('job', { next: 0 }).next.toLocaleString()}.`;
  checkResume();
}
function updateJobStat() { if (!J.job) return; const el = (performance.now() - J.t0) / 1000; const rate = (J.done - J.startDone) / Math.max(el, 0.01); const left = (J.job.count - J.done) / Math.max(rate, 1e-6); $('#dBar').style.width = (J.done / J.job.count * 100) + '%'; $('#dStat').textContent = `${J.done.toLocaleString()} / ${J.job.count.toLocaleString()} · ${rate.toFixed(2)} img/s · ETA ${left > 3600 ? (left / 3600).toFixed(1) + ' h' : left > 60 ? (left / 60).toFixed(0) + ' min' : left.toFixed(0) + ' s'}`; }
function setJobButtons() { $('#dStart').disabled = J.running; $('#dPause').disabled = $('#dStop').disabled = !J.running; $('#dPause').textContent = J.paused ? 'Continue' : 'Pause'; }
$('#dStart').addEventListener('click', () => { const job = buildJob(); if (job.count > 20000 && job.dest === 'zip') $('#dNote').textContent = 'Tip: for very large runs choose “A folder” (no ZIP limits) or the Python backend.'; startJob(job, 0); });
$('#dPause').addEventListener('click', () => { J.paused = !J.paused; setJobButtons(); });
$('#dStop').addEventListener('click', () => { J.running = false; pool.cancelQueued(j => j.msg.type === 'item'); });
function checkResume() { const s = load('job', null); const b = $('#dResume'); b.hidden = !(s && s.job && s.next < s.job.count) || J.running; if (!b.hidden) b.textContent = `Resume previous job (${s.next.toLocaleString()} / ${s.job.count.toLocaleString()})`; }
$('#dResume').addEventListener('click', () => { const s = load('job', null); if (s) startJob(s.job, s.next); });
checkResume();

// ───────────── Python backend link ─────────────
const gpuHdr = () => ({ 'X-Myco-Key': S.gpu.key });
async function gpuFetch(path, opts) { const r = await fetch(S.gpu.url.replace(/\/$/, '') + path, Object.assign({}, opts, { headers: Object.assign({}, gpuHdr(), (opts || {}).headers || {}) })); if (!r.ok) throw new Error(`${r.status} ${await r.text()}`); return r; }
$('#gpuStrength').addEventListener('input', e => $('#gpuStrengthOut').textContent = (+e.target.value).toFixed(2));
$('#gpuTest').addEventListener('click', async () => { S.gpu.url = $('#gpuUrl').value.trim(); S.gpu.key = $('#gpuKey').value; save('gpuUrl', S.gpu.url); try { const r = await (await gpuFetch('/health')).json(); $('#gpuJobs').textContent = `Connected: ${r.device || 'cpu'} · ${r.workers} workers · engine ${r.engine} · refinement ${r.refine ? 'available' : 'not installed'}`; $('#gpuSubmit').disabled = false; } catch (e) { $('#gpuJobs').textContent = 'Could not connect: ' + e.message; $('#gpuSubmit').disabled = true; } });
$('#gpuSubmit').addEventListener('click', async () => {
  const job = buildJob(); job.refine = $('#gpuRefine').checked ? { strength: +$('#gpuStrength').value } : null;
  try { const r = await (await gpuFetch('/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(job) })).json(); pollGpu(r.id); } catch (e) { toast('Backend refused the job: ' + e.message); }
});
async function pollGpu(id) {
  const line = h('div', {}, `Job ${id}: queued`); $('#gpuJobs').append(line);
  for (;;) { await new Promise(r => setTimeout(r, 2000)); let s; try { s = await (await gpuFetch('/jobs/' + id)).json(); } catch (e) { line.textContent = `Job ${id}: ${e.message}`; continue; }
    line.replaceChildren(`Job ${id}: ${s.state} · ${s.done.toLocaleString()} / ${s.count.toLocaleString()}${s.refined ? ` · refined ${s.refined}` : ''}${s.error ? ' · ' + s.error : ''} `, s.done > 0 ? h('button', { class: 'btn ghost small', onclick: async () => { const b = await (await gpuFetch(`/jobs/${id}/download`)).blob(); download(b, `myco_backend_${id}.zip`, 'application/zip'); } }, 'Download ZIP') : '', ['running', 'queued'].includes(s.state) ? h('button', { class: 'btn ghost small', onclick: () => gpuFetch(`/jobs/${id}/cancel`, { method: 'POST' }) }, 'Cancel') : '');
    if (['done', 'failed', 'cancelled'].includes(s.state)) break; }
}
(() => { const p = new URLSearchParams(location.search); const u = p.get('backend') || load('gpuUrl', ''); if (u) $('#gpuUrl').value = u; const k = location.hash.match(/key=([^&]+)/); if (k) { $('#gpuKey').value = decodeURIComponent(k[1]); history.replaceState(null, '', location.pathname + location.search); if (u) setTimeout(() => $('#gpuTest').click(), 500); } })();

// ───────────── quality assessment ─────────────
$('#qRun').addEventListener('click', async () => {
  const refSet = S.refs.filter(r => r.role === $('#qRef').value && r.feat); const st = $('#qStatus');
  if (!refSet.length) { st.textContent = $('#qRef').value === 'test' ? 'No held-out test images loaded.' : 'Load calibration references on the References tab first.'; return; }
  let gen = [];
  if ($('#qSrc').value === 'gallery') gen = S.gallery.filter(g => g.feat).slice(-400);
  else { const n = clamp(+$('#qN').value | 0, 4, 400); const job = buildJob(); job.count = n; job.seed = (Math.random() * 2 ** 31) >>> 0; const base = Object.assign(Myco.cloneCfg(job.config), { width: Math.min(job.config.width, 1024), height: Math.round(Math.min(job.config.width, 1024) * job.config.height / job.config.width) }); let k = 0;
    gen = await Promise.all(Array.from({ length: n }, (_, i) => pool.run({ type: 'item', base, job: Object.assign({}, job, { format: 'jpeg' }), index: i, thumbs: true, features: true }, 'item').then(r => { k++; st.textContent = `Generating ${k}/${n}…`; return addGallery({ seed: r.seed, cfg: r.cfg, thumb: r.thumb, feat: r.feat, plausibility: r.plausibility, stage: r.stage }); }))); }
  if (gen.length < 2) { st.textContent = 'Need at least two generated images.'; return; }
  st.textContent = 'Computing metrics…'; await new Promise(r => setTimeout(r, 30));
  const res = Analysis.compareSets(refSet.map(r => r.feat), gen.map(g => g.feat), gen.map(g => ({ plausibility: (g.flags || []).filter(f => f.startsWith('biology: ')).map(f => f.slice(9)) })));
  res.flags.forEach((f, i) => { gen[i].flags = f; DB.put(gen[i]).catch(() => {}); });
  const kv = [['Reference images', res.nRef], ['Generated images', res.nGen], ['Colour-histogram similarity', res.histogramSimilarity != null ? fmt(res.histogramSimilarity, 3) + ' (1 = identical)' : '—'], ['Fréchet distance (microscopy embedding)', res.frechet != null ? fmt(res.frechet, 2) : 'needs ≥ 2 references'], ['Kernel distance (KID estimator)', res.kid != null ? fmt(res.kid, 4) : '—'], ['Diversity (generated)', fmt(res.diversity, 3) + (res.refDiversity ? ` vs references ${fmt(res.refDiversity, 3)}` : '')], ['Flagged', `${res.flags.filter(f => f.length).length} of ${res.nGen}`]];
  $('#qSummary').replaceChildren(h('div', { class: 'kv' }, kv.flatMap(([k, v]) => [h('b', {}, k), h('span', { class: 'mono' }, String(v))])), h('p', { class: 'note', style: 'margin-top:8px' }, 'Visual-similarity metrics only. Biological plausibility of the simulation is not experimentally verified biological correctness; confirm with expert assessment.'));
  const names = { colour: 'Colour', staining: 'Staining (OD)', texture: 'Local texture', spatialFrequency: 'Spatial frequency', edges: 'Edges & sharpness', rootMorphology: 'Root morphology', denseStructures: 'Dense / fungal structures', tone: 'Contrast & saturation' };
  $('#qGroups').replaceChildren(...Object.entries(res.groups || {}).map(([k, v]) => h('div', { class: 'gbar' }, h('span', {}, names[k] || k), h('div', { class: 'meter' + (v > 2 ? ' b' : v > 1 ? ' w' : '') }, h('i', { style: `width:${Math.min(100, v / 3 * 100)}%` })), h('span', { class: 'mono' }, fmt(v, 2)))));
  const fl = gen.map((g, i) => [g, res.flags[i]]).filter(x => x[1].length);
  $('#qFlags').replaceChildren(...(fl.length ? fl.map(([g, f]) => h('div', { class: 'thumb', onclick: () => openInSim(g), title: f.join('\n') }, h('img', { src: urlOf(g), alt: '' }), h('div', { class: 'cap' }, h('b', {}, 'seed ' + g.seed), ...f.map(x => h('span', {}, x))))) : [h('p', { class: 'note' }, 'No image was flagged.')]));
  st.textContent = 'Done.'; renderGallery();
});

// ───────────── boot ─────────────
$('#docs').innerHTML = typeof DOCS_HTML === 'string' ? DOCS_HTML : '';
buildControls(); updatePoolStat();
DB.all().then(list => { S.gallery = (list || []).sort((a, b) => a.t - b.t); renderGallery(); }).catch(() => {});
renderSim(true).then(() => renderSim(false));
})();
