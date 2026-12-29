"""Location tracks, counting and grading. Tracks and boxes here are generated for tests only."""
import datetime as dt

import pytest
from fastapi.testclient import TestClient

from roadscope import db, gps, locations
from roadscope.api import app
from roadscope.pipeline import tracking
from roadscope.severity import measured, provisional_size_only


def gen_gpx(n=61, lat0=-25.7479, lon0=28.2293, dlat=0.0001, start="2026-12-25T08:00:00Z"):
    t0 = dt.datetime.fromisoformat(start.replace("Z", "+00:00"))
    pts = "".join(f'<trkpt lat="{lat0 + i * dlat:.6f}" lon="{lon0:.6f}"><time>{(t0 + dt.timedelta(seconds=i)).isoformat().replace("+00:00", "Z")}</time></trkpt>' for i in range(n))
    return f'<?xml version="1.0"?><gpx version="1.1" creator="test"><trk><trkseg>{pts}</trkseg></trk></gpx>'.encode()


def test_gpx_interpolation_offset_and_span():
    tr = gps.parse("t.gpx", gen_gpx())
    al = gps.Aligned(tr, 0)
    lat, lon, along = al.at(10.5)
    assert lat == pytest.approx(-25.7479 + 10.5 * 0.0001, abs=1e-9)
    assert along == pytest.approx(10.5 * 11.12, rel=0.01)  # 0.0001 deg lat ~ 11.12 m
    assert al.at(61) is None and al.at(-0.1) is None       # never extrapolated
    shifted = gps.Aligned(tr, 5)                            # track started 5 s before the video
    assert shifted.at(0)[0] == pytest.approx(-25.7479 + 5 * 0.0001, abs=1e-9)
    assert al.coverage_m(30) == pytest.approx(30 * 11.12, rel=0.01)


def test_csv_relative_and_absolute():
    rel = gps.parse("t.csv", b"time,lat,lon\n0,-26.2,28.04\n10,-26.201,28.04\n")
    assert not rel.absolute and gps.Aligned(rel).at(5)[0] == pytest.approx(-26.2005)
    ab = gps.parse("t.csv", b"timestamp,latitude,longitude\n2026-12-25T08:00:00Z,-26.2,28.04\n2026-12-25T08:00:10Z,-26.201,28.04\n")
    assert ab.absolute
    with pytest.raises(ValueError):
        gps.parse("t.csv", b"a,b\n1,2\n")
    with pytest.raises(ValueError):
        gps.parse("t.gpx", b"<gpx><trk><trkseg><trkpt lat='0' lon='0'/></trkseg></trk></gpx>")


def test_srt_dji_style():
    srt = b"1\n00:00:00,000 --> 00:00:01,000\n[latitude: -25.75] [longitude: 28.23]\n\n2\n00:00:01,000 --> 00:00:02,000\n[latitude: -25.7501] [longitude: 28.23]\n"
    tr = gps.parse("x.srt", srt)
    assert len(tr.points) == 2 and gps.Aligned(tr).at(0.5)[0] == pytest.approx(-25.75005)


def test_track_upload_places_potholes_and_coverage():
    with TestClient(app) as c:
        sid = c.post("/api/surveys", json={"name": "gps test"}).json()["id"]
        ws = db.get().execute("SELECT workspace_id FROM surveys WHERE id=?", (sid,)).fetchone()[0]
        db.get().execute("UPDATE surveys SET status='ready', duration_s=40 WHERE id=?", (sid,))
        for i, t in enumerate((12.0, 70.0), 1):  # second one is outside the 60 s track
            db.get().execute("INSERT INTO potholes (id, survey_id, workspace_id, seq, code, track_id, t_best, t_first, t_last, frame_best, hits,"
                             " confidence, box) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                             (db.new_id(), sid, ws, i, f"PH-00{i}", i, t, t, t, 1, 2, .5, "[0,0,1,1]"))
        r = c.post(f"/api/surveys/{sid}/track", files={"file": ("drive.gpx", gen_gpx(), "application/gpx+xml")}, data={"offset_s": "0"})
        assert r.status_code == 200, r.text
        assert r.json()["location_source"] == "gpx"
        assert r.json()["coverage_m"] == pytest.approx(40 * 11.12, rel=0.02)
        ps = c.get(f"/api/surveys/{sid}/potholes").json()["items"]
        assert ps[0]["lat"] == pytest.approx(-25.7479 + 12 * 0.0001, abs=1e-8) and ps[0]["loc_source"] == "gpx"
        assert ps[1]["lat"] is None and ps[1]["loc_source"] == "outside_track"
        c.delete(f"/api/surveys/{sid}/track")
        assert c.get(f"/api/surveys/{sid}/potholes").json()["items"][0]["lat"] is None


def moving(t0, n, x=300, y=200, w=40, h=20, vy=30, grow=1.15, score=0.6, frame_step=12):
    out = []
    for i in range(n):
        g = grow ** i
        out.append((t0 + i, (x - w * g / 2, y + vy * i, w * g, h * g), score))
    return out


def samples_from(*tracks, steps=40):
    by = {}
    for tr in tracks:
        for step, box, s in tr:
            by.setdefault(step, []).append([*box, s])
    return [{"step": k, "frame": k * 12, "t": k / 2, "dets": by.get(k, [])} for k in range(steps)]


def test_one_pothole_seen_many_times_is_one():
    res = tracking.run(samples_from(moving(3, 8)), tracking.TrackerConfig())
    assert len(res) == 1 and res[0].hits == 8


def test_two_potholes_are_two():
    res = tracking.run(samples_from(moving(3, 6, x=200), moving(5, 6, x=520, y=180)), tracking.TrackerConfig())
    assert len(res) == 2


def test_missed_frames_do_not_split_a_pothole():
    tr = moving(3, 9)
    tr = [d for i, d in enumerate(tr) if i not in (3, 4)]  # two missed samples in the middle
    res = tracking.run(samples_from(tr), tracking.TrackerConfig())
    assert len(res) == 1


def test_low_confidence_single_hits_are_not_counted():
    res = tracking.run(samples_from([(5, (100, 100, 40, 20), 0.4)]), tracking.TrackerConfig())
    assert res == []
    res = tracking.run(samples_from([(5, (100, 100, 40, 20), 0.8)]), tracking.TrackerConfig())
    assert len(res) == 1


def test_sensitivity_threshold():
    weak = moving(3, 5, score=0.3)
    assert len(tracking.run(samples_from(weak), tracking.TrackerConfig(high=0.35))) == 0
    assert len(tracking.run(samples_from(weak), tracking.TrackerConfig(high=0.25))) == 1


@pytest.mark.parametrize("depth,diam,grade", [(20, 150, "low"), (20, 300, "low"), (20, 600, "moderate"), (40, 150, "low"),
                                              (40, 300, "moderate"), (40, 600, "high"), (60, 150, "moderate"), (60, 300, "moderate"),
                                              (60, 600, "high"), (20, 900, "moderate"), (30, 900, "high"), (10, 300, "ungraded"),
                                              (40, 80, "ungraded")])
def test_faa_astm_grid(depth, diam, grade):
    assert measured(depth, diam)[0] == grade


def test_provisional_label():
    g, basis = provisional_size_only(300)
    assert g == "moderate" and basis == "Provisional · size only"


def test_nested_boxes_are_one_pothole():
    outer = moving(3, 6, w=120, h=60)
    inner = [(st, (b[0] + b[2] * 0.2, b[1] + b[3] * 0.2, b[2] * 0.5, b[3] * 0.5), 0.5) for st, b, _ in outer]
    assert len(tracking.run(samples_from(outer, inner), tracking.TrackerConfig())) == 1


def test_neighbouring_potholes_share_a_best_frame():
    from roadscope.pipeline.tracking import Obs, Track, best_observations
    def tr(i, x, scores):
        t = Track(i)
        t.obs = [Obs(k, k, k / 4, (x, 300, 80, 40), s) for k, s in enumerate(scores)]
        return t
    best = best_observations([tr(1, 100, [.6, .80, .78]), tr(2, 300, [.5, .75, .80]), tr(3, 500, [.9, .3, .3])], 1000, 600)
    assert best[1].frame == best[2].frame   # nearly as good in a shared frame: outlined once
    assert best[3].frame == 0               # clearly better elsewhere: keeps its own frame


def test_camera_shake_does_not_swap_identities():
    """Two potholes 60 px apart; the camera tilts by exactly that gap, so without motion data they look swapped."""
    from roadscope.pipeline import tracking
    a, b = (200, 300, 90, 40), (200, 360, 90, 40)
    moved = lambda bx, dy: [bx[0], bx[1] + dy, bx[2], bx[3], .8]
    samples = [{"step": i, "frame": i * 6, "t": i / 4, "m": [1, 0, 0, 0, 1, 60 if i == 3 else 0],
                "dets": [moved(a, 60 if i >= 3 else 0), moved(b, 60 if i >= 3 else 0)]} for i in range(6)]
    tracks = tracking.run(samples, tracking.TrackerConfig(high=.45))
    assert [t.hits for t in tracks] == [6, 6]
    for t in tracks:
        assert t.obs[3].box[1] - t.obs[2].box[1] == 60  # each followed its own pothole


def test_camera_motion_is_measured_from_the_picture():
    import cv2
    import numpy as np
    from roadscope.pipeline.motion import CameraMotion
    rng = np.random.default_rng(0)
    big = cv2.GaussianBlur(rng.integers(0, 255, (900, 1200, 3), dtype=np.uint8), (0, 0), 3)
    big = cv2.normalize(big, None, 0, 255, cv2.NORM_MINMAX)
    cam = CameraMotion()
    assert cam.step(big[100:740, 100:1060]) is None          # nothing to compare with yet
    m = cam.step(big[70:710, 80:1040])                        # view moves up 30 and left 20: content moves down and right
    assert m is not None and abs(m[2] - 20) < 1.5 and abs(m[5] - 30) < 1.5
    assert cam.step(np.zeros((640, 960, 3), np.uint8)) is None  # no texture: unknown, not zero
