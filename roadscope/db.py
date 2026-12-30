"""SQLite storage. One file, WAL mode, safe for one API process plus worker processes."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from .config import settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  token_hash TEXT UNIQUE NOT NULL,
  created_at REAL NOT NULL,
  last_seen_at REAL NOT NULL,
  is_owner INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS surveys (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  road TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL DEFAULT '',
  lane TEXT NOT NULL DEFAULT '',
  survey_date TEXT NOT NULL DEFAULT '',
  start_station_km REAL,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL,
  original_policy TEXT NOT NULL DEFAULT '30d',
  original_expires_at REAL,
  original_deleted_at REAL,
  video_meta TEXT,
  location_source TEXT NOT NULL DEFAULT 'none',
  track_offset_s REAL NOT NULL DEFAULT 0,
  coverage_m REAL,
  analysed_s REAL,
  unusable_s REAL,
  duration_s REAL,
  error TEXT,
  is_example INTEGER NOT NULL DEFAULT 0,
  credit TEXT,
  model_id TEXT,
  sensitivity REAL NOT NULL DEFAULT 0.35
);
CREATE INDEX IF NOT EXISTS surveys_ws ON surveys(workspace_id);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  survey_id TEXT,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  encrypted INTEGER NOT NULL DEFAULT 0,
  meta TEXT,
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS assets_survey ON assets(survey_id);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  survey_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued',
  progress REAL NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT 'Queued',
  created_at REAL NOT NULL,
  started_at REAL,
  finished_at REAL,
  heartbeat_at REAL,
  error TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  checkpoint TEXT,
  info TEXT
);
CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state);
CREATE TABLE IF NOT EXISTS potholes (
  id TEXT PRIMARY KEY,
  survey_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  code TEXT NOT NULL,
  track_id INTEGER NOT NULL,
  t_best REAL NOT NULL,
  t_first REAL NOT NULL,
  t_last REAL NOT NULL,
  frame_best INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  confidence REAL NOT NULL,
  box TEXT NOT NULL,
  outline TEXT,
  outline_source TEXT,
  frame_asset TEXT,
  frame_w INTEGER,
  frame_h INTEGER,
  lat REAL, lon REAL,
  loc_source TEXT NOT NULL DEFAULT 'none',
  loc_accuracy_m REAL,
  along_m REAL,
  severity TEXT NOT NULL DEFAULT 'ungraded',
  severity_basis TEXT,
  reviewer_severity TEXT,
  review_state TEXT NOT NULL DEFAULT 'pending',
  reviewed_at REAL,
  dismissed_at REAL,
  measurement TEXT,
  others_in_frame TEXT
);
CREATE INDEX IF NOT EXISTS potholes_survey ON potholes(survey_id);
CREATE TABLE IF NOT EXISTS comparisons (
  workspace_id TEXT PRIMARY KEY,
  survey_a TEXT, survey_b TEXT,
  rate REAL, currency TEXT NOT NULL DEFAULT 'ZAR',
  updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  survey_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  created_at REAL NOT NULL,
  auto INTEGER NOT NULL DEFAULT 0,
  signature TEXT
);
CREATE TABLE IF NOT EXISTS lidar_candidates (
  id TEXT PRIMARY KEY,
  survey_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start REAL NOT NULL,
  count INTEGER NOT NULL
);
"""

_local = threading.local()


def connect(path: Path | None = None) -> sqlite3.Connection:
    path = path or settings.db_path
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=30, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init(conn: sqlite3.Connection | None = None) -> None:
    conn = conn or get()
    conn.executescript(SCHEMA)
    if "auto" not in {r["name"] for r in conn.execute("PRAGMA table_info(reports)")}:  # databases from before automatic reports
        conn.execute("ALTER TABLE reports ADD COLUMN auto INTEGER NOT NULL DEFAULT 0")
        conn.execute("ALTER TABLE reports ADD COLUMN signature TEXT")
        conn.execute("INSERT INTO reports (id, workspace_id, survey_id, kind, title, path, created_at, auto) SELECT lower(hex(randomblob(16))), workspace_id,"
                     " id, 'pdf', code || ' · ' || name || ' · PDF', '', updated_at, 1 FROM surveys WHERE status='ready' AND is_example=0")


def get() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = connect()
        _local.conn = conn
    return conn


def reset_thread_connection() -> None:
    conn = getattr(_local, "conn", None)
    if conn is not None:
        conn.close()
        _local.conn = None


@contextmanager
def tx() -> Iterator[sqlite3.Connection]:
    conn = get()
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise


def new_id() -> str:
    return uuid.uuid4().hex


def now() -> float:
    return time.time()


def row(r: sqlite3.Row | None) -> dict[str, Any] | None:
    if r is None:
        return None
    d = dict(r)
    for k in ("video_meta", "meta", "checkpoint", "info", "box", "outline", "measurement", "others_in_frame", "data"):
        if k in d and isinstance(d[k], str):
            try:
                d[k] = json.loads(d[k])
            except json.JSONDecodeError:
                pass
    return d


def rows(rs: list[sqlite3.Row]) -> list[dict[str, Any]]:
    return [row(r) for r in rs]  # type: ignore[misc]


def j(v: Any) -> str:
    return json.dumps(v, separators=(",", ":"))
