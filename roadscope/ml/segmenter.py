"""Pothole outlines with SAM 2.1 tiny (Apache-2.0), prompted by the detector's boxes.

Runs once per saved frame (each pothole's best frame). Every pothole box visible in that frame is
prompted against a single image encoding. Inference uses the onnx-community ONNX export through
OpenVINO, about 5x faster than PyTorch on CPUs without AVX.

If SAM's mask is implausible for the box, we store no outline and say so, rather than draw a shape
we do not trust.
"""
from __future__ import annotations

import os
import threading

import cv2
import numpy as np

SAM_REPO = os.environ.get("ROADSCOPE_SAM", "onnx-community/sam2.1-hiera-tiny-ONNX")
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)
N = 1024


def model_files() -> tuple[str, str]:
    """Real files (not cache symlinks): OpenVINO refuses external data outside the model's folder."""
    from huggingface_hub import snapshot_download

    from ..config import ROOT

    d = ROOT / "models" / "cache" / "sam2.1-hiera-tiny"
    names = ["onnx/vision_encoder.onnx", "onnx/vision_encoder.onnx_data",
             "onnx/prompt_encoder_mask_decoder.onnx", "onnx/prompt_encoder_mask_decoder.onnx_data"]
    if not all((d / n).exists() for n in names):
        snapshot_download(SAM_REPO, local_dir=str(d), allow_patterns=names + ["*.json"])
    return str(d / names[0]), str(d / names[2])


class Segmenter:
    _lock = threading.Lock()

    def __init__(self, threads: int = 2):
        import openvino as ov

        enc, dec = model_files()
        core = ov.Core()
        cfg = {"PERFORMANCE_HINT": "LATENCY", "INFERENCE_NUM_THREADS": threads}
        self.enc = core.compile_model(enc, "CPU", cfg)
        self.dec_model = core.read_model(dec)
        self.core, self.cfg = core, cfg
        self._dec_cache: dict[int, object] = {}
        self.model_id = SAM_REPO

    def _decoder(self):
        # Static shapes (one box per call) run faster in OpenVINO than fully dynamic ones.
        if 1 not in self._dec_cache:
            m = self.dec_model.clone()
            m.reshape({
                "input_points": [1, 1, 1, 2], "input_labels": [1, 1, 1], "input_boxes": [1, 1, 4],
                "image_embeddings.0": [1, 32, 256, 256], "image_embeddings.1": [1, 64, 128, 128],
                "image_embeddings.2": [1, 256, 64, 64],
            })
            self._dec_cache[1] = self.core.compile_model(m, "CPU", self.cfg)
        return self._dec_cache[1]

    def outlines(self, bgr: np.ndarray, boxes: list[tuple[float, float, float, float]]) -> list[list[list[int]] | None]:
        if not boxes:
            return []
        h, w = bgr.shape[:2]
        rgb = cv2.cvtColor(cv2.resize(bgr, (N, N), interpolation=cv2.INTER_LINEAR), cv2.COLOR_BGR2RGB)
        x = np.ascontiguousarray(((rgb.astype(np.float32) / 255.0 - MEAN) / STD).transpose(2, 0, 1)[None])
        sx, sy = N / w, N / h
        bx = np.array([[[b[0] * sx, b[1] * sy, (b[0] + b[2]) * sx, (b[1] + b[3]) * sy] for b in boxes]], np.float32)
        with self._lock:
            e = self.enc([x])
            emb = [e[self.enc.outputs[i]] for i in range(3)]
            dec = self._decoder()
            polys: list[list[list[int]] | None] = []
            for i, box in enumerate(boxes):  # the encoder ran once; the light decoder runs per box
                # A padding point (label -1) is required by the graph; it carries no information.
                r = dec({"input_points": np.zeros((1, 1, 1, 2), np.float32), "input_labels": -np.ones((1, 1, 1), np.int64),
                         "input_boxes": bx[:, i:i + 1], "image_embeddings.0": emb[0], "image_embeddings.1": emb[1],
                         "image_embeddings.2": emb[2]})
                iou = r[dec.output("iou_scores")][0, 0]
                k = int(np.argmax(iou))
                m = cv2.resize(r[dec.output("pred_masks")][0, 0, k], (w, h), interpolation=cv2.INTER_LINEAR) > 0
                polys.append(mask_to_polygon(m.astype(np.uint8), box))
        return polys


def mask_to_polygon(mask: np.ndarray, box: tuple[float, float, float, float]) -> list[list[int]] | None:
    x, y, w, h = box
    pad = 0.15
    x0, y0 = int(max(0, x - w * pad)), int(max(0, y - h * pad))
    x1, y1 = int(min(mask.shape[1], x + w * (1 + pad))), int(min(mask.shape[0], y + h * (1 + pad)))
    clip = np.zeros_like(mask)
    clip[y0:y1, x0:x1] = mask[y0:y1, x0:x1]
    contours, _ = cv2.findContours(clip, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    c = max(contours, key=cv2.contourArea)
    area = cv2.contourArea(c)
    box_area = max(1.0, w * h)
    # Plausibility: a pothole mask should fill a fair part of its box but not spill far outside it.
    if area < 0.12 * box_area or area > 1.25 * box_area:
        return None
    eps = max(1.0, 0.004 * cv2.arcLength(c, True))
    poly = cv2.approxPolyDP(c, eps, True)[:, 0, :]
    if len(poly) < 4:
        return None
    return [[int(px), int(py)] for px, py in poly]
