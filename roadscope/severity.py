"""Severity grading.

Measured (LiDAR): the FAA / ASTM D6433 pothole grid of maximum depth x average diameter
(https://faapaveair.faa.gov/Help/Documents/severitylevels43.htm):

                      100-200 mm   200-450 mm   450-750 mm
    13-25 mm deep        Low          Low        Moderate
    25-50 mm deep        Low        Moderate       High
    > 50 mm deep       Moderate     Moderate       High

Over 750 mm across: 25 mm deep or less is Moderate, deeper is High. (The FAA method also converts
such holes into an equivalent count by area / 0.5 m2; we keep one physical pothole and would only
use that number for a PCI score.)

Video only: provisional, size only, and only when the video has a measured scale. RoadScope has no
calibrated video scale yet, so video detections are 'ungraded' unless a reviewer sets a grade.
"""
from __future__ import annotations

GRADES = ("high", "moderate", "low", "ungraded")
_GRID = {  # (depth band, diameter band) -> grade
    (0, 0): "low", (0, 1): "low", (0, 2): "moderate",
    (1, 0): "low", (1, 1): "moderate", (1, 2): "high",
    (2, 0): "moderate", (2, 1): "moderate", (2, 2): "high",
}


def measured(max_depth_mm: float | None, diameter_mm: float | None) -> tuple[str, str]:
    """Grade from LiDAR measurements. Returns (grade, basis text)."""
    if max_depth_mm is None or diameter_mm is None:
        return "ungraded", "Not measured"
    if max_depth_mm < 13 or diameter_mm < 100:
        return "ungraded", "Below the FAA/ASTM pothole size threshold (13 mm deep, 100 mm across)"
    if diameter_mm > 750:
        g = "moderate" if max_depth_mm <= 25 else "high"
        return g, "Measured · FAA/ASTM D6433 grid (over 750 mm across)"
    d = 0 if max_depth_mm <= 25 else 1 if max_depth_mm <= 50 else 2
    a = 0 if diameter_mm <= 200 else 1 if diameter_mm <= 450 else 2
    return _GRID[(d, a)], "Measured · FAA/ASTM D6433 depth × diameter grid"


def provisional_size_only(diameter_mm: float) -> tuple[str, str]:
    """Video with a measured scale only. Not used until a calibration error has been measured."""
    if diameter_mm < 100:
        return "ungraded", "Below 100 mm across"
    g = "low" if diameter_mm <= 200 else "moderate" if diameter_mm <= 450 else "high"
    return g, "Provisional · size only"


def effective(p: dict) -> str:
    return p.get("reviewer_severity") or p.get("severity") or "ungraded"
