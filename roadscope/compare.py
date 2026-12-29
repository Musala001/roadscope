"""Numbers for the Compare page. A value is None whenever it was not measured."""
from __future__ import annotations

from . import db


def metrics(s: dict) -> dict:
    out = {"potholes": None, "length_km": None, "volume_l": None, "volume_per_km": None, "measured": 0, "total": 0,
           "with_gps": 0}
    if s["status"] != "ready":
        return out
    ps = db.rows(db.get().execute("SELECT measurement, lat FROM potholes WHERE survey_id=? AND review_state != 'dismissed'",
                                  (s["id"],)).fetchall())
    out["potholes"] = len(ps)
    out["total"] = len(ps)
    out["with_gps"] = sum(1 for p in ps if p["lat"] is not None)
    vols = [(p["measurement"] or {}).get("volume_l") for p in ps]
    out["measured"] = sum(1 for v in vols if v is not None)
    if s["coverage_m"]:
        out["length_km"] = s["coverage_m"] / 1000
    # Volume is only a total when every counted pothole has a measured volume.
    if ps and all(v is not None for v in vols):
        out["volume_l"] = float(sum(vols))
    elif not ps and s.get("lidar_complete"):
        out["volume_l"] = 0.0
    if out["volume_l"] is not None and out["length_km"]:
        out["volume_per_km"] = out["volume_l"] / out["length_km"]
    return out
