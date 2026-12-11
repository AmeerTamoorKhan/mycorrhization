"""Calls the shared JavaScript engine (src/engine.js) through Node so Python output is pixel-identical to the web app."""
import json, os, shutil, subprocess, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / "tools" / "render_cli.js"


def node_bin():
    n = shutil.which("node")
    if not n:
        raise RuntimeError("Node.js 18+ is required (the procedural engine is shared with the web app). "
                           "Install it, e.g. `apt-get install -y nodejs` or https://nodejs.org")
    return n


def engine_version():
    out = subprocess.run([node_bin(), "-e", f"console.log(require({json.dumps(str(ROOT / 'src' / 'engine.js'))}).VERSION)"],
                         capture_output=True, text=True, check=True)
    return out.stdout.strip()


def render_slice(job: dict, start: int, count: int, outdir: str, fmt: str = "png"):
    """Render dataset images [start, start+count) of `job` into outdir. Yields one manifest dict per image."""
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(job, f)
        jp = f.name
    try:
        p = subprocess.Popen([node_bin(), str(CLI), "--job", jp, "--start", str(start), "--count", str(count),
                              "--outdir", outdir, "--format", fmt, "--summary"], stdout=subprocess.PIPE, text=True)
        for line in p.stdout:
            line = line.strip()
            if line:
                yield json.loads(line)
        if p.wait() != 0:
            raise RuntimeError(f"engine exited with {p.returncode}")
    finally:
        os.unlink(jp)


def render_one(cfg: dict, seed: int, out: str):
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(cfg, f)
        cp = f.name
    try:
        subprocess.run([node_bin(), str(CLI), "--config", cp, "--seed", str(seed), "--out", out], check=True)
    finally:
        os.unlink(cp)
