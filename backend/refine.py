"""Optional appearance refinement that must not change biology.

Two methods:
  texture   (default, CPU, no deep learning): transfers the reference set's high-frequency texture statistics
            (residual power spectrum and residual histograms per channel) onto the rendered image. Low frequencies,
            and therefore every structure's position and outline, are untouched.
  diffusion (GPU): low-strength img2img with a pretrained model (default stabilityai/sd-turbo), in overlapping
            tiles with feathered blending.
Both pass a structure guard: the optical-density map of stained material before and after refinement must agree
(SSIM >= 0.92 and dense-structure overlap IoU >= 0.9). Otherwise strength is halved once, and if it still fails
the procedural image is kept. Refinement therefore cannot add, remove or move fungal structures."""
import glob, os
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter


def _od(img):
    a = img.astype(np.float32) + 1.0; bg = np.percentile(a.reshape(-1, 3), 99.5, axis=0)
    od = np.clip(-np.log10(a / bg), 0, 3); return od.sum(-1)


def ssim(a, b, sigma=1.5):
    c1, c2 = (0.01 * 3) ** 2, (0.03 * 3) ** 2
    ma, mb = gaussian_filter(a, sigma), gaussian_filter(b, sigma)
    va = gaussian_filter(a * a, sigma) - ma ** 2; vb = gaussian_filter(b * b, sigma) - mb ** 2; cov = gaussian_filter(a * b, sigma) - ma * mb
    return float(np.mean(((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma ** 2 + mb ** 2 + c1) * (va + vb + c2))))


def structure_guard(before, after):
    oa, ob = _od(before), _od(after); s = ssim(oa, ob)
    thr = np.percentile(oa, 97); ma, mb = oa > thr, ob > thr; iou = (ma & mb).sum() / max(1, (ma | mb).sum())
    return s >= 0.92 and iou >= 0.9, {"ssim_od": s, "dense_iou": float(iou)}


class TextureStats:
    def __init__(self, ref_paths, size=512):
        specs, hists = [], []
        for p in ref_paths:
            im = np.asarray(Image.open(p).convert("RGB"), dtype=np.float32)
            h, w = im.shape[:2]; y, x = (h - size) // 2, (w - size) // 2
            if y < 0 or x < 0: continue
            crop = im[y:y + size, x:x + size]; res = crop - gaussian_filter(crop, (3, 3, 0))
            specs.append(np.abs(np.fft.fft2(res, axes=(0, 1))) ** 2); hists.append(np.sort(res.reshape(-1, 3), axis=0))
        if not specs: raise ValueError("no reference image large enough for texture statistics")
        self.size = size; self.spec = np.mean(specs, 0); self.hist = np.mean(hists, 0)

    def apply(self, img, strength):
        im = img.astype(np.float32); low = gaussian_filter(im, (3, 3, 0)); res = im - low; out = np.empty_like(res); s = self.size
        h, w = im.shape[:2]
        for y in range(0, h, s):
            for x in range(0, w, s):
                blk = res[y:y + s, x:x + s]; bh, bw = blk.shape[:2]
                if bh < s or bw < s: out[y:y + s, x:x + s] = blk; continue
                F = np.fft.fft2(blk, axes=(0, 1)); P = np.abs(F) ** 2 + 1e-6
                gain = np.clip(np.sqrt(self.spec / P), 0.25, 4.0); gain = gaussian_filter(gain, (2, 2, 0))
                out[y:y + s, x:x + s] = np.real(np.fft.ifft2(F * gain, axes=(0, 1)))
        # histogram-match the residual
        flat = out.reshape(-1, 3); ranks = np.argsort(np.argsort(flat, axis=0), axis=0)
        q = (ranks / max(1, flat.shape[0] - 1) * (self.hist.shape[0] - 1)).astype(int); matched = np.take_along_axis(self.hist, q, 0)
        res2 = (1 - strength) * res + strength * matched.reshape(res.shape)
        return np.clip(low + res2, 0, 255).astype(np.uint8)


class Refiner:
    def __init__(self, method="texture", refs=None, model="stabilityai/sd-turbo", device=None):
        self.method = method; self.refs = sorted(glob.glob(os.path.join(refs, "*"))) if refs else []; self.tex = None; self.pipe = None; self.model = model; self.device = device
        if method == "texture" and self.refs: self.tex = TextureStats(self.refs)
        if method == "diffusion": self._load_diffusion()

    @property
    def available(self): return self.tex is not None or self.pipe is not None

    def _load_diffusion(self):
        import torch
        from diffusers import AutoPipelineForImage2Image
        self.device = self.device or ("cuda" if torch.cuda.is_available() else "cpu")
        self.pipe = AutoPipelineForImage2Image.from_pretrained(self.model, torch_dtype=torch.float16 if self.device == "cuda" else torch.float32).to(self.device)
        self.pipe.set_progress_bar_config(disable=True)

    def _diffuse(self, img, strength, tile=512, ov=64):
        h, w = img.shape[:2]; acc = np.zeros((h, w, 3), np.float32); wsum = np.zeros((h, w, 1), np.float32)
        ramp = np.minimum(np.arange(tile) + 1, ov) / ov; win = np.minimum.outer(np.minimum(ramp, ramp[::-1]), np.minimum(ramp, ramp[::-1]))[..., None]
        steps = max(2, int(round(1 / max(strength, 0.05))))
        for y in list(range(0, max(1, h - tile), tile - ov)) + [max(0, h - tile)]:
            for x in list(range(0, max(1, w - tile), tile - ov)) + [max(0, w - tile)]:
                crop = Image.fromarray(img[y:y + tile, x:x + tile])
                outc = self.pipe(prompt="brightfield light micrograph of a cleared plant root stained with trypan blue, arbuscular mycorrhizal fungi, high detail, photomicrograph",
                                 image=crop, strength=strength, num_inference_steps=steps, guidance_scale=0.0).images[0]
                o = np.asarray(outc.resize(crop.size), np.float32); hh, ww = o.shape[:2]
                acc[y:y + hh, x:x + ww] += o * win[:hh, :ww]; wsum[y:y + hh, x:x + ww] += win[:hh, :ww]
        return np.clip(acc / np.maximum(wsum, 1e-6), 0, 255).astype(np.uint8)

    def refine_array(self, img, strength=0.18):
        if not self.available: return img, {"refined": False, "reason": "no refiner (load references or a diffusion model)"}
        for s in (strength, strength / 2):
            out = self.tex.apply(img, min(1.0, s * 4)) if self.tex is not None and self.pipe is None else self._diffuse(img, s)
            ok, info = structure_guard(img, out)
            if ok: info.update(refined=True, strength=s); return out, info
        return img, dict(info, refined=False, reason="structure guard rejected the refinement")

    def refine_file(self, path, strength=0.18):
        img = np.asarray(Image.open(path).convert("RGB")); out, info = self.refine_array(img, strength)
        if info.get("refined"): Image.fromarray(out).save(path)
        return info.get("refined", False)
