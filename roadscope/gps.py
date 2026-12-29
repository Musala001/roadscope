"""Location tracks uploaded alongside a video (GPX, CSV or SRT subtitle logs).

We never invent a coordinate. A pothole gets a position only when its video time falls inside the
track's time span after the user's offset is applied. Outside the span it has no position.
"""
from __future__ import annotations

import csv
import datetime as dt
import io
import math
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass


@dataclass
class Point:
    t: float  # seconds; absolute epoch when the file has real timestamps, else seconds from track start
    lat: float
    lon: float


@dataclass
class TrackData:
    points: list[Point]
    absolute: bool
    source: str  # gpx | csv | srt

    def rel(self) -> list[Point]:
        t0 = self.points[0].t
        return [Point(p.t - t0, p.lat, p.lon) for p in self.points]


def _parse_time(s: str) -> float | None:
    s = s.strip()
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        pass
    try:
        d = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone.utc)
        return d.timestamp()
    except ValueError:
        return None


def _valid(lat: float, lon: float) -> bool:
    return -90 <= lat <= 90 and -180 <= lon <= 180 and not (lat == 0 and lon == 0)


def parse_gpx(data: bytes) -> TrackData:
    root = ET.fromstring(data)
    pts = []
    for el in root.iter():
        if el.tag.endswith("trkpt") or el.tag.endswith("rtept"):
            t = next((c.text for c in el if c.tag.endswith("time")), None)
            ts = _parse_time(t or "")
            lat, lon = float(el.get("lat")), float(el.get("lon"))
            if ts is not None and _valid(lat, lon):
                pts.append(Point(ts, lat, lon))
    if len(pts) < 2:
        raise ValueError("The GPX file has fewer than two timed track points.")
    return TrackData(sorted(pts, key=lambda p: p.t), True, "gpx")


def parse_csv(data: bytes) -> TrackData:
    text = data.decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise ValueError("The CSV file has no header row.")
    cols = {c.lower().strip(): c for c in reader.fieldnames}

    def pick(*names):
        return next((cols[n] for n in names if n in cols), None)

    ct = pick("time", "timestamp", "datetime", "t", "seconds", "video_time")
    cla = pick("lat", "latitude")
    clo = pick("lon", "lng", "long", "longitude")
    if not (ct and cla and clo):
        raise ValueError("The CSV needs time, latitude and longitude columns (e.g. time,lat,lon).")
    pts, absolute = [], None
    for r in reader:
        ts = _parse_time(r[ct] or "")
        try:
            lat, lon = float(r[cla]), float(r[clo])
        except (TypeError, ValueError):
            continue
        if ts is None or not _valid(lat, lon):
            continue
        is_abs = ts > 1e8
        absolute = is_abs if absolute is None else absolute
        pts.append(Point(ts, lat, lon))
    if len(pts) < 2:
        raise ValueError("The CSV file has fewer than two usable rows.")
    return TrackData(sorted(pts, key=lambda p: p.t), bool(absolute), "csv")


_SRT_TIME = re.compile(r"(\d+):(\d+):(\d+)[,.](\d+)\s*-->")
_SRT_LAT = re.compile(r"latitude\s*:\s*([-\d.]+)", re.I)
_SRT_LON = re.compile(r"longi?tude\s*:\s*([-\d.]+)", re.I)
_SRT_GPS = re.compile(r"GPS\s*\(\s*([-\d.]+)\s*,\s*([-\d.]+)", re.I)  # older DJI: GPS(lon,lat,alt)


def parse_srt(data: bytes) -> TrackData:
    text = data.decode("utf-8", errors="replace")
    pts = []
    for block in re.split(r"\n\s*\n", text):
        m = _SRT_TIME.search(block)
        if not m:
            continue
        h, mi, s, ms = map(int, m.groups())
        t = h * 3600 + mi * 60 + s + ms / 1000
        la, lo = _SRT_LAT.search(block), _SRT_LON.search(block)
        if la and lo:
            lat, lon = float(la.group(1)), float(lo.group(1))
        else:
            g = _SRT_GPS.search(block)
            if not g:
                continue
            lon, lat = float(g.group(1)), float(g.group(2))
        if _valid(lat, lon):
            pts.append(Point(t, lat, lon))
    if len(pts) < 2:
        raise ValueError("No positions found in the subtitle file.")
    return TrackData(pts, False, "srt")


def parse(filename: str, data: bytes) -> TrackData:
    name = filename.lower()
    if name.endswith(".gpx"):
        return parse_gpx(data)
    if name.endswith(".csv"):
        return parse_csv(data)
    if name.endswith(".srt"):
        return parse_srt(data)
    raise ValueError("Track files must be .gpx, .csv or .srt")


def haversine_m(a: Point, b: Point) -> float:
    r = 6371008.8
    p1, p2 = math.radians(a.lat), math.radians(b.lat)
    dp, dl = p2 - p1, math.radians(b.lon - a.lon)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


class Aligned:
    """A track expressed in video time: video_t = track_rel_t - offset_s."""

    def __init__(self, track: TrackData, offset_s: float = 0.0):
        rel = track.rel()
        self.pts = [Point(p.t - offset_s, p.lat, p.lon) for p in rel]
        self.cum = [0.0]
        for a, b in zip(self.pts, self.pts[1:]):
            self.cum.append(self.cum[-1] + haversine_m(a, b))

    def _seg(self, t: float) -> int | None:
        if t < self.pts[0].t or t > self.pts[-1].t:
            return None
        lo, hi = 0, len(self.pts) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if self.pts[mid].t <= t:
                lo = mid
            else:
                hi = mid
        return lo

    def at(self, t: float) -> tuple[float, float, float] | None:
        """(lat, lon, metres along track) at video time t, or None outside the track."""
        i = self._seg(t)
        if i is None:
            return None
        a, b = self.pts[i], self.pts[min(i + 1, len(self.pts) - 1)]
        f = 0.0 if b.t == a.t else (t - a.t) / (b.t - a.t)
        seg = self.cum[min(i + 1, len(self.cum) - 1)] - self.cum[i]
        return a.lat + f * (b.lat - a.lat), a.lon + f * (b.lon - a.lon), self.cum[i] + f * seg

    def coverage_m(self, duration_s: float) -> float | None:
        t0, t1 = max(0.0, self.pts[0].t), min(duration_s, self.pts[-1].t)
        if t1 <= t0:
            return None
        a, b = self.at(t0), self.at(t1)
        return None if a is None or b is None else b[2] - a[2]

    def geojson_line(self, duration_s: float) -> list[list[float]]:
        return [[p.lon, p.lat] for p in self.pts if 0 <= p.t <= duration_s]
