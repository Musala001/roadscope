"""Stores the pairing of video detections and scan depressions. The method is in core.match."""
from __future__ import annotations

from .. import db
from . import core


def _apply(pothole_id: str, v: dict) -> None:
    db.get().execute("UPDATE potholes SET measurement=?, severity=?, severity_basis=? WHERE id=?",
                     (db.j(v["measurement"]) if v["measurement"] else None, v["severity"], v["severity_basis"], pothole_id))


def _asset(survey_id: str) -> dict | None:
    return db.row(db.get().execute("SELECT id, meta FROM assets WHERE survey_id=? AND kind='lidar' ORDER BY created_at DESC LIMIT 1", (survey_id,)).fetchone())


def align_survey(s: dict, crs, candidates: list[dict], density: float | None, noise: float | None) -> dict:
    ps = db.rows(db.get().execute("SELECT id, code, lat, lon, measurement FROM potholes WHERE survey_id=? AND review_state != 'dismissed'",
                                  (s["id"],)).fetchall())
    updates, result = core.match(ps, crs, candidates, density, noise)
    for pid, v in updates.items():
        _apply(pid, v)
    return result


def realign(survey_id: str) -> None:
    """After a new GPS track or a new count of the video: pair again with the scan this survey already has."""
    from pyproj import CRS
    a = _asset(survey_id)
    meta = (a or {}).get("meta") or {}
    if meta.get("status") != "ready" or not (meta.get("wkt") or meta.get("epsg")):
        return
    crs = CRS.from_wkt(meta["wkt"]) if meta.get("wkt") else CRS.from_epsg(meta["epsg"])
    cands = [r["data"] for r in db.rows(db.get().execute("SELECT data FROM lidar_candidates WHERE survey_id=?", (survey_id,)).fetchall())]
    meta["alignment"] = align_survey({"id": survey_id}, crs, cands, meta.get("density_per_m2"), meta.get("noise_mm"))
    meta["aligned"] = meta["alignment"]["aligned"]
    db.get().execute("UPDATE assets SET meta=? WHERE id=?", (db.j(meta), a["id"]))


def manual_link(p: dict, candidate_id: str | None) -> None:
    if candidate_id is None:
        _apply(p["id"], core.graded(None))
        return
    row = db.row(db.get().execute("SELECT data FROM lidar_candidates WHERE id=? AND survey_id=?", (candidate_id, p["survey_id"])).fetchone())
    if not row:
        raise LookupError("That scan depression does not belong to this survey.")
    meta = (_asset(p["survey_id"]) or {}).get("meta") or {}
    _apply(p["id"], core.graded(core.measurement(row["data"], meta.get("density_per_m2"), meta.get("noise_mm"), "manual", None)))
