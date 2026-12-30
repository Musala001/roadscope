"""End to end: a generated LAS (test only) is ingested, aligned to GPS-placed detections and measured."""
import math

import laspy
import numpy as np
import pytest
from fastapi.testclient import TestClient
from pyproj import CRS, Transformer

from roadscope import db, storage
from roadscope.api import app
from roadscope import worker

EPSG = 32735  # WGS 84 / UTM 35S (Gauteng)


def make_las(path, holes, crs_epsg=EPSG, write_crs=True, density=1500, seed=0):
    rng = np.random.default_rng(seed)
    x0, y0 = 620_000.0, 7_150_000.0
    w, h = 20.0, 7.0
    n = int(w * h * density)
    x = rng.uniform(0, w, n); y = rng.uniform(0, h, n)
    z = 1400 + 0.02 * (y - h / 2) - 0.004 * (y - h / 2) ** 2 + 0.001 * x + rng.normal(0, 0.002, n)
    for (hx, hy, depth, r) in holes:
        d = np.hypot(x - hx, y - hy)
        z -= np.where(d < r, depth, 0)
    hdr = laspy.LasHeader(point_format=3, version="1.4")
    hdr.scales = [0.001, 0.001, 0.001]
    hdr.offsets = [x0, y0, 1400]
    if write_crs:
        hdr.add_crs(CRS.from_epsg(crs_epsg))
    las = laspy.LasData(hdr)
    las.x, las.y, las.z = x + x0, y + y0, z
    las.classification = np.full(n, 2, np.uint8)
    las.write(path)
    return x0, y0


def latlon(x, y):
    t = Transformer.from_crs(EPSG, 4326, always_xy=True)
    lon, lat = t.transform(x, y)
    return lat, lon


def _setup_survey(c, holes_world, gps_error_m=(3.0, -2.0)):
    sid = c.post("/api/surveys", json={"name": "lidar e2e"}).json()["id"]
    ws = db.get().execute("SELECT workspace_id FROM surveys WHERE id=?", (sid,)).fetchone()[0]
    db.get().execute("UPDATE surveys SET status='ready', location_source='gpx' WHERE id=?", (sid,))
    ids = []
    for i, (wx, wy) in enumerate(holes_world, 1):
        lat, lon = latlon(wx + gps_error_m[0], wy + gps_error_m[1])  # phone GPS is a few metres off
        pid = db.new_id()
        db.get().execute("INSERT INTO potholes (id, survey_id, workspace_id, seq, code, track_id, t_best, t_first, t_last, frame_best,"
                         " hits, confidence, box, lat, lon, loc_source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                         (pid, sid, ws, i, f"PH-00{i}", i, i, i, i, 1, 3, 0.7, "[0,0,1,1]", lat, lon, "gpx"))
        ids.append(pid)
    return sid, ws, ids


def _run_lidar(c, sid, path):
    size = path.stat().st_size
    up = c.post("/api/uploads", json={"survey_id": sid, "kind": "lidar", "filename": path.name, "size": size}).json()
    data = path.read_bytes()
    assert c.put(f"/api/uploads/{up['upload_id']}?offset=0", content=data).status_code == 200
    r = c.post(f"/api/uploads/{up['upload_id']}/complete")
    assert r.status_code == 200, r.text
    job = db.row(db.get().execute("SELECT * FROM jobs WHERE id=?", (r.json()["job"]["id"],)).fetchone())
    worker.run_job(job)
    return c.get(f"/api/surveys/{sid}/lidar").json()


def test_ingest_align_measure(tmp_path):
    holes = [(5.0, 3.5, 0.050, 0.30), (14.0, 3.0, 0.030, 0.25)]
    las = tmp_path / "road.laz"
    x0, y0 = make_las(las, holes)
    world = [(x0 + hx, y0 + hy) for hx, hy, _, _ in holes]
    with TestClient(app) as c:
        sid, ws, ids = _setup_survey(c, world)
        st = _run_lidar(c, sid, las)
        meta = st["lidar"]
        assert meta["status"] == "ready" and meta["las_version"] == "1.4" and meta["crs"] == f"EPSG:{EPSG}"
        assert meta["point_count"] > 200_000
        assert meta["density_per_m2"] == pytest.approx(1500, rel=0.1)
        assert meta["aligned"] is True and meta["alignment"]["matched"] == 2
        assert meta["alignment"]["shift_m"][0] == pytest.approx(-3.0, abs=0.6)
        for pid, (_, _, depth, r) in zip(ids, holes):
            p = c.get(f"/api/potholes/{pid}").json()
            m = p["measurement"]
            assert m["source"] == "lidar" and m["quality"] == "ok"
            assert m["max_depth_mm"] == pytest.approx(depth * 1000, abs=4)
            assert m["volume_l"] == pytest.approx(math.pi * r * r * depth * 1000, rel=0.15)
            assert p["severity"] in ("low", "moderate", "high") and p["severity_basis"].startswith("Measured")
            assert len(m["profile"]) > 5
        # the viewer window is real points around the pothole
        w = c.get(f"/api/surveys/{sid}/lidar/window?pothole_id={ids[0]}")
        assert w.status_code == 200 and len(w.content) % 16 == 0 and len(w.content) > 1000
        # compare volume now exists for this survey
        cmp = c.put("/api/compare", json={"survey_a": sid, "survey_b": sid, "currency": "ZAR"})
        mt = c.get("/api/compare/metrics").json()["a"]["metrics"]
        assert mt["volume_l"] is not None and mt["measured"] == 2


def test_missing_crs_asks_the_user(tmp_path):
    las = tmp_path / "nocrs.las"
    make_las(las, [(5.0, 3.5, 0.05, 0.3)], write_crs=False, density=300)
    with TestClient(app) as c:
        sid, _, _ = _setup_survey(c, [])
        st = _run_lidar(c, sid, las)
        assert st["lidar"]["status"] == "needs_crs"


def test_no_overlap_is_reported(tmp_path):
    las = tmp_path / "far.laz"
    x0, y0 = make_las(las, [(5.0, 3.5, 0.05, 0.3)], density=600)
    with TestClient(app) as c:
        sid, _, ids = _setup_survey(c, [(x0 + 5000, y0 + 5000)])
        st = _run_lidar(c, sid, las)
        assert st["lidar"]["aligned"] is False and st["lidar"]["alignment"]["reason"] == "no_overlap"
        assert c.get(f"/api/potholes/{ids[0]}").json()["measurement"] is None


def test_sparse_scan_reports_no_depth(tmp_path):
    las = tmp_path / "sparse.laz"
    x0, y0 = make_las(las, [(5.0, 3.5, 0.06, 0.4)], density=320)
    with TestClient(app) as c:
        sid, _, ids = _setup_survey(c, [(x0 + 5.0, y0 + 3.5)])
        _run_lidar(c, sid, las)
        m = c.get(f"/api/potholes/{ids[0]}").json()["measurement"]
        if m is not None:  # measured but below the density floor: no depth is reported
            assert m["quality"] == "insufficient" and m["max_depth_mm"] is None


def test_dismissed_marking_is_gone_everywhere_and_a_new_track_pairs_again(tmp_path):
    import json
    holes = [(5.0, 3.5, 0.050, 0.30), (7.2, 3.0, 0.030, 0.25)]
    las = tmp_path / "road.laz"
    x0, y0 = make_las(las, holes)
    with TestClient(app) as c:
        sid, _, ids = _setup_survey(c, [(x0 + hx, y0 + hy) for hx, hy, _, _ in holes])
        db.get().execute("UPDATE potholes SET others_in_frame=? WHERE id=?", (json.dumps([{"code": "PH-002", "box": [0, 0, 1, 1], "outline": None}]), ids[0]))
        _run_lidar(c, sid, las)
        window = lambda: json.loads(c.get(f"/api/surveys/{sid}/lidar/window?pothole_id={ids[0]}").headers["X-Window"])
        assert {k["linked_to"] for k in window()["candidates"]} == {"PH-001", "PH-002"}
        c.patch(f"/api/potholes/{ids[1]}", json={"review_state": "dismissed"})
        assert {k["linked_to"] for k in window()["candidates"]} == {"PH-001"} and len(window()["all_candidates"]) == 1
        assert c.get(f"/api/potholes/{ids[0]}").json()["others_in_frame"] == []
        assert c.get(f"/api/surveys/{sid}/potholes").json()["items"][0]["others_in_frame"] == []
        c.patch(f"/api/potholes/{ids[1]}", json={"review_state": "pending"})
        assert len(window()["candidates"]) == 2 and len(c.get(f"/api/potholes/{ids[0]}").json()["others_in_frame"]) == 1
        # a hand-made link survives pairing again; a wrong position no longer pairs
        cid = c.get(f"/api/potholes/{ids[1]}").json()["measurement"]["candidate_id"]
        c.post(f"/api/potholes/{ids[1]}/lidar-link", json={"candidate_id": cid})
        db.get().execute("UPDATE potholes SET lat=lat+1 WHERE survey_id=?", (sid,))
        from roadscope.lidar import align
        align.realign(sid)
        assert c.get(f"/api/potholes/{ids[0]}").json()["measurement"] is None
        assert c.get(f"/api/potholes/{ids[1]}").json()["measurement"]["link"] == "manual"


def test_every_survey_gets_one_report_that_follows_its_review(tmp_path, monkeypatch):
    from roadscope import reports
    made = []
    monkeypatch.setattr(reports, "_pdf", lambda html, out: (made.append(html), out.write_bytes(b"%PDF-" + b"x" * 2000)))
    with TestClient(app) as c:
        sid, _, ids = _setup_survey(c, [(620_005.0, 7_150_003.0)])
        worker.after_video(sid); worker.after_video(sid)
        (r,) = c.get("/api/reports").json()
        assert r["auto"] == 1 and r["survey_id"] == sid
        assert c.post("/api/reports", json={"kind": "pdf", "survey_id": sid, "auto": True}).json()["id"] == r["id"]
        for _ in range(2):
            assert c.get(f"/api/reports/{r['id']}/download").content[:5] == b"%PDF-"
        assert len(made) == 1  # unchanged: the same file
        worker.after_video(sid)  # the final privacy check ended: a file opened before that is written again
        c.get(f"/api/reports/{r['id']}/download")
        assert len(made) == 2
        c.patch(f"/api/potholes/{ids[0]}", json={"review_state": "dismissed"})
        c.get(f"/api/reports/{r['id']}/download")
        assert len(made) == 3 and len(c.get("/api/reports").json()) == 1
        c.delete(f"/api/surveys/{sid}")
        assert c.get("/api/reports").json() == []
