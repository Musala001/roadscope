import type { Grade, Pothole, Survey } from "./api";

export const GRADE_LABEL: Record<Grade, string> = { high: "High", moderate: "Moderate", low: "Low", ungraded: "Ungraded" };
export const GRADE_SEVERITY_LABEL: Record<Grade, string> = { high: "High severity", moderate: "Moderate severity", low: "Low severity", ungraded: "Ungraded" };

export function fmtTime(t: number | null | undefined): string {
  if (t == null) return "—";
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(1).padStart(4, "0")}`;
}

export function fmtDuration(t: number | null | undefined): string {
  if (t == null) return "—";
  const m = Math.floor(t / 60);
  const s = Math.round(t - m * 60);
  return m ? `${m} min ${s} s` : `${s} s`;
}

export function fmtDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso + "T00:00:00");
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });
}

export function fmtStamp(t: number | null | undefined): string {
  if (!t) return "";
  return new Date(t * 1000).toLocaleString("en-ZA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function fmtCoord(v: number, axis: "lat" | "lon"): string {
  const hemi = axis === "lat" ? (v >= 0 ? "N" : "S") : (v >= 0 ? "E" : "W");
  return `${Math.abs(v).toFixed(5)}° ${hemi}`;
}

export function station(s: Survey, p: Pick<Pothole, "along_m" | "t_best">): string {
  if (p.along_m != null && s.start_station_km != null) return `KM ${(s.start_station_km + p.along_m / 1000).toFixed(2)}`;
  if (p.along_m != null) return `${(p.along_m / 1000).toFixed(2)} km`;
  return `t ${fmtTime(p.t_best)}`;
}

export function laneShort(s: Survey): string {
  const d = s.direction ? s.direction.slice(0, 1).toUpperCase() + "B" : "";
  return [d, s.lane].filter(Boolean).join(" ") || "—";
}

export function fmtNum(v: number | null | undefined, digits = 2): string {
  return v == null ? "—" : v.toFixed(digits);
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function locLabel(src: string): string {
  return ({ none: "No GPS", gpx: "GPX track", csv: "CSV track", srt: "Subtitle (SRT) track", outside_track: "Outside the track's time span" } as Record<string, string>)[src] || src;
}
