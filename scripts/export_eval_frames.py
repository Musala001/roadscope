"""Save blurred, annotated frames for every stored pothole candidate of a survey (for the owner to inspect)."""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import cv2
from roadscope import db, storage
from roadscope.ml.privacy import Privacy

sid, out, limit = sys.argv[1], Path(sys.argv[2]), int(sys.argv[3]) if len(sys.argv) > 3 else 10
s = db.row(db.get().execute("SELECT * FROM surveys WHERE id=?", (sid,)).fetchone())
d = storage.survey_dir(s["workspace_id"], sid)
rows = [json.loads(l) for l in (d / "detections.jsonl").read_text().splitlines()]
frames = sorted({r["frame"]: max(x[4] for x in r["dets"]) for r in rows if r["dets"]}.items(), key=lambda kv: -kv[1])[:limit]
plain = storage.tmp_dir() / f"eval-{sid}.video"
storage.decrypt_file(d / "original.enc", plain)
cap = cv2.VideoCapture(str(plain)); fps = cap.get(5); priv = Privacy()
out.mkdir(parents=True, exist_ok=True)
for fi, best in frames:
    cap.set(1, fi); ok, f = cap.read()
    f, _ = priv.blur(f)
    r = next(r for r in rows if r["frame"] == fi)
    for x, y, w, h, sc in r["dets"]:
        cv2.rectangle(f, (int(x), int(y)), (int(x + w), int(y + h)), (255, 174, 193), 2)
        cv2.putText(f, f"pothole {sc:.2f}", (int(x), max(14, int(y) - 6)), 0, 0.55, (255, 174, 193), 2)
    name = out / f"t{fi / fps:06.1f}s_score{best:.2f}.jpg"
    cv2.imwrite(str(name), f); print(name)
plain.unlink()
