"""Match video detections to depressions found in the point cloud.

Phone/dashcam GPS is typically off by 3-10 m, more than a pothole's size, so GPS alone cannot place a
pothole in the scan. We:
  1. transform each video detection's WGS 84 position into the scan's coordinate system,
  2. estimate one overall shift between the two (median of nearest-neighbour offsets, refined twice),
  3. pair detections with depressions by minimum total distance (Hungarian), within a gate,
  4. leave everything unpaired visible: depressions without a detection become 'LiDAR-only candidates',
     detections without a depression show 'No LiDAR match'. A person can link or unlink pairs by hand.
Without GPS, or when the scan does not overlap the survey, nothing is linked automatically.
"""
from __future__ import annotations

import numpy as np
from scipy.optimize import linear_sum_assignment

from .. import db
from ..severity import measured as grade_measured

MIN_DENSITY = 500     # points per m2 below which depth is not reported
MAX_NOISE_MM = 15.0   # point-cloud thickness above which depth is not reported
GATE_M = 6.0


def _measurement(c: dict, density: float | None, noise: float | None, link: str, dist: float | None) -> dict:
    m = c["measure"]
    quality = "ok"
    problems = []
    if density is not None and density < MIN_DENSITY:
        problems.append(f"point density {density:.0f}/m² is below {MIN_DENSITY}/m²")
    if noise is not None and noise > MAX_NOISE_MM:
        problems.append(f"point noise {noise:.0f} mm is above {MAX_NOISE_MM:.0f} mm")
    out = {"source": "lidar", "candidate_id": c["id"], "link": link, "match_distance_m": None if dist is None else round(dist, 2),
           "points": m["points_inside"], "uncertainty_mm": m["uncertainty_mm"], "sigma_mm": m["sigma_mm"], "section": m["section"],
           "outline_world": m["outline"]}
    if problems:
        quality = "insufficient"
        out.update(source_label="LiDAR scan too sparse or noisy to measure: " + "; ".join(problems), quality=quality,
                   length_m=None, width_m=None, area_m2=None, max_depth_mm=None, volume_l=None, diameter_mm=None, profile=None)
    else:
        out.update(source_label="Aligned LiDAR returns, measured against a fitted road surface", quality=quality,
                   length_m=m["length_m"], width_m=m["width_m"], area_m2=m["area_m2"], max_depth_mm=m["max_depth_mm"],
                   volume_l=m["volume_l"], diameter_mm=m["diameter_mm"], profile=m["profile"])
    return out


def _apply(pothole_id: str, meas: dict | None) -> None:
    conn = db.get()
    if meas is None or meas.get("max_depth_mm") is None:
        basis = "No measured scale in this video, so size and severity are not measured" if meas is None else meas["source_label"]
        conn.execute("UPDATE potholes SET measurement=?, severity='ungraded', severity_basis=? WHERE id=?",
                     (db.j(meas) if meas else None, basis, pothole_id))
        return
    g, basis = grade_measured(meas["max_depth_mm"], meas["diameter_mm"])
    conn.execute("UPDATE potholes SET measurement=?, severity=?, severity_basis=? WHERE id=?", (db.j(meas), g, basis, pothole_id))


def align_survey(s: dict, crs, candidates: list[dict], density: float | None, noise: float | None) -> dict:
    from pyproj import Transformer
    conn = db.get()
    ps = db.rows(conn.execute("SELECT id, code, lat, lon, measurement FROM potholes WHERE survey_id=? AND review_state != 'dismissed'",
                              (s["id"],)).fetchall())
    for p in ps:  # automatic links are recomputed; manual links are kept
        if not (p["measurement"] or {}).get("link") == "manual":
            _apply(p["id"], None)
    base = {"candidates": len(candidates), "detections": len(ps), "density_per_m2": density, "noise_mm": noise}
    gps = [p for p in ps if p["lat"] is not None]
    if not gps:
        return {**base, "aligned": False, "reason": "no_gps",
                "message": "This survey has no GPS track, so video detections cannot be placed in the scan automatically. Link them by hand, or add a track."}
    if not candidates:
        return {**base, "aligned": False, "reason": "no_depressions", "message": "No depressions deeper than 12 mm were found in the scan."}
    tr = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
    P = np.array([tr.transform(p["lon"], p["lat"]) for p in gps])
    C = np.array([[c["x"], c["y"]] for c in candidates])
    d0 = np.min(np.hypot(P[:, None, 0] - C[None, :, 0], P[:, None, 1] - C[None, :, 1]), axis=1)
    if np.min(d0) > 50:
        return {**base, "aligned": False, "reason": "no_overlap", "nearest_m": round(float(np.min(d0)), 1),
                "message": f"The scan does not overlap the survey route: the nearest depression is {np.min(d0):.0f} m from any detection. Check the scan's coordinate system."}
    shift = np.zeros(2)
    for radius in (15.0, 8.0, GATE_M):
        Q = P + shift
        D = np.hypot(Q[:, None, 0] - C[None, :, 0], Q[:, None, 1] - C[None, :, 1])
        j = np.argmin(D, axis=1)
        ok = D[np.arange(len(Q)), j] < radius
        if ok.sum() >= 2:
            shift = shift + np.median(C[j[ok]] - Q[ok], axis=0)
    Q = P + shift
    D = np.hypot(Q[:, None, 0] - C[None, :, 0], Q[:, None, 1] - C[None, :, 1])
    cost = np.where(D < GATE_M, D, 1e6)
    r, k = linear_sum_assignment(cost)
    pairs = [(i, j) for i, j in zip(r, k) if cost[i, j] < 1e6]
    manual = {p["id"] for p in ps if (p["measurement"] or {}).get("link") == "manual"}
    for i, j in pairs:
        if gps[i]["id"] in manual:
            continue
        _apply(gps[i]["id"], _measurement(candidates[j], density, noise, "auto", float(D[i, j])))
    resid = [float(D[i, j]) for i, j in pairs]
    return {**base, "aligned": bool(pairs), "reason": "ok" if pairs else "no_matches", "matched": len(pairs),
            "shift_m": [round(float(shift[0]), 2), round(float(shift[1]), 2)],
            "median_residual_m": round(float(np.median(resid)), 2) if resid else None,
            "unmatched_detections": len(gps) - len(pairs), "lidar_only": len(candidates) - len(pairs),
            "message": f"Matched {len(pairs)} of {len(gps)} located detections after a {np.hypot(*shift):.1f} m shift." if pairs else
                       "No detection was within 6 m of a scan depression after alignment."}


def manual_link(p: dict, candidate_id: str | None) -> None:
    conn = db.get()
    if candidate_id is None:
        _apply(p["id"], None)
        return
    row = db.row(conn.execute("SELECT data FROM lidar_candidates WHERE id=? AND survey_id=?", (candidate_id, p["survey_id"])).fetchone())
    if not row:
        raise LookupError("That scan depression does not belong to this survey.")
    a = db.row(conn.execute("SELECT meta FROM assets WHERE survey_id=? AND kind='lidar' ORDER BY created_at DESC LIMIT 1", (p["survey_id"],)).fetchone())
    meta = (a or {}).get("meta") or {}
    _apply(p["id"], _measurement(row["data"], meta.get("density_per_m2"), meta.get("noise_mm"), "manual", None))
