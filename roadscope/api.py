"""RoadScope HTTP API (FastAPI). Run: uvicorn roadscope.api:app --host 127.0.0.1 --port 8000

Access model: no accounts. Each browser gets a private workspace from a random, HTTP-only cookie.
Every route that touches a survey, pothole, frame, report or point cloud checks that the object
belongs to the caller's workspace. The Example survey is the only shared object, and it is read-only.
"""
from __future__ import annotations

import contextlib
import csv
import hashlib
import io
import json
import re
import secrets
import time
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from . import db, locations, retention, storage
from .config import EXAMPLE_WORKSPACE, settings
from .ml.detector import model_info
from .severity import GRADES

COOKIE = "rs_ws"


@contextlib.asynccontextmanager
async def _lifespan(_app):
    db.init()
    yield


app = FastAPI(title="RoadScope API", docs_url=None, redoc_url=None, openapi_url=None, lifespan=_lifespan)


# ---------------------------------------------------------------- workspace

def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@app.middleware("http")
async def workspace_cookie(request: Request, call_next):
    token = request.cookies.get(COOKIE)
    ws = None
    conn = db.get()
    if token and re.fullmatch(r"[A-Za-z0-9_\-]{40,64}", token):
        r = conn.execute("SELECT id FROM workspaces WHERE token_hash=?", (_hash(token),)).fetchone()
        if r:
            ws = r["id"]
            conn.execute("UPDATE workspaces SET last_seen_at=? WHERE id=?", (db.now(), ws))
    new_token = None
    if ws is None:
        new_token = secrets.token_urlsafe(32)
        ws = "w" + secrets.token_hex(12)
        conn.execute("INSERT INTO workspaces (id, token_hash, created_at, last_seen_at) VALUES (?,?,?,?)",
                     (ws, _hash(new_token), db.now(), db.now()))
    request.state.ws = ws
    response = await call_next(request)
    if new_token:
        response.set_cookie(COOKIE, new_token, max_age=400 * 86400, httponly=True, samesite="lax",
                            secure=settings.cookie_secure, path="/")
    response.headers["Cache-Control"] = response.headers.get("Cache-Control", "no-store")
    return response


def ws_of(request: Request) -> str:
    return request.state.ws


def get_survey(ws: str, survey_id: str, write: bool = False) -> dict:
    s = db.row(db.get().execute("SELECT * FROM surveys WHERE id=?", (survey_id,)).fetchone())
    if s is None:
        raise HTTPException(404, "Survey not found.")
    if s["workspace_id"] == ws:
        return s
    if s["is_example"]:
        if write:
            raise HTTPException(403, "The Example survey is read-only.")
        return s
    raise HTTPException(404, "Survey not found.")  # same answer as a missing survey: no probing


def get_pothole(ws: str, pothole_id: str, write: bool = False) -> dict:
    p = db.row(db.get().execute("SELECT * FROM potholes WHERE id=?", (pothole_id,)).fetchone())
    if p is None:
        raise HTTPException(404, "Pothole not found.")
    get_survey(ws, p["survey_id"], write)
    return p


# ---------------------------------------------------------------- serialisers

def latest_job(survey_id: str, kinds=("video", "retrack")) -> dict | None:
    q = f"SELECT * FROM jobs WHERE survey_id=? AND kind IN ({','.join('?' * len(kinds))}) ORDER BY created_at DESC LIMIT 1"
    return db.row(db.get().execute(q, (survey_id, *kinds)).fetchone())


def job_out(j: dict | None) -> dict | None:
    if not j:
        return None
    info = j.get("info") or {}
    return {"id": j["id"], "kind": j["kind"], "state": j["state"], "stage": j["stage"], "progress": j["progress"],
            "error": j["error"], "created_at": j["created_at"], "started_at": j["started_at"], "finished_at": j["finished_at"],
            "feed": info.get("feed", [])[:20], "timings": info.get("timings"), "sampled": info.get("sampled"),
            "fps_processing": info.get("fps_processing")}


def survey_out(s: dict, detail: bool = False) -> dict:
    conn = db.get()
    counts = None
    if s["status"] == "ready":
        rs = conn.execute("SELECT severity, reviewer_severity, review_state FROM potholes WHERE survey_id=?", (s["id"],)).fetchall()
        live = [r for r in rs if r["review_state"] != "dismissed"]
        sev = lambda r: r["reviewer_severity"] or r["severity"]
        counts = {"potholes": len(live), "dismissed": len(rs) - len(live),
                  "reviewed": sum(1 for r in live if r["review_state"] == "reviewed"),
                  **{g: sum(1 for r in live if sev(r) == g) for g in GRADES}}
    lidar = db.row(conn.execute("SELECT * FROM assets WHERE survey_id=? AND kind='lidar' ORDER BY created_at DESC LIMIT 1",
                                (s["id"],)).fetchone())
    out = {k: s[k] for k in ("id", "code", "name", "road", "area", "direction", "lane", "survey_date", "start_station_km",
                             "status", "created_at", "updated_at", "original_policy", "original_expires_at",
                             "original_deleted_at", "location_source", "track_offset_s", "coverage_m", "analysed_s",
                             "unusable_s", "duration_s", "error", "credit", "model_id", "sensitivity")}
    out["is_example"] = bool(s["is_example"])
    out["counts"] = counts
    out["video"] = {k: (s["video_meta"] or {}).get(k) for k in ("width", "height", "fps", "duration_s")} if s["video_meta"] else None
    out["lidar"] = lidar_summary(lidar)
    try:
        mi = model_info(s["model_id"] or settings.detector)
        out["model"] = {"id": mi["id"], "label": mi["label"], "credit": mi["credit"]}
    except KeyError:
        out["model"] = None
    if detail:
        out["job"] = job_out(latest_job(s["id"]))
        out["has_preview"] = (storage.survey_dir(s["workspace_id"], s["id"]) / "preview.jpg").exists()
        track = db.row(conn.execute("SELECT meta FROM assets WHERE survey_id=? AND kind='track' LIMIT 1", (s["id"],)).fetchone())
        out["track"] = track["meta"] if track else None
        out["can_reprocess"] = not s["original_deleted_at"] and (storage.survey_dir(s["workspace_id"], s["id"]) / "original.enc").exists()
    return out


def lidar_summary(a: dict | None) -> dict | None:
    if not a:
        return None
    m = a["meta"] or {}
    return {"id": a["id"], "filename": m.get("filename"), "status": m.get("status"), "error": m.get("error"),
            "las_version": m.get("las_version"), "point_count": m.get("point_count"), "crs": m.get("crs"),
            "bounds": m.get("bounds"), "aligned": m.get("aligned"), "alignment": m.get("alignment"),
            "density_per_m2": m.get("density_per_m2"), "noise_mm": m.get("noise_mm")}


def pothole_out(p: dict) -> dict:
    keys = ("id", "survey_id", "seq", "code", "t_best", "t_first", "t_last", "hits", "confidence", "box", "outline",
            "outline_source", "frame_w", "frame_h", "lat", "lon", "loc_source", "loc_accuracy_m", "along_m", "severity",
            "severity_basis", "reviewer_severity", "review_state", "reviewed_at", "dismissed_at", "measurement",
            "others_in_frame")
    o = {k: p.get(k) for k in keys}
    o["frame_url"] = f"/api/media/{p['survey_id']}/frames/{p['frame_asset']}" if p.get("frame_asset") else None
    o["grade"] = p.get("reviewer_severity") or p.get("severity") or "ungraded"
    return o


# ---------------------------------------------------------------- basics

@app.get("/api/health")
def health():
    beat = settings.data_dir / "worker.heartbeat"
    online = False
    if beat.exists():
        try:
            online = time.time() - json.loads(beat.read_text())["at"] < 15
        except (ValueError, KeyError):
            online = False
    mi = model_info()
    return {"worker_online": online, "engine": "CPU · OpenVINO", "detector": {"id": mi["id"], "label": mi["label"]},
            "mode": settings.mode, "maps_configured": None}


@app.get("/api/workspace")
def workspace(ws: str = Depends(ws_of)):
    n = db.get().execute("SELECT COUNT(*) n FROM surveys WHERE workspace_id=?", (ws,)).fetchone()["n"]
    return {"surveys": n, "mode": settings.mode,
            "limits": {"max_video_mb": settings.max_video_mb, "max_video_minutes": settings.max_video_minutes,
                       "max_surveys": settings.max_surveys_per_workspace, "max_concurrent_jobs": settings.max_concurrent_jobs,
                       "max_lidar_mb": settings.max_lidar_mb},
            "retention_days": settings.retention_days_shared if settings.shared else None,
            "original_retention_days": settings.original_retention_days}


@app.get("/api/model")
def model():
    mi = model_info()
    ev = Path(__file__).resolve().parent.parent / "models" / "evaluations" / f"{mi['id']}.json"
    return {"id": mi["id"], "label": mi["label"], "description": mi["description"], "credit": mi["credit"],
            "source_url": mi["source_url"], "weights_licence": mi["weights_licence"], "data_licence": mi["data_licence"],
            "evaluation": json.loads(ev.read_text()) if ev.exists() else None}


# ---------------------------------------------------------------- surveys

class SurveyIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    road: str = Field("", max_length=120)
    area: str = Field("", max_length=120)
    direction: str = Field("", max_length=40)
    lane: str = Field("", max_length=40)
    survey_date: str = Field("", max_length=20)
    start_station_km: float | None = None
    original_policy: str = Field("30d", pattern="^(30d|delete|keep)$")


class SurveyPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    road: str | None = Field(None, max_length=120)
    area: str | None = Field(None, max_length=120)
    direction: str | None = Field(None, max_length=40)
    lane: str | None = Field(None, max_length=40)
    survey_date: str | None = Field(None, max_length=20)
    start_station_km: float | None = None
    clear_start_station: bool = False
    original_policy: str | None = Field(None, pattern="^(30d|delete|keep)$")
    track_offset_s: float | None = Field(None, ge=-86400, le=86400)
    sensitivity: float | None = Field(None, ge=0.1, le=0.9)


@app.get("/api/surveys")
def list_surveys(ws: str = Depends(ws_of)):
    rs = db.rows(db.get().execute(
        "SELECT * FROM surveys WHERE workspace_id=? OR is_example=1 ORDER BY is_example ASC, created_at DESC", (ws,)).fetchall())
    out = []
    for s in rs:
        o = survey_out(s)
        o["job"] = job_out(latest_job(s["id"]))
        out.append(o)
    return out


@app.post("/api/surveys")
def create_survey(body: SurveyIn, ws: str = Depends(ws_of)):
    conn = db.get()
    n = conn.execute("SELECT COUNT(*) n FROM surveys WHERE workspace_id=?", (ws,)).fetchone()["n"]
    if n >= settings.max_surveys_per_workspace:
        raise HTTPException(409, f"This workspace already has {n} surveys, the limit set for this installation. Delete one to add another.")
    # highest code so far + 1, so deleting a survey never makes two surveys share a code
    seq = conn.execute("SELECT COALESCE(MAX(CAST(SUBSTR(code, 4) AS INTEGER)), 0) n FROM surveys WHERE workspace_id=?", (ws,)).fetchone()["n"] + 1
    sid = db.new_id()
    t = db.now()
    conn.execute("INSERT INTO surveys (id, workspace_id, code, name, road, area, direction, lane, survey_date, start_station_km,"
                 " status, created_at, updated_at, original_policy, model_id, sensitivity) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                 (sid, ws, f"RS-{seq:03d}", body.name.strip(), body.road.strip(), body.area.strip(), body.direction.strip(),
                  body.lane.strip(), body.survey_date.strip(), body.start_station_km, "draft", t, t, body.original_policy,
                  settings.detector, model_info().get("default_sensitivity", 0.35)))
    return survey_out(get_survey(ws, sid), True)


@app.get("/api/surveys/{survey_id}")
def read_survey(survey_id: str, ws: str = Depends(ws_of)):
    return survey_out(get_survey(ws, survey_id), True)


@app.patch("/api/surveys/{survey_id}")
def patch_survey(survey_id: str, body: SurveyPatch, ws: str = Depends(ws_of)):
    s = get_survey(ws, survey_id, write=True)
    fields = body.model_dump(exclude_unset=True, exclude={"clear_start_station"})
    conn = db.get()
    if body.clear_start_station:
        fields["start_station_km"] = None
    if "original_policy" in fields:
        pol = fields["original_policy"]
        if pol != "keep" and s["original_deleted_at"] is None:
            fields["original_expires_at"] = s["created_at"] + settings.original_retention_days * 86400 if pol == "30d" else None
    sens = fields.pop("sensitivity", None)
    if fields:
        sets = ", ".join(f"{k}=?" for k in fields)
        conn.execute(f"UPDATE surveys SET {sets}, updated_at=? WHERE id=?", (*fields.values(), db.now(), survey_id))
    if "track_offset_s" in fields:
        locations.apply(survey_id)
    if fields.get("original_policy") == "delete" and s["status"] == "ready":
        retention.delete_original(s)
    if sens is not None and abs(sens - s["sensitivity"]) > 1e-6:
        if s["status"] != "ready":
            raise HTTPException(409, "Sensitivity can be changed once processing has finished.")
        if s["original_deleted_at"]:
            raise HTTPException(409, "The original video has been deleted, so potholes cannot be re-counted at a new sensitivity.")
        conn.execute("UPDATE surveys SET sensitivity=?, status='processing' WHERE id=?", (sens, survey_id))
        _queue(ws, survey_id, "retrack")
    return survey_out(get_survey(ws, survey_id), True)


@app.delete("/api/surveys/{survey_id}")
def delete_survey(survey_id: str, ws: str = Depends(ws_of)):
    s = get_survey(ws, survey_id, write=True)
    with db.tx() as c:
        c.execute("UPDATE jobs SET cancel_requested=1 WHERE survey_id=? AND state IN ('queued','running')", (survey_id,))
        for t in ("potholes", "assets", "lidar_candidates"):
            c.execute(f"DELETE FROM {t} WHERE survey_id=?", (survey_id,))
        c.execute("DELETE FROM jobs WHERE survey_id=? AND state NOT IN ('running')", (survey_id,))
        c.execute("DELETE FROM surveys WHERE id=?", (survey_id,))
    storage.remove_tree(storage.survey_dir(s["workspace_id"], survey_id))
    return {"deleted": survey_id}


def _queue(ws: str, survey_id: str, kind: str, info: dict | None = None) -> dict:
    conn = db.get()
    active = conn.execute("SELECT id FROM jobs WHERE survey_id=? AND kind=? AND state IN ('queued','running')", (survey_id, kind)).fetchone()
    if active:
        raise HTTPException(409, "This survey is already being processed.")
    jid = db.new_id()
    conn.execute("INSERT INTO jobs (id, workspace_id, survey_id, kind, state, created_at, info, stage) VALUES (?,?,?,?,?,?,?,?)",
                 (jid, ws, survey_id, kind, "queued", db.now(), db.j(info or {}), "Waiting for the processing engine"))
    return job_out(db.row(conn.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()))


@app.post("/api/surveys/{survey_id}/process")
def process(survey_id: str, ws: str = Depends(ws_of)):
    s = get_survey(ws, survey_id, write=True)
    if not (storage.survey_dir(ws, survey_id) / "original.enc").exists():
        raise HTTPException(409, "There is no stored video to process for this survey.")
    db.get().execute("UPDATE surveys SET status='queued', error=NULL, updated_at=? WHERE id=?", (db.now(), survey_id))
    return _queue(ws, s["id"], "video")


@app.post("/api/jobs/{job_id}/cancel")
def cancel(job_id: str, ws: str = Depends(ws_of)):
    j = db.row(db.get().execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone())
    if not j or j["workspace_id"] != ws:
        raise HTTPException(404, "Job not found.")
    conn = db.get()
    if j["state"] == "queued":
        conn.execute("UPDATE jobs SET state='cancelled', stage='Cancelled', finished_at=? WHERE id=?", (db.now(), job_id))
        conn.execute("UPDATE surveys SET status='cancelled' WHERE id=?", (j["survey_id"],))
    elif j["state"] == "running":
        conn.execute("UPDATE jobs SET cancel_requested=1, stage='Cancelling' WHERE id=?", (job_id,))
    return {"ok": True}


# ---------------------------------------------------------------- chunked, resumable uploads

class UploadIn(BaseModel):
    survey_id: str
    kind: str = Field(pattern="^(video|lidar)$")
    filename: str = Field(min_length=1, max_length=255)
    size: int = Field(gt=0)


VIDEO_EXT = {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".webm"}
LIDAR_EXT = {".las", ".laz"}


def _upload(ws: str, upload_id: str) -> dict:
    a = db.row(db.get().execute("SELECT * FROM assets WHERE id=? AND kind='upload'", (upload_id,)).fetchone())
    if not a or a["workspace_id"] != ws:
        raise HTTPException(404, "Upload not found.")
    return a


@app.post("/api/uploads")
def start_upload(body: UploadIn, ws: str = Depends(ws_of)):
    s = get_survey(ws, body.survey_id, write=True)
    ext = Path(body.filename).suffix.lower()
    if body.kind == "video":
        if ext not in VIDEO_EXT:
            raise HTTPException(415, "Videos must be MP4, MOV, M4V, MKV, AVI or WebM.")
        if body.size > settings.max_video_mb * 1024 * 1024:
            raise HTTPException(413, f"Videos can be up to {settings.max_video_mb} MB on this installation.")
        if s["status"] in ("processing", "queued"):
            raise HTTPException(409, "This survey is already being processed.")
    else:
        if ext not in LIDAR_EXT:
            raise HTTPException(415, "Point clouds must be LAS or LAZ files.")
        if body.size > settings.max_lidar_mb * 1024 * 1024:
            raise HTTPException(413, f"Point clouds can be up to {settings.max_lidar_mb} MB on this installation.")
        if s["status"] != "ready":
            raise HTTPException(409, "Add a point cloud after the video has been processed.")
    uid = db.new_id()
    part = storage.tmp_dir() / f"{uid}.part"
    part.write_bytes(b"")
    db.get().execute("INSERT INTO assets (id, workspace_id, survey_id, kind, path, size, meta, created_at) VALUES (?,?,?,?,?,?,?,?)",
                     (uid, ws, s["id"], "upload", str(part), 0, db.j(body.model_dump()), db.now()))
    return {"upload_id": uid, "received": 0, "chunk_size": 8 * 1024 * 1024}


@app.get("/api/uploads/{upload_id}")
def upload_status(upload_id: str, ws: str = Depends(ws_of)):
    a = _upload(ws, upload_id)
    return {"upload_id": upload_id, "received": Path(a["path"]).stat().st_size if Path(a["path"]).exists() else 0,
            "size": a["meta"]["size"]}


@app.put("/api/uploads/{upload_id}")
async def upload_chunk(upload_id: str, request: Request, ws: str = Depends(ws_of)):
    a = _upload(ws, upload_id)
    offset = int(request.query_params.get("offset", "-1"))
    p = Path(a["path"])
    have = p.stat().st_size
    if offset != have:
        return JSONResponse({"error": "offset mismatch", "received": have}, status_code=409)
    data = await request.body()
    if have + len(data) > a["meta"]["size"]:
        raise HTTPException(413, "More data than the declared file size.")
    with open(p, "ab") as f:
        f.write(data)
    return {"received": have + len(data)}


@app.post("/api/uploads/{upload_id}/complete")
def complete_upload(upload_id: str, ws: str = Depends(ws_of)):
    a = _upload(ws, upload_id)
    meta = a["meta"]
    p = Path(a["path"])
    if p.stat().st_size != meta["size"]:
        raise HTTPException(409, "The upload is incomplete.")
    s = get_survey(ws, meta["survey_id"], write=True)
    conn = db.get()
    sdir = storage.survey_dir(ws, s["id"])
    if meta["kind"] == "video":
        from .pipeline.video import probe
        try:
            vm = probe(p)
        except ValueError as e:
            p.unlink(missing_ok=True)
            conn.execute("DELETE FROM assets WHERE id=?", (upload_id,))
            raise HTTPException(422, str(e))
        if vm["duration_s"] > settings.max_video_minutes * 60:
            p.unlink(missing_ok=True)
            conn.execute("DELETE FROM assets WHERE id=?", (upload_id,))
            raise HTTPException(413, f"Videos can be up to {settings.max_video_minutes:g} minutes long on this installation.")
        storage.encrypt_file(p, sdir / "original.enc")
        p.unlink(missing_ok=True)
        conn.execute("DELETE FROM assets WHERE id=?", (upload_id,))
        storage.remove_tree(sdir / "candidates")
        (sdir / "detections.jsonl").unlink(missing_ok=True)
        expires = db.now() + settings.original_retention_days * 86400 if s["original_policy"] == "30d" else None
        conn.execute("UPDATE surveys SET video_meta=?, duration_s=?, original_expires_at=?, original_deleted_at=NULL,"
                     " status='queued', updated_at=? WHERE id=?",
                     (db.j({**vm, "filename": meta["filename"], "size": meta["size"]}), vm["duration_s"], expires, db.now(), s["id"]))
        conn.execute("DELETE FROM potholes WHERE survey_id=?", (s["id"],))
        job = _queue(ws, s["id"], "video")
        return {"survey": survey_out(get_survey(ws, s["id"]), True), "job": job}
    # lidar
    ldir = sdir / "lidar"
    ldir.mkdir(exist_ok=True)
    dst = ldir / ("source" + Path(meta["filename"]).suffix.lower())
    p.replace(dst)
    conn.execute("DELETE FROM assets WHERE survey_id=? AND kind='lidar'", (s["id"],))
    aid = db.new_id()
    conn.execute("INSERT INTO assets (id, workspace_id, survey_id, kind, path, size, meta, created_at) VALUES (?,?,?,?,?,?,?,?)",
                 (aid, ws, s["id"], "lidar", str(dst), meta["size"], db.j({"filename": meta["filename"], "status": "queued"}), db.now()))
    conn.execute("DELETE FROM assets WHERE id=?", (upload_id,))
    job = _queue(ws, s["id"], "lidar", {"asset_id": aid})
    return {"survey": survey_out(get_survey(ws, s["id"]), True), "job": job}


# ---------------------------------------------------------------- potholes & review

class PotholePatch(BaseModel):
    review_state: str | None = Field(None, pattern="^(pending|reviewed|dismissed)$")
    reviewer_severity: str | None = Field(None, pattern="^(high|moderate|low|ungraded|clear)$")


@app.get("/api/surveys/{survey_id}/potholes")
def list_potholes(survey_id: str, ws: str = Depends(ws_of), severity: str = "all", page: int = 1, per_page: int = 10,
                  include_dismissed: bool = False):
    s = get_survey(ws, survey_id)
    if s["status"] != "ready":
        return {"items": [], "total": 0, "page": 1, "pages": 0, "all_codes": []}
    rs = db.rows(db.get().execute("SELECT * FROM potholes WHERE survey_id=? ORDER BY seq", (survey_id,)).fetchall())
    items = [pothole_out(p) for p in rs]
    if severity == "dismissed":
        items = [p for p in items if p["review_state"] == "dismissed"]
    else:
        if not include_dismissed:
            items = [p for p in items if p["review_state"] != "dismissed"]
        if severity in GRADES:
            items = [p for p in items if p["grade"] == severity]
    per_page = max(1, min(per_page, 100))
    pages = max(1, -(-len(items) // per_page)) if items else 0
    page = max(1, min(page, max(1, pages)))
    return {"items": items[(page - 1) * per_page: page * per_page], "total": len(items), "page": page, "pages": pages,
            "all": [{"id": p["id"], "code": p["code"], "grade": p["grade"], "review_state": p["review_state"],
                     "lat": p["lat"], "lon": p["lon"], "t_best": p["t_best"]} for p in items]}


@app.get("/api/potholes/{pothole_id}")
def read_pothole(pothole_id: str, ws: str = Depends(ws_of)):
    return pothole_out(get_pothole(ws, pothole_id))


@app.patch("/api/potholes/{pothole_id}")
def patch_pothole(pothole_id: str, body: PotholePatch, ws: str = Depends(ws_of)):
    p = get_pothole(ws, pothole_id, write=True)
    conn = db.get()
    t = db.now()
    if body.review_state:
        if body.review_state == "reviewed":
            conn.execute("UPDATE potholes SET review_state='reviewed', reviewed_at=?, dismissed_at=NULL WHERE id=?", (t, p["id"]))
        elif body.review_state == "dismissed":
            conn.execute("UPDATE potholes SET review_state='dismissed', dismissed_at=? WHERE id=?", (t, p["id"]))
        else:
            conn.execute("UPDATE potholes SET review_state='pending', reviewed_at=NULL, dismissed_at=NULL WHERE id=?", (p["id"],))
    if body.reviewer_severity:
        v = None if body.reviewer_severity == "clear" else body.reviewer_severity
        conn.execute("UPDATE potholes SET reviewer_severity=? WHERE id=?", (v, p["id"]))
    return pothole_out(get_pothole(ws, pothole_id))


# ---------------------------------------------------------------- media (blurred only)

@app.get("/api/media/{survey_id}/frames/{name}")
def media_frame(survey_id: str, name: str, ws: str = Depends(ws_of)):
    s = get_survey(ws, survey_id)
    if not re.fullmatch(r"PH-\d{3,5}\.jpg", name):
        raise HTTPException(404, "Not found.")
    p = storage.survey_dir(s["workspace_id"], survey_id) / "frames" / name
    if not p.exists():
        raise HTTPException(404, "Not found.")
    return FileResponse(p, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=300"})


@app.get("/api/surveys/{survey_id}/preview.jpg")
def preview(survey_id: str, ws: str = Depends(ws_of)):
    s = get_survey(ws, survey_id)
    p = storage.survey_dir(s["workspace_id"], survey_id) / "preview.jpg"
    if not p.exists():
        raise HTTPException(404, "No preview yet.")
    return FileResponse(p, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------- location tracks

@app.post("/api/surveys/{survey_id}/track")
async def upload_track(survey_id: str, file: UploadFile = File(...), offset_s: float = Form(0), ws: str = Depends(ws_of)):
    s = get_survey(ws, survey_id, write=True)
    data = await file.read()
    if len(data) > 50 * 1024 * 1024:
        raise HTTPException(413, "Track files can be up to 50 MB.")
    db.get().execute("UPDATE surveys SET track_offset_s=? WHERE id=?", (offset_s, survey_id))
    try:
        locations.save_track(get_survey(ws, survey_id), file.filename or "track", data)
    except (ValueError, Exception) as e:  # parse errors are user errors
        raise HTTPException(422, f"Could not read this track: {e}")
    return survey_out(get_survey(ws, survey_id), True)


@app.delete("/api/surveys/{survey_id}/track")
def delete_track(survey_id: str, ws: str = Depends(ws_of)):
    get_survey(ws, survey_id, write=True)
    db.get().execute("DELETE FROM assets WHERE survey_id=? AND kind='track'", (survey_id,))
    locations.apply(survey_id)
    return survey_out(get_survey(ws, survey_id), True)


@app.get("/api/surveys/{survey_id}/route")
def route(survey_id: str, ws: str = Depends(ws_of)):
    s = get_survey(ws, survey_id)
    return {"coordinates": locations.route(s)}


# ---------------------------------------------------------------- compare

class CompareIn(BaseModel):
    survey_a: str | None = None
    survey_b: str | None = None
    rate: float | None = Field(None, ge=0, le=1e7)
    clear_rate: bool = False
    currency: str = Field("ZAR", pattern="^(ZAR|USD|EUR|GBP|BWP|NAD|KES|NGN)$")


@app.get("/api/compare")
def get_compare(ws: str = Depends(ws_of)):
    c = db.row(db.get().execute("SELECT * FROM comparisons WHERE workspace_id=?", (ws,)).fetchone())
    return c or {"survey_a": None, "survey_b": None, "rate": None, "currency": "ZAR"}


@app.get("/api/compare/metrics")
def compare_metrics(ws: str = Depends(ws_of)):
    from .compare import metrics
    cmp = get_compare(ws)
    out = {}
    for side in ("a", "b"):
        sid = cmp.get(f"survey_{side}")
        if sid:
            try:
                s = get_survey(ws, sid)
            except HTTPException:
                out[side] = None
                continue
            out[side] = {"survey": survey_out(s), "metrics": metrics(s), "route": locations.route(s),
                         "pins": [{"id": p["id"], "code": p["code"], "lat": p["lat"], "lon": p["lon"],
                                   "grade": p["reviewer_severity"] or p["severity"]}
                                  for p in db.rows(db.get().execute("SELECT * FROM potholes WHERE survey_id=? AND review_state!='dismissed'"
                                                                    " AND lat IS NOT NULL ORDER BY seq", (sid,)).fetchall())]}
        else:
            out[side] = None
    return {"config": cmp, **out}


@app.put("/api/compare")
def put_compare(body: CompareIn, ws: str = Depends(ws_of)):
    for sid in (body.survey_a, body.survey_b):
        if sid:
            get_survey(ws, sid)
    cur = get_compare(ws)
    rate = None if body.clear_rate else (body.rate if body.rate is not None else cur.get("rate"))
    db.get().execute("INSERT INTO comparisons (workspace_id, survey_a, survey_b, rate, currency, updated_at) VALUES (?,?,?,?,?,?)"
                     " ON CONFLICT(workspace_id) DO UPDATE SET survey_a=excluded.survey_a, survey_b=excluded.survey_b,"
                     " rate=excluded.rate, currency=excluded.currency, updated_at=excluded.updated_at",
                     (ws, body.survey_a, body.survey_b, rate, body.currency, db.now()))
    return get_compare(ws)


# ---------------------------------------------------------------- reports

class ReportIn(BaseModel):
    kind: str = Field(pattern="^(pdf|csv|compare_pdf)$")
    survey_id: str | None = None
    include_dismissed: bool = False


@app.get("/api/reports")
def list_reports(ws: str = Depends(ws_of)):
    return db.rows(db.get().execute("SELECT id, survey_id, kind, title, size, created_at FROM reports WHERE workspace_id=?"
                                    " ORDER BY created_at DESC", (ws,)).fetchall())


@app.post("/api/reports")
def create_report(body: ReportIn, ws: str = Depends(ws_of)):
    from . import reports
    if body.kind in ("pdf", "csv"):
        if not body.survey_id:
            raise HTTPException(422, "Choose a survey.")
        s = get_survey(ws, body.survey_id)
        if s["status"] != "ready":
            raise HTTPException(409, "Reports can be made once processing has finished successfully.")
        try:
            r = reports.survey_report(ws, s, body.kind, body.include_dismissed)
        except reports.ReportError as e:
            raise HTTPException(500, str(e))
    else:
        cmp = get_compare(ws)
        if not (cmp.get("survey_a") and cmp.get("survey_b")):
            raise HTTPException(409, "Choose two surveys to compare first.")
        try:
            r = reports.compare_report(ws, get_survey(ws, cmp["survey_a"]), get_survey(ws, cmp["survey_b"]), cmp)
        except reports.ReportError as e:
            raise HTTPException(500, str(e))
    return r


@app.get("/api/reports/{report_id}/download")
def download_report(report_id: str, ws: str = Depends(ws_of)):
    r = db.row(db.get().execute("SELECT * FROM reports WHERE id=?", (report_id,)).fetchone())
    if not r or r["workspace_id"] != ws:
        raise HTTPException(404, "Report not found.")
    p = Path(r["path"])
    if not p.exists():
        raise HTTPException(410, "This report file is no longer stored.")
    media = "application/pdf" if p.suffix == ".pdf" else "text/csv"
    return FileResponse(p, media_type=media, filename=p.name, headers={"Cache-Control": "private, no-store"})


@app.delete("/api/reports/{report_id}")
def delete_report(report_id: str, ws: str = Depends(ws_of)):
    r = db.row(db.get().execute("SELECT * FROM reports WHERE id=?", (report_id,)).fetchone())
    if not r or r["workspace_id"] != ws:
        raise HTTPException(404, "Report not found.")
    Path(r["path"]).unlink(missing_ok=True)
    db.get().execute("DELETE FROM reports WHERE id=?", (report_id,))
    return {"deleted": report_id}


# ---------------------------------------------------------------- LiDAR

@app.get("/api/surveys/{survey_id}/lidar")
def lidar_status(survey_id: str, ws: str = Depends(ws_of)):
    s = get_survey(ws, survey_id)
    a = db.row(db.get().execute("SELECT * FROM assets WHERE survey_id=? AND kind='lidar' ORDER BY created_at DESC LIMIT 1",
                                (survey_id,)).fetchone())
    cands = db.rows(db.get().execute("SELECT data FROM lidar_candidates WHERE survey_id=?", (survey_id,)).fetchall())
    return {"lidar": lidar_summary(a), "job": job_out(latest_job(survey_id, ("lidar",))),
            "candidates": [c["data"] for c in cands]}


@app.get("/api/surveys/{survey_id}/lidar/window")
def lidar_window(survey_id: str, ws: str = Depends(ws_of), pothole_id: str | None = None, candidate: str | None = None):
    from .lidar import tiles
    s = get_survey(ws, survey_id)
    try:
        data, header = tiles.window(s, pothole_id, candidate)
    except LookupError as e:
        raise HTTPException(404, str(e))
    return Response(content=data, media_type="application/octet-stream",
                    headers={"X-Window": json.dumps(header), "Access-Control-Expose-Headers": "X-Window", "Cache-Control": "private, max-age=60"})


class LinkIn(BaseModel):
    candidate_id: str | None = None  # None = unlink


@app.post("/api/potholes/{pothole_id}/lidar-link")
def lidar_link(pothole_id: str, body: LinkIn, ws: str = Depends(ws_of)):
    from .lidar import align
    p = get_pothole(ws, pothole_id, write=True)
    try:
        align.manual_link(p, body.candidate_id)
    except LookupError as e:
        raise HTTPException(404, str(e))
    return pothole_out(get_pothole(ws, pothole_id))


@app.post("/api/surveys/{survey_id}/lidar/crs")
def lidar_crs(survey_id: str, epsg: int = Form(...), ws: str = Depends(ws_of)):
    s = get_survey(ws, survey_id, write=True)
    a = db.row(db.get().execute("SELECT * FROM assets WHERE survey_id=? AND kind='lidar' ORDER BY created_at DESC LIMIT 1",
                                (survey_id,)).fetchone())
    if not a:
        raise HTTPException(404, "No point cloud for this survey.")
    meta = a["meta"] or {}
    meta.update(epsg_override=epsg, status="queued", error=None)
    db.get().execute("UPDATE assets SET meta=? WHERE id=?", (db.j(meta), a["id"]))
    return _queue(ws, s["id"], "lidar", {"asset_id": a["id"]})


@app.delete("/api/surveys/{survey_id}/lidar")
def lidar_delete(survey_id: str, ws: str = Depends(ws_of)):
    s = get_survey(ws, survey_id, write=True)
    conn = db.get()
    conn.execute("DELETE FROM assets WHERE survey_id=? AND kind='lidar'", (survey_id,))
    conn.execute("DELETE FROM lidar_candidates WHERE survey_id=?", (survey_id,))
    conn.execute("UPDATE potholes SET measurement=NULL, severity='ungraded',"
                 " severity_basis='No measured scale in this video, so size and severity are not measured' WHERE survey_id=?", (survey_id,))
    storage.remove_tree(storage.survey_dir(s["workspace_id"], survey_id) / "lidar")
    return {"deleted": True}


# ---------------------------------------------------------------- contact

class ContactIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=3, max_length=200, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    organisation: str = Field("", max_length=160)
    message: str = Field(min_length=10, max_length=5000)
    website: str = ""          # honeypot: humans never see or fill this
    elapsed_ms: int = 0        # time between form render and submit


def _rate_limited(key: str, limit: int, window_s: int) -> bool:
    with db.tx() as c:
        r = c.execute("SELECT * FROM rate_limits WHERE key=?", (key,)).fetchone()
        now = db.now()
        if not r or now - r["window_start"] > window_s:
            c.execute("INSERT OR REPLACE INTO rate_limits (key, window_start, count) VALUES (?,?,1)", (key, now))
            return False
        if r["count"] >= limit:
            return True
        c.execute("UPDATE rate_limits SET count=count+1 WHERE key=?", (key,))
        return False


@app.post("/api/contact")
def contact(body: ContactIn, request: Request, ws: str = Depends(ws_of)):
    from . import mailer
    if body.website or body.elapsed_ms < 2500:
        # Looks automated. Reply the same way as success would, without sending anything.
        return {"sent": True}
    ip = request.client.host if request.client else "unknown"
    if _rate_limited(f"contact:{ws}", 3, 3600) or _rate_limited(f"contact-ip:{ip}", 10, 3600):
        raise HTTPException(429, "Too many messages from this browser. Please try again in an hour.")
    if not settings.contact_configured:
        raise HTTPException(503, "Messages can't be sent yet: the contact inbox has not been set up on this installation.")
    try:
        mailer.send_contact(body.name, body.email, body.organisation, body.message)
    except Exception:
        raise HTTPException(502, "Your message could not be sent. Nothing was delivered; please try again later.")
    return {"sent": True}
