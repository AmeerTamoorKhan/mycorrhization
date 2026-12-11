/* Reference analysis + synthetic image quality assessment (pure JS; page, workers and Node).
   analyzeImage(img)            → appearance/structure profile of one real micrograph
   aggregate(profiles)          → reference-set profile (means, spreads = biological/acquisition variability)
   profileToConfig(p, cfg)      → simulator settings that reproduce the reference appearance
   features(img)                → microscopy embedding (colour, optical density, texture, spectrum, edges)
   compareSets(ref, gen)        → histogram similarity, Fréchet & kernel distances, diversity, per-image flags
   None of this produces labels or masks for export: masks below are internal and never leave the function. */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.Analysis = factory(); })(typeof self !== 'undefined' ? self : this, function () {
'use strict';
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
function downscale(img, maxSide) {
  const { width: w, height: h, data: d } = img; const s = Math.min(1, maxSide / Math.max(w, h)); if (s >= 1) return { width: w, height: h, data: d, scale: 1 };
  const W = Math.max(1, Math.round(w * s)), H = Math.max(1, Math.round(h * s)); const out = new Uint8ClampedArray(W * H * 4); const fx = w / W, fy = h / H;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx)), y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy)); let r = 0, g = 0, b = 0, n = 0; for (let yy = y0; yy < y1; yy += 1) for (let xx = x0; xx < x1; xx += 1) { const i = (yy * w + xx) * 4; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; } const o = (y * W + x) * 4; out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255; }
  return { width: W, height: H, data: out, scale: W / w };
}
function lumArr(img) { const n = img.width * img.height, L = new Float32Array(n), d = img.data; for (let i = 0; i < n; i++) L[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; return L; }
function pct(arr, q) { const a = Float32Array.from(arr).sort(); return a.length ? a[Math.min(a.length - 1, Math.floor(q * (a.length - 1)))] : 0; }
function boxBlur1(src, w, h, r) { const tmp = new Float32Array(src.length), out = new Float32Array(src.length); for (let y = 0; y < h; y++) { let acc = 0; for (let x = -r; x <= r; x++) acc += src[y * w + clamp(x, 0, w - 1)]; for (let x = 0; x < w; x++) { tmp[y * w + x] = acc / (2 * r + 1); acc += src[y * w + clamp(x + r + 1, 0, w - 1)] - src[y * w + clamp(x - r, 0, w - 1)]; } } for (let x = 0; x < w; x++) { let acc = 0; for (let y = -r; y <= r; y++) acc += tmp[clamp(y, 0, h - 1) * w + x]; for (let y = 0; y < h; y++) { out[y * w + x] = acc / (2 * r + 1); acc += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x]; } } return out; }
function otsu(vals, lo, hi) { const nb = 128, h = new Float64Array(nb); let n = 0; for (const v of vals) { h[clamp(Math.floor((v - lo) / (hi - lo) * nb), 0, nb - 1)]++; n++; } let sum = 0; for (let i = 0; i < nb; i++) sum += i * h[i]; let sB = 0, wB = 0, best = 0, th = 0; for (let i = 0; i < nb; i++) { wB += h[i]; if (!wB) continue; const wF = n - wB; if (!wF) break; sB += i * h[i]; const mB = sB / wB, mF = (sum - sB) / wF, b = wB * wF * (mB - mF) ** 2; if (b > best) { best = b; th = i; } } return lo + (th + 0.5) / nb * (hi - lo); }
// radix-2 FFT (in place) for spectra
function fft1(re, im, inv) { const n = re.length; for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } } for (let len = 2; len <= n; len <<= 1) { const a = (inv ? 2 : -2) * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a); for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let j = 0; j < len / 2; j++) { const ur = re[i + j], ui = im[i + j], vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci, vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr; re[i + j] = ur + vr; im[i + j] = ui + vi; re[i + j + len / 2] = ur - vr; im[i + j + len / 2] = ui - vi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } } } }
function radialSpectrum(L, w, h, nbins) { // log-power in nbins log-spaced radial bands of a centred 256² crop
  const N = Math.min(256, 1 << Math.floor(Math.log2(Math.min(w, h)))); const ox = (w - N) >> 1, oy = (h - N) >> 1; const re = new Float64Array(N * N), im = new Float64Array(N * N); let m = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const v = L[(oy + y) * w + ox + x]; re[y * N + x] = v; m += v; } m /= N * N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const wy = 0.5 - 0.5 * Math.cos(2 * Math.PI * y / N), wx = 0.5 - 0.5 * Math.cos(2 * Math.PI * x / N); re[y * N + x] = (re[y * N + x] - m) * wx * wy; }
  const r = new Float64Array(N), i_ = new Float64Array(N); for (let y = 0; y < N; y++) { for (let x = 0; x < N; x++) { r[x] = re[y * N + x]; i_[x] = im[y * N + x]; } fft1(r, i_); for (let x = 0; x < N; x++) { re[y * N + x] = r[x]; im[y * N + x] = i_[x]; } }
  for (let x = 0; x < N; x++) { for (let y = 0; y < N; y++) { r[y] = re[y * N + x]; i_[y] = im[y * N + x]; } fft1(r, i_); for (let y = 0; y < N; y++) { re[y * N + x] = r[y]; im[y * N + x] = i_[y]; } }
  const bins = new Float64Array(nbins), cnt = new Float64Array(nbins); const rmax = N / 2;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const fx = x < N / 2 ? x : x - N, fy = y < N / 2 ? y : y - N; const rr = Math.hypot(fx, fy); if (rr < 1 || rr > rmax) continue; const b = Math.min(nbins - 1, Math.floor(Math.log(rr) / Math.log(rmax) * nbins)); bins[b] += re[y * N + x] ** 2 + im[y * N + x] ** 2; cnt[b]++; }
  const out = []; for (let b = 0; b < nbins; b++) out.push(Math.log10(bins[b] / Math.max(1, cnt[b]) + 1e-6)); return out;
}
function laplacianVar(L, w, h, mask) { let s = 0, s2 = 0, n = 0; for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (mask && !mask[i]) continue; const v = 4 * L[i] - L[i - 1] - L[i + 1] - L[i - w] - L[i + w]; s += v; s2 += v * v; n++; } return n ? s2 / n - (s / n) ** 2 : 0; }
function noiseSigma(L, w, h) { // Immerkær (1996) fast noise variance estimation on the flattest 30% of 16² blocks
  const blocks = []; const B = 16;
  for (let by = 1; by + B < h - 1; by += B) for (let bx = 1; bx + B < w - 1; bx += B) { let s = 0, s2 = 0, a = 0; for (let y = by; y < by + B; y++) for (let x = bx; x < bx + B; x++) { const i = y * w + x; const v = L[i]; s += v; s2 += v * v; const m = L[i - w - 1] - 2 * L[i - w] + L[i - w + 1] - 2 * L[i - 1] + 4 * v - 2 * L[i + 1] + L[i + w - 1] - 2 * L[i + w] + L[i + w + 1]; a += Math.abs(m); } const n = B * B; const mean = s / n; if (mean > 252 || mean < 3) continue; blocks.push([s2 / n - mean * mean, a * Math.sqrt(Math.PI / 2) / (6 * n)]); }
  if (!blocks.length) return 0; blocks.sort((a, b) => a[0] - b[0]); const k = Math.max(1, Math.floor(blocks.length * 0.3)); let t = 0; for (let i = 0; i < k; i++) t += blocks[i][1]; return t / k;
}
function rootMask(img) {
  const { width: w, height: h, data: d } = img; const n = w * h; const ref = [0, 1, 2].map(c => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = d[i * 4 + c]; return Math.max(pct(a, 0.995), 1); });
  const od = new Float32Array(n * 3), mag = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < 3; c++) { const v = Math.max(0, -Math.log10((d[i * 4 + c] + 1) / (ref[c] + 1))); od[i * 3 + c] = v; s += v; } mag[i] = s; }
  const bl = boxBlur1(mag, w, h, Math.max(2, Math.round(Math.min(w, h) / 120)));
  const th = Math.max(0.04, otsu(bl, 0, Math.max(0.2, pct(bl, 0.99))) * 0.7); const mask = new Uint8Array(n); let cnt = 0; for (let i = 0; i < n; i++) if (bl[i] > th) { mask[i] = 1; cnt++; }
  return { mask, od, mag, ref, frac: cnt / n, th };
}
function distTransform(mask, w, h) { const INF = 1e9, d = new Float32Array(w * h); for (let i = 0; i < w * h; i++) d[i] = mask[i] ? INF : 0; const a = 1, b = Math.SQRT2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (!d[i]) continue; let v = d[i]; if (x > 0) v = Math.min(v, d[i - 1] + a); if (y > 0) { v = Math.min(v, d[i - w] + a); if (x > 0) v = Math.min(v, d[i - w - 1] + b); if (x < w - 1) v = Math.min(v, d[i - w + 1] + b); } d[i] = v; }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) { const i = y * w + x; if (!d[i]) continue; let v = d[i]; if (x < w - 1) v = Math.min(v, d[i + 1] + a); if (y < h - 1) { v = Math.min(v, d[i + w] + a); if (x < w - 1) v = Math.min(v, d[i + w + 1] + b); if (x > 0) v = Math.min(v, d[i + w - 1] + b); } d[i] = v; }
  return d; }

function analyzeImage(full, opts) {
  opts = opts || {}; const mag = +opts.magnification || 10; const fieldW = 10270 / mag; const t0 = Date.now();
  const img = downscale(full, 640); const { width: w, height: h, data: d } = img; const n = w * h; const upp = fieldW / w; // µm per analysis pixel
  const L = lumArr(img); const R = rootMask(img); const { mask, od, mag: odm } = R;
  // colours
  const med = (sel) => { const ch = [[], [], []]; for (let i = 0; i < n; i++) if (sel(i)) for (let c = 0; c < 3; c++) ch[c].push(d[i * 4 + c]); return ch.map(a => a.length ? pct(a, 0.5) : 0); };
  const bg = med(i => !mask[i]); const tissue = med(i => mask[i]);
  // stain vectors: dense tail (fungus + dense tissue) and median tissue, in optical density space relative to the bright background
  const tissIdx = []; for (let i = 0; i < n; i++) if (mask[i]) tissIdx.push(i); tissIdx.sort((a, b) => odm[a] - odm[b]);
  const meanOD = (idx) => { const m = [0, 0, 0]; for (const i of idx) for (let c = 0; c < 3; c++) m[c] += od[i * 3 + c]; return m.map(v => v / Math.max(1, idx.length)); };
  const tMed = meanOD(tissIdx.slice(Math.floor(tissIdx.length * 0.4), Math.floor(tissIdx.length * 0.6))); const tDark = meanOD(tissIdx.slice(Math.floor(tissIdx.length * 0.985)));
  const norm = v => { const m = Math.max(...v, 1e-6); return v.map(x => +(Math.max(0, x) / m).toFixed(3)); };
  const darkThr = (tissIdx.length ? odm[tissIdx[Math.floor(tissIdx.length * 0.5)]] : 0) * 2.4 + 0.15; let darkN = 0; for (const i of tissIdx) if (odm[i] > darkThr) darkN++;
  // illumination: quadratic fit to background luminance
  let ill = { gradient: 0, vignetting: 0 }; { const A = [], Y = []; for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) { const i = y * w + x; if (mask[i] || L[i] > 254) continue; const nx = x / w - 0.5, ny = y / h - 0.5; A.push([1, nx, ny, nx * nx + ny * ny]); Y.push(L[i]); }
    if (A.length > 40) { const c = lsq(A, Y); if (c) ill = { gradient: +(Math.hypot(c[1], c[2]) / Math.max(1, c[0])).toFixed(4), vignetting: +(-c[3] / Math.max(1, c[0])).toFixed(4), level: +c[0].toFixed(1) }; } }
  // geometry: orientation & elongation (PCA), thickness (distance transform), curvature (centreline offsets)
  let mx = 0, my = 0, mc = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { mx += x; my += y; mc++; }
  let geom = { orientation: 0, elongation: 1, thicknessUm: 0, curvature: 0, rootFraction: R.frac, touchesBorders: 0 };
  if (mc > 50) { mx /= mc; my /= mc; let sxx = 0, syy = 0, sxy = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); } sxx /= mc; syy /= mc; sxy /= mc;
    const tr = sxx + syy, det = sxx * syy - sxy * sxy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = tr / 2 - Math.sqrt(Math.max(0, tr * tr / 4 - det)); const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const dt = distTransform(mask, w, h); const dvals = []; for (let i = 0; i < n; i++) if (dt[i] > 0) { const x = i % w, y = (i / w) | 0; const nb = [dt[i - 1] || 0, dt[i + 1] || 0, dt[i - w] || 0, dt[i + w] || 0]; if (nb.every(v => v <= dt[i])) dvals.push(dt[i]); }
    const thick = dvals.length ? pct(dvals, 0.7) * 2 * upp : 0;
    // centreline offsets along the principal axis
    const ca = Math.cos(ang), sa = Math.sin(ang); const bins = new Map(); for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (mask[y * w + x]) { const a = Math.round(((x - mx) * ca + (y - my) * sa) / 8), b = -(x - mx) * sa + (y - my) * ca; const e = bins.get(a) || [0, 0]; e[0] += b; e[1]++; bins.set(a, e); }
    const P = [], Q = []; for (const [a, e] of bins) if (e[1] > 3) { P.push([1, a * 8, (a * 8) ** 2]); Q.push(e[0] / e[1]); } const cq = P.length > 5 ? lsq(P, Q) : null;
    let tb = 0; for (let x = 0; x < w; x++) { if (mask[x]) tb |= 1; if (mask[(h - 1) * w + x]) tb |= 2; } for (let y = 0; y < h; y++) { if (mask[y * w]) tb |= 4; if (mask[y * w + w - 1]) tb |= 8; }
    geom = { orientation: +(ang * 180 / Math.PI).toFixed(1), elongation: +Math.sqrt(l1 / Math.max(l2, 1e-6)).toFixed(2), thicknessUm: +thick.toFixed(1), curvature: cq ? +(2 * cq[2] / upp * 1000).toFixed(3) : 0, rootFraction: +R.frac.toFixed(3), touchesBorders: [1, 2, 4, 8].filter(b => tb & b).length };
  }
  // cellular structure: wall contrast (high-pass energy in tissue) and dominant wall spacing along/across the root axis
  const hp = new Float32Array(n); const bl = boxBlur1(L, w, h, 2); for (let i = 0; i < n; i++) hp[i] = L[i] - bl[i];
  let hpE = 0, hpN = 0; for (let i = 0; i < n; i++) if (mask[i]) { hpE += hp[i] * hp[i]; hpN++; }
  const spacing = (dx, dy) => { // first autocorrelation peak of the high-passed tissue along a direction
    let best = 0, bestLag = 0; const maxLag = Math.min(80, Math.floor(Math.min(w, h) / 3)); let prev = 1, rising = false;
    for (let lag = 3; lag < maxLag; lag++) { let s = 0, c = 0; const ox = Math.round(dx * lag), oy = Math.round(dy * lag); for (let y = 0; y < h; y += 2) { const y2 = y + oy; if (y2 < 0 || y2 >= h) continue; for (let x = 0; x < w; x += 2) { const x2 = x + ox; if (x2 < 0 || x2 >= w) continue; const i = y * w + x, j = y2 * w + x2; if (mask[i] && mask[j]) { s += hp[i] * hp[j]; c++; } } } const r = c ? s / c / Math.max(1e-6, hpE / Math.max(1, hpN)) : 0; if (r > prev) rising = true; if (rising && r < prev && prev > best) { best = prev; bestLag = lag - 1; break; } prev = r; }
    return bestLag * upp; };
  const oa = geom.orientation * Math.PI / 180; const cellLenUm = hpN ? spacing(Math.cos(oa), Math.sin(oa)) : 0, cellWidUm = hpN ? spacing(-Math.sin(oa), Math.cos(oa)) : 0;
  // sharpness, focus variation, noise
  const lapT = laplacianVar(L, w, h, mask), lapAll = laplacianVar(L, w, h, null);
  const tiles = []; const T = 4; for (let ty = 0; ty < T; ty++) for (let tx = 0; tx < T; tx++) { const sub = new Uint8Array(n); let any = 0; for (let y = Math.floor(ty * h / T); y < Math.floor((ty + 1) * h / T); y++) for (let x = Math.floor(tx * w / T); x < Math.floor((tx + 1) * w / T); x++) if (mask[y * w + x]) { sub[y * w + x] = 1; any++; } if (any > n / T / T * 0.2) tiles.push(laplacianVar(L, w, h, sub)); }
  const tm = tiles.reduce((a, b) => a + b, 0) / Math.max(1, tiles.length); const tv = Math.sqrt(tiles.reduce((a, b) => a + (b - tm) ** 2, 0) / Math.max(1, tiles.length));
  const fullL = lumArr(full.width * full.height > 4e6 ? downscale(full, 2048) : full); const noise = noiseSigma(fullL, full.width * full.height > 4e6 ? Math.round(full.width * Math.min(1, 2048 / Math.max(full.width, full.height))) : full.width, full.width * full.height > 4e6 ? Math.round(full.height * Math.min(1, 2048 / Math.max(full.width, full.height))) : full.height);
  // global tone
  let sat = 0, satT = 0, nT = 0, clip = 0; for (let i = 0; i < n; i++) { const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2]; const mxv = Math.max(r, g, b), mn = Math.min(r, g, b); const s = mxv ? (mxv - mn) / mxv : 0; sat += s; if (mask[i]) { satT += s; nT++; } if (mxv >= 254) clip++; }
  const Lm = L.reduce((a, b) => a + b, 0) / n; const Ls = Math.sqrt(L.reduce((a, b) => a + (b - Lm) ** 2, 0) / n);
  const hist = colorHist(img, 16);
  return {
    file: opts.name || null, width: full.width, height: full.height, aspect: +(full.width / full.height).toFixed(4), magnification: mag, umPerPx: +(fieldW / full.width).toFixed(4),
    colour: { background: bg, tissue, odTissue: tMed.map(v => +v.toFixed(4)), odDense: tDark.map(v => +v.toFixed(4)), fungusVec: norm(tDark), tissueVec: norm(tMed), saturation: +(sat / n).toFixed(4), saturationTissue: +(satT / Math.max(1, nT)).toFixed(4), clippedFraction: +(clip / n).toFixed(4) },
    intensity: { mean: +Lm.toFixed(2), std: +Ls.toFixed(2), p01: +pct(L, 0.01).toFixed(1), p50: +pct(L, 0.5).toFixed(1), p99: +pct(L, 0.99).toFixed(1), translucency: +((0.299 * tissue[0] + 0.587 * tissue[1] + 0.114 * tissue[2]) / Math.max(1, 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2])).toFixed(3) },
    geometry: geom, cells: { wallContrast: +Math.sqrt(hpE / Math.max(1, hpN)).toFixed(3), lengthUm: +cellLenUm.toFixed(1), widthUm: +cellWidUm.toFixed(1) },
    structures: { denseFraction: +(darkN / Math.max(1, tissIdx.length)).toFixed(4) },
    optics: { sharpness: +lapT.toFixed(2), sharpnessAll: +lapAll.toFixed(2), focusVariation: +(tm ? tv / tm : 0).toFixed(3), noiseSigma: +noise.toFixed(3), illumination: ill },
    spectrum: radialSpectrum(L, w, h, 8).map(v => +v.toFixed(3)), histogram: hist, ms: Date.now() - t0,
  };
}
function lsq(A, Y) { const k = A[0].length; const M = Array.from({ length: k }, () => new Float64Array(k + 1)); for (let r = 0; r < A.length; r++) for (let i = 0; i < k; i++) { for (let j = 0; j < k; j++) M[i][j] += A[r][i] * A[r][j]; M[i][k] += A[r][i] * Y[r]; } for (let i = 0; i < k; i++) M[i][i] += 1e-9; for (let i = 0; i < k; i++) { let p = i; for (let r = i + 1; r < k; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r; [M[i], M[p]] = [M[p], M[i]]; if (Math.abs(M[i][i]) < 1e-12) return null; for (let r = 0; r < k; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let c = i; c <= k; c++) M[r][c] -= f * M[i][c]; } } return M.map((row, i) => row[k] / row[i]); }
function colorHist(img, nb) { const h = new Float64Array(nb * 3); const d = img.data; const n = img.width * img.height; for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) h[c * nb + Math.min(nb - 1, d[i * 4 + c] * nb >> 8)]++; return Array.from(h, v => +(v / n).toFixed(5)); }

function mean(a) { return a.reduce((x, y) => x + y, 0) / Math.max(1, a.length); }
function sd(a) { const m = mean(a); return Math.sqrt(mean(a.map(v => (v - m) ** 2))); }
function aggregate(profiles) {
  if (!profiles.length) return null; const pick = f => profiles.map(f).filter(v => v != null && isFinite(v));
  const vecMean = f => [0, 1, 2].map(c => +mean(profiles.map(p => f(p)[c])).toFixed(3));
  const stat = f => { const a = pick(f); return { mean: +mean(a).toFixed(4), sd: +sd(a).toFixed(4), min: +Math.min(...a).toFixed(4), max: +Math.max(...a).toFixed(4) }; };
  return {
    n: profiles.length, resolution: [...new Set(profiles.map(p => p.width + '×' + p.height))], aspect: stat(p => p.aspect),
    background: vecMean(p => p.colour.background), tissue: vecMean(p => p.colour.tissue), fungusVec: vecMean(p => p.colour.fungusVec), tissueVec: vecMean(p => p.colour.tissueVec), odTissue: vecMean(p => p.colour.odTissue), odDense: vecMean(p => p.colour.odDense),
    saturation: stat(p => p.colour.saturation), clipped: stat(p => p.colour.clippedFraction), translucency: stat(p => p.intensity.translucency), contrast: stat(p => p.intensity.std),
    rootFraction: stat(p => p.geometry.rootFraction), thicknessUm: stat(p => p.geometry.thicknessUm), orientation: stat(p => p.geometry.orientation), curvature: stat(p => p.geometry.curvature), elongation: stat(p => p.geometry.elongation),
    cellLengthUm: stat(p => p.cells.lengthUm), cellWidthUm: stat(p => p.cells.widthUm), wallContrast: stat(p => p.cells.wallContrast), denseFraction: stat(p => p.structures.denseFraction),
    sharpness: stat(p => p.optics.sharpness), focusVariation: stat(p => p.optics.focusVariation), noiseSigma: stat(p => p.optics.noiseSigma), gradient: stat(p => p.optics.illumination.gradient || 0), vignetting: stat(p => p.optics.illumination.vignetting || 0),
    magnification: profiles[0].magnification,
  };
}
// Map a profile (single image or aggregate) onto simulator settings. Spreads become per-profile variation in batches.
function profileToConfig(p, cfg) {
  const one = p.colour ? p : null; const g = (a, b) => one ? a(one) : b(p);
  const bg = g(q => q.colour.background, q => q.background); const fv = g(q => q.colour.fungusVec, q => q.fungusVec); const tv = g(q => q.colour.tissueVec, q => q.tissueVec); const odT = g(q => q.colour.odTissue, q => q.odTissue);
  const clipF = g(q => q.colour.clippedFraction, q => q.clipped.mean); const noise = g(q => q.optics.noiseSigma, q => q.noiseSigma.mean); const thick = g(q => q.geometry.thicknessUm, q => q.thicknessUm.mean);
  const grad = g(q => q.optics.illumination.gradient || 0, q => q.gradient.mean); const vig = g(q => q.optics.illumination.vignetting || 0, q => q.vignetting.mean); const sharp = g(q => q.optics.sharpness, q => q.sharpness.mean);
  const sat = g(q => q.colour.saturation, q => q.saturation.mean); const dense = g(q => q.structures.denseFraction, q => q.denseFraction.mean);
  const bgL = (0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2]) / 255; const odMax = Math.max(...odT);
  const O = {
    stain: 'custom', fungusVec: fv, tissueVec: tv, customStain: odToHex(fv),
    background: clamp(clipF > 0.25 ? 1 : (bgL - 0.6) / 0.43, 0, 1), stainIntensity: clamp(0.15 + odMax * 2.2, 0.05, 1), bgStain: clamp(odMax * 2.5, 0, 1), transparency: clamp(1 - odMax * 2, 0, 1),
    noise: clamp(noise / 6, 0, 1), gradient: clamp(grad * 3, 0, 1), vignetting: clamp(vig * 2.5, 0, 1), blur: clamp(0.6 - Math.log10(sharp + 1) * 0.18, 0, 1),
    colorTemp: clamp(0.5 + (bg[2] - bg[0]) / 120, 0, 1), saturation: clamp(0.85 + (sat - 0.15) * 1.2, 0.4, 1.8),
  };
  const B = {}; if (thick > 40) B.rootDiameter = clamp(thick, 60, 1200);
  return { optics: O, bio: B, magnification: p.magnification || (cfg && cfg.magnification) || 10, width: one ? one.width : undefined, height: one ? one.height : undefined, denseHint: dense };
}
function odToHex(v) { const t = v.map(x => clamp(Math.pow(10, -x * 0.9), 0, 1) * 255); return '#' + t.map(x => Math.round(x).toString(16).padStart(2, '0')).join(''); }

// ───────── quality assessment ─────────
function lbpHist(L, w, h, step) { const hst = new Float64Array(10); let n = 0; const off = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
  for (let y = step; y < h - step; y += 2) for (let x = step; x < w - step; x += 2) { const c = L[y * w + x]; let code = 0, tr = 0, prev = -1, first = -1; for (let k = 0; k < 8; k++) { const b = L[(y + off[k][1] * step) * w + x + off[k][0] * step] >= c + 2 ? 1 : 0; code += b; if (prev >= 0 && b !== prev) tr++; if (k === 0) first = b; prev = b; } if (prev !== first) tr++; hst[tr <= 2 ? code : 9]++; n++; }
  return Array.from(hst, v => v / Math.max(1, n)); }
function features(full) {
  const img = downscale(full, 384); const { width: w, height: h, data: d } = img; const n = w * h; const L = lumArr(img); const R = rootMask(img);
  const f = []; const name = [];
  const push = (k, v) => { name.push(k); f.push(isFinite(v) ? v : 0); };
  for (let c = 0; c < 3; c++) { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = d[i * 4 + c] / 255; push('mean' + c, mean(a)); push('p05_' + c, pct(a, 0.05)); push('p50_' + c, pct(a, 0.5)); push('p95_' + c, pct(a, 0.95)); }
  const od = [0, 0, 0], odD = [0, 0, 0]; let nt = 0; const tIdx = []; for (let i = 0; i < n; i++) if (R.mask[i]) { tIdx.push(i); nt++; for (let c = 0; c < 3; c++) od[c] += R.od[i * 3 + c]; }
  tIdx.sort((a, b) => R.mag[a] - R.mag[b]); for (const i of tIdx.slice(Math.floor(tIdx.length * 0.97))) for (let c = 0; c < 3; c++) odD[c] += R.od[i * 3 + c];
  for (let c = 0; c < 3; c++) { push('odT' + c, od[c] / Math.max(1, nt)); push('odD' + c, odD[c] / Math.max(1, tIdx.length - Math.floor(tIdx.length * 0.97))); }
  push('rootFrac', R.frac); const lb1 = lbpHist(L, w, h, 1), lb2 = lbpHist(L, w, h, 3); lb1.forEach((v, i) => push('lbp1_' + i, v)); lb2.forEach((v, i) => push('lbp3_' + i, v));
  const sp = radialSpectrum(L, w, h, 8); sp.forEach((v, i) => push('spec' + i, v / 10));
  let e = 0; for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; const gx = L[i + 1] - L[i - 1], gy = L[i + w] - L[i - w]; if (gx * gx + gy * gy > 400) e++; } push('edges', e / n);
  push('lap', Math.log10(laplacianVar(L, w, h, null) + 1)); let sat = 0; for (let i = 0; i < n; i++) { const mx = Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]), mn = Math.min(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]); sat += mx ? (mx - mn) / mx : 0; } push('sat', sat / n);
  const Lm = mean(L); push('lstd', Math.sqrt(mean(Array.from(L, v => (v - Lm) ** 2))) / 255);
  let dense = 0; const thr = (tIdx.length ? R.mag[tIdx[tIdx.length >> 1]] : 0) * 2.4 + 0.15; for (const i of tIdx) if (R.mag[i] > thr) dense++; push('dense', dense / Math.max(1, tIdx.length));
  const thumb = new Float32Array(16 * 12); for (let y = 0; y < 12; y++) for (let x = 0; x < 16; x++) thumb[y * 16 + x] = L[Math.floor((y + 0.5) * h / 12) * w + Math.floor((x + 0.5) * w / 16)] / 255;
  return { v: f, names: name, hist: colorHist(img, 16), thumb: Array.from(thumb), ok: validImage(full) };
}
function validImage(img) { const d = img.data; let s = 0, s2 = 0, dark = 0, n = 0; for (let i = 0; i < d.length; i += 4 * 7) { const l = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; if (!isFinite(l)) return 'non-finite pixels'; s += l; s2 += l * l; n++; if (l < 8) dark++; } const m = s / n, v = s2 / n - m * m; if (v < 4) return 'flat image (no structure)'; if (dark / n > 0.4) return 'mostly black (exposure failure)'; return null; }
// Fréchet distance between Gaussians fitted to two embedding sets (shrinkage covariance; exact sqrtm via symmetric eigen)
function covOf(X, mu) { const k = mu.length, C = Array.from({ length: k }, () => new Float64Array(k)); for (const x of X) for (let i = 0; i < k; i++) { const a = x[i] - mu[i]; for (let j = i; j < k; j++) C[i][j] += a * (x[j] - mu[j]); } const n = Math.max(1, X.length - 1); for (let i = 0; i < k; i++) for (let j = i; j < k; j++) { C[i][j] /= n; C[j][i] = C[i][j]; } return C; }
function jacobiEig(A) { const n = A.length; const a = A.map(r => Float64Array.from(r)); const V = Array.from({ length: n }, (_, i) => { const r = new Float64Array(n); r[i] = 1; return r; });
  for (let sweep = 0; sweep < 60; sweep++) { let off = 0; for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] ** 2; if (off < 1e-18) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) { if (Math.abs(a[p][q]) < 1e-15) continue; const th = (a[q][q] - a[p][p]) / (2 * a[p][q]); const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)); const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; } for (let k = 0; k < n; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; } for (let k = 0; k < n; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; } } }
  return { vals: a.map((r, i) => r[i]), vecs: V }; }
function sqrtmPSD(A) { const { vals, vecs } = jacobiEig(A); const n = A.length; const S = Array.from({ length: n }, () => new Float64Array(n)); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { let s = 0; for (let k = 0; k < n; k++) s += vecs[i][k] * Math.sqrt(Math.max(0, vals[k])) * vecs[j][k]; S[i][j] = s; } return S; }
function matMul(A, B) { const n = A.length, m = B[0].length, k = B.length; const C = Array.from({ length: n }, () => new Float64Array(m)); for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { let s = 0; for (let t = 0; t < k; t++) s += A[i][t] * B[t][j]; C[i][j] = s; } return C; }
function frechet(X, Y) { const k = X[0].length; const mx = new Float64Array(k), my = new Float64Array(k); X.forEach(x => x.forEach((v, i) => mx[i] += v / X.length)); Y.forEach(y => y.forEach((v, i) => my[i] += v / Y.length));
  const shrink = (C, n) => { const lam = Math.min(0.9, 4 / Math.max(1, n)); let tr = 0; for (let i = 0; i < k; i++) tr += C[i][i]; for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) C[i][j] = (1 - lam) * C[i][j] + (i === j ? lam * tr / k : 0); return C; };
  const C1 = shrink(covOf(X, mx), X.length), C2 = shrink(covOf(Y, my), Y.length); const s1 = sqrtmPSD(C1); const M = sqrtmPSD(matMul(matMul(s1, C2), s1)); let tr = 0; for (let i = 0; i < k; i++) tr += C1[i][i] + C2[i][i] - 2 * M[i][i]; let d2 = 0; for (let i = 0; i < k; i++) d2 += (mx[i] - my[i]) ** 2; return d2 + tr; }
function kid(X, Y) { const k = X[0].length; const K = (a, b) => { let s = 0; for (let i = 0; i < k; i++) s += a[i] * b[i]; return (s / k + 1) ** 3; }; const m = X.length, n = Y.length; if (m < 2 || n < 2) return NaN; let sxx = 0, syy = 0, sxy = 0; for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) if (i !== j) sxx += K(X[i], X[j]); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) syy += K(Y[i], Y[j]); for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) sxy += K(X[i], Y[j]); return sxx / (m * (m - 1)) + syy / (n * (n - 1)) - 2 * sxy / (m * n); }
function histIntersect(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += Math.min(a[i], b[i]); return s / 3; }
function compareSets(refF, genF, genMeta) {
  genMeta = genMeta || []; const out = { nRef: refF.length, nGen: genF.length };
  const all = refF.concat(genF); if (!genF.length) return out; const k = genF[0].v.length;
  // standardise each feature with the reference statistics (or pooled if fewer than 3 references)
  const base = refF.length >= 3 ? refF : all; const mu = new Float64Array(k), sg = new Float64Array(k); base.forEach(f => f.v.forEach((v, i) => mu[i] += v / base.length)); base.forEach(f => f.v.forEach((v, i) => sg[i] += (v - mu[i]) ** 2 / base.length)); for (let i = 0; i < k; i++) sg[i] = Math.sqrt(sg[i]) || 1e-3;
  const pooled = new Float64Array(k); all.forEach(f => f.v.forEach((v, i) => pooled[i] += v / all.length)); const psd = new Float64Array(k); all.forEach(f => f.v.forEach((v, i) => psd[i] += (v - pooled[i]) ** 2 / all.length)); for (let i = 0; i < k; i++) psd[i] = Math.sqrt(psd[i]) || 1e-3;
  const Z = (f) => f.v.map((v, i) => (v - pooled[i]) / psd[i]); const Xg = genF.map(Z), Xr = refF.map(Z);
  if (refF.length >= 2) { out.frechet = +frechet(Xr, Xg).toFixed(3); out.kid = +kid(Xr, Xg).toFixed(4); }
  if (refF.length) {
    const avgHist = (F) => { const h = new Float64Array(F[0].hist.length); F.forEach(f => f.hist.forEach((v, i) => h[i] += v / F.length)); return h; }; out.histogramSimilarity = +histIntersect(avgHist(refF), avgHist(genF)).toFixed(3);
    const groups = { colour: /^(mean|p05_|p50_|p95_)/, staining: /^od/, texture: /^lbp/, spatialFrequency: /^spec/, edges: /^(edges|lap)/, rootMorphology: /^rootFrac/, denseStructures: /^dense/, tone: /^(sat|lstd)/ };
    out.groups = {}; const names = genF[0].names;
    for (const g in groups) { const idx = names.map((n, i) => groups[g].test(n) ? i : -1).filter(i => i >= 0); const dz = idx.map(i => { const mg = mean(genF.map(f => f.v[i])), mr = mean(refF.map(f => f.v[i])); return Math.abs(mg - mr) / (refF.length >= 3 ? sg[i] : psd[i]); }); out.groups[g] = +mean(dz).toFixed(3); }
  }
  // diversity among generated images and near-duplicate detection (thumbnail correlation + embedding distance)
  const dist = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / a.length); const nn = Xg.map((x, i) => { let m = Infinity, j0 = -1; Xg.forEach((y, j) => { if (j !== i) { const d = dist(x, y); if (d < m) { m = d; j0 = j; } } }); return [m, j0]; });
  const pd = []; for (let i = 0; i < Xg.length; i++) for (let j = i + 1; j < Xg.length; j++) pd.push(dist(Xg[i], Xg[j])); out.diversity = +mean(pd).toFixed(3);
  if (refF.length >= 2) { const pr = []; for (let i = 0; i < Xr.length; i++) for (let j = i + 1; j < Xr.length; j++) pr.push(dist(Xr[i], Xr[j])); out.refDiversity = +mean(pr).toFixed(3); }
  const thumbCorr = (a, b) => { const ma = mean(a), mb = mean(b); let s = 0, sa = 0, sb = 0; for (let i = 0; i < a.length; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; } return s / Math.sqrt(sa * sb + 1e-12); };
  const medPd = pd.length ? pct(pd, 0.5) : 1;
  // few references give unreliable spreads: shrink each reference SD toward the pooled SD (prior weight of 6 images)
  const sgR = Array.from(sg, (v, i) => Math.sqrt((refF.length * v * v + 6 * psd[i] * psd[i]) / (refF.length + 6)));
  out.flags = genF.map((f, i) => {
    const fl = []; if (f.ok) fl.push('corrupted: ' + f.ok);
    if (refF.length >= 3) { const z = f.v.map((v, j) => Math.abs(v - mu[j]) / sgR[j]); const zm = pct(z, 0.5), zx = Math.max(...z); if (zm > 2.5 || zx > 15) fl.push(`unrealistic: far from the reference distribution (median |z| ${zm.toFixed(1)}, max ${zx.toFixed(0)} on ${f.names[z.indexOf(zx)]})`); }
    if (Xg.length > 2 && (nn[i][0] < 0.12 * medPd || thumbCorr(f.thumb, genF[nn[i][1]].thumb) > 0.985)) fl.push('repetitive: near-duplicate of #' + (nn[i][1] + 1));
    const m = genMeta[i]; if (m && m.plausibility) for (const w of m.plausibility) fl.push('biology: ' + w);
    return fl;
  });
  return out;
}
// scene-level biological plausibility checks (uses the internal scene summary; nothing is exported as labels)
function plausibility(summary, cfg) {
  const w = []; const c = summary.counts; const B = cfg.bio || {}; const st = summary.stage;
  const fungal = c.arb + c.ves + c.irh + c.coils + c.hyphopodia + c.spores + c.erh;
  if (st === 'none' && fungal > 0) w.push('non-colonized scenario contains fungal structures');
  if (['mature_arb', 'extensive'].includes(st) && B.arbuscules !== false && B.colonization > 0.2 && c.arb === 0 && c.arbCoils === 0) w.push('mature stage requested but no arbuscule fitted in visible cortex');
  if (c.ves > 0 && c.irh === 0 && c.coils === 0) w.push('vesicles without intraradical hyphae');
  if (c.arb > 0 && c.irh === 0 && c.coils === 0) w.push('arbuscules without a supplying hypha');
  if (c.arb > 400) w.push('implausibly dense arbuscule count');
  return w;
}
return { analyzeImage, aggregate, profileToConfig, features, compareSets, plausibility, downscale, validImage };
});
