"""Local or Colab backend for large dataset jobs and optional GPU refinement.

    python -m backend.server --port 8765 --key SECRET [--refs path/to/reference/images] [--refine texture|diffusion]

Every request (except CORS preflight) must carry the header  X-Myco-Key: SECRET.
Open the printed link to connect the web app automatically."""
import argparse, os, secrets, urllib.parse
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from . import engine
from .jobs import JobStore

APP_URL = "https://ameertamoorkhan.github.io/mycorrhization/"


def device_info():
    try:
        import torch
        if torch.cuda.is_available(): return "cuda:" + torch.cuda.get_device_name(0)
        return "cpu (torch)"
    except Exception:
        return "cpu"


def create_app(key, work="myco_jobs", workers=None, refiner=None):
    app = FastAPI(title="Mycorrhization simulator backend")
    cors = dict(allow_origins=["*"], allow_methods=["*"], allow_headers=["*"], expose_headers=["*"])
    try:  # lets the https web app reach a backend on localhost (Chrome Private Network Access)
        app.add_middleware(CORSMiddleware, allow_private_network=True, **cors)
    except TypeError:
        app.add_middleware(CORSMiddleware, **cors)
    store = JobStore(work, workers, refiner)
    info = {"engine": engine.engine_version(), "device": device_info(), "workers": store.workers,
            "refine": bool(refiner is not None and refiner.available), "refine_method": getattr(refiner, "method", None)}

    @app.middleware("http")
    async def auth(request: Request, call_next):
        if request.method != "OPTIONS" and not secrets.compare_digest(request.headers.get("x-myco-key", ""), key):
            return JSONResponse({"error": "bad or missing X-Myco-Key"}, status_code=401)
        return await call_next(request)

    @app.get("/health")
    def health(): return dict(info, ok=True)

    @app.post("/jobs")
    async def submit(request: Request):
        job = await request.json()
        n = int(job.get("count", 0))
        if not (1 <= n <= 10_000_000): raise HTTPException(400, "count must be between 1 and 10,000,000")
        if job.get("format", "png") not in ("png", "tiff", "jpeg"): raise HTTPException(400, "format must be png, tiff or jpeg")
        if job.get("refine") and not info["refine"]: raise HTTPException(400, "refinement requested but this backend has no refiner (start it with --refs or --refine diffusion)")
        return {"id": store.submit(job)}

    @app.get("/jobs")
    def jobs(): return store.list()

    @app.get("/jobs/{jid}")
    def status(jid: str):
        st = store.status(jid)
        if not st: raise HTTPException(404, "no such job")
        return st

    @app.post("/jobs/{jid}/cancel")
    def cancel(jid: str):
        if not store.status(jid): raise HTTPException(404, "no such job")
        store.do_cancel(jid); return store.status(jid)

    @app.post("/jobs/{jid}/resume")
    def resume(jid: str):
        if not store.status(jid): raise HTTPException(404, "no such job")
        store.cancel.discard(jid); store.start(jid); return store.status(jid)

    @app.get("/jobs/{jid}/download")
    def download(jid: str):
        if not store.status(jid): raise HTTPException(404, "no such job")
        return FileResponse(store.zip_path(jid), filename=f"mycorrhization_{jid}.zip", media_type="application/zip")

    return app


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1"); ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--key", default=os.environ.get("MYCO_KEY") or secrets.token_urlsafe(12))
    ap.add_argument("--work", default="myco_jobs"); ap.add_argument("--workers", type=int)
    ap.add_argument("--refine", choices=["none", "texture", "diffusion"], default="none")
    ap.add_argument("--refs", help="folder of real reference images for texture refinement (never your test set)")
    ap.add_argument("--public-url", help="public URL (e.g. a tunnel) to print in the access link")
    a = ap.parse_args()
    refiner = None
    if a.refine != "none" or a.refs:
        from .refine import Refiner
        refiner = Refiner("diffusion" if a.refine == "diffusion" else "texture", refs=a.refs)
    app = create_app(a.key, a.work, a.workers, refiner)
    base = a.public_url or f"http://{a.host}:{a.port}"
    print(f"\nBackend key: {a.key}\nOpen: {APP_URL}?backend={urllib.parse.quote(base, safe='')}#key={a.key}\n", flush=True)
    import uvicorn
    uvicorn.run(app, host=a.host, port=a.port, log_level="warning")


if __name__ == "__main__":
    main()
