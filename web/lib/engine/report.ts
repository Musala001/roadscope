// CSV and PDF reports made in the browser from stored survey data. Same content as roadscope/reports.py.
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { Side } from "./local.ts";
import { MODEL_INFO } from "./local.ts";
import type { Hole, Row } from "./store.ts";

const GRADE: Record<string, string> = { high: "High", moderate: "Moderate", low: "Low", ungraded: "Ungraded" }, REVIEW: Record<string, string> = { pending: "Pending review", reviewed: "Reviewed", dismissed: "Dismissed" };
const COLOUR: Record<string, [number, number, number]> = { high: [217, 97, 46], moderate: [184, 138, 29], low: [30, 158, 115], ungraded: [107, 116, 136] };
const grade = (p: Hole) => p.reviewer_severity || p.severity;
const clock = (t: number) => `${String(Math.floor(t / 60)).padStart(2, "0")}:${(t % 60).toFixed(1).padStart(4, "0")}`;
const dur = (t: number | null) => { if (t == null) return "—"; const r = Math.round(t), m = Math.floor(r / 60); return m ? `${m} min ${r % 60} s` : `${r} s`; };
const stamp = (t = Date.now() / 1000) => new Date(t * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
export const station = (s: Row, p: Hole) => p.along_m == null ? `t ${clock(p.t_best)}` : s.start_station_km != null ? `KM ${(s.start_station_km + p.along_m / 1000).toFixed(2)}` : `${(p.along_m / 1000).toFixed(2)} km from start`;
// The PDF's built-in fonts cover Western European letters only; anything else becomes "?" instead of breaking the line.
const plain = (v: string) => v.replace(/[\u2212\u2011]/g, "-").replace(/[^\u0009-\u00ff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u20ac]/g, "?");

export function csv(s: Row, ps: Hole[]): Blob {
  const iso = (t: number | null) => (t ? new Date(t * 1000).toISOString().slice(0, 19) + "+00:00" : "");
  const cell = (v: unknown) => { let x = String(v ?? ""); if (typeof v === "string" && /^[=+\-@\t]/.test(x)) x = `'${x}`; return /[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; }; // a leading ' stops spreadsheets running typed text as a formula
  const m = (p: Hole, k: "length_m" | "width_m" | "area_m2" | "max_depth_mm" | "volume_l") => p.measurement?.[k] ?? "";
  const head = "survey_code,survey_name,detection,video_time_s,station,latitude,longitude,location_source,grade,grade_basis,reviewer_grade,confidence,frames_seen,length_m,width_m,plan_area_m2,max_depth_mm,volume_l,measurement_source,review_status,reviewed_at_utc,dismissed_at_utc,model";
  const rows = ps.map((p) => [s.code, s.name, p.code, p.t_best.toFixed(2), station(s, p), p.lat?.toFixed(6), p.lon?.toFixed(6), p.loc_source, p.severity, p.severity_basis, p.reviewer_severity, p.confidence.toFixed(3), p.hits, m(p, "length_m"), m(p, "width_m"), m(p, "area_m2"), m(p, "max_depth_mm"), m(p, "volume_l"), p.measurement?.source_label ?? "", p.review_state, iso(p.reviewed_at), iso(p.dismissed_at), s.model_id]
    .map((v, i) => (i === 5 || i === 6 ? (v ?? "") : cell(v))).join(","));
  return new Blob(["\ufeff" + [head, ...rows].join("\r\n") + "\r\n"], { type: "text/csv" });
}

const size = (v: number | null | undefined, unit: string, n: number) => (v == null ? "—" : `${v.toFixed(n)} ${unit}`);
const L = 14, R = 196;
type Doc = jsPDF & { lastAutoTable?: { finalY: number } };
function start(kind: string, title: string, sub: string): { d: Doc; y: number } {
  const d = new jsPDF({ unit: "mm", format: "a4", compress: true }) as Doc;
  d.setFillColor(0, 0, 0); d.rect(L, 14, 7, 7, "F");
  d.setDrawColor(255, 255, 255).setLineWidth(0.6).lines([[0, -1.6], [1.6, 0]], L + 1.5, 17.1).lines([[1.6, 0], [0, 1.6]], L + 3.9, 15.5).lines([[0, 1.6], [-1.6, 0]], L + 5.5, 17.9).lines([[-1.6, 0], [0, -1.6]], L + 3.1, 19.5);
  d.setFont("helvetica", "bold").setFontSize(13).setTextColor(20, 26, 38).text("RoadScope", L + 10, 19.3);
  d.setFont("courier", "normal").setFontSize(8).setTextColor(0, 0, 0).text(plain(`${kind} / generated ${stamp()}`).toUpperCase(), L, 29);
  d.setFont("helvetica", "bold").setFontSize(19).setTextColor(20, 26, 38);
  const t = d.splitTextToSize(plain(title), R - L);
  d.text(t, L, 38);
  const y = 38 + (t.length - 1) * 8 + 6;
  d.setFont("helvetica", "normal").setFontSize(10).setTextColor(93, 101, 118).text(d.splitTextToSize(plain(sub), R - L), L, y);
  return { d, y: y + 6 };
}
const room = (d: Doc, y: number, h: number) => { if (y + h <= 280) return y; d.addPage(); return 18; };
function heading(d: Doc, y: number, t: string) { y = room(d, y + 6, 20); d.setFont("helvetica", "bold").setFontSize(12).setTextColor(20, 26, 38).text(t, L, y); return y + 4; }
function para(d: Doc, y: number, t: string, size = 9) {
  d.setFont("helvetica", "normal").setFontSize(size).setTextColor(93, 101, 118);
  const l = d.splitTextToSize(plain(t), R - L); y = room(d, y, l.length * 4.2); d.text(l, L, y + 3); return y + l.length * 4.2 + 2;
}
function table(d: Doc, y: number, body: string[][], head?: string[], x = L, width = R - L) {
  autoTable(d, { startY: y, head: head && [head], body: body.map((r) => r.map(plain)), margin: { left: x, right: 210 - x - width, bottom: 16, top: 16 }, theme: "plain",
    styles: { font: "helvetica", fontSize: 8.6, cellPadding: 1.7, textColor: [20, 26, 38], lineColor: [223, 227, 236], lineWidth: { bottom: 0.2 } }, headStyles: { fillColor: [238, 240, 246], textColor: [93, 101, 118], fontSize: 7.5 },
    columnStyles: head ? {} : { 0: { cellWidth: width * 0.34, textColor: [93, 101, 118] } } });
  return d.lastAutoTable!.finalY + 2;
}
function finishPages(d: Doc, credit: string): Blob {
  const n = d.getNumberOfPages();
  for (let i = 1; i <= n; i++) { d.setPage(i); d.setFont("helvetica", "normal").setFontSize(7).setTextColor(123, 131, 150).text(plain(credit), L, 288, { maxWidth: 165 }).text(`${i} / ${n}`, R, 288, { align: "right" }); }
  return d.output("blob");
}
function route(d: Doc, y: number, line: [number, number][], pins: Hole[]) {
  const h = 62, xs = [...line.map((c) => c[0]), ...pins.map((p) => p.lon!)], ys = [...line.map((c) => c[1]), ...pins.map((p) => p.lat!)];
  const min = (a: number[]) => a.reduce((p, q) => Math.min(p, q)), max = (a: number[]) => a.reduce((p, q) => Math.max(p, q)), x0 = min(xs), y0 = min(ys), k = Math.cos(((y0 + max(ys)) / 2) * Math.PI / 180);
  const sx = (max(xs) - x0) * k || 1e-9, sy = max(ys) - y0 || 1e-9, z = Math.min((R - L - 12) / sx, (h - 12) / sy);
  y = room(d, y, h + 8);
  const X = (lon: number) => L + 6 + (lon - x0) * k * z + (R - L - 12 - sx * z) / 2, Y = (lat: number) => y + h - 6 - (lat - y0) * z - (h - 12 - sy * z) / 2;
  d.setFillColor(244, 245, 249).rect(L, y, R - L, h, "F").setDrawColor(0, 0, 0).setLineWidth(0.7);
  for (let i = 1; i < line.length; i++) d.line(X(line[i - 1][0]), Y(line[i - 1][1]), X(line[i][0]), Y(line[i][1]));
  d.setFontSize(6).setTextColor(20, 26, 38);
  for (const p of pins) { d.setFillColor(...COLOUR[grade(p)]).circle(X(p.lon!), Y(p.lat!), 1.2, "F").text(p.code, X(p.lon!) + 1.8, Y(p.lat!) - 1); }
  return y + h + 2;
}

export async function surveyPdf(s: Row, every: Hole[], shown: Hole[], line: [number, number][] | null, image: (p: Hole) => Promise<Blob | undefined>): Promise<Blob> {
  const live = every.filter((p) => p.review_state !== "dismissed");
  let { d, y } = start(`Survey report / ${s.code}`, s.name, [s.area, [s.direction, s.road].filter(Boolean).join(" "), s.survey_date].filter(Boolean).join(" · "));
  const w = (R - L - 9) / 4;
  [[String(live.length), "Potholes"], [live.some((p) => grade(p) !== "ungraded") ? String(live.filter((p) => grade(p) === "high").length) : "—", "High severity"], [s.coverage_m == null ? "—" : `${(s.coverage_m / 1000).toFixed(1)} km`, "Coverage"], [String(live.filter((p) => p.review_state === "reviewed").length), "Reviewed"]].forEach(([v, k], i) => {
    const x = L + i * (w + 3);
    d.setDrawColor(223, 227, 236).setLineWidth(0.3).roundedRect(x, y, w, 16, 2, 2, "S").setFont("helvetica", "bold").setFontSize(15).setTextColor(20, 26, 38).text(v, x + 3.5, y + 7.5).setFont("courier", "normal").setFontSize(7.5).setTextColor(0, 0, 0).text(k.toUpperCase(), x + 3.5, y + 13);
  });
  y = heading(d, y + 18, "Survey");
  y = table(d, y, [["Road", s.road || "—"], ["Area", s.area || "—"], ["Direction / lane", [s.direction, s.lane].filter(Boolean).join(" / ") || "—"], ["Survey date", s.survey_date || "—"], ["Video", `${s.video?.width}×${s.video?.height} · ${dur(s.duration_s)}`],
    ["Footage analysed", `${dur(s.analysed_s)} of ${dur(s.duration_s)}${(s.unusable_s || 0) >= 0.5 ? ` (${dur(s.unusable_s)} too dark or blurred, not analysed)` : ""}`], ["Location", s.track ? `${s.track.source.toUpperCase()} track` : "No GPS"]]);
  y = heading(d, y, "How these results were produced");
  y = table(d, y, [["Detection", `${MODEL_INFO.label}: ${MODEL_INFO.description}`], ["Model accuracy", "Not yet evaluated by RoadScope on South African test footage"], ["Counting", "Each pothole is tracked across sampled frames (4 per second) and counted once. The counting error has not been measured; a camera that turns away and back can count a pothole twice"],
    ["Outlines", "Automatic, from colour and texture edges inside each detection box"], ["Measurements", live.some((p) => p.measurement) ? "From aligned LiDAR returns, measured against a fitted road surface" : "Depth and volume need an aligned LiDAR scan"], ["Sensitivity", s.sensitivity.toFixed(2)]]);
  y = para(d, y + 1, "Every detection was found by an automated model and must be confirmed by a person before action. A pothole count of zero means the model found nothing it was confident about in the analysed footage, not that the road is free of potholes.");
  y = heading(d, y, "Map");
  if (line && line.length > 1) { y = route(d, y, line, live.filter((p) => p.lat != null)); y = para(d, y, `Route and positions from the uploaded ${s.track!.source.toUpperCase()} track. Drawn by RoadScope; not a basemap.`, 8); }
  else y = para(d, y, s.track ? "The location track has too few points during this video to draw a route." : "No location data for this survey, so potholes are listed by their time in the video.");
  y = heading(d, y, "Detection register");
  if (!shown.length) y = para(d, y, "No potholes were counted in the analysed footage.");
  else {
    y = table(d, y, shown.map((p) => [p.code, station(s, p), GRADE[grade(p)] + (p.reviewer_severity ? " (reviewer grade)" : ""), `${(p.confidence * 100).toFixed(1)}%`, size(p.measurement?.max_depth_mm, "mm", 0), size(p.measurement?.volume_l, "L", 1), REVIEW[p.review_state]]), ["Detection", "Station / time", "Severity", "Confidence", "Max depth", "Volume", "Review status"]);
    para(d, y, 'Max depth and volume need an aligned LiDAR scan. "—" means not measured.', 8);
    d.addPage(); y = 18;
    for (const p of shown) {
      const b = await image(p), k = Math.min(78 / p.frame_w, 72 / p.frame_h), iw = p.frame_w * k, ih = p.frame_h * k;
      y = room(d, y, 82);
      d.setFont("helvetica", "bold").setFontSize(11).setTextColor(20, 26, 38).text(`Pothole ${p.code}`, L, y + 3);
      const top = y + 6;
      if (b) {
        d.addImage(new Uint8Array(await b.arrayBuffer()), "JPEG", L, top, iw, ih, `${p.t_best}`, "FAST");
        for (const [c, w] of [[0, 1.3], [255, 0.6]]) { // white on a dark edge, so it shows on any road
          d.setDrawColor(c, c, c).setLineWidth(w);
          if (p.outline) d.lines(p.outline.slice(1).map((q, i) => [(q[0] - p.outline![i][0]) * k, (q[1] - p.outline![i][1]) * k]), L + p.outline[0][0] * k, top + p.outline[0][1] * k, [1, 1], "S", true);
          else d.rect(L + p.box[0] * k, top + p.box[1] * k, p.box[2] * k, p.box[3] * k, "S");
        }
      }
      const end = table(d, top - 1, [["Severity", `${GRADE[grade(p)]} · ${p.reviewer_severity ? "Set by reviewer" : p.severity_basis || ""}`], ["Confidence", `${(p.confidence * 100).toFixed(1)}%`], ["Seen in", `${p.hits} sampled frames (${clock(p.t_first)}–${clock(p.t_last)})`],
        ["Location", p.lat == null ? "No GPS" : `${p.lat.toFixed(5)}, ${p.lon!.toFixed(5)} (${p.loc_source.toUpperCase()})`], ["Outline", p.outline ? "Automatic" : "Not available: the automatic outline was not reliable for this frame"], ...(p.measurement?.max_depth_mm != null ? [["Length × width", `${size(p.measurement.length_m, "m", 2)} × ${size(p.measurement.width_m, "m", 2)}`], ["Depth / area / volume", [size(p.measurement.max_depth_mm, "mm", 0), size(p.measurement.area_m2, "m²", 2), size(p.measurement.volume_l, "L", 1)].join(" / ")]] : []), ["Measured from", p.measurement?.source_label || "Not measured (video only)"],
        ["Review", REVIEW[p.review_state] + (p.reviewed_at || p.dismissed_at ? ` · ${stamp((p.dismissed_at || p.reviewed_at)!)}` : "")]], undefined, L + 84, R - L - 84);
      y = Math.max(top + ih, end) + 7;
    }
  }
  return finishPages(d, `${MODEL_INFO.credit} People and vehicles the privacy model found are blurred in all images.`);
}

export async function comparePdf(a: Side, b: Side, k: { rate: number | null; currency: string }): Promise<Blob> {
  let { d, y } = start("Compare", "Road network comparison", `${a.survey.code} ${a.survey.name} compared with ${b.survey.code} ${b.survey.name}`);
  const row = (k: string, x: number | null, z: number | null, unit: string, n: number) => [k, x == null ? "—" : x.toFixed(n) + unit, z == null ? "—" : z.toFixed(n) + unit, x == null || z == null ? "—" : `${x - z >= 0 ? "+" : ""}${(x - z).toFixed(n)}${unit}`], m = a.metrics, o = b.metrics;
  y = heading(d, y, "Network breakdown");
  y = table(d, y, [row("Surveyed length", m.length_km, o.length_km, " km", 1), row("Detected potholes", m.potholes, o.potholes, "", 0), row("Total pothole volume", m.volume_l, o.volume_l, " L", 0), row("Pothole volume per km", m.volume_per_km, o.volume_per_km, " L/km", 1)], ["Metric", `A · ${plain(a.survey.name)}`, `B · ${plain(b.survey.name)}`, "Difference (A - B)"]);
  y = heading(d, y, "Estimated repair cost");
  const cost = (v: number) => `${v.toFixed(0)} L × ${k.currency} ${k.rate}/L = ${k.currency} ${Math.round(v * k.rate!).toLocaleString("en-US")}.`;
  para(d, y, m.volume_l == null || o.volume_l == null ? "Awaiting LiDAR: repair cost needs measured pothole volume for every pothole on both sides." : !k.rate ? "No unit rate entered, so no cost is shown." : `A: ${cost(m.volume_l)} B: ${cost(o.volume_l)}`);
  return finishPages(d, MODEL_INFO.credit);
}
