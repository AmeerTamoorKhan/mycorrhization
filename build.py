#!/usr/bin/env python3
"""Inline src/*.js into src/index.template.html -> dist/index.html (one static file, like HarvestHawk)."""
from pathlib import Path
import shutil

root = Path(__file__).resolve().parent
src = root / "src"
read = lambda n: (src / n).read_text(encoding="utf-8")
engine, codecs, analysis = read("engine.js"), read("codecs.js"), read("analysis.js")
html = read("index.template.html")
for k, v in {"/*ENGINE*/": engine, "/*CODECS*/": codecs, "/*ANALYSIS*/": analysis,
             "/*WORKER*/": "\n".join([engine, codecs, analysis, read("worker.js")]),
             "/*DOCS*/": read("docs.js"), "/*APP*/": read("app.js")}.items():
    assert "</script" not in v.lower(), f"{k} would close its <script> early"
    html = html.replace(k, v, 1)
out = root / "dist"
out.mkdir(exist_ok=True)
(out / "index.html").write_text(html, encoding="utf-8")
for f in (root / "assets").glob("*"):
    shutil.copy(f, out / f.name)
(out / ".nojekyll").write_text("")
print(f"wrote dist/index.html ({len(html) / 1024:.0f} KiB)")

# GitHub Pages serves the repository root of main ("Deploy from a branch"), so publish the built app there too.
(root / "index.html").write_text(html, encoding="utf-8")
(root / ".nojekyll").write_text("")
shutil.copy(root / "assets" / "favicon.svg", root / "favicon.svg")
print("wrote index.html at the repository root for GitHub Pages")
