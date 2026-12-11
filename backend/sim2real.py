"""Sim-to-real experiment: does synthetic data help a real task?

Task: image-level colonization classification (colonized vs non-colonized), the task the reference set supports.
Synthetic class comes from each image's own generation config in manifest.jsonl (scenario 'non_colonized' or
'hard_negative' = 0, everything else = 1); the simulator never writes labels into images or separate label files.

Real data layout:  REAL/colonized/*, REAL/non_colonized/*
The real images are split ONCE, by file hash, into calibration / train / val / test (default 20/40/10/30 %).
Only the calibration split may be used to tune the simulator; the test split is written to splits.json and its
SHA-256 list (test_hashes.txt) can be imported into the web app (References -> "Import test hashes"), which then
refuses those images as calibration references. Test images are never read during training or model selection.

Regimes:  synthetic-only · real-only · synthetic pretrain + real finetune.  Sweeps: synthetic set size and
domain-randomization strength (use several datasets rendered with different "randomize" values).

  python -m backend.sim2real split --real REAL --out exp/
  python -m backend.sim2real run --real REAL --synth synth_r0.3/ synth_r0.6/ --out exp/ [--sizes 500 2000 10000]
"""
import argparse, hashlib, json, os, random, time
from pathlib import Path
import numpy as np
from PIL import Image

IMG_EXT = (".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp")


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""): h.update(b)
    return h.hexdigest()


def real_items(root):
    out = []
    for cls, y in (("non_colonized", 0), ("colonized", 1)):
        for p in sorted((Path(root) / cls).rglob("*")):
            if p.suffix.lower() in IMG_EXT: out.append({"path": str(p), "y": y, "sha256": sha(p)})
    return out


def split(a):
    items = real_items(a.real); fr = [float(x) for x in a.fractions]; out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    sp = {"calibration": [], "train": [], "val": [], "test": []}
    for y in (0, 1):  # stratified, deterministic by hash (independent of file order)
        cls = sorted((i for i in items if i["y"] == y), key=lambda i: i["sha256"]); n = len(cls); edges = np.cumsum([0] + fr) / sum(fr) * n
        for k, name in enumerate(sp): sp[name] += cls[int(round(edges[k])):int(round(edges[k + 1]))]
    (out / "splits.json").write_text(json.dumps(sp, indent=1)); (out / "test_hashes.txt").write_text("\n".join(i["sha256"] for i in sp["test"]) + "\n")
    print({k: len(v) for k, v in sp.items()}, "->", out / "splits.json")
    print("Calibrate the simulator only with the 'calibration' images. Import test_hashes.txt in the web app to block the test set.")


def synth_items(d):
    d = Path(d); items = []
    for line in (d / "manifest.jsonl").read_text().splitlines():
        if not line.strip(): continue
        m = json.loads(line); sc = m.get("scenario") or (m.get("config") or {}).get("scenario")
        items.append({"path": str(d / "images" / m["file"]), "y": 0 if sc in ("non_colonized", "hard_negative") else 1})
    return items


class DS:
    def __init__(self, items, train, size=384):
        import torchvision.transforms as T
        self.items = items; norm = T.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225])
        self.tf = T.Compose([T.RandomResizedCrop(size, scale=(0.15, 0.6), ratio=(0.75, 1.33)), T.RandomHorizontalFlip(), T.RandomVerticalFlip(), T.ToTensor(), norm]) if train \
            else T.Compose([T.Resize(size * 2), T.CenterCrop(size * 2), T.Resize(size), T.ToTensor(), norm])
    def __len__(self): return len(self.items)
    def __getitem__(self, i):
        it = self.items[i]; return self.tf(Image.open(it["path"]).convert("RGB")), it["y"]


def model(device):
    import torch, torchvision
    m = torchvision.models.resnet18(weights=torchvision.models.ResNet18_Weights.IMAGENET1K_V1); m.fc = torch.nn.Linear(512, 2); return m.to(device)


def fit(m, train, val, device, epochs, lr):
    import torch
    from torch.utils.data import DataLoader
    dl = DataLoader(DS(train, True), batch_size=32, shuffle=True, num_workers=4, drop_last=len(train) > 32)
    opt = torch.optim.AdamW(m.parameters(), lr=lr, weight_decay=1e-4); sch = torch.optim.lr_scheduler.CosineAnnealingLR(opt, epochs * max(1, len(dl)))
    best, state = -1, None
    for ep in range(epochs):
        m.train()
        for x, y in dl:
            x, y = x.to(device), y.to(device); loss = torch.nn.functional.cross_entropy(m(x), y); opt.zero_grad(); loss.backward(); opt.step(); sch.step()
        if val:
            acc = evaluate(m, val, device)["balanced_acc"]
            if acc > best: best, state = acc, {k: v.detach().clone() for k, v in m.state_dict().items()}
    if state: m.load_state_dict(state)
    return m


def evaluate(m, items, device):
    import torch
    from torch.utils.data import DataLoader
    m.eval(); ys, ps = [], []
    with torch.no_grad():
        for x, y in DataLoader(DS(items, False), batch_size=32, num_workers=4):
            ps += m(x.to(device)).softmax(1)[:, 1].cpu().tolist(); ys += y.tolist()
    ys, ps = np.array(ys), np.array(ps); pred = ps > 0.5
    tpr = (pred & (ys == 1)).sum() / max(1, (ys == 1).sum()); tnr = (~pred & (ys == 0)).sum() / max(1, (ys == 0).sum())
    from scipy.stats import rankdata
    P, N = int(ys.sum()), int(len(ys) - ys.sum())
    auc = float((rankdata(ps)[ys == 1].sum() - P * (P + 1) / 2) / (P * N)) if P and N else float("nan")
    return {"balanced_acc": float((tpr + tnr) / 2), "acc": float((pred == ys).mean()), "auc": auc, "n": int(len(ys))}


def run(a):
    import torch
    device = "cuda" if torch.cuda.is_available() else "cpu"; out = Path(a.out); sp = json.loads((out / "splits.json").read_text())
    test_hashes = {i["sha256"] for i in sp["test"]}
    assert not test_hashes & {i["sha256"] for i in sp["calibration"] + sp["train"] + sp["val"]}, "leakage: test image in another split"
    train, val, test = sp["train"], sp["val"], sp["test"]; results = []
    def record(regime, synth, size, m):
        r = dict(regime=regime, synth=synth, synth_size=size, **evaluate(m, test, device)); results.append(r); print(json.dumps(r), flush=True)
        (out / "results.jsonl").write_text("\n".join(json.dumps(x) for x in results) + "\n")
    torch.manual_seed(0); random.seed(0)
    record("real_only", None, 0, fit(model(device), train, val, device, a.epochs, 3e-4))
    for sd in a.synth:
        pool = synth_items(sd); random.Random(0).shuffle(pool)
        for size in a.sizes:
            if size > len(pool): continue
            sub = pool[:size]; torch.manual_seed(0)
            m = fit(model(device), sub, val, device, a.epochs, 3e-4); record("synthetic_only", sd, size, m)
            record("pretrain_finetune", sd, size, fit(m, train, val, device, a.epochs, 1e-4))
    print("results ->", out / "results.jsonl")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter); sp = ap.add_subparsers(dest="cmd", required=True)
    s = sp.add_parser("split"); s.add_argument("--real", required=True); s.add_argument("--out", required=True); s.add_argument("--fractions", nargs=4, default=[20, 40, 10, 30]); s.set_defaults(fn=split)
    r = sp.add_parser("run"); r.add_argument("--real", required=True); r.add_argument("--synth", nargs="+", required=True); r.add_argument("--out", required=True)
    r.add_argument("--sizes", nargs="+", type=int, default=[500, 2000, 10000]); r.add_argument("--epochs", type=int, default=15); r.set_defaults(fn=run)
    a = ap.parse_args(argv); a.fn(a)


if __name__ == "__main__":
    main()
