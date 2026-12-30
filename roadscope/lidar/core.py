"""The LiDAR work itself, without a database or a server: check the file, tile it, find and measure depressions, match them
to video detections. Used by the worker (job.py) and, unchanged, in the visitor's browser (browser.py)."""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment

from ..severity import measured as grade_measured
from . import surface

TILE_M = 10.0
MIN_DENSITY = 500     # points per m2 below which depth is not reported
MAX_NOISE_MM = 15.0   # point-cloud thickness above which depth is not reported
GATE_M = 6.0
HALF_X, HALF_Y = 4.0, 2.6  # half the size of the window the 3D viewer shows
NO_SCALE = "No measured scale in this video, so size and severity are not measured"


class BadScan(ValueError):
    """The scan cannot be used; the message says why."""


def find_crs(header, override: int | None):
    """The scan's coordinate system, or None when the file does not say. Raises BadScan if it cannot be measured in."""
    from pyproj import CRS
    if override:
        try:
            crs = CRS.from_epsg(int(override))
        except Exception as e:
            raise BadScan(f"EPSG:{override} is not a known coordinate system.") from e
    else:
        try:
            crs = header.parse_crs()
        except Exception:
            crs = None
    if crs is None:
        return None
    if not crs.is_projected:
        raise BadScan("This file is in geographic coordinates (degrees). Reproject it to a metric system such as UTM before uploading.")
    unit = crs.axis_info[0].unit_name if crs.axis_info else "metre"
    if unit not in ("metre", "meter", "m"):
        raise BadScan(f"Horizontal units are {unit}; RoadScope needs metres.")
    return crs


def crs_name(crs) -> str:
    return f"EPSG:{crs.to_epsg()}" if crs.to_epsg() else crs.name


class Tiler:
    """Sorts points into 10 m squares on disk, so large files never have to fit in memory."""

    def __init__(self, td: Path, mins, maxs):
        self.td, self.mins, self.maxs = Path(td), mins, maxs
        self.origin = tuple(float(np.floor(v)) for v in mins)
        self.td.mkdir(parents=True, exist_ok=True)
        self.buckets: dict[tuple[int, int], list[np.ndarray]] = {}
        self.done, self.waiting, self.has_ground = 0, 0, False

    def add(self, chunk) -> None:
        x = np.asarray(chunk.x, np.float64) - self.origin[0]
        y = np.asarray(chunk.y, np.float64) - self.origin[1]
        z = np.asarray(chunk.z, np.float64) - self.origin[2]
        cls = np.asarray(chunk.classification, np.float32) if "classification" in chunk.point_format.dimension_names else np.zeros(len(x), np.float32)
        self.has_ground = self.has_ground or bool((cls == 2).any())
        arr = np.column_stack([x, y, z, cls]).astype(np.float32)
        tx = np.floor(x / TILE_M).astype(np.int64)
        ty = np.floor(y / TILE_M).astype(np.int64)
        key = tx * 100_000 + ty
        order = np.argsort(key, kind="stable")
        ks = key[order]
        starts = np.flatnonzero(np.r_[True, ks[1:] != ks[:-1]])
        for st, en in zip(starts, np.r_[starts[1:], len(ks)]):
            kx, ky = int(tx[order[st]]), int(ty[order[st]])
            self.buckets.setdefault((kx, ky), []).append(arr[order[st:en]])
        self.done += len(x)
        self.waiting += len(x)
        if self.waiting > 6_000_000:
            self.flush()

    def flush(self) -> None:
        for (kx, ky), parts in self.buckets.items():
            p = self.td / f"{kx}_{ky}.npy"
            arr = np.concatenate(parts)
            if p.exists():
                arr = np.concatenate([np.load(p), arr])
            np.save(p, arr)
        self.buckets.clear()
        self.waiting = 0

    def close(self) -> dict:
        self.flush()
        info = {"origin": self.origin, "tile_m": TILE_M, "has_ground_class": self.has_ground,
                "bounds": [float(self.mins[0]), float(self.mins[1]), float(self.maxs[0]), float(self.maxs[1])]}
        (self.td / "index.json").write_text(json.dumps(info))
        return info


def tiles_of(td: Path) -> list[Path]:
    return sorted(Path(td).glob("*.npy"), key=lambda p: (-p.stat().st_size, p.name))


def load_points(td: Path, x0: float, y0: float, x1: float, y1: float) -> np.ndarray:
    """Points (float64 world coords) inside a box, read from the tiles that overlap it."""
    td = Path(td)
    ox, oy, oz = json.loads((td / "index.json").read_text())["origin"]
    out = []
    for tx in range(int(np.floor((x0 - ox) / TILE_M)), int(np.floor((x1 - ox) / TILE_M)) + 1):
        for ty in range(int(np.floor((y0 - oy) / TILE_M)), int(np.floor((y1 - oy) / TILE_M)) + 1):
            p = td / f"{tx}_{ty}.npy"
            if not p.exists():
                continue
            xyz = np.load(p)[:, :3].astype(np.float64) + (ox, oy, oz)
            m = (xyz[:, 0] >= x0) & (xyz[:, 0] <= x1) & (xyz[:, 1] >= y0) & (xyz[:, 1] <= y1)
            out.append(xyz[m])
    return np.concatenate(out) if out else np.zeros((0, 3))


def quality(td: Path, points: int) -> tuple[float, float | None]:
    """Points per occupied square metre, and noise ("thickness", mm) from local plane fits."""
    occupied, sample = 0, []
    for p in tiles_of(td):
        arr = np.load(p)
        occupied += len(np.unique(np.floor(arr[:, :2]).astype(np.int64), axis=0))
        if len(sample) < 3:
            sample.append(arr[:, :3].astype(np.float64))
    return points / max(occupied, 1), surface.noise_estimate(np.concatenate(sample)) if sample else None


def depressions(td: Path, new_id, tick=lambda stage, part: None) -> list[dict]:
    """Every depression in the scan itself, measured, independent of the video."""
    origin = json.loads((Path(td) / "index.json").read_text())["origin"]
    tiles, seeds = tiles_of(td), []
    for i, p in enumerate(tiles):  # classification codes differ between scanners, so all points are used; fits are robust to clutter
        arr = np.load(p)
        if len(arr) >= 500:
            seeds += surface.find_depressions(arr[:, :3].astype(np.float64) + origin)
        tick("Finding depressions in the scan", (i + 1) / len(tiles))
    found = []
    for i, (x, y, _) in enumerate(seeds):
        try:
            m = surface.measure(load_points(td, x - 2.5, y - 2.5, x + 2.5, y + 2.5), (x, y))
            found.append({"id": new_id(), "x": x, "y": y, "measure": m.as_dict()})
        except surface.MeasureError:
            pass
        tick("Measuring depressions", (i + 1) / len(seeds))
    kept: list[dict] = []  # two seeds in the same hole: the larger one stays
    for c in sorted(found, key=lambda c: -c["measure"]["volume_l"]):
        if all(np.hypot(c["x"] - k["x"], c["y"] - k["y"]) > max(0.3, c["measure"]["length_m"] / 2) for k in kept):
            kept.append(c)
    return kept


def measurement(c: dict, density: float | None, noise: float | None, link: str, dist: float | None) -> dict:
    m = c["measure"]
    problems = []
    if density is not None and density < MIN_DENSITY:
        problems.append(f"point density {density:.0f}/m² is below {MIN_DENSITY}/m²")
    if noise is not None and noise > MAX_NOISE_MM:
        problems.append(f"point noise {noise:.0f} mm is above {MAX_NOISE_MM:.0f} mm")
    out = {"source": "lidar", "candidate_id": c["id"], "link": link, "match_distance_m": None if dist is None else round(dist, 2),
           "points": m["points_inside"], "uncertainty_mm": m["uncertainty_mm"], "sigma_mm": m["sigma_mm"], "section": m["section"],
           "outline_world": m["outline"]}
    if problems:
        out.update(source_label="LiDAR scan too sparse or noisy to measure: " + "; ".join(problems), quality="insufficient",
                   length_m=None, width_m=None, area_m2=None, max_depth_mm=None, volume_l=None, diameter_mm=None, profile=None)
    else:
        out.update(source_label="Aligned LiDAR returns, measured against a fitted road surface", quality="ok",
                   length_m=m["length_m"], width_m=m["width_m"], area_m2=m["area_m2"], max_depth_mm=m["max_depth_mm"],
                   volume_l=m["volume_l"], diameter_mm=m["diameter_mm"], profile=m["profile"])
    return out


def graded(meas: dict | None) -> dict:
    """The three fields a pothole gets from its measurement."""
    if meas is None or meas.get("max_depth_mm") is None:
        return {"measurement": meas, "severity": "ungraded", "severity_basis": meas["source_label"] if meas else NO_SCALE}
    g, basis = grade_measured(meas["max_depth_mm"], meas["diameter_mm"])
    return {"measurement": meas, "severity": g, "severity_basis": basis}


def match(ps: list[dict], crs, candidates: list[dict], density: float | None, noise: float | None) -> tuple[dict[str, dict], dict]:
    """Pair detections with depressions. Returns the new fields per pothole id, and a summary.

    Phone/dashcam GPS is typically off by 3-10 m, more than a pothole's size, so GPS alone cannot place a pothole in the scan. We:
      1. transform each video detection's WGS 84 position into the scan's coordinate system,
      2. estimate one overall shift between the two (median of nearest-neighbour offsets, refined twice),
      3. pair detections with depressions by minimum total distance (Hungarian), within a gate,
      4. leave everything unpaired visible. A person can link or unlink pairs by hand; those pairs are kept.
    Without GPS, or when the scan does not overlap the survey, nothing is linked automatically.
    """
    from pyproj import Transformer
    ids = {c["id"] for c in candidates}
    manual = {p["id"] for p in ps if (p["measurement"] or {}).get("link") == "manual" and p["measurement"].get("candidate_id") in ids}
    taken = {p["measurement"]["candidate_id"] for p in ps if p["id"] in manual}
    updates = {p["id"]: graded(None) for p in ps if p["id"] not in manual}
    base = {"candidates": len(candidates), "detections": len(ps), "density_per_m2": density, "noise_mm": noise}
    gps = [p for p in ps if p["lat"] is not None]
    if not gps:
        return updates, {**base, "aligned": False, "reason": "no_gps",
                         "message": "This survey has no GPS track, so video detections cannot be placed in the scan automatically. Link them by hand, or add a track."}
    if not candidates:
        return updates, {**base, "aligned": False, "reason": "no_depressions", "message": "No depressions deeper than 12 mm were found in the scan."}
    tr = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
    P = np.array([tr.transform(p["lon"], p["lat"]) for p in gps])
    C = np.array([[c["x"], c["y"]] for c in candidates])
    near = float(np.min(np.hypot(P[:, None, 0] - C[None, :, 0], P[:, None, 1] - C[None, :, 1])))
    if not near <= 50:
        return updates, {**base, "aligned": False, "reason": "no_overlap", "nearest_m": round(near, 1) if np.isfinite(near) else None,
                         "message": (f"The scan does not overlap the survey route: the nearest depression is {near:.0f} m from any detection." if np.isfinite(near)
                                     else "The scan does not overlap the survey route.") + " Check the scan's coordinate system."}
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
    cost[[i for i, p in enumerate(gps) if p["id"] in manual], :] = 1e6  # pairs made by hand stay as they are
    cost[:, [k for k, c in enumerate(candidates) if c["id"] in taken]] = 1e6
    pairs = [(i, j) for i, j in zip(*linear_sum_assignment(cost)) if cost[i, j] < 1e6]
    for i, j in pairs:
        updates[gps[i]["id"]] = graded(measurement(candidates[j], density, noise, "auto", float(D[i, j])))
    resid = [float(D[i, j]) for i, j in pairs]
    n = len(pairs) + len(manual)
    return updates, {**base, "aligned": bool(n), "reason": "ok" if n else "no_matches", "matched": n,
                     "shift_m": [round(float(shift[0]), 2), round(float(shift[1]), 2)],
                     "median_residual_m": round(float(np.median(resid)), 2) if resid else None,
                     "unmatched_detections": len(ps) - n, "lidar_only": len(candidates) - n,
                     "message": f"Matched {n} of {len(ps)} detections after a {np.hypot(*shift):.1f} m shift." if n else
                                "No detection was within 6 m of a scan depression after alignment."}


def resting_view(td: Path, candidates: list[dict]) -> dict | None:
    """What the viewer shows when the chosen pothole is not in the scan: the largest depression, or the densest place."""
    if candidates:
        best = max(candidates, key=lambda c: c["measure"]["volume_l"])
        x, y = best["x"], best["y"]
    else:
        tiles = tiles_of(td)
        if not tiles:
            return None
        ox, oy, _ = json.loads((Path(td) / "index.json").read_text())["origin"]
        x, y = np.median(np.load(tiles[0])[:, :2].astype(np.float64), axis=0) + (ox, oy)
    pts = load_points(td, x - HALF_X, y - HALF_Y, x + HALF_X, y + HALF_Y)
    if not len(pts):
        return None
    coef, _ = surface.fit_surface(pts[:, 0] - x, pts[:, 1] - y, pts[:, 2])
    return {"x": float(x), "y": float(y), "surface": [float(c) for c in coef]}
