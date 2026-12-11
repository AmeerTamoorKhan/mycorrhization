"""Persistent, resumable dataset jobs. Each job lives in WORK/<id>/: job.json, images/, manifest/*.jsonl, state.json.
Work is split into chunks; a chunk counts as done only when its manifest file exists, so a crash or restart
resumes at the first unfinished chunk with identical pixels (every image is a pure function of (job seed, index))."""
import json, os, threading, time, uuid, zipfile, traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from . import engine

CHUNK = 25


class JobStore:
    def __init__(self, work: str, workers: int = None, refiner=None):
        self.work = Path(work); self.work.mkdir(parents=True, exist_ok=True)
        self.workers = workers or max(1, (os.cpu_count() or 2) - 1)
        self.refiner = refiner
        self.lock = threading.RLock(); self.cancel = set(); self.threads = {}
        for d in self.work.iterdir():  # resume unfinished jobs after a restart
            st = self._state(d.name)
            if st and st.get("state") in ("queued", "running"):
                self.start(d.name)

    def _dir(self, jid): return self.work / jid
    def _state(self, jid):
        p = self._dir(jid) / "state.json"
        return json.loads(p.read_text()) if p.exists() else None
    def _save_state(self, jid, **kw):
        with self.lock:
            st = self._state(jid) or {}
            st.update(kw); st["updated"] = time.time()
            tmp = self._dir(jid) / "state.json.tmp"; tmp.write_text(json.dumps(st)); os.replace(tmp, self._dir(jid) / "state.json")
            return st

    def submit(self, job: dict) -> str:
        jid = uuid.uuid4().hex[:10]; d = self._dir(jid); (d / "images").mkdir(parents=True); (d / "manifest").mkdir()
        job = dict(job); job.setdefault("format", "png"); job["count"] = int(job["count"])
        (d / "job.json").write_text(json.dumps(job))
        self._save_state(jid, id=jid, state="queued", count=job["count"], done=0, refined=0, error=None, created=time.time())
        self.start(jid); return jid

    def start(self, jid):
        if jid in self.threads and self.threads[jid].is_alive(): return
        t = threading.Thread(target=self._run, args=(jid,), daemon=True); self.threads[jid] = t; t.start()

    def _chunk_done(self, jid, c): return (self._dir(jid) / "manifest" / f"{c:07d}.jsonl").exists()

    def _run(self, jid):
        d = self._dir(jid); job = json.loads((d / "job.json").read_text()); n = job["count"]; fmt = job.get("format", "png")
        fmt = "tiff" if fmt == "tiff" else "png"  # JPEG is encoded after optional refinement
        chunks = [c for c in range(0, n, CHUNK) if not self._chunk_done(jid, c)]
        self._save_state(jid, state="running", done=sum(min(CHUNK, n - c) for c in range(0, n, CHUNK) if self._chunk_done(jid, c)))
        refine = job.get("refine")

        def do_chunk(c):
            if jid in self.cancel: return 0
            cnt = min(CHUNK, n - c); lines = []
            for m in engine.render_slice(job, c, cnt, str(d / "images"), fmt):
                if refine and self.refiner is not None:
                    try:
                        ok = self.refiner.refine_file(str(d / "images" / m["file"]), strength=float(refine.get("strength", 0.18)))
                        m["refined"] = bool(ok)
                    except Exception as e:  # refinement is optional: keep the procedural image
                        m["refined"] = False; m["refine_error"] = str(e)
                if job.get("format") == "jpeg":
                    from PIL import Image
                    p = d / "images" / m["file"]; q = p.with_suffix(".jpg"); Image.open(p).convert("RGB").save(q, quality=95); p.unlink(); m["file"] = q.name
                lines.append(json.dumps(m))
            tmp = d / "manifest" / f"{c:07d}.jsonl.tmp"; tmp.write_text("\n".join(lines) + "\n"); os.replace(tmp, d / "manifest" / f"{c:07d}.jsonl")
            refined = sum(1 for l in lines if '"refined": true' in l)
            with self.lock:
                st = self._state(jid); self._save_state(jid, done=st["done"] + cnt, refined=st.get("refined", 0) + refined)
            return cnt

        try:
            with ThreadPoolExecutor(self.workers) as ex:
                list(ex.map(do_chunk, chunks))
            self._save_state(jid, state="cancelled" if jid in self.cancel else "done")
        except Exception as e:
            traceback.print_exc(); self._save_state(jid, state="failed", error=str(e))

    def status(self, jid): return self._state(jid)
    def list(self): return [s for s in (self._state(p.name) for p in self.work.iterdir() if p.is_dir()) if s]
    def do_cancel(self, jid): self.cancel.add(jid); self._save_state(jid, state="cancelling")

    def zip_path(self, jid):
        """ZIP of finished images + merged manifest (store-only; images are already compressed)."""
        d = self._dir(jid); z = d / "dataset.zip"; st = self._state(jid)
        if z.exists() and z.stat().st_mtime >= st.get("updated", 0): return z
        with zipfile.ZipFile(z, "w", zipfile.ZIP_STORED) as zf:
            man = []
            for mf in sorted((d / "manifest").glob("*.jsonl")):
                for line in mf.read_text().splitlines():
                    if not line.strip(): continue
                    m = json.loads(line); zf.write(d / "images" / m["file"], "images/" + m["file"]); m.pop("plausibility", None); man.append(json.dumps(m))
            zf.writestr("manifest.jsonl", "\n".join(man) + "\n"); zf.write(d / "job.json", "job.json")
        return z
