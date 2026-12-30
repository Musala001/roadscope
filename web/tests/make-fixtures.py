"""Writes what the Python pipeline computes on a real, already processed survey, so parity.test.mjs can compare the browser port with it.
Usage: .venv/bin/python web/tests/make-fixtures.py <video> <detections.jsonl> <out folder>   (the output holds real footage: never commit it)"""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import cv2, numpy as np
from roadscope import gps
from roadscope.ml.outline import outline
from roadscope.pipeline import motion, tracking, video
clip, det, out = sys.argv[1], sys.argv[2], Path(sys.argv[3])
samples = [json.loads(l) for l in open(det) if l.strip()]
cap = cv2.VideoCapture(clip); W, H = int(cap.get(3)), int(cap.get(4)); fps = cap.get(5); step = samples[1]["frame"]
res = {"samples": samples, "w": W, "h": H, "tracks": {}, "frames": []}
for hi in (0.2, 0.45, 0.7):
    tr = tracking.run(samples, tracking.TrackerConfig(high=hi)); best = tracking.best_observations(tr, W, H)
    res["tracks"][str(hi)] = [{"id": t.id, "steps": [o.step for o in t.obs], "peak": t.peak, "best": best[t.id].frame} for t in tr]
cam = motion.CameraMotion()
for i in range(40):
    cap.set(cv2.CAP_PROP_POS_FRAMES, i * step); ok, f = cap.read()
    cv2.cvtColor(f, cv2.COLOR_BGR2RGBA).tofile(out / f"{i}.rgba"); cv2.imwrite(str(out / f"{i}.png"), f); cv2.imwrite(str(out / f"{i}.jpg"), f, [cv2.IMWRITE_JPEG_QUALITY, 95])
    res["frames"].append({"m": cam.step(f), "q": video.frame_quality(f)})
res["outlines"] = [{"frame": i, "box": d[:4], "poly": outline(cv2.imread(str(out / f"{i}.png")), d[:4])} for i in range(0, 40, 4) for d in samples[i]["dets"][:4]]
g = b'<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>' + b"".join(b'<trkpt lat="%f" lon="%f"><time>2026-01-01T08:00:%02dZ</time></trkpt>' % (-25 - i * 1e-4, 28 + i * 2e-4, i * 5) for i in range(8)) + b"</trkseg></trk></gpx>"
a = gps.Aligned(gps.parse("a.gpx", g), 3.0); res["gps"] = {"gpx": g.decode(), "at": [a.at(t) for t in (-5, 0, 7.3, 31, 40)], "cov": a.coverage_m(20), "line": a.geojson_line(20)}
json.dump(res, open(out / "expected.json", "w"))
