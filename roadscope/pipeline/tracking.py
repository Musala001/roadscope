"""Count each pothole once.

The camera moves forward, so a pothole slides down the frame and grows between samples. A plain
IoU tracker (as in the reference app) breaks one pothole into several IDs. This tracker:
  * carries each track along with the measured camera motion (motion.py), so shake and panning do not swap
    identities; where that could not be measured, it uses the track's own motion and growth,
  * matches with a cost that mixes IoU and size-normalised centre distance (Hungarian),
  * matches high-score detections first, then lets low-score ones extend existing tracks (ByteTrack idea),
  * merges fragments afterwards when one track ends where another begins.

It runs on stored per-frame detections, so changing sensitivity re-tracks in milliseconds without the model.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from scipy.optimize import linear_sum_assignment


@dataclass
class Obs:
    step: int          # index of the sampled frame
    frame: int         # frame number in the video
    t: float           # seconds
    box: tuple[float, float, float, float]
    score: float
    src: int = 1       # 1 the fast model, 2 RoadScope's own, 3 both


@dataclass
class Track:
    id: int
    obs: list[Obs] = field(default_factory=list)
    misses: int = 0
    vx: float = 0.0
    vy: float = 0.0
    growth: float = 1.0
    pos: tuple[float, float, float, float] | None = None  # last box carried forward by the camera motion
    path: dict[int, tuple] = field(default_factory=dict)   # where it should be, per step since last seen

    @property
    def last(self) -> Obs:
        return self.obs[-1]

    @property
    def hits(self) -> int:
        return len(self.obs)

    @property
    def peak(self) -> float:
        return max(o.score for o in self.obs)

    def predict(self, steps: int = 1) -> tuple[float, float, float, float]:
        x, y, w, h = self.last.box
        cx, cy = x + w / 2, y + h / 2
        g = self.growth ** steps
        cx, cy = cx + self.vx * steps, cy + self.vy * steps
        w, h = w * g, h * g
        return (cx - w / 2, cy - h / 2, w, h)

    def update(self, o: Obs) -> None:
        if self.obs:
            p = self.last
            gap = max(1, o.step - p.step)
            pcx, pcy = p.box[0] + p.box[2] / 2, p.box[1] + p.box[3] / 2
            ocx, ocy = o.box[0] + o.box[2] / 2, o.box[1] + o.box[3] / 2
            a = 0.6 if self.hits > 1 else 1.0  # smooth after the first estimate
            self.vx = a * (ocx - pcx) / gap + (1 - a) * self.vx
            self.vy = a * (ocy - pcy) / gap + (1 - a) * self.vy
            ratio = (max(o.box[2], 1) * max(o.box[3], 1)) / (max(p.box[2], 1) * max(p.box[3], 1))
            g = float(np.clip(ratio ** (0.5 / gap), 0.7, 1.6))
            self.growth = a * g + (1 - a) * self.growth
        self.obs.append(o)
        self.misses = 0
        self.pos = o.box
        self.path = {}

    def carry(self, step: int, m: list[float] | None) -> None:
        """Move the expected position on by one sample."""
        x, y, w, h = self.pos
        if m:
            cx, cy = x + w / 2, y + h / 2
            sx = max(1e-6, float(np.hypot(m[0], m[3])))
            sy = max(1e-6, float(np.hypot(m[1], m[4])))
            cx, cy = m[0] * cx + m[1] * cy + m[2], m[3] * cx + m[4] * cy + m[5]
            w, h = w * sx, h * sy
        else:
            cx, cy = x + w / 2 + self.vx, y + h / 2 + self.vy
            w, h = w * self.growth, h * self.growth
        self.pos = (cx - w / 2, cy - h / 2, w, h)
        self.path[step] = self.pos


def iou(a, b) -> float:
    ax2, ay2, bx2, by2 = a[0] + a[2], a[1] + a[3], b[0] + b[2], b[1] + b[3]
    ix = max(0.0, min(ax2, bx2) - max(a[0], b[0]))
    iy = max(0.0, min(ay2, by2) - max(a[1], b[1]))
    inter = ix * iy
    u = a[2] * a[3] + b[2] * b[3] - inter
    return 0.0 if u <= 0 else inter / u


def _cost(pred, box, max_d: float = 1.6) -> float:
    """Lower is better; >= 1e3 means 'cannot match'."""
    pw, ph = max(pred[2], 1.0), max(pred[3], 1.0)
    pcx, pcy = pred[0] + pw / 2, pred[1] + ph / 2
    bcx, bcy = box[0] + box[2] / 2, box[1] + box[3] / 2
    d = np.hypot(bcx - pcx, bcy - pcy) / max(pw, ph)
    size = (max(box[2], 1) * max(box[3], 1)) / (pw * ph)
    ov = iou(pred, box)
    if ov < 0.05 and d > max_d:
        return 1e3
    if not 0.25 <= size <= 4.0:
        return 1e3
    return (1.0 - ov) + 0.5 * min(d, 3.0) + 0.2 * abs(np.log(size))


@dataclass
class TrackerConfig:
    high: float = 0.35      # sensitivity: detections at/above start or continue tracks
    low_ratio: float = 0.5  # detections >= high*low_ratio may only continue an existing track
    max_misses: int = 5     # sampled frames a track may go unseen
    min_hits: int = 2       # observations needed to count a pothole
    single_hit_score: float = 0.75  # a pothole seen once is counted only if this confident
    own_hit_score: float = 0.35     # or if RoadScope's own model saw it: it looks at too few frames to see everything twice
    merge_gap: int = 8      # fragments up to this many samples apart may be merged


class Tracker:
    def __init__(self, cfg: TrackerConfig | None = None):
        self.cfg = cfg or TrackerConfig()
        self.active: list[Track] = []
        self.finished: list[Track] = []
        self._next = 1

    def _assign(self, tracks: list[Track], dets: list[Obs], max_d: float):
        if not tracks or not dets:
            return [], list(range(len(tracks))), list(range(len(dets)))
        c = np.array([[_cost(t.pos, d.box, max_d) for d in dets] for t in tracks])
        r, k = linear_sum_assignment(c)
        pairs = [(i, j) for i, j in zip(r, k) if c[i, j] < 1e3]
        mt = {i for i, _ in pairs}
        md = {j for _, j in pairs}
        return pairs, [i for i in range(len(tracks)) if i not in mt], [j for j in range(len(dets)) if j not in md]

    def step(self, step: int, frame: int, t: float, dets: list[tuple[tuple[float, float, float, float], float]],
             motion: list[float] | None = None) -> None:
        for tr in self.active:
            tr.carry(step, motion)
        for tr in self.finished:  # keep carrying recently lost ones, so a fragment can still be joined on
            if step - tr.last.step <= self.cfg.merge_gap:
                tr.carry(step, motion)
        max_d = 0.7 if motion else 1.6  # measured camera motion allows a much tighter match
        hi = [Obs(step, frame, t, b, s, *src) for b, s, *src in dets if s >= self.cfg.high]
        lo = [Obs(step, frame, t, b, s, *src) for b, s, *src in dets if self.cfg.high * self.cfg.low_ratio <= s < self.cfg.high]
        pairs, un_t, un_d = self._assign(self.active, hi, max_d)
        for i, j in pairs:
            self.active[i].update(hi[j])
        rest = [self.active[i] for i in un_t]
        pairs2, un_t2, _ = self._assign(rest, lo, max_d)
        for i, j in pairs2:
            rest[i].update(lo[j])
        for i in un_t2:
            rest[i].misses += 1
        for j in un_d:
            tr = Track(self._next)
            self._next += 1
            tr.update(hi[j])
            self.active.append(tr)
        alive = []
        for tr in self.active:
            (self.finished if tr.misses > self.cfg.max_misses else alive).append(tr)
        self.active = alive

    def result(self) -> list[Track]:
        tracks = sorted(self.finished + self.active, key=lambda t: t.obs[0].step)
        tracks = merge_fragments(tracks, self.cfg.merge_gap)
        tracks = merge_nested(tracks)
        out = [t for t in tracks if t.hits >= self.cfg.min_hits or t.peak >= self.cfg.single_hit_score
               or any(o.src & 2 and o.score >= self.cfg.own_hit_score for o in t.obs)]
        for n, t in enumerate(out, 1):
            t.id = n
        return out


def merge_fragments(tracks: list[Track], gap: int) -> list[Track]:
    """Join track B onto track A when B starts shortly after A ends, close to where A was heading."""
    tracks = list(tracks)
    changed = True
    while changed:
        changed = False
        for a in tracks:
            best, best_c = None, 1e3
            for b in tracks:
                if b is a or b.obs[0].step <= a.last.step:
                    continue
                dt = b.obs[0].step - a.last.step
                if dt > gap:
                    continue
                c = _cost(a.path.get(b.obs[0].step) or a.predict(dt), b.obs[0].box)
                if c < 1.6 and c < best_c:
                    best, best_c = b, c
            if best is not None:
                for o in best.obs:
                    a.update(o)
                a.path = best.path
                tracks.remove(best)
                changed = True
                break
    return tracks


def _contain(a, b) -> float:
    ix = max(0.0, min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1]))
    small = min(a[2] * a[3], b[2] * b[3])
    return 0.0 if small <= 0 else ix * iy / small


def merge_nested(tracks: list[Track], contain: float = 0.7, min_shared: int = 2) -> list[Track]:
    """Two tracks that sit one inside the other in the same frames are one object seen as two boxes."""
    tracks = list(tracks)
    changed = True
    while changed:
        changed = False
        for a in tracks:
            fa = {o.step: o for o in a.obs}
            for b in tracks:
                if b is a:
                    continue
                shared = [(fa[o.step], o) for o in b.obs if o.step in fa]
                if len(shared) >= min_shared and np.mean([_contain(x.box, y.box) for x, y in shared]) > contain:
                    keep, drop = (a, b) if a.peak >= b.peak else (b, a)
                    have = {o.step for o in keep.obs}
                    keep.obs = sorted(keep.obs + [o for o in drop.obs if o.step not in have], key=lambda o: o.step)
                    tracks.remove(drop)
                    changed = True
                    break
            if changed:
                break
    return tracks


def run(samples: list[dict], cfg: TrackerConfig) -> list[Track]:
    """samples: [{step, frame, t, dets: [[x,y,w,h,score], ...]}] in time order."""
    tr = Tracker(cfg)
    for s in samples:
        tr.step(s["step"], s["frame"], s["t"], [((d[0], d[1], d[2], d[3]), *d[4:]) for d in s["dets"]], s.get("m"))
    return tr.result()


def _quality(o: Obs, frame_w: int, frame_h: int) -> float:
    """Confident, large, fully inside the picture and clear of the bonnet."""
    x, y, w, h = o.box
    area = (w * h) / (frame_w * frame_h)
    edge = 1.0
    m = 0.01
    if x < frame_w * m or y < frame_h * m or x + w > frame_w * (1 - m) or y + h > frame_h * (1 - m):
        edge = 0.55
    if y + h > frame_h * 0.92:
        edge *= 0.6
    return o.score * (area ** 0.25) * edge


def best_observation(track: Track, frame_w: int, frame_h: int) -> Obs:
    """The single best frame to show for this pothole."""
    return max(track.obs, key=lambda o: _quality(o, frame_w, frame_h))


def best_observations(tracks: list[Track], frame_w: int, frame_h: int, near: float = 0.85) -> dict[int, Obs]:
    """Best frame per track, using few distinct frames: outlining costs far more per frame than per pothole.
    A track may use a frame another track uses if it looks at least `near` as good there as in its own best frame."""
    options: dict[int, dict[int, Obs]] = {}
    for tr in tracks:
        q = {o.frame: (_quality(o, frame_w, frame_h), o) for o in tr.obs}
        top = max(v for v, _ in q.values())
        options[tr.id] = {f: o for f, (v, o) in q.items() if v >= near * top}
    left, out = set(options), {}
    while left:  # greedy cover: take the frame that serves most remaining potholes, best quality first on ties
        gain: dict[int, tuple[int, float]] = {}
        for i in left:
            for f, o in options[i].items():
                n, v = gain.get(f, (0, 0.0))
                gain[f] = (n + 1, v + _quality(o, frame_w, frame_h))
        f = max(gain, key=lambda k: gain[k])
        for i in [i for i in left if f in options[i]]:
            out[i] = options[i][f]
            left.discard(i)
    return out
