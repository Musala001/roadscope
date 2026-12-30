"""The full video pipeline with the real models: detect -> track -> best frame -> SAM outline -> blur -> store -> review.

TEST ONLY. The clip is generated from one RDD2022 image (CC BY-SA 4.0, from the preview model's card) by zooming in
to imitate driving forward. It checks the mechanics, not accuracy: the 'pothole' the model finds in that image is a
manhole cover. Skipped when the fixture or the model files are missing.
"""
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from roadscope import db, storage, worker
from roadscope.api import app
from roadscope.ml.detector import onnx_path

TILE = Path(__file__).resolve().parents[1] / "fixtures" / "external" / "tile1.jpg"
OLD_MODEL = "preview-rfdetr-small-rdd2022"
pytestmark = pytest.mark.skipif(not TILE.exists() or not onnx_path(OLD_MODEL).exists(),
                                reason="fixture or model files missing")


def make_clip(path: Path, seconds: float = 4.0, fps: int = 12):
    img = cv2.imread(str(TILE))
    h, w = img.shape[:2]
    vw = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (640, 640))
    n = int(seconds * fps)
    for i in range(n):
        z = 1.0 + 0.25 * i / n                   # slow zoom: the object grows and drifts down, like a forward drive
        cw, ch = int(w / z), int(h / z)
        x0, y0 = (w - cw) // 2, int((h - ch) * 0.35)
        vw.write(cv2.resize(img[y0:y0 + ch, x0:x0 + cw], (640, 640)))
    vw.release()


def test_video_pipeline_end_to_end(tmp_path):
    clip = tmp_path / "forward.mp4"
    make_clip(clip)
    with TestClient(app) as c:
        sid = c.post("/api/surveys", json={"name": "pipeline e2e", "original_policy": "30d"}).json()["id"]
        # the clip shows a manhole cover: only the older model takes it for a pothole, which this mechanics test needs
        db.get().execute("UPDATE surveys SET model_id=?, sensitivity=0.35 WHERE id=?", (OLD_MODEL, sid))
        size = clip.stat().st_size
        up = c.post("/api/uploads", json={"survey_id": sid, "kind": "video", "filename": "forward.mp4", "size": size}).json()
        assert c.put(f"/api/uploads/{up['upload_id']}?offset=0", content=clip.read_bytes()).status_code == 200
        r = c.post(f"/api/uploads/{up['upload_id']}/complete")
        assert r.status_code == 200, r.text
        assert c.get(f"/api/surveys/{sid}").json()["counts"] is None          # "—" while processing
        job = db.row(db.get().execute("SELECT * FROM jobs WHERE id=?", (r.json()["job"]["id"],)).fetchone())
        worker.run_job(job)
        s = c.get(f"/api/surveys/{sid}").json()
        assert s["status"] == "ready", s["error"]
        assert s["counts"]["potholes"] >= 1                                  # tracked, not one per frame
        assert s["counts"]["potholes"] <= 2
        assert s["analysed_s"] == pytest.approx(4.0, abs=0.6)
        info = db.row(db.get().execute("SELECT info FROM jobs WHERE id=?", (job["id"],)).fetchone())["info"]
        t = info["timings"]
        assert t["detect"] > 0 and t["outline"] > 0 and t["blur"] > 0      # every stage ran and was timed
        print("\ntimings (s):", {k: round(v, 1) for k, v in t.items()})
        p = c.get(f"/api/surveys/{sid}/potholes").json()["items"][0]
        assert p["code"] == "PH-001" and p["hits"] >= 2 and p["grade"] == "ungraded"
        assert p["measurement"] is None and p["lat"] is None
        img = c.get(p["frame_url"])
        assert img.status_code == 200 and img.headers["content-type"] == "image/jpeg"
        # the original is stored encrypted, never as a playable file
        d = storage.survey_dir(db.get().execute("SELECT workspace_id FROM surveys WHERE id=?", (sid,)).fetchone()[0], sid)
        assert (d / "original.enc").read_bytes()[:6] == b"RSENC1"
        assert not list(d.glob("*.mp4"))
        # review saves, dismiss removes from counts
        assert c.patch(f"/api/potholes/{p['id']}", json={"review_state": "reviewed"}).json()["reviewed_at"]
        c.patch(f"/api/potholes/{p['id']}", json={"review_state": "dismissed"})
        assert c.get(f"/api/surveys/{sid}").json()["counts"]["dismissed"] == 1
        # reports are built from this survey
        rep = c.post("/api/reports", json={"kind": "pdf", "survey_id": sid, "include_dismissed": True})
        assert rep.status_code == 200, rep.text
        pdf = c.get(f"/api/reports/{rep.json()['id']}/download")
        assert pdf.content[:4] == b"%PDF" and len(pdf.content) > 20_000
        csv = c.post("/api/reports", json={"kind": "csv", "survey_id": sid, "include_dismissed": True}).json()
        body = c.get(f"/api/reports/{csv['id']}/download").content.decode("utf-8-sig")
        assert "PH-001" in body and "dismissed" in body
        # sensitivity change re-counts from stored detections, keeping the review decision
        c.patch(f"/api/potholes/{p['id']}", json={"review_state": "reviewed"})
        assert c.patch(f"/api/surveys/{sid}", json={"sensitivity": 0.3}).status_code == 200
        rj = db.row(db.get().execute("SELECT * FROM jobs WHERE survey_id=? AND kind='retrack'", (sid,)).fetchone())
        worker.run_job(rj)
        again = c.get(f"/api/surveys/{sid}/potholes").json()["items"]
        assert again and again[0]["review_state"] == "reviewed"
