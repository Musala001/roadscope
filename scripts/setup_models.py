"""Prepare every model file RoadScope needs (run once; needs internet). Safe to re-run.

  .venv/bin/python scripts/setup_models.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from roadscope.config import settings  # noqa: E402
from roadscope.ml import detector, live, privacy  # noqa: E402


def main():
    for mid in [settings.detector] + [m for m in sys.argv[1:]]:
        info = detector.model_info(mid)
        if info["kind"] == "duo":
            print("live:", live.fetch("pothole"), live.fetch("private"))
            for name, w, h in [("pothole", 576, 320), ("private", 640, 384)]:  # the two shapes the website uses
                live.cut(name, w, h), live.cut(name, h, w)
            mid = info["second"]
        print("detector:", mid, "->", detector.export_onnx(mid))
    if not privacy.MODEL.exists():
        import json
        import rfdetr
        m = rfdetr.RFDETRNano()
        p = m.export(output_dir=str(privacy.MODEL.parent), format="onnx", shape=(384, 384), verbose=False)
        Path(p).rename(privacy.MODEL)
        names = m.class_names
        (privacy.MODEL.parent / "classes.json").write_text(json.dumps(names if isinstance(names, dict) else dict(enumerate(names))))
    print("privacy:", privacy.MODEL)


if __name__ == "__main__":
    main()
