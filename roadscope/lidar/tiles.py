"""Point windows for the 3D viewer: real points around a pothole, coloured by elevation relative to the
fitted road surface. Sent as little-endian float32 [x, y, z, residual_mm] relative to the window centre."""
from __future__ import annotations

import json

import numpy as np

from .. import db
from . import job as lidar_job
from . import surface
from .core import HALF_X, HALF_Y

MAX_POINTS = 120_000


def window(s: dict, pothole_id: str | None, candidate: str | None) -> tuple[bytes, dict]:
    conn = db.get()
    a = db.row(conn.execute("SELECT meta FROM assets WHERE survey_id=? AND kind='lidar' ORDER BY created_at DESC LIMIT 1", (s["id"],)).fetchone())
    meta = (a or {}).get("meta") or {}
    if meta.get("status") != "ready":
        raise LookupError("The point cloud is not ready.")
    cands = [db.row(r)["data"] for r in conn.execute("SELECT data FROM lidar_candidates WHERE survey_id=?", (s["id"],)).fetchall()]
    linked, gone = {}, set()  # a dismissed pothole's marking is not drawn
    target, meas, code = None, None, None
    for p in db.rows(conn.execute("SELECT id, code, measurement, review_state FROM potholes WHERE survey_id=?", (s["id"],)).fetchall()):
        cid = (p["measurement"] or {}).get("candidate_id")
        if cid and p["review_state"] == "dismissed" and p["id"] != pothole_id:
            gone.add(cid)
        elif cid:
            linked[cid] = p["code"]
        if pothole_id and p["id"] == pothole_id:
            meas, code = p["measurement"], p["code"]
    cands = [c for c in cands if c["id"] not in gone or c["id"] in linked]
    if meas and meas.get("candidate_id"):
        target = next((c for c in cands if c["id"] == meas["candidate_id"]), None)
    if target is None and candidate:
        target = next((c for c in cands if c["id"] == candidate), None)
    if target is not None:
        cx, cy = target["x"], target["y"]
    else:
        b = meta["bounds"]
        best = max(cands, key=lambda c: c["measure"]["volume_l"]) if cands else None
        rest = meta.get("rest") or {"x": (b[0] + b[2]) / 2, "y": (b[1] + b[3]) / 2}
        cx, cy = (best["x"], best["y"]) if best else (rest["x"], rest["y"])
    pts = lidar_job.load_points(s, cx - HALF_X, cy - HALF_Y, cx + HALF_X, cy + HALF_Y)
    if len(pts) == 0:
        raise LookupError("No points around this location.")
    tm = target["measure"] if target else None
    if tm:
        res = (pts[:, 2] - surface.eval_surface(np.array(tm["surface"]), pts[:, 0] - cx, pts[:, 1] - cy)) * 1000
    else:
        coef, _ = surface.fit_surface(pts[:, 0] - cx, pts[:, 1] - cy, pts[:, 2])
        res = (pts[:, 2] - surface.eval_surface(coef, pts[:, 0] - cx, pts[:, 1] - cy)) * 1000
    n_total = len(pts)
    if n_total > MAX_POINTS:
        idx = np.random.default_rng(0).choice(n_total, MAX_POINTS, replace=False)
        pts, res = pts[idx], res[idx]
    zc = float(np.median(pts[:, 2]))
    arr = np.column_stack([pts[:, 0] - cx, pts[:, 1] - cy, pts[:, 2] - zc, res]).astype("<f4")
    local = lambda xy: [round(xy[0] - cx, 3), round(xy[1] - cy, 3)]
    header = {
        "center": [cx, cy, zc], "points_in_window": n_total, "points_sent": len(arr), "las_version": meta.get("las_version"),
        "crs": meta.get("crs"), "window_m": [HALF_X * 2, HALF_Y * 2], "pothole": code,
        "outline": [local(p) for p in tm["outline"]] if tm else None,
        "section": {"a": local(tm["section"]["a"]), "b": local(tm["section"]["b"])} if tm else None,
        "candidates": [{"id": c["id"], "xy": local((c["x"], c["y"])), "linked_to": linked.get(c["id"]),
                        "outline": [local(p) for p in c["measure"]["outline"]], "depth_mm": c["measure"]["max_depth_mm"]}
                       for c in cands if abs(c["x"] - cx) < HALF_X + 1 and abs(c["y"] - cy) < HALF_Y + 1],
        "all_candidates": [{"id": c["id"], "linked_to": linked.get(c["id"]), "depth_mm": c["measure"]["max_depth_mm"],
                            "volume_l": c["measure"]["volume_l"]} for c in cands],
        "residual_range_mm": [float(np.percentile(res, 1)), float(np.percentile(res, 99))],
    }
    return arr.tobytes(), json.loads(json.dumps(header))
