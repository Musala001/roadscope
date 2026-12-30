// Count each pothole once. A line-for-line port of roadscope/pipeline/tracking.py; tests compare the two on real footage.
export type Box = [number, number, number, number]; // x, y, w, h
export interface Obs { step: number; frame: number; t: number; box: Box; score: number; src: number } // src: 1 the live model, 2 RoadScope's own, 3 both
export interface Sample { step: number; frame: number; t: number; q: string | null; m: number[] | null; dets: number[][] }
export interface Config { high: number; lowRatio: number; maxMisses: number; minHits: number; singleHitScore: number; ownHitScore: number; mergeGap: number }
export const config = (high: number): Config => ({ high, lowRatio: 0.5, maxMisses: 5, minHits: 2, singleHitScore: 0.75, ownHitScore: 0.35, mergeGap: 8 });

const clip = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export class Track {
  id: number; obs: Obs[] = []; misses = 0; vx = 0; vy = 0; growth = 1; pos: Box = [0, 0, 0, 0]; path = new Map<number, Box>();
  constructor(id: number) { this.id = id; }
  get last() { return this.obs[this.obs.length - 1]; }
  get hits() { return this.obs.length; }
  get peak() { return Math.max(...this.obs.map((o) => o.score)); }
  predict(steps: number): Box {
    const [x, y, w0, h0] = this.last.box, g = this.growth ** steps;
    const cx = x + w0 / 2 + this.vx * steps, cy = y + h0 / 2 + this.vy * steps, w = w0 * g, h = h0 * g;
    return [cx - w / 2, cy - h / 2, w, h];
  }
  update(o: Obs) {
    if (this.obs.length) {
      const p = this.last, gap = Math.max(1, o.step - p.step), a = this.hits > 1 ? 0.6 : 1;
      this.vx = (a * (o.box[0] + o.box[2] / 2 - (p.box[0] + p.box[2] / 2))) / gap + (1 - a) * this.vx;
      this.vy = (a * (o.box[1] + o.box[3] / 2 - (p.box[1] + p.box[3] / 2))) / gap + (1 - a) * this.vy;
      const ratio = (Math.max(o.box[2], 1) * Math.max(o.box[3], 1)) / (Math.max(p.box[2], 1) * Math.max(p.box[3], 1));
      this.growth = a * clip(ratio ** (0.5 / gap), 0.7, 1.6) + (1 - a) * this.growth;
    }
    this.obs.push(o); this.misses = 0; this.pos = o.box; this.path = new Map();
  }
  carry(step: number, m: number[] | null) {
    const [x, y, w0, h0] = this.pos;
    let cx = x + w0 / 2, cy = y + h0 / 2, w = w0, h = h0;
    if (m) {
      const sx = Math.max(1e-6, Math.hypot(m[0], m[3])), sy = Math.max(1e-6, Math.hypot(m[1], m[4]));
      [cx, cy] = [m[0] * cx + m[1] * cy + m[2], m[3] * cx + m[4] * cy + m[5]];
      w *= sx; h *= sy;
    } else { cx += this.vx; cy += this.vy; w *= this.growth; h *= this.growth; }
    this.pos = [cx - w / 2, cy - h / 2, w, h];
    this.path.set(step, this.pos);
  }
}

const overlap = (a: number[], b: number[]) =>
  Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
export function iou(a: number[], b: number[]) { const i = overlap(a, b), u = a[2] * a[3] + b[2] * b[3] - i; return u <= 0 ? 0 : i / u; }
export function contain(a: number[], b: number[]) { const s = Math.min(a[2] * a[3], b[2] * b[3]); return s <= 0 ? 0 : overlap(a, b) / s; }

/** DETR sometimes returns duplicate or nested boxes for one object: keep the most confident. */
export function nms(dets: number[][], thr = 0.6, inside = 0.8): number[][] {
  const kept: number[][] = [];
  for (const d of [...dets].sort((a, b) => b[4] - a[4])) if (kept.every((k) => iou(d, k) < thr && contain(d, k) < inside)) kept.push(d);
  return kept;
}

/** Merge what the two models saw in one frame. The same pothole found by both keeps its better box and score. */
export function fuse(live: number[][], own: number[][]): number[][] {
  const out = live.map((d) => [...d]);
  for (const d of own) {
    let i = -1, v = -1;
    out.forEach((o, k) => { const n = iou(o, d); if (n > v) { v = n; i = k; } });
    if (i >= 0 && (v >= 0.35 || contain(out[i], d) >= 0.8)) out[i] = [...(out[i][4] >= d[4] ? out[i] : d).slice(0, 5), 3];
    else out.push([...d.slice(0, 5), 2]);
  }
  return out;
}

const NO = 1e3;
function cost(pred: number[], box: number[], maxD = 1.6): number {
  const pw = Math.max(pred[2], 1), ph = Math.max(pred[3], 1);
  const d = Math.hypot(box[0] + box[2] / 2 - (pred[0] + pw / 2), box[1] + box[3] / 2 - (pred[1] + ph / 2)) / Math.max(pw, ph);
  const size = (Math.max(box[2], 1) * Math.max(box[3], 1)) / (pw * ph), ov = iou(pred, box);
  if ((ov < 0.05 && d > maxD) || !(size >= 0.25 && size <= 4)) return NO;
  return 1 - ov + 0.5 * Math.min(d, 3) + 0.2 * Math.abs(Math.log(size));
}

/** Minimum-cost assignment (Hungarian method with potentials). Returns [row, column] pairs. */
export function assign(c: number[][]): [number, number][] {
  if (c.length > c[0].length) return assign(c[0].map((_, j) => c.map((r) => r[j]))).map(([a, b]) => [b, a] as [number, number]).sort((a, b) => a[0] - b[0]);
  const n = c.length, m = c[0].length, u = Array(n + 1).fill(0), v = Array(m + 1).fill(0), p = Array(m + 1).fill(0), way = Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const min = Array(m + 1).fill(Infinity), used = Array(m + 1).fill(false);
    do {
      used[j0] = true;
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j++) if (!used[j]) {
        const cur = c[p[j0] - 1][j - 1] - u[p[j0]] - v[j];
        if (cur < min[j]) { min[j] = cur; way[j] = j0; }
        if (min[j] < delta) { delta = min[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else min[j] -= delta;
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const out: [number, number][] = [];
  for (let j = 1; j <= m; j++) if (p[j]) out.push([p[j] - 1, j - 1]);
  return out.sort((a, b) => a[0] - b[0]);
}

export class Tracker {
  cfg: Config; active: Track[] = []; finished: Track[] = []; private next = 1;
  constructor(cfg: Config) { this.cfg = cfg; }
  private match(tracks: Track[], dets: Obs[], maxD: number) {
    let pairs: [number, number][] = [];
    if (tracks.length && dets.length) {
      const c = tracks.map((t) => dets.map((d) => cost(t.pos, d.box, maxD)));
      pairs = assign(c).filter(([i, j]) => c[i][j] < NO);
    }
    const a = new Set(pairs.map((p) => p[0])), b = new Set(pairs.map((p) => p[1]));
    return { pairs, tracksLeft: tracks.filter((_, i) => !a.has(i)), detsLeft: dets.filter((_, j) => !b.has(j)) };
  }
  step(s: Sample) {
    for (const t of this.active) t.carry(s.step, s.m);
    for (const t of this.finished) if (s.step - t.last.step <= this.cfg.mergeGap) t.carry(s.step, s.m);
    const maxD = s.m ? 0.7 : 1.6, { high, lowRatio } = this.cfg;
    const all: Obs[] = s.dets.map((d) => ({ step: s.step, frame: s.frame, t: s.t, box: [d[0], d[1], d[2], d[3]], score: d[4], src: d[5] ?? 1 }));
    const hi = all.filter((o) => o.score >= high), lo = all.filter((o) => o.score >= high * lowRatio && o.score < high);
    const first = this.match(this.active, hi, maxD);
    for (const [i, j] of first.pairs) this.active[i].update(hi[j]);
    const second = this.match(first.tracksLeft, lo, maxD);
    for (const [i, j] of second.pairs) first.tracksLeft[i].update(lo[j]);
    for (const t of second.tracksLeft) t.misses++;
    for (const d of first.detsLeft) { const t = new Track(this.next++); t.update(d); this.active.push(t); }
    this.finished.push(...this.active.filter((t) => t.misses > this.cfg.maxMisses));
    this.active = this.active.filter((t) => t.misses <= this.cfg.maxMisses);
  }
  result(): Track[] {
    let tracks = [...this.finished, ...this.active].sort((a, b) => a.obs[0].step - b.obs[0].step);
    tracks = mergeNested(mergeFragments(tracks, this.cfg.mergeGap));
    const out = tracks.filter((t) => t.hits >= this.cfg.minHits || t.peak >= this.cfg.singleHitScore || t.obs.some((o) => (o.src & 2) !== 0 && o.score >= this.cfg.ownHitScore));
    out.forEach((t, i) => { t.id = i + 1; });
    return out;
  }
}

function mergeFragments(input: Track[], gap: number): Track[] {
  const tracks = [...input];
  for (let changed = true; changed;) {
    changed = false;
    for (const a of tracks) {
      let best: Track | null = null, bestC = NO;
      for (const b of tracks) {
        const dt = b.obs[0].step - a.last.step;
        if (b === a || dt <= 0 || dt > gap) continue;
        const c = cost(a.path.get(b.obs[0].step) || a.predict(dt), b.obs[0].box);
        if (c < 1.6 && c < bestC) { best = b; bestC = c; }
      }
      if (best) {
        for (const o of best.obs) a.update(o);
        a.path = best.path;
        tracks.splice(tracks.indexOf(best), 1);
        changed = true;
        break;
      }
    }
  }
  return tracks;
}

function mergeNested(input: Track[]): Track[] {
  const tracks = [...input];
  const one = (): boolean => {
    for (const a of tracks) {
      const fa = new Map(a.obs.map((o) => [o.step, o]));
      for (const b of tracks) {
        if (b === a) continue;
        const shared = b.obs.filter((o) => fa.has(o.step)).map((o) => contain(fa.get(o.step)!.box, o.box));
        if (shared.length < 2 || shared.reduce((x, y) => x + y, 0) / shared.length <= 0.7) continue;
        const [keep, drop] = a.peak >= b.peak ? [a, b] : [b, a], have = new Set(keep.obs.map((o) => o.step));
        keep.obs = [...keep.obs, ...drop.obs.filter((o) => !have.has(o.step))].sort((x, y) => x.step - y.step);
        tracks.splice(tracks.indexOf(drop), 1);
        return true;
      }
    }
    return false;
  };
  while (one());
  return tracks;
}

export function run(samples: Sample[], cfg: Config): Track[] {
  const t = new Tracker(cfg);
  for (const s of samples) t.step(s);
  return t.result();
}

function quality(o: Obs, fw: number, fh: number) {
  const [x, y, w, h] = o.box, m = 0.01;
  let edge = x < fw * m || y < fh * m || x + w > fw * (1 - m) || y + h > fh * (1 - m) ? 0.55 : 1;
  if (y + h > fh * 0.92) edge *= 0.6;
  return o.score * ((w * h) / (fw * fh)) ** 0.25 * edge;
}

/** Best frame per track, using few distinct frames, because outlining costs far more per frame than per pothole. */
export function bestObservations(tracks: Track[], fw: number, fh: number, near = 0.85): Map<number, Obs> {
  const options = new Map<number, Map<number, Obs>>();
  for (const t of tracks) {
    const q = new Map(t.obs.map((o) => [o.frame, [quality(o, fw, fh), o] as [number, Obs]]));
    const top = Math.max(...[...q.values()].map((v) => v[0]));
    options.set(t.id, new Map([...q].filter(([, v]) => v[0] >= near * top).map(([f, v]) => [f, v[1]])));
  }
  const left = new Set(options.keys()), out = new Map<number, Obs>();
  while (left.size) {
    const gain = new Map<number, [number, number]>();
    for (const i of left) for (const [f, o] of options.get(i)!) { const g = gain.get(f) || [0, 0]; gain.set(f, [g[0] + 1, g[1] + quality(o, fw, fh)]); }
    let bf = -1, bg: [number, number] = [0, 0];
    for (const [f, g] of gain) if (g[0] > bg[0] || (g[0] === bg[0] && g[1] > bg[1])) { bf = f; bg = g; }
    for (const i of [...left]) { const o = options.get(i)!.get(bf); if (o) { out.set(i, o); left.delete(i); } }
  }
  return out;
}
