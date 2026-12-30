// The two small networks that keep up with the video. Same steps as roadscope/ml/live.py. No browser features here, so tests can run it.
import { nms } from "./tracking.ts";
export type Region = [number, number, number, number]; // x0, y0, x1, y1 in pixels

/** Each network comes ready-cut in two shapes, so a wide and an upright video both use every pixel of it. */
export const NETS = { pothole: { wide: [576, 320], tall: [320, 576] }, private: { wide: [640, 384], tall: [384, 640] } } as const;
export const netFor = (name: keyof typeof NETS, w: number, h: number) => { const s = w >= h ? "wide" : "tall", [nw, nh] = NETS[name][s]; return { file: `/live/${name}-${nw}x${nh}.onnx`, w: nw, h: nh }; };

/** RGBA picture to the network's input: three planes, 0..1. */
export function toInput(rgba: ArrayLike<number>, w: number, h: number): Float32Array {
  const n = w * h, x = new Float32Array(3 * n);
  for (let i = 0, j = 0; i < n; i++, j += 4) { x[i] = rgba[j] / 255; x[n + i] = rgba[j + 1] / 255; x[2 * n + i] = rgba[j + 2] / 255; }
  return x;
}

/** Potholes as rows of x, y, w, h (pixels of the video), score, and 1 for "seen by the live model". */
export function potholes(o: ArrayLike<number>, net: { w: number; h: number }, w: number, h: number, floor = 0.1): number[][] {
  const n = o.length / 5, sx = w / net.w, sy = h / net.h, out: number[][] = [], r = (v: number) => Math.round(v * 10) / 10;
  for (let i = 0; i < n; i++) {
    const s = o[4 * n + i];
    if (s < floor) continue;
    const cx = o[i], cy = o[n + i], bw = o[2 * n + i], bh = o[3 * n + i];
    const x0 = Math.max(0, (cx - bw / 2) * sx), y0 = Math.max(0, (cy - bh / 2) * sy), x1 = Math.min(w, (cx + bw / 2) * sx), y1 = Math.min(h, (cy + bh / 2) * sy);
    if (x1 - x0 >= 2 && y1 - y0 >= 2) out.push([r(x0), r(y0), r(x1 - x0), r(y1 - y0), Math.round(s * 1e4) / 1e4, 1]);
  }
  return nms(out, 0.5);
}

const PRIVATE = [0, 1, 2, 3, 5, 7]; // COCO: person, bicycle, car, motorcycle, bus, truck
/** People and vehicles as centre x, centre y, width, height (0..1). The threshold is very low: a miss matters more than extra blur. */
export function people(logits: ArrayLike<number>, boxes: ArrayLike<number>, net: { w: number; h: number }, thr = 0.03): number[][] {
  const cut = -Math.log(1 / thr - 1), k = 80, out: number[][] = [], fx = 640 / net.w, fy = 640 / net.h; // the export divides by 640 whatever its size
  for (let i = 0; i < logits.length / k; i++) if (PRIVATE.some((c) => logits[i * k + c] >= cut)) out.push([boxes[i * 4] * fx, boxes[i * 4 + 1] * fy, boxes[i * 4 + 2] * fx, boxes[i * 4 + 3] * fy]);
  return out;
}

/** Where people and vehicles are, with a margin. The recording vehicle's own dashboard is left alone. */
export function hideRegions(regions: number[][], w: number, h: number): Region[] {
  const out: Region[] = [];
  for (const [cx, cy, bw, bh] of regions) {
    const x0 = (cx - bw / 2) * w, y0 = (cy - bh / 2) * h, x1 = (cx + bw / 2) * w, y1 = (cy + bh / 2) * h;
    if (y1 >= h * 0.97 && x1 - x0 >= w * 0.7) continue;
    out.push([Math.trunc(Math.max(0, x0 - bw * w * 0.08)), Math.trunc(Math.max(0, y0 - bh * h * 0.08)), Math.trunc(Math.min(w, x1 + bw * w * 0.08)), Math.trunc(Math.min(h, y1 + bh * h * 0.08))]);
  }
  return out;
}
