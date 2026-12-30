export type Grade = "high" | "moderate" | "low" | "ungraded";
export type ReviewState = "pending" | "reviewed" | "dismissed";

export interface Job {
  id: string; kind: string; state: "queued" | "running" | "done" | "failed" | "cancelled"; stage: string; progress: number;
  error: string | null; created_at: number; started_at: number | null; finished_at: number | null;
  feed: { track: number; t: number; score: number }[]; timings: Record<string, number> | null; sampled: number | null;
  fps_processing: number | null;
}
export interface Lidar {
  id: string; filename: string; status: string; error: string | null; las_version: string | null; point_count: number | null;
  crs: string | null; bounds: number[] | null; aligned: boolean | null; alignment: Record<string, unknown> | null;
  density_per_m2: number | null; noise_mm: number | null;
}
export interface Survey {
  id: string; code: string; name: string; road: string; area: string; direction: string; lane: string; survey_date: string;
  start_station_km: number | null; status: "draft" | "queued" | "processing" | "ready" | "failed" | "cancelled";
  created_at: number; updated_at: number; original_policy: "30d" | "delete" | "keep"; original_expires_at: number | null;
  original_deleted_at: number | null; location_source: string; track_offset_s: number; coverage_m: number | null;
  analysed_s: number | null; unusable_s: number | null; duration_s: number | null; error: string | null; credit: string | null;
  model_id: string | null; sensitivity: number; is_example: boolean;
  counts: null | { potholes: number; dismissed: number; reviewed: number; high: number; moderate: number; low: number; ungraded: number };
  video: null | { width: number; height: number; fps: number; duration_s: number };
  lidar: Lidar | null; model: { id: string; label: string; credit: string } | null;
  job?: Job | null; has_preview?: boolean; preview_url?: string | null; track?: { filename: string; points: number; source: string } | null; can_reprocess?: boolean;
}
export interface Measurement {
  source: string; source_label: string; length_m: number | null; width_m: number | null; area_m2: number | null;
  max_depth_mm: number | null; volume_l: number | null; diameter_mm?: number | null;
  profile?: { d_m: number; depth_mm: number }[]; section?: { a: number[]; b: number[] }; uncertainty_mm?: number | null;
  quality?: string; candidate_id?: string; points?: number; link?: "auto" | "manual"; match_distance_m?: number | null;
}
export interface Pothole {
  id: string; survey_id: string; seq: number; code: string; t_best: number; t_first: number; t_last: number; hits: number;
  confidence: number; box: [number, number, number, number]; outline: [number, number][] | null; outline_source: string | null;
  frame_w: number; frame_h: number; lat: number | null; lon: number | null; loc_source: string; loc_accuracy_m: number | null;
  along_m: number | null; severity: Grade; severity_basis: string | null; reviewer_severity: Grade | null; review_state: ReviewState;
  reviewed_at: number | null; dismissed_at: number | null; measurement: Measurement | null;
  others_in_frame: { code: string; box: number[]; outline: [number, number][] | null }[] | null; frame_url: string | null; grade: Grade;
}
export interface PotholePage { items: Pothole[]; total: number; page: number; pages: number;
  all: { id: string; code: string; grade: Grade; review_state: ReviewState; lat: number | null; lon: number | null; t_best: number }[] }

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/** On the public website there is no processing server: the browser keeps the surveys and does the work (lib/engine). */
export const IN_BROWSER = !!process.env.NEXT_PUBLIC_SITE_ONLY;
async function engine() {
  const [local, media] = await Promise.all([import("./engine/local.ts"), import("./engine/media.ts")]);
  local.startEngine(media.browserMedia);
  return { ...local, media: media.browserMedia };
}
const asApiError = (e: unknown) => new ApiError((e as { status?: number }).status || 0, (e as Error)?.message || "Something went wrong in this browser.");

export interface Report { id: string; survey_id: string | null; kind: string; title: string; size: number; created_at: number; auto?: boolean | number }
/** A report's file, to show or to save. */
export async function reportBlob(id: string): Promise<{ blob: Blob; filename: string }> {
  if (IN_BROWSER) return api(`/reports/${id}/download`);
  const r = await api<Response>(`/reports/${id}/download`);
  return { blob: await r.blob(), filename: /filename="?([^";]+)/.exec(r.headers.get("content-disposition") || "")?.[1] || "report" };
}
export function saveBlob({ blob, filename }: { blob: Blob; filename: string }) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
export const saveReport = async (id: string) => saveBlob(await reportBlob(id));

export interface LidarWindow {
  center: [number, number, number]; points_in_window: number; points_sent: number; las_version: string; crs: string;
  window_m: [number, number]; pothole: string | null; outline: [number, number][] | null; section: { a: number[]; b: number[] } | null;
  candidates: { id: string; xy: [number, number]; linked_to: string | null; outline: [number, number][]; depth_mm: number }[];
  all_candidates: { id: string; linked_to: string | null; depth_mm: number; volume_l: number }[];
}
/** Points around a pothole for the 3D view: [x, y, z, mm above the road] each. */
export async function lidarWindow(survey: string, pothole?: string): Promise<{ data: Float32Array; header: LidarWindow }> {
  const path = `/surveys/${survey}/lidar/window${pothole ? `?pothole_id=${pothole}` : ""}`;
  if (IN_BROWSER) return api(path);
  const r = await api<Response>(path);
  return { header: JSON.parse(r.headers.get("X-Window") || "{}"), data: new Float32Array(await r.arrayBuffer()) };
}

export async function api<T = unknown>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  if (IN_BROWSER) { try { return (await (await engine()).localApi(path, init?.method, init?.json ?? init?.body)) as T; } catch (e) { throw asApiError(e); } }
  const opts: RequestInit = { credentials: "same-origin", cache: "no-store", ...init };
  if (init?.json !== undefined) {
    opts.body = JSON.stringify(init.json);
    opts.headers = { "content-type": "application/json", ...(init.headers || {}) };
  }
  let r: Response;
  try {
    r = await fetch(`/api${path}`, opts);
  } catch {
    throw new ApiError(0, "RoadScope's server is not reachable. Check that it is running.");
  }
  if (!r.ok) {
    let msg = `Request failed (${r.status}).`;
    try {
      const j = await r.json();
      if (typeof j.detail === "string") msg = j.detail;
      else if (Array.isArray(j.detail)) msg = j.detail.map((d: { msg: string }) => d.msg).join("; ");
      else if (j.error) msg = j.error;
    } catch { /* keep default */ }
    throw new ApiError(r.status, msg);
  }
  const ct = r.headers.get("content-type") || "";
  return (ct.includes("json") ? r.json() : (r as unknown)) as Promise<T>;
}

/** Chunked, resumable upload: survives dropped connections by asking the server how much it has. */
export async function uploadFile(surveyId: string, kind: "video" | "lidar", file: File,
  onProgress: (sent: number, total: number) => void, signal?: AbortSignal): Promise<void> {
  if (IN_BROWSER) {
    try { const e = await engine(); await (kind === "lidar" ? e.localScan(surveyId, file) : e.localVideo(e.media, surveyId, file)); } catch (e) { throw asApiError(e); }
    return;
  }
  const start = await api<{ upload_id: string; received: number; chunk_size: number }>("/uploads", {
    method: "POST", json: { survey_id: surveyId, kind, filename: file.name, size: file.size },
  });
  const id = start.upload_id;
  const chunk = start.chunk_size;
  let offset = 0;
  let failures = 0;
  while (offset < file.size) {
    if (signal?.aborted) throw new ApiError(0, "Upload cancelled.");
    const end = Math.min(offset + chunk, file.size);
    try {
      const r = await fetch(`/api/uploads/${id}?offset=${offset}`, { method: "PUT", body: file.slice(offset, end), credentials: "same-origin", signal });
      if (r.status === 409) {
        const j = await r.json();
        offset = j.received;
        continue;
      }
      if (!r.ok) {
        let msg = `Upload failed (${r.status}).`;
        try { const j = await r.json(); if (j.detail) msg = j.detail; } catch { /* default */ }
        throw new ApiError(r.status, msg);
      }
      offset = (await r.json()).received;
      failures = 0;
      onProgress(offset, file.size);
    } catch (e) {
      if (e instanceof ApiError || signal?.aborted) throw e;
      failures += 1;
      if (failures > 6) throw new ApiError(0, "The connection kept dropping, so the upload stopped. Try again: it will resume.");
      await new Promise((res) => setTimeout(res, 1500 * failures));
      const st = await api<{ received: number }>(`/uploads/${id}`);
      offset = st.received;
    }
  }
  await api(`/uploads/${id}/complete`, { method: "POST" });
}
