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
| `docker compose up` | **`./roadscope start`** (one command) | No Docker on this machine. |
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

- **Preview model:** `dronefreak/rdd2022-rfdetr-small` (Hugging Face).
  - **Weights licence: Apache-2.0** (model card `license: apache-2.0`).
  - Training data: RDD2022, **CC BY-SA 4.0**. Credit shown in the app, the reports and the Terms page: "Model: dronefreak/rdd2022-rfdetr-small (Apache-2.0), RF-DETR by Roboflow. Trained on RDD2022 (Arya et al., 2022, CC BY-SA 4.0)."
  - Shown in the app as **"Preview model"**. Its published scores (mAP50 64.7 overall, pothole 74.9 on a mixed RDD2022 split) are **not** shown anywhere as ours. The app says "Not yet evaluated by RoadScope on South African test footage".
- Only the `pothole` class (index 3) is used. Cracks are ignored.
- **Swappable with one setting:** `ROADSCOPE_DETECTOR` in `.env` names an entry in `models/registry.json`.
- Runs on CPU through OpenVINO (exported to ONNX at 512 px). Outlines use **SAM 2.1 tiny** (onnx-community export, Apache-2.0), also through OpenVINO: ~20 s per saved frame, vs ~80–95 s in PyTorch.

### Test on your video (29 Dec 2026)

`Check how hectic this road is that we had to drive!! Massive potholes!!.mp4`: 113 s, 576×1024 portrait, 24 fps, handheld through the windscreen, no GPS.

- RF-DETR **Small**, 1 frame per second (114 frames): **one** pothole detection at or above 0.15 (score 0.35 at 40.0 s). The model mostly labels this road "alligator crack" (86 detections).
- RF-DETR **Medium** (576 px), spot-checked on 8 frames with squash, letterbox and centre-crop inputs: nothing above 0.05 for potholes. Medium is not better and ~35% slower, so **Small stays the default**.
- Reading: much of this road is ravelled, patched and broken at the edges rather than having discrete potholes. Some misses may be fair, some are real misses. A count needs a person's labels; nobody has counted the potholes in this clip, so **the counting error is untested**.
- Frames with detections: see `evaluation/user-clip-1/` (§12).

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

## 11. Website figures

See §13 once written.
