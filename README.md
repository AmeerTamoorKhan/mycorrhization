# Mycorrhization: biology-aware synthetic AMF microscopy

**Live app:** https://ameertamoorkhan.github.io/mycorrhization/

The app generates realistic brightfield micrographs of cleared, stained plant roots colonised by arbuscular mycorrhizal fungi (AMF). The fungal structures come from a biological model, and a physically inspired microscope renderer draws them. The app can be calibrated against your own reference micrographs.

**It produces images only.** It never writes masks, bounding boxes, labels, overlays or markers into the images. Seeds and configurations are recorded in a separate manifest for reproducibility. They never change the pixels.

## What it does

| Area | Contents |
|---|---|
| Biology | Root anatomy: epidermis, hypodermis, 2 to 7 cortex layers, endodermis and stele, built as cylindrical cell files. Root hairs, branching and overlapping roots. Arum-, Paris- and intermediate morphotypes. Arbuscules at every stage (trunk, initial, mature, collapsing, degenerated remnants), vesicles, intra- and extraradical hyphae, coils, spores, hyphopodia and entry points. 12 developmental stages. Patchy, uniform, gradient, clustered and sparse colonisation. Biological constraints, for example arbuscules sit only in inner cortex cells and vesicles stay intercellular. |
| Negatives | Non-colonised roots, plus hard negatives that look like fungi: dark pigmented cells, debris, starch, bubbles, fibres, stained damage, non-AMF hyphae. |
| Microscope | Beer–Lambert spectral absorbance per material, 2.5D depth with defocus from NA and magnification (4× to 63×), out-of-focus layers, chromatic aberration, Köhler illumination gradient and vignetting, Poisson–Gaussian sensor noise, gamma and white balance. Stain profiles: trypan blue, ink-vinegar, acid fuchsin, chlorazol black and custom colours. |
| References | Load TIFF, PNG, JPEG or BMP micrographs (16-bit, LZW and Deflate TIFFs supported). Each is measured for root diameter, orientation, cell size, stain absorbance, tissue and background colour, translucency, focus, noise and illumination. The set becomes an appearance profile you can apply, refine by iterative calibration, or use as per-image microscope profiles in batches. |
| Compare | Reference and synthetic images side by side, with synchronised zoom and pan and live statistics. |
| Dataset | 10 to 100,000+ images with a scenario mix, domain randomisation, PNG, TIFF or JPEG output, 512² to 2592×1944 or custom size, ZIP parts or direct-to-folder writing, pause and resume across page reloads, and a manifest (`manifest.jsonl`) with seed and full configuration. Uses all CPU cores through Web Workers. |
| Quality | Fréchet distance and KID on hand-crafted microscopy features (colour, absorbance, texture/LBP, spectra, edges), histogram intersection, diversity, near-duplicate detection, and per-image flags for implausible images. |
| Backend | Optional Python (FastAPI) server, local or on Colab, for very large jobs, texture or diffusion refinement with a structure guard, Inception FID/KID, and sim-to-real experiments. |

## Run locally

```bash
python build.py                       # -> dist/index.html and ./index.html (single self-contained file)
python -m http.server -d dist 8080    # open http://localhost:8080
```

No dependencies are needed for the web app. A Node CLI shares the same engine and produces identical pixels:

```bash
node tools/render_cli.js --seed 36 --width 2592 --height 1944 --out sample.tif
node tools/render_cli.js --job job.json --start 0 --count 1000 --outdir out/   # job.json saved from the Dataset tab
```

## Python backend (optional)

```bash
pip install -r backend/requirements.txt          # Node 18+ must also be installed
python -m backend.server --port 8765             # prints a key and a link that connects the web app
python -m backend.server --refs calib_images/    # + texture refinement from your calibration images
python -m backend.cli generate --job job.json --out dataset/ --workers 8     # resumable
python -m backend.cli fid --real real/ --fake dataset/images                 # needs torch + torchvision
```

On Colab, open [`tools/colab_backend.ipynb`](tools/colab_backend.ipynb), run all cells, and open the printed link. Every request needs the `X-Myco-Key` header. The link carries that key in the URL fragment, which is never sent to GitHub.

**Refinement never changes biology.** Texture refinement only changes high-frequency texture statistics. Diffusion refinement (`--refine diffusion`, GPU) runs at low strength. Both are checked by a structure guard: the stain optical-density map must keep SSIM ≥ 0.92 and dense-structure IoU ≥ 0.9, or the procedural image is kept.

## Sim-to-real experiments and leakage

```bash
python -m backend.sim2real split --real REAL/ --out exp/        # REAL/colonized, REAL/non_colonized
python -m backend.sim2real run --real REAL/ --synth ds_rand03/ ds_rand06/ --out exp/ --sizes 500 2000 10000
```

The real images are split once, by file hash, into calibration, train, validation and test sets. Calibrate the simulator only with the calibration split. Import `exp/test_hashes.txt` in the web app (References, then *Import test hashes*) and the app will refuse those images as calibration references. The experiment compares synthetic-only, real-only and synthetic-pretrain + real-finetune training across synthetic set sizes and randomisation levels. It reports balanced accuracy and AUC on the held-out real test set only.

## Layout

```
src/engine.js          biology + renderer (UMD: browser, worker, Node)
src/analysis.js        reference measurement, profile -> config, set metrics
src/codecs.js          TIFF encode/decode, ZIP writer
src/worker.js          tile / item / analysis worker
src/app.js, src/index.template.html, src/docs.js   UI
build.py               inlines everything into dist/index.html
tools/render_cli.js    Node CLI (same engine)
tools/colab_backend.ipynb
backend/               FastAPI server, jobs, refinement, metrics, sim2real
```

Deployment: GitHub Pages serves the repository root of `main`. `python build.py` writes the single-file app to both `dist/index.html` and the root `index.html`. Commit the root file after changing `src/`, and the `check-build` workflow fails if you forget.

## Limits

- The renderer is physically inspired, not a full wave-optics simulation. Defocus and absorbance are approximations calibrated to trypan-blue brightfield images at 10× to 20×.
- The reference micrographs carry a burned-in scale bar. The simulator deliberately does not add one, so crop or mask it in real images if a model could learn from it.
- Diffusion refinement needs a GPU and downloads a pretrained model on first use.
