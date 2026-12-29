"""Create (or recreate) the read-only Example survey from a real, licensed public video and queue it for the
normal pipeline. Usage: .venv/bin/python scripts/make_example.py <video> "<name>" "<credit>" [area]"""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from roadscope import db, storage
from roadscope.config import EXAMPLE_WORKSPACE, settings
from roadscope.ml.detector import model_info
from roadscope.pipeline.video import probe

video, name, credit = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
area = sys.argv[4] if len(sys.argv) > 4 else ""
db.init()
conn = db.get()
for old in conn.execute("SELECT id FROM surveys WHERE is_example=1").fetchall():
    for t in ("potholes", "assets", "jobs", "lidar_candidates"):
        conn.execute(f"DELETE FROM {t} WHERE survey_id=?", (old["id"],))
    conn.execute("DELETE FROM surveys WHERE id=?", (old["id"],))
    storage.remove_tree(storage.survey_dir(EXAMPLE_WORKSPACE, old["id"]))
if not conn.execute("SELECT 1 FROM workspaces WHERE id=?", (EXAMPLE_WORKSPACE,)).fetchone():
    conn.execute("INSERT INTO workspaces (id, token_hash, created_at, last_seen_at) VALUES (?,?,?,?)",
                 (EXAMPLE_WORKSPACE, "unused-" + db.new_id(), db.now(), db.now()))
meta = probe(video)
sid = db.new_id()
t = db.now()
conn.execute("INSERT INTO surveys (id, workspace_id, code, name, area, status, created_at, updated_at, original_policy, model_id,"
             " is_example, credit, video_meta, duration_s, sensitivity) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
             (sid, EXAMPLE_WORKSPACE, "EX-001", name, area, "queued", t, t, "keep", settings.detector, 1, credit,
              db.j({**meta, "filename": video.name}), meta["duration_s"], model_info()["default_sensitivity"]))
storage.encrypt_file(video, storage.survey_dir(EXAMPLE_WORKSPACE, sid) / "original.enc")
conn.execute("INSERT INTO jobs (id, workspace_id, survey_id, kind, state, created_at, info, stage) VALUES (?,?,?,?,?,?,?,?)",
             (db.new_id(), EXAMPLE_WORKSPACE, sid, "video", "queued", db.now(), "{}", "Waiting for the processing engine"))
print("example survey", sid)
