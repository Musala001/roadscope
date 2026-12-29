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

**In use: `preview-pothole-rfdetr-nano`** = Pothole RF-DETR Nano v4 by Infra Intelligence (`infra-intelligence/pothole-rfdetr-nano`).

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
