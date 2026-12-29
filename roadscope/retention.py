"""What is kept and for how long.

Originals (encrypted video + encrypted candidate frames): kept for ORIGINAL_RETENTION_DAYS (default
30), deleted right after processing, or kept, as chosen per survey. Without them a survey cannot be
reprocessed and no new detections can be made.

Shared mode (ROADSCOPE_MODE=shared): every visitor workspace is deleted RETENTION_DAYS_SHARED
(default 7) days after it was created, including surveys, frames, reports and point clouds.
Local mode keeps the owner's data. The Example survey is never purged.
"""
from __future__ import annotations

import time

from . import db, storage
from .config import EXAMPLE_WORKSPACE, settings


def delete_original(survey: dict) -> None:
    d = storage.survey_dir(survey["workspace_id"], survey["id"])
    (d / "original.enc").unlink(missing_ok=True)
    storage.remove_tree(d / "candidates")
    db.get().execute("UPDATE surveys SET original_deleted_at=? WHERE id=?", (db.now(), survey["id"]))


def after_processing(survey_id: str) -> None:
    s = db.row(db.get().execute("SELECT * FROM surveys WHERE id=?", (survey_id,)).fetchone())
    if s and s["original_policy"] == "delete" and not s["original_deleted_at"]:
        delete_original(s)


def delete_workspace(ws: str) -> None:
    with db.tx() as c:
        for t in ("potholes", "assets", "jobs", "reports", "lidar_candidates", "surveys", "comparisons"):
            c.execute(f"DELETE FROM {t} WHERE workspace_id=?", (ws,))
        c.execute("DELETE FROM workspaces WHERE id=?", (ws,))
    storage.remove_tree(storage.workspace_dir(ws))


def sweep(now: float | None = None) -> dict:
    now = now or time.time()
    conn = db.get()
    out = {"originals": 0, "workspaces": 0}
    for s in db.rows(conn.execute(
            "SELECT * FROM surveys WHERE original_deleted_at IS NULL AND original_policy='30d' AND original_expires_at < ?",
            (now,)).fetchall()):
        busy = conn.execute("SELECT 1 FROM jobs WHERE survey_id=? AND state IN ('queued','running')", (s["id"],)).fetchone()
        if not busy:
            delete_original(s)
            out["originals"] += 1
    if settings.shared:
        cutoff = now - settings.retention_days_shared * 86400
        for w in conn.execute("SELECT id FROM workspaces WHERE created_at < ? AND id != ?", (cutoff, EXAMPLE_WORKSPACE)).fetchall():
            delete_workspace(w["id"])
            out["workspaces"] += 1
    for p in storage.tmp_dir().iterdir():
        if p.stat().st_mtime < now - 86400:
            p.unlink(missing_ok=True)
    return out
