"""LiDAR ingest job: read LAS/LAZ -> check CRS -> tile to disk -> quality -> find depressions -> align -> measure.

Any standard LAS/LAZ (1.0-1.4, LAZ via lazrs) from any scanner type. Coordinates must be in a projected,
metric CRS (from the file, or chosen by the user). Points are tiled into 10 m squares on disk, so large
files never have to fit in memory.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

import laspy
import numpy as np

from .. import db, storage
from ..pipeline.video import Cancelled, Job
from . import align, surface

TILE_M = 10.0
CHUNK = 2_000_000


def _crs(reader, override: int | None):
    from pyproj import CRS
    if override:
        return CRS.from_epsg(int(override))
    try:
        c = reader.header.parse_crs()
    except Exception:
        c = None
    return c


def _set_meta(asset_id: str, **kw) -> dict:
    a = db.row(db.get().execute("SELECT meta FROM assets WHERE id=?", (asset_id,)).fetchone())
    meta = (a or {}).get("meta") or {}
    meta.update(kw)
    db.get().execute("UPDATE assets SET meta=? WHERE id=?", (db.j(meta), asset_id))
    return meta


def tile_dir(survey: dict) -> Path:
    return storage.survey_dir(survey["workspace_id"], survey["id"]) / "lidar" / "tiles"


def load_points(survey: dict, x0: float, y0: float, x1: float, y1: float, ground_only: bool = True) -> np.ndarray:
    """Points (float64 world coords) inside a box, read from the tiles that overlap it."""
    td = tile_dir(survey)
    info = json.loads((td / "index.json").read_text())
    ox, oy, oz = info["origin"]
    out = []
    for tx in range(int(np.floor((x0 - ox) / TILE_M)), int(np.floor((x1 - ox) / TILE_M)) + 1):
        for ty in range(int(np.floor((y0 - oy) / TILE_M)), int(np.floor((y1 - oy) / TILE_M)) + 1):
            p = td / f"{tx}_{ty}.npy"
            if not p.exists():
                continue
            a = np.load(p)
            if ground_only and info.get("has_ground_class"):
                a = a[a[:, 3] == 2]
            xyz = a[:, :3].astype(np.float64) + (ox, oy, oz)
            m = (xyz[:, 0] >= x0) & (xyz[:, 0] <= x1) & (xyz[:, 1] >= y0) & (xyz[:, 1] <= y1)
            out.append(xyz[m])
    return np.concatenate(out) if out else np.zeros((0, 3))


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
        version = f"{h.version.major}.{h.version.minor}"
        total = int(h.point_count)
        crs = _crs(reader, meta.get("epsg_override"))
        base = dict(las_version=version, point_count=total, point_format=int(h.point_format.id))
        if crs is None:
            _set_meta(aid, status="needs_crs", **base)
            return
        if not crs.is_projected:
            _set_meta(aid, status="failed", error="This file is in geographic coordinates (degrees). Reproject it to a metric system such as UTM before uploading.", **base)
            return
        unit = crs.axis_info[0].unit_name if crs.axis_info else "metre"
        if unit not in ("metre", "meter", "m"):
            _set_meta(aid, status="failed", error=f"Horizontal units are {unit}; RoadScope needs metres.", **base)
            return
        crs_name = f"EPSG:{crs.to_epsg()}" if crs.to_epsg() else crs.name
        mins, maxs = h.mins, h.maxs
        origin = (float(np.floor(mins[0])), float(np.floor(mins[1])), float(np.floor(mins[2])))
        td = tile_dir(s)
        storage.remove_tree(td)
        td.mkdir(parents=True)
        buckets: dict[tuple[int, int], list[np.ndarray]] = {}
        done, has_ground = 0, False
        t0 = time.time()
        for chunk in reader.chunk_iterator(CHUNK):
            x = np.asarray(chunk.x, np.float64) - origin[0]
            y = np.asarray(chunk.y, np.float64) - origin[1]
            z = np.asarray(chunk.z, np.float64) - origin[2]
            cls = np.asarray(chunk.classification, np.float32) if "classification" in chunk.point_format.dimension_names else np.zeros(len(x), np.float32)
            has_ground = has_ground or bool((cls == 2).any())
            arr = np.column_stack([x, y, z, cls]).astype(np.float32)
            tx = np.floor(x / TILE_M).astype(np.int64)
            ty = np.floor(y / TILE_M).astype(np.int64)
            key = tx * 100_000 + ty
            order = np.argsort(key, kind="stable")
            ks = key[order]
            starts = np.flatnonzero(np.r_[True, ks[1:] != ks[:-1]])
            for st, en in zip(starts, np.r_[starts[1:], len(ks)]):
                kx, ky = int(tx[order[st]]), int(ty[order[st]])
                buckets.setdefault((kx, ky), []).append(arr[order[st:en]])
            done += len(x)
            if sum(len(v) for vs in buckets.values() for v in vs) > 6_000_000:
                _flush(td, buckets)
            job.check_cancel()
            job.update(stage="Indexing points", progress=round(0.05 + 0.45 * done / max(total, 1), 4))
        _flush(td, buckets)
    (td / "index.json").write_text(json.dumps({"origin": origin, "tile_m": TILE_M, "has_ground_class": has_ground,
                                              "bounds": [float(mins[0]), float(mins[1]), float(maxs[0]), float(maxs[1])]}))
    # quality: density over occupied 1 m cells and noise ("thickness") from local plane fits
    job.update(stage="Checking point quality", progress=0.55)
    tiles = sorted(td.glob("*.npy"), key=lambda p: -p.stat().st_size)
    occupied, sample = 0, []
    for p in tiles:
        arr = np.load(p)
        cells = np.unique(np.floor(arr[:, :2]).astype(np.int64), axis=0)
        occupied += len(cells)
        if len(sample) < 3:
            g = arr[arr[:, 3] == 2] if has_ground else arr
            sample.append(g[:, :3].astype(np.float64))
    density = done / max(occupied, 1)
    noise = surface.noise_estimate(np.concatenate(sample)) if sample else None
    _set_meta(aid, status="running", crs=crs_name, epsg=crs.to_epsg(), bounds=[float(mins[0]), float(mins[1]), float(maxs[0]), float(maxs[1])],
              density_per_m2=round(density), noise_mm=None if noise is None else round(noise, 1), has_ground_class=has_ground,
              **base, indexing_s=round(time.time() - t0, 1))
    # depressions found in the scan itself, independent of the video
    job.update(stage="Finding depressions in the scan", progress=0.6)
    cands = []
    for i, p in enumerate(tiles):
        arr = np.load(p)
        g = arr[arr[:, 3] == 2] if has_ground else arr
        if len(g) < 500:
            continue
        pts = g[:, :3].astype(np.float64) + origin
        for (cx, cy, peak) in surface.find_depressions(pts):
            cands.append({"x": cx, "y": cy, "peak_mm": round(peak, 1)})
        job.check_cancel()
        job.update(progress=round(0.6 + 0.2 * (i + 1) / max(len(tiles), 1), 4))
    job.update(stage="Measuring depressions", progress=0.8)
    measured = []
    for i, c in enumerate(cands):
        pts = load_points(s, c["x"] - 2.5, c["y"] - 2.5, c["x"] + 2.5, c["y"] + 2.5)
        try:
            m = surface.measure(pts, (c["x"], c["y"]))
        except surface.MeasureError:
            continue
        cid = db.new_id()[:12]
        measured.append({"id": cid, "x": c["x"], "y": c["y"], "measure": m.as_dict()})
        if i % 5 == 0:
            job.check_cancel()
            job.update(progress=round(0.8 + 0.12 * (i + 1) / max(len(cands), 1), 4))
    # dedupe overlapping candidates (two seeds in the same hole)
    measured.sort(key=lambda c: -c["measure"]["volume_l"])
    kept = []
    for c in measured:
        if all(np.hypot(c["x"] - k["x"], c["y"] - k["y"]) > max(0.3, c["measure"]["length_m"] / 2) for k in kept):
            kept.append(c)
    with db.tx() as t:
        t.execute("DELETE FROM lidar_candidates WHERE survey_id=?", (s["id"],))
        for c in kept:
            t.execute("INSERT INTO lidar_candidates (id, survey_id, workspace_id, data) VALUES (?,?,?,?)",
                      (c["id"], s["id"], s["workspace_id"], db.j(c)))
    job.update(stage="Aligning with video detections", progress=0.93)
    result = align.align_survey(s, crs, kept, density, noise)
    _set_meta(aid, status="ready", aligned=result["aligned"], alignment=result, candidates=len(kept))


def _flush(td: Path, buckets: dict) -> None:
    for (kx, ky), parts in buckets.items():
        p = td / f"{kx}_{ky}.npy"
        arr = np.concatenate(parts)
        if p.exists():
            arr = np.concatenate([np.load(p), arr])
        np.save(p, arr)
    buckets.clear()


__all__ = ["run", "load_points", "Cancelled"]
