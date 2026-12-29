"""Add camera motion to a survey's stored detections (surveys processed before motion.py existed).
Usage: .venv/bin/python scripts/backfill_motion.py <detections.jsonl> <video> <out.jsonl>"""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import cv2
from roadscope.pipeline.motion import CameraMotion

rows = [json.loads(l) for l in open(sys.argv[1])]
want = {r["frame"]: r for r in rows}
cap, cam, fi = cv2.VideoCapture(sys.argv[2]), CameraMotion(), 0
while fi <= rows[-1]["frame"] and cap.grab():
    if fi in want:
        want[fi]["m"] = cam.step(cap.retrieve()[1])
    fi += 1
Path(sys.argv[3]).write_text("".join(json.dumps(r) + "\n" for r in rows))
print(len(rows), "samples,", sum(r["m"] is None for r in rows), "without measured motion")
