"""Pothole geometry from a point cloud, measured against a fitted road surface.

All inputs are metric coordinates (metres) in a local frame. Depth is positive downward, in mm.

Method:
  1. Robust quadratic surface fit (handles crossfall and camber) on all points in a search window.
  2. Depression = connected grid cells whose mean residual is below -max(8 mm, 3 sigma), grown from the seed.
  3. Refit the road surface on a ring of points 5-35 cm outside the depression only, so the hole
     does not drag the reference surface down.
  4. Depth of every point = surface - z. A depth raster (linear interpolation of point depths)
     gives volume (sum of depth x cell area), plan area, length/width (minimum-area rectangle)
     and the A-A' profile along the long axis through the deepest cell.
  5. Max depth is the 98th percentile of per-cell mean depths inside the outline (robust to single noisy points).
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np
from scipy import ndimage
from scipy.interpolate import griddata


def _design(x: np.ndarray, y: np.ndarray, order: int) -> np.ndarray:
    if order == 1:
        return np.column_stack([np.ones_like(x), x, y])
    return np.column_stack([np.ones_like(x), x, y, x * x, x * y, y * y])


def fit_surface(x, y, z, order: int = 2, iters: int = 6) -> tuple[np.ndarray, float]:
    """Iteratively reweighted least squares (Tukey biweight). Returns (coefficients, robust sigma in metres)."""
    if len(x) < 12:
        order = 1
    A = _design(x, y, order)
    w = np.ones(len(z))
    coef = np.linalg.lstsq(A, z, rcond=None)[0]
    for _ in range(iters):
        r = z - A @ coef
        s = 1.4826 * np.median(np.abs(r - np.median(r))) + 1e-6
        u = r / (4.685 * s)
        w = np.where(np.abs(u) < 1, (1 - u * u) ** 2, 0.0)
        if w.sum() < A.shape[1] * 2:
            break
        sw = np.sqrt(w)
        coef = np.linalg.lstsq(A * sw[:, None], z * sw, rcond=None)[0]
    r = z - A @ coef
    inl = w > 0
    sigma = float(np.std(r[inl])) if inl.sum() > 3 else float(np.std(r))
    return coef, sigma


def eval_surface(coef: np.ndarray, x, y) -> np.ndarray:
    order = 1 if len(coef) == 3 else 2
    return _design(np.asarray(x, float), np.asarray(y, float), order) @ coef


@dataclass
class Measured:
    length_m: float
    width_m: float
    area_m2: float
    max_depth_mm: float
    mean_depth_mm: float
    volume_l: float
    diameter_mm: float
    outline: list[list[float]]           # polygon in the input frame (metres)
    section: dict                         # {"a": [x, y], "b": [x, y]}
    profile: list[dict]                   # [{"d_m", "depth_mm"}]
    sigma_mm: float                       # road-surface residual (noise) around the pothole
    uncertainty_mm: float
    points_inside: int
    density_per_m2: float
    surface: list[float]                  # coefficients of the ring fit

    def as_dict(self) -> dict:
        return {k: getattr(self, k) for k in self.__dataclass_fields__}


class MeasureError(ValueError):
    pass


def measure(pts: np.ndarray, seed_xy: tuple[float, float], window_m: float = 3.0, cell_m: float | None = None,
            min_depth_mm: float = 8.0) -> Measured:
    """Measure the depression nearest to seed_xy. pts: (N, 3) metres."""
    if pts.shape[0] < 50:
        raise MeasureError("Too few points around this location.")
    sx, sy = seed_xy
    half = window_m / 2
    m = (np.abs(pts[:, 0] - sx) <= half) & (np.abs(pts[:, 1] - sy) <= half)
    P = pts[m]
    if P.shape[0] < 200:
        raise MeasureError("Too few points in the measuring window.")
    x, y, z = P[:, 0] - sx, P[:, 1] - sy, P[:, 2]
    density = P.shape[0] / (window_m * window_m)
    spacing = 1.0 / np.sqrt(max(density, 1e-6))
    cell = cell_m or float(np.clip(2.0 * spacing, 0.01, 0.06))

    coef0, sigma0 = fit_surface(x, y, z)
    r = z - eval_surface(coef0, x, y)  # negative = below surface
    thr = max(min_depth_mm / 1000.0, 3.0 * sigma0)

    n = int(np.ceil(window_m / cell))
    ix = np.clip(((x + half) / cell).astype(int), 0, n - 1)
    iy = np.clip(((y + half) / cell).astype(int), 0, n - 1)
    sums = np.zeros((n, n)); cnt = np.zeros((n, n))
    np.add.at(sums, (iy, ix), r)
    np.add.at(cnt, (iy, ix), 1)
    mean_r = np.where(cnt > 0, sums / np.maximum(cnt, 1), 0.0)
    # fill empty cells from neighbours so sparse spots don't split the hole
    if (cnt == 0).any():
        idx = ndimage.distance_transform_edt(cnt == 0, return_distances=False, return_indices=True)
        mean_r = mean_r[tuple(idx)]
    low = mean_r < -thr
    low = ndimage.binary_opening(low, iterations=1) if low.sum() > 9 else low
    lab, k = ndimage.label(low)
    if k == 0:
        raise MeasureError("No depression deeper than the measuring threshold here.")
    c0 = int(n / 2)
    if lab[c0, c0]:
        keep = lab[c0, c0]
    else:  # nearest component to the seed
        yy, xx = np.mgrid[0:n, 0:n]
        dist = np.where(lab > 0, np.hypot(xx - c0, yy - c0), np.inf)
        keep = lab.flat[int(np.argmin(dist))]
    # hysteresis: grow from the strict seed into cells still clearly below the surface (shallow rims)
    weak = mean_r < -max(0.002, 1.0 * sigma0)
    hole = ndimage.binary_propagation(lab == keep, mask=weak | (lab == keep))
    hole = ndimage.binary_fill_holes(hole)
    if hole.sum() * cell * cell < 0.004:
        raise MeasureError("The depression is smaller than 40 cm².")
    touches = hole[0, :].any() or hole[-1, :].any() or hole[:, 0].any() or hole[:, -1].any()
    if touches and window_m < 8:
        return measure(pts, seed_xy, window_m * 1.8, cell_m, min_depth_mm)

    # ring 5-35 cm outside the depression: the reference road surface
    dist_out = ndimage.distance_transform_edt(~hole) * cell
    ring_cells = (dist_out > 0.05) & (dist_out <= 0.35)
    in_ring = ring_cells[iy, ix]
    if in_ring.sum() < 30:
        raise MeasureError("Not enough road surface around the depression to fit a reference.")
    coef, sigma = fit_surface(x[in_ring], y[in_ring], z[in_ring])
    depth = eval_surface(coef, x, y) - z  # metres, positive down
    inside = hole[iy, ix]
    if inside.sum() < 10:
        raise MeasureError("Too few points inside the depression.")

    # depth raster over the hole: linear interpolation of point depths
    gy, gx = np.nonzero(hole)
    cx = (gx + 0.5) * cell - half
    cy = (gy + 0.5) * cell - half
    sel = dist_out[iy, ix] <= 0.1  # inside plus a thin rim for interpolation support
    di = griddata(np.column_stack([x[sel], y[sel]]), depth[sel], (cx, cy), method="linear")
    if np.isnan(di).any():
        dn = griddata(np.column_stack([x[sel], y[sel]]), depth[sel], (cx, cy), method="nearest")
        di = np.where(np.isnan(di), dn, di)
    di = np.clip(di, 0, None)
    volume_m3 = float(di.sum() * cell * cell)
    area = float(hole.sum() * cell * cell)
    # max depth: average point depths per grid cell first (noise shrinks by sqrt(points per cell)),
    # then take the 98th percentile of cell means, so one noisy return cannot set the maximum
    dsum = np.zeros((n, n)); dcnt = np.zeros((n, n))
    np.add.at(dsum, (iy[inside], ix[inside]), depth[inside]); np.add.at(dcnt, (iy[inside], ix[inside]), 1)
    cell_means = dsum[dcnt > 0] / dcnt[dcnt > 0]
    max_depth = float(np.percentile(cell_means, 98))
    mean_depth = float(volume_m3 / area) if area > 0 else 0.0

    # outline polygon and minimum-area rectangle
    mask8 = hole.astype(np.uint8)
    contours, _ = cv2.findContours(mask8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cnt_ = max(contours, key=cv2.contourArea)
    poly = [[float((p[0][0] + 0.5) * cell - half + sx), float((p[0][1] + 0.5) * cell - half + sy)] for p in cnt_]
    (rcx, rcy), (rw, rh), ang = cv2.minAreaRect(cnt_.astype(np.float32))
    length, width = max(rw, rh) * cell + cell, min(rw, rh) * cell + cell
    theta = np.deg2rad(ang if rw >= rh else ang + 90)
    ux, uy = np.cos(theta), np.sin(theta)

    # profile along the long axis through the deepest cell
    grid = np.full(hole.shape, np.nan)
    grid[gy, gx] = di
    dy0, dx0 = gy[np.argmax(di)], gx[np.argmax(di)]
    px0, py0 = (dx0 + 0.5) * cell - half, (dy0 + 0.5) * cell - half
    span = length / 2 + 2 * cell
    ts = np.arange(-span, span + 1e-9, max(cell / 2, 0.01))
    lx, ly = px0 + ts * ux, py0 + ts * uy
    gxi = np.clip(((lx + half) / cell - 0.5).round().astype(int), 0, n - 1)
    gyi = np.clip(((ly + half) / cell - 0.5).round().astype(int), 0, n - 1)
    vals = grid[gyi, gxi]
    ok = ~np.isnan(vals)
    if ok.sum() < 3:
        raise MeasureError("Could not trace a section across the depression.")
    first, last = np.argmax(ok), len(ok) - 1 - np.argmax(ok[::-1])
    ts, vals = ts[first:last + 1], np.nan_to_num(vals[first:last + 1])
    prof = [{"d_m": round(float(t - ts[0]), 3), "depth_mm": round(float(v) * 1000, 1)} for t, v in zip(ts, vals)]
    prof = [{"d_m": 0.0, "depth_mm": 0.0}] + [{"d_m": p["d_m"] + cell / 2, "depth_mm": p["depth_mm"]} for p in prof]
    prof.append({"d_m": round(prof[-1]["d_m"] + cell / 2, 3), "depth_mm": 0.0})
    a = [float(px0 + ts[0] * ux + sx), float(py0 + ts[0] * uy + sy)]
    b = [float(px0 + ts[-1] * ux + sx), float(py0 + ts[-1] * uy + sy)]

    sigma_mm = sigma * 1000
    n_ring = int(in_ring.sum())
    unc = float(np.sqrt(sigma_mm ** 2 * (1 + 1 / max(n_ring, 1)) + (sigma_mm ** 2) / max(int(inside.sum()), 1)))
    return Measured(
        length_m=round(float(length), 3), width_m=round(float(width), 3), area_m2=round(area, 4),
        max_depth_mm=round(max_depth * 1000, 1), mean_depth_mm=round(mean_depth * 1000, 1), volume_l=round(volume_m3 * 1000, 2),
        diameter_mm=round(float((length + width) / 2) * 1000, 0), outline=poly, section={"a": a, "b": b}, profile=prof,
        sigma_mm=round(sigma_mm, 2), uncertainty_mm=round(unc, 2), points_inside=int(inside.sum()),
        density_per_m2=round(float(density), 0), surface=[float(c) for c in coef],
    )


def find_depressions(pts: np.ndarray, cell: float = 0.05, window_m: float = 1.5, min_depth_mm: float = 12.0,
                     min_area_m2: float = 0.01) -> list[tuple[float, float, float]]:
    """Candidate depressions in a tile: (x, y, peak residual mm). Uses a median-filtered surface on a grid."""
    if pts.shape[0] < 500:
        return []
    x0, y0 = pts[:, 0].min(), pts[:, 1].min()
    nx = int((pts[:, 0].max() - x0) / cell) + 1
    ny = int((pts[:, 1].max() - y0) / cell) + 1
    if nx * ny > 6_000_000:
        raise MemoryError("tile too large")
    ix = ((pts[:, 0] - x0) / cell).astype(int)
    iy = ((pts[:, 1] - y0) / cell).astype(int)
    sums = np.zeros((ny, nx)); cnt = np.zeros((ny, nx))
    np.add.at(sums, (iy, ix), pts[:, 2]); np.add.at(cnt, (iy, ix), 1)
    have = cnt > 0
    zg = np.where(have, sums / np.maximum(cnt, 1), np.nan)
    if (~have).any():
        idx = ndimage.distance_transform_edt(~have, return_distances=False, return_indices=True)
        zg = zg[tuple(idx)]
    k = max(3, int(window_m / cell) | 1)
    surf = ndimage.median_filter(zg, size=k, mode="nearest")
    res = (zg - surf) * 1000
    res[~ndimage.binary_dilation(have, iterations=1)] = 0
    low = res < -min_depth_mm
    low = ndimage.binary_opening(low)
    lab, n = ndimage.label(low)
    out = []
    for i in range(1, n + 1):
        cells = lab == i
        if cells.sum() * cell * cell < min_area_m2:
            continue
        yy, xx = np.nonzero(cells)
        j = np.argmin(res[yy, xx])
        out.append((float(x0 + (xx[j] + 0.5) * cell), float(y0 + (yy[j] + 0.5) * cell), float(-res[yy, xx][j])))
    return out


def noise_estimate(pts: np.ndarray, cell: float = 1.0, max_cells: int = 400) -> float | None:
    """Median per-cell plane-fit residual std (mm) over 1 m cells: point-cloud 'thickness'."""
    if pts.shape[0] < 200:
        return None
    ix = np.floor(pts[:, 0] / cell).astype(np.int64)
    iy = np.floor(pts[:, 1] / cell).astype(np.int64)
    key = ix * 1_000_003 + iy
    order = np.argsort(key)
    key_s = key[order]
    starts = np.flatnonzero(np.r_[True, key_s[1:] != key_s[:-1]])
    ends = np.r_[starts[1:], len(key_s)]
    big = [(s, e) for s, e in zip(starts, ends) if e - s >= 30]
    rng = np.random.default_rng(0)
    if len(big) > max_cells:
        big = [big[i] for i in rng.choice(len(big), max_cells, replace=False)]
    vals = []
    for s, e in big:
        q = pts[order[s:e]]
        _, sg = fit_surface(q[:, 0] - q[:, 0].mean(), q[:, 1] - q[:, 1].mean(), q[:, 2], order=1, iters=3)
        vals.append(sg)
    return float(np.median(vals) * 1000) if vals else None
