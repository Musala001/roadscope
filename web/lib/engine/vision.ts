// Picture maths with OpenCV: frame quality, camera motion and outlines. Ports of motion.py, video.py and outline.py.
import type { Box } from "./tracking.ts";
export interface Pixels { data: Uint8ClampedArray | Uint8Array; width: number; height: number } // RGBA
/* eslint-disable @typescript-eslint/no-explicit-any */
type CV = any;

function grey(cv: CV, p: Pixels, w: number, h: number, area: boolean) {
  const src = cv.matFromArray(p.height, p.width, cv.CV_8UC4, p.data), small = new cv.Mat(), g = new cv.Mat();
  cv.resize(src, small, new cv.Size(w, h), 0, 0, area ? cv.INTER_AREA : cv.INTER_LINEAR);
  cv.cvtColor(small, g, cv.COLOR_RGBA2GRAY);
  src.delete(); small.delete();
  return g;
}

/** Shrink a frame for the models exactly as the Python pipeline does. The browser's own smoothing shifts scores enough to change the count. */
export function shrink(cv: CV, p: Pixels, n: number): Pixels {
  const src = cv.matFromArray(p.height, p.width, cv.CV_8UC4, p.data), d = new cv.Mat();
  cv.resize(src, d, new cv.Size(n, n), 0, 0, cv.INTER_LINEAR);
  const data = new Uint8ClampedArray(d.data);
  src.delete(); d.delete();
  return { data, width: n, height: n };
}

/** "dark" or "blurred" when a frame can't be analysed, else null. */
export function frameQuality(cv: CV, p: Pixels): string | null {
  const g = grey(cv, p, 320, Math.trunc((320 * p.height) / p.width), false), lap = new cv.Mat(), mean = new cv.Mat(), sd = new cv.Mat();
  cv.Laplacian(g, lap, cv.CV_64F);
  cv.meanStdDev(lap, mean, sd);
  const blur = sd.data64F[0] ** 2, light = cv.mean(g)[0];
  for (const m of [g, lap, mean, sd]) m.delete();
  return light < 28 ? "dark" : blur < 12 ? "blurred" : null;
}

const MIN_INLIERS = 30;

/** How the picture moved between two sampled frames, as an affine transform, or null when too few points agree. */
export class CameraMotion {
  private prev: any = null; private cv: CV; private width: number; private points: number;
  /** The Python settings by default. The browser's OpenCV is far slower, so the live view uses a smaller picture and fewer points. */
  constructor(cv: CV, width = 480, points = 500) { this.cv = cv; this.width = width; this.points = points; }
  close() { this.prev?.delete(); this.prev = null; }
  step(p: Pixels): number[] | null {
    const cv = this.cv, s = this.width / p.width, g = grey(cv, p, this.width, Math.trunc(p.height * s), true), prev = this.prev;
    this.prev = g;
    if (!prev) return null;
    const bin: any[] = [prev], mat = (...a: any[]) => { const m = new cv.Mat(...a); bin.push(m); return m; };
    try {
      if (prev.rows !== g.rows || prev.cols !== g.cols) return null;
      const mask = mat(prev.rows, prev.cols, cv.CV_8UC1, new cv.Scalar(0)), top = Math.trunc(prev.rows * 0.25);
      mask.data.fill(255, top * prev.cols); // the road, not the sky
      const p0 = mat();
      cv.goodFeaturesToTrack(prev, p0, this.points, 0.005, 7, mask);
      if (p0.rows < MIN_INLIERS) return null;
      const p1 = mat(), back = mat(), ok1 = mat(), ok2 = mat(), err = mat(), side = this.width < 480 ? 17 : 25, win = new cv.Size(side, side);
      cv.calcOpticalFlowPyrLK(prev, g, p0, p1, ok1, err, win, 4);
      cv.calcOpticalFlowPyrLK(g, prev, p1, back, ok2, err, win, 4);
      const a: number[] = [], b: number[] = [];
      for (let i = 0; i < p0.rows; i++) {
        const x = p0.data32F[2 * i], y = p0.data32F[2 * i + 1];
        if (ok1.data[i] === 1 && ok2.data[i] === 1 && Math.hypot(x - back.data32F[2 * i], y - back.data32F[2 * i + 1]) < 1.5) { a.push(x, y); b.push(p1.data32F[2 * i], p1.data32F[2 * i + 1]); }
      }
      const n = a.length / 2;
      if (n < MIN_INLIERS) return null;
      const A = cv.matFromArray(n, 1, cv.CV_32FC2, a), B = cv.matFromArray(n, 1, cv.CV_32FC2, b), inl = mat();
      bin.push(A, B);
      const m = cv.estimateAffine2D(A, B, inl, cv.RANSAC, 4);
      bin.push(m);
      if (m.empty()) return null;
      const good = inl.data.reduce((x: number, y: number) => x + y, 0), d = m.data64F, det = d[0] * d[4] - d[1] * d[3];
      if (good < MIN_INLIERS || good / n < 0.35 || !(det > 0.4 && det < 2.5)) return null;
      return [d[0], d[1], d[2] / s, d[3], d[4], d[5] / s].map((v) => Math.round(v * 1e5) / 1e5);
    } finally { for (const m of bin) m.delete(); }
  }
}

const CW = 128, CH = 96; // distant potholes are wide and only a few pixels tall, so the crop is stretched to this size

/** The edge of the damage inside a detector box, by colour and texture (GrabCut), or null when the shape is implausible. Port of outline.py. */
export function outlineOf(cv: CV, p: Pixels, box: Box): [number, number][] | null {
  const [x, y, bw, bh] = box, w = p.width, h = p.height, px = Math.max(4, bw * 0.3), py = Math.max(4, bh * 0.3);
  const x0 = Math.trunc(Math.max(0, x - px)), y0 = Math.trunc(Math.max(0, y - py)), x1 = Math.trunc(Math.min(w, x + bw + px)), y1 = Math.trunc(Math.min(h, y + bh + py));
  const nw = x1 - x0, nh = y1 - y0;
  if (nw < 12 || nh < 8 || bw < 8 || bh < 5) return null;
  const kx = CW / nw, ky = CH / nh, cut = new Uint8Array(nw * nh * 4), bin: any[] = [];
  for (let r = 0; r < nh; r++) cut.set(p.data.subarray(((y0 + r) * w + x0) * 4, ((y0 + r) * w + x1) * 4), r * nw * 4);
  const mat = (m: any) => { bin.push(m); return m; };
  try {
    const src = mat(cv.matFromArray(nh, nw, cv.CV_8UC4, cut)), crop = mat(new cv.Mat()), rgb = mat(new cv.Mat());
    cv.resize(src, crop, new cv.Size(CW, CH), 0, 0, nw > CW ? cv.INTER_AREA : cv.INTER_LINEAR);
    cv.cvtColor(crop, rgb, cv.COLOR_RGBA2BGR);
    const a = Math.max(0, Math.trunc((x - x0) * kx)), b = Math.max(0, Math.trunc((y - y0) * ky)), c = Math.min(CW, Math.trunc((x + bw - x0) * kx)), d = Math.min(CH, Math.trunc((y + bh - y0) * ky));
    const mask = mat(new cv.Mat(CH, CW, cv.CV_8UC1, new cv.Scalar(cv.GC_BGD)));
    for (let r = b; r < d; r++) mask.data.fill(cv.GC_PR_BGD, r * CW + a, r * CW + c);
    const mid = new cv.Point((a + c) >> 1, (b + d) >> 1), ax = Math.max(2, Math.trunc((c - a) * 0.46)), ay = Math.max(2, Math.trunc((d - b) * 0.46));
    cv.ellipse(mask, mid, new cv.Size(ax, ay), 0, 0, 360, new cv.Scalar(cv.GC_PR_FGD), -1);
    cv.ellipse(mask, mid, new cv.Size(Math.max(1, Math.trunc(ax / 3)), Math.max(1, Math.trunc(ay / 3))), 0, 0, 360, new cv.Scalar(cv.GC_FGD), -1);
    const bg = mat(new cv.Mat()), fg = mat(new cv.Mat());
    cv.setRNGSeed(0);
    try { cv.grabCut(rgb, mask, new cv.Rect(0, 0, 1, 1), bg, fg, 2, cv.GC_INIT_WITH_MASK); } catch { return null; }
    for (let i = 0; i < CW * CH; i++) mask.data[i] = mask.data[i] === cv.GC_FGD || mask.data[i] === cv.GC_PR_FGD ? 1 : 0;
    const k = mat(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5))), list = mat(new cv.MatVector()), tree = mat(new cv.Mat()), one = mat(new cv.Mat()), two = mat(new cv.Mat());
    cv.morphologyEx(mask, one, cv.MORPH_CLOSE, k); cv.morphologyEx(one, two, cv.MORPH_OPEN, k);
    cv.findContours(two, list, tree, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    let best: any = null, area = 0;
    for (let i = 0; i < list.size(); i++) { const t = mat(list.get(i)), v = cv.contourArea(t); if (v > area) { best = t; area = v; } }
    const full = (c - a) * (d - b);
    if (!best || area <= 0.2 * full || area >= 1.1 * full) return null;
    const poly = mat(new cv.Mat());
    cv.approxPolyDP(best, poly, 0.8, true);
    if (poly.rows < 6) return null;
    return Array.from({ length: poly.rows }, (_, i) => [Math.round(x0 + poly.data32S[2 * i] / kx), Math.round(y0 + poly.data32S[2 * i + 1] / ky)] as [number, number]);
  } finally { for (const m of bin) m.delete(); }
}
