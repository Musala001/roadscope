"""Pothole detector. Which model runs is chosen by one setting (ROADSCOPE_DETECTOR) that names an
entry in models/registry.json. Inference uses OpenVINO on CPU (works without AVX)."""
from __future__ import annotations

import json
import threading
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from ..config import ROOT, settings

REGISTRY = ROOT / "models" / "registry.json"
CACHE = ROOT / "models" / "cache"
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


@dataclass
class Detection:
    box: tuple[float, float, float, float]  # x, y, w, h in source pixels
    score: float


def registry() -> dict:
    return {k: v for k, v in json.loads(REGISTRY.read_text()).items() if not k.startswith("_")}


def model_info(model_id: str | None = None) -> dict:
    model_id = model_id or settings.detector
    reg = registry()
    if model_id not in reg:
        raise KeyError(f"Unknown detector '{model_id}'. Known: {', '.join(reg)}")
    info = dict(reg[model_id])
    info["id"] = model_id
    return info


def onnx_path(model_id: str) -> Path:
    return CACHE / model_id / "model.onnx"


def export_onnx(model_id: str) -> Path:
    """Download the checkpoint and export it to ONNX (needs torch + rfdetr; run once by scripts/setup_models.py)."""
    info = model_info(model_id)
    out = onnx_path(model_id)
    if out.exists():
        return out
    from huggingface_hub import hf_hub_download

    if info["kind"] == "dets6-onnx":  # published as ONNX: download and verify, nothing to export
        import hashlib
        import shutil

        got = Path(hf_hub_download(info["hf_repo"], info["hf_file"]))
        if hashlib.sha256(got.read_bytes()).hexdigest() != info["sha256"]:
            raise ValueError(f"The downloaded model file for '{model_id}' does not match its recorded checksum.")
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(got, out)
        return out
    import rfdetr  # heavy import, only at setup time

    cls = {"small": rfdetr.RFDETRSmall, "medium": rfdetr.RFDETRMedium, "nano": rfdetr.RFDETRNano}[info["variant"]]
    weights = hf_hub_download(info["hf_repo"], info["hf_file"])
    model = cls(pretrain_weights=weights, num_classes=len(info["class_names"]))
    out.parent.mkdir(parents=True, exist_ok=True)
    produced = model.export(output_dir=str(out.parent), format="onnx", shape=(info["resolution"], info["resolution"]), verbose=False)
    Path(produced).rename(out)
    return out


class Detector:
    _lock = threading.Lock()

    def __init__(self, model_id: str | None = None):
        import openvino as ov

        self.info = model_info(model_id)
        path = onnx_path(self.info["id"])
        if not path.exists():
            raise FileNotFoundError(
                f"Model file missing for '{self.info['id']}'. Run: .venv/bin/python scripts/setup_models.py"
            )
        core = ov.Core()
        self.compiled = core.compile_model(
            str(path), "CPU", {"PERFORMANCE_HINT": "LATENCY", "INFERENCE_NUM_THREADS": settings.cpu_threads}
        )
        self.n = int(self.compiled.inputs[0].shape[2])
        self.cls = int(self.info["pothole_class"])

    def _prep(self, bgr: np.ndarray) -> np.ndarray:
        rgb = cv2.cvtColor(cv2.resize(bgr, (self.n, self.n), interpolation=cv2.INTER_LINEAR), cv2.COLOR_BGR2RGB)
        x = rgb.astype(np.float32)
        if self.info["kind"] != "dets6-onnx":  # that format normalises inside the model
            x = (x / 255.0 - MEAN) / STD
        return np.ascontiguousarray(x.transpose(2, 0, 1)[None])

    def detect(self, bgr: np.ndarray, floor: float = 0.10) -> list[Detection]:
        """All pothole-class candidates with score >= floor (thresholding happens later, so the
        sensitivity slider can be changed without re-running the model)."""
        h, w = bgr.shape[:2]
        with self._lock:
            res = self.compiled([self._prep(bgr)])
        if self.info["kind"] == "dets6-onnx":  # rows of x1, y1, x2, y2 (0..1), score, class
            return nms([Detection((float(x0 * w), float(y0 * h), float((x1 - x0) * w), float((y1 - y0) * h)), float(sc))
                        for x0, y0, x1, y1, sc, c in res[self.compiled.outputs[0]][0] if sc >= floor and int(c) == self.cls], 0.6)
        boxes = res[self.compiled.outputs[0]][0]
        logits = res[self.compiled.outputs[1]][0]
        scores = 1.0 / (1.0 + np.exp(-logits[:, self.cls]))
        keep = np.where(scores >= floor)[0]
        out = []
        for q in keep:
            cx, cy, bw, bh = boxes[q]
            x0, y0 = (cx - bw / 2) * w, (cy - bh / 2) * h
            out.append(Detection((float(x0), float(y0), float(bw * w), float(bh * h)), float(scores[q])))
        return nms(out, 0.6)


def iou(a, b) -> float:
    ax2, ay2, bx2, by2 = a[0] + a[2], a[1] + a[3], b[0] + b[2], b[1] + b[3]
    ix = max(0.0, min(ax2, bx2) - max(a[0], b[0]))
    iy = max(0.0, min(ay2, by2) - max(a[1], b[1]))
    inter = ix * iy
    u = a[2] * a[3] + b[2] * b[3] - inter
    return 0.0 if u <= 0 else inter / u


def containment(a, b) -> float:
    """Share of the smaller box that lies inside the other."""
    ix = max(0.0, min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1]))
    small = min(a[2] * a[3], b[2] * b[3])
    return 0.0 if small <= 0 else ix * iy / small


def nms(dets: list[Detection], thr: float, contain: float = 0.8) -> list[Detection]:
    """DETR sometimes returns duplicate or nested boxes for one object: keep the most confident."""
    dets = sorted(dets, key=lambda d: -d.score)
    kept: list[Detection] = []
    for d in dets:
        if all(iou(d.box, k.box) < thr and containment(d.box, k.box) < contain for k in kept):
            kept.append(d)
    return kept
