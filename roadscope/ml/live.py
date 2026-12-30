"""The two small networks that keep up with the video: potholes, and people and vehicles to blur.

Both are YOLO26 nano. Their exports are fixed at 640 x 640, which wastes most of the work on padding, so each one is
re-cut once to the shape of the video (fit_yolo.py) and the result is kept in models/cache.
"""
from __future__ import annotations

import hashlib
import threading
import urllib.request
from pathlib import Path

import cv2
import numpy as np

from ..config import ROOT, settings
from .detector import Detection, nms
from .fit_yolo import fit
from .privacy import Privacy, cover

DIR = ROOT / "models" / "cache" / "live"
FILES = {
    "pothole": ("https://raw.githubusercontent.com/sushant758/Pothole-Detection-Project/54b5b098cf923085e896efa486feddadb84fcdc6/model/pothole_best.onnx", "2a12a1f887412ca13ebf272c21812895fbd916ab36c4cc8709d8e33dc93129ae"),
    "private": ("https://huggingface.co/onnx-community/yolo26n-ONNX/resolve/a8dc7e14743e1cea8ccd493bd99b4c2827de1acf/onnx/model.onnx", "cda08d9440217e243e075ee839f40383c59b3f973e493f9f6c7452922a69436e"),
}


def fetch(name: str) -> Path:
    url, sha = FILES[name]
    out = DIR / f"{name}.onnx"
    if out.exists() and hashlib.sha256(out.read_bytes()).hexdigest() == sha:
        return out
    with urllib.request.urlopen(url, timeout=60) as r:
        data = r.read()
    if hashlib.sha256(data).hexdigest() != sha:
        raise ValueError(f"The downloaded '{name}' model does not match its recorded checksum.")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    return out


def shape_for(w: int, h: int, longest: int) -> tuple[int, int]:
    """Network input (width, height) with the video's proportions, in steps of 32."""
    s = longest / max(w, h)
    return max(128, round(w * s / 32) * 32), max(128, round(h * s / 32) * 32)


def cut(name: str, w: int, h: int) -> Path:
    """The network re-cut to one input size, made once."""
    p = DIR / f"{name}-{w}x{h}.onnx"
    if not p.exists():
        tmp = p.with_suffix(".tmp")
        fit(str(DIR / f"{name}.onnx"), str(tmp), w, h)
        tmp.replace(p)
    return p


class _Yolo:
    def __init__(self, name: str, longest: int, threads: int):
        self.src, self.name, self.longest, self.threads = DIR / f"{name}.onnx", name, longest, threads
        if not self.src.exists():
            raise FileNotFoundError("Model files are missing. Run: .venv/bin/python scripts/setup_models.py")
        self._nets: dict[tuple[int, int], object] = {}
        self._lock = threading.Lock()

    def run(self, bgr: np.ndarray) -> tuple[list[np.ndarray], int, int]:
        import openvino as ov

        w, h = shape_for(bgr.shape[1], bgr.shape[0], self.longest)
        x = cv2.cvtColor(cv2.resize(bgr, (w, h), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
        x = np.ascontiguousarray(x.transpose(2, 0, 1)[None].astype(np.float32) / 255)
        with self._lock:
            if (w, h) not in self._nets:
                self._nets[w, h] = ov.Core().compile_model(str(cut(self.name, w, h)), "CPU", {"PERFORMANCE_HINT": "LATENCY", "INFERENCE_NUM_THREADS": self.threads})
            r = self._nets[w, h]([x])
            return [np.array(r[i]) for i in range(len(r))], w, h


class LiveDetector(_Yolo):
    def __init__(self, threads: int | None = None):
        super().__init__("pothole", 576, threads or settings.cpu_threads)

    def detect(self, bgr: np.ndarray, floor: float = 0.10) -> list[Detection]:
        (o,), w, h = self.run(bgr)
        o = o[0].T  # rows of centre x, centre y, width, height (network pixels), score
        o = o[o[:, 4] >= floor]
        sx, sy = bgr.shape[1] / w, bgr.shape[0] / h
        out = []
        for cx, cy, bw, bh, s in o.tolist():
            x0, y0 = max(0.0, (cx - bw / 2) * sx), max(0.0, (cy - bh / 2) * sy)
            x1, y1 = min(float(bgr.shape[1]), (cx + bw / 2) * sx), min(float(bgr.shape[0]), (cy + bh / 2) * sy)
            if x1 - x0 >= 2 and y1 - y0 >= 2:
                out.append(Detection((x0, y0, x1 - x0, y1 - y0), s))
        return nms(out, 0.5)


class LivePrivacy(_Yolo):
    """Same job as Privacy, about ten times faster, with a very low threshold because a miss matters more than extra blur.
    The larger model checks every saved image again once the results are ready (video.recheck_privacy)."""
    IDS = [0, 1, 2, 3, 5, 7]  # COCO: person, bicycle, car, motorcycle, bus, truck

    def __init__(self, threads: int | None = None, threshold: float = 0.03):
        super().__init__("private", 640, threads or settings.cpu_threads)
        self.thr = threshold

    def regions(self, bgr: np.ndarray):
        (logits, boxes), w, h = self.run(bgr)
        keep = logits[0][:, self.IDS].max(1) >= -np.log(1 / self.thr - 1)
        # the export divides by 640 whatever its input size is
        return Privacy.areas(boxes[0][keep] * np.array([640 / w, 640 / h, 640 / w, 640 / h]), bgr.shape[1], bgr.shape[0])

    def blur(self, bgr: np.ndarray) -> tuple[np.ndarray, int]:
        regs = self.regions(bgr)
        return cover(bgr, regs), len(regs)
