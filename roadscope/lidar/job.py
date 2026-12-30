"""LiDAR ingest job: read LAS/LAZ -> check CRS -> tile to disk -> quality -> find depressions -> align -> measure.

Any standard LAS/LAZ (1.0-1.4, LAZ via lazrs) from any scanner type. Coordinates must be in a projected,
metric CRS (from the file, or chosen by the user). Points are tiled into 10 m squares on disk, so large
files never have to fit in memory.
"""
from __future__ import annotations

import time
from pathlib import Path

import laspy
import numpy as np

from .. import db, storage
from ..pipeline.video import Cancelled, Job
from . import align, core

CHUNK = 2_000_000


def _set_meta(asset_id: str, **kw) -> dict:
    a = db.row(db.get().execute("SELECT meta FROM assets WHERE id=?", (asset_id,)).fetchone())
    meta = (a or {}).get("meta") or {}
    meta.update(kw)
    db.get().execute("UPDATE assets SET meta=? WHERE id=?", (db.j(meta), asset_id))
    return meta


def tile_dir(survey: dict) -> Path:
    return storage.survey_dir(survey["workspace_id"], survey["id"]) / "lidar" / "tiles"


def load_points(survey: dict, x0: float, y0: float, x1: float, y1: float) -> np.ndarray:
    return core.load_points(tile_dir(survey), x0, y0, x1, y1)


def run(job_row: dict) -> None:
    job = Job(job_row)
    conn = db.get()
    s = db.row(conn.execute("SELECT * FROM surveys WHERE id=?", (job_row["survey_id"],)).fetchone())
    aid = (job_row.get("info") or {}).get("asset_id")
    a = db.row(conn.execute("SELECT * FROM assets WHERE id=?", (aid,)).fetchone())
    if not s or not a:
        raise ValueError("The point cloud or its survey was deleted.")
    meta = a["meta"] or {}
    _set_meta(aid, status="running", error=None)
    job.update(stage="Reading point cloud", state="running", progress=0.02)
    src = Path(a["path"])
    try:
        reader = laspy.open(str(src))
    except Exception as e:
        raise ValueError(f"This is not a readable LAS/LAZ file ({e}).")
    with reader:
        h = reader.header
        base = dict(las_version=f"{h.version.major}.{h.version.minor}", point_count=int(h.point_count), point_format=int(h.point_format.id))
        try:
            crs = core.find_crs(h, meta.get("epsg_override"))
        except core.BadScan as e:
            _set_meta(aid, status="failed", error=str(e), **base)
            return
        if crs is None:
            _set_meta(aid, status="needs_crs", **base)
            return
        td = tile_dir(s)
        storage.remove_tree(td)
        t0 = time.time()
        tiler = core.Tiler(td, h.mins, h.maxs)
        for chunk in reader.chunk_iterator(CHUNK):
            tiler.add(chunk)
            job.check_cancel()
            job.update(stage="Indexing points", progress=round(0.05 + 0.45 * tiler.done / max(base["point_count"], 1), 4))
        info = tiler.close()
    job.update(stage="Checking point quality", progress=0.55)
    density, noise = core.quality(td, tiler.done)
    _set_meta(aid, status="running", crs=core.crs_name(crs), epsg=crs.to_epsg(), wkt=crs.to_wkt(), bounds=info["bounds"],
              density_per_m2=round(density), noise_mm=None if noise is None else round(noise, 1), has_ground_class=info["has_ground_class"],
              **base, indexing_s=round(time.time() - t0, 1))

    def tick(stage: str, part: float) -> None:
        job.check_cancel()
        first = stage.startswith("Finding")
        job.update(stage=stage, progress=round((0.6 if first else 0.8) + (0.2 if first else 0.12) * part, 4))
    kept = core.depressions(td, lambda: db.new_id()[:12], tick)
    with db.tx() as t:
        t.execute("DELETE FROM lidar_candidates WHERE survey_id=?", (s["id"],))
        for c in kept:
            t.execute("INSERT INTO lidar_candidates (id, survey_id, workspace_id, data) VALUES (?,?,?,?)",
                      (c["id"], s["id"], s["workspace_id"], db.j(c)))
    job.update(stage="Aligning with video detections", progress=0.93)
    result = align.align_survey(s, crs, kept, density, noise)
    _set_meta(aid, status="ready", aligned=result["aligned"], alignment=result, candidates=len(kept), rest=core.resting_view(td, kept))


__all__ = ["run", "load_points", "Cancelled"]
