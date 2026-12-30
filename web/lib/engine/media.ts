// The browser side of reading a video: open it, play it, take frames from it, and talk to the worker that analyses them.
import type { Region } from "./nets.ts";
import type { Box } from "./tracking.ts";
export interface Look { q: string | null; m: number[] | null; dets: number[][]; regions: Region[] | null; small: Blob | null; full: Blob | null }
export interface Eyes {
  load(w: number, h: number): Promise<{ using: string; ms: number; hideMs: number }>;
  look(frame: unknown, own: boolean, people: boolean): Promise<Look>;
  finish(blob: Blob, boxes: Box[]): Promise<{ outlines: ([number, number][] | null)[]; jpeg: Blob; small: Blob }>;
  cover(blob: Blob, regions: number[][]): Promise<Blob>;
}
export interface Source {
  width: number; height: number; duration: number; picture: CanvasImageSource | null;
  /** Plays from a time to the end at normal speed, calling back for each picture shown. Pauses while the tab is hidden. */
  play(from: number, onPicture: (t: number) => void, stop: AbortSignal): Promise<void>;
  frame(): Promise<unknown>; close(): void;
}
export interface Media { open(b: Blob): Promise<Source>; eyes(): Eyes }

const MAX_SIDE = 1920;
let worker: Worker | null = null, next = 1;
const waiting = new Map<number, { ok(v: unknown): void; no(e: Error): void }>();
function call<T>(op: string, args: unknown, move: Transferable[] = []): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL("./live.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e) => { const { id, value, error } = e.data, w = waiting.get(id); waiting.delete(id); if (error) w?.no(new Error(error)); else w?.ok(value); };
    worker.onerror = () => { for (const w of waiting.values()) w.no(new Error("The detector stopped unexpectedly. Reload the page and try again.")); waiting.clear(); worker?.terminate(); worker = null; };
  }
  return new Promise<T>((ok, no) => { const id = next++; waiting.set(id, { ok: ok as (v: unknown) => void, no }); worker!.postMessage({ id, op, args }, move); });
}
const eyes: Eyes = {
  load: (w, h) => call("load", { w, h }),
  look: (frame, own, people) => call("look", { frame, own, people }, [frame as ImageBitmap]),
  finish: (blob, boxes) => call("finish", { blob, boxes }),
  cover: (blob, regions) => call("cover", { blob, regions }),
};

export const browserMedia: Media = {
  eyes: () => eyes,
  async open(blob) {
    const v = document.createElement("video"), url = URL.createObjectURL(blob);
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
    const close = () => { v.pause(); v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); };
    const wait = (event: string, ms: number, start?: () => void) => new Promise<void>((ok, no) => {
      const end = (f: () => void) => () => { clearTimeout(timer); v.removeEventListener(event, good); v.removeEventListener("error", bad); f(); };
      const good = end(ok), bad = end(() => no(new Error("This browser can't play this video. Export it as MP4 (H.264) and try again."))), timer = setTimeout(end(() => no(new Error("The video stopped responding while it was being read."))), ms);
      v.addEventListener(event, good); v.addEventListener("error", bad);
      start?.();
    });
    try {
      await wait("loadeddata", 60000, () => v.load());
      if (!Number.isFinite(v.duration)) { // recordings that don't state their length
        await wait("durationchange", 60000, () => { v.currentTime = 1e7; });
        await wait("seeked", 30000, () => { v.currentTime = 0; });
      }
      if (!v.videoWidth || !Number.isFinite(v.duration) || v.duration <= 0) throw new Error("No readable frames were found in this video.");
    } catch (e) { close(); throw e; }
    const s = Math.min(1, MAX_SIDE / Math.max(v.videoWidth, v.videoHeight)), width = Math.round(v.videoWidth * s), height = Math.round(v.videoHeight * s);
    return {
      width, height, duration: v.duration, picture: v, close,
      frame: () => (s < 1 ? createImageBitmap(v, { resizeWidth: width, resizeHeight: height }) : createImageBitmap(v)),
      async play(from, onPicture, stop) {
        if (Math.abs(v.currentTime - from) > 1e-3) await wait("seeked", 30000, () => { v.currentTime = from; });
        const show = () => { if (document.hidden) v.pause(); else if (!v.ended) v.play().catch(() => {}); };
        document.addEventListener("visibilitychange", show);
        let seen = performance.now(), watch = 0;
        try {
          await new Promise<void>((ok, no) => {
            const each = (t: number) => { seen = performance.now(); if (!stop.aborted) onPicture(t); };
            if (v.requestVideoFrameCallback) { const tick = (_: number, i: { mediaTime: number }) => { each(i.mediaTime); if (!stop.aborted) v.requestVideoFrameCallback(tick); }; v.requestVideoFrameCallback(tick); }
            v.addEventListener("ended", () => ok(), { once: true });
            v.addEventListener("error", () => no(new Error("The video could not be read to the end.")), { once: true });
            stop.addEventListener("abort", () => ok(), { once: true });
            let was = -1;
            watch = window.setInterval(() => {
              if (!v.requestVideoFrameCallback && v.currentTime !== was) { was = v.currentTime; each(was); }
              if (document.hidden) seen = performance.now();
              else if (performance.now() - seen > 30000) no(new Error("The video stopped responding while it was being read."));
            }, 60);
            if (!document.hidden) v.play().catch((e) => no(new Error(`The video could not be played: ${e.message}`)));
          });
        } finally { clearInterval(watch); document.removeEventListener("visibilitychange", show); v.pause(); }
      },
    };
  },
};
