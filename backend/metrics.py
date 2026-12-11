"""Inception-v3 FID and KID between a folder of real images and a folder of synthetic images (needs torch + torchvision)."""
import glob, os
import numpy as np
from PIL import Image
from scipy import linalg

IMG_EXT = (".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp")


def list_images(d): return sorted(p for p in glob.glob(os.path.join(d, "**", "*"), recursive=True) if p.lower().endswith(IMG_EXT))


def inception_features(paths, device=None, batch=32, crops=4):
    import torch, torchvision
    from torchvision.models import Inception_V3_Weights
    device = device or ("cuda" if torch.cuda.is_available() else "cpu")
    net = torchvision.models.inception_v3(weights=Inception_V3_Weights.IMAGENET1K_V1, aux_logits=True); net.fc = torch.nn.Identity(); net.eval().to(device)
    mean = torch.tensor([0.485, 0.456, 0.406], device=device).view(1, 3, 1, 1); std = torch.tensor([0.229, 0.224, 0.225], device=device).view(1, 3, 1, 1)
    feats, buf = [], []
    def flush():
        if not buf: return
        x = torch.stack(buf).to(device); x = torch.nn.functional.interpolate(x, size=(299, 299), mode="bilinear", antialias=True)
        with torch.no_grad(): feats.append(net((x - mean) / std).cpu().numpy())
        buf.clear()
    rng = np.random.default_rng(0)
    for p in paths:  # several random square crops per image keep microscopy texture at its native scale
        im = np.asarray(Image.open(p).convert("RGB"), np.float32) / 255; h, w = im.shape[:2]; s = min(h, w, 512)
        for _ in range(crops):
            y, x = rng.integers(0, h - s + 1), rng.integers(0, w - s + 1)
            buf.append(torch.from_numpy(im[y:y + s, x:x + s].transpose(2, 0, 1).copy()))
            if len(buf) >= batch: flush()
    flush(); return np.concatenate(feats)


def fid(a, b):
    m1, m2 = a.mean(0), b.mean(0); s1, s2 = np.cov(a, rowvar=False), np.cov(b, rowvar=False)
    cs = linalg.sqrtm(s1 @ s2); cs = (cs[0] if isinstance(cs, tuple) else cs).real
    return float(((m1 - m2) ** 2).sum() + np.trace(s1 + s2 - 2 * cs))


def kid(a, b, subsets=50, size=None):
    rng = np.random.default_rng(0); size = size or max(2, min(len(a), len(b), 2000) // 2); d = a.shape[1]; vals = []
    k = lambda x, y: (x @ y.T / d + 1) ** 3
    for _ in range(subsets):
        x, y = a[rng.choice(len(a), size, replace=False)], b[rng.choice(len(b), size, replace=False)]
        kxx, kyy, kxy = k(x, x), k(y, y), k(x, y); n = size
        vals.append((kxx.sum() - np.trace(kxx)) / (n * (n - 1)) + (kyy.sum() - np.trace(kyy)) / (n * (n - 1)) - 2 * kxy.mean())
    return float(np.mean(vals)), float(np.std(vals))


def compare_dirs(real, fake, device=None):
    fr, ff = inception_features(list_images(real), device), inception_features(list_images(fake), device)
    k, ks = kid(fr, ff)
    return {"fid": fid(fr, ff), "kid": k, "kid_std": ks, "n_real": len(list_images(real)), "n_fake": len(list_images(fake))}
