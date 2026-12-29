"""How the picture moved between two sampled frames (camera shake, panning and driving forward).

Tracks points of road texture from one frame to the next and fits one affine transform with RANSAC. The tracker
uses it to carry each known pothole to where it should now be, so a shaky camera does not swap identities.
Returns None when too few points agree (a cut, blur, a sharp turn): the tracker then falls back to the
pothole's own recent motion.
"""
from __future__ import annotations

import cv2
import numpy as np

WIDTH = 480
MIN_INLIERS = 30


class CameraMotion:
    def __init__(self):
        self.prev: np.ndarray | None = None
        self.scale = 1.0

    def step(self, bgr: np.ndarray) -> list[float] | None:
        """Affine [a, b, tx, c, d, ty] in source pixels mapping the previous sample onto this one."""
        s = WIDTH / bgr.shape[1]
        g = cv2.cvtColor(cv2.resize(bgr, (WIDTH, int(bgr.shape[0] * s)), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        prev, self.prev = self.prev, g
        if prev is None or prev.shape != g.shape:
            return None
        mask = np.zeros_like(prev)
        mask[int(prev.shape[0] * 0.25):] = 255  # the road, not the sky
        p0 = cv2.goodFeaturesToTrack(prev, 500, 0.005, 7, mask=mask)
        if p0 is None or len(p0) < MIN_INLIERS:
            return None
        lk = dict(winSize=(25, 25), maxLevel=4)
        p1, ok1, _ = cv2.calcOpticalFlowPyrLK(prev, g, p0, None, **lk)
        back, ok2, _ = cv2.calcOpticalFlowPyrLK(g, prev, p1, None, **lk)
        good = (ok1[:, 0] == 1) & (ok2[:, 0] == 1) & (np.linalg.norm((p0 - back)[:, 0], axis=1) < 1.5)
        if good.sum() < MIN_INLIERS:
            return None
        m, inl = cv2.estimateAffine2D(p0[good], p1[good], method=cv2.RANSAC, ransacReprojThreshold=4.0)
        if m is None or inl.sum() < MIN_INLIERS or inl.mean() < 0.35:
            return None
        if not 0.4 < np.linalg.det(m[:, :2]) < 2.5:
            return None
        return [round(float(v), 5) for v in (m[0, 0], m[0, 1], m[0, 2] / s, m[1, 0], m[1, 1], m[1, 2] / s)]
