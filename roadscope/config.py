"""Runtime settings. Everything here can be overridden in the `.env` file at the project root.

No secrets live in code: the encryption key is generated on first run into the data folder,
and SMTP / Google Maps credentials are read from the environment only.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load_env_file(path: Path) -> None:
    """Minimal .env loader (KEY=VALUE lines). Real environment variables win."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


_load_env_file(ROOT / ".env")


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


def _float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    data_dir: Path = field(default_factory=lambda: Path(os.environ.get("ROADSCOPE_DATA_DIR", ROOT / "data")))
    # "local": running on the owner's computer, data is kept. "shared": visitors' data is purged after RETENTION_DAYS.
    mode: str = field(default_factory=lambda: os.environ.get("ROADSCOPE_MODE", "local"))
    retention_days_shared: int = field(default_factory=lambda: _int("RETENTION_DAYS_SHARED", 7))
    original_retention_days: int = field(default_factory=lambda: _int("ORIGINAL_RETENTION_DAYS", 30))
    max_video_mb: int = field(default_factory=lambda: _int("MAX_VIDEO_MB", 1024))
    max_video_minutes: float = field(default_factory=lambda: _float("MAX_VIDEO_MINUTES", 15))
    max_lidar_mb: int = field(default_factory=lambda: _int("MAX_LIDAR_MB", 2048))
    max_surveys_per_workspace: int = field(default_factory=lambda: _int("MAX_SURVEYS_PER_WORKSPACE", 20))
    max_concurrent_jobs: int = field(default_factory=lambda: _int("MAX_CONCURRENT_JOBS", 1))
    detector: str = field(default_factory=lambda: os.environ.get("ROADSCOPE_DETECTOR", "preview-rfdetr-small-rdd2022"))
    sample_fps: float = field(default_factory=lambda: _float("SAMPLE_FPS", 2.0))
    cpu_threads: int = field(default_factory=lambda: _int("CPU_THREADS", 2))
    cookie_secure: bool = field(default_factory=lambda: os.environ.get("COOKIE_SECURE", "0") == "1")
    smtp_host: str = field(default_factory=lambda: os.environ.get("SMTP_HOST", ""))
    smtp_port: int = field(default_factory=lambda: _int("SMTP_PORT", 587))
    smtp_user: str = field(default_factory=lambda: os.environ.get("SMTP_USER", ""))
    smtp_password: str = field(default_factory=lambda: os.environ.get("SMTP_PASSWORD", ""))
    smtp_from: str = field(default_factory=lambda: os.environ.get("SMTP_FROM", ""))
    contact_to: str = field(default_factory=lambda: os.environ.get("CONTACT_TO", ""))
    chrome_path: str = field(default_factory=lambda: os.environ.get("CHROME_PATH", "google-chrome"))

    @property
    def db_path(self) -> Path:
        return self.data_dir / "roadscope.sqlite3"

    @property
    def shared(self) -> bool:
        return self.mode == "shared"

    @property
    def contact_configured(self) -> bool:
        return bool(self.smtp_host and self.smtp_from and self.contact_to)


settings = Settings()
EXAMPLE_WORKSPACE = "__example__"
