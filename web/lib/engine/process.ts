// The processing loop. The video plays at normal speed; each time the detector is free it takes the picture on screen, so
// analysis lasts as long as the video on any device (a slow one just analyses fewer pictures per second). Our own, larger
// model works on the server beside it. Then: count, outline, blur, save. Resumes from stored detections if the page was closed.
import { Aligned, parseTrack } from "./gps.ts";
import { lidarJob, pairAgain } from "./lidar.ts";
import type { Media } from "./media.ts";
import type { Region } from "./nets.ts";
import { autoReport, reportStale } from "./reports.ts";
import * as db from "./store.ts";
import { type Box, bestObservations, config, fuse, iou, nms, run as trackAll, type Sample, type Track, Tracker } from "./tracking.ts";

export const SAMPLE_S = 0.2, MODEL = "roadscope-live", SENSITIVITY = 0.3;
export const NO_SCALE = "No measured scale in this video, so size and severity are not measured";
const OWN_AT_ONCE = 2; // frames our own model may be looking at
export class Cancelled extends Error {}
const now = () => Date.now() / 1000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ask(path: string, body: Blob, ms = 30000): Promise<Response> {
  const r = await fetch(path, { method: "POST", body, headers: { "content-type": "image/jpeg" }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`The model service answered with an error (${r.status}).`);
  return r;
}
/** RoadScope's own model, on the server. */
async function second(small: Blob, w: number, h: number): Promise<number[][]> {
  const { dets } = (await (await ask("/api/detect", small)).json()) as { dets: number[][] };
  const r = (v: number) => Math.round(v * 10) / 10;
  return nms(dets.map(([a, b, c, d, s]) => [r(a * w), r(b * h), r((c - a) * w), r((d - b) * h), s, 2]));
}

/** What the screen draws while a video is analysed: the playing video, the potholes being followed and what to hide. Memory only. */
export interface Live { picture: CanvasImageSource | null; width: number; height: number; duration: number; t: number; at: number; tracks: Track[]; step: number; hidden: Region[]; hiddenKnown: boolean; own: number; using: string;
  /** On a slow device the video has moved on by the time a picture is analysed, so the analysed picture itself is shown, with its boxes in the right place. */
  slow: boolean; still: { picture: ImageBitmap; tracks: { box: Box; score: number }[] } | null }
export const live = new Map<string, Live>();
export const changedFrames = new Set<string>(); // potholes whose picture was blurred further after it was first shown

export async function processJob(media: Media, job: db.JobRow): Promise<(() => Promise<void>) | void> {
  const s = await db.get("surveys", job.survey_id);
  if (!s) throw new Cancelled();
  const sid = s.id, eyes = media.eyes();
  const check = async () => { const j = await db.get("jobs", job.id); if (!j || j.cancel) throw new Cancelled(); };
  const say = (v: Partial<db.JobRow>) => db.patch("jobs", job.id, v);
  await say({ stage: "Loading models" });
  await db.patch("surveys", sid, { status: "processing" });
  const samples = await db.samples(sid);
  let video = s.video, duration = s.duration_s || 0;

  if (job.kind === "video") {
    const file = await db.readFile(`${sid}/video`);
    if (!file) throw new Error("The original video is no longer stored in this browser, so it can't be processed.");
    const src = await media.open(file), stop = new AbortController();
    try {
      const { width: w, height: h } = src;
      video = { width: w, height: h, fps: 1 / SAMPLE_S, duration_s: src.duration }; duration = src.duration;
      await db.patch("surveys", sid, { video, duration_s: duration });
      const { using, hideMs } = await eyes.load(w, h);
      const seen = new Tracker(config(s.sensitivity)), feed = [...job.feed];
      samples.forEach((x) => seen.step(x));
      const first = samples.length, from = first ? (samples[first - 1].step + 1) * SAMPLE_S : 0, view: Live = { picture: src.picture, width: w, height: h, duration, t: from, at: 0, tracks: seen.active, step: 0, hidden: [], hiddenKnown: false, own: 0, using, slow: false, still: null };
      let last = first ? samples[first - 1].step : -1, busy: Promise<void> | null = null, failed: unknown = null, saved = now(), hiddenAt = -1e9;
      const began = now(), beside = new Set<Promise<void>>(), everyHidden = hideMs < 40 ? 0 : Math.min(4, (hideMs * 5) / 1000); // seconds between searches for people and vehicles: a fifth of the time at most
      live.set(sid, view);
      const one = async (t: number, step: number) => {
        const people = t - hiddenAt >= everyHidden, own = beside.size < OWN_AT_ONCE;
        const picture = await src.frame(), copy = view.slow ? await src.frame() : null, asked = performance.now();
        const r = await eyes.look(picture, own, people);
        view.slow = performance.now() - asked > (view.slow ? 250 : 400);
        const sample: Sample = { step, frame: step, t, q: r.q, m: r.m, dets: r.dets };
        if (r.dets.length) await db.writeFile(`${sid}/candidates/${step}`, r.full);
        samples.push(sample);
        if (r.small) {
          const p: Promise<void> = second(r.small, w, h).then(async (d) => {
            if (!sample.dets.length && d.length) await db.writeFile(`${sid}/candidates/${step}`, r.full);
            sample.dets = fuse(sample.dets, d); view.own++;
          }).catch(() => {}).finally(() => { beside.delete(p); }); // the live model carries on alone
          beside.add(p);
        }
        const before = new Set([...seen.active, ...seen.finished].filter((x) => x.hits > 1).map((x) => x.id));
        seen.step(sample);
        for (const x of seen.active) if (x.hits > 1 && !before.has(x.id) && feed.every((f) => f.track !== x.id)) feed.unshift({ track: x.id, t: Math.round(x.obs[0].t * 10) / 10, score: Math.round(x.peak * 1e3) / 1e3 });
        if (r.regions) { view.hidden = r.regions; view.hiddenKnown = true; hiddenAt = t; }
        Object.assign(view, { tracks: seen.active, step, at: t });
        view.still?.picture.close?.();
        view.still = copy ? { picture: copy as ImageBitmap, tracks: seen.active.filter((x) => x.last.step === step).map((x) => x.last) } : null;
        if (now() - saved > 2) {
          saved = now();
          await check();
          await db.writeFile(`${sid}/samples`, samples);
          await say({ progress: (0.95 * t) / duration, sampled: samples.length, feed: feed.slice(0, 50), fps: Math.round(((samples.length - first) / Math.max(0.1, now() - began)) * 10) / 10 });
        }
      };
      await say({ stage: "Detecting potholes" });
      await src.play(from, (t) => {
        view.t = t;
        const step = Math.floor(t / SAMPLE_S + 1e-6);
        if (busy || step <= last) return; // still working: the next free moment takes whatever is on screen then
        last = step;
        busy = one(t, step).catch((e) => { failed = e; stop.abort(); }).finally(() => { busy = null; });
      }, stop.signal);
      await busy;
      if (failed) throw failed;
      await Promise.race([Promise.all(beside), pause(4000)]); // the last answers from our own model
    } finally {
      stop.abort(); live.delete(sid); src.close();
      if (samples.length) await db.writeFile(`${sid}/samples`, samples).catch(() => {});
    }
  }
  if (!video || !samples.length) throw new Error("No readable frames were found in this video.");
  await check();
  await say({ stage: "Outlining potholes", progress: 0.95 });

  // ---- count, choose the clearest frames, outline, blur
  const fresh = (await db.get("surveys", sid)) || s, tracks = trackAll(samples, config(fresh.sensitivity)), { width: w, height: h } = video, best = bestObservations(tracks, w, h);
  const order = [...tracks].sort((a, b) => best.get(a.id)!.t - best.get(b.id)!.t), code = new Map(order.map((t, i) => [t.id, `PH-${String(i + 1).padStart(3, "0")}`]));
  const old = await db.holesOf(sid), frameNos = [...new Set(order.map((t) => best.get(t.id)!.frame))];
  const done = new Map<number, { ids: number[]; boxes: Box[]; outlines: ([number, number][] | null)[]; jpeg: Blob; small: Blob }>();
  for (const no of frameNos) {
    await check();
    const raw = await db.readFile(`${sid}/candidates/${no}`);
    if (!raw) throw new Error("The frames needed for this are no longer stored. Process the video again.");
    const shown = tracks.flatMap((t) => t.obs.filter((o) => o.frame === no).map((o) => [t.id, o.box] as const)), boxes = shown.map((x) => x[1]);
    done.set(no, { ids: shown.map((x) => x[0]), boxes, ...(await eyes.finish(raw, boxes)) });
    await say({ progress: 0.95 + (0.04 * done.size) / frameNos.length });
  }

  const files: [string, Blob][] = [];
  const holes: db.Hole[] = order.map((t, i) => {
    const o = best.get(t.id)!, d = done.get(o.frame)!, name = `${code.get(t.id)}.jpg`, mine = d.ids.indexOf(t.id);
    const was = old.find((p) => p.t_first <= t.last.t && t.obs[0].t <= p.t_last && t.obs.some((x) => Math.abs(x.t - p.t_best) < 0.01 && iou(x.box, p.box) > 0.3));
    files.push([name, d.jpeg]);
    return { id: crypto.randomUUID(), survey_id: sid, seq: i + 1, code: code.get(t.id)!, t_best: o.t, t_first: t.obs[0].t, t_last: t.last.t, hits: t.hits, confidence: t.peak, box: o.box,
      outline: d.outlines[mine], outline_source: d.outlines[mine] ? "grabcut" : null, frame_w: w, frame_h: h, lat: null, lon: null, loc_source: "none", loc_accuracy_m: null, along_m: null,
      ...(was?.measurement?.link === "manual" ? { severity: was.severity, severity_basis: was.severity_basis } : { severity: "ungraded" as const, severity_basis: NO_SCALE }), reviewer_severity: was?.reviewer_severity ?? null, review_state: was?.review_state ?? "pending", reviewed_at: was?.reviewed_at ?? null, dismissed_at: was?.dismissed_at ?? null,
      measurement: was?.measurement?.link === "manual" ? was.measurement : null, others_in_frame: d.ids.flatMap((id, k) => (id === t.id ? [] : [{ code: code.get(id)!, box: d.boxes[k], outline: d.outlines[k] }])) };
  });
  // a slow device analyses fewer pictures, spread over the whole video: what counts here is the time covered
  const covered = Math.min(duration, samples[samples.length - 1].t + 1), bad = (covered * samples.filter((x) => x.q).length) / samples.length;
  await check();
  await db.finish(sid, holes, files, { status: "ready", analysed_s: covered - bad, unusable_s: bad, error: null, updated_at: now() });
  await locate(sid);
  // Results are on screen. Now a larger model on the server looks for people and vehicles the quick one missed; it only ever adds blur.
  return async () => {
    for (const no of frameNos) {
      const d = done.get(no)!, { regions } = (await (await ask("/api/private-regions", d.small)).json()) as { regions: number[][] };
      if (!regions.length) continue;
      const jpeg = await eyes.cover(d.jpeg, regions);
      for (const p of holes.filter((_, i) => best.get(order[i].id)!.frame === no)) {
        if (!(await db.get("potholes", p.id))) return; // deleted or counted again meanwhile
        await db.writeFile(`${sid}/frames/${p.code}.jpg`, jpeg);
        changedFrames.add(p.id);
      }
      await reportStale(sid);
    }
  };
}

export async function loadTrack(s: db.Row): Promise<Aligned | null> {
  const text = s.track && (await db.readFile<string>(`${s.id}/track`));
  return text ? new Aligned(parseTrack(s.track!.filename, text), s.track_offset_s || 0) : null;
}
/** Give potholes their positions from the survey's track, if any. Never invents one. */
export async function locate(sid: string) {
  const s = await db.get("surveys", sid);
  if (!s) return;
  const a = await loadTrack(s);
  for (const p of await db.holesOf(sid)) {
    const at = a?.at(p.t_best);
    await db.patch("potholes", p.id, at ? { lat: at.lat, lon: at.lon, along_m: at.along, loc_source: s.track!.source } : { lat: null, lon: null, along_m: null, loc_source: a ? "outside_track" : "none" });
  }
  await db.patch("surveys", sid, { coverage_m: a && s.duration_s ? a.coverage(s.duration_s) : null, location_source: a ? s.track!.source : "none" });
  await pairAgain(sid);
}

/** Runs queued jobs one at a time. Only one tab at a time holds the lock; if it closes, another picks the work up. */
export async function serve(media: Media, stop?: AbortSignal) {
  for (const s of await db.all("surveys")) if (s.original_policy === "30d" && !s.original_deleted_at && s.original_expires_at && s.original_expires_at < now() && !["queued", "processing"].includes(s.status)) await db.removeOriginal(s.id);
  for (const s of await db.all("surveys")) if (s.status === "ready" && !s.reported) await autoReport(s); // surveys from before automatic reports
  while (!stop?.aborted) {
    const job = (await db.all("jobs")).filter((j) => j.state === "queued" || j.state === "running").sort((a, b) => a.created_at - b.created_at)[0];
    if (!job) { await pause(1000); continue; }
    let awake: { release(): Promise<void> } | undefined;
    try { awake = await (navigator as unknown as { wakeLock?: { request(k: string): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen"); } catch { /* not allowed: carry on */ }
    await db.patch("jobs", job.id, { state: "running", started_at: job.started_at ?? now() });
    const scan = job.kind === "lidar" || job.kind === "match";
    try {
      const after = scan ? await lidarJob(media, job, () => new Cancelled()) : await processJob(media, job);
      await db.patch("jobs", job.id, { state: "done", stage: "Finished", progress: 1, finished_at: now() });
      const s = await db.get("surveys", job.survey_id);
      if (s && !scan) await autoReport(s);
      if (!scan && s?.original_policy === "delete" && !s.original_deleted_at) await db.removeOriginal(s.id);
      await after?.().catch(() => {}); // without the server the quick blur stands
    } catch (e) { // shown to the user, never turned into an empty result
      const state = e instanceof Cancelled ? "cancelled" : "failed", error = state === "failed" ? (e as Error).message || "Processing stopped unexpectedly." : null;
      await db.patch("jobs", job.id, { state, stage: state === "failed" ? "Failed" : "Cancelled", error, finished_at: now() });
      if (!scan) await db.patch("surveys", job.survey_id, { status: state, error });
    } finally { live.delete(job.survey_id); await awake?.release().catch(() => {}); }
  }
}
