"""Command line entry points.

  python -m backend.cli generate --job job.json --out dataset/ [--workers 8] [--format png|tiff|jpeg]
  python -m backend.cli fid --real real_dir --fake synth_dir

`job.json` is the file the web app saves from Dataset -> "Save job file". Generation is resumable: rerun the
same command and finished chunks are skipped."""
import argparse, json, os, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from . import engine

CHUNK = 50


def generate(a):
    job = json.loads(Path(a.job).read_text())
    if a.count: job["count"] = a.count
    if a.format: job["format"] = a.format
    n = int(job["count"]); out = Path(a.out); (out / "images").mkdir(parents=True, exist_ok=True); (out / "manifest").mkdir(exist_ok=True)
    fmt = "tiff" if job.get("format") == "tiff" else "png"
    todo = [c for c in range(0, n, CHUNK) if not (out / "manifest" / f"{c:07d}.jsonl").exists()]
    done = n - sum(min(CHUNK, n - c) for c in todo); t0 = time.time(); start_done = done
    print(f"engine {engine.engine_version()} · {n:,} images · {len(todo)} chunks to render · resume from {done:,}", flush=True)

    def run(c):
        lines = []
        for m in engine.render_slice(job, c, min(CHUNK, n - c), str(out / "images"), fmt):
            if job.get("format") == "jpeg":
                from PIL import Image
                p = out / "images" / m["file"]; q = p.with_suffix(".jpg"); Image.open(p).convert("RGB").save(q, quality=int(100 * job.get("quality", 0.95))); p.unlink(); m["file"] = q.name
            m.pop("plausibility", None); lines.append(json.dumps(m))
        tmp = out / "manifest" / f"{c:07d}.jsonl.tmp"; tmp.write_text("\n".join(lines) + "\n"); os.replace(tmp, out / "manifest" / f"{c:07d}.jsonl")
        return len(lines)

    with ThreadPoolExecutor(a.workers or max(1, (os.cpu_count() or 2) - 1)) as ex:
        for k in ex.map(run, todo):
            done += k; rate = (done - start_done) / max(1e-6, time.time() - t0)
            print(f"\r{done:,}/{n:,}  {rate:.1f} img/s  eta {(n - done) / max(rate, 1e-6) / 60:.1f} min   ", end="", flush=True)
    with open(out / "manifest.jsonl", "w") as f:
        for mf in sorted((out / "manifest").glob("*.jsonl")): f.write(mf.read_text())
    print(f"\ndone -> {out}/images, {out}/manifest.jsonl")


def fid(a):
    from .metrics import compare_dirs
    print(json.dumps(compare_dirs(a.real, a.fake), indent=2))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter); sp = ap.add_subparsers(dest="cmd", required=True)
    g = sp.add_parser("generate"); g.add_argument("--job", required=True); g.add_argument("--out", required=True); g.add_argument("--workers", type=int)
    g.add_argument("--count", type=int); g.add_argument("--format", choices=["png", "tiff", "jpeg"]); g.set_defaults(fn=generate)
    f = sp.add_parser("fid"); f.add_argument("--real", required=True); f.add_argument("--fake", required=True); f.set_defaults(fn=fid)
    a = ap.parse_args(argv); a.fn(a)


if __name__ == "__main__":
    main()
