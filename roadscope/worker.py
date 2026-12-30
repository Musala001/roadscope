"""Job worker: `python -m roadscope.worker`.

Claims queued jobs from SQLite (at most MAX_CONCURRENT_JOBS running at once across all workers),
resumes jobs whose worker died (stale heartbeat), and runs retention sweeps.
"""
from __future__ import annotations

import json
import logging
import os
import signal
import threading
import time
import traceback

from . import db, retention
from .config import settings

log = logging.getLogger("roadscope.worker")
STALE_S = 180
_stop = threading.Event()


def claim() -> dict | None:
    with db.tx() as c:
        # requeue jobs whose worker stopped heartbeating (crash / restart): they resume from their checkpoint
        c.execute("UPDATE jobs SET state='queued', stage='Resuming' WHERE state='running' AND heartbeat_at < ?",
                  (db.now() - STALE_S,))
        running = c.execute("SELECT COUNT(*) n FROM jobs WHERE state='running'").fetchone()["n"]
        if running >= settings.max_concurrent_jobs:
            return None
        r = c.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY created_at LIMIT 1").fetchone()
        if not r:
            return None
        c.execute("UPDATE jobs SET state='running', started_at=COALESCE(started_at, ?), heartbeat_at=? WHERE id=?",
                  (db.now(), db.now(), r["id"]))
        return db.row(r)


def finish(job: dict, state: str, error: str | None = None) -> None:
    conn = db.get()
    conn.execute("UPDATE jobs SET state=?, error=?, finished_at=?, heartbeat_at=?, progress=CASE WHEN ?='done' THEN 1 ELSE progress END,"
                 " stage=? WHERE id=?",
                 (state, error, db.now(), db.now(), state, {"done": "Finished", "failed": "Failed", "cancelled": "Cancelled"}[state], job["id"]))
    if job["kind"] in ("video", "retrack"):
        if state == "failed":
            conn.execute("UPDATE surveys SET status='failed', error=?, updated_at=? WHERE id=?", (error, db.now(), job["survey_id"]))
        elif state == "cancelled":
            conn.execute("UPDATE surveys SET status='cancelled', error=NULL, updated_at=? WHERE id=?", (db.now(), job["survey_id"]))
    if job["kind"] == "lidar" and state != "done":
        conn.execute("UPDATE assets SET meta=json_set(COALESCE(meta,'{}'), '$.status', ?, '$.error', ?) WHERE id=?",
                     (state, error, (job.get("info") or {}).get("asset_id")))


def run_job(job: dict) -> None:
    from .pipeline import video
    try:
        if job["kind"] == "video":
            video.run(job)
        elif job["kind"] == "retrack":
            from .pipeline import retrack
            retrack.run(job)
        elif job["kind"] == "lidar":
            from .lidar import job as lidar_job
            lidar_job.run(job)
        else:
            raise ValueError(f"unknown job kind {job['kind']}")
        finish(job, "done")
        if job["kind"] in ("video", "retrack"):
            after_video(job["survey_id"])
    except video.Cancelled:
        finish(job, "cancelled")
    except Exception as e:  # the error is shown to the user; never turned into an empty result
        log.error("job %s failed: %s", job["id"], traceback.format_exc())
        finish(job, "failed", str(e) or e.__class__.__name__)


def after_video(survey_id: str) -> None:
    from . import reports
    from .lidar import align
    try:
        align.realign(survey_id)
        s = db.row(db.get().execute("SELECT * FROM surveys WHERE id=? AND is_example=0", (survey_id,)).fetchone())
        if s:
            reports.ensure_auto(s)
            reports.stale(survey_id)
    except Exception:  # the survey itself is finished and stays so
        log.error("after processing %s: %s", survey_id, traceback.format_exc())
    retention.after_processing(survey_id)


def keep_beating(stop: threading.Event, every: float = 3.0) -> None:
    """Tells the app the worker is alive, also in the middle of a long job."""
    beat = settings.data_dir / "worker.heartbeat"
    new = beat.with_suffix(".new")  # swapped in whole, so the app never reads half a file
    while not stop.is_set():
        try:
            new.write_text(json.dumps({"pid": os.getpid(), "at": time.time(), "detector": settings.detector}))
            new.replace(beat)
        except OSError as e:
            log.warning("heartbeat not written: %s", e)
        stop.wait(every)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    db.init()
    signal.signal(signal.SIGTERM, lambda *_: _stop.set())
    signal.signal(signal.SIGINT, lambda *_: _stop.set())
    log.info("worker %s started (mode=%s, detector=%s, max jobs=%s)", os.getpid(), settings.mode, settings.detector,
             settings.max_concurrent_jobs)
    threading.Thread(target=keep_beating, args=(_stop,), daemon=True).start()
    try:  # load the models now, so the first video starts straight away
        from .pipeline import video
        video._Models.load(settings.detector)
    except Exception:
        log.error("models could not be loaded: %s", traceback.format_exc())
    last_sweep = 0.0
    while not _stop.is_set():
        if time.time() - last_sweep > 600:
            try:
                retention.sweep()
            except Exception:
                log.error("retention sweep failed: %s", traceback.format_exc())
            last_sweep = time.time()
        job = claim()
        if job is None:
            _stop.wait(1.5)
            continue
        log.info("running %s job %s", job["kind"], job["id"])
        run_job(job)


if __name__ == "__main__":
    main()
