// A survey's point cloud, kept in this browser: read, measured, paired with the video's potholes, and cut into windows for the 3D view.
import type { Lidar } from "../api";
import type { Media } from "./media.ts";
import type { Candidate, Matched, Scanned } from "./scan.ts";
import * as db from "./store.ts";

export interface Scan extends Partial<Scanned> { id: string; filename: string; status: "queued" | "running" | "needs_crs" | "ready" | "failed" | "cancelled"; error: string | null; epsg_override: number | null; aligned: boolean | null; alignment: Record<string, unknown> | null }
export const HALF: [number, number] = [4, 2.6], SHOWN = 120_000, TILE = 10; // as in roadscope/lidar/core.py and tiles.py
const now = () => Date.now() / 1000;

export const scanOf = (sid: string) => db.readFile<Scan>(`${sid}/lidar/meta`);
const change = async (sid: string, v: Partial<Scan>) => { const s = await scanOf(sid); if (s) await db.writeFile(`${sid}/lidar/meta`, { ...s, ...v }); };
export const lidarOut = (s: Scan | undefined): Lidar | null => s ? { id: s.id, filename: s.filename, status: s.status, error: s.error, las_version: s.las_version ?? null, point_count: s.point_count ?? null, crs: s.crs ?? null, bounds: s.bounds ?? null,
  aligned: s.aligned, alignment: s.alignment, density_per_m2: s.density_per_m2 ?? null, noise_mm: s.noise_mm ?? null } : null;

export async function queueLidar(sid: string, kind: "lidar" | "match") {
  if ((await db.of("jobs", sid)).some((j) => j.kind === kind && (j.state === "queued" || (j.state === "running" && kind === "lidar")))) return;
  await db.put("jobs", { id: crypto.randomUUID(), survey_id: sid, kind, state: "queued", stage: "Waiting to start", progress: 0, error: null, created_at: now(), started_at: null, finished_at: null, cancel: false, sampled: 0, fps: null, feed: [] });
}
export async function addScan(sid: string, file: File) {
  for (const j of await db.of("jobs", sid)) if (j.kind === "lidar" && (j.state === "queued" || j.state === "running")) throw new Error("A point cloud is already being processed for this survey.");
  await db.removeFiles(`${sid}/lidar`);
  await db.writeFile(`${sid}/lidar/source`, file);
  await db.writeFile(`${sid}/lidar/meta`, { id: crypto.randomUUID(), filename: file.name, status: "queued", error: null, epsg_override: null, aligned: null, alignment: null } satisfies Scan);
  await queueLidar(sid, "lidar");
}
export async function setCrs(sid: string, epsg: number | null) {
  await change(sid, { epsg_override: epsg, status: "queued", error: null });
  await queueLidar(sid, "lidar");
}
/** After a new GPS track or a new count of the video: pair again with the scan this survey already has. */
export const pairAgain = async (sid: string) => { if ((await scanOf(sid))?.status === "ready") await queueLidar(sid, "match"); };

export async function lidarJob(media: Media, job: db.JobRow, stopped: () => Error) {
  const sid = job.survey_id, meta = await scanOf(sid), stop = new AbortController();
  if (!meta || (job.kind === "match" && meta.status !== "ready")) return;
  let gone = false;
  const watch = setInterval(() => void db.get("jobs", job.id).then((j) => { if (!j || j.cancel) { gone = true; stop.abort(); } }), 700);
  const say = (stage: string, progress: number) => void db.patch("jobs", job.id, { stage, progress });
  const tools = media.scanner(stop.signal);
  try {
    let s = meta as Scan;
    if (job.kind === "lidar") {
      const blob = await db.readFile<Blob>(`${sid}/lidar/source`);
      if (!blob) throw new Error("The scan file is no longer stored in this browser. Add it again.");
      await change(sid, { status: "running", error: null });
      await db.removeFiles(`${sid}/lidar/tiles`);
      const r = await tools.scan(blob, meta.epsg_override, { say, tile: async (name, data) => { if (!gone) await db.writeFile(`${sid}/lidar/tiles/${name}`, data); } });
      if (gone) throw stopped();
      if ("needs_crs" in r) { await change(sid, { status: "needs_crs", las_version: r.las_version, point_count: r.point_count }); return; }
      s = { ...meta, ...r, status: "ready", error: null };
    }
    say("Matching with the video", 0.98);
    const holes = (await db.holesOf(sid)).filter((p) => p.review_state !== "dismissed").map(({ id, code, lat, lon, measurement }) => ({ id, code, lat, lon, measurement }));
    const m: Matched = await tools.match(holes, { wkt: s.wkt!, candidates: s.candidates!, density_per_m2: s.density_per_m2!, noise_mm: s.noise_mm ?? null });
    if (gone || !(await db.get("surveys", sid))) throw stopped();
    for (const [id, v] of Object.entries(m.updates)) await db.patch("potholes", id, v);
    await db.writeFile(`${sid}/lidar/meta`, { ...s, aligned: m.alignment.aligned, alignment: m.alignment });
    if (job.kind === "lidar") await db.removeFile(`${sid}/lidar/source`); // the tiles hold every point: keeping both would double the space
  } catch (e) {
    if (gone) throw stopped();
    if (job.kind === "lidar") await change(sid, { status: "failed", error: (e as Error).message || "The scan could not be processed." });
    throw e;
  } finally { clearInterval(watch); tools.close(); }
}

export async function link(p: db.Hole, candidate: string | null) {
  const c = candidate ? (await scanOf(p.survey_id))?.candidates?.find((x) => x.id === candidate) : null;
  if (candidate && !c) throw new Error("That scan depression does not belong to this survey.");
  await db.patch("potholes", p.id, c ? c.linked : { measurement: null, severity: "ungraded", severity_basis: "No measured scale in this video, so size and severity are not measured" });
}

const height = (k: number[], x: number, y: number) => k[0] + k[1] * x + k[2] * y + (k.length > 3 ? k[3] * x * x + k[4] * x * y + k[5] * y * y : 0);
/** Real points around a pothole, as [x, y, z, height above the road in mm] relative to the middle of the window. Same as roadscope/lidar/tiles.py. */
export async function windowOf(sid: string, pothole: string | null) {
  const s = await scanOf(sid);
  if (s?.status !== "ready") throw new Error("The point cloud is not ready.");
  const holes = await db.holesOf(sid), linked = new Map<string, string>(), gone = new Set<string>(), me = holes.find((p) => p.id === pothole);
  for (const p of holes) { const c = p.measurement?.candidate_id; if (c) { if (p.review_state === "dismissed" && p !== me) gone.add(c); else linked.set(c, p.code); } } // a dismissed pothole's marking is not drawn
  const all = s.candidates!.filter((c) => linked.has(c.id) || !gone.has(c.id)), mine = all.find((c) => c.id === me?.measurement?.candidate_id);
  const at = mine ? { x: mine.x, y: mine.y, surface: mine.measure.surface } : s.rest;
  if (!at) throw new Error("There are no points to show.");
  const [ox, oy, oz] = s.origin!, [hx, hy] = HALF, x0 = at.x - ox, y0 = at.y - oy, parts: Float32Array[] = [];
  for (let i = Math.floor((x0 - hx) / TILE); i <= Math.floor((x0 + hx) / TILE); i++) for (let j = Math.floor((y0 - hy) / TILE); j <= Math.floor((y0 + hy) / TILE); j++) {
    const b = await db.readFile<ArrayBuffer>(`${sid}/lidar/tiles/${i}_${j}`);
    if (b) parts.push(new Float32Array(b));
  }
  let n = 0;
  const each = (f: (x: number, y: number, z: number) => void) => { for (const a of parts) for (let i = 0; i < a.length; i += 4) { const x = a[i] - x0, y = a[i + 1] - y0; if (Math.abs(x) <= hx && Math.abs(y) <= hy) f(x, y, a[i + 2]); } };
  each(() => { n++; });
  if (!n) throw new Error("No points around this location.");
  const sent = Math.min(n, SHOWN), out = new Float32Array(sent * 4), zs = new Float32Array(sent);
  let seen = 0, k = 0;
  each((x, y, z) => { if (Math.floor(((seen + 1) * sent) / n) > Math.floor((seen * sent) / n) && k < sent) { out.set([x, y, z, (z + oz - height(at.surface, x, y)) * 1000], k * 4); zs[k++] = z; } seen++; });
  const zc = zs.sort()[sent >> 1];
  for (let i = 0; i < sent; i++) out[i * 4 + 2] -= zc;
  const here = ([x, y]: number[]): [number, number] => [x - at.x, y - at.y], near = (c: Candidate) => Math.abs(c.x - at.x) < hx + 1 && Math.abs(c.y - at.y) < hy + 1;
  return { data: out, header: { center: [at.x, at.y, zc + oz] as [number, number, number], points_in_window: n, points_sent: sent, las_version: s.las_version!, crs: s.crs!, window_m: [hx * 2, hy * 2] as [number, number], pothole: me?.code ?? null,
    outline: mine ? mine.measure.outline.map(here) : null, section: mine ? { a: here(mine.measure.section.a), b: here(mine.measure.section.b) } : null,
    candidates: all.filter(near).map((c) => ({ id: c.id, xy: here([c.x, c.y]), linked_to: linked.get(c.id) ?? null, outline: c.measure.outline.map(here), depth_mm: c.measure.max_depth_mm })),
    all_candidates: all.map((c) => ({ id: c.id, linked_to: linked.get(c.id) ?? null, depth_mm: c.measure.max_depth_mm, volume_l: c.measure.volume_l })) } };
}
