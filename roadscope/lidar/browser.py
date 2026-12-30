"""Runs the point-cloud work inside the visitor's browser (Pyodide). web/lib/engine/lidar.worker.ts calls these functions and
hands over raw point records, already unpacked if the file was LAZ. Values cross as JSON; nothing here touches the network."""
from __future__ import annotations

import io
import json
import shutil
import uuid
from pathlib import Path

import laspy
import numpy as np

from . import core

TD = Path("/tiles")
_s: dict = {}
_bytes = lambda b: b.to_py() if hasattr(b, "to_py") else b  # a JavaScript buffer, or plain bytes in tests


def start(head, epsg: int | None) -> str:
    """The part of the file before its points -> what it is, or why it cannot be used."""
    try:
        h = laspy.LasHeader.read_from(io.BytesIO(bytes(_bytes(head))))
    except Exception as e:
        return json.dumps({"error": f"This is not a readable LAS/LAZ file ({e})."})
    out = {"las_version": f"{h.version.major}.{h.version.minor}", "point_count": int(h.point_count), "point_format": int(h.point_format.id)}
    try:
        crs = core.find_crs(h, epsg)
    except core.BadScan as e:
        return json.dumps({**out, "error": str(e)})
    if crs is None:
        return json.dumps({**out, "needs_crs": True})
    shutil.rmtree(TD, ignore_errors=True)
    _s.update(h=h, crs=crs, tiler=core.Tiler(TD, h.mins, h.maxs))
    return json.dumps({**out, "crs": core.crs_name(crs), "epsg": crs.to_epsg(), "wkt": crs.to_wkt(), "size": h.point_format.size})


def add(raw) -> None:
    h = _s["h"]
    rec = np.frombuffer(_bytes(raw), dtype=h.point_format.dtype())
    _s["tiler"].add(laspy.ScaleAwarePointRecord(rec, h.point_format, h.scales, h.offsets))


def measure(tick) -> str:
    t = _s["tiler"]
    info = t.close()
    tick("Checking point quality", 0)
    density, noise = core.quality(TD, t.done)
    found = core.depressions(TD, lambda: uuid.uuid4().hex[:12], tick)
    for c in found:  # ready to use when a person links a pothole to it by hand
        c["linked"] = core.graded(core.measurement(c, density, noise, "manual", None))
    return json.dumps({"origin": info["origin"], "bounds": info["bounds"], "density_per_m2": round(density), "noise_mm": None if noise is None else round(noise, 1),
                       "candidates": found, "rest": core.resting_view(TD, found), "tiles": [p.stem for p in core.tiles_of(TD)]})


def tile(name: str) -> bytes:
    """One tile as little-endian float32 [x, y, z, class] rows; removed from here once handed over."""
    p = TD / f"{name}.npy"
    b = np.load(p).astype("<f4").tobytes()
    p.unlink()
    return b


def match(potholes: str, wkt: str, candidates: str, density: float | None, noise: float | None) -> str:
    from pyproj import CRS
    updates, summary = core.match(json.loads(potholes), CRS.from_wkt(wkt), json.loads(candidates), density, noise)
    return json.dumps({"updates": updates, "alignment": summary})
