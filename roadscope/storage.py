"""File storage under the data folder.

Layout:
  data/workspaces/<ws>/surveys/<survey>/original.enc   encrypted original video (never served)
  data/workspaces/<ws>/surveys/<survey>/frames/*.jpg    blurred frames only
  data/workspaces/<ws>/surveys/<survey>/lidar/...       point cloud files and derived tiles
  data/workspaces/<ws>/reports/*.pdf|csv
  data/tmp/                                             short-lived decrypted working copies

Originals are encrypted with AES-256-GCM in 4 MiB chunks. The key is generated on first run
into data/secret.key (chmod 600) and is never committed or printed.
"""
from __future__ import annotations

import os
import secrets
import shutil
import struct
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .config import settings

CHUNK = 4 * 1024 * 1024
MAGIC = b"RSENC1"


def _key() -> bytes:
    p = settings.data_dir / "secret.key"
    if not p.exists():
        p.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(secrets.token_bytes(32))
    return p.read_bytes()


def workspace_dir(ws: str) -> Path:
    safe = "".join(c for c in ws if c.isalnum() or c == "_")
    return settings.data_dir / "workspaces" / safe


def survey_dir(ws: str, survey_id: str) -> Path:
    d = workspace_dir(ws) / "surveys" / survey_id
    d.mkdir(parents=True, exist_ok=True)
    return d


def tmp_dir() -> Path:
    d = settings.data_dir / "tmp"
    d.mkdir(parents=True, exist_ok=True)
    return d


def encrypt_file(src: Path, dst: Path) -> int:
    aes = AESGCM(_key())
    total = 0
    with open(src, "rb") as fi, open(dst, "wb") as fo:
        fo.write(MAGIC)
        idx = 0
        while True:
            block = fi.read(CHUNK)
            if not block:
                break
            nonce = secrets.token_bytes(12)
            ct = aes.encrypt(nonce, block, struct.pack(">Q", idx))
            fo.write(nonce + struct.pack(">I", len(ct)) + ct)
            total += len(block)
            idx += 1
    return total


def decrypt_file(src: Path, dst: Path) -> None:
    aes = AESGCM(_key())
    with open(src, "rb") as fi, open(dst, "wb") as fo:
        if fi.read(len(MAGIC)) != MAGIC:
            raise ValueError("not an encrypted RoadScope file")
        idx = 0
        while True:
            head = fi.read(16)
            if not head:
                break
            nonce, n = head[:12], struct.unpack(">I", head[12:])[0]
            fo.write(aes.decrypt(nonce, fi.read(n), struct.pack(">Q", idx)))
            idx += 1


def remove_tree(p: Path) -> None:
    shutil.rmtree(p, ignore_errors=True)
