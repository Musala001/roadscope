"""The live pipeline: two models merged, and a clock that never falls behind the video. Stand-in models, so no files are needed."""
import os
import json
import time

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from roadscope import db, worker
from roadscope.api import app
from roadscope.ml import outline
from roadscope.ml.detector import Detection, fuse
from roadscope.ml.live import shape_for
from roadscope.pipeline import tracking, video


def test_the_two_models_are_merged():
    out = fuse([Detection((100, 100, 50, 20), 0.4), Detection((300, 300, 40, 20), 0.9)],
               [Detection((104, 101, 50, 20), 0.7, 2), Detection((10, 10, 12, 6), 0.5, 2)])
    assert [(d.src, d.score) for d in out] == [(3, 0.7), (1, 0.9), (2, 0.5)]
    assert out[0].box == (104, 101, 50, 20)


@pytest.mark.parametrize("det,counted", [([0.4, 1], 0), ([0.4, 2], 1), ([0.32, 2], 0), ([0.8, 1], 1)])
def test_a_pothole_seen_once(det, counted):
    samples = [{"step": i, "frame": i, "t": i / 4, "dets": [[50, 50, 30, 10, *det]] if i == 3 else []} for i in range(12)]
    assert len(tracking.run(samples, tracking.TrackerConfig(high=0.3))) == counted


def test_the_network_takes_the_shape_of_the_video():
    assert shape_for(1920, 1080, 576) == (576, 320) and shape_for(576, 1024, 576) == (320, 576)
    assert shape_for(1024, 768, 640) == (640, 480)


def test_outline_follows_the_damage():
    img = np.full((240, 400, 3), 120, np.uint8)
    img = np.clip(img + np.random.default_rng(0).normal(0, 6, img.shape), 0, 255).astype(np.uint8)
    cv2.ellipse(img, (200, 120), (60, 24), 0, 0, 360, (40, 45, 50), -1)
    area = cv2.contourArea(np.array(outline.outline(img, (138, 94, 124, 52))))
    assert area == pytest.approx(np.pi * 60 * 24, rel=0.12)
    assert outline.outline(img, (10, 10, 4, 3)) is None


class Slow:
    """A model that takes a fixed time and always sees the same pothole."""
    def __init__(self, seconds, src, box=(100, 120, 60, 24)):
        self.seconds, self.src, self.box, self.calls = seconds, src, box, 0

    def detect(self, frame, floor=0.1):
        self.calls += 1
        time.sleep(self.seconds)
        return [Detection(self.box, 0.8, self.src)]

    def regions(self, frame):
        return []

    def blur(self, frame):
        return frame.copy(), 0


@pytest.mark.parametrize("fast_s,own_s", [(0.6, 1.5), (0.01, 0.05)])
def test_analysis_never_takes_longer_than_the_video(tmp_path, monkeypatch, fast_s, own_s):
    """0.6 s per frame cannot manage 4 frames a second: samples are skipped, the end is still reached on time."""
    seconds, clip = 8, tmp_path / "a.mp4"
    vw = cv2.VideoWriter(str(clip), cv2.VideoWriter_fourcc(*"mp4v"), 12, (320, 240))
    noise = np.random.default_rng(1).integers(60, 200, (240, 320, 3), np.uint8)
    for _ in range(seconds * 12):
        vw.write(noise)
    vw.release()
    fast, own = Slow(fast_s, 1), Slow(own_s, 2)
    monkeypatch.setattr(video._Models, "load", classmethod(lambda cls, mid: cls))
    for k, v in {"detector": fast, "second": own, "privacy": Slow(0, 0)}.items():
        monkeypatch.setattr(video._Models, k, v)
    monkeypatch.setattr(video, "recheck_privacy", lambda *a: None)
    with TestClient(app) as c:
        sid = c.post("/api/surveys", json={"name": "clock", "original_policy": "30d"}).json()["id"]
        up = c.post("/api/uploads", json={"survey_id": sid, "kind": "video", "filename": "a.mp4", "size": clip.stat().st_size}).json()
        c.put(f"/api/uploads/{up['upload_id']}?offset=0", content=clip.read_bytes())
        jid = c.post(f"/api/uploads/{up['upload_id']}/complete").json()["job"]["id"]
        worker.run_job(db.row(db.get().execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()))
        s = c.get(f"/api/surveys/{sid}").json()
        assert s["status"] == "ready", s["error"]
        info = db.row(db.get().execute("SELECT info FROM jobs WHERE id=?", (jid,)).fetchone())["info"]
        c.delete(f"/api/surveys/{sid}")
    assert info["total_s"] < seconds
    assert s["analysed_s"] == pytest.approx(seconds, abs=0.7)       # the whole length is covered, just less densely
    assert s["counts"]["potholes"] == 1 and own.calls >= 1 and info["own"] >= 1
    assert (info["skipped"] > 0) == (fast_s > 0.25)


def test_worker_counts_as_online_during_a_long_job():
    import threading
    import time
    from fastapi.testclient import TestClient
    from roadscope import worker
    from roadscope.api import app
    from roadscope.config import settings
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    beat, stop = settings.data_dir / "worker.heartbeat", threading.Event()
    beat.write_text("{}")
    os.utime(beat, (time.time() - 600,) * 2)
    with TestClient(app) as c:
        assert c.get("/api/health").json()["worker_online"] is False
        t = threading.Thread(target=worker.keep_beating, args=(stop, 0.05))
        t.start()
        time.sleep(0.3)      # nothing else runs: a job may be holding the main loop
        assert c.get("/api/health").json()["worker_online"] is True
        stop.set()
        t.join(2)
