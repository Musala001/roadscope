// Everything heavy happens here, off the page's own thread, so the video keeps playing smoothly while it is analysed.
import { hideRegions, netFor, people, potholes, type Region, toInput } from "./nets.ts";
import type { Box } from "./tracking.ts";
import { CameraMotion, frameQuality, outlineOf, shrink } from "./vision.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
let ort: any, cv: any, camera: CameraMotion | null = null, using = "";
const nets = new Map<string, Promise<any>>();

function canvas(w: number, h: number) {
  const c = new OffscreenCanvas(w, h), g = c.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("This browser ran out of memory for pictures. Close other tabs and try again.");
  return [c, g] as const;
}
const jpeg = (c: OffscreenCanvas, quality: number) => c.convertToBlob({ type: "image/jpeg", quality });
const read = (src: CanvasImageSource, w: number, h: number) => { const [, g] = canvas(w, h); g.drawImage(src, 0, 0, w, h); return g.getImageData(0, 0, w, h); };

async function start() {
  if (cv) return;
  ort = await import(/* webpackIgnore: true */ `${self.location.origin}/ort/ort.webgpu.min.mjs` as string);
  ort.env.wasm.wasmPaths = `${self.location.origin}/ort/`;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  ort.env.logLevel = "error";
  const r = await fetch("/opencv.js");
  if (!r.ok) throw new Error("Part of RoadScope could not be downloaded. Check your connection and try again.");
  (0, eval)(await r.text());
  const lib = (self as any).cv;
  if (!lib.Mat) await new Promise<void>((ok) => { lib.onRuntimeInitialized = () => ok(); });
  cv = lib;
}

/** Open a network on the graphics chip, or on the processor when there is none or it turns out slower. */
async function open(net: { file: string; w: number; h: number }) {
  const r = await fetch(net.file);
  if (!r.ok) throw new Error("The detection model could not be downloaded. Check your connection and try again.");
  const bytes = new Uint8Array(await r.arrayBuffer());
  const make = async (ep: string) => {
    const s = await ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: "all" });
    const go = () => s.run({ [s.inputNames[0]]: new ort.Tensor("float32", new Float32Array(3 * net.w * net.h), [1, 3, net.h, net.w]) });
    await go();
    const t = performance.now();
    await go(); await go();
    return { s, ep, ms: (performance.now() - t) / 2 };
  };
  let best: any = null;
  if (!using || using === "webgpu") {
    try { if (await (navigator as any).gpu?.requestAdapter()) best = await make("webgpu"); } catch { best = null; }
  }
  if (!best || (!using && best.ms > 1500)) { // only a very slow graphics chip is worth comparing: opening a network twice takes seconds
    const cpu = await make("wasm");
    if (!best || cpu.ms < best.ms) { await best?.s.release?.(); best = cpu; } else await cpu.s.release?.();
  }
  using ||= best.ep;
  return best;
}
async function run(name: "pothole" | "private", src: CanvasImageSource, w: number, h: number) {
  const net = netFor(name, w, h);
  let s = nets.get(net.file);
  if (!s) { s = open(net); nets.set(net.file, s); s.catch(() => nets.delete(net.file)); }
  const { s: session } = await s, x = toInput(read(src, net.w, net.h).data, net.w, net.h);
  const o = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", x, [1, 3, net.h, net.w]) });
  return { net, o: session.outputNames.map((n: string) => o[n].data as Float32Array) as Float32Array[] };
}
async function private_(src: CanvasImageSource, w: number, h: number): Promise<Region[]> {
  const { net, o } = await run("private", src, w, h);
  return hideRegions(people(o[0], o[1], net), w, h);
}

function hide(g: OffscreenCanvasRenderingContext2D, regions: Region[]) {
  for (const [x0, y0, x1, y1] of regions) { // squeeze to one dot per 16 pixels and stretch back: the detail is gone for good
    const w = x1 - x0, h = y1 - y0;
    if (w < 2 || h < 2) continue;
    let tw = w, th = h, from: OffscreenCanvas = g.canvas, fx = x0, fy = y0;
    const goalW = Math.max(1, w >> 4), goalH = Math.max(1, h >> 4);
    while (tw > goalW || th > goalH) { // halving steps average every pixel in all browsers
      const nw = Math.max(goalW, tw >> 1), nh = Math.max(goalH, th >> 1), [m, q] = canvas(nw, nh);
      q.drawImage(from, fx, fy, tw, th, 0, 0, nw, nh);
      from = m; fx = fy = 0; tw = nw; th = nh;
    }
    g.imageSmoothingQuality = "high";
    g.drawImage(from, fx, fy, tw, th, x0, y0, w, h);
  }
}

const ops: Record<string, (a: any) => Promise<any>> = {
  async load({ w, h }) {
    await start();
    camera?.close(); camera = new CameraMotion(cv, 320, 160);
    const [c] = canvas(64, 64);
    await run("pothole", c, w, h); await run("private", c, w, h);
    const ms = async (n: "pothole" | "private") => Math.round((await nets.get(netFor(n, w, h).file)!).ms);
    return { using, ms: await ms("pothole"), hideMs: await ms("private") };
  },
  /** One frame of the playing video. */
  async look({ frame, own, people: hidden }: { frame: ImageBitmap; own: boolean; people: boolean }) {
    try {
      const { width: w, height: h } = frame, p = read(frame, 480, Math.round((480 * h) / w)), q = frameQuality(cv, p), m = camera!.step(p), s = w / 480;
      let dets: number[][] = [], regions: Region[] | null = null, small: Blob | null = null, full: Blob | null = null;
      if (!q) { const { net, o } = await run("pothole", frame, w, h); dets = potholes(o[0], net, w, h); }
      if (hidden) regions = await private_(frame, w, h);
      if ((own && !q) || dets.length) {
        const [c, g] = canvas(w, h);
        g.drawImage(frame, 0, 0);
        full = await jpeg(c, 0.92);
        if (own && !q) {
          const [d, k] = canvas(512, 512), t = shrink(cv, g.getImageData(0, 0, w, h), 512);
          k.putImageData(new ImageData(new Uint8ClampedArray(t.data), 512, 512), 0, 0);
          small = await jpeg(d, 0.95);
        }
      }
      return { q, m: m && [m[0], m[1], m[2] * s, m[3], m[4], m[5] * s].map((v) => Math.round(v * 1e5) / 1e5), dets, regions, small, full };
    } finally { frame.close(); }
  },
  /** One saved frame: outline its potholes, hide people and vehicles, and make the small copy for the second privacy check. */
  async finish({ blob, boxes }: { blob: Blob; boxes: Box[] }) {
    const b = await createImageBitmap(blob), [c, g] = canvas(b.width, b.height);
    g.drawImage(b, 0, 0);
    const p = g.getImageData(0, 0, b.width, b.height), outlines = boxes.map((x) => outlineOf(cv, p, x));
    const t = shrink(cv, p, 384), [d, k] = canvas(384, 384);
    k.putImageData(new ImageData(new Uint8ClampedArray(t.data), 384, 384), 0, 0);
    hide(g, await private_(b, b.width, b.height));
    b.close();
    return { outlines, jpeg: await jpeg(c, 0.88), small: await jpeg(d, 0.95) };
  },
  async cover({ blob, regions }: { blob: Blob; regions: number[][] }) {
    const b = await createImageBitmap(blob), [c, g] = canvas(b.width, b.height);
    g.drawImage(b, 0, 0); b.close();
    hide(g, hideRegions(regions, c.width, c.height));
    return jpeg(c, 0.88);
  },
};

let line: Promise<unknown> = Promise.resolve(); // strictly one at a time
self.onmessage = (e: MessageEvent) => {
  const { id, op, args } = e.data;
  line = line.then(() => ops[op](args)).then((value) => self.postMessage({ id, value }), (err) => self.postMessage({ id, error: err?.message || String(err) }));
};
