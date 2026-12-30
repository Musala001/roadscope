"""Pothole outlines without a neural network: GrabCut inside the detector's box.

SAM 2.1 took about 30 seconds per frame on a small CPU. This separates the damaged surface from the road around it by
colour and texture edges, on a small crop, in a few hundredths of a second. If the shape is implausible for the box,
no outline is stored and the box is shown instead.
"""
from __future__ import annotations

import cv2
import numpy as np

CW, CH = 128, 96  # the crop is stretched to this size: distant potholes are wide and only a few pixels tall
SOURCE = "grabcut"


def outline(bgr: np.ndarray, box) -> list[list[int]] | None:
    h, w = bgr.shape[:2]
    x, y, bw, bh = box
    px, py = max(4, bw * 0.3), max(4, bh * 0.3)
    x0, y0 = int(max(0, x - px)), int(max(0, y - py))
    x1, y1 = int(min(w, x + bw + px)), int(min(h, y + bh + py))
    if x1 - x0 < 12 or y1 - y0 < 8 or bw < 8 or bh < 5:
        return None
    cw, ch = CW, CH
    kx, ky = cw / (x1 - x0), ch / (y1 - y0)
    crop = cv2.resize(bgr[y0:y1, x0:x1], (cw, ch), interpolation=cv2.INTER_AREA if x1 - x0 > cw else cv2.INTER_LINEAR)
    mask = np.full((ch, cw), cv2.GC_BGD, np.uint8)
    a, b = int((x - x0) * kx), int((y - y0) * ky)
    c, d = int((x + bw - x0) * kx), int((y + bh - y0) * ky)
    a, b, c, d = max(0, a), max(0, b), min(cw, c), min(ch, d)
    mask[b:d, a:c] = cv2.GC_PR_BGD
    centre, axes = ((a + c) // 2, (b + d) // 2), (max(2, int((c - a) * 0.46)), max(2, int((d - b) * 0.46)))
    cv2.ellipse(mask, centre, axes, 0, 0, 360, int(cv2.GC_PR_FGD), -1)
    cv2.ellipse(mask, centre, (max(1, axes[0] // 3), max(1, axes[1] // 3)), 0, 0, 360, int(cv2.GC_FGD), -1)
    cv2.setRNGSeed(0)
    try:
        cv2.grabCut(crop, mask, None, np.zeros((1, 65)), np.zeros((1, 65)), 2, cv2.GC_INIT_WITH_MASK)
    except cv2.error:
        return None
    m = np.isin(mask, (cv2.GC_FGD, cv2.GC_PR_FGD)).astype(np.uint8)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    m = cv2.morphologyEx(cv2.morphologyEx(m, cv2.MORPH_CLOSE, k), cv2.MORPH_OPEN, k)
    cs, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cs:
        return None
    best = max(cs, key=cv2.contourArea)
    if not 0.2 * (c - a) * (d - b) < cv2.contourArea(best) < 1.1 * (c - a) * (d - b):
        return None
    poly = cv2.approxPolyDP(best, 0.8, True)[:, 0, :]
    if len(poly) < 6:
        return None
    return [[int(round(x0 + p / kx)), int(round(y0 + q / ky))] for p, q in poly]


def outlines(bgr: np.ndarray, boxes) -> list[list[list[int]] | None]:
    return [outline(bgr, b) for b in boxes]
