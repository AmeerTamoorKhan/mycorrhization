/* Documentation tab */
var DOCS_HTML = `
<h2 style="margin-top:0">Mycorrhization: how it works</h2>
<p>Mycorrhization is a virtual microscopy laboratory for arbuscular mycorrhizal (AM) roots. It builds a biologically constrained 2.5-D specimen, renders it through a physically inspired brightfield microscope, and returns <b>images only</b>. It never draws or exports masks, boxes, labels, overlays or markers. Seeds and settings are kept beside the images (manifest files) for reproducibility. They never change a pixel.</p>

<h3>Pipeline</h3>
<ol>
<li><b>Reference analysis</b> (References tab): measures resolution, root geometry (thickness, curvature, orientation), cell wall contrast and spacing, staining in optical-density space (separate absorbance vectors for densely stained fungal material and weakly stained plant tissue), background colour, translucency, sharpness and focus variation, sensor noise (Immerkær), illumination gradient and vignetting, saturation, clipping and spatial spectra. The set becomes an appearance profile with means and spreads.</li>
<li><b>Biological scene engine</b>: roots are cylinders of cell layers (epidermis, hypodermis, 2–7 cortical layers, endodermis, stele with xylem thickenings). Cells sit in files with natural variation in width, length, end-wall tilt, intercellular gaps and per-cell staining, and get shorter towards root tips. Fungal colonization grows from entry points as colonization units. Hyphopodia sit on the epidermis, entry hyphae and coils pass into the hypodermis, and Arum-type runner hyphae follow cortical file boundaries with Y-branches and H-connections. Paris-type hyphae coil from cell to cell. Arbuscules grow by space colonisation inside one cortical cell, with pipe-model tapering, then collapse, fragment or become remnants as they age. Vesicles are intercalary, terminal, inter- or intracellular, and spores are extraradical with subtending hyphae. One cell holds at most one arbuscule or vesicle.</li>
<li><b>Optical rendering</b>: Beer–Lambert absorption per material and stain, five depth-of-field layers with defocus blur from the objective NA and the focal plane (tilt and field curvature included), lateral chromatic aberration, camera sharpening, vignetting, illumination gradient, lamp colour, Poisson–Gaussian sensor noise with demosaic-like correlation, gamma and clipping. Rendering is tiled and deterministic: any tile, worker or machine gives identical pixels for the same seed.</li>
<li><b>Generative refinement</b> (optional, Python backend): low-strength diffusion img2img or reference texture transfer with a structure guard. Results are rejected when the stain optical-density map moves (SSIM on the stain channel), so refinement cannot add, remove or move fungal structures.</li>
</ol>

<h3>Biological stages (configurable, not compulsory)</h3>
<p>1 non-colonized · 2 external approach · 3 attachment · 4 penetration · 5 early intraradical hyphae · 6 network expansion · 7 initial arbuscules · 8 mature arbuscules · 9 vesicles · 10 extensive · 11 arbuscule degeneration · 12 mixed. Colonization patterns are sparse, localized, patchy, clustered, distributed, continuous, mixed-stage or concentrated in one region.</p>

<h3>Negative and ambiguous samples</h3>
<p>Darkly stained non-colonized cells, pigmented cells, nuclei and other round bodies, damaged and collapsed tissue, root hairs, tissue folds, root debris, stain precipitates, air bubbles, overlapping fragments, out-of-focus stained bodies, septate non-AM hyphae, dark septate endophytes with microsclerotia, and dust and fibres. Use the <i>Difficult negatives</i> scenario to oversample them.</p>

<h3>Calibrating to your microscope</h3>
<ol><li>On References, add 5–30 representative micrographs as <b>calibration</b> and set their objective.</li><li>Add the images you will evaluate on as <b>held-out test</b>. Their SHA-256 hashes are stored, and they are refused as calibration images from then on, which prevents evaluation leakage.</li><li>Press <i>Apply to simulator</i> or <i>Calibrate (iterative)</i>. The second option renders, re-measures and adjusts staining, transparency, background and root diameter over four rounds.</li><li>In Dataset, keep <i>Condition on reference profiles</i> on. Each image then borrows one reference's microscope profile, plus domain randomisation.</li></ol>

<h3>Large datasets</h3>
<p>In the browser, generation uses all cores. ZIP parts (default 500 images) download as they finish, or files stream straight into a folder (Chrome/Edge). Jobs can be paused, stopped and resumed. In folder mode, images already on disk are skipped. Every image is reproducible from <code>(job seed, index)</code>. For 100,000+ images, GPU refinement or FID/KID with Inception features, run the Python backend:</p>
<pre>pip install -r backend/requirements.txt
python -m backend.server --port 8765 --key YOUR_KEY       # local, all CPU cores
# or open tools/colab_backend.ipynb in Google Colab (GPU) and open the link it prints
python -m backend.cli generate --job job.json --out data/ --workers 16    # headless, resumable
python -m backend.cli fid --real refs/ --fake data/                       # Inception FID / KID</pre>

<h3>Simulation-to-real experiments</h3>
<p><code>backend/sim2real.py</code> trains a classifier (colonized vs non-colonized, or per-scenario) on synthetic images only, real only, or synthetic then real fine-tuning. It tests <b>only on held-out real images</b> and sweeps synthetic dataset size and diversity. The manifest records which scenario and settings produced each image, so you can run per-structure and robustness analyses without exporting pixel labels.</p>

<h3>Limits</h3>
<ul><li>Morphology comes from the AM literature and from the reference set. It is <b>synthetic biological plausibility, not experimentally verified biological correctness</b>. Have generated sets assessed by an expert before you draw biological conclusions.</li><li>Arbuscule fine branches below optical resolution are rendered as granular absorbance, as they appear in brightfield.</li><li>Sizes are in µm. The field of view follows the objective (10× ≈ 1.03 mm across), so changing resolution changes sampling, not magnification.</li></ul>
<p class="note">Engine version ${typeof Myco !== 'undefined' ? Myco.VERSION : ''}. Source and backend: <a style="color:var(--blue2)" href="https://github.com/AmeerTamoorKhan/mycorrhization">github.com/AmeerTamoorKhan/mycorrhization</a>.</p>
`;
