# RoadScope: decisions log

Decisions made while building the demo without waiting for approval between phases, as asked on 29 Dec 2026.
Where this log differs from PLAN.md, this log is the current state. Newest sections are at the end of each heading.

## 0. Constraints that shaped everything

- **The demo machine is small.** Intel Celeron N4020 (2 cores, **no AVX**, SSE4.2 only), 3.6 GB RAM, no GPU, no Docker, no sudo, no ffmpeg.
- PyTorch without AVX ran the detector at ~22 s per frame. Everything that runs per frame therefore uses **OpenVINO** on ONNX exports (~4–5 s per frame for the detector).
- **Local only.** API and web bind to `127.0.0.1`. Nothing is reachable from the network.

## 1. Stack (changes from PLAN.md)

| Plan | Built | Why |
|---|---|---|
| PostgreSQL + PostGIS | **SQLite (WAL)** in `data/roadscope.sqlite3` | No Docker/sudo here. One file, survives restarts. No spatial queries are needed yet. |
| S3 / SeaweedFS | **Local filesystem** under `data/` | Same reason. The storage layer is one module (`roadscope/storage.py`). |
| Presigned S3 multipart (Uppy) | **Own chunked, resumable upload** (8 MB chunks, resume by asking the server its offset) | No object store. Works through the Next.js proxy. |
| procrastinate queue | **Jobs table in SQLite** + `roadscope.worker` (claim, heartbeat, resume from checkpoint, cancel flag) | Fewer moving parts. `MAX_CONCURRENT_JOBS` is enforced across workers. |
| `docker compose up` | **`./roadscope.sh start`** (one command) | No Docker on this machine. |
| EgoBlur | **RF-DETR Nano (COCO, Apache-2.0) → blur whole people and vehicles** | EgoBlur is two ~400 MB Faster R-CNN models, far too slow on this CPU. Whole-object blur over-blurs on purpose; see §5. |
| Playwright PDF | **Headless Google Chrome `--print-to-pdf`** from Jinja HTML | Chrome is already installed. No extra browser download. |

## 2. Access: no sign-in, private workspaces

- No accounts, passwords, roles or user tables.
- Each browser gets a random 256-bit token in an **HTTP-only, SameSite=Lax cookie** (`rs_ws`). Only its SHA-256 is stored. Add `COOKIE_SECURE=1` when served over HTTPS.
- Every route that touches a survey, pothole, frame, preview, upload, job, report or point cloud checks the caller's workspace. Another workspace's object returns **404**, exactly like a missing one, so IDs can't be probed. Tests: `tests/unit/test_workspaces.py`.
- The **Example survey** belongs to a reserved workspace (`__example__`). Every visitor can read it; it is read-only (403 on any change).
- The app says, in the workspace menu and on Surveys, that clearing cookies or changing device loses access.
- Reviews are saved with date and time only (no reviewer name).

## 3. Limits and retention (all in `.env`)

`MAX_VIDEO_MB` (1024), `MAX_VIDEO_MINUTES` (15), `MAX_LIDAR_MB` (2048), `MAX_SURVEYS_PER_WORKSPACE` (20), `MAX_CONCURRENT_JOBS` (1).

- `ROADSCOPE_MODE=local` (default): your data is kept.
- `ROADSCOPE_MODE=shared`: every visitor workspace and all its files are deleted `RETENTION_DAYS_SHARED` (7) days after first visit. The Example survey is never purged.
- Originals (approval change B): stored **encrypted (AES-256-GCM)**, never served. Deleted after `ORIGINAL_RETENTION_DAYS` (30) by default. Each survey can choose "delete right after processing" or "keep".
- While an original exists, encrypted copies of the frames where the model saw something are kept, so the sensitivity can be changed without the model. They are deleted with the original.
- After deletion the UI says re-counting is unavailable, and no new detections can be made (the API refuses).

## 4. Detection model

**In use since 30 Dec 2026: `roadscope-live` (two models, see section 14). Before that: `preview-pothole-rfdetr-nano`** = Pothole RF-DETR Nano v4 by Infra Intelligence (`infra-intelligence/pothole-rfdetr-nano`).

- **Weights licence: Apache-2.0** (model card and NOTICE). Based on RF-DETR by Roboflow (Apache-2.0). The download is checked against the publisher's SHA-256.
- Training data: RDD2022 (CC BY 4.0 on figshare, CC BY-SA 4.0 on GitHub), Hazels Space road damage dataset (CC BY 4.0), and the publisher's own images. Credit is shown in the app, reports and Terms page.
- Only 467 training images, mostly Japan, Norway and Czechia. The publisher's own scores come from 29 images and are **not** shown in the app as ours.
- Shown as **"Preview model"**. Default sensitivity 0.45, the publisher's operating point.
- Swap models with one setting: `ROADSCOPE_DETECTOR` in `.env` names an entry in `models/registry.json`. New surveys use it; old surveys keep the model they were made with.

### Why not the model you named first

You asked for dronefreak's RF-DETR Small trained on RDD2022, then Medium if Small missed too much. Both failed on your clip:

| Frames from your clip with obvious potholes | Small (RDD2022) | Medium (RDD2022) | Pothole Nano |
|---|---|---|---|
| 4 s, 20 s, 28 s, 64 s, full frame | nothing at or above 0.15 | not run on these four | 3 to 7 boxes each, best score 0.63 to 0.82 |
| the same, cropped to the road | nothing at or above 0.15 | not run on these four | 2 to 8 boxes each, best score 0.84 to 0.88 |
| whole clip | 1 frame above 0.15 | nothing above 0.05 on 8 other frames | see `evaluation/user-clip-1/` |

**Correction:** an earlier version of this log said the road was mostly ravelled and some misses "may be fair". That was wrong. The potholes are large and obvious; the model missed them. Both older models stay in the registry.

The Kaggle notebook now compares our own model with this Nano model, so the bar for swapping is higher.

### Counting each pothole once

- 4 frames per second are analysed (was 2).
- The camera's movement between samples is measured from road texture (`roadscope/pipeline/motion.py`) and every known pothole is carried along with it. Before this, a tilt of the phone swapped identities.
- **Known limit:** if the camera turns away from a pothole for more than about two seconds and comes back, it is counted again. This happens in the first 25 s of your clip, where the person filming stands still and pans around.
- The counting error is **not measured**. It needs a person to count the potholes in a video.

**Result on the owner's clip (RS-003, 113 s, preview Nano model, sensitivity 0.45): 77 listed. Do not quote this as the number of potholes.**
Every detection was looked at once on its best frame by Claude. This is not a ground-truth count.

- 35 of the 77 come from the first 27 s, where the camera pans over the same few potholes. Many are repeats.
- Clear false alarm: PH-073 is the vehicle's wing mirror. PH-029 and PH-033 are loose debris inside a large pothole, not the pothole itself.
- PH-067 and PH-068 look like the gravel shoulder, not the road surface.
- Missed: the very large pothole filling the lower frame at about 24 to 26 s, and the large broken areas around 102 to 110 s, are not outlined as a whole.

## 5. Privacy

- Every stored or served image is blurred first: live previews, best frames, report images.
- People, bicycles, cars, motorcycles, buses and trucks found by RF-DETR Nano COCO (score ≥ 0.30) are **pixelated and blurred in full**, with an 8% margin.
- The recording vehicle's own dashboard (a "car" box touching the bottom edge and spanning ≥ 70% of the width) is not blurred, otherwise half of every windscreen frame would be lost.
- Unblurred pixels exist only in memory, in the encrypted original, and in the encrypted candidate-frame cache.
- Known limit: small or partly hidden people can be missed. The privacy page says so.

## 6. Severity (approval change C)

- **Measured (LiDAR):** FAA / ASTM D6433 grid (max depth × average diameter).
  - Over 750 mm across: ≤ 25 mm deep is Moderate, deeper is High.
  - One physical pothole stays one count. The FAA equivalent-count rule (area ÷ 0.5 m²) is not used.
- **Video:** there is no measured video scale yet (approval change D: no size from video until its error has been measured), so video detections are **Ungraded**. A reviewer can set a grade, labelled "Reviewer grade".
- The provisional size-only rule exists in code, labelled "Provisional · size only" wherever it would show. It is unused until a camera calibration has a measured error.

## 7. Failures never look like a good road (approval change D)

- Counts show **"—"** until a run finishes successfully. "0" shows only after a complete run that found nothing, with the note that zero is not proof of no potholes.
- Failed or cancelled runs show the error and no results.
- Frames too dark or too blurred are counted. When there are any, the app and the PDF say how much was actually analysed.

## 8. No GPS

- Station column and panel: the video time (`t 01:23.4`) replaces "KM 13.24".
- Coverage, length and per-km values show "—".
- GPX / CSV / SRT track upload works (with a time offset) and is tested with generated tracks in tests only.
- A phone's single embedded start location is not used for potholes.
- Surveys are named after what they are. Nothing invents a road name.

## 9. Design: deliberate differences from the PNGs

**Superseded by section 16** (30 Dec 2026). Kept as a record.

| PNG | Built | Why |
|---|---|---|
| Tab "Aerial imagery", mode "TOP DOWN" | **"Video frame"**, mode **"CAMERA VIEW"** | A windscreen frame isn't aerial imagery. Scale bar, north arrow and A–A′ are hidden because a perspective frame has none. |
| "Infrastructure Ops" chip | **"Private workspace"** (dot = processing engine online) | There is no organisation or account. The chip opens the "this browser only" note. |
| "SAMPLE DATA · USD" chip | **"CURRENCY · ZAR"** | Real data; currency is selectable. |
| "Aerial pothole detections" | **"Pothole detections on the map"** | Detections come from video, not from the air. |
| "Illustrative installed patching rate $8 / L" | **"Installed patching rate"**, empty until typed | No default rate. |
| Pager 3 per page | **10 per page** | Approved answer 6. |
| — | **Dismiss** button beside "Mark as reviewed"; **Restore** / **Undo** | Approved answer 5. |
| Mono font | **JetBrains Mono** (compared with IBM Plex Mono against the PNG crops) | Closer narrow S, R and dotted 0. |

## 10. Videos

The search for a second video (Pexels, Pixabay, Wikimedia Commons, Coverr) found **no clip that meets every rule** (real, forward-facing from a vehicle, visible potholes, continuous, ≥ 720p, reusable licence, not from YouTube).

- Forward-facing drives on Commons have smooth roads.
- Pothole clips are filmed on foot or from the roadside.
- Coverr's licence forbids using its footage to evaluate AI models, so it was excluded.

Chosen for the **Example survey** (closest, honestly labelled):

- **"Road in bad state.webm"** by **Amuzujoe**, Wiki Loves Africa 2020, Hebron/Amasaman, Ghana. **CC BY-SA 4.0**.
  - https://commons.wikimedia.org/wiki/File:Road_in_bad_state.webm
  - 1920×1080, 47.8 s.
  - Filmed from a fixed roadside position, not from a vehicle. The app says so.
  - It carries a small third-party watermark ("EasyHtml5Video.com") in the top-right corner.

**Found later, on research repositories (both CC BY 4.0, filmed forward from a moving vehicle):**

- "An Annotated Water-Filled, and Dry Potholes Dataset", Dib, Sirlantzis and Howells: `Dashcam-Front.mp4`, 96 MB, faces and plates already blurred. https://data.mendeley.com/datasets/tp95cdvgm8/1
- "PathCare: A Dataset for Road Fault Diagnosis", Abro et al.: 4 GoPro videos. https://data.mendeley.com/datasets/6p52w7d5xd/2
- Not downloaded: the site has a browser check that scripts must not bypass. The owner needs to click download.

## 11. Website figures

Every figure is in `web/app/(site)/figures.ts` with its source, date and link. Used: Johannesburg road condition, SANRAL 18x repair cost, Vala Zonke 120,123 reports, 25 million estimate (labelled as an estimate), the R200 billion backlog given at the Vala Zonke launch, and 42,666 reports that could not be assigned.

Two of your suggested figures were left out:

- **750,000 km network length.** The IOL article states it with no source, and its own breakdown (SANRAL 21,403 km, provinces 204,830 km, municipalities 292,207 km) adds up to about 518,440 km.
- **R220 billion provincial backlog.** The Freight News page loads without its article text, so the figure could not be confirmed.

## 12. The public website processes video without a server (30 Dec 2026)

The owner asked for free hosting only, built the way the rAIL app works. The local version (`./roadscope.sh start`) is unchanged.

| Part | Where it runs on the website |
|---|---|
| Reading the video, sampling 4 frames per second, camera motion, tracking, counting, review, compare, reports | The visitor's browser (`web/lib/engine`) |
| Pothole detection, people and vehicle detection, SAM 2.1 outlines | Three Vercel functions (`web/app/api`), one model each. They store and log no images |
| Surveys, frames, videos, reports | IndexedDB in the visitor's browser. No copy is kept elsewhere |

- The tracking, motion, outline and GPS code is a port of the Python. `web/tests/parity.test.mjs` compares the two on real footage; `web/tests/engine.test.mjs` runs the whole flow.
- **Frames are sent to the functions before blurring**, because the blur model runs there. The privacy page says so.
- Limits: 500 MB, 5 minutes and 10 surveys per browser. Vercel's free plan has a monthly processing allowance; when it runs out, processing fails with a clear message and nothing is charged.
- The tab must stay open. If it is closed, analysis resumes from stored detections on the next visit.
- Not on the website: the Example survey and the contact form. LiDAR was added later (section 17).
- The website is deployed from the owner's computer (`vercel deploy --prod` in `web/`), because our own export of the blur model is uploaded in parts (`node scripts/prepare-models.mjs --split`) and is not in git.

## 13. Kaggle test run (29 Dec 2026)

The short run passed from download to export. Its scores say nothing about our model (300 images, one epoch).
On 60 locked South African frames (109 potholes) the current preview model scored **AP50 0.059** (95% interval 0.023 to 0.176) and found 6% of potholes at its published
threshold. These frames were chosen because they contain potholes, and most are small and far away, but it means the preview model is weak on ordinary dashcam footage.
The full run (training capped at 8 hours) was started on 29 Dec 2026.

**Full run, finished 30 Dec 2026** (early stop at epoch 20 of 24). Locked South African test: 1,835 images, 826 potholes, 21 stretches of road.

| | AP50 (95% interval) | Precision | Recall |
|---|---|---|---|
| Ours, RF-DETR Small, threshold 0.35 | **0.616** (0.586 to 0.659) | 0.737 | 0.562 |
| Old preview model, its best threshold | 0.053 (0.023 to 0.078) | 0.525 | 0.063 |

## 14. Detection in real time (30 Dec 2026)

**Goal:** a 2-minute video takes 2 minutes. Before, the 113 s clip took about 68 minutes on the demo computer: outlines 39 min, detection 24 min, blur 5 min.

| Step | Before | Now |
|---|---|---|
| Detection | RF-DETR Nano, 3.1 s per frame | YOLO26 nano re-cut to the video's shape, 0.14 s, with our RF-DETR beside it |
| Outlines | SAM 2.1, about 30 s per frame | GrabCut inside the box, 0.04 s per pothole (`ml/outline.py`). No outline is drawn when the shape is implausible |
| Blur | RF-DETR Nano COCO, about 2.5 s | YOLO26 nano COCO, 0.2 s; RF-DETR checks every saved picture again after the results are shown |
| Clock | none | Samples are skipped when behind, so analysis can't take longer than the video |

**Measured on the demo computer, 113 s clip: results after 106 s**, 2.5 frames analysed per second, 51 potholes listed. With Chrome open on the same computer, choosing the file to results took 112 s (146 frames, 41 potholes, our model on 1 frame): a busier computer looks at fewer frames, so the count changes from run to run. The second blur check then runs for up to about 2 minutes in the background, and a second video waits for it. In the 51-pothole run, looked at once by Claude: #37 is the car, and some potholes from the first 27 s are repeats, because the camera pans. Not a ground-truth count.

**Why two models.** On the owner's clip the nano finds large, near potholes ours misses. On 12 South African dashcam examples it found almost nothing (0 on ten of them), and those are what ours was trained for. Neither replaces the other. Their combined accuracy has **not** been measured.

- A pothole seen once counts if our model scored it 0.35 or more, because it looks at too few frames to see everything twice.
- **Known limit: on the demo computer our model manages only about 2 frames in the clip** (6 to 10 s each), so there the result is nearly all the nano's. A normal laptop or a server does far more. The real fix is a nano trained on our own Kaggle data.
- Models tried and rejected: `seanjudelyons/yolov8n-pothole-segmentation-onnx` (misses most, marks the dashboard), and the YOLO models from `Tasneeem-AL-Houwari` and `hau0911` (miss more than the one chosen). Only ONNX files were tried: `.pt` files can run code when opened.
- **Licence: the nano and the blur nano are Ultralytics YOLO26, AGPL-3.0.** This departs from the earlier "RF-DETR only" answer. Offering them on a public website brings a duty to publish the app's source under a compatible licence, or to buy an Ultralytics licence. Decide before launch. The pothole repository has no licence file of its own; its README names AGPL-3.0.

**Privacy check of the fast blur:** on 10 frames of busy traffic it missed 3 of 82 large people or vehicles the bigger model found. That is why the bigger model checks saved pictures again. On the website the live picture can also lag behind moving things; the privacy page says so.

**On the website** the video plays and is analysed in the visitor's own browser (WebGPU, else the processor). Our model and the second blur check run on the server; if they can't be reached, analysis carries on without them. This replaces the first two rows of the table in section 12, and SAM is gone. Measured on the demo computer in Chrome with the server functions blocked, 113 s clip: 31 s to load the models, 114 s of detection (100 frames, 0.9 per second), 23 s of outlining, 33 potholes listed. So detection keeps up, but the whole thing took 170 s; the local app is better there.

**Landing page:** own design, black and white, one action, almost no text. The contact form, its API and the "Why South Africa" page are gone; the sourced figures are on About. The detection screens kept the approved design until section 16.

## 15. Online, and our own fast model (30 Dec 2026)

- **Live:** https://roadscope-nine.vercel.app, deployed from the owner's computer at the owner's request after being told about the AGPL-3.0 duty in section 14. (`roadscope.vercel.app` belongs to someone else.) The 249 MB of model parts uploaded without a limit error. The previous deployment stays available for a rollback.
- **Open:** the source is in a private repository, so the AGPL-3.0 duty to offer it to visitors is not met yet. Either publish the source or replace both YOLO26 networks.
- **Training started on Kaggle's free GPU:** `musalandouvhada/roadscope-live-training`, written by `ml/build_live_notebook.py`. It is D-FINE nano (Apache-2.0) on the same data and the same locked test, compared there with the YOLO network it would replace and with our larger model.
- **Speed checked before training:** side by side on the demo computer at 320x576, D-FINE nano with 100 candidate boxes took 251 ms a frame and the YOLO nano 211 ms (median of 14; both slower than usual because the computer was busy).
- Swap only if it is clearly better on the locked test **and** holds up on the owner's clip. The app then needs a new reader for its output (boxes 0..1, scores per class).
- The fast blur network is still YOLO26. The untrained D-FINE nano (COCO, Apache-2.0) is the likely replacement; its blur recall has not been measured.

## 16. One look for the whole app (30 Dec 2026)

- The owner asked for the detection, review and all other app screens to look like the landing page, to keep working the same way, and to fit phones. This replaces the approved PNG designs, so `tests/visual/visual.mjs` (which compares with them) no longer applies.
- Black and white, one typeface (Archivo), square corners. White corner brackets mark the chosen pothole, live and in review. Outlines are white on a dark edge, so they show on any road.
- Severity without colour: full square = high, half = moderate, empty = low, dashed = ungraded. The word is always beside it.
- Phones: navigation at the bottom, the picture from edge to edge, review buttons always within reach, pinch to zoom, and choosing a row returns to the picture. Checked at 320, 360, 390, 768, 1024 and 1440 px: nothing is wider than the screen.
- Totals that were not measured (high severity, coverage) are left out of the header instead of shown as "—". Elsewhere "—" still means not measured.
- PDF reports use black instead of lavender. Severity colours stay there, for print.
- The source is published under AGPL-3.0 (`LICENSE`), because the site uses two AGPL-3.0 networks.
- The old design pictures are not published (they contain Google Maps imagery), so `tests/visual` needs a private copy of `baseline/` and `fixture-media/` to run.

## 17. LiDAR on the website, automatic reports, sound (30 Dec 2026)

- **LiDAR runs in the visitor's browser**, with the same Python as the local app: `roadscope/lidar/core.py` and `surface.py`, run by Pyodide 0.27.7 (MPL-2.0). LAZ is unpacked by laz-perf (Apache-2.0). It was missing before because the website has no Python server, and Vercel's functions are too small for scans. Nothing is uploaded.
- The engine (about 50 MB) is fetched the first time a scan is added, not before. `scripts/prepare-models.mjs` collects it from jsDelivr and PyPI and checks every file against its published checksum. It is cut into 1 MB pieces, each kept on the device as it arrives, so a dropped connection costs one piece and a later try carries on. Pyodide stays at 0.27: later versions have no pyproj.
- Limits there: 500 MB and 30 million points. The scan's points are kept on the device in 10 m squares; the original file is not.
- `web/tests/lidar.test.mjs` compares the browser with the server on two synthetic scans and one real one (612,373 points): the same depressions, and depth within 0.5 mm.
- A new GPS track or a new count pairs the potholes with the stored scan again (before, the local app dropped the measurements). Links made by hand are kept, except on a local re-count.
- **Every analysed video has one report**, listed under Reports as soon as it finishes. The file is written when it is opened, and again only if the review changed, so it is never out of date. Deleting the survey deletes it. Reports made by hand stay fixed copies.
- Reports open in the app (pdf.js, Apache-2.0), because phones often can't show a PDF inside a page. The header button opens the report; Download is on that page.
- **"Not a pothole"** (was "Dismiss") also removes the marking from other potholes' pictures and from the 3D scan. The map, list, totals and report already followed. The Dismissed filter can restore it.
- **Sound:** on the website the video plays with its own sound while its analysis is on screen, with a button to turn it off. The local app shows pictures from the engine, not the playing video, so it has none.
- Deploy with `npm run ship` in `web/`: it also copies the current LiDAR code into the upload.

## 18. The app gets its own look (30 Dec 2026)

- The owner gave a free hand for the app; the landing page and the pages to read stay black. The app is light, to read in daylight, with road-sign yellow for the main action and the selected pothole, colour plus a word for severity, and a dark stage for pictures and scans. It lives in `web/app/app/app.css`, over the shared layout in `globals.css`.
- Surveys are cards with a picture of their first pothole.
- **Inspections opens by itself only on a survey that is being processed.** Otherwise it is empty, and a survey opens when it is chosen.
