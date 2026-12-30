// Answers the same calls as the Python API (roadscope/api.py), from this browser's own storage.
import type { Grade, Job, Pothole, Survey } from "../api";
import { parseTrack } from "./gps.ts";
import { addScan, lidarOut, link, scanOf, setCrs, windowOf } from "./lidar.ts";
import type { Media } from "./media.ts";
import { changedFrames, loadTrack, locate, MODEL, SENSITIVITY, serve } from "./process.ts";
import { autoReport, reportFile, surveyFile } from "./reports.ts";
import * as db from "./store.ts";

export class LocalError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }
export const LIMITS = { max_video_mb: 500, max_video_minutes: 15, max_surveys: 10, max_concurrent_jobs: 1, max_lidar_mb: 500 };
const CREDIT = "Models: YOLO26 nano for potholes by sushant758 (Pothole-Detection-Project, Ultralytics YOLO, AGPL-3.0) and RoadScope RF-DETR Small, trained by RoadScope on Kaggle (based on RF-DETR by Roboflow, Apache-2.0).";
export const MODEL_INFO = { id: MODEL, label: "RoadScope live", credit: CREDIT, description: "A small YOLO26 network on every analysed frame, and RoadScope's own RF-DETR on as many as it can manage." };
const DAY = 86400, now = () => Date.now() / 1000;
const no = (status: number, m: string): never => { throw new LocalError(status, m); };

const frameUrls = new Map<string, string>(); // one per pothole id; ids change whenever a survey is counted again
async function frameUrl(p: db.Hole) {
  if (changedFrames.delete(p.id)) frameUrls.delete(p.id);
  let u = frameUrls.get(p.id);
  if (!u) { const b = await db.readFile(`${p.survey_id}/frames/${p.code}.jpg`); if (!b) return null; u = URL.createObjectURL(b); frameUrls.set(p.id, u); }
  return u;
}
const gradeOf = (p: db.Hole): Grade => p.reviewer_severity || p.severity || "ungraded";
const goneFrom = async (survey: string) => new Set((await db.holesOf(survey)).filter((p) => p.review_state === "dismissed").map((p) => p.code));
/** A dismissed pothole's marking goes from every picture it was drawn in. */
const holeOut = async (p: db.Hole, gone?: Set<string>): Promise<Pothole> => { const g = gone || (await goneFrom(p.survey_id)); return { ...p, others_in_frame: p.others_in_frame?.filter((o) => !g.has(o.code)) ?? null, grade: gradeOf(p), frame_url: await frameUrl(p) }; };

async function surveyOut(s: db.Row): Promise<Survey> {
  let counts: Survey["counts"] = null;
  if (s.status === "ready") {
    const ps = await db.holesOf(s.id), live = ps.filter((p) => p.review_state !== "dismissed"), g = (x: Grade) => live.filter((p) => gradeOf(p) === x).length;
    counts = { potholes: live.length, dismissed: ps.length - live.length, reviewed: live.filter((p) => p.review_state === "reviewed").length, high: g("high"), moderate: g("moderate"), low: g("low"), ungraded: g("ungraded") };
  }
  const j = await db.jobOf(s.id);
  return { ...s, counts, lidar: lidarOut(await scanOf(s.id)), model: MODEL_INFO, has_preview: false, preview_url: null, can_reprocess: !s.original_deleted_at && (await db.hasFile(`${s.id}/video`)),
    job: jobOut(j) };
}
const jobOut = (j: db.JobRow | null): Job | null => j && { id: j.id, kind: j.kind, state: j.state, stage: j.stage, progress: j.progress, error: j.error, created_at: j.created_at, started_at: j.started_at, finished_at: j.finished_at, feed: j.feed, timings: null, sampled: j.sampled, fps_processing: j.fps };
const need = async (id: string) => (await db.get("surveys", id)) || no(404, "This survey isn't in this browser. Surveys stay on the device where they were made.");
const queue = async (survey_id: string, kind: "video" | "retrack") => {
  if ((await db.of("jobs", survey_id)).some((j) => (j.kind === "video" || j.kind === "retrack") && (j.state === "queued" || j.state === "running"))) no(409, "This survey is already being processed.");
  const old = await db.jobOf(survey_id);
  await db.put("jobs", { id: crypto.randomUUID(), survey_id, kind, state: "queued", stage: "Waiting to start", progress: 0, error: null, created_at: now(), started_at: null, finished_at: null, cancel: false,
    sampled: old?.sampled || 0, fps: null, feed: kind === "video" ? old?.feed || [] : [] });
};

export interface Side { survey: Survey; metrics: { potholes: number | null; length_km: number | null; volume_l: number | null; volume_per_km: number | null; measured: number; total: number; with_gps: number }; route: [number, number][] | null; pins: unknown[] }
async function side(id: string | null): Promise<Side | null> {
  const s = id ? await db.get("surveys", id) : undefined;
  if (!s) return null;
  const ready = s.status === "ready", live = ready ? (await db.holesOf(s.id)).filter((p) => p.review_state !== "dismissed") : [], gps = live.filter((p) => p.lat != null);
  const vol = live.map((p) => p.measurement?.volume_l ?? null), litres = vol.length && vol.every((v) => v != null) ? vol.reduce((a, v) => a! + v!, 0) : null, km = ready && s.coverage_m ? s.coverage_m / 1000 : null; // a total only when every counted pothole was measured
  return { survey: await surveyOut(s), route: (await loadTrack(s))?.line(s.duration_s || 1e12) ?? null, pins: gps.map((p) => ({ id: p.id, code: p.code, lat: p.lat, lon: p.lon, grade: gradeOf(p) })),
    metrics: { potholes: ready ? live.length : null, length_km: km, volume_l: litres, volume_per_km: litres != null && km ? litres / km : null, measured: vol.filter((v) => v != null).length, total: live.length, with_gps: gps.length } };
}
interface Cmp { survey_a: string | null; survey_b: string | null; rate: number | null; currency: string }
const compare = async (): Promise<Cmp> => (await db.readFile<Cmp>("compare")) || { survey_a: null, survey_b: null, rate: null, currency: "ZAR" };

let serving = false;
export function startEngine(media: Media) {
  if (serving) return;
  serving = true;
  const go = () => serve(media).catch((e) => { console.error("processing loop stopped", e); setTimeout(() => { serving = false; startEngine(media); }, 5000); });
  if (navigator.locks) navigator.locks.request("roadscope-engine", go); else go();
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function localApi(path: string, method = "GET", body: any = undefined): Promise<any> {
  const u = new URL(path, "http://local"), q = u.searchParams, [a, id, b, c] = u.pathname.slice(1).split("/"), at = `${method} ${a}${id ? "/:id" : ""}${b ? `/${b}` : ""}`;
  if (path === "/compare/metrics") { const config = await compare(); return { config, a: await side(config.survey_a), b: await side(config.survey_b) }; }
  switch (at) {
    case "GET health": return { worker_online: true, mode: "browser" };
    case "GET workspace": return { surveys: (await db.all("surveys")).length, mode: "browser", limits: LIMITS, retention_days: null, original_retention_days: 30 };
    case "GET surveys": return Promise.all((await db.all("surveys")).sort((x, y) => y.created_at - x.created_at).map(surveyOut));
    case "POST surveys": {
      const l = await db.all("surveys");
      if (l.length >= LIMITS.max_surveys) no(409, `This browser already has ${l.length} surveys, the limit here. Delete one to add another.`);
      const t = now(), seq = Math.max(0, ...l.map((s) => Number(s.code.slice(3)))) + 1, text = (k: string) => String(body[k] || "").trim();
      const s: db.Row = { id: crypto.randomUUID(), code: `RS-${String(seq).padStart(3, "0")}`, name: text("name"), road: text("road"), area: text("area"), direction: text("direction"), lane: text("lane"), survey_date: text("survey_date"),
        start_station_km: Number.isFinite(body.start_station_km) ? body.start_station_km : null, status: "draft", created_at: t, updated_at: t, original_policy: body.original_policy || "30d", original_expires_at: null, original_deleted_at: null,
        location_source: "none", track_offset_s: 0, coverage_m: null, analysed_s: null, unusable_s: null, duration_s: null, error: null, credit: null, model_id: MODEL, sensitivity: SENSITIVITY, is_example: false, video: null, track: null };
      await db.put("surveys", s);
      return surveyOut(s);
    }
    case "GET surveys/:id": return surveyOut(await need(id));
    case "DELETE surveys/:id":
      for (const j of await db.of("jobs", id)) await db.patch("jobs", j.id, { cancel: true });
      await db.removeSurvey(id);
      return { deleted: id };
    case "PATCH surveys/:id": {
      const s = await need(id), v: Partial<db.Row> = {};
      if (body.track_offset_s != null) v.track_offset_s = body.track_offset_s;
      if (body.sensitivity != null && Math.abs(body.sensitivity - s.sensitivity) > 1e-6) {
        if (s.status !== "ready") no(409, "Sensitivity can be changed once processing has finished.");
        if (s.original_deleted_at) no(409, "The original video has been deleted, so potholes cannot be re-counted at a new sensitivity.");
        v.sensitivity = body.sensitivity;
      }
      await db.patch("surveys", id, { ...v, updated_at: now() });
      if (v.track_offset_s != null) await locate(id);
      if (v.sensitivity != null) { await queue(id, "retrack"); await db.patch("surveys", id, { status: "queued" }); }
      return surveyOut(await need(id));
    }
    case "POST surveys/:id/process":
      if (!(await db.hasFile(`${(await need(id)).id}/video`))) no(409, "There is no stored video to process for this survey.");
      await queue(id, "video");
      await db.patch("surveys", id, { status: "queued", error: null, updated_at: now() });
      return {};
    case "GET surveys/:id/potholes": {
      const s = await need(id), sev = q.get("severity") || "all", per = Number(q.get("per_page")) || 10;
      let l = s.status === "ready" ? await db.holesOf(id) : [];
      l = l.filter((p) => (sev === "dismissed") === (p.review_state === "dismissed") && (sev === "all" || sev === "dismissed" || gradeOf(p) === sev));
      const gone = await goneFrom(id), pages = Math.ceil(l.length / per), page = Math.max(1, Math.min(Number(q.get("page")) || 1, Math.max(1, pages)));
      return { items: await Promise.all(l.slice((page - 1) * per, page * per).map((p) => holeOut(p, gone))), total: l.length, page, pages,
        all: l.map((p) => ({ id: p.id, code: p.code, grade: gradeOf(p), review_state: p.review_state, lat: p.lat, lon: p.lon, t_best: p.t_best })) };
    }
    case "GET surveys/:id/route": { const s = await need(id); return { coordinates: (await loadTrack(s))?.line(s.duration_s || 1e12) ?? null }; }
    case "POST surveys/:id/track": {
      const f = body.get("file") as File, offset = Number(body.get("offset_s")) || 0;
      await need(id);
      if (f.size > 50 * 1024 * 1024) no(413, "Track files can be up to 50 MB.");
      const text = await f.text();
      let t;
      try { t = parseTrack(f.name, text); } catch (e) { return no(422, `Could not read this track: ${(e as Error).message}`); }
      await db.writeFile(`${id}/track`, text);
      await db.patch("surveys", id, { track: { filename: f.name, points: t.points.length, source: t.source }, track_offset_s: offset });
      await locate(id);
      return surveyOut(await need(id));
    }
    case "GET surveys/:id/lidar": {
      await need(id);
      if (c === "window") return windowOf(id, q.get("pothole_id"));
      return { lidar: lidarOut(await scanOf(id)), job: jobOut(await db.jobOf(id, true)), candidates: (await scanOf(id))?.candidates || [] };
    }
    case "POST surveys/:id/lidar": await need(id); await setCrs(id, c === "retry" ? (await scanOf(id))?.epsg_override ?? null : Number(body.get("epsg"))); return {};
    case "POST potholes/:id/lidar-link": await link((await db.get("potholes", id)) || no(404, "Pothole not found."), body.candidate_id); return holeOut((await db.get("potholes", id))!);
    case "POST jobs/:id/cancel": {
      const j = (await db.get("jobs", id)) || no(404, "Job not found.");
      await db.patch("jobs", id, j.state === "queued" ? { state: "cancelled", stage: "Cancelled", cancel: true, finished_at: now() } : { cancel: true, stage: "Cancelling" });
      if (j.state === "queued") await db.patch("surveys", j.survey_id, { status: "cancelled" });
      return { ok: true };
    }
    case "GET potholes/:id": return holeOut((await db.get("potholes", id)) || no(404, "Pothole not found."));
    case "PATCH potholes/:id": {
      const v: Partial<db.Hole> = {}, st = body.review_state, g = body.reviewer_severity;
      if (st) Object.assign(v, { review_state: st, dismissed_at: st === "dismissed" ? now() : null }, st === "reviewed" ? { reviewed_at: now() } : st === "pending" ? { reviewed_at: null } : {});
      if (g) v.reviewer_severity = g === "clear" ? null : g;
      if (!(await db.patch("potholes", id, v))) no(404, "Pothole not found.");
      return holeOut((await db.get("potholes", id))!);
    }
    case "PUT compare": {
      const cur = await compare();
      await db.writeFile("compare", { survey_a: body.survey_a ?? null, survey_b: body.survey_b ?? null, currency: body.currency || "ZAR", rate: body.clear_rate ? null : (body.rate ?? cur.rate) });
      return compare();
    }
    case "GET reports": return (await db.all("reports")).sort((x, y) => y.created_at - x.created_at);
    case "POST reports": {
      const id = crypto.randomUUID(), stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
      let blob: Blob, title: string, filename: string, survey_id: string | null = null;
      if (body.kind === "compare_pdf") {
        const R = await import("./report.ts"), k = await compare(), x = await side(k.survey_a), y = await side(k.survey_b);
        if (!x || !y) return no(409, "Choose two surveys to compare first.");
        blob = await R.comparePdf(x, y, k); title = `Compare ${x.survey.code} vs ${y.survey.code} · PDF`; filename = `compare-${x.survey.code}-${y.survey.code}-${stamp}.pdf`;
      } else {
        const s = await need(body.survey_id), csv = body.kind === "csv";
        if (s.status !== "ready") no(409, "Reports can be made once processing has finished successfully.");
        if (body.auto) return autoReport(s);
        survey_id = s.id;
        blob = await surveyFile(s, csv, body.include_dismissed);
        title = `${s.code} · ${s.name} · ${csv ? "CSV" : "PDF"}`; filename = `${s.code}-${csv ? "detections" : "report"}-${stamp}.${csv ? "csv" : "pdf"}`;
      }
      const r: db.ReportRow = { id, survey_id, kind: body.kind, title, size: blob.size, created_at: now(), filename };
      await db.writeFile(`reports/${id}`, blob);
      await db.put("reports", r);
      return r;
    }
    case "GET reports/:id": return (await db.get("reports", id)) || no(404, "This report isn't in this browser.");
    case "GET reports/:id/download": {
      const r = (await db.get("reports", id)) || no(404, "This report isn't in this browser.");
      return { blob: (await reportFile(r)) || no(410, "This report file is no longer stored."), filename: r.filename };
    }
    case "DELETE reports/:id": await db.del("reports", id); await db.removeFile(`reports/${id}`); return { deleted: id };
  }
  return no(501, "This isn't available on this website.");
}

/** Take a video into this browser's storage and queue it. Nothing is uploaded. */
export async function localVideo(media: Media, surveyId: string, file: File): Promise<void> {
  const s = await need(surveyId);
  if (!/\.(mp4|mov|m4v|mkv|avi|webm)$/i.test(file.name)) no(415, "Videos must be MP4, MOV, M4V, MKV, AVI or WebM.");
  if (file.size > LIMITS.max_video_mb * 1024 * 1024) no(413, `Videos can be up to ${LIMITS.max_video_mb} MB here.`);
  const v = await media.open(file), { duration, width, height } = v;
  v.close();
  if (duration > LIMITS.max_video_minutes * 60 + 1) no(413, `Videos can be up to ${LIMITS.max_video_minutes} minutes long here. Cut it into shorter clips, one survey each.`);
  await navigator.storage?.persist?.().catch(() => false);
  await db.writeFile(`${s.id}/video`, file);
  await db.patch("surveys", s.id, { video: { width, height, fps: 4, duration_s: duration }, duration_s: duration, status: "queued", updated_at: now(), original_expires_at: s.original_policy === "30d" ? s.created_at + 30 * DAY : null });
  await queue(s.id, "video");
}

/** Take a point cloud into this browser's storage and queue it. Nothing is uploaded. */
export async function localScan(surveyId: string, file: File): Promise<void> {
  const s = await need(surveyId);
  if (s.status !== "ready") no(409, "Add the point cloud once the video has been processed.");
  if (!/\.(las|laz)$/i.test(file.name)) no(415, "Point clouds must be LAS or LAZ files.");
  if (file.size > LIMITS.max_lidar_mb * 1024 * 1024) no(413, `Point clouds can be up to ${LIMITS.max_lidar_mb} MB here. Cut out the stretch of road you need.`);
  await navigator.storage?.persist?.().catch(() => false);
  await addScan(s.id, file);
}
