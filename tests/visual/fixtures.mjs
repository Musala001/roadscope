// TEST ONLY fixtures reproducing the PNGs' sample values (see visual.mjs).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const media = (f) => fs.readFileSync(path.join(here, "fixture-media", f));
// ---------- fixtures (values copied from the PNGs; test only) ----------
const survey = {
  id: "fx", code: "RS-042", name: "SR-17 Pavement Survey", road: "KM 12.4–14.1", area: "Santa Clara County, CA", direction: "Northbound",
  lane: "1", survey_date: "2026-12-16", start_station_km: 12.4, status: "ready", created_at: 1, updated_at: 2, original_policy: "30d",
  original_expires_at: null, original_deleted_at: null, location_source: "gpx", track_offset_s: 0, coverage_m: 1700, analysed_s: 100,
  unusable_s: 0, duration_s: 100, error: null, credit: null, model_id: "x", sensitivity: 0.35, is_example: false,
  counts: { potholes: 12, dismissed: 0, reviewed: 1, high: 3, moderate: 5, low: 4, ungraded: 0 },
  video: { width: 998, height: 450, fps: 30, duration_s: 100 }, model: { id: "x", label: "Preview model", credit: "" },
  lidar: { id: "l", filename: "fx.laz", status: "ready", error: null, las_version: "1.4", point_count: 11754, crs: "EPSG:32610", bounds: null,
    aligned: true, alignment: null, density_per_m2: 2000, noise_mm: 3 },
  job: null, has_preview: false, track: { filename: "t.gpx", points: 10, source: "gpx" }, can_reprocess: true,
};
const prof = Array.from({ length: 30 }, (_, i) => { const d = (i / 29) * 0.86; const x = (d - 0.43) / 0.43; return { d_m: d, depth_mm: Math.max(0, 72 * (1 - x * x)) }; });
const mk = (seq, code, grade, depth, area, vol, review, along, lat, lon, extra = {}) => ({
  id: `p${seq}`, survey_id: "fx", seq, code, t_best: seq, t_first: seq, t_last: seq, hits: 5, confidence: 0.974, box: [520, 225, 120, 70],
  outline: [[515, 270], [545, 238], [600, 230], [640, 240], [655, 262], [630, 290], [575, 300], [530, 292]], outline_source: "sam",
  frame_w: 998, frame_h: 450, lat, lon, loc_source: "gpx", loc_accuracy_m: null, along_m: along, severity: grade, severity_basis: "Measured",
  reviewer_severity: null, review_state: review, reviewed_at: review === "reviewed" ? 1798500000 : null, dismissed_at: null,
  measurement: { source: "lidar", source_label: "", length_m: 0.86, width_m: 0.54, area_m2: area, max_depth_mm: depth, volume_l: vol, profile: prof },
  others_in_frame: [{ code: "PH-009", box: [730, 150, 55, 40], outline: [[730, 170], [755, 150], [785, 155], [780, 185], [740, 190]] },
                    { code: "PH-004", box: [275, 362, 45, 25], outline: [[275, 375], [290, 362], [318, 365], [312, 385], [282, 388]] }],
  frame_url: "/api/media/fx/frames/PH-007.jpg", grade, ...extra,
});
const items = [mk(7, "PH-007", "high", 72, 0.35, 11.8, "pending", 840, 37.16278, -121.98642), mk(4, "PH-004", "moderate", 41, 0.21, 4.3, "pending", 830, 37.1627, -121.9866),
  mk(9, "PH-009", "low", 19, 0.12, 1.1, "reviewed", 850, 37.1628, -121.9862)];
const page = { items, total: 12, page: 1, pages: 4, all: items.map((p) => ({ id: p.id, code: p.code, grade: p.grade, review_state: p.review_state, lat: p.lat, lon: p.lon, t_best: p.t_best })) };
const surveyB = { ...survey, id: "fxb", code: "RS-043", name: "West Valley local roads", area: "Illustrative comparison network", coverage_m: 1400,
  counts: { ...survey.counts, potholes: 9 } };
const side = (s, vol, perkm, len, n) => ({ survey: s, metrics: { potholes: n, length_km: len, volume_l: vol, volume_per_km: perkm, measured: n, total: n, with_gps: n }, route: null, pins: [] });
const cmp = { config: { survey_a: "fx", survey_b: "fxb", rate: 8, currency: "USD" }, a: side(survey, 64, 37.6, 1.7, 12), b: side(surveyB, 40, 28.6, 1.4, 9) };
function lidarWindow() { // generated points on a plane with one bowl: test only
  const n = 12000, buf = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { const x = (Math.random() - 0.5) * 8, y = (Math.random() - 0.5) * 5.2, r = Math.hypot(x, y);
    const d = r < 0.43 ? -0.072 * (1 - (r / 0.43) ** 2) : 0; buf.set([x, y, d, d * 1000 + (Math.random() - 0.5) * 6], i * 4); }
  return { body: Buffer.from(buf.buffer), header: { center: [0, 0, 0], points_in_window: n, points_sent: n, las_version: "1.4", crs: "x", window_m: [8, 5.2], pothole: "PH-007",
    outline: Array.from({ length: 24 }, (_, i) => [0.43 * Math.cos(i / 24 * 6.283), 0.3 * Math.sin(i / 24 * 6.283)]), section: { a: [-0.43, 0], b: [0.43, 0] },
    candidates: [{ id: "c1", xy: [0, 0], linked_to: "PH-007", outline: Array.from({ length: 24 }, (_, i) => [0.43 * Math.cos(i / 24 * 6.283), 0.3 * Math.sin(i / 24 * 6.283)]), depth_mm: 72 }],
    all_candidates: [], residual_range_mm: [-80, 20] } };
}

export async function fixtureRoute(r) {
  const u = new URL(r.request().url());
  const p = u.pathname;
  const json = (o) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(o) });
  if (p === "/api/health") return json({ worker_online: true });
  if (p === "/api/surveys") return json([survey, surveyB]);
  if (p === "/api/surveys/fx") return json(survey);
  if (p === "/api/surveys/fx/potholes") return json(page);
  if (p.startsWith("/api/potholes/")) return json(items.find((i) => i.id === p.split("/").pop()));
  if (p === "/api/surveys/fx/route") return json({ coordinates: [[-121.99, 37.162], [-121.98, 37.163]] });
  if (p === "/api/surveys/fx/lidar") return json({ lidar: survey.lidar, job: null, candidates: [] });
  if (p === "/api/surveys/fx/lidar/window") { const w = lidarWindow(); return r.fulfill({ status: 200, body: w.body, headers: { "X-Window": JSON.stringify(w.header), "content-type": "application/octet-stream" } }); }
  if (p.startsWith("/api/media/")) return r.fulfill({ status: 200, contentType: "image/jpeg", body: media("aerial-frame.jpg") });
  if (p === "/api/compare/metrics") return json(cmp);
  if (p === "/api/compare") return json(cmp.config);
  if (p === "/api/workspace") return json({ surveys: 2, mode: "local", limits: { max_video_mb: 1024, max_video_minutes: 15, max_surveys: 20 }, retention_days: null, original_retention_days: 30 });
  return json({});
}

