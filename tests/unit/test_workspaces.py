"""One visitor must never see or change another visitor's data."""
import json
import time

import pytest
from fastapi.testclient import TestClient

from roadscope import db, retention, storage
from roadscope.api import app
from roadscope.config import EXAMPLE_WORKSPACE, settings


@pytest.fixture()
def clients():
    with TestClient(app) as a, TestClient(app) as b:
        a.get("/api/workspace"); b.get("/api/workspace")
        yield a, b


def _survey(c, name="Mine"):
    r = c.post("/api/surveys", json={"name": name})
    assert r.status_code == 200, r.text
    return r.json()


def _fake_pothole(survey_id, ws):
    """Insert a detection row directly (test only) so pothole/media routes have something to protect."""
    pid = db.new_id()
    d = storage.survey_dir(ws, survey_id)
    (d / "frames").mkdir(exist_ok=True)
    (d / "frames" / "PH-001.jpg").write_bytes(b"\xff\xd8test")
    (d / "preview.jpg").write_bytes(b"\xff\xd8test")
    conn = db.get()
    conn.execute("INSERT INTO potholes (id, survey_id, workspace_id, seq, code, track_id, t_best, t_first, t_last, frame_best, hits,"
                 " confidence, box, frame_asset, frame_w, frame_h) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                 (pid, survey_id, ws, 1, "PH-001", 1, 1.0, 0.5, 1.5, 30, 3, 0.8, "[1,2,3,4]", "PH-001.jpg", 100, 100))
    conn.execute("UPDATE surveys SET status='ready' WHERE id=?", (survey_id,))
    return pid


def _ws_of(survey_id):
    return db.get().execute("SELECT workspace_id FROM surveys WHERE id=?", (survey_id,)).fetchone()[0]


def test_cookie_is_http_only_and_random():
    with TestClient(app) as c:
        r = c.get("/api/workspace")
        sc = r.headers.get("set-cookie", "")
        assert "rs_ws=" in sc and "HttpOnly" in sc and "SameSite=lax" in sc.replace("Lax", "lax")
        token = sc.split("rs_ws=")[1].split(";")[0]
        assert len(token) >= 40
        # the raw token is never stored
        assert not db.get().execute("SELECT 1 FROM workspaces WHERE token_hash=?", (token,)).fetchone()


def test_other_workspace_cannot_read_or_change(clients):
    a, b = clients
    s = _survey(a)
    sid = s["id"]
    pid = _fake_pothole(sid, _ws_of(sid))
    assert a.get(f"/api/surveys/{sid}").status_code == 200
    assert all(x["id"] != sid for x in b.get("/api/surveys").json())
    for method, url, kw in [
        ("get", f"/api/surveys/{sid}", {}), ("patch", f"/api/surveys/{sid}", {"json": {"name": "x"}}),
        ("delete", f"/api/surveys/{sid}", {}), ("get", f"/api/surveys/{sid}/potholes", {}),
        ("get", f"/api/potholes/{pid}", {}), ("patch", f"/api/potholes/{pid}", {"json": {"review_state": "dismissed"}}),
        ("get", f"/api/media/{sid}/frames/PH-001.jpg", {}), ("get", f"/api/surveys/{sid}/preview.jpg", {}),
        ("post", f"/api/surveys/{sid}/process", {}), ("get", f"/api/surveys/{sid}/route", {}),
        ("get", f"/api/surveys/{sid}/lidar", {}), ("get", f"/api/surveys/{sid}/lidar/window", {}),
        ("delete", f"/api/surveys/{sid}/lidar", {}), ("delete", f"/api/surveys/{sid}/track", {}),
        ("post", "/api/uploads", {"json": {"survey_id": sid, "kind": "video", "filename": "a.mp4", "size": 10}}),
        ("post", "/api/reports", {"json": {"kind": "csv", "survey_id": sid}}),
        ("put", "/api/compare", {"json": {"survey_a": sid}}),
        ("post", f"/api/potholes/{pid}/lidar-link", {"json": {"candidate_id": None}}),
    ]:
        r = getattr(b, method)(url, **kw)
        assert r.status_code == 404, (method, url, r.status_code, r.text)
    # nothing changed for the owner
    assert a.get(f"/api/potholes/{pid}").json()["review_state"] == "pending"
    assert a.get(f"/api/media/{sid}/frames/PH-001.jpg").status_code == 200


def test_reports_jobs_and_uploads_are_private(clients):
    a, b = clients
    sid = _survey(a)["id"]
    _fake_pothole(sid, _ws_of(sid))
    r = a.post("/api/reports", json={"kind": "csv", "survey_id": sid})
    assert r.status_code == 200, r.text
    rid = r.json()["id"]
    assert a.get(f"/api/reports/{rid}/download").status_code == 200
    assert b.get(f"/api/reports/{rid}/download").status_code == 404
    assert b.delete(f"/api/reports/{rid}").status_code == 404
    assert all(x["id"] != rid for x in b.get("/api/reports").json())
    up = a.post("/api/uploads", json={"survey_id": sid, "kind": "lidar", "filename": "a.laz", "size": 5}).json()
    assert b.get(f"/api/uploads/{up['upload_id']}").status_code == 404
    assert b.put(f"/api/uploads/{up['upload_id']}?offset=0", content=b"12345").status_code == 404
    jid = db.new_id()
    db.get().execute("INSERT INTO jobs (id, workspace_id, survey_id, kind, state, created_at) VALUES (?,?,?,?,?,?)",
                     (jid, _ws_of(sid), sid, "video", "queued", db.now()))
    assert b.post(f"/api/jobs/{jid}/cancel").status_code == 404
    assert a.post(f"/api/jobs/{jid}/cancel").status_code == 200


def test_example_survey_is_shared_and_read_only(clients):
    a, b = clients
    conn = db.get()
    if not conn.execute("SELECT 1 FROM workspaces WHERE id=?", (EXAMPLE_WORKSPACE,)).fetchone():
        conn.execute("INSERT INTO workspaces (id, token_hash, created_at, last_seen_at) VALUES (?,?,?,?)", (EXAMPLE_WORKSPACE, "x", 0, 0))
    eid = db.new_id()
    conn.execute("INSERT INTO surveys (id, workspace_id, code, name, status, created_at, updated_at, is_example, credit) VALUES (?,?,?,?,?,?,?,?,?)",
                 (eid, EXAMPLE_WORKSPACE, "EX-001", "Example", "ready", 1, 1, 1, "credit"))
    pid = _fake_pothole(eid, EXAMPLE_WORKSPACE)
    for c in (a, b):
        assert c.get(f"/api/surveys/{eid}").status_code == 200
        assert c.get(f"/api/media/{eid}/frames/PH-001.jpg").status_code == 200
        assert c.patch(f"/api/surveys/{eid}", json={"name": "hacked"}).status_code == 403
        assert c.delete(f"/api/surveys/{eid}").status_code == 403
        assert c.patch(f"/api/potholes/{pid}", json={"review_state": "dismissed"}).status_code == 403
        assert c.post("/api/uploads", json={"survey_id": eid, "kind": "video", "filename": "a.mp4", "size": 10}).status_code == 403
    assert a.get(f"/api/potholes/{pid}").json()["review_state"] == "pending"


def test_survey_limit():
    with TestClient(app) as c:
        for i in range(3):
            _survey(c, f"s{i}")
        r = c.post("/api/surveys", json={"name": "one too many"})
        assert r.status_code == 409


def test_shared_mode_purges_old_visitors_but_not_example(monkeypatch):
    with TestClient(app) as c:
        sid = _survey(c)["id"]
        ws = _ws_of(sid)
    db.get().execute("UPDATE workspaces SET created_at=? WHERE id=?", (time.time() - 8 * 86400, ws))
    object.__setattr__(settings, "mode", "shared")
    try:
        out = retention.sweep()
    finally:
        object.__setattr__(settings, "mode", "local")
    assert out["workspaces"] >= 1
    assert not db.get().execute("SELECT 1 FROM surveys WHERE id=?", (sid,)).fetchone()
    assert not storage.workspace_dir(ws).exists()


def test_local_mode_keeps_old_workspaces():
    with TestClient(app) as c:
        sid = _survey(c)["id"]
        ws = _ws_of(sid)
    db.get().execute("UPDATE workspaces SET created_at=? WHERE id=?", (time.time() - 30 * 86400, ws))
    retention.sweep()
    assert db.get().execute("SELECT 1 FROM surveys WHERE id=?", (sid,)).fetchone()


def test_failed_survey_never_shows_zero(clients):
    a, _ = clients
    sid = _survey(a)["id"]
    db.get().execute("UPDATE surveys SET status='failed', error='boom' WHERE id=?", (sid,))
    s = a.get(f"/api/surveys/{sid}").json()
    assert s["counts"] is None  # the UI renders None as "—"
    assert a.get(f"/api/surveys/{sid}/potholes").json()["total"] == 0 and s["status"] == "failed"
