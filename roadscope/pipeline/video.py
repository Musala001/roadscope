"""Video survey processing: sample frames -> detect -> track -> outline best frames -> blur -> save.

Keeping up: with the live models, analysis follows a clock. It never falls behind the video: if this computer is
too slow for every sample, samples are skipped and the achieved rate is reported. RoadScope's own, larger model
works beside it on the newest frame whenever there is time to spare, and for OWN_SHARE of the time when there is not.

Privacy: unblurred pixels exist only in memory, inside the encrypted original, and inside the
encrypted candidate-frame cache (deleted together with the original). Every stored or served
image passes through the privacy blur first.

Resumable: per-sample detections are appended to detections.jsonl and the read position is
checkpointed, so a crashed or restarted worker continues where it stopped.
"""
from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as NotYet
from pathlib import Path

import cv2
import numpy as np

from .. import db, storage
from ..config import settings
from ..ml import outline
from ..ml.detector import Detection, fuse
from . import motion, tracking

DARK_MEAN = 28.0       # mean grey level below this: too dark to analyse
BLUR_VAR = 12.0        # Laplacian variance below this: too blurred to analyse
DET_FLOOR = 0.10       # everything above this is kept, so sensitivity can change later
PREVIEW_EVERY_S = 6.0  # live preview frame interval (video seconds), older single models
LIVE_PREVIEW_S = 1.5   # the same with the live models
PACE = 0.78            # share of the video's length that detection may take; outlines and blur need the rest
BEHIND_S = 0.4         # skip samples when further behind the clock than this
OWN_SHARE = 1 / 8      # with no time to spare, RoadScope's own model may still be busy for this share of the time


class Cancelled(Exception):
    pass


class _Models:
    model_id = None
    detector = None  # looks at every sample
    second = None    # RoadScope's own model, only beside the live detector
    privacy = None

    @classmethod
    def load(cls, model_id: str):
        from ..ml import live
        from ..ml.detector import Detector, model_info

        if cls.model_id != model_id:
            info = model_info(model_id)
            if info["kind"] == "duo":
                cls.detector, cls.second = live.LiveDetector(), Detector(info["second"], max(1, settings.cpu_threads // 2))
            else:
                cls.detector, cls.second = Detector(model_id), None
            cls.model_id = model_id
        if cls.privacy is None:
            cls.privacy = live.LivePrivacy()
        return cls


def frame_quality(bgr: np.ndarray) -> str | None:
    g = cv2.cvtColor(cv2.resize(bgr, (320, int(320 * bgr.shape[0] / bgr.shape[1]))), cv2.COLOR_BGR2GRAY)
    if g.mean() < DARK_MEAN:
        return "dark"
    if cv2.Laplacian(g, cv2.CV_64F).var() < BLUR_VAR:
        return "blurred"
    return None


def _enc_write(path: Path, data: bytes) -> None:
    tmp = path.with_suffix(".plain")
    tmp.write_bytes(data)
    storage.encrypt_file(tmp, path)
    tmp.unlink()


def _enc_read(path: Path) -> bytes:
    tmp = path.with_suffix(".dec")
    storage.decrypt_file(path, tmp)
    data = tmp.read_bytes()
    tmp.unlink()
    return data


def probe(path: Path) -> dict:
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise ValueError("This video could not be opened. Try MP4 (H.264), MOV, MKV or WebM.")
    fps = cap.get(cv2.CAP_PROP_FPS) or 0
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    ok, _ = cap.read()
    cap.release()
    if not ok or fps <= 0 or w == 0:
        raise ValueError("No readable frames were found in this video.")
    if n <= 0:
        raise ValueError("The video does not report its length; re-export it as MP4.")
    return {"fps": fps, "frames": n, "width": w, "height": h, "duration_s": n / fps}


class Job:
    def __init__(self, job: dict):
        self.job = job
        self.id = job["id"]
        self.t_last_beat = 0.0

    def update(self, **kw) -> None:
        kw["heartbeat_at"] = db.now()
        sets = ", ".join(f"{k}=?" for k in kw)
        vals = [db.j(v) if isinstance(v, (dict, list)) else v for v in kw.values()]
        db.get().execute(f"UPDATE jobs SET {sets} WHERE id=?", (*vals, self.id))

    def check_cancel(self) -> None:
        r = db.get().execute("SELECT cancel_requested FROM jobs WHERE id=?", (self.id,)).fetchone()
        if r and r["cancel_requested"]:
            raise Cancelled()


def run(job_row: dict) -> None:
    job = Job(job_row)
    conn = db.get()
    s = db.row(conn.execute("SELECT * FROM surveys WHERE id=?", (job_row["survey_id"],)).fetchone())
    if s is None:
        raise ValueError("Survey was deleted.")
    ws = s["workspace_id"]
    sdir = storage.survey_dir(ws, s["id"])
    original = sdir / "original.enc"
    if not original.exists():
        raise ValueError("The original video is no longer stored, so it cannot be processed.")
    model_id = s["model_id"] or settings.detector
    info = dict(job_row.get("info") or {})
    timings = info.get("timings") or {"decode": 0.0, "detect": 0.0, "outline": 0.0, "blur": 0.0, "encode": 0.0, "track": 0.0}
    job.update(stage="Loading models", state="running")
    m = _Models.load(model_id)
    cache = sdir / "candidates"
    cache.mkdir(exist_ok=True)
    plain = storage.tmp_dir() / f"{job.id}.video"
    pool = None
    try:
        storage.decrypt_file(original, plain)
        meta = probe(plain)
        fps, n = meta["fps"], meta["frames"]
        step = max(1, round(fps / settings.sample_fps))
        ck = job_row.get("checkpoint") or {}
        next_frame = int(ck.get("next_frame", 0))
        det_path = sdir / "detections.jsonl"
        if next_frame == 0 and det_path.exists():
            det_path.unlink()
        keep = {k: v for k, v in (s["video_meta"] or {}).items() if k in ("filename", "size")}
        meta = {**meta, **keep}
        conn.execute("UPDATE surveys SET status='processing', video_meta=?, duration_s=?, updated_at=? WHERE id=?",
                     (db.j(meta), meta["duration_s"], db.now(), s["id"]))
        cap = cv2.VideoCapture(str(plain))
        if next_frame:
            cap.set(cv2.CAP_PROP_POS_FRAMES, next_frame)
        fi = next_frame
        live = tracking.Tracker(tracking.TrackerConfig(high=s["sensitivity"]))
        # rebuild live tracker state from already-written samples (resume)
        samples: list[dict] = []
        if det_path.exists():
            samples = [json.loads(l) for l in det_path.read_text().splitlines() if l.strip()]
            for smp in samples:
                live.step(smp["step"], smp["frame"], smp["t"], [((d[0], d[1], d[2], d[3]), *d[4:]) for d in smp["dets"]], smp.get("m"))
        camera = motion.CameraMotion()
        last_preview_t = -1e9
        paced = m.second is not None
        preview_every = LIVE_PREVIEW_S if paced else PREVIEW_EVERY_S
        t_start, clock = next_frame / fps, time.monotonic()
        pool = ThreadPoolExecutor(1)
        looking: tuple | None = None  # (future, sample) that RoadScope's own model is busy with
        skipped = int(info.get("skipped", 0))
        last_own_t, own_cost = -1e9, 0.0

        def collect(wait: float = 0.0) -> bool:
            """Add the second model's answer to its sample. True when it is free again."""
            nonlocal looking, own_cost
            if looking is None:
                return True
            fut, smp, frame = looking
            try:
                own, own_cost = fut.result(timeout=max(0.0, wait))
            except NotYet:
                return False
            looking = None
            fused = fuse([Detection(tuple(d[:4]), d[4], d[5]) for d in smp["dets"]], own)
            if fused and not smp["dets"]:
                _keep_frame(cache, smp["frame"], frame)
            smp["dets"] = [_det(d) for d in fused]
            smp["own"] = 1
            return True

        feed = info.get("feed") or []
        job.update(stage="Detecting potholes")
        with open(det_path, "a") as out:
            while fi < n:
                t0 = time.time()
                if fi % step:
                    ok = cap.grab()
                    fi += 1
                    timings["decode"] += time.time() - t0
                    if not ok:
                        break
                    continue
                # the last sample is always analysed, so the end of the road is never left out
                if paced and samples and fi + step < n and time.monotonic() - clock > (fi / fps - t_start) * PACE + BEHIND_S:
                    ok = cap.grab()  # behind the clock: leave this sample out
                    fi += 1
                    skipped += 1
                    if not ok:
                        break
                    continue
                ok, frame = cap.read()
                timings["decode"] += time.time() - t0
                if not ok:
                    break
                t = fi / fps
                q = frame_quality(frame)
                t1 = time.time()
                m_cam = camera.step(frame)
                timings["track"] += time.time() - t1
                dets = []
                if q is None:
                    t1 = time.time()
                    dets = m.detector.detect(frame, DET_FLOOR)
                    timings["detect"] += time.time() - t1
                    if dets:
                        _keep_frame(cache, fi, frame)
                smp = {"step": fi // step, "frame": fi, "t": round(t, 3), "q": q, "m": m_cam, "dets": [_det(d) for d in dets]}
                out.write(json.dumps(smp) + "\n")
                out.flush()
                samples.append(smp)
                if paced and q is None:
                    # a fast computer waits for the larger model, up to half the video's length; a slow one never does
                    late = time.monotonic() - clock - (t - t_start) * PACE
                    if collect((t - t_start) * 0.5 - (time.monotonic() - clock)) and (late < 0 or t - last_own_t >= own_cost / OWN_SHARE):
                        last_own_t = t
                        looking = (pool.submit(_timed, m.second, frame), smp, frame)
                before = {tr.id for tr in live.active + live.finished if tr.hits >= 2}
                live.step(smp["step"], fi, t, [((d[0], d[1], d[2], d[3]), *d[4:]) for d in smp["dets"]], m_cam)
                for tr in live.active:
                    if tr.hits >= 2 and tr.id not in before and all(f["track"] != tr.id for f in feed):
                        feed.insert(0, {"track": tr.id, "t": round(tr.obs[0].t, 1), "score": round(tr.peak, 3)})
                if t - last_preview_t >= preview_every * (2 if paced and skipped > len(samples) / 4 else 1):
                    t2 = time.time()
                    _write_preview(sdir, frame, [tr.last.box for tr in live.active if tr.last.frame == fi], m)
                    timings["blur"] += time.time() - t2
                    last_preview_t = t
                fi += 1
                if time.time() - job.t_last_beat > 2:
                    job.check_cancel()
                    info.update(timings=timings, feed=feed[:50], sampled=len(samples), skipped=skipped, own=sum("own" in x for x in samples),
                                fps_processing=round((t - t_start) * len(samples) / max(1e-6, t * (time.monotonic() - clock)), 2))
                    job.update(progress=round(0.9 * fi / n, 4), checkpoint={"next_frame": fi}, info=info)
                    job.t_last_beat = time.time()
        cap.release()
        if paced:
            collect((n / fps - t_start) * PACE - (time.monotonic() - clock))
            tmp = det_path.with_suffix(".tmp")  # with the larger model's answers added
            tmp.write_text("".join(json.dumps(x) + "\n" for x in samples))
            tmp.replace(det_path)
        job.check_cancel()
        info.update(timings=timings, feed=feed[:50], sampled=len(samples), skipped=skipped, own=sum("own" in x for x in samples),
                    detect_s=round(time.monotonic() - clock, 1))
        job.update(stage="Outlining potholes", progress=0.9, checkpoint={"next_frame": n}, info=info)
        rows = finalize(s, samples, meta, step, job, info, timings)
        info["total_s"] = round(time.monotonic() - clock, 1)
        job.update(stage="Checking the blur again", info=info)
        recheck_privacy(sdir, rows, job)
    finally:
        if pool:
            pool.shutdown(wait=True, cancel_futures=True)
        plain.unlink(missing_ok=True)


def _timed(model, frame: np.ndarray) -> tuple[list[Detection], float]:
    t = time.monotonic()
    return model.detect(frame, 0.2), time.monotonic() - t


def _det(d: Detection) -> list:
    return [round(v, 1) for v in d.box] + [round(d.score, 4), d.src]


def _keep_frame(cache: Path, fi: int, frame: np.ndarray) -> None:
    ok, jpg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 92])
    _enc_write(cache / f"{fi}.enc", jpg.tobytes())


def recheck_privacy(sdir: Path, rows: list[dict], job: Job) -> None:
    """The results are already on screen. Now the larger privacy model looks at every saved image again and hides
    anything the fast one missed. It only ever adds blur."""
    from ..ml.privacy import Privacy, cover

    by_frame: dict[int, list[str]] = {}
    for r in rows:
        by_frame.setdefault(r["frame_best"], []).append(r["frame_asset"])
    strong = Privacy(settings.cpu_threads) if by_frame else None
    for fi, names in by_frame.items():
        job.check_cancel()
        job.update()
        enc = sdir / "candidates" / f"{fi}.enc"
        if not enc.exists():
            continue
        regions = strong.regions(cv2.imdecode(np.frombuffer(_enc_read(enc), np.uint8), cv2.IMREAD_COLOR))
        if not regions:
            continue
        shown = cv2.imread(str(sdir / "frames" / names[0]))
        ok, jpg = cv2.imencode(".jpg", cover(shown, regions), [cv2.IMWRITE_JPEG_QUALITY, 88])
        for name in names:
            tmp = sdir / "frames" / f"{name}.tmp"
            tmp.write_bytes(jpg.tobytes())
            tmp.replace(sdir / "frames" / name)


def _write_preview(sdir: Path, frame: np.ndarray, boxes, m) -> None:
    blurred, _ = m.privacy.blur(frame)
    for x, y, w, h in boxes:
        cv2.rectangle(blurred, (int(x), int(y)), (int(x + w), int(y + h)), (255, 163, 184), 2)
    s = 960 / max(blurred.shape[:2])
    small = cv2.resize(blurred, (int(blurred.shape[1] * s), int(blurred.shape[0] * s))) if s < 1 else blurred
    ok, jpg = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, 80])
    tmp = sdir / "preview.tmp"
    tmp.write_bytes(jpg.tobytes())
    tmp.replace(sdir / "preview.jpg")


def finalize(s: dict, samples: list[dict], meta: dict, step: int, job: Job | None, info: dict, timings: dict,
             models=None) -> list[dict]:
    """Track, choose best frames, outline, blur and write potholes. Also used when sensitivity changes."""
    conn = db.get()
    ws = s["workspace_id"]
    sdir = storage.survey_dir(ws, s["id"])
    cache = sdir / "candidates"
    m = models or _Models.load(s["model_id"] or settings.detector)
    t0 = time.time()
    tracks = tracking.run(samples, tracking.TrackerConfig(high=s["sensitivity"]))
    timings["track"] += time.time() - t0
    w, h = meta["width"], meta["height"]
    # old reviews carried over when a pothole is re-found (sensitivity change)
    old = db.rows(conn.execute("SELECT * FROM potholes WHERE survey_id=?", (s["id"],)).fetchall())
    best = tracking.best_observations(tracks, w, h)
    by_frame: dict[int, list[tuple[int, tuple]]] = {}
    for tr in tracks:
        for o in tr.obs:
            by_frame.setdefault(o.frame, []).append((tr.id, o.box))
    frames_dir = sdir / "frames"
    frames_dir.mkdir(exist_ok=True)
    order = sorted(tracks, key=lambda tr: best[tr.id].t)
    codes = {tr.id: f"PH-{i:03d}" for i, tr in enumerate(order, 1)}
    new_rows = []
    total = max(1, len(order))
    done: dict[int, tuple[list, bytes]] = {}
    for i, tr in enumerate(order):
        if job:
            job.check_cancel()
        o = best[tr.id]
        visible = by_frame.get(o.frame, [])
        if o.frame not in done:  # each frame is outlined and blurred once, however many potholes share it
            enc = cache / f"{o.frame}.enc"
            if not enc.exists():
                raise ValueError("Candidate frames are no longer stored; reprocessing needs the original video.")
            frame = cv2.imdecode(np.frombuffer(_enc_read(enc), np.uint8), cv2.IMREAD_COLOR)
            t1 = time.time()
            outlines = outline.outlines(frame, [b for _, b in visible])
            timings["outline"] += time.time() - t1
            t2 = time.time()
            blurred, _ = m.privacy.blur(frame)
            timings["blur"] += time.time() - t2
            t3 = time.time()
            ok, jpg = cv2.imencode(".jpg", blurred, [cv2.IMWRITE_JPEG_QUALITY, 88])
            timings["encode"] += time.time() - t3
            done[o.frame] = (outlines, jpg.tobytes())
        polys, jpeg = done[o.frame]
        fname = f"{codes[tr.id]}.jpg"
        (frames_dir / fname).write_bytes(jpeg)
        others, shape = [], None
        for (tid, b), poly in zip(visible, polys):
            if tid == tr.id:
                shape = poly
            else:
                others.append({"code": codes[tid], "box": [round(v, 1) for v in b], "outline": poly})
        prev = _match_old(old, tr)
        new_rows.append({
            "id": db.new_id(), "survey_id": s["id"], "workspace_id": ws, "seq": i + 1, "code": codes[tr.id],
            "track_id": tr.id, "t_best": o.t, "t_first": tr.obs[0].t, "t_last": tr.last.t, "frame_best": o.frame,
            "hits": tr.hits, "confidence": round(tr.peak, 4), "box": db.j([round(v, 1) for v in o.box]),
            "outline": db.j(shape) if shape else None, "outline_source": outline.SOURCE if shape else None,
            "frame_asset": fname, "frame_w": w, "frame_h": h, "others_in_frame": db.j(others),
            "review_state": prev["review_state"] if prev else "pending",
            "reviewed_at": prev["reviewed_at"] if prev else None,
            "dismissed_at": prev["dismissed_at"] if prev else None,
            "reviewer_severity": prev["reviewer_severity"] if prev else None,
            "severity": "ungraded", "severity_basis": "No measured scale in this video, so size and severity are not measured",
        })
        if job:
            job.update(progress=round(0.9 + 0.09 * (i + 1) / total, 4), info={**info, "timings": timings})
    usable = [x for x in samples if x.get("q") is None]
    # samples skipped to keep up count like their neighbours: the time covered is what matters, the rate is reported
    covered = min(meta["duration_s"], (samples[-1]["frame"] + step) / meta["fps"]) if samples else 0.0
    unusable = covered * (len(samples) - len(usable)) / max(1, len(samples))
    analysed = covered - unusable
    with db.tx() as c:
        c.execute("DELETE FROM potholes WHERE survey_id=?", (s["id"],))
        for r in new_rows:
            cols = ",".join(r)
            c.execute(f"INSERT INTO potholes ({cols}) VALUES ({','.join('?' * len(r))})", tuple(r.values()))
        c.execute("UPDATE surveys SET status='ready', analysed_s=?, unusable_s=?, error=NULL, updated_at=? WHERE id=?",
                  (analysed, unusable, db.now(), s["id"]))
    from .. import locations
    locations.apply(s["id"])
    for p in frames_dir.glob("*.jpg"):
        if p.name not in {r["frame_asset"] for r in new_rows}:
            p.unlink()
    return new_rows


def _match_old(old: list[dict], tr: tracking.Track) -> dict | None:
    for p in old:
        if p["t_first"] <= tr.last.t and tr.obs[0].t <= p["t_last"]:
            for o in tr.obs:
                if abs(o.t - p["t_best"]) < 0.01 and tracking.iou(o.box, p["box"]) > 0.3:
                    return p
    return None
