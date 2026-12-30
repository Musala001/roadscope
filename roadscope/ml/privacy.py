"""Face and number-plate protection.

EgoBlur (two ~400 MB Faster R-CNN models) is far too slow for a CPU without AVX. Instead we detect
whole people and vehicles with RF-DETR Nano (COCO, Apache-2.0) and blur the entire region. That hides
faces and plates by covering their carriers. It over-blurs on purpose, and it is applied to every
image we store or show: best frames, thumbnails and live previews. Unblurred pixels only ever exist
in memory and inside the encrypted original video.

Known limit: very small or partly hidden people may be missed; those are rarely identifiable at the
frame sizes we store, but this is a limit, not a guarantee (stated on the privacy page).
"""
from __future__ import annotations

import threading

import cv2
import numpy as np

from ..config import ROOT

MODEL = ROOT / "models" / "cache" / "privacy-rfdetr-nano-coco" / "model.onnx"
# COCO category ids (the exported logits are indexed by category id)
PRIVATE = {1: "person", 2: "bicycle", 3: "car", 4: "motorcycle", 6: "bus", 8: "truck"}
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


class Privacy:
    _lock = threading.Lock()

    def __init__(self, threads: int = 2, threshold: float = 0.3):
        import openvino as ov

        if not MODEL.exists():
            raise FileNotFoundError("Privacy model missing. Run: .venv/bin/python scripts/setup_models.py")
        self.cm = ov.Core().compile_model(str(MODEL), "CPU", {"PERFORMANCE_HINT": "LATENCY", "INFERENCE_NUM_THREADS": threads})
        self.n = int(self.cm.inputs[0].shape[2])
        self.thr = threshold
        self.ids = np.array(sorted(PRIVATE))

    def regions(self, bgr: np.ndarray) -> list[tuple[int, int, int, int]]:
        h, w = bgr.shape[:2]
        x = ((cv2.cvtColor(cv2.resize(bgr, (self.n, self.n)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255 - MEAN) / STD)
        x = np.ascontiguousarray(x.transpose(2, 0, 1)[None])
        with self._lock:
            r = self.cm([x])
        boxes = r[self.cm.outputs[0]][0]
        p = 1.0 / (1.0 + np.exp(-r[self.cm.outputs[1]][0][:, self.ids]))
        return self.areas(boxes[p.max(1) >= self.thr], w, h)

    @staticmethod
    def areas(boxes: np.ndarray, w: int, h: int, m: float = 0.08) -> list[tuple[int, int, int, int]]:
        """Pixel areas to hide, with a margin, from rows of centre x, centre y, width, height (0..1)."""
        out = []
        for cx, cy, bw, bh in boxes.tolist():
            x0, y0, x1, y1 = (cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h
            # The recording vehicle's own dashboard/bonnet: touches the bottom edge and spans most of the width.
            if y1 >= h * 0.97 and (x1 - x0) >= w * 0.7:
                continue
            out.append((int(max(0, x0 - bw * w * m)), int(max(0, y0 - bh * h * m)),
                        int(min(w, x1 + bw * w * m)), int(min(h, y1 + bh * h * m))))
        return out

    def blur(self, bgr: np.ndarray) -> tuple[np.ndarray, int]:
        """Return a blurred copy and the number of regions covered."""
        regs = self.regions(bgr)
        return cover(bgr, regs), len(regs)


def cover(bgr: np.ndarray, regions) -> np.ndarray:
    out = bgr.copy()
    for x0, y0, x1, y1 in regions:
        if x1 - x0 < 2 or y1 - y0 < 2:
            continue
        # Pixelate then blur: irreversible and visually calm against the dark UI.
        small = cv2.resize(out[y0:y1, x0:x1], (max(1, (x1 - x0) // 16), max(1, (y1 - y0) // 16)), interpolation=cv2.INTER_AREA)
        out[y0:y1, x0:x1] = cv2.GaussianBlur(cv2.resize(small, (x1 - x0, y1 - y0), interpolation=cv2.INTER_NEAREST), (0, 0), 6)
    return out
