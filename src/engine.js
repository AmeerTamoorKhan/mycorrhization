/* Mycorrhization engine: biology-aware scene generation + physically inspired brightfield rendering.
   Pure JS, no DOM. Runs in the page, in Web Workers and in Node (tools/render_cli.js).
   All biological geometry is in micrometres; the renderer converts to pixels.
   Output is a microscopy image only: no masks, labels or overlays are ever produced. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Myco = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
const VERSION = '1.0.0';
const TAU = Math.PI * 2;

// ───────────────────────── hashing, RNG, noise ─────────────────────────
function mix32(h) { h = Math.imul(h ^ (h >>> 16), 0x7feb352d); h = Math.imul(h ^ (h >>> 15), 0x846ca68b); return (h ^ (h >>> 16)) >>> 0; }
function hash3(a, b, c) { return mix32((mix32((mix32((a | 0) ^ 0x2545f491) + (b | 0)) | 0) + Math.imul(c | 0, 0x9e3779b1)) | 0); }
function strHash(s) { s = String(s); let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return mix32(h); }
const U32 = 1 / 4294967296;
class RNG {
  constructor(seed) { this.s = [mix32(seed ^ 0xa3c59ac3), mix32(seed + 0x9e3779b9), mix32(seed ^ 0x6c8e9cf5), mix32(seed + 0x7f4a7c15)]; for (let i = 0; i < 12; i++) this.u32(); }
  u32() { const s = this.s; const t = (((s[0] + s[1]) | 0) + s[3]) | 0; s[3] = (s[3] + 1) | 0; s[0] = s[1] ^ (s[1] >>> 9); s[1] = (s[2] + (s[2] << 3)) | 0; s[2] = (s[2] << 21) | (s[2] >>> 11); s[2] = (s[2] + t) | 0; return t >>> 0; }
  next() { return this.u32() * U32; }
  range(a, b) { return a + (b - a) * this.next(); }
  int(a, b) { return a + Math.floor(this.next() * (b - a + 1)); }
  chance(p) { return this.next() < p; }
  norm() { let u = 0, v = 0; while (u === 0) u = this.next(); v = this.next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v); }
  pick(a) { return a[Math.floor(this.next() * a.length)]; }
  wpick(obj) { let t = 0; for (const k in obj) t += Math.max(0, obj[k]); let r = this.next() * t; for (const k in obj) { r -= Math.max(0, obj[k]); if (r <= 0) return k; } return Object.keys(obj)[0]; }
  fork(tag) { return new RNG(hash3(this.u32(), strHash(tag), 77)); }
  jit(x, amt) { return x * (1 + amt * (this.next() * 2 - 1)); }
}
function h01(x, y, s) { return hash3(x, y, s) * U32; }
function vnoise2(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = h01(xi, yi, s), b = h01(xi + 1, yi, s), c = h01(xi, yi + 1, s), d = h01(xi + 1, yi + 1, s);
  const ab = a + (b - a) * u; return ab + (c + (d - c) * u - ab) * v;
}
function fbm2(x, y, s, oct) { let a = 0, amp = 1, f = 1, n = 0; for (let i = 0; i < oct; i++) { a += amp * (vnoise2(x * f, y * f, s + i * 131) * 2 - 1); n += amp; amp *= 0.5; f *= 2.03; } return a / n; }
function noise1(x, s) { const xi = Math.floor(x), xf = x - xi, u = xf * xf * (3 - 2 * xf); const a = h01(xi, 0, s), b = h01(xi + 1, 0, s); return (a + (b - a) * u) * 2 - 1; }
function fbm1(x, s, oct) { let a = 0, amp = 1, f = 1, n = 0; for (let i = 0; i < oct; i++) { a += amp * noise1(x * f, s + i * 17); n += amp; amp *= 0.5; f *= 2.1; } return a / n; }
// fast approximately Gaussian deviate from a hash (Irwin-Hall of 4 bytes), unit variance
function gHash(x, y, c) { const h = hash3(x, y, c); return (((h & 255) + ((h >>> 8) & 255) + ((h >>> 16) & 255) + (h >>> 24)) - 510) * 0.006767; }
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ───────────────────────── configuration ─────────────────────────
const STAGES = {
  none:         { label: 'Non-colonized root', erh: 0, hp: 0, entry: 0, irh: 0, arb: 0, ves: 0, ext: 0, age: [0, 0] },
  approach:     { label: 'External fungal approach', erh: 1, hp: 0, entry: 0, irh: 0, arb: 0, ves: 0, ext: 0, age: [0, 0] },
  attachment:   { label: 'Root attachment (hyphopodia)', erh: 1, hp: 1, entry: 0, irh: 0, arb: 0, ves: 0, ext: 0, age: [0, 0] },
  penetration:  { label: 'Initial penetration', erh: 1, hp: 1, entry: 1, irh: 0.1, arb: 0, ves: 0, ext: 0.08, age: [0, 0] },
  early:        { label: 'Early intraradical hyphae', erh: 0.9, hp: 1, entry: 1, irh: 0.45, arb: 0, ves: 0, ext: 0.25, age: [0, 0] },
  network:      { label: 'Hyphal network expansion', erh: 0.8, hp: 0.8, entry: 1, irh: 0.9, arb: 0.06, ves: 0, ext: 0.55, age: [0, 0.2] },
  initial_arb:  { label: 'Initial arbuscule development', erh: 0.8, hp: 0.8, entry: 1, irh: 0.9, arb: 0.55, ves: 0, ext: 0.6, age: [0, 0.45] },
  mature_arb:   { label: 'Mature arbuscules', erh: 0.7, hp: 0.6, entry: 1, irh: 1, arb: 1, ves: 0.15, ext: 0.75, age: [0.3, 0.92] },
  vesicles:     { label: 'Vesicle formation', erh: 0.7, hp: 0.5, entry: 1, irh: 1, arb: 0.7, ves: 1, ext: 0.8, age: [0.35, 1.0] },
  extensive:    { label: 'Extensive colonization', erh: 0.9, hp: 0.6, entry: 1, irh: 1, arb: 1, ves: 0.8, ext: 1, age: [0.1, 1.05] },
  degeneration: { label: 'Arbuscule degeneration', erh: 0.6, hp: 0.4, entry: 1, irh: 0.8, arb: 0.85, ves: 1, ext: 0.85, age: [0.85, 1.25] },
  mixed:        { label: 'Mixed developmental stages', erh: 0.8, hp: 0.6, entry: 1, irh: 1, arb: 0.9, ves: 0.7, ext: 0.85, age: [0, 1.25] },
};
const STAGE_KEYS = Object.keys(STAGES);
const DISTRIBUTIONS = ['sparse', 'localized', 'patchy', 'clustered', 'distributed', 'continuous', 'mixed', 'regional'];
const MORPHOTYPES = { arum: 'Arum-type', paris: 'Paris-type', intermediate: 'Intermediate' };
const GEOMETRIES = ['auto', 'straight', 'curved', 'tip', 'fragment', 'lateral', 'overlap', 'multiple'];
// stain absorbance spectra (relative OD in R,G,B) — fungal chitin binds strongly, plant tissue weakly
// vec = stain bound to fungal chitin (dense, dark); tvec = the same dye bound weakly to plant tissue (lighter, shifted hue)
// trypan defaults are calibrated on the 'Ajay' trypan-blue reference set (violet-black fungi, cyan-blue tissue, clipped white background)
const STAINS = {
  trypan:    { label: 'Trypan blue', vec: [0.95, 0.86, 0.52], tvec: [1.0, 0.52, 0.02] },
  ink:       { label: 'Ink–vinegar (blue-black)', vec: [0.9, 0.84, 0.6], tvec: [0.95, 0.72, 0.3] },
  fuchsin:   { label: 'Acid fuchsin', vec: [0.32, 1.0, 0.55], tvec: [0.22, 1.0, 0.5] },
  chlorazol: { label: 'Chlorazol black E', vec: [0.82, 0.8, 0.7], tvec: [0.75, 0.7, 0.55] },
  custom:    { label: 'Custom colour', vec: null, tvec: null },
};
function hexToRgb(h) { h = String(h || '#2b4c9c').replace('#', ''); if (h.length === 3) h = h.split('').map(c => c + c).join(''); const n = parseInt(h, 16) || 0; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function stainVecFromColor(hex) { // a dye that looks like `hex` when moderately dense: OD ∝ -log10(transmission)
  const c = hexToRgb(hex).map(v => clamp(v / 255, 0.03, 0.985)); const od = c.map(v => -Math.log10(v)); const m = Math.max(...od) || 1; return od.map(v => v / m);
}

function defaultConfig() {
  return {
    width: 1024, height: 768, magnification: 10, seed: 1,
    bio: {
      morphotype: 'arum', stage: 'mature_arb', colonization: 0.55, distribution: 'patchy',
      arbuscules: true, vesicles: true, intraradical: true, extraradical: true, spores: true, penetration: true, coils: true,
      arbDensity: 0.6, arbMaturity: 0.6, vesDensity: 0.35, vesSize: 0.5, irhDensity: 0.55, erhDensity: 0.3,
      branching: 0.6, coilFreq: 0.3, sporeDensity: 0.12, penetrationFreq: 0.35,
      rootComplexity: 0.6, rootGeometry: 'auto', rootAge: 'mature', rootDiameter: 260, rootHairs: 0.25, randomness: 0.5,
      negatives: 0.35,
      neg: { darkTissue: 0.5, hairs: 0.5, roundBodies: 0.5, pigment: 0.35, damage: 0.3, debris: 0.4, precipitate: 0.45, bubbles: 0.25, folds: 0.3, overlap: 0.25, oof: 0.5, nonAM: 0.15, dse: 0.1, dust: 0.5 },
    },
    optics: {
      stain: 'trypan', customStain: '#2b4c9c', stainIntensity: 0.6, stainEvenness: 0.7, bgStain: 0.3, destain: 0,
      transparency: 0.6, illumination: 0.8, exposure: 0, contrast: 1, saturation: 1, colorTemp: 0.5, tint: 0,
      focus: 0.3, dof: 1, blur: 0.25, noise: 0.3, vignetting: 0.25, gradient: 0.2, background: 1.0, bgTone: 0.5,
      artefacts: 0.35, chromatic: 0.25, sharpen: 0.3,
    },
  };
}
function deepMerge(a, b) { if (!b || typeof b !== 'object') return a; for (const k in b) { const v = b[k]; if (v && typeof v === 'object' && !Array.isArray(v) && !(ArrayBuffer.isView(v))) { if (!a[k] || typeof a[k] !== 'object') a[k] = {}; deepMerge(a[k], v); } else if (v !== undefined) a[k] = v; } return a; }
function cloneCfg(c) { return JSON.parse(JSON.stringify(c)); }
function normalizeConfig(cfg) { return deepMerge(defaultConfig(), cloneCfg(cfg || {})); }

// Dataset scenario presets (used by batch distributions and the generation panel)
const SCENARIOS = {
  non_colonized:      { label: 'Non-colonized roots', bio: { stage: 'none', colonization: 0 } },
  early:              { label: 'Early colonization', pick: ['approach', 'attachment', 'penetration', 'early'], bio: { colonization: 0.35, distribution: 'localized' } },
  arbuscule_dominant: { label: 'Arbuscule-dominant', bio: { stage: 'mature_arb', arbDensity: 0.85, vesDensity: 0.08, colonization: 0.7, morphotype: 'arum' } },
  vesicle_dominant:   { label: 'Vesicle-dominant', bio: { stage: 'vesicles', vesDensity: 0.85, arbDensity: 0.2, colonization: 0.6 } },
  hyphal_network:     { label: 'Hyphal networks', bio: { stage: 'network', irhDensity: 0.85, erhDensity: 0.6, colonization: 0.6 } },
  mixed:              { label: 'Mixed fungal structures', bio: { stage: 'mixed', distribution: 'mixed', colonization: 0.65 } },
  paris:              { label: 'Paris-type', bio: { morphotype: 'paris', coilFreq: 0.8, stage: 'mature_arb', colonization: 0.6 } },
  arum:               { label: 'Arum-type', bio: { morphotype: 'arum', stage: 'mature_arb', colonization: 0.6 } },
  degenerating:       { label: 'Degenerating structures', bio: { stage: 'degeneration', colonization: 0.6 } },
  hard_negative:      { label: 'Difficult negatives', bio: { stage: 'none', colonization: 0, negatives: 0.95 }, hardNeg: true },
};
function applyScenario(cfg, name, rng) {
  const s = SCENARIOS[name]; if (!s) return cfg; const c = cloneCfg(cfg);
  deepMerge(c.bio, cloneCfg(s.bio || {}));
  if (s.pick) c.bio.stage = rng.pick(s.pick);
  if (s.hardNeg) { const n = c.bio.neg; for (const k in n) n[k] = clamp(n[k] + rng.range(0.2, 0.6), 0, 1); c.bio.rootHairs = rng.range(0.3, 0.9); c.optics.bgStain = rng.range(0.3, 0.8); }
  c.scenario = name; return c;
}

// Domain randomization: controlled variation of biology and optics around the configured centre.
function randomizeConfig(cfg, rng, amount) {
  const c = cloneCfg(cfg), a = clamp(amount, 0, 1); if (a <= 0) return c;
  const j = (v, s, lo, hi) => clamp(v + rng.norm() * s * a, lo, hi);
  const B = c.bio, O = c.optics;
  for (const k of ['arbDensity', 'arbMaturity', 'vesDensity', 'vesSize', 'irhDensity', 'erhDensity', 'branching', 'coilFreq', 'sporeDensity', 'penetrationFreq', 'rootComplexity', 'rootHairs', 'colonization']) B[k] = j(B[k], 0.12, 0, 1);
  B.rootDiameter = clamp(B.rootDiameter * Math.exp(rng.norm() * 0.25 * a), 90, 900);
  O.stainIntensity = j(O.stainIntensity, 0.15, 0.05, 1); O.stainEvenness = j(O.stainEvenness, 0.15, 0, 1); O.bgStain = j(O.bgStain, 0.15, 0, 1);
  O.transparency = j(O.transparency, 0.12, 0, 1); O.exposure = j(O.exposure, 0.25, -2, 2); O.contrast = j(O.contrast, 0.1, 0.5, 1.8);
  O.saturation = j(O.saturation, 0.12, 0, 2); O.colorTemp = j(O.colorTemp, 0.15, 0, 1); O.tint = j(O.tint || 0, 0.1, -1, 1); O.focus = j(O.focus, 0.12, 0, 1);
  O.dof = clamp(O.dof * Math.exp(rng.norm() * 0.3 * a), 0.2, 5); O.blur = j(O.blur, 0.12, 0, 1); O.noise = j(O.noise, 0.12, 0, 1);
  O.vignetting = j(O.vignetting, 0.12, 0, 1); O.gradient = j(O.gradient, 0.12, 0, 1); O.background = j(O.background, 0.08, 0, 1); O.bgTone = j(O.bgTone, 0.12, 0, 1);
  O.chromatic = j(O.chromatic, 0.1, 0, 1); O.sharpen = j(O.sharpen, 0.12, 0, 1); O.artefacts = j(O.artefacts, 0.12, 0, 1);
  return c;
}

// ───────────────────────── frame / optics constants ─────────────────────────
const OBJECTIVES = { 4: 0.1, 5: 0.12, 10: 0.25, 20: 0.4, 40: 0.65, 63: 0.8 };
function frameFor(cfg) {
  const W = cfg.width | 0, H = cfg.height | 0, mag = +cfg.magnification || 10;
  const fieldW = 10270 / mag; // µm across the image width (calibrated: 10× ≈ 1.03 mm field, 2592 px ≈ 0.40 µm/px)
  const upp = fieldW / W; const NA = OBJECTIVES[mag] || clamp(0.025 * mag, 0.08, 0.9);
  return { W, H, mag, upp, fieldW, fieldH: upp * H, NA };
}

// ───────────────────────── root geometry ─────────────────────────
function makeCenterline(rng, F, opts) {
  // a gently curving centerline through (cx, cy) with heading phi; sampled every ds µm
  const { cx, cy, phi, curv, wig, wigL, lenB, lenF } = opts; const ds = Math.max(3, F.upp * 2.5);
  const nB = Math.ceil(lenB / ds), nF = Math.ceil(lenF / ds), n = nB + nF + 1; const pts = new Float64Array(n * 2);
  const sd = rng.u32() & 0xffff;
  const heading = s => phi + curv * s + wig * fbm1(s / wigL, sd, 2);
  let x = cx, y = cy; pts[nB * 2] = x; pts[nB * 2 + 1] = y;
  for (let i = 1; i <= nF; i++) { const h = heading((i - 0.5) * ds); x += Math.cos(h) * ds; y += Math.sin(h) * ds; pts[(nB + i) * 2] = x; pts[(nB + i) * 2 + 1] = y; }
  x = cx; y = cy;
  for (let i = 1; i <= nB; i++) { const h = heading(-(i - 0.5) * ds); x -= Math.cos(h) * ds; y -= Math.sin(h) * ds; pts[(nB - i) * 2] = x; pts[(nB - i) * 2 + 1] = y; }
  return { pts, n, ds, u0: -nB * ds };
}
function rootPos(R, u, out) { // centre point, tangent and left normal at arclength u
  const t = (u - R.cl.u0) / R.cl.ds; const n = R.cl.n; let i = Math.floor(t); i = clamp(i, 0, n - 2); const f = clamp(t - i, -50, 50);
  const p = R.cl.pts, x0 = p[i * 2], y0 = p[i * 2 + 1], x1 = p[i * 2 + 2], y1 = p[i * 2 + 3];
  let tx = x1 - x0, ty = y1 - y0; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
  out[0] = x0 + (x1 - x0) * f; out[1] = y0 + (y1 - y0) * f; out[2] = tx; out[3] = ty; return out;
}
const _rp = new Float64Array(4);
function rootXY(R, u, v) { rootPos(R, u, _rp); return [_rp[0] - _rp[3] * v, _rp[1] + _rp[2] * v]; }
function rootAngle(R, u) { rootPos(R, u, _rp); return Math.atan2(_rp[3], _rp[2]); }
function xyToRoot(R, x, y) { // nearest centreline point → {u, v}
  const p = R.cl.pts, n = R.cl.n; let best = 1e18, bi = 0;
  for (let i = 0; i < n; i += 4) { const dx = p[i * 2] - x, dy = p[i * 2 + 1] - y, d = dx * dx + dy * dy; if (d < best) { best = d; bi = i; } }
  let lo = Math.max(0, bi - 5), hi = Math.min(n - 2, bi + 5); best = 1e18; let bu = 0, bv = 0;
  for (let i = lo; i <= hi; i++) {
    const x0 = p[i * 2], y0 = p[i * 2 + 1], tx = p[i * 2 + 2] - x0, ty = p[i * 2 + 3] - y0, L = Math.hypot(tx, ty) || 1;
    const a = clamp(((x - x0) * tx + (y - y0) * ty) / L, 0, L), qx = x0 + tx / L * a, qy = y0 + ty / L * a, d = (x - qx) ** 2 + (y - qy) ** 2;
    if (d < best) { best = d; bu = R.cl.u0 + i * R.cl.ds + a; bv = (-(ty / L) * (x - x0) + (tx / L) * (y - y0)); }
  }
  return { u: bu, v: bv };
}
function rootRadius(R, u) {
  let r = R.R0 * (1 + R.rVar * fbm1(u / 380, R.sd + 5, 2));
  if (R.tipU != null) { const d = R.tipU - u; if (d <= 0) return 0; const tl = R.R0 * 1.6; if (d < tl) r *= Math.sqrt(d / tl) * (0.92 + 0.08 * d / tl); }
  if (R.startU != null) { const d = u - R.startU; if (d <= 0) return 0; const tl = R.R0 * 0.6; if (d < tl) r *= 0.55 + 0.45 * d / tl; }
  if (R.cutU != null && u > R.cutU + R.R0 * 0.25 * fbm1(0, R.sd + 9, 1)) return 0;
  return r;
}

// cell lattice on a cylindrical shell: files in θ, cells in u
function makeShell(rng, R, spec, uA, uB) {
  const circ = TAU * spec.rho * R.R0; const nf = Math.max(6, Math.round(circ / spec.cw));
  const w = new Float64Array(nf); let tot = 0; for (let i = 0; i < nf; i++) { w[i] = Math.max(0.35, 1 + spec.irr * rng.norm() * 0.32); tot += w[i]; }
  const th = new Float32Array(nf + 1); const off = rng.range(0, TAU); th[0] = off - Math.PI; for (let i = 0; i < nf; i++) th[i + 1] = th[i] + w[i] / tot * TAU;
  const cells = [], tilt = new Float32Array(nf), gap = new Float32Array(nf);
  for (let f = 0; f < nf; f++) {
    const arr = []; let u = uA - rng.range(0, spec.cl * 1.5);
    while (u < uB) { arr.push(u); const dTip = R.tipU != null ? Math.max(0, R.tipU - u) : 1e9; const elong = spec.mer ? smooth(0, spec.mer, dTip) : 1; const L = lerp(spec.cw * 0.55, spec.cl, elong); u += Math.max(4, L * (1 + spec.irr * 0.38 * rng.norm())); }
    arr.push(u); cells.push(Float32Array.from(arr)); tilt[f] = rng.norm() * 0.22 * spec.irr; gap[f] = rng.chance(spec.gapP) ? rng.range(0.4, 2.2) : 0;
  }
  return { ...spec, nf, th, cells, tilt, gap, sd: rng.u32() & 0xffff, wobA: spec.wob * (TAU / nf), id: spec.id };
}
function shellWob(S, u) { return S.wobA * fbm1(u / 260, S.sd, 2); }
function bsearch(a, x, lo, hi) { while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a[m] <= x) lo = m; else hi = m; } return lo; }
function findFile(S, theta) { let t = theta - S.th[0]; t -= Math.floor(t / TAU) * TAU; t += S.th[0]; return bsearch(S.th, t, 0, S.nf); }
function wrapTheta(S, theta) { let t = theta - S.th[0]; t -= Math.floor(t / TAU) * TAU; return t + S.th[0]; }
function findCell(S, f, u) { const c = S.cells[f]; if (u < c[0] || u >= c[c.length - 1]) return -1; return bsearch(c, u, 0, c.length - 1); }

function buildRoots(cfg, rng, F) {
  const B = cfg.bio; const rnd = B.randomness; const roots = [];
  let geom = B.rootGeometry; if (geom === 'auto') geom = rng.wpick({ straight: 3, curved: 3.5, tip: 0.9, fragment: 0.9, lateral: 0.8, overlap: 0.9 * (0.3 + B.neg.overlap), multiple: 0.6 });
  const diag = Math.hypot(F.fieldW, F.fieldH);
  const age = B.rootAge === 'auto' ? rng.wpick({ young: 1, mature: 2.5, damaged: 0.5 }) : B.rootAge;
  const mk = (o) => {
    const D = clamp(o.D, 60, 1200); const R0 = D / 2; const phi = o.phi;
    const curv = o.curv != null ? o.curv : (geom === 'curved' ? rng.norm() * 0.9 / diag : rng.norm() * 0.18 / diag);
    const cl = makeCenterline(rng, F, { cx: o.cx, cy: o.cy, phi, curv, wig: o.wig != null ? o.wig : 0.07 + 0.08 * rnd, wigL: 900 + rng.range(0, 1400), lenB: o.lenB, lenF: o.lenF });
    const Rt = { id: roots.length, cl, R0, rVar: 0.03 + 0.05 * rnd, sd: rng.u32() & 0xffff, z0: o.z0 || 0, tipU: o.tipU != null ? o.tipU : null, startU: o.startU != null ? o.startU : null, cutU: o.cutU != null ? o.cutU : null, age: o.age || age, kind: o.kind || 'main' };
    roots.push(Rt); return Rt;
  };
  const horiz = () => (rng.chance(0.65) ? rng.norm() * 0.35 : rng.range(0, Math.PI)) + (rng.chance(0.5) ? Math.PI : 0);
  const D0 = B.rootDiameter * Math.exp(rng.norm() * 0.18 * rnd) * (age === 'young' ? 0.75 : 1);
  const phi = horiz(); const off = rng.norm() * 0.18 * F.fieldH; const cx = F.fieldW / 2 - Math.sin(phi) * off, cy = F.fieldH / 2 + Math.cos(phi) * off;
  const lenAll = diag * 0.75 + D0;
  if (geom === 'tip') { const tipU = rng.range(0.05, 0.38) * diag; mk({ D: D0 * 0.85, phi, cx, cy, lenB: lenAll, lenF: tipU + 40, tipU, age: 'young' }); }
  else if (geom === 'fragment') { const cutU = rng.range(-0.15, 0.3) * diag; mk({ D: D0, phi, cx, cy, lenB: lenAll, lenF: cutU + 80, cutU }); }
  else mk({ D: D0, phi, cx, cy, lenB: lenAll, lenF: lenAll });
  if (geom === 'lateral') {
    const m = roots[0]; const uL = rng.range(-0.25, 0.25) * diag; rootPos(m, uL, _rp); const side = rng.chance(0.5) ? 1 : -1; const ang = Math.atan2(_rp[3], _rp[2]) + side * rng.range(0.7, 1.45);
    const len = rng.range(0.3, 0.9) * diag; const tip = rng.chance(0.6);
    mk({ D: D0 * rng.range(0.35, 0.6), phi: ang, cx: _rp[0], cy: _rp[1], lenB: 10, lenF: len + 30, startU: 0, tipU: tip ? len : null, z0: 0, age: 'young', kind: 'lateral', wig: 0.05 });
  }
  if (geom === 'overlap') { const p2 = phi + rng.range(0.35, 1.3) * (rng.chance(0.5) ? 1 : -1); const above = rng.chance(0.5) ? 1 : -1; mk({ D: D0 * rng.range(0.55, 1.05), phi: p2, cx: F.fieldW * rng.range(0.3, 0.7), cy: F.fieldH * rng.range(0.3, 0.7), lenB: lenAll, lenF: lenAll, z0: above * D0 * rng.range(0.25, 0.6), kind: 'overlap', cutU: rng.chance(0.4) ? rng.range(-0.2, 0.3) * diag : null }); }
  if (geom === 'multiple') { const n = rng.int(1, 2); for (let i = 0; i < n; i++) { const p2 = phi + rng.norm() * 0.25; const o2 = (i % 2 ? -1 : 1) * rng.range(0.32, 0.55) * F.fieldH; mk({ D: D0 * rng.range(0.6, 1.0), phi: p2, cx: F.fieldW / 2 - Math.sin(phi) * o2, cy: F.fieldH / 2 + Math.cos(phi) * o2, lenB: lenAll, lenF: lenAll, z0: rng.norm() * D0 * 0.3, kind: 'parallel' }); } }
  // tissue layers for each root
  for (const R of roots) {
    const cx = rng.fork('cells' + R.id); const cplx = B.rootComplexity; const irr = 0.5 + 0.9 * rnd;
    const uA = R.cl.u0, uB = R.cl.u0 + (R.cl.n - 1) * R.cl.ds; const ageF = R.age === 'young' ? 0.8 : 1;
    const nCortex = clamp(Math.round(2 + R.R0 / 60 * (0.5 + cplx)), 2, 7);
    const specs = [{ id: 'epi', rho: 1, cw: cx.range(18, 32) * ageF, cl: cx.range(90, 230) * ageF, wall: 1, mem: 1.4, irr, gapP: 0.05, wob: 0.35, mer: 220, kind: 'epi' },
      { id: 'hyp', rho: 0.93, cw: cx.range(22, 36), cl: cx.range(60, 150), wall: 0.85, mem: 0.9, irr, gapP: 0.1, wob: 0.35, mer: 200, kind: 'hyp' }];
    for (let i = 0; i < nCortex; i++) { const rho = lerp(0.84, 0.46, nCortex === 1 ? 0 : i / (nCortex - 1)); specs.push({ id: 'c' + i, rho, cw: cx.range(30, 52) * lerp(0.85, 1.15, Math.sin(Math.PI * (i + 0.5) / nCortex)) * ageF, cl: cx.range(70, 160) * ageF, wall: 0.75, mem: 0.35, irr, gapP: 0.35 + 0.3 * cplx, wob: 0.45, mer: 160, kind: 'cortex', ci: i, nc: nCortex }); }
    specs.push({ id: 'endo', rho: 0.38, cw: cx.range(12, 18), cl: cx.range(40, 90), wall: 1.1, mem: 1.8, irr: irr * 0.6, gapP: 0, wob: 0.3, mer: 150, kind: 'endo' });
    specs.push({ id: 'stele', rho: 0.3, cw: cx.range(7, 13), cl: cx.range(150, 420), wall: 0.9, mem: 0.5, irr: irr * 0.7, gapP: 0, wob: 0.25, mer: 260, kind: 'stele' });
    R.shells = specs.map(s => makeShell(cx, R, s, uA, uB));
    R.xylemFiles = new Set(); const st = R.shells[R.shells.length - 1]; for (let f = 0; f < st.nf; f++) if (cx.chance(0.22)) R.xylemFiles.add(f);
    R.xylemPer = cx.range(2.5, 6); R.cortexIdx = R.shells.map((s, i) => s.kind === 'cortex' ? i : -1).filter(i => i >= 0);
    R.cellMarks = new Map(); // (shell,f,k) -> per-cell appearance flags (non-specific staining, pigment, damage, nucleus)
    R.occupied = new Set();
  }
  return { roots, geom, age };
}
function cellKey(si, f, k) { return si * 1048576 + f * 4096 + k; }
// projected geometry of a cell on the front (side=1) or back (side=-1) of shell si
function cellGeom(R, si, f, k, side) {
  const S = R.shells[si]; const c = S.cells[f]; const u0 = c[k], u1 = c[k + 1], uc = (u0 + u1) / 2; const wob = shellWob(S, uc);
  let t0 = S.th[f] + wob, t1 = S.th[f + 1] + wob; // θ of file edges
  const rr = S.rho * rootRadius(R, uc); const tc = (t0 + t1) / 2;
  const v0 = rr * Math.sin(t0), v1 = rr * Math.sin(t1), vc = rr * Math.sin(tc), z = R.z0 + rr * Math.cos(tc);
  return { u0, u1, uc, v0: Math.min(v0, v1), v1: Math.max(v0, v1), vc, z, front: Math.cos(tc) > 0, rr, t0, t1, tc };
}
// file index whose (front or back) projected centre is nearest to v at u
function fileAtV(R, si, u, v, back) { const S = R.shells[si]; const rr = S.rho * rootRadius(R, u); if (rr <= 0 || Math.abs(v) >= rr) return -1; let th = Math.asin(v / rr); if (back) th = Math.PI - th; return findFile(S, th - shellWob(S, u)); }

// ───────────────────────── primitives ─────────────────────────
// materials: 0 fungus (stain-bound chitin), 1 stained plant tissue, 2 melanin/brown pigment, 3 neutral (dust/bubble rims), 4 cleared plant tissue, 5 spore wall (yellow-brown), 6 phase (negative = refractive brightening)
const MAT = { FUNGUS: 0, TSTAIN: 1, PIGMENT: 2, NEUTRAL: 3, TISSUE: 4, SPORE: 5, PHASE: 6 };
function bboxOf(pts, stride, pad) { let x0 = 1e18, y0 = 1e18, x1 = -1e18, y1 = -1e18; for (let i = 0; i < pts.length; i += stride) { const x = pts[i], y = pts[i + 1], r = stride > 2 ? pts[i + 2] : 0; if (x - r < x0) x0 = x - r; if (y - r < y0) y0 = y - r; if (x + r > x1) x1 = x + r; if (y + r > y1) y1 = y + r; } return [x0 - pad, y0 - pad, x1 + pad, y1 + pad]; }
function addTube(sc, pts, o) { if (pts.length < 6) return; const p = Float32Array.from(pts); sc.prims.push({ t: 'tube', p, od: o.od, mat: o.mat || 0, z: o.z, wall: o.wall != null ? o.wall : 0.35, gaps: o.gaps || 0, sd: o.sd || 0, septa: o.septa || 0, bb: bboxOf(p, 3, 2) }); }
function addBlob(sc, o) { const r = Math.max(o.a, o.b); o.t = 'blob'; o.bb = [o.x - r * 1.4 - 2, o.y - r * 1.4 - 2, o.x + r * 1.4 + 2, o.y + r * 1.4 + 2]; sc.prims.push(o); }
function addDots(sc, arr, o) { if (!arr.length) return; const d = Float32Array.from(arr); sc.prims.push({ t: 'dots', d, mat: o.mat || 0, z: o.z, bb: bboxOf(d, 4, 3) }); }
function addRing(sc, o) { o.t = 'ring'; o.bb = [o.x - o.r * 1.3 - 3, o.y - o.r * 1.3 - 3, o.x + o.r * 1.3 + 3, o.y + o.r * 1.3 + 3]; sc.prims.push(o); }
// polyline in root (u,v) space → xy with radius
function uvPath(R, uv, rad) { const out = []; for (let i = 0; i < uv.length; i += 2) { const q = rootXY(R, uv[i], uv[i + 1]); out.push(q[0], q[1], typeof rad === 'function' ? rad(i / 2, uv.length / 2) : rad); } return out; }

// ───────────────────────── fungal structure growth ─────────────────────────
// Arbuscule: space-colonisation growth confined to a cortical cell, pipe-model tapering, stage-dependent post-processing.
function growArbuscule(rng, box, age, entry, opts) {
  const { uc, vc, hu, hv } = box; const asym = opts.asym; const branching = opts.branching;
  const fill = age < 0.15 ? lerp(0.18, 0.35, age / 0.15) : age < 0.6 ? lerp(0.35, 0.8, (age - 0.15) / 0.45) : age < 0.95 ? lerp(0.82, 1, (age - 0.6) / 0.35) : 0.95;
  const dense = age > 0.8 && age < 1.0;
  const pe = 2.2 + rng.range(0, 1.6); const nA = Math.round((age < 0.15 ? 14 : 40 + 230 * fill) * (0.6 + 0.8 * branching));
  const A = []; const ex = entry[0], ey = entry[1]; const maxD = Math.hypot(hu, hv) * 2 * fill + 4;
  const lobeAng = rng.range(0, TAU), lobeW = rng.range(0.4, 1);
  let guard = 0;
  while (A.length < nA * 2 && guard++ < nA * 40) {
    const a = rng.range(-1, 1), b = rng.range(-1, 1); if (Math.abs(a) ** pe + Math.abs(b) ** pe > 1) continue;
    const x = uc + a * hu, y = vc + b * hv; const d = Math.hypot(x - ex, y - ey); if (d > maxD * (0.8 + 0.4 * rng.next())) continue;
    if (asym && Math.cos(Math.atan2(b, a) - lobeAng) < -0.15 * lobeW && rng.chance(0.85)) continue;
    const patch = vnoise2(x / 9, y / 9, opts.sd); if (patch < 0.35 && rng.chance(0.6)) continue;
    A.push(x, y);
    if (A.length >= nA * 2) break;
  }
  const N = [ex, ey], par = [-1]; const na = A.length / 2; const alive = new Uint8Array(na).fill(1);
  // trunk
  const tx = uc - ex, ty = vc - ey, tl = Math.hypot(tx, ty) || 1; const trunkLen = Math.min(tl * rng.range(0.25, 0.55), 18); const step = rng.range(1.8, 2.8);
  let last = 0; for (let s = step; s < trunkLen; s += step) { N.push(ex + tx / tl * s + rng.norm() * 0.5, ey + ty / tl * s + rng.norm() * 0.5); par.push(last); last = N.length / 2 - 1; }
  const infl = rng.range(11, 18), kill = step * 1.4; const near = new Int32Array(na).fill(-1), nd = new Float32Array(na).fill(1e9);
  const upd = (from) => { for (let i = 0; i < na; i++) { if (!alive[i]) continue; for (let j = from; j < N.length / 2; j++) { const d = Math.hypot(A[i * 2] - N[j * 2], A[i * 2 + 1] - N[j * 2 + 1]); if (d < nd[i]) { nd[i] = d; near[i] = j; } } if (nd[i] < kill) alive[i] = 0; } };
  // only the trunk tip may start branching: other trunk nodes are ignored at first
  for (let i = 0; i < na; i++) { near[i] = last; nd[i] = Math.hypot(A[i * 2] - N[last * 2], A[i * 2 + 1] - N[last * 2 + 1]); }
  const maxNodes = 220 + 500 * fill; let it = 0, from = N.length / 2;
  while (it++ < 90 && N.length / 2 < maxNodes) {
    const acc = new Map();
    for (let i = 0; i < na; i++) { if (!alive[i] || nd[i] > infl) continue; const j = near[i]; const dx = (A[i * 2] - N[j * 2]) / nd[i], dy = (A[i * 2 + 1] - N[j * 2 + 1]) / nd[i]; const e = acc.get(j); if (e) { e[0] += dx; e[1] += dy; e[2]++; } else acc.set(j, [dx, dy, 1]); }
    if (!acc.size) { // nothing in reach: extend the nearest node toward the closest living attractor
      let bi = -1, bd = 1e9; for (let i = 0; i < na; i++) if (alive[i] && nd[i] < bd) { bd = nd[i]; bi = i; }
      if (bi < 0) break; const j = near[bi]; const dx = (A[bi * 2] - N[j * 2]) / bd, dy = (A[bi * 2 + 1] - N[j * 2 + 1]) / bd; acc.set(j, [dx, dy, 1]); if (bd > maxD) break;
    }
    from = N.length / 2;
    for (const [j, e] of acc) { let dx = e[0], dy = e[1]; const l = Math.hypot(dx, dy) || 1; dx = dx / l + rng.norm() * 0.28; dy = dy / l + rng.norm() * 0.28; const l2 = Math.hypot(dx, dy) || 1; const st = step * rng.range(0.75, 1.2); N.push(N[j * 2] + dx / l2 * st, N[j * 2 + 1] + dy / l2 * st); par.push(j); }
    upd(from);
  }
  const nn = N.length / 2; const kids = new Int32Array(nn); for (let i = 1; i < nn; i++) kids[par[i]]++;
  // pipe-model radii from tips (fine branches ≈ 0.4 µm) to trunk
  const rad = new Float32Array(nn); const tipR = rng.range(0.5, 0.75); const ex2 = 2.3;
  for (let i = nn - 1; i >= 0; i--) { if (kids[i] === 0) rad[i] = tipR * rng.range(0.85, 1.25); if (par[i] >= 0) rad[par[i]] = Math.pow(Math.pow(rad[par[i]], ex2) + Math.pow(rad[i], ex2), 1 / ex2); }
  const rTr = opts.trunkR; for (let i = 0; i < nn; i++) rad[i] = Math.min(rad[i], rTr);
  let P = N.slice();
  // stage post-processing
  const collapse = age >= 0.95 && age < 1.05, degen = age >= 1.05 && age < 1.15, remnant = age >= 1.15;
  if (collapse || degen || remnant) {
    let mx = 0, my = 0; for (let i = 0; i < nn; i++) { mx += P[i * 2]; my += P[i * 2 + 1]; } mx /= nn; my /= nn;
    const sh = remnant ? rng.range(0.25, 0.4) : collapse ? rng.range(0.45, 0.7) : rng.range(0.6, 0.85);
    for (let i = 0; i < nn; i++) { P[i * 2] = mx + (P[i * 2] - mx) * sh + rng.norm() * 0.8; P[i * 2 + 1] = my + (P[i * 2 + 1] - my) * sh + rng.norm() * 0.8; rad[i] *= collapse ? 1.5 : 1.15; }
  }
  // extract chains (maximal paths without branching)
  const chains = []; const kidsList = Array.from({ length: nn }, () => []); for (let i = 1; i < nn; i++) kidsList[par[i]].push(i);
  const stack = [0];
  while (stack.length) { const s = stack.pop(); for (const c0 of kidsList[s]) { const ch = [P[s * 2], P[s * 2 + 1], rad[s]]; let c = c0; for (;;) { ch.push(P[c * 2], P[c * 2 + 1], rad[c]); if (kidsList[c].length !== 1) break; c = kidsList[c][0]; } chains.push(ch); stack.push(c); } }
  // fine-branch granules near the tips (unresolvable branchlets → granular texture)
  const dots = []; const gN = age < 0.15 ? 0.6 : age < 0.35 ? 3 : dense ? 16 : age < 0.95 ? 11 : collapse ? 9 : 3;
  for (let i = 0; i < nn; i++) { const tip = kids[i] === 0; const m = gN * (tip ? 1.6 : 0.7) * rng.range(0.3, 1.5); for (let g = 0; g < m; g++) { const sp = collapse ? 1.6 : 3.2; dots.push(P[i * 2] + rng.norm() * sp, P[i * 2 + 1] + rng.norm() * sp, rng.range(0.4, 1.1), rng.range(0.35, 0.9)); } }
  let keep = chains;
  if (degen) keep = chains.filter(() => rng.chance(0.55));
  if (remnant) keep = chains.filter(() => rng.chance(0.25));
  return { chains: keep, dots, collapse, degen, remnant, centre: [uc, vc] };
}
// projected helix: a hyphal coil inside a cell box in (u,v) space, from point a to point b
function coilPath(rng, a, b, box, loops, rad) {
  const pts = []; const n = Math.max(20, Math.round(loops * 26)); const dx = b[0] - a[0], dy = b[1] - a[1];
  const ru = Math.min(box.hu * 0.75, 9 + rng.range(0, 10)), rv = Math.min(box.hv * 0.8, ru * rng.range(0.7, 1.3)); const ph = rng.range(0, TAU); const sd = rng.u32() & 0xffff;
  for (let i = 0; i <= n; i++) {
    const t = i / n; const env = Math.sin(Math.PI * t) ** 0.6; const ang = ph + loops * TAU * t;
    let u = lerp(a[0], b[0], t) + env * (ru * Math.cos(ang) + 2.5 * fbm1(t * 6, sd, 2)); let v = lerp(a[1], b[1], t) + env * (rv * Math.sin(ang) * 0.9 + 2.5 * fbm1(t * 6, sd + 3, 2));
    u = clamp(u, box.uc - box.hu, box.uc + box.hu); v = clamp(v, box.vc - box.hv, box.vc + box.hv); pts.push(u, v);
  }
  void dx; void dy; void rad; return pts;
}
// extraradical random-walk hypha in xy (µm); avoids root interiors except at its target
function erWalk(rng, sc, x, y, h, len, r, opts) {
  const pts = [x, y, r]; const st = Math.max(4, sc.F.upp * 3); let cur = h; const sd = rng.u32() & 0xffff; let s = 0; const branches = [];
  while (s < len) {
    cur += fbm1(s / 140, sd, 2) * 0.06 + rng.norm() * 0.035;
    const nx = x + Math.cos(cur) * st, ny = y + Math.sin(cur) * st;
    if (!opts.enter) { const inside = sc.roots.some(R => { const q = xyToRoot(R, nx, ny); const rr = rootRadius(R, q.u); return Math.abs(q.v) < rr + 4; }); if (inside) { cur += rng.chance(0.5) ? 1.1 : -1.1; if (opts.stopAtRoot) break; continue; } }
    x = nx; y = ny; s += st; const rr = r * (opts.taper ? lerp(1, 0.55, s / len) : 1); pts.push(x, y, rr);
    if (opts.branch && rng.chance(opts.branch * st / 100)) branches.push([x, y, cur + (rng.chance(0.5) ? 1 : -1) * rng.range(0.4, 1.2), rr * rng.range(0.45, 0.8)]);
    if (x < -sc.F.fieldW * 0.2 || y < -sc.F.fieldH * 0.2 || x > sc.F.fieldW * 1.2 || y > sc.F.fieldH * 1.2) break;
  }
  return { pts, branches };
}

// ───────────────────────── colonization engine ─────────────────────────
function visibleURange(R, F) {
  let a = 1e18, b = -1e18; const m = R.R0;
  for (let i = 0; i < R.cl.n; i++) { const x = R.cl.pts[i * 2], y = R.cl.pts[i * 2 + 1]; if (x > -m && y > -m && x < F.fieldW + m && y < F.fieldH + m) { const u = R.cl.u0 + i * R.cl.ds; if (rootRadius(R, u) > 0) { if (u < a) a = u; if (u > b) b = u; } } }
  return a < b ? [a, b] : null;
}
function stageOf(cfg, rng) { const s = cfg.bio.stage; if (s === 'auto' || !STAGES[s]) return rng.wpick({ none: 1, approach: 0.4, attachment: 0.4, penetration: 0.5, early: 0.7, network: 0.8, initial_arb: 0.9, mature_arb: 1.6, vesicles: 1, extensive: 1, degeneration: 0.7, mixed: 1 }); return s; }
function sampleAge(rng, stage, maturity, gradT) {
  const G = STAGES[stage]; let [a, b] = G.age; if (b <= 0) return 0;
  const shift = (maturity - 0.5) * 0.5; const t = clamp(gradT + rng.norm() * 0.18, 0, 1);
  return clamp(lerp(a, b, t) + shift, 0, 1.25);
}

function colonize(sc, cfg, rng) {
  const B = cfg.bio; const F = sc.F; const stage = sc.stage; const G = STAGES[stage]; const rnd = B.randomness;
  const R = sc.roots[0]; const vis = visibleURange(R, F); if (!vis) return;
  const odF = sc.odF; // fungal optical density per µm path
  let morph = B.morphotype === 'auto' ? rng.wpick({ arum: 2, paris: 1, intermediate: 1 }) : B.morphotype; sc.morph = morph;
  if (stage === 'none' || B.colonization <= 0) return;
  const sev = B.colonization; const dist = B.distribution;
  const span = vis[1] - vis[0];
  let nUnits = { sparse: 1, localized: 1, patchy: 3, clustered: 4, distributed: 6, continuous: 3, mixed: 3, regional: 2 }[dist] || 2;
  nUnits = Math.max(1, Math.round(nUnits * (0.5 + sev) * (dist === 'continuous' ? span / 1500 + 0.6 : 1)));
  if (stage === 'approach' || stage === 'attachment' || stage === 'penetration') nUnits = Math.max(1, Math.round(nUnits * (0.4 + B.penetrationFreq)));
  const units = []; const regionSide = rng.chance(0.5) ? 0 : 1; const clusterC = rng.range(vis[0], vis[1]);
  for (let i = 0; i < nUnits; i++) {
    let u;
    if (dist === 'continuous') u = lerp(vis[0], vis[1], (i + 0.5) / nUnits) + rng.norm() * span * 0.04;
    else if (dist === 'clustered') u = clusterC + rng.norm() * span * 0.08;
    else if (dist === 'regional') u = regionSide ? rng.range(vis[0], lerp(vis[0], vis[1], 0.45)) : rng.range(lerp(vis[0], vis[1], 0.55), vis[1]);
    else u = rng.range(vis[0], vis[1]);
    const ext = (dist === 'sparse' ? 80 : dist === 'distributed' ? 180 : dist === 'continuous' ? span / nUnits * 0.8 : 350) * (0.4 + 1.2 * sev) * G.ext * rng.range(0.6, 1.4) * (1 + 0.5 * rnd * rng.norm() * 0.5);
    let st = stage; if (dist === 'mixed' || stage === 'mixed') st = rng.pick(['early', 'network', 'initial_arb', 'mature_arb', 'vesicles', 'degeneration']);
    const front = dist === 'regional' && rng.chance(0.8) ? true : rng.chance(0.62);
    units.push({ u, ext: Math.max(30, ext), stage: st, front, th: (front ? 0 : Math.PI) + rng.range(-1.35, 1.35) });
  }
  sc.units = units;
  for (const U of units) colonizationUnit(sc, R, U, cfg, rng.fork('unit'), morph);
  // spores and extraradical network
  extraradical(sc, cfg, rng.fork('erm'), units);
}

function colonizationUnit(sc, R, U, cfg, rng, morph) {
  const B = cfg.bio, G = STAGES[U.stage], F = sc.F, odF = sc.odF; const S0 = R.shells[0];
  const surfR = rootRadius(R, U.u); if (surfR <= 0) return;
  const back = !U.front; const sideSign = U.front ? 1 : -1;
  // entry point on the epidermis
  const thE = U.th; const vE = surfR * Math.sin(thE); const zE = R.z0 + surfR * Math.cos(thE);
  const entryXY = rootXY(R, U.u, vE);
  const sdz = (z) => z;
  if (G.erh > 0 && B.extraradical) {
    // a runner hypha approaching the root at the entry site
    const ang = rootAngle(R, U.u) + (vE >= 0 ? 1 : -1) * Math.PI / 2 + rng.norm() * 0.5; const far = rng.range(250, 900);
    const sx = entryXY[0] + Math.cos(ang) * far, sy = entryXY[1] + Math.sin(ang) * far; const pts = [];
    const n = Math.ceil(far / 8); const sd = rng.u32() & 0xffff; const stopShort = U.stage === 'approach' ? rng.range(10, 60) : 0;
    for (let i = 0; i <= n; i++) { const t = i / n; const w = Math.sin(Math.PI * t) * 25 * fbm1(t * 3, sd, 2); const px = lerp(sx, entryXY[0], t) - Math.sin(ang) * w, py = lerp(sy, entryXY[1], t) + Math.cos(ang) * w; if (stopShort && Math.hypot(px - entryXY[0], py - entryXY[1]) < stopShort + surfR * 0.05) break; pts.push(px, py, rng.range(1.6, 2.8)); }
    addTube(sc, pts, { od: odF * rng.range(0.4, 0.8), z: R.z0 - surfR * 0.3 + rng.norm() * surfR * 0.35, wall: 0.5 }); sc.count.erh++;
  }
  if (G.hp > 0 && B.penetration && rng.chance(0.4 + 0.6 * G.hp)) {
    const ang = rootAngle(R, U.u); const a = rng.range(7, 16), b = rng.range(5, 11);
    addBlob(sc, { x: entryXY[0], y: entryXY[1], a, b, rot: ang + rng.norm() * 0.4, od: odF * 0.9, wall: 0.8, inner: 0.7, mat: 0, z: zE, irr: [rng.range(0, 0.18), rng.range(0, 0.12), rng.range(0, 0.08)], ph: rng.range(0, TAU), tex: 0.4, sd: rng.u32() & 0xffff });
    sc.count.hyphopodia++;
    if (rng.chance(0.35)) { const e2 = rootXY(R, U.u + rng.norm() * 40, vE * 0.98); addBlob(sc, { x: e2[0], y: e2[1], a: a * 0.7, b: b * 0.7, rot: ang, od: odF * 0.7, wall: 0.7, inner: 0.6, mat: 0, z: zE, irr: [0.1, 0.05, 0], ph: 0, tex: 0.3, sd: 3 }); sc.count.hyphopodia++; }
  }
  if (!G.entry || !B.penetration) return;
  // entry hypha through the epidermis + entry coil in an epidermal/hypodermal cell
  const hypI = 1; const fH = fileAtV(R, hypI, U.u, vE * 0.93, back); const kH = fH >= 0 ? findCell(R.shells[hypI], fH, U.u) : -1;
  if (B.coils && kH >= 0 && rng.chance(0.55 + 0.4 * B.coilFreq)) {
    const g = cellGeom(R, hypI, fH, kH, sideSign); const box = { uc: g.uc, vc: g.vc, hu: (g.u1 - g.u0) / 2, hv: Math.max(4, (g.v1 - g.v0) / 2) };
    const cp = coilPath(rng, [U.u, vE * 0.97], [g.uc + rng.norm() * box.hu * 0.4, g.vc], box, rng.range(1.2, 3), 2);
    addTube(sc, uvPath(R, cp, () => rng.range(1.6, 2.4)), { od: odF, z: g.z, wall: 0.4 }); sc.count.coils++;
  } else addTube(sc, uvPath(R, [U.u, vE, U.u + rng.norm() * 5, vE * 0.9], 2), { od: odF, z: zE, wall: 0.4 });
  if (G.irh <= 0 || !B.intraradical) return;
  const cortex = R.cortexIdx; if (!cortex.length) return;
  const fid = 0.4 + 1.2 * B.irhDensity;
  const occ = R.occupied; const ext = U.ext;
  const doArum = morph === 'arum' || (morph === 'intermediate' && rng.chance(0.6));
  const doParis = morph === 'paris' || (morph === 'intermediate');
  // ARUM: intercellular runner hyphae along file boundaries, with H-connections, Y-branches and arbuscules on side branches
  if (doArum) {
    const nRun = Math.max(1, Math.round(rng.range(1, 3.2) * fid * G.irh * (0.6 + B.colonization)));
    const runners = [];
    for (let i = 0; i < nRun; i++) {
      const si = cortex[clamp(Math.round(rng.range(0.15, 1) * (cortex.length - 1)), 0, cortex.length - 1)]; const S = R.shells[si];
      const f0 = fileAtV(R, si, U.u, vE * S.rho * rng.range(0.6, 1), back); if (f0 < 0) continue;
      const fb = clamp(f0 + rng.int(-2, 2), 0, S.nf - 1);
      const uA = U.u - ext * rng.range(0.3, 1), uB = U.u + ext * rng.range(0.3, 1); const sd = rng.u32() & 0xffff; const r0 = rng.range(2.2, 4.2) * (0.8 + 0.4 * B.branching * 0);
      const uv = []; let fbCur = fb, fbPrev = fb, hopU = uA - 1, hopL = 1; const st = 7;
      const degen = U.stage === 'degeneration' ? rng.range(0.3, 0.7) : 0;
      for (let u = uA; u <= uB; u += st) {
        const rr = S.rho * rootRadius(R, u); if (rr <= 0) break; const wob = shellWob(S, u);
        const thA = S.th[fbPrev] + wob, thB = S.th[fbCur] + wob; const k_ = smooth(0, 1, (u - hopU) / hopL); const th = lerp(thA, thB, k_);
        let v = rr * Math.sin(back ? Math.PI - th : th); if (Math.cos(th) < 0.05) break;
        v += 2.2 * fbm1(u / 60, sd, 2); uv.push(u, v);
        if (k_ >= 1 && rng.chance(0.012 * (0.5 + B.branching))) { fbPrev = fbCur; fbCur = clamp(fbCur + (rng.chance(0.5) ? 1 : -1), 0, S.nf - 1); hopU = u; hopL = rng.range(40, 110); } // drift to the neighbouring boundary
      }
      if (uv.length < 6) continue;
      const z = R.z0 + sideSign * S.rho * surfR * Math.abs(Math.cos(S.th[fb]));
      addTube(sc, uvPath(R, uv, () => r0 * rng.range(0.9, 1.1)), { od: odF * (1 - degen * 0.6), z, wall: 0.35, gaps: degen ? degen * 0.6 : 0, sd: rng.u32() & 0xffff }); sc.count.irh++;
      runners.push({ si, fb, uv, z, r0 });
      // Y-shaped side branches
      const nY = Math.round(rng.range(0, 3) * B.branching * (uv.length / 40));
      for (let k = 0; k < nY; k++) {
        const j = rng.int(2, uv.length / 2 - 2) * 2; const u1 = uv[j], v1 = uv[j + 1]; const dir = rng.chance(0.5) ? 1 : -1; const L = rng.range(40, 160);
        const fb2 = clamp(fb + (rng.chance(0.5) ? 1 : -1), 0, S.nf - 1); const pts = [u1, v1]; for (let s = 8; s < L; s += 8) { const u = u1 + dir * s; const rr = S.rho * rootRadius(R, u); if (rr <= 0) break; const th = S.th[fb2] + shellWob(S, u); const vt = rr * Math.sin(back ? Math.PI - th : th); pts.push(u, lerp(v1, vt, Math.min(1, s / (L * 0.8))) + 1.5 * rng.norm()); }
        if (pts.length >= 6) addTube(sc, uvPath(R, pts, (i, n) => r0 * lerp(0.85, 0.6, i / n)), { od: odF, z, wall: 0.35 });
      }
    }
    // H-connections between runners on the same shell
    for (let i = 0; i < runners.length; i++) for (let j = i + 1; j < runners.length; j++) {
      const a = runners[i], b = runners[j]; if (a.si !== b.si || Math.abs(a.fb - b.fb) > 3 || !rng.chance(0.55 * B.branching)) continue;
      const ia = rng.int(1, a.uv.length / 2 - 2) * 2; const u = a.uv[ia]; let best = -1, bd = 1e9; for (let q = 0; q < b.uv.length; q += 2) { const d = Math.abs(b.uv[q] - u - 15); if (d < bd) { bd = d; best = q; } }
      if (bd < 40) { const mid = [(a.uv[ia] + b.uv[best]) / 2 + rng.norm() * 4, (a.uv[ia + 1] + b.uv[best + 1]) / 2]; addTube(sc, uvPath(R, [a.uv[ia], a.uv[ia + 1], mid[0], mid[1], b.uv[best], b.uv[best + 1]], Math.min(a.r0, b.r0) * 0.8), { od: odF, z: a.z, wall: 0.35 }); }
    }
    // arbuscules in cells adjacent to runners
    if (G.arb > 0 && B.arbuscules) for (const rn of runners) {
      const S = R.shells[rn.si]; const pA = 0.42 * G.arb * (0.25 + 1.1 * B.arbDensity) * (0.5 + B.colonization);
      for (let q = 0; q < rn.uv.length; q += 2 * Math.max(1, Math.round(S.cl / 14))) {
        const u = rn.uv[q], v = rn.uv[q + 1];
        for (const dv of [-1, 1]) {
          if (!rng.chance(pA)) continue; const rr = S.rho * rootRadius(R, u); const f = fileAtV(R, rn.si, u, clamp(v + dv * S.cw * 0.5 * Math.abs(Math.cos(Math.asin(clamp(v / rr, -0.99, 0.99)))), -rr * 0.99, rr * 0.99), back); if (f < 0) continue;
          const k = findCell(S, f, u); if (k < 0) continue; const key = cellKey(rn.si, f, k); if (occ.has(key)) continue; occ.add(key);
          const gT = 1 - clamp(Math.abs(u - U.u) / ext, 0, 1); placeArbuscule(sc, R, rn.si, f, k, sideSign, sampleAge(rng, U.stage, B.arbMaturity, gT), [u, v], rng, B);
        }
      }
    }
    // vesicles: intercalary / terminal, inter- or intracellular, older parts of the unit first
    if (G.ves > 0 && B.vesicles) for (const rn of runners) {
      const nV = Math.round(rng.range(0, 3.5) * G.ves * (0.2 + 1.6 * B.vesDensity) * (rn.uv.length / 50));
      for (let i = 0; i < nV; i++) {
        let q = rng.int(0, rn.uv.length / 2 - 1) * 2; const u = rn.uv[q]; if (Math.abs(u - U.u) > ext * rng.range(0.4, 1.1)) continue;
        placeVesicle(sc, R, rn, u, rn.uv[q + 1], sideSign, rng, B, U.stage);
        if (rng.chance(0.25 * B.vesDensity)) for (let c = 0; c < rng.int(1, 3); c++) { q = clamp(q + rng.int(-6, 6) * 2, 0, rn.uv.length - 2); placeVesicle(sc, R, rn, rn.uv[q], rn.uv[q + 1], sideSign, rng, B, U.stage); }
      }
    }
  }
  // PARIS: cell-to-cell intracellular coils, arbusculate coils
  if (doParis) {
    const si0 = cortex[rng.int(0, Math.max(0, Math.floor(cortex.length / 2)))]; const S = R.shells[si0];
    let f = fileAtV(R, si0, U.u, vE * S.rho * 0.9, back); if (f < 0) f = fileAtV(R, si0, U.u, 0, back); if (f < 0) return; let k = findCell(S, f, U.u); if (k < 0) return;
    const nCells = Math.round(rng.range(3, 10) * fid * G.irh * (0.6 + B.colonization) * (morph === 'paris' ? 2 : 0.8) * (ext / 300));
    let prev = null; const dirU = rng.chance(0.5) ? 1 : -1;
    for (let i = 0; i < nCells; i++) {
      const key = cellKey(si0, f, k); const g = cellGeom(R, si0, f, k, sideSign); if (!g.front === U.front) break;
      const box = { uc: g.uc, vc: g.vc, hu: (g.u1 - g.u0) / 2 * 0.9, hv: Math.max(3, (g.v1 - g.v0) / 2 * 0.85) };
      const a = prev || [g.u0 + 2, g.vc + rng.norm() * box.hv * 0.3]; const b = [dirU > 0 ? g.u1 - 1 : g.u0 + 1, g.vc + rng.norm() * box.hv * 0.4];
      if (!occ.has(key)) {
        occ.add(key); const gT = 1 - i / Math.max(1, nCells); const age = sampleAge(rng, U.stage, B.arbMaturity, gT);
        const coilP = 0.35 + 0.6 * B.coilFreq;
        if (B.coils && rng.chance(coilP)) {
          const cp = coilPath(rng, a, b, box, rng.range(1.2, 3.5) * (0.6 + B.coilFreq), 2); addTube(sc, uvPath(R, cp, () => rng.range(1.5, 2.6)), { od: odF * (U.stage === 'degeneration' ? 0.6 : 1), z: g.z, wall: 0.4, gaps: U.stage === 'degeneration' ? 0.3 : 0, sd: rng.u32() & 0xffff }); sc.count.coils++;
          if (G.arb > 0 && B.arbuscules && rng.chance(0.3 + 0.6 * G.arb * B.arbDensity)) { // arbusculate coil: short arbuscular branches on the coil
            const arb = growArbuscule(rng, { uc: box.uc, vc: box.vc, hu: box.hu * 0.6, hv: box.hv * 0.6 }, Math.min(age, 0.7), [cp[Math.floor(cp.length / 4) * 2], cp[Math.floor(cp.length / 4) * 2 + 1]], { asym: true, branching: B.branching * 0.7, trunkR: 1.2, sd: rng.u32() & 0xffff });
            emitArbuscule(sc, R, arb, g.z, rng, 0.8); sc.count.arbCoils++;
          }
        } else addTube(sc, uvPath(R, [a[0], a[1], (a[0] + b[0]) / 2 + rng.norm() * 4, (a[1] + b[1]) / 2 + rng.norm() * 3, b[0], b[1]], 1.8), { od: odF, z: g.z, wall: 0.4 });
        if (G.ves > 0 && B.vesicles && rng.chance(0.18 * G.ves * (0.3 + B.vesDensity))) placeVesicleInCell(sc, R, g, rng, B, U.stage);
      }
      prev = b; if (rng.chance(0.72)) { k += dirU; if (k < 0 || k >= S.cells[f].length - 1) break; } else { f = clamp(f + (rng.chance(0.5) ? 1 : -1), 0, S.nf - 1); k = findCell(S, f, prev[0] + dirU * 3); if (k < 0) break; }
    }
  }
}
function emitArbuscule(sc, R, arb, z, rng, odMul) {
  const odF = sc.odF * odMul * (arb.degen ? 0.65 : arb.remnant ? 0.8 : 1);
  for (const ch of arb.chains) { const uv = [], rad = []; let rm = 0; for (let i = 0; i < ch.length; i += 3) { uv.push(ch[i], ch[i + 1]); rad.push(ch[i + 2]); rm = Math.max(rm, ch[i + 2]); } addTube(sc, uvPath(R, uv, (i) => rad[i]), { od: odF * (rm > 1.4 ? 0.85 : 0.35), z: z + rng.norm() * 1.5, wall: 0.15, gaps: arb.degen ? 0.25 : 0, sd: rng.u32() & 0xffff }); }
  if (arb.dots.length) { const d = []; for (let i = 0; i < arb.dots.length; i += 4) { const q = rootXY(R, arb.dots[i], arb.dots[i + 1]); d.push(q[0], q[1], arb.dots[i + 2], arb.dots[i + 3] * odF * (arb.collapse ? 1.4 : 1)); } addDots(sc, d, { mat: 0, z }); }
  if (arb.collapse || arb.remnant) { const c = rootXY(R, arb.centre[0], arb.centre[1]); const s = arb.remnant ? rng.range(4, 9) : rng.range(7, 14); addBlob(sc, { x: c[0] + rng.norm() * 3, y: c[1] + rng.norm() * 3, a: s * rng.range(0.8, 1.3), b: s * rng.range(0.6, 1), rot: rng.range(0, TAU), od: odF * rng.range(0.6, 1.1), wall: 0.2, inner: 1.6, mat: 0, z, irr: [rng.range(0.1, 0.3), rng.range(0.05, 0.25), rng.range(0, 0.15)], ph: rng.range(0, TAU), tex: 0.9, sd: rng.u32() & 0xffff }); }
}
function placeArbuscule(sc, R, si, f, k, sideSign, age, entryUV, rng, B) {
  const g = cellGeom(R, si, f, k, sideSign); const hv = (g.v1 - g.v0) / 2; if (hv < 3) return;
  const box = { uc: g.uc, vc: g.vc, hu: Math.min((g.u1 - g.u0) / 2 * 0.9, Math.max(hv * 1.9, 14)), hv: hv * 0.86 };
  const ent = [clamp(entryUV[0], g.u0 + 2, g.u1 - 2), clamp(entryUV[1], g.v0 + 1, g.v1 - 1)];
  const arb = growArbuscule(rng, box, age, ent, { asym: rng.chance(0.25 + 0.3 * B.randomness), branching: B.branching, trunkR: rng.range(1.6, 3), sd: rng.u32() & 0xffff });
  emitArbuscule(sc, R, arb, g.z, rng, 1); sc.count.arb++; if (arb.collapse) sc.count.arbCollapse++; if (arb.degen || arb.remnant) sc.count.arbDegen++;
}
function vesicleBlob(sc, x, y, a, b, rot, z, rng, B, stage, mat) {
  const strong = rng.chance(0.5 + 0.3 * (B.vesSize - 0.5)); const odF = sc.odF; const weak = rng.chance(0.25);
  const drops = []; const nd = rng.int(0, 14); for (let i = 0; i < nd; i++) { const rr = Math.sqrt(rng.next()) * 0.75, an = rng.range(0, TAU); drops.push(Math.cos(an) * rr, Math.sin(an) * rr, rng.range(0.06, 0.22)); }
  addBlob(sc, { x, y, a, b, rot, od: odF * (weak ? 0.25 : strong ? 0.75 : 0.5) * (stage === 'degeneration' && rng.chance(0.4) ? 0.5 : 1), wall: rng.range(0.6, 1.4), wallW: rng.range(0.8, 2.6), inner: rng.range(0.08, 0.35), mat: mat || 0, z, irr: [rng.range(0, 0.06 + 0.12 * B.randomness), rng.range(0, 0.08), rng.range(0, 0.05)], ph: rng.range(0, TAU), tex: rng.range(0.2, 0.8), sd: rng.u32() & 0xffff, drops });
  sc.count.ves++;
}
function placeVesicle(sc, R, rn, u, v, sideSign, rng, B, stage) {
  const size = lerp(28, 95, B.vesSize) * Math.exp(rng.norm() * 0.25); const intra = rng.chance(0.3); const S = R.shells[rn.si];
  if (intra) { const f = fileAtV(R, rn.si, u, v, sideSign < 0); if (f < 0) return; const k = findCell(S, f, u); if (k < 0) return; const key = cellKey(rn.si, f, k); if (R.occupied.has(key)) return; R.occupied.add(key); placeVesicleInCell(sc, R, cellGeom(R, rn.si, f, k, sideSign), rng, B, stage); return; }
  const a = size / 2 * rng.range(1.1, 1.8), b = Math.min(size / 2, S.cw * 0.7 + 4) * rng.range(0.75, 1.05); const xy = rootXY(R, u, v); const rot = rootAngle(R, u) + rng.norm() * 0.12;
  vesicleBlob(sc, xy[0], xy[1], a, b, rot, rn.z, rng, B, stage);
  if (rng.chance(0.35)) { const d = rng.chance(0.5) ? 1 : -1; addTube(sc, uvPath(R, [u + d * a * 0.9, v, u + d * (a + 25), v + rng.norm() * 5], rn.r0 * 0.7), { od: sc.odF, z: rn.z }); } // terminal/intercalary stalk
}
function placeVesicleInCell(sc, R, g, rng, B, stage) {
  const hu = (g.u1 - g.u0) / 2, hv = (g.v1 - g.v0) / 2; if (hv < 4) return; const size = lerp(28, 95, B.vesSize) * Math.exp(rng.norm() * 0.22);
  const a = Math.min(size / 2 * rng.range(1, 1.5), hu * 0.85), b = Math.min(size / 2, Math.max(hv * 0.85, 4)); const xy = rootXY(R, g.uc + rng.norm() * hu * 0.1, g.vc);
  vesicleBlob(sc, xy[0], xy[1], a, b, rootAngle(R, g.uc) + rng.norm() * 0.2, g.z, rng, B, stage);
}

function sporeBlob(sc, x, y, r, z, rng, opts) {
  const odF = sc.odF; const layers = rng.int(1, 3); const ecc = rng.chance(0.35) ? rng.range(1.08, 1.35) : rng.range(1, 1.07);
  const drops = []; const nd = rng.int(6, 40); for (let i = 0; i < nd; i++) { const rr = Math.sqrt(rng.next()) * 0.8, an = rng.range(0, TAU); drops.push(Math.cos(an) * rr, Math.sin(an) * rr, rng.range(0.04, 0.16)); }
  const pig = rng.range(0.2, 1); const dev = opts.developing;
  addBlob(sc, { x, y, a: r * ecc, b: r, rot: rng.range(0, TAU), od: odF * rng.range(0.15, 0.45) * (dev ? 0.5 : 1), wall: rng.range(1.2, 2.6) * (dev ? 0.5 : 1), wallW: r * rng.range(0.05, 0.1), layers, inner: rng.range(0.25, 0.6), mat: 0, mat2: 5, pig: pig * 0.012, z, irr: [rng.range(0, 0.05) * (opts.irregular ? 4 : 1), rng.range(0, 0.04) * (opts.irregular ? 3 : 1), rng.range(0, 0.03)], ph: rng.range(0, TAU), tex: rng.range(0.4, 1), sd: rng.u32() & 0xffff, drops });
  sc.count.spores++;
}
function extraradical(sc, cfg, rng, units) {
  const B = cfg.bio, F = sc.F; if (!B.extraradical && !B.spores) return; const st = sc.stage; const G = STAGES[st];
  if (st === 'none') return; const R = sc.roots[0];
  const zEx = () => R.z0 - R.R0 * rng.range(0.4, 1) + rng.norm() * 15; // on the slide surface, below the root midplane
  const area = F.fieldW * F.fieldH / 1e6; // mm²
  // free extraradical network
  if (B.extraradical && G.erh > 0) {
    const n = Math.round(B.erhDensity * rng.range(1, 5) * Math.sqrt(area) * G.erh);
    for (let i = 0; i < n; i++) {
      const edge = rng.int(0, 3); let x = rng.range(0, F.fieldW), y = rng.range(0, F.fieldH), h = rng.range(0, TAU);
      if (edge === 0) { x = -10; h = rng.range(-0.8, 0.8); } else if (edge === 1) { x = F.fieldW + 10; h = Math.PI + rng.range(-0.8, 0.8); } else if (edge === 2) { y = -10; h = Math.PI / 2 + rng.range(-0.8, 0.8); } else { y = F.fieldH + 10; h = -Math.PI / 2 + rng.range(-0.8, 0.8); }
      const outside = !sc.roots.some(Rr => { const q = xyToRoot(Rr, x, y); return Math.abs(q.v) < rootRadius(Rr, q.u) + 5; }); if (!outside) continue;
      growER(sc, rng, x, y, h, rng.range(300, 1800), rng.range(1.6, 3.6), zEx(), B, 2);
    }
  }
  // spores
  if (B.spores && G.erh > 0) {
    const n = Math.round(B.sporeDensity * rng.range(0, 4) * Math.sqrt(area) * (st === 'approach' ? 1.6 : 1));
    for (let i = 0; i < n; i++) {
      let x = rng.range(-0.05, 1.05) * F.fieldW, y = rng.range(-0.05, 1.05) * F.fieldH; const r = Math.exp(rng.range(Math.log(28), Math.log(140)));
      const inside = sc.roots.some(Rr => { const q = xyToRoot(Rr, x, y); return Math.abs(q.v) < rootRadius(Rr, q.u) + r * 0.6; });
      if (inside) continue; const z = zEx();
      const cl = rng.chance(0.2) ? rng.int(2, 5) : 1;
      for (let c = 0; c < cl; c++) {
        const xx = x + (c ? rng.norm() * r * 1.4 : 0), yy = y + (c ? rng.norm() * r * 1.4 : 0); const rr = r * (c ? rng.range(0.6, 1.1) : 1);
        sporeBlob(sc, xx, yy, rr, z, rng, { developing: rng.chance(0.2), irregular: rng.chance(0.2) });
        // subtending hypha (funnel-shaped attachment)
        if (rng.chance(0.7)) { const an = rng.range(0, TAU); const sx = xx + Math.cos(an) * rr * 0.95, sy = yy + Math.sin(an) * rr * 0.95; const w = erWalk(rng, sc, sx, sy, an + rng.norm() * 0.3, rng.range(40, 400), rng.range(3, 7), { taper: true }); if (w.pts.length >= 9) { w.pts[2] = Math.min(rr * 0.18, 12); addTube(sc, w.pts, { od: sc.odF * 0.8, z, wall: 0.45 }); } }
        if (rng.chance(0.25)) { const an = rng.range(0, TAU); const w = erWalk(rng, sc, xx + Math.cos(an) * rr, yy + Math.sin(an) * rr, an, rng.range(80, 600), rng.range(1.8, 3), { branch: 0.5 }); addTube(sc, w.pts, { od: sc.odF * 0.85, z, wall: 0.35 }); sc.count.germ++; }
      }
    }
    // occasional intraradical spores (vesicle-like but thick-walled)
    if (sc.units && sc.units.length && rng.chance(0.25 * B.sporeDensity)) { const U = rng.pick(sc.units); const xy = rootXY(R, U.u + rng.norm() * 60, rng.norm() * R.R0 * 0.3); sporeBlob(sc, xy[0], xy[1], rng.range(20, 45), R.z0 + R.R0 * 0.4, rng, { developing: false }); }
  }
}
function growER(sc, rng, x, y, h, len, r, z, B, depth) {
  const w = erWalk(rng, sc, x, y, h, len, r, { branch: 0.25 + 0.9 * B.branching, taper: rng.chance(0.4), stopAtRoot: rng.chance(0.4) });
  if (w.pts.length < 9) return; addTube(sc, w.pts, { od: sc.odF * rng.range(0.35, 0.75), z, wall: 0.5, gaps: rng.chance(0.15) ? 0.12 : 0, sd: rng.u32() & 0xffff }); sc.count.erh++;
  if (depth > 0) for (const b of w.branches.slice(0, 6)) growER(sc, rng, b[0], b[1], b[2], len * rng.range(0.15, 0.5), b[3], z + rng.norm() * 4, B, depth - 1);
}

// ───────────────────────── negatives & artefacts ─────────────────────────
function negatives(sc, cfg, rng) {
  const B = cfg.bio, F = sc.F, N = B.neg; const lvl = B.negatives; const area = F.fieldW * F.fieldH / 1e6;
  const pr = (k) => clamp(N[k] * lvl * 1.6, 0, 1);
  for (const R of sc.roots) {
    // per-cell appearance flags consumed by the tissue renderer
    R.pDark = 0.025 * pr('darkTissue'); R.pPig = 0.006 * pr('pigment'); R.pDam = R.age === 'damaged' ? 0.18 : 0.03 * pr('damage'); R.pNuc = 0.08 + 0.4 * pr('roundBodies') + (R.age === 'young' ? 0.3 : 0);
    R.damZone = R.age === 'damaged' || rng.chance(pr('damage') * 0.5) ? { u: rng.range(-0.3, 0.3) * F.fieldW, w: rng.range(80, 400) } : null;
    // root hairs
    const vis = visibleURange(R, F); if (!vis) continue;
    const nh = Math.round((B.rootHairs * 14 + pr('hairs') * 10) * (vis[1] - vis[0]) / 1000 * (R.age === 'young' ? 2 : 0.6) * (R.kind === 'lateral' ? 0.5 : 1));
    for (let i = 0; i < nh; i++) {
      const u = rng.range(vis[0], vis[1]); const rr = rootRadius(R, u); if (rr <= 0) continue; const side = rng.chance(0.5) ? 1 : -1; const onFace = rng.chance(0.3);
      const v0 = onFace ? rng.range(-0.8, 0.8) * rr : side * rr * 0.98; const ang = rootAngle(R, u) + side * (Math.PI / 2 + rng.norm() * 0.45) * (onFace ? rng.range(0.2, 1) : 1);
      const p = rootXY(R, u, v0); const L = rng.range(50, 520) * (R.age === 'young' ? 1.4 : 1); const rad = rng.range(2.2, 4.5); const pts = []; let x = p[0], y = p[1], h = ang; const sd = rng.u32() & 0xffff;
      for (let s = 0; s <= L; s += 6) { pts.push(x, y, rad * (s > L - 10 ? lerp(1, 0.75, (s - L + 10) / 10) : 1)); h += fbm1(s / 90, sd, 2) * 0.05 + rng.norm() * 0.012; x += Math.cos(h) * 6; y += Math.sin(h) * 6; }
      const z = R.z0 + (onFace ? (side > 0 ? 1 : -1) * rr : rng.norm() * rr * 0.3); addTube(sc, pts, { od: sc.odT * rng.range(3, 9) + sc.odF * 0.04 * cfg.optics.bgStain, mat: 1, z: z + rng.norm() * R.R0 * 0.6, wall: 1.4, gaps: rng.chance(0.3) ? 0.15 : 0, sd: rng.u32() & 0xffff }); sc.count.hairs++;
    }
    // tissue folds: dark bands along the root
    if (rng.chance(pr('folds') * 0.8)) { const u0 = rng.range(vis[0], vis[1]); const L = rng.range(150, 700); const vv = rng.range(-0.85, 0.85) * R.R0; const uv = []; const sd = rng.u32() & 0xffff; for (let u = u0; u < u0 + L; u += 8) uv.push(u, vv + 10 * fbm1(u / 120, sd, 2)); addTube(sc, uvPath(R, uv, () => rng.range(3, 9)), { od: sc.odT * 12, mat: 1, z: R.z0 + R.R0 * 0.85, wall: 0.9 }); sc.count.folds++; }
  }
  // stain precipitates: sharp dark crystals/specks, clustered
  const np = Math.round(pr('precipitate') * rng.range(0, 6) * Math.sqrt(area) * (1 + cfg.optics.stainIntensity));
  for (let i = 0; i < np; i++) {
    const cx = rng.range(0, F.fieldW), cy = rng.range(0, F.fieldH); const nC = rng.int(1, 25); const d = []; const z = sc.roots[0].z0 + sc.roots[0].R0 * rng.range(-1, 1.1);
    for (let j = 0; j < nC; j++) { const x = cx + rng.norm() * 25, y = cy + rng.norm() * 25; if (rng.chance(0.3)) { const a = rng.range(0, TAU), l = rng.range(3, 14); addTube(sc, [x, y, 0.6, x + Math.cos(a) * l, y + Math.sin(a) * l, 0.5], { od: sc.odF * 3, z, wall: 0 }); } else d.push(x, y, rng.range(0.4, 1.6), sc.odF * rng.range(2, 8)); }
    addDots(sc, d, { mat: 1, z }); sc.count.precip++;
  }
  // air bubbles
  const nb = rng.chance(pr('bubbles')) ? rng.int(1, 3) : 0;
  for (let i = 0; i < nb; i++) { const r = Math.exp(rng.range(Math.log(15), Math.log(Math.min(500, F.fieldW * 0.4)))); addRing(sc, { x: rng.range(-0.1, 1.1) * F.fieldW, y: rng.range(-0.1, 1.1) * F.fieldH, r, w: r * rng.range(0.06, 0.16) + 2, od: rng.range(0.35, 0.9), z: sc.roots[0].z0 + sc.roots[0].R0 * rng.range(0.6, 1.4) }); sc.count.bubbles++; }
  // root debris: small tissue fragments outside the root
  const nd = Math.round(pr('debris') * rng.range(0, 5) * Math.sqrt(area));
  for (let i = 0; i < nd; i++) { const s = rng.range(10, 60); addBlob(sc, { x: rng.range(0, F.fieldW), y: rng.range(0, F.fieldH), a: s, b: s * rng.range(0.3, 0.8), rot: rng.range(0, TAU), od: sc.odT * rng.range(10, 40), wall: 1.2, wallW: 1.2, inner: 0.4, mat: 1, z: sc.roots[0].z0 - sc.roots[0].R0 * rng.range(0, 1), irr: [rng.range(0.1, 0.35), rng.range(0.1, 0.3), rng.range(0.05, 0.2)], ph: rng.range(0, TAU), tex: 1, cellsTex: rng.range(8, 20), sd: rng.u32() & 0xffff }); sc.count.debris++; }
  // dust and fibres at other depths (often out of focus)
  const nu = Math.round(pr('dust') * rng.range(2, 14) * Math.sqrt(area));
  for (let i = 0; i < nu; i++) {
    const z = sc.roots[0].z0 + rng.range(-3, 3) * sc.roots[0].R0; const x = rng.range(0, F.fieldW), y = rng.range(0, F.fieldH);
    if (rng.chance(0.3)) { const L = rng.range(60, 600); const pts = []; let h = rng.range(0, TAU), xx = x, yy = y; const sd = rng.u32() & 0xffff; const r = rng.range(1, 5); for (let s = 0; s <= L; s += 8) { pts.push(xx, yy, r); h += fbm1(s / 90, sd, 2) * 0.12; xx += Math.cos(h) * 8; yy += Math.sin(h) * 8; } addTube(sc, pts, { od: rng.range(0.004, 0.02), mat: 3, z, wall: 0.5 }); }
    else addDots(sc, [x, y, rng.range(1, 12), rng.range(0.05, 0.4)], { mat: 3, z });
    sc.count.dust++;
  }
  // out-of-focus stained blobs (fungal-looking but far from the focal plane)
  const no = Math.round(pr('oof') * rng.range(0, 3));
  for (let i = 0; i < no; i++) { const R = sc.roots[0]; const vis = visibleURange(R, F); if (!vis) break; const u = rng.range(vis[0], vis[1]); const xy = rootXY(R, u, rng.range(-0.8, 0.8) * R.R0); addBlob(sc, { x: xy[0], y: xy[1], a: rng.range(10, 35), b: rng.range(8, 25), rot: rng.range(0, TAU), od: sc.odF * rng.range(0.2, 0.6), wall: 0.3, inner: 1, mat: 1, z: R.z0 - R.R0 * rng.range(0.6, 1), irr: [0.2, 0.1, 0.1], ph: rng.range(0, TAU), tex: 0.8, sd: rng.u32() & 0xffff }); sc.count.oof++; }
  // non-AM fungi: thin, regularly septate hyphae with right-angle branching
  if (rng.chance(pr('nonAM') * 0.9)) { const n = rng.int(1, 4); for (let i = 0; i < n; i++) { const w = erWalk(rng, sc, rng.range(0, F.fieldW), rng.range(0, F.fieldH), rng.range(0, TAU), rng.range(150, 900), rng.range(1, 1.8), { enter: true, branch: 0.4 }); addTube(sc, w.pts, { od: sc.odF * 0.45, z: sc.roots[0].z0 + sc.roots[0].R0 * rng.range(0.5, 1.05), wall: 0.5, septa: rng.range(10, 22) }); for (const b of w.branches.slice(0, 3)) { const w2 = erWalk(rng, sc, b[0], b[1], b[2] + Math.PI / 2 * (rng.chance(0.5) ? 1 : -1) - (b[2] - b[2]), rng.range(40, 200), 1.1, { enter: true }); addTube(sc, w2.pts, { od: sc.odF * 0.45, z: sc.roots[0].z0 + sc.roots[0].R0 * 0.9, wall: 0.5, septa: rng.range(10, 22) }); } sc.count.nonAM++; } }
  // dark septate endophytes: brown melanised septate hyphae + microsclerotia
  if (rng.chance(pr('dse') * 0.9)) {
    const R = sc.roots[0]; const vis = visibleURange(R, F); if (vis) {
      const n = rng.int(1, 3); for (let i = 0; i < n; i++) { const u = rng.range(vis[0], vis[1]); const v = rng.range(-0.8, 0.8) * R.R0; const p = rootXY(R, u, v); const w = erWalk(rng, sc, p[0], p[1], rootAngle(R, u) + rng.norm() * 0.6, rng.range(150, 700), rng.range(1.6, 3), { enter: true, branch: 0.3 }); addTube(sc, w.pts, { od: sc.odT * 30, mat: 2, z: R.z0 + R.R0 * 0.6, wall: 0.7, septa: rng.range(12, 30) }); sc.count.dse++; }
      if (rng.chance(0.6)) { const u = rng.range(vis[0], vis[1]); const c = rootXY(R, u, rng.range(-0.6, 0.6) * R.R0); const nc = rng.int(6, 30); for (let j = 0; j < nc; j++) addBlob(sc, { x: c[0] + rng.norm() * 12, y: c[1] + rng.norm() * 8, a: rng.range(3, 7), b: rng.range(3, 6), rot: rng.range(0, TAU), od: sc.odT * 50, wall: 1.4, wallW: 1, inner: 0.7, mat: 2, z: R.z0 + R.R0 * 0.6, irr: [0.1, 0.05, 0], ph: rng.range(0, TAU), tex: 0.3, sd: rng.u32() & 0xffff }); sc.count.microsclerotia++; }
    }
  }
}

// ───────────────────────── scene ─────────────────────────
function buildScene(cfgIn, seedIn) {
  const cfg = normalizeConfig(cfgIn); const seed = (seedIn != null ? seedIn : cfg.seed) >>> 0; const rng = new RNG(hash3(seed, strHash('myco'), 1));
  const F = frameFor(cfg); const O = cfg.optics;
  const sc = { v: VERSION, seed, F, prims: [], count: { arb: 0, arbCollapse: 0, arbDegen: 0, arbCoils: 0, ves: 0, irh: 0, erh: 0, coils: 0, hyphopodia: 0, spores: 0, germ: 0, hairs: 0, folds: 0, precip: 0, bubbles: 0, debris: 0, dust: 0, oof: 0, nonAM: 0, dse: 0, microsclerotia: 0 } };
  const rr = buildRoots(cfg, rng.fork('roots'), F); sc.roots = rr.roots; sc.geom = rr.geom; sc.age = rr.age;
  // optical densities: fungus per µm, plant tissue per µm (stain-dependent), with uneven staining
  const si = O.stainIntensity * (1 - 0.7 * O.destain);
  sc.odF = 0.04 + 0.17 * si; sc.odT = (0.0014 + 0.004 * (1 - O.transparency)) * (0.4 + 0.9 * O.stainIntensity);
  sc.stage = stageOf(cfg, rng);
  colonize(sc, cfg, rng.fork('col'));
  negatives(sc, cfg, rng.fork('neg'));
  // optics constants sampled per image
  const orng = rng.fork('optics');
  sc.opt = {
    focusZ: (() => { const R = sc.roots[0]; return R.z0 + R.R0 * (1 - 2 * clamp(O.focus, 0, 1)); })(),
    tiltX: orng.norm() * 0.02 * (0.5 + O.artefacts), tiltY: orng.norm() * 0.02 * (0.5 + O.artefacts), fieldCurv: orng.range(0, 1) * O.artefacts * 0.4,
    illumAng: orng.range(0, TAU), stainSeed: orng.u32() & 0xffff, mottleSeed: orng.u32() & 0xffff, noiseSeed: orng.u32() & 0xffff, vigCx: 0.5 + orng.norm() * 0.06, vigCy: 0.5 + orng.norm() * 0.06,
    caSign: orng.chance(0.5) ? 1 : -1, flat: orng.range(0.3, 0.55), // specimens are flattened under the coverslip
  };
  return sc;
}
function sceneSummary(sc) { return { stage: sc.stage, morphotype: sc.morph || null, geometry: sc.geom, rootAge: sc.age, roots: sc.roots.length, counts: { ...sc.count } }; }

// ───────────────────────── renderer ─────────────────────────
const LV = [0, 1.2, 3.2, 8, 20]; const NL = LV.length;
function spectra(cfg) {
  const O = cfg.optics; const st = STAINS[O.stain] || STAINS.trypan;
  let sv = O.fungusVec || (O.stain === 'custom' ? stainVecFromColor(O.customStain) : st.vec); sv = sv.slice();
  let tv = O.tissueVec || (O.stain === 'custom' ? stainVecFromColor(O.customStain) : st.tvec); tv = tv.slice();
  const tissue = [0.3, 0.3, 0.22]; // cleared root tissue: nearly colourless, faintly yellow
  const bgS = O.bgStain; const tstain = [0, 1, 2].map(c => tv[c] * (0.35 + 0.65 * bgS) + tissue[c] * 0.12);
  return [sv, tstain, [0.42, 0.62, 1.0], [0.82, 0.82, 0.8], tissue, [0.25, 0.5, 1.0], [-1, -1, -1]];
}
function boxBlurH(src, dst, w, h, r, ch) { const iarr = 1 / (r + r + 1); for (let c = 0; c < ch; c++) for (let y = 0; y < h; y++) { let ti = y * w, li = ti, ri = ti + r; const fv = src[ti * ch + c], lv = src[(ti + w - 1) * ch + c]; let val = (r + 1) * fv; for (let j = 0; j < r; j++) val += src[(ti + Math.min(j, w - 1)) * ch + c]; for (let j = 0; j <= r; j++) { val += src[Math.min(ri, ti + w - 1) * ch + c] - fv; dst[ti * ch + c] = val * iarr; ri++; ti++; } for (let j = r + 1; j < w - r; j++) { val += src[ri * ch + c] - src[li * ch + c]; dst[ti * ch + c] = val * iarr; ri++; li++; ti++; } for (let j = Math.max(w - r, r + 1); j < w; j++) { val += lv - src[li * ch + c]; dst[ti * ch + c] = val * iarr; li++; ti++; } } }
function boxBlurV(src, dst, w, h, r, ch) { const iarr = 1 / (r + r + 1); for (let c = 0; c < ch; c++) for (let x = 0; x < w; x++) { let ti = x, li = ti, ri = ti + r * w; const fv = src[ti * ch + c], lv = src[(ti + w * (h - 1)) * ch + c]; let val = (r + 1) * fv; for (let j = 0; j < r; j++) val += src[(ti + Math.min(j, h - 1) * w) * ch + c]; for (let j = 0; j <= r; j++) { val += src[Math.min(ri, x + w * (h - 1)) * ch + c] - fv; dst[ti * ch + c] = val * iarr; ri += w; ti += w; } for (let j = r + 1; j < h - r; j++) { val += src[ri * ch + c] - src[li * ch + c]; dst[ti * ch + c] = val * iarr; li += w; ri += w; ti += w; } for (let j = Math.max(h - r, r + 1); j < h; j++) { val += lv - src[li * ch + c]; dst[ti * ch + c] = val * iarr; li += w; ti += w; } } }
function gaussBlur(buf, tmp, w, h, sigma, ch) { if (sigma < 0.3) return; const n = 3; const wIdeal = Math.sqrt((12 * sigma * sigma / n) + 1); let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--; const wu = wl + 2; const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4)); for (let i = 0; i < n; i++) { const r = ((i < m ? wl : wu) - 1) / 2; if (r < 1) { // tiny sigma: 3-tap kernel
      const k = sigma * sigma / n; const a = k / (1 + 2 * k), b = 1 - 2 * a; for (let c = 0; c < ch; c++) { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i0 = (y * w + x) * ch + c; tmp[i0] = buf[i0] * b + a * (buf[(y * w + Math.max(0, x - 1)) * ch + c] + buf[(y * w + Math.min(w - 1, x + 1)) * ch + c]); } for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i0 = (y * w + x) * ch + c; buf[i0] = tmp[i0] * b + a * (tmp[(Math.max(0, y - 1) * w + x) * ch + c] + tmp[(Math.min(h - 1, y + 1) * w + x) * ch + c]); } } continue; }
    boxBlurH(buf, tmp, w, h, r, ch); boxBlurV(tmp, buf, w, h, r, ch); } }

function blurSigmaPx(sc, cfg, z, X, Y) { // defocus blur (px) of a structure at depth z, imaged at pixel (X,Y)
  const F = sc.F, O = cfg.optics, o = sc.opt; const nx = X / F.W - 0.5, ny = Y / F.H - 0.5;
  const zf = o.focusZ + (o.tiltX * nx + o.tiltY * ny) * F.fieldW + o.fieldCurv * (nx * nx + ny * ny) * 40;
  const NAe = F.NA * 0.6; // condenser stopped down: effective illumination NA
  const dofUm = (0.55 / (NAe * NAe) + 6.5 / (F.mag * NAe)) * 0.5 * O.dof; const dz = Math.max(0, Math.abs(z - zf) * o.flat - dofUm * 0.5);
  const geo = dz * NAe * 0.42; const diff = 0.21 * 0.55 / F.NA; const base = O.blur * 1.6 * F.upp;
  return Math.sqrt(geo * geo + diff * diff + base * base) / F.upp;
}
function levelWeights(s, out) { if (s >= LV[NL - 1]) { out[0] = NL - 1; out[1] = NL - 1; out[2] = 1; return out; } let l = 0; while (s > LV[l + 1]) l++; const t = (s - LV[l]) / (LV[l + 1] - LV[l]); out[0] = l; out[1] = l + 1; out[2] = 1 - t; return out; }

function renderTile(sc, cfgIn, tx, ty, tw, th, out, outW, specIn, ox, oy) {
  ox = ox || 0; oy = oy || 0;
  const cfg = cfgIn; const F = sc.F, O = cfg.optics, o = sc.opt; const upp = F.upp;
  const M = Math.ceil(LV[NL - 1] * 3.3) + 6; const X0 = tx - M, Y0 = ty - M, W = tw + 2 * M, H = th + 2 * M; const NP = W * H;
  const spec = specIn || spectra(cfg);
  const L = []; for (let l = 0; l < NL; l++) L.push(new Float32Array(NP * 3));
  const lw = [0, 0, 0]; const tmp = new Float32Array(NP * 3);
  const dep = (l, i, a, s) => { const b = L[l]; const j = i * 3; b[j] += a * s[0]; b[j + 1] += a * s[1]; b[j + 2] += a * s[2]; };
  // ── root tissue: cylindrical shells of cells, evaluated analytically per pixel
  const mixS = (s1, s2, t) => [lerp(s1[0], s2[0], t), lerp(s1[1], s2[1], t), lerp(s1[2], s2[2], t)];
  const sT = spec[4], sTS = spec[1], sP = spec[2]; const bgS = O.bgStain; const wallSpec = mixS(sT, mixS(sTS, spec[0], 0.25), 0.85 + 0.15 * bgS);
  const cellSpec = mixS(sT, sTS, 0.8 + 0.2 * bgS);
  const odT = sc.odT; const stainSd = o.stainSeed; const uneven = 1 - O.stainEvenness;
  const wallScale = 0.38 * (0.5 + 0.8 * O.stainIntensity) * (0.7 + 0.6 * (1 - O.transparency)) * (0.75 + 0.5 * cfg.bio.rootComplexity);
  const G = 8; // coarse grid step for root coordinates
  for (const R of sc.roots) {
    // coarse (u,v) map for this tile
    const GX0 = Math.floor(X0 / G) * G, GY0 = Math.floor(Y0 / G) * G; // grid aligned globally so tiles agree
    const gw = Math.ceil((X0 + W - GX0) / G) + 2, gh = Math.ceil((Y0 + H - GY0) / G) + 2; const gu = new Float32Array(gw * gh), gv = new Float32Array(gw * gh);
    const pts = R.cl.pts, n = R.cl.n, ds = R.cl.ds; let any = false;
    const reach = (R.R0 * 1.15 + 30) ; const tileCx = (X0 + W / 2) * upp, tileCy = (Y0 + H / 2) * upp, tileRad = Math.hypot(W, H) / 2 * upp + reach;
    const segIdx = []; for (let i = 0; i < n - 1; i++) { const dx = pts[i * 2] - tileCx, dy = pts[i * 2 + 1] - tileCy; if (dx * dx + dy * dy < (tileRad + ds) ** 2) segIdx.push(i); }
    if (!segIdx.length) continue;
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      const x = (GX0 + gx * G) * upp, y = (GY0 + gy * G) * upp; let best = 1e18, bu = 0, bv = 0;
      for (let q = 0; q < segIdx.length; q++) { const i = segIdx[q]; const x0 = pts[i * 2], y0 = pts[i * 2 + 1], tx_ = pts[i * 2 + 2] - x0, ty_ = pts[i * 2 + 3] - y0; const l2 = tx_ * tx_ + ty_ * ty_ || 1; let a = ((x - x0) * tx_ + (y - y0) * ty_) / l2; const aa = a < 0 ? 0 : a > 1 ? 1 : a; const qx = x0 + tx_ * aa - x, qy = y0 + ty_ * aa - y; const d = qx * qx + qy * qy; if (d < best) { best = d; const ll = Math.sqrt(l2); bu = R.cl.u0 + (i + a) * ds; bv = (-(ty_) * (x - x0) + tx_ * (y - y0)) / ll; } }
      gu[gy * gw + gx] = bu; gv[gy * gw + gx] = bv; if (Math.abs(bv) < reach) any = true;
    }
    if (!any) continue;
    const shells = R.shells; const nS = shells.length; const steleI = nS - 1; const z0 = R.z0;
    const rimW = Math.max(0.9, upp * 0.9);
    for (let py = 0; py < H; py++) {
      const gyf = (Y0 + py - GY0) / G, gy = Math.floor(gyf), fy = gyf - gy;
      for (let px = 0; px < W; px++) {
        const gxf = (X0 + px - GX0) / G, gx = Math.floor(gxf), fx = gxf - gx; const g0 = gy * gw + gx;
        const v = (gv[g0] * (1 - fx) + gv[g0 + 1] * fx) * (1 - fy) + (gv[g0 + gw] * (1 - fx) + gv[g0 + gw + 1] * fx) * fy;
        if (Math.abs(v) > R.R0 * 1.4 + 10) continue;
        const u = (gu[g0] * (1 - fx) + gu[g0 + 1] * fx) * (1 - fy) + (gu[g0 + gw] * (1 - fx) + gu[g0 + gw + 1] * fx) * fy;
        let r = rootRadius(R, u); if (r <= 0) continue;
        const edgeW = 1 + 0.012 * fbm1(u / 35 + (v > 0 ? 100 : 0), R.sd + 21, 3) + (R.damZone ? 0.035 * fbm1(u / 14, R.sd + 4, 2) * smooth(R.damZone.w, R.damZone.w * 0.4, Math.abs(u - R.damZone.u)) : 0); r *= edgeW;
        const x = v / r; if (x <= -1 || x >= 1) { continue; }
        const X = X0 + px, Y = Y0 + py; const i = py * W + px;
        const T = Math.sqrt(1 - x * x);
        const sUneven = 1 + uneven * 0.9 * fbm2(X * upp / 180, Y * upp / 180, stainSd, 3);
        // edge antialias: fraction of pixel inside the root
        const cov = clamp((r - Math.abs(v)) / upp + 0.5, 0, 1);
        // bulk tissue absorbance (path length through the cylinder), deposited at the midplane depth
        const bulk = odT * 2 * r * Math.pow(T, 0.6) * (0.75 + 0.25 * vnoise2(u / 50, v / 50, R.sd)) * sUneven * cov;
        levelWeights(blurSigmaPx(sc, cfg, z0, X, Y), lw); dep(lw[0], i, bulk * lw[2], cellSpec); dep(lw[1], i, bulk * (1 - lw[2]), cellSpec);
        for (let s = 0; s < nS; s++) {
          const S = shells[s]; const rr = S.rho * r; if (Math.abs(v) >= rr) continue;
          const xs = v / rr; const tf = Math.asin(xs); const cs = Math.sqrt(1 - xs * xs); const wob = shellWob(S, u);
          // membrane seen tangentially at the shell rim → longitudinal lines
          const memb = S.mem * Math.min(1 / Math.max(cs, 0.05), 6) * (rimW / (rimW + 2)) * 0.35;
          const lay = S.kind === 'epi' ? 1 : S.kind === 'hyp' ? 0.85 : S.kind === 'cortex' ? (S.ci === 0 ? 0.55 : lerp(0.32, 0.16, S.ci / Math.max(1, S.nc - 1))) : S.kind === 'endo' ? 0.3 : 0.4;
          for (let side = 0; side < 2; side++) {
            if (side === 1 && S.kind === 'hyp') continue; const layW = lay * (side === 1 ? 0.3 : 1);
            const th = side === 0 ? tf : Math.PI - tf; const zz = z0 + (side === 0 ? 1 : -1) * rr * cs;
            const sig = blurSigmaPx(sc, cfg, zz, X, Y); levelWeights(sig, lw);
            const tw_ = wrapTheta(S, th - wob); const f = bsearch(S.th, tw_, 0, S.nf); const t0 = S.th[f], t1 = S.th[f + 1];
            const dTh = Math.min(tw_ - t0, t1 - tw_); const dSide = dTh * rr * cs; // projected distance to side wall (µm)
            const tc = (t0 + t1) / 2; const uu = u + S.tilt[f] * (tw_ - tc) * rr; const cb = S.cells[f]; const k = (uu < cb[0] || uu >= cb[cb.length - 1]) ? -1 : bsearch(cb, uu, 0, cb.length - 1);
            let dEnd = 1e9; if (k >= 0) dEnd = Math.min(uu - cb[k], cb[k + 1] - uu);
            const ww = Math.max(S.kind === 'stele' ? 0.6 : 0.8, upp * 0.55); const wa = (S.kind === 'stele' ? 0.6 : 0.9) / ww; const g = S.gap[f];
            let wall = g > 0 ? 0.6 * (Math.exp(-(((dSide - g) / ww) ** 2)) + Math.exp(-(((dSide + g) / ww) ** 2))) : Math.exp(-((dSide / ww) ** 2));
            wall += Math.exp(-(((dEnd + 0.8 * fbm1(dSide / 9, f * 31 + k, 1)) / ww) ** 2)) * 1.1;
            let a = (wall * wa * S.wall + memb * 0.25) * wallScale * layW;
            let extra = 0, pig = 0;
            if (k >= 0) {
              const ch = hash3(s * 7919 + f, k, R.sd);
              const cu = ch * U32;
              a *= 0.75 + 0.5 * ((ch >>> 8) & 255) / 255; // per-cell wall visibility
              if (S.kind === 'stele' && R.xylemFiles.has(f)) { const ph = (uu + (tw_ - t0) * rr * 0.6) / R.xylemPer; const st_ = Math.max(0, Math.cos(ph * TAU)); a += st_ ** 6 * wallScale * 0.7; }
              if (side === 0 && s < nS - 2) {
                const din = Math.min(dSide, dEnd); const inner = smooth(0, 4, din);
                if (cu < R.pDark) extra += inner * 0.35 * sc.odF * (0.4 + ((ch >>> 16) & 255) / 255) * (0.7 + 0.3 * vnoise2(u / 6, v / 6, ch & 0xffff)); // non-specific dark staining of a whole cell
                else if (cu < R.pDark + R.pPig) pig += smooth(0, 12, din) * odT * 60 * (0.5 + ((ch >>> 16) & 255) / 255) * (0.6 + 0.4 * vnoise2(u / 9, v / 9, ch & 0xfff));
                if (((ch >>> 4) & 1023) / 1023 < R.pNuc * (S.kind === 'cortex' ? 0.6 : 1)) { const nu_ = cb[k] + (cb[k + 1] - cb[k]) * (0.25 + 0.5 * ((ch >>> 14) & 255) / 255), nt = t0 + (t1 - t0) * (0.3 + 0.4 * ((ch >>> 22) & 255) / 255); const nr = 4 + ((ch >>> 27) & 7); const dn = Math.hypot(u - nu_, (tw_ - nt) * rr * cs); if (dn < nr + 1) extra += sc.odF * 0.12 * Math.sqrt(Math.max(0, 1 - (dn / nr) ** 2)) * nr * 0.35; }
                if (R.damZone && cu > 0.45) { const dz_ = smooth(R.damZone.w, R.damZone.w * 0.4, Math.abs(u - R.damZone.u)); if (dz_ > 0) { const wr = fbm2(u / 11, v / 11, (ch & 0xffff) + 5, 2); a = a * (1 - 0.5 * dz_) + Math.max(0, Math.abs(wr) < 0.05 ? 1 : 0) * wallScale * 0.9 * dz_; pig += odT * 25 * dz_ * Math.max(0, wr + 0.3); } }
                if (cu > 1 - R.pDam) { const wr = fbm2(u / 4, v / 4, ch & 0xffff, 2); a += Math.max(0, wr - 0.35) * wallScale * 3; pig += odT * 40 * Math.max(0, wr); }
              }
            }
            a *= sUneven * cov; extra *= sUneven * cov; pig *= cov;
            if (a > 0) { dep(lw[0], i, a * lw[2], wallSpec); dep(lw[1], i, a * (1 - lw[2]), wallSpec); }
            if (extra > 0) { dep(lw[0], i, extra * lw[2], spec[0]); dep(lw[1], i, extra * (1 - lw[2]), spec[0]); }
            if (pig > 0) { dep(lw[0], i, pig * lw[2], sP); dep(lw[1], i, pig * (1 - lw[2]), sP); }
          }
        }
      }
    }
  }
  // ── primitives (fungal structures, hairs, artefacts)
  const scratch = new Float32Array(NP); const tx0 = X0 * upp, ty0 = Y0 * upp, tx1 = (X0 + W) * upp, ty1 = (Y0 + H) * upp;
  let cxImg = 0, cyImg = 0; // σ evaluated at each primitive's own centre so tiles agree
  const flush = (bx0, by0, bx1, by1, s, z, mul, gaps, sd) => {
    const sig = blurSigmaPx(sc, cfg, z, cxImg, cyImg); levelWeights(sig, lw);
    for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) { const i = y * W + x; let a = scratch[i]; if (!a) continue; scratch[i] = 0; a *= mul; if (gaps > 0) { const gn = vnoise2((X0 + x) * upp / 16, (Y0 + y) * upp / 16, sd); a *= smooth(gaps * 0.9, gaps * 0.9 + 0.12, gn); } dep(lw[0], i, a * lw[2], s); dep(lw[1], i, a * (1 - lw[2]), s); }
  };
  for (const P of sc.prims) {
    const bb = P.bb; if (bb[2] < tx0 || bb[0] > tx1 || bb[3] < ty0 || bb[1] > ty1) continue; cxImg = (bb[0] + bb[2]) / 2 / upp; cyImg = (bb[1] + bb[3]) / 2 / upp;
    const s = spec[P.mat] || spec[0];
    if (P.t === 'tube') {
      const p = P.p; let bx0 = 1e9, by0 = 1e9, bx1 = -1, by1 = -1; const wallF = P.wall;
      for (let q = 0; q + 5 < p.length; q += 3) {
        const ax = p[q] / upp - X0, ay = p[q + 1] / upp - Y0, bx = p[q + 3] / upp - X0, by = p[q + 4] / upp - Y0; const ra = p[q + 2] / upp, rb = p[q + 5] / upp; const rm = Math.max(ra, rb, 0.6) + 1.5;
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - rm)), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx) + rm)), y0 = Math.max(0, Math.floor(Math.min(ay, by) - rm)), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by) + rm)); if (x0 > x1 || y0 > y1) continue;
        if (x0 < bx0) bx0 = x0; if (y0 < by0) by0 = y0; if (x1 > bx1) bx1 = x1; if (y1 > by1) by1 = y1;
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-6;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const t = clamp(((x - ax) * dx + (y - ay) * dy) / l2, 0, 1); const qx = ax + dx * t - x, qy = ay + dy * t - y; const d = Math.sqrt(qx * qx + qy * qy);
          const rp = ra + (rb - ra) * t; const re = Math.max(rp, 0.6); if (d > re + 0.7) continue;
          const cons = (rp / re) * (rp / re); const de = Math.min(d, re); let h = 2 * Math.sqrt(re * re - de * de) * cons * clamp(re + 0.7 - d, 0, 1);
          h += wallF * cons * re * 1.2 * Math.exp(-(((d - re * 0.82) / (0.22 * re + 0.45)) ** 2));
          const i = y * W + x; const val = h * upp; if (val > scratch[i]) scratch[i] = val;
        }
      }
      if (P.septa > 0 && bx1 >= 0) { // septa: thin cross-walls every `septa` µm
        let acc = 0; for (let q = 0; q + 5 < p.length; q += 3) { const sl = Math.hypot(p[q + 3] - p[q], p[q + 4] - p[q + 1]); acc += sl; if (acc > P.septa) { acc = 0; const cx_ = p[q + 3] / upp - X0, cy_ = p[q + 4] / upp - Y0; const r_ = Math.max(p[q + 5] / upp, 0.7); const xx0 = Math.max(0, Math.floor(cx_ - r_ - 1)), xx1 = Math.min(W - 1, Math.ceil(cx_ + r_ + 1)), yy0 = Math.max(0, Math.floor(cy_ - r_ - 1)), yy1 = Math.min(H - 1, Math.ceil(cy_ + r_ + 1)); const nx = -(p[q + 4] - p[q + 1]) / (sl || 1), ny = (p[q + 3] - p[q]) / (sl || 1); for (let y = yy0; y <= yy1; y++) for (let x = xx0; x <= xx1; x++) { const along = (x - cx_) * ny * -1 + (y - cy_) * nx; const across = (x - cx_) * nx + (y - cy_) * ny; void along; const dd = Math.abs((x - cx_) * (-ny) + (y - cy_) * nx); if (Math.abs(across) <= r_ && dd < 0.8) scratch[y * W + x] += r_ * upp * 0.9; } } } }
      if (bx1 >= 0) flush(bx0, by0, bx1, by1, s, P.z, P.od, P.gaps, P.sd);
    } else if (P.t === 'dots') {
      const d = P.d; const sig = blurSigmaPx(sc, cfg, P.z, cxImg, cyImg); levelWeights(sig, lw);
      for (let q = 0; q < d.length; q += 4) {
        const cx = d[q] / upp - X0, cy = d[q + 1] / upp - Y0, rp = d[q + 2] / upp; const re = Math.max(rp, 0.6); const amp = d[q + 3] * 2 * d[q + 2] * (rp / re) * (rp / re);
        const x0 = Math.max(0, Math.floor(cx - re - 1)), x1 = Math.min(W - 1, Math.ceil(cx + re + 1)), y0 = Math.max(0, Math.floor(cy - re - 1)), y1 = Math.min(H - 1, Math.ceil(cy + re + 1));
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const dd = Math.hypot(x - cx, y - cy); if (dd > re + 0.7) continue; const h = Math.sqrt(Math.max(0, 1 - (Math.min(dd, re) / re) ** 2)) * clamp(re + 0.7 - dd, 0, 1) * amp; const i = y * W + x; dep(lw[0], i, h * lw[2], s); dep(lw[1], i, h * (1 - lw[2]), s); }
      }
    } else if (P.t === 'blob') {
      const sig = blurSigmaPx(sc, cfg, P.z, cxImg, cyImg); levelWeights(sig, lw); const s2 = P.mat2 != null ? spec[P.mat2] : null;
      const cx = P.x / upp - X0, cy = P.y / upp - Y0; const ap = P.a / upp, bp = P.b / upp; const rm = Math.max(ap, bp) * 1.35 + 2; const cr = Math.cos(P.rot), sr = Math.sin(P.rot);
      const x0 = Math.max(0, Math.floor(cx - rm)), x1 = Math.min(W - 1, Math.ceil(cx + rm)), y0 = Math.max(0, Math.floor(cy - rm)), y1 = Math.min(H - 1, Math.ceil(cy + rm));
      const irr = P.irr || [0, 0, 0]; const wallW = (P.wallW || Math.max(0.8, P.b * 0.05)) / upp; const thick = Math.min(P.a, P.b) * 2; const layers = P.layers || 1; const drops = P.drops || null;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const lx = ((x - cx) * cr + (y - cy) * sr), ly = (-(x - cx) * sr + (y - cy) * cr); const ang = Math.atan2(ly / bp, lx / ap);
        const def = 1 + irr[0] * Math.cos(2 * ang + P.ph) + irr[1] * Math.cos(3 * ang + P.ph * 1.7) + irr[2] * Math.cos(5 * ang + P.ph * 0.6);
        const rho = Math.sqrt((lx / ap) ** 2 + (ly / bp) ** 2) / def; const rpx = Math.sqrt(ap * bp) * def; const edgeD = (rho - 1) * rpx; // px from outline
        if (edgeD > 2.5) continue; const cov = clamp(0.5 - edgeD, 0, 1);
        let body = Math.sqrt(Math.max(0, 1 - Math.min(rho, 1) ** 2)) * thick * cov;
        let tex = 1; if (P.tex) { const ux = (P.x + (x - cx) * upp), uy = (P.y + (y - cy) * upp); tex = 1 + P.tex * 0.5 * fbm2(ux / 3.5, uy / 3.5, P.sd, 3); if (P.cellsTex) tex += 0.9 * Math.max(0, 1 - Math.abs(fbm2(ux / P.cellsTex, uy / P.cellsTex, P.sd + 1, 2)) * 12); }
        let wall = 0; for (let ly_ = 0; ly_ < layers; ly_++) { const off = ly_ * wallW * 1.3; wall += Math.exp(-(((edgeD + off + wallW * 0.5) / (wallW * 0.6 + 0.4)) ** 2)) * (1 - ly_ * 0.25); }
        let dropA = 0; if (drops) { const nx = lx / ap / def, ny = ly / bp / def; for (let q = 0; q < drops.length; q += 3) { const dd = Math.hypot(nx - drops[q], ny - drops[q + 1]) / drops[q + 2]; if (dd < 1.25) dropA += dd < 1 ? -0.7 * Math.sqrt(1 - dd * dd) : 0.5 * (1.25 - dd) * 4; } }
        const i = y * W + x; const inner = (P.inner != null ? P.inner : 1);
        const a = P.od * (body * upp * inner * 0.1 * tex * (1 + 0.6 * dropA) + wall * P.wall * wallW * upp * 0.9);
        if (a > 0) { dep(lw[0], i, a * lw[2], s); dep(lw[1], i, a * (1 - lw[2]), s); }
        if (s2 && P.pig) { const pa = P.pig * (body * upp * tex + wall * 6); dep(lw[0], i, pa * lw[2], s2); dep(lw[1], i, pa * (1 - lw[2]), s2); }
        if (drops && dropA > 0.2) { const pa = -0.015 * dropA * cov; dep(lw[0], i, pa * lw[2], spec[3]); dep(lw[1], i, pa * (1 - lw[2]), spec[3]); }
      }
    } else if (P.t === 'ring') { // air bubble: thick dark refractive rim, bright centre
      const sig = blurSigmaPx(sc, cfg, P.z, cxImg, cyImg); levelWeights(sig, lw);
      const cx = P.x / upp - X0, cy = P.y / upp - Y0, rp = P.r / upp, wp = P.w / upp; const x0 = Math.max(0, Math.floor(cx - rp - 3)), x1 = Math.min(W - 1, Math.ceil(cx + rp + 3)), y0 = Math.max(0, Math.floor(cy - rp - 3)), y1 = Math.min(H - 1, Math.ceil(cy + rp + 3));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const d = Math.hypot(x - cx, y - cy); if (d > rp + 2) continue; const e = rp - d; const rim = e < 0 ? clamp(1 + e, 0, 1) : Math.exp(-((e / wp) ** 2) * 1.5) + 0.25 * Math.exp(-(((e - wp * 1.6) / (wp * 0.4 + 0.5)) ** 2)); const ctr = d < rp - wp * 2 ? -0.05 * Math.exp(-((d / (rp * 0.35)) ** 2)) : 0; const a = P.od * rim + ctr; const i = y * W + x; dep(lw[0], i, a * lw[2], spec[3]); dep(lw[1], i, a * (1 - lw[2]), spec[3]); }
    }
  }
  // ── depth-dependent PSF: blur each level, then sum
  const od = L[0];
  for (let l = 1; l < NL; l++) { gaussBlur(L[l], tmp, W, H, LV[l], 3); const b = L[l]; for (let q = 0; q < NP * 3; q++) od[q] += b[q]; }
  // background mounting medium (faint tint, mottling) + slight lens unsharp/halo
  if (O.sharpen > 0) { tmp.set(od); gaussBlur(tmp, L[1], W, H, 1.6, 3); const k = O.sharpen * 0.9; for (let q = 0; q < NP * 3; q++) od[q] += k * (od[q] - tmp[q]); }
  // ── camera: illumination, Beer–Lambert transmission, exposure, noise, tone
  const bgTone = O.bgTone; const stainBg = spec[1]; const bgOD = 0.02 + 0.05 * O.bgStain * O.stainIntensity; const bgVec = [lerp(0.6, stainBg[0], bgTone), lerp(0.62, stainBg[1], bgTone), lerp(0.75, stainBg[2], bgTone)];
  const ct = O.colorTemp; const tnt = O.tint || 0; const ill = [lerp(1.0, 0.88, ct) * (1 + 0.03 * tnt), 0.97 * (1 - 0.04 * tnt), lerp(0.88, 1.06, ct) * (1 + 0.03 * tnt)];
  const target = lerp(0.6, 1.03, O.background); const targetLin = Math.pow(target, 2.2);
  const bgT = [0, 1, 2].map(c => ill[c] * Math.pow(10, -bgOD * bgVec[c])); const bgLum = 0.299 * bgT[0] + 0.587 * bgT[1] + 0.114 * bgT[2];
  const gain = targetLin / bgLum * Math.pow(2, O.exposure) * lerp(0.75, 1.05, O.illumination);
  const vig = O.vignetting, grad = O.gradient; const gdx = Math.cos(o.illumAng), gdy = Math.sin(o.illumAng); const shot = 0.0035 * O.noise * O.noise + 0.0002, read = 0.00004 * O.noise; const ns = o.noiseSeed;
  const ca = O.chromatic * 1.6 * o.caSign; const diagPx = Math.hypot(F.W, F.H) / 2; const contrast = O.contrast, sat = O.saturation; const pivot = 0.55;
  const mottleS = o.mottleSeed; const mot = 0.02 + 0.05 * O.artefacts;
  for (let y = 0; y < th; y++) {
    const Y = ty + y; if (Y >= F.H) break; const py = y + M;
    for (let x = 0; x < tw; x++) {
      const X = tx + x; if (X >= F.W) break; const px = x + M; const i = py * W + px;
      const nx = X / F.W - o.vigCx, ny = Y / F.H - o.vigCy; const rr = (nx * nx * (F.W / F.H) + ny * ny * (F.H / F.W)) * 2;
      let I0 = (1 - vig * 0.55 * rr * rr - vig * 0.18 * rr) * (1 + grad * 0.28 * (nx * gdx + ny * gdy)) * (1 + mot * fbm2(X / F.W * 3, Y / F.W * 3, mottleS, 3));
      // lateral chromatic aberration: R and B sampled at radially shifted positions
      const sx = (X - F.W / 2) / diagPx * ca, sy = (Y - F.H / 2) / diagPx * ca;
      const odR = sampleBil(od, W, H, px + sx, py + sy, 0), odG = od[i * 3 + 1], odB = sampleBil(od, W, H, px - sx, py - sy, 2);
      const m = (1 + mot * 0.5 * fbm2(X / F.W * 9, Y / F.W * 9, mottleS + 7, 2));
      let r = I0 * ill[0] * Math.pow(10, -(odR + bgOD * bgVec[0] * m)) * gain, g = I0 * ill[1] * Math.pow(10, -(odG + bgOD * bgVec[1] * m)) * gain, b = I0 * ill[2] * Math.pow(10, -(odB + bgOD * bgVec[2] * m)) * gain;
      // Poisson–Gaussian sensor noise (partly correlated, as after demosaicing)
      const n0 = gHash(X, Y, ns) * 0.7 + gHash(X >> 1, Y >> 1, ns + 9) * 0.5;
      r += Math.sqrt(shot * r + read) * (gHash(X, Y, ns + 1) * 0.8 + n0 * 0.45); g += Math.sqrt(shot * g + read) * (gHash(X, Y, ns + 2) * 0.7 + n0 * 0.5); b += Math.sqrt(shot * b + read) * (gHash(X, Y, ns + 3) * 0.9 + n0 * 0.45);
      r = Math.pow(Math.max(0, r), 1 / 2.2); g = Math.pow(Math.max(0, g), 1 / 2.2); b = Math.pow(Math.max(0, b), 1 / 2.2);
      if (contrast !== 1) { r = pivot + (r - pivot) * contrast; g = pivot + (g - pivot) * contrast; b = pivot + (b - pivot) * contrast; }
      if (sat !== 1) { const l = 0.299 * r + 0.587 * g + 0.114 * b; r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat; }
      const dither = (hash3(X, Y, ns + 5) * U32 - 0.5) / 255;
      const oi = ((Y - oy) * outW + (X - ox)) * 4; out[oi] = clamp(Math.round((r + dither) * 255), 0, 255); out[oi + 1] = clamp(Math.round((g + dither) * 255), 0, 255); out[oi + 2] = clamp(Math.round((b + dither) * 255), 0, 255); out[oi + 3] = 255;
    }
  }
}
function sampleBil(buf, w, h, x, y, c) { const x0 = clamp(Math.floor(x), 0, w - 2), y0 = clamp(Math.floor(y), 0, h - 2); const fx = clamp(x - x0, 0, 1), fy = clamp(y - y0, 0, 1); const i = (y0 * w + x0) * 3 + c; return (buf[i] * (1 - fx) + buf[i + 3] * fx) * (1 - fy) + (buf[i + w * 3] * (1 - fx) + buf[i + w * 3 + 3] * fx) * fy; }

function render(sc, cfgIn, opts) {
  const cfg = normalizeConfig(cfgIn); opts = opts || {}; const F = sc.F; const T = opts.tile || 512; const out = opts.out || new Uint8ClampedArray(F.W * F.H * 4); const spec = spectra(cfg);
  const tiles = []; for (let ty = 0; ty < F.H; ty += T) for (let tx = 0; tx < F.W; tx += T) tiles.push([tx, ty, Math.min(T, F.W - tx), Math.min(T, F.H - ty)]);
  // render the centre first (progressive previews)
  tiles.sort((a, b) => Math.hypot(a[0] + a[2] / 2 - F.W / 2, a[1] + a[3] / 2 - F.H / 2) - Math.hypot(b[0] + b[2] / 2 - F.W / 2, b[1] + b[3] / 2 - F.H / 2));
  let k = 0; for (const t of tiles) { renderTile(sc, cfg, t[0], t[1], t[2], t[3], out, F.W, spec); k++; if (opts.onTile) opts.onTile(t, k, tiles.length, out); }
  return { width: F.W, height: F.H, data: out };
}
function generate(cfgIn, seed, opts) { const cfg = normalizeConfig(cfgIn); const sc = buildScene(cfg, seed); const img = render(sc, cfg, opts); img.summary = sceneSummary(sc); img.seed = sc.seed; return img; }

// per-image configuration for dataset generation: scenario mix + domain randomization + reference profiles
function datasetItemConfig(base, job, index) {
  const seed = hash3(job.seed >>> 0, index, 99); const rng = new RNG(seed);
  let cfg = normalizeConfig(base);
  let scen = null; if (job.mix && Object.keys(job.mix).length) { scen = rng.wpick(job.mix); cfg = applyScenario(cfg, scen, rng); }
  if (job.profiles && job.profiles.length) { const p = job.profiles[Math.floor(rng.next() * job.profiles.length)]; if (p && p.optics) deepMerge(cfg.optics, p.optics); if (p && p.bio) deepMerge(cfg.bio, p.bio); if (p && p.magnification) cfg.magnification = p.magnification; }
  cfg = randomizeConfig(cfg, rng, job.randomize != null ? job.randomize : 0.5);
  if (job.randomStage && !scen) cfg.bio.stage = 'auto';
  if (job.randomGeometry !== false) cfg.bio.rootGeometry = cfg.bio.rootGeometry === 'auto' ? 'auto' : (rng.chance(0.35) ? 'auto' : cfg.bio.rootGeometry);
  cfg.seed = seed; cfg.scenario = scen || cfg.scenario || 'custom';
  return cfg;
}

return { VERSION, RNG, hash3, strHash, STAGES, STAGE_KEYS, DISTRIBUTIONS, MORPHOTYPES, GEOMETRIES, STAINS, SCENARIOS, OBJECTIVES,
  defaultConfig, normalizeConfig, deepMerge, cloneCfg, applyScenario, randomizeConfig, frameFor, buildScene, render, renderTile, generate, sceneSummary, datasetItemConfig, stainVecFromColor, hexToRgb, spectra };
});
