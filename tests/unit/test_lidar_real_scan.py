"""A real public mobile-laser-scan of a paved road (Aalto/FGI, CC BY-NC-SA 4.0, Zenodo 19267189).
Local only: the files are downloaded into tests/fixtures/external/ (git-ignored) and never used by the app."""
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from roadscope import db
from roadscope.api import app
from roadscope import worker

ROOT = Path(__file__).resolve().parents[1] / "fixtures" / "external" / "aalto"
FILES = sorted((ROOT / "Part A, 50m" / "PPS").glob("*.laz"))
pytestmark = pytest.mark.skipif(not FILES, reason="Aalto MLS dataset not downloaded (see DECISIONS.md)")


def test_real_scan_ingests_with_user_crs():
    f = FILES[0]
    with TestClient(app) as c:
        sid = c.post("/api/surveys", json={"name": "real scan"}).json()["id"]
        db.get().execute("UPDATE surveys SET status='ready' WHERE id=?", (sid,))
        up = c.post("/api/uploads", json={"survey_id": sid, "kind": "lidar", "filename": f.name, "size": f.stat().st_size}).json()
        assert c.put(f"/api/uploads/{up['upload_id']}?offset=0", content=f.read_bytes()).status_code == 200
        r = c.post(f"/api/uploads/{up['upload_id']}/complete").json()
        worker.run_job(db.row(db.get().execute("SELECT * FROM jobs WHERE id=?", (r["job"]["id"],)).fetchone()))
        st = c.get(f"/api/surveys/{sid}/lidar").json()["lidar"]
        assert st["status"] == "needs_crs"            # the file carries no CRS: the user is asked
        j = c.post(f"/api/surveys/{sid}/lidar/crs", data={"epsg": "3067"}).json()  # ETRS-TM35FIN (Finland)
        worker.run_job(db.row(db.get().execute("SELECT * FROM jobs WHERE id=?", (j["id"],)).fetchone()))
        st = c.get(f"/api/surveys/{sid}/lidar").json()
        meta = st["lidar"]
        assert meta["status"] == "ready" and meta["crs"] == "EPSG:3067" and meta["las_version"] == "1.2"
        assert meta["density_per_m2"] > 5000           # PPS-plus reference system
        assert 0.5 < meta["noise_mm"] < 5               # point-cloud thickness of a survey-grade scanner
        assert meta["alignment"]["reason"] == "no_gps"  # no video detections with GPS to align to
        for cand in st["candidates"]:                   # whatever depressions exist are plausible pavement distress
            assert 8 <= cand["measure"]["max_depth_mm"] < 150
        w = c.get(f"/api/surveys/{sid}/lidar/window")
        assert w.status_code == 200 and len(w.content) > 100_000
        print(f"\n{f.name}: {meta['point_count']} pts, {meta['density_per_m2']}/m2, noise {meta['noise_mm']} mm, "
              f"{len(st['candidates'])} depressions: {[round(c['measure']['max_depth_mm']) for c in st['candidates']]}")
