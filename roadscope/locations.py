"""Attach positions to potholes from the survey's uploaded track (if any). Never invents a coordinate."""
from __future__ import annotations

from pathlib import Path

from . import db, gps, storage

ACCURACY = {"gpx": None, "csv": None, "srt": None}  # unknown unless the file says so


def load_track(survey: dict) -> gps.TrackData | None:
    a = db.row(db.get().execute(
        "SELECT * FROM assets WHERE survey_id=? AND kind='track' ORDER BY created_at DESC LIMIT 1", (survey["id"],)
    ).fetchone())
    if not a:
        return None
    p = Path(a["path"])
    if not p.exists():
        return None
    return gps.parse(a["meta"].get("filename", p.name), p.read_bytes())


def apply(survey_id: str) -> None:
    conn = db.get()
    s = db.row(conn.execute("SELECT * FROM surveys WHERE id=?", (survey_id,)).fetchone())
    if not s:
        return
    track = load_track(s)
    with db.tx() as c:
        if track is None:
            c.execute("UPDATE potholes SET lat=NULL, lon=NULL, along_m=NULL, loc_source='none' WHERE survey_id=?", (survey_id,))
            c.execute("UPDATE surveys SET coverage_m=NULL, location_source='none' WHERE id=?", (survey_id,))
            return
        al = gps.Aligned(track, s["track_offset_s"] or 0.0)
        for p in db.rows(c.execute("SELECT id, t_best FROM potholes WHERE survey_id=?", (survey_id,)).fetchall()):
            pos = al.at(p["t_best"])
            if pos is None:
                c.execute("UPDATE potholes SET lat=NULL, lon=NULL, along_m=NULL, loc_source='outside_track' WHERE id=?", (p["id"],))
            else:
                c.execute("UPDATE potholes SET lat=?, lon=?, along_m=?, loc_source=? WHERE id=?",
                          (pos[0], pos[1], pos[2], track.source, p["id"]))
        cov = al.coverage_m(s["duration_s"] or 0) if s["duration_s"] else None
        c.execute("UPDATE surveys SET coverage_m=?, location_source=? WHERE id=?", (cov, track.source, survey_id))


def route(survey: dict) -> list[list[float]] | None:
    track = load_track(survey)
    if track is None:
        return None
    return gps.Aligned(track, survey["track_offset_s"] or 0.0).geojson_line(survey["duration_s"] or 1e12)


def save_track(survey: dict, filename: str, data: bytes) -> gps.TrackData:
    track = gps.parse(filename, data)  # validates before storing
    d = storage.survey_dir(survey["workspace_id"], survey["id"])
    suffix = Path(filename).suffix.lower()
    p = d / f"track{suffix}"
    p.write_bytes(data)
    with db.tx() as c:
        c.execute("DELETE FROM assets WHERE survey_id=? AND kind='track'", (survey["id"],))
        c.execute("INSERT INTO assets (id, workspace_id, survey_id, kind, path, size, meta, created_at) VALUES (?,?,?,?,?,?,?,?)",
                  (db.new_id(), survey["workspace_id"], survey["id"], "track", str(p), len(data),
                   db.j({"filename": filename, "points": len(track.points), "absolute": track.absolute, "source": track.source}), db.now()))
    apply(survey["id"])
    return track
