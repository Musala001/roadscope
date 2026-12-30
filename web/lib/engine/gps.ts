// Location tracks (GPX, CSV, SRT). A pothole gets a position only when its video time falls inside the track. Port of gps.py.
export interface Pt { t: number; lat: number; lon: number }
export interface TrackData { points: Pt[]; source: "gpx" | "csv" | "srt" }

const time = (s: string | undefined): number | null => {
  s = (s || "").trim();
  if (!s) return null;
  if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return Number(s);
  let iso = s.replace(" ", "T");
  if (/T\d/.test(iso) && !/(Z|[-+]\d\d:?\d\d)$/i.test(iso)) iso += "Z"; // no zone given: read as UTC
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms / 1000;
};
const valid = (lat: number, lon: number) => lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 && !(lat === 0 && lon === 0);
const done = (points: Pt[], source: TrackData["source"], few: string): TrackData => {
  if (points.length < 2) throw new Error(few);
  return { points: source === "srt" ? points : points.sort((a, b) => a.t - b.t), source };
};

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some((x) => x)) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x)) rows.push(row);
  return rows;
}

export function parseTrack(name: string, text: string): TrackData {
  name = name.toLowerCase(); text = text.replace(/^\uFEFF/, "");
  const pts: Pt[] = [];
  const add = (t: number | null, lat: number, lon: number) => { if (t != null && Number.isFinite(lat) && Number.isFinite(lon) && valid(lat, lon)) pts.push({ t, lat, lon }); };
  if (name.endsWith(".gpx")) {
    for (const m of text.matchAll(/<(?:\w+:)?(trkpt|rtept)\b([^>]*[^/])>([\s\S]*?)<\/(?:\w+:)?\1>/g)) {
      const at = (k: string) => Number(m[2].match(new RegExp(`\\b${k}\\s*=\\s*["']([^"']+)["']`))?.[1] ?? NaN);
      add(time(m[3].match(/<(?:\w+:)?time>([^<]*)</)?.[1]), at("lat"), at("lon"));
    }
    return done(pts, "gpx", "The GPX file has fewer than two timed track points.");
  }
  if (name.endsWith(".csv")) {
    const [head, ...rows] = csvRows(text);
    if (!head) throw new Error("The CSV file has no header row.");
    const cols = head.map((h) => h.toLowerCase().trim()), pick = (...n: string[]) => { for (const x of n) if (cols.includes(x)) return cols.indexOf(x); return -1; };
    const ct = pick("time", "timestamp", "datetime", "t", "seconds", "video_time"), la = pick("lat", "latitude"), lo = pick("lon", "lng", "long", "longitude");
    if (ct < 0 || la < 0 || lo < 0) throw new Error("The CSV needs time, latitude and longitude columns (e.g. time,lat,lon).");
    for (const r of rows) if (r[la]?.trim() && r[lo]?.trim()) add(time(r[ct]), Number(r[la]), Number(r[lo]));
    return done(pts, "csv", "The CSV file has fewer than two usable rows.");
  }
  if (name.endsWith(".srt")) {
    for (const b of text.split(/\r?\n\s*\r?\n/)) {
      const m = b.match(/(\d+):(\d+):(\d+)[,.](\d+)\s*-->/);
      if (!m) continue;
      const t = +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000, a = b.match(/latitude\s*:\s*([-\d.]+)/i), o = b.match(/longi?tude\s*:\s*([-\d.]+)/i), g = b.match(/GPS\s*\(\s*([-\d.]+)\s*,\s*([-\d.]+)/i);
      if (a && o) add(t, +a[1], +o[1]); else if (g) add(t, +g[2], +g[1]);
    }
    return done(pts, "srt", "No positions found in the subtitle file.");
  }
  throw new Error("Track files must be .gpx, .csv or .srt");
}

function metres(a: Pt, b: Pt) {
  const r = Math.PI / 180, h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

/** A track in video time: video time = track time from its start - offset. */
export class Aligned {
  pts: Pt[]; cum = [0];
  constructor(track: TrackData, offset: number) {
    const t0 = track.points[0].t;
    this.pts = track.points.map((p) => ({ ...p, t: p.t - t0 - offset }));
    for (let i = 1; i < this.pts.length; i++) this.cum.push(this.cum[i - 1] + metres(this.pts[i - 1], this.pts[i]));
  }
  at(t: number): { lat: number; lon: number; along: number } | null {
    const p = this.pts;
    if (t < p[0].t || t > p[p.length - 1].t) return null;
    let lo = 0, hi = p.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (p[mid].t <= t) lo = mid; else hi = mid; }
    const a = p[lo], b = p[lo + 1], f = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
    return { lat: a.lat + f * (b.lat - a.lat), lon: a.lon + f * (b.lon - a.lon), along: this.cum[lo] + f * (this.cum[lo + 1] - this.cum[lo]) };
  }
  coverage(duration: number): number | null {
    const t0 = Math.max(0, this.pts[0].t), t1 = Math.min(duration, this.pts[this.pts.length - 1].t);
    return t1 <= t0 ? null : this.at(t1)!.along - this.at(t0)!.along;
  }
  line(duration: number): [number, number][] { return this.pts.filter((p) => p.t >= 0 && p.t <= duration).map((p) => [p.lon, p.lat]); }
}
