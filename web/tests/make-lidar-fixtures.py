"""Scans and the server's own answers, for lidar.test.mjs.  python web/tests/make-lidar-fixtures.py OUT [real.laz EPSG]"""
import json
import sys
import tempfile
from pathlib import Path

import laspy

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "tests" / "unit")]
from roadscope.lidar import core  # noqa: E402
from test_lidar_pipeline import latlon, make_las  # noqa: E402

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
HOLES = [(5.0, 3.5, 0.050, 0.30), (14.0, 3.0, 0.030, 0.25)]


def answer(path, epsg, ps):
    with tempfile.TemporaryDirectory() as td, laspy.open(str(path)) as r:
        crs = core.find_crs(r.header, epsg)
        t = core.Tiler(Path(td), r.header.mins, r.header.maxs)
        for c in r.chunk_iterator(400_000):
            t.add(c)
        t.close()
        density, noise = core.quality(td, t.done)
        ids = iter(range(10_000))
        found = core.depressions(td, lambda: str(next(ids)))
        updates, summary = core.match(ps, crs, found, density, noise)
        return {"epsg": epsg, "points": t.done, "density": round(density), "noise": round(noise, 1), "crs": core.crs_name(crs),
                "found": [{"x": c["x"], "y": c["y"], **{k: c["measure"][k] for k in ("length_m", "width_m", "area_m2", "max_depth_mm", "volume_l")}} for c in found],
                "potholes": ps, "matched": summary["matched"] if ps else 0, "severity": {k: v["severity"] for k, v in updates.items()}}


jobs = {}
for name in ("road.laz", "road.las"):
    x0, y0 = make_las(out / name, HOLES)
    ps = [{"id": f"p{i}", "code": f"PH-00{i}", "measurement": None, **dict(zip(("lat", "lon"), latlon(x0 + x + 3, y0 + y - 2)))} for i, (x, y, _, _) in enumerate(HOLES, 1)]
    jobs[name] = answer(out / name, None, ps)
make_las(out / "nocrs.las", HOLES[:1], write_crs=False, density=300)
if len(sys.argv) > 2:
    (out / "real.laz").write_bytes(Path(sys.argv[2]).read_bytes())
    jobs["real.laz"] = answer(out / "real.laz", int(sys.argv[3]), [])
(out / "answers.json").write_text(json.dumps(jobs))
print({k: (v["points"], len(v["found"]), v["matched"]) for k, v in jobs.items()})
