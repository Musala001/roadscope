"""Re-count potholes after the sensitivity changes, from stored detections (no model re-run).

New best frames need the encrypted candidate frames, which exist only while the original is kept.
"""
from __future__ import annotations

import json

from .. import db, storage
from . import video


def run(job_row: dict) -> None:
    conn = db.get()
    s = db.row(conn.execute("SELECT * FROM surveys WHERE id=?", (job_row["survey_id"],)).fetchone())
    if s is None:
        raise ValueError("Survey was deleted.")
    if s["original_deleted_at"]:
        raise ValueError("The original video has been deleted, so detections cannot be re-counted.")
    sdir = storage.survey_dir(s["workspace_id"], s["id"])
    det_path = sdir / "detections.jsonl"
    samples = [json.loads(l) for l in det_path.read_text().splitlines() if l.strip()]
    meta = s["video_meta"]
    step = max(1, round(meta["fps"] / video.settings.sample_fps))
    if len(samples) > 1:
        step = min(b["frame"] - a["frame"] for a, b in zip(samples, samples[1:]))  # some samples may have been skipped to keep up
    job = video.Job(job_row)
    job.update(stage="Re-counting potholes", state="running", progress=0.05)
    info = dict(job_row.get("info") or {})
    timings = {"decode": 0.0, "detect": 0.0, "outline": 0.0, "blur": 0.0, "encode": 0.0, "track": 0.0}
    video.finalize(s, samples, meta, step, job, info, timings)
