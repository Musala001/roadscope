"""Survey reports: CSV and PDF, built only from stored survey data.

The PDF is HTML rendered by headless Chrome (CHROME_PATH). It uses the RoadScope type and colours
in a light print variant, and our own vector route map (no Google imagery is printed).
"""
from __future__ import annotations

import base64
import csv
import datetime as dt
import hashlib
import html
import io
import json
import subprocess
from pathlib import Path

from jinja2 import Environment

from . import db, locations, storage
from .config import ROOT, settings
from .ml.detector import model_info

FONTS = ROOT / "web" / "node_modules" / "@fontsource"


class ReportError(Exception):
    pass


def fmt_dur(t: float | None) -> str:
    if t is None:
        return "—"
    m, sec = divmod(int(round(t)), 60)
    return f"{m} min {sec} s" if m else f"{sec} s"


def fmt_date(iso: str) -> str:
    try:
        return dt.date.fromisoformat(iso).strftime("%d %b %Y").lstrip("0")
    except (TypeError, ValueError):
        return iso or ""


def fmt_t(t: float | None) -> str:
    if t is None:
        return "—"
    m, s = divmod(t, 60)
    return f"{int(m):02d}:{s:04.1f}"


def station(s: dict, p: dict) -> str:
    if p.get("along_m") is not None and s.get("start_station_km") is not None:
        return f"KM {s['start_station_km'] + p['along_m'] / 1000:.2f}"
    if p.get("along_m") is not None:
        return f"{p['along_m'] / 1000:.2f} km from start"
    return f"t {fmt_t(p['t_best'])}"


GRADE_LABEL = {"high": "High", "moderate": "Moderate", "low": "Low", "ungraded": "Ungraded"}
REVIEW_LABEL = {"pending": "Pending review", "reviewed": "Reviewed", "dismissed": "Dismissed"}


def _measure(p: dict, key: str, unit: str, digits: int) -> str:
    m = p.get("measurement") or {}
    v = m.get(key)
    return "—" if v is None else f"{v:.{digits}f} {unit}"


def _potholes(survey_id: str, include_dismissed: bool) -> list[dict]:
    ps = db.rows(db.get().execute("SELECT * FROM potholes WHERE survey_id=? ORDER BY seq", (survey_id,)).fetchall())
    return ps if include_dismissed else [p for p in ps if p["review_state"] != "dismissed"]


FIELDS = "id, survey_id, kind, title, size, created_at, auto"


def _save(ws: str, survey_id: str | None, kind: str, title: str, path: Path) -> dict:
    rid = db.new_id()
    db.get().execute("INSERT INTO reports (id, workspace_id, survey_id, kind, title, path, size, created_at) VALUES (?,?,?,?,?,?,?,?)",
                     (rid, ws, survey_id, kind, title, str(path), path.stat().st_size, db.now()))
    return db.row(db.get().execute(f"SELECT {FIELDS} FROM reports WHERE id=?", (rid,)).fetchone())


def ensure_auto(s: dict) -> dict:
    """Every analysed video has one report of its own. The file is made when it is opened, so it always matches the latest review."""
    conn = db.get()
    q = f"SELECT {FIELDS} FROM reports WHERE survey_id=? AND auto=1"
    if not conn.execute(q, (s["id"],)).fetchone():
        conn.execute("INSERT INTO reports (id, workspace_id, survey_id, kind, title, path, created_at, auto) VALUES (?,?,?,'pdf',?,'',?,1)",
                     (db.new_id(), s["workspace_id"], s["id"], f"{s['code']} · {s['name']} · PDF", db.now()))
    return db.row(conn.execute(q, (s["id"],)).fetchone())


def stale(survey_id: str) -> None:
    """The final privacy check may have blurred more: a report opened before it ended is written again."""
    db.get().execute("UPDATE reports SET signature=NULL WHERE survey_id=? AND auto=1", (survey_id,))


def current_file(r: dict) -> Path:
    """The report's file; an automatic one is made again if anything in its survey has changed since."""
    p = Path(r["path"]) if r["path"] else None
    if not r["auto"]:
        return p
    s = db.row(db.get().execute("SELECT * FROM surveys WHERE id=?", (r["survey_id"],)).fetchone())
    if not s or s["status"] != "ready":
        raise ReportError("This survey is being processed. Its report is ready as soon as that finishes.")
    seen = [{k: v for k, v in s.items() if k != "updated_at"}, _potholes(s["id"], True), locations.route(s)]
    sig = hashlib.sha256(json.dumps(seen, sort_keys=True, default=str).encode()).hexdigest()
    if p and p.exists() and r["signature"] == sig:
        return p
    made = survey_report(r["workspace_id"], s, "pdf", False)
    conn = db.get()
    new = conn.execute("SELECT path, size FROM reports WHERE id=?", (made["id"],)).fetchone()
    conn.execute("DELETE FROM reports WHERE id=?", (made["id"],))
    conn.execute("UPDATE reports SET path=?, size=?, signature=? WHERE id=?", (new["path"], new["size"], sig, r["id"]))
    if p and p != Path(new["path"]):
        p.unlink(missing_ok=True)
    return Path(new["path"])


def csv_bytes(s: dict, include_dismissed: bool) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["survey_code", "survey_name", "detection", "video_time_s", "station", "latitude", "longitude", "location_source",
                "grade", "grade_basis", "reviewer_grade", "confidence", "frames_seen", "length_m", "width_m", "plan_area_m2",
                "max_depth_mm", "volume_l", "measurement_source", "review_status", "reviewed_at_utc", "dismissed_at_utc",
                "model"])
    mid = s.get("model_id") or settings.detector
    for p in _potholes(s["id"], include_dismissed):
        m = p.get("measurement") or {}
        iso = lambda t: dt.datetime.fromtimestamp(t, dt.timezone.utc).isoformat(timespec="seconds") if t else ""
        w.writerow([s["code"], s["name"], p["code"], f"{p['t_best']:.2f}", station(s, p),
                    "" if p["lat"] is None else f"{p['lat']:.6f}", "" if p["lon"] is None else f"{p['lon']:.6f}", p["loc_source"],
                    p["severity"], p["severity_basis"] or "", p["reviewer_severity"] or "", f"{p['confidence']:.3f}", p["hits"],
                    m.get("length_m", ""), m.get("width_m", ""), m.get("area_m2", ""), m.get("max_depth_mm", ""), m.get("volume_l", ""),
                    m.get("source", ""), p["review_state"], iso(p["reviewed_at"]), iso(p["dismissed_at"]), mid])
    return buf.getvalue().encode("utf-8-sig")


def _font_face() -> str:
    faces = []
    for fam, folder, weights in (("Inter", "inter", (400, 500, 600, 700)), ("JetBrains Mono", "jetbrains-mono", (400, 500))):
        for wt in weights:
            f = FONTS / folder / "files" / f"{folder}-latin-{wt}-normal.woff2"
            if f.exists():
                faces.append(f"@font-face{{font-family:'{fam}';font-weight:{wt};src:url('{f.as_uri()}') format('woff2')}}")
    return "\n".join(faces)


def _route_svg(coords: list[list[float]] | None, pins: list[dict], w: int = 640, h: int = 260) -> str:
    if not coords or len(coords) < 2:
        return ""
    xs = [c[0] for c in coords] + [p["lon"] for p in pins]
    ys = [c[1] for c in coords] + [p["lat"] for p in pins]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    import math
    k = math.cos(math.radians((y0 + y1) / 2))
    sx = (x1 - x0) * k or 1e-9
    sy = (y1 - y0) or 1e-9
    sc = min((w - 40) / sx, (h - 40) / sy)
    px = lambda lon: 20 + (lon - x0) * k * sc + ((w - 40) - sx * sc) / 2
    py = lambda lat: h - 20 - (lat - y0) * sc - ((h - 40) - sy * sc) / 2
    line = " ".join(f"{px(c[0]):.1f},{py(c[1]):.1f}" for c in coords)
    col = {"high": "#d9612e", "moderate": "#b88a1d", "low": "#1e9e73", "ungraded": "#6b7488"}
    dots = "".join(f'<circle cx="{px(p["lon"]):.1f}" cy="{py(p["lat"]):.1f}" r="5" fill="{col[p["grade"]]}" stroke="#fff" stroke-width="1.5"/>'
                   f'<text x="{px(p["lon"]) + 8:.1f}" y="{py(p["lat"]) - 6:.1f}" class="pin">{html.escape(p["code"])}</text>' for p in pins)
    return (f'<svg viewBox="0 0 {w} {h}" width="100%" class="route"><rect width="{w}" height="{h}" fill="#f4f5f9"/>'
            f'<polyline points="{line}" fill="none" stroke="#000" stroke-width="3" stroke-dasharray="7 4"/>{dots}</svg>')


LOGO = ('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">'
        '<path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M12 8.2 15.8 12 12 15.8 8.2 12Z"/></svg>')

TEMPLATE = Environment(autoescape=True).from_string(r"""<!doctype html><html><head><meta charset="utf-8"><title>{{ title }}</title>
<style>{{ fonts|safe }}
@page{size:A4;margin:16mm 14mm 18mm}
*{box-sizing:border-box}body{font-family:Inter,sans-serif;color:#141a26;font-size:10pt;margin:0}
.mono{font-family:'JetBrains Mono',monospace;letter-spacing:.04em;text-transform:uppercase;font-size:7.5pt;color:#000}
.brand{display:flex;align-items:center;gap:8px;font-weight:600;font-size:13pt}
.logo{width:22px;height:22px;border-radius:0;background:#000;display:inline-grid;place-items:center}
h1{font-size:20pt;margin:14px 0 2px}h2{font-size:12pt;margin:18px 0 8px}h3{font-size:11pt;margin:0 0 4px}
.muted{color:#5d6576}.small{font-size:8.5pt}
table{width:100%;border-collapse:collapse;font-size:8.8pt}
th{font-family:'JetBrains Mono',monospace;font-size:7pt;letter-spacing:.04em;text-transform:uppercase;text-align:left;color:#5d6576;background:#eef0f6;padding:6px 7px}
td{padding:6px 7px;border-bottom:1px solid #dfe3ec;vertical-align:top}
.kv td:first-child{color:#5d6576;width:34%}
.stats{display:flex;gap:10px;margin:12px 0}.stat{flex:1;border:1px solid #dfe3ec;border-radius:0;padding:9px 11px}
.stat b{font-size:15pt;display:block}.chip{display:inline-block;border-radius:4px;padding:1px 6px;font-size:8pt;font-weight:500}
.high{background:#ffe6da;color:#a8431a}.moderate{background:#fcf0d2;color:#7d5c0b}.low{background:#d8f6eb;color:#126b4c}.ungraded{background:#eceef4;color:#4a5263}
.note{border-left:3px solid #000;background:#f4f4f4;padding:8px 10px;margin:10px 0;font-size:8.8pt}
.det{page-break-inside:avoid;border:1px solid #dfe3ec;border-radius:0;padding:10px;margin:0 0 12px;display:flex;gap:12px}
.det .img{position:relative;width:58%;flex:none}.det img{width:100%;display:block;border-radius:5px}.det svg.ov{position:absolute;inset:0;width:100%;height:100%}
.det .meta{flex:1}.pin{font-family:'JetBrains Mono',monospace;font-size:9px;fill:#141a26}
.pb{page-break-before:always}footer{margin-top:18px;font-size:7.5pt;color:#7b8396}
</style></head><body>
<div class="brand"><span class="logo">{{ logo|safe }}</span>RoadScope</div>
<div class="mono" style="margin-top:14px">{{ kind_label }} / {{ s.code }} / generated {{ generated }}</div>
<h1>{{ s.name }}</h1>
<div class="muted">{{ subtitle }}</div>
<div class="stats">
 <div class="stat"><b>{{ n_live }}</b><span class="mono">Potholes</span></div>
 <div class="stat"><b>{{ counts.high if counts.high + counts.moderate + counts.low else '—' }}</b><span class="mono">High severity</span></div>
 <div class="stat"><b>{{ coverage }}</b><span class="mono">Coverage</span></div>
 <div class="stat"><b>{{ n_reviewed }}</b><span class="mono">Reviewed</span></div>
</div>
<h2>Survey</h2>
<table class="kv">{% for k, v in details %}<tr><td>{{ k }}</td><td>{{ v }}</td></tr>{% endfor %}</table>
<h2>How these results were produced</h2>
<table class="kv">{% for k, v in method %}<tr><td>{{ k }}</td><td>{{ v }}</td></tr>{% endfor %}</table>
<div class="note">Every detection was found by an automated model and must be confirmed by a person before action. A pothole count of zero means the model found nothing it was confident about in the analysed footage, not that the road is free of potholes.</div>
<h2>Map</h2>
{% if route_svg %}{{ route_svg|safe }}<div class="small muted">Route and positions from the uploaded {{ s.location_source|upper }} track. Drawn by RoadScope; not a basemap.</div>
{% else %}<div class="muted">No location data for this survey, so potholes are listed by their time in the video.</div>{% endif %}
<h2>Detection register</h2>
{% if rows %}<table><tr><th>Detection</th><th>Station / time</th><th>Severity</th><th>Confidence</th><th>Max depth</th><th>Plan area</th><th>Volume</th><th>Review status</th></tr>
{% for r in rows %}<tr><td>{{ r.code }}</td><td>{{ r.station }}</td><td><span class="chip {{ r.grade }}">{{ r.grade_label }}</span>{% if r.provisional %}<div class="small muted">Provisional · size only</div>{% endif %}{% if r.reviewer %}<div class="small muted">Reviewer grade</div>{% endif %}</td>
<td>{{ r.conf }}</td><td>{{ r.depth }}</td><td>{{ r.area }}</td><td>{{ r.volume }}</td><td>{{ r.review }}</td></tr>{% endfor %}</table>
<div class="small muted" style="margin-top:6px">Max depth and volume need an aligned LiDAR scan. "—" means not measured.</div>
{% else %}<div class="muted">No potholes were counted in the analysed footage.</div>{% endif %}
{% if rows %}<h2 class="pb">Detections</h2>
{% for r in rows %}<div class="det"><div class="img"><img src="{{ r.img }}">{% if r.svg %}{{ r.svg|safe }}{% endif %}</div>
<div class="meta"><div class="mono">{{ r.station }}</div><h3>Pothole {{ r.code }}</h3>
<table class="kv"><tr><td>Severity</td><td>{{ r.grade_label }} · {{ r.basis }}</td></tr><tr><td>Confidence</td><td>{{ r.conf }}</td></tr>
<tr><td>Seen in</td><td>{{ r.hits }} sampled frames ({{ r.span }})</td></tr><tr><td>Location</td><td>{{ r.loc }}</td></tr>
<tr><td>Outline</td><td>{{ r.outline }}</td></tr><tr><td>Length / width</td><td>{{ r.lw }}</td></tr><tr><td>Plan area</td><td>{{ r.area }}</td></tr>
<tr><td>Max depth / volume</td><td>{{ r.depth }} / {{ r.volume }}</td></tr><tr><td>Measured from</td><td>{{ r.msource }}</td></tr><tr><td>Review</td><td>{{ r.review }}{% if r.review_at %} · {{ r.review_at }}{% endif %}</td></tr></table></div></div>{% endfor %}{% endif %}
<footer>{{ credit }}<br>Faces and number plates are blurred in all images. Frames shown are the clearest frame of each pothole selected automatically.</footer>
</body></html>""")


def _overlay(p: dict) -> str:
    if not p.get("outline") or not p.get("frame_w"):
        return ""
    pts = " ".join(f"{x},{y}" for x, y in p["outline"])
    return (f'<svg class="ov" viewBox="0 0 {p["frame_w"]} {p["frame_h"]}" preserveAspectRatio="none">'
            f'<polygon points="{pts}" fill="none" stroke="#000" stroke-opacity=".6" stroke-width="{max(2, p["frame_w"] / 400) * 2.2:.1f}"/>'
            f'<polygon points="{pts}" fill="rgba(255,255,255,.18)" stroke="#fff" stroke-width="{max(2, p["frame_w"] / 400):.1f}"/></svg>')


def _when(t: float | None) -> str:
    return dt.datetime.fromtimestamp(t).strftime("%d %b %Y %H:%M") if t else ""


def _pdf(html_text: str, out: Path) -> None:
    src = out.with_suffix(".html")
    src.write_text(html_text)
    cmd = [settings.chrome_path, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
           f"--user-data-dir={storage.tmp_dir() / 'chrome-profile'}", "--no-pdf-header-footer",
           f"--print-to-pdf={out}", src.as_uri()]
    try:
        r = subprocess.run(cmd, capture_output=True, timeout=180)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ReportError(f"PDF rendering failed: {e}") from e
    finally:
        src.unlink(missing_ok=True)
    if r.returncode != 0 or not out.exists() or out.stat().st_size < 1000:
        raise ReportError("PDF rendering failed. Check that Google Chrome is installed or set CHROME_PATH in .env.")


def survey_report(ws: str, s: dict, kind: str, include_dismissed: bool) -> dict:
    rdir = storage.workspace_dir(ws) / "reports"
    rdir.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    if kind == "csv":
        p = rdir / f"{s['code']}-detections-{stamp}.csv"
        p.write_bytes(csv_bytes(s, include_dismissed))
        return _save(ws, s["id"], "csv", f"{s['code']} · {s['name']} · CSV", p)
    allp = _potholes(s["id"], True)
    live = [p for p in allp if p["review_state"] != "dismissed"]
    shown = allp if include_dismissed else live
    grade = lambda p: p["reviewer_severity"] or p["severity"]
    counts = {g: sum(1 for p in live if grade(p) == g) for g in GRADE_LABEL}
    vm = s["video_meta"] or {}
    sdir = storage.survey_dir(s["workspace_id"], s["id"])
    rows = []
    for p in shown:
        img = sdir / "frames" / (p["frame_asset"] or "")
        b64 = base64.b64encode(img.read_bytes()).decode() if img.is_file() else ""
        m = p.get("measurement") or {}
        rows.append({
            "code": p["code"], "station": station(s, p), "grade": grade(p), "grade_label": GRADE_LABEL[grade(p)],
            "provisional": (p["severity_basis"] or "").startswith("Provisional"), "reviewer": bool(p["reviewer_severity"]),
            "basis": "Set by reviewer" if p["reviewer_severity"] else (p["severity_basis"] or ""),
            "conf": f"{p['confidence'] * 100:.1f}%", "depth": _measure(p, "max_depth_mm", "mm", 0), "area": _measure(p, "area_m2", "m²", 2),
            "volume": _measure(p, "volume_l", "L", 1), "review": REVIEW_LABEL[p["review_state"]],
            "review_at": _when(p["reviewed_at"] or p["dismissed_at"]), "img": f"data:image/jpeg;base64,{b64}", "svg": _overlay(p),
            "hits": p["hits"], "span": f"{fmt_t(p['t_first'])}–{fmt_t(p['t_last'])}",
            "loc": "No GPS" if p["lat"] is None else f"{p['lat']:.5f}, {p['lon']:.5f} ({p['loc_source'].upper()})",
            "outline": "Automatic" if p["outline"] else "Not available: the automatic outline was not reliable for this frame",
            "lw": "—" if m.get("length_m") is None else f"{m['length_m']:.2f} × {m['width_m']:.2f} m",
            "msource": m.get("source_label") or "Not measured (video only)",
        })
    mi = model_info(s.get("model_id") or settings.detector)
    analysed = s["analysed_s"] or 0
    dur = s["duration_s"] or 0
    details = [("Survey", f"{s['code']} · {s['name']}"), ("Road", s["road"] or "—"), ("Area", s["area"] or "—"),
               ("Direction / lane", " / ".join(x for x in (s["direction"], s["lane"]) if x) or "—"), ("Survey date", fmt_date(s["survey_date"]) or "—"),
               ("Video", f"{vm.get('filename', '—')} · {vm.get('width')}×{vm.get('height')} · {fmt_dur(dur)}"),
               ("Footage analysed", f"{fmt_dur(analysed)} of {fmt_dur(dur)}" + (f" ({fmt_dur(s['unusable_s'])} too dark or blurred, not analysed)" if (s["unusable_s"] or 0) >= 0.5 else "")),
               ("Location", {"none": "No GPS", "gpx": "GPX track", "csv": "CSV track", "srt": "Subtitle (SRT) track"}.get(s["location_source"], s["location_source"]))]
    if s.get("credit"):
        details.append(("Footage source", s["credit"]))
    method = [("Detection", f"{mi['label']}: {mi['description']}"),
              ("Model accuracy", "Not yet evaluated by RoadScope on South African test footage"),
              ("Counting", f"Each pothole is tracked across sampled frames ({settings.sample_fps:g} per second) and counted once"),
              ("Outlines", "Automatic, from colour and texture edges inside each detection box"),
              ("Measurements", "Depth and volume need an aligned LiDAR scan" if not any(p.get("measurement") for p in live) else "From aligned LiDAR returns, measured against a fitted road surface"),
              ("Sensitivity", f"{s['sensitivity']:.2f}")]
    subtitle = " · ".join(x for x in (s["area"], " ".join(x for x in (s["direction"], s["road"]) if x), fmt_date(s["survey_date"])) if x)
    out = rdir / f"{s['code']}-report-{stamp}.pdf"
    html_text = TEMPLATE.render(logo=LOGO, title=f"{s['code']} {s['name']}", fonts=_font_face(), s=s, kind_label="Survey report",
                                generated=dt.datetime.now().strftime("%d %b %Y %H:%M"), subtitle=subtitle, n_live=len(live), counts=counts,
                                coverage="—" if s["coverage_m"] is None else f"{s['coverage_m'] / 1000:.1f} km",
                                n_reviewed=sum(1 for p in live if p["review_state"] == "reviewed"), details=details, method=method,
                                route_svg=_route_svg(locations.route(s), [{"lon": p["lon"], "lat": p["lat"], "code": p["code"], "grade": grade(p)} for p in live if p["lat"] is not None]),
                                rows=rows, credit=mi["credit"])
    _pdf(html_text, out)
    return _save(ws, s["id"], "pdf", f"{s['code']} · {s['name']} · PDF", out)


COMPARE = Environment(autoescape=True).from_string(r"""<!doctype html><html><head><meta charset="utf-8"><style>{{ fonts|safe }}
@page{size:A4;margin:16mm 14mm}body{font-family:Inter,sans-serif;color:#141a26;font-size:10pt}
.mono{font-family:'JetBrains Mono',monospace;letter-spacing:.04em;text-transform:uppercase;font-size:7.5pt;color:#000}
.brand{display:flex;align-items:center;gap:8px;font-weight:600;font-size:13pt}.logo{width:22px;height:22px;border-radius:0;background:#000}
h1{font-size:20pt;margin:14px 0 4px}h2{font-size:12pt;margin:18px 0 8px}table{width:100%;border-collapse:collapse;font-size:9pt}
th{font-family:'JetBrains Mono',monospace;font-size:7pt;text-transform:uppercase;letter-spacing:.04em;text-align:left;background:#eef0f6;color:#5d6576;padding:6px 7px}
td{padding:7px;border-bottom:1px solid #dfe3ec}.muted{color:#5d6576}.note{border-left:3px solid #000;background:#f4f4f4;padding:8px 10px;margin:12px 0}
</style></head><body><div class="brand"><span class="logo"></span>RoadScope</div>
<div class="mono" style="margin-top:14px">Compare / generated {{ generated }}</div><h1>Road network comparison</h1>
<div class="muted">{{ a.code }} {{ a.name }} compared with {{ b.code }} {{ b.name }}</div>
<h2>Network breakdown</h2><table><tr><th>Metric</th><th>A · {{ a.name }}</th><th>B · {{ b.name }}</th><th>Difference (A − B)</th></tr>
{% for r in rows %}<tr><td>{{ r[0] }}</td><td>{{ r[1] }}</td><td>{{ r[2] }}</td><td>{{ r[3] }}</td></tr>{% endfor %}</table>
<h2>Estimated repair cost</h2><div class="note">{{ cost_note }}</div>
<div class="muted" style="font-size:8.5pt">Estimate = total measured pothole volume × unit rate. Patching only; excludes mobilisation, traffic control and taxes. Not a contractor quote.</div>
</body></html>""")


def compare_report(ws: str, a: dict, b: dict, cmp: dict) -> dict:
    from .compare import metrics
    ma, mb = metrics(a), metrics(b)
    def diff(x, y, unit, digits=0):
        if x is None or y is None:
            return "—"
        d = x - y
        return f"{'+' if d >= 0 else ''}{d:.{digits}f}{unit}"
    show = lambda v, unit, digits=0: "—" if v is None else f"{v:.{digits}f}{unit}"
    rows = [("Surveyed length", show(ma["length_km"], " km", 1), show(mb["length_km"], " km", 1), diff(ma["length_km"], mb["length_km"], " km", 1)),
            ("Detected potholes", show(ma["potholes"], ""), show(mb["potholes"], ""), diff(ma["potholes"], mb["potholes"], "")),
            ("Total pothole volume", show(ma["volume_l"], " L"), show(mb["volume_l"], " L"), diff(ma["volume_l"], mb["volume_l"], " L")),
            ("Pothole volume per km", show(ma["volume_per_km"], " L/km", 1), show(mb["volume_per_km"], " L/km", 1), diff(ma["volume_per_km"], mb["volume_per_km"], " L/km", 1))]
    if ma["volume_l"] is None or mb["volume_l"] is None:
        cost_note = "Awaiting LiDAR: repair cost needs measured pothole volume for every pothole on both sides."
    elif not cmp.get("rate"):
        cost_note = "No unit rate entered, so no cost is shown."
    else:
        r = cmp["rate"]
        cost_note = (f"A: {ma['volume_l']:.0f} L × {cmp['currency']} {r:g}/L = {cmp['currency']} {ma['volume_l'] * r:,.0f}. "
                     f"B: {mb['volume_l']:.0f} L × {cmp['currency']} {r:g}/L = {cmp['currency']} {mb['volume_l'] * r:,.0f}.")
    rdir = storage.workspace_dir(ws) / "reports"
    rdir.mkdir(parents=True, exist_ok=True)
    out = rdir / f"compare-{a['code']}-{b['code']}-{dt.datetime.now().strftime('%Y%m%d-%H%M%S')}.pdf"
    _pdf(COMPARE.render(fonts=_font_face(), a=a, b=b, rows=rows, cost_note=cost_note, generated=dt.datetime.now().strftime("%d %b %Y %H:%M")), out)
    return _save(ws, None, "compare_pdf", f"Compare {a['code']} vs {b['code']} · PDF", out)
