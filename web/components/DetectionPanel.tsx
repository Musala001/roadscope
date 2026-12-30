"use client";
import { Check, Copy, RotateCcw, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Grade, Pothole, Survey } from "@/lib/api";
import { fmtCoord, fmtStamp, GRADE_LABEL, GRADE_SEVERITY_LABEL, station } from "@/lib/format";

export function SevChip({ grade, children }: { grade: Grade; children?: React.ReactNode }) {
  return <span className={`sev-chip sev-${grade}`}>{children ?? GRADE_LABEL[grade]}</span>;
}

function Tile({ k, v, unit, est }: { k: string; v: string | null; unit?: string; est?: boolean }) {
  return (
    <div className="tile">
      <div className="k">{k}</div>
      {v == null ? <div className="v none">—</div> : (
        <div className="v">{v}{unit && <span className="u">{unit}</span>}{est && <span className="est">EST.</span>}</div>
      )}
    </div>
  );
}

export function DepthProfile({ p, onUploadLidar, readOnly }: { p: Pothole; onUploadLidar: () => void; readOnly: boolean }) {
  const prof = p.measurement?.profile;
  if (!prof || prof.length < 3) {
    return (
      <div className="chart">
        <div className="chart-await">
          <span>Awaiting LiDAR: depth needs a point cloud.</span>
          {!readOnly && <button className="btn sm" onClick={onUploadLidar}><Upload size={16} />Add LAS/LAZ</button>}
        </div>
      </div>
    );
  }
  const W = 326, H = 98, L = 36, R = 4, T = 6, B = 22;
  const maxD = Math.max(...prof.map((q) => q.depth_mm), 10);
  const top = Math.ceil(maxD / 40) * 40;
  const len = prof[prof.length - 1].d_m;
  const x = (d: number) => L + (d / len) * (W - L - R);
  const y = (mm: number) => T + (mm / top) * (H - T - B);
  const deepest = prof.reduce((a, q) => (q.depth_mm > a.depth_mm ? q : a), prof[0]);
  const line = prof.map((q) => `${x(q.d_m).toFixed(1)},${y(q.depth_mm).toFixed(1)}`).join(" ");
  const area = `${x(0)},${y(0)} ${line} ${x(len)},${y(0)}`;
  const ticks = [0, top / 2, top];
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Depth profile, deepest ${deepest.depth_mm.toFixed(0)} mm`}>
        {ticks.map((t) => (
          <g key={t}>
            <text x={L - 14} y={y(t) + 3} textAnchor="end" fontSize="11" fill="var(--text-3)">{t === 0 ? "0" : `−${t}`}</text>
          </g>
        ))}
        <polygon points={area} fill="#ffd21f" fillOpacity={0.45} />
        <polyline points={line} fill="none" stroke="var(--text)" strokeWidth="1.8" />
        <line x1={x(deepest.d_m)} x2={x(deepest.d_m)} y1={y(0)} y2={y(deepest.depth_mm)} stroke="var(--text)" strokeDasharray="3 3" />
        <circle cx={x(deepest.d_m)} cy={y(deepest.depth_mm)} r="3.6" fill="var(--text)" />
        <text x={L - 30} y={H - 4} fontSize="11" fill="var(--text-3)">mm</text>
        {[0, deepest.d_m, len].map((d, i) => (
          <text key={i} x={x(d)} y={H - 4} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"} fontSize="11" fill="var(--text-3)">{d.toFixed(2)} m</text>
        ))}
      </svg>
    </div>
  );
}

export function DetectionPanel({ survey, p, onReview, onGrade, onUploadLidar, busy }: {
  survey: Survey; p: Pothole; onReview: (s: "reviewed" | "pending" | "dismissed") => void; onGrade: (g: Grade | "clear") => void;
  onUploadLidar: () => void; busy: boolean;
}) {
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const ro = survey.is_example;
  const m = p.measurement;
  useEffect(() => {
    const h = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const copy = async () => {
    if (p.lat == null || p.lon == null) return;
    await navigator.clipboard.writeText(`${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const lidar = m?.source === "lidar";
  const note = lidar ? "Depth and volume from aligned LiDAR returns."
    : "Video only: no measured scale, so size, depth and volume are not measured.";
  const sub = [station(survey, p), [survey.direction, survey.lane ? `lane ${survey.lane}` : ""].filter(Boolean).join(", ")].filter(Boolean).join("  ·  ");
  const basis = p.reviewer_severity ? "Reviewer grade" : p.severity_basis?.startsWith("Provisional") ? "Provisional · size only" : null;

  return (
    <aside className="panel" aria-label="Selected detection">
      <div className="panel-top">
        <span className="label">Selected pothole</span>
        <div style={{ position: "relative" }} ref={menuRef}>
          <button className={`sev-chip sev-${p.grade}`} onClick={() => !ro && setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu}
            title={ro ? p.severity_basis || "" : "Set a reviewer grade"} disabled={ro} >
            {GRADE_SEVERITY_LABEL[p.grade]}
          </button>
          {menu && (
            <div className="menu" role="menu" style={{ right: 0, top: 46, width: 290 }}>
              <span className="label">Reviewer grade</span>
              {(["high", "moderate", "low"] as Grade[]).map((g) => (
                <button key={g} role="menuitemradio" aria-checked={p.reviewer_severity === g} onClick={() => { onGrade(g); setMenu(false); }}>
                  <span className={`dot ${g}`} />{GRADE_LABEL[g]}
                  {p.reviewer_severity === g && <Check size={17} className="check" />}
                </button>
              ))}
              {p.reviewer_severity && <button onClick={() => { onGrade("clear"); setMenu(false); }}><RotateCcw size={16} />Clear reviewer grade</button>}
              <div className="hint" style={{ padding: "8px 12px" }}>Automatic grade: {GRADE_LABEL[p.severity]}. {p.severity_basis}</div>
            </div>
          )}
        </div>
      </div>
      <h2 className="h2">{p.code}</h2>
      <div className="sub">{sub}{basis && <span className="faint"> · {basis}</span>}</div>
      <div className="gps">
        <div>
          <div className="label">GPS location, WGS 84</div>
          {p.lat != null && p.lon != null
            ? <div className="val">{fmtCoord(p.lat, "lat")}<span className="s">·</span>{fmtCoord(p.lon, "lon")}</div>
            : <div className="val muted">{survey.location_source === "none" ? "No GPS for this survey" : "Outside the uploaded track"}</div>}
        </div>
        <button className="btn sm" onClick={copy} disabled={p.lat == null}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? "Copied" : "Copy"}</button>
      </div>
      <div className="sect-head"><h4>Measurements</h4></div>
      <div className="tiles">
        <Tile k="Length" v={m?.length_m != null ? m.length_m.toFixed(2) : null} unit="m" />
        <Tile k="Width" v={m?.width_m != null ? m.width_m.toFixed(2) : null} unit="m" />
        <Tile k="Max. depth" v={m?.max_depth_mm != null ? m.max_depth_mm.toFixed(0) : null} unit="mm" />
        <Tile k="Plan area" v={m?.area_m2 != null ? m.area_m2.toFixed(2) : null} unit="m²" />
        <Tile k="Volume" v={m?.volume_l != null ? m.volume_l.toFixed(1) : null} unit="L" />
        <Tile k="Confidence" v={(p.confidence * 100).toFixed(1)} unit="%" />
      </div>
      <p className="note">{note}</p>
      <div className="sect-head"><h4>Depth profile</h4><span className="label">Section A–A′</span></div>
      <DepthProfile p={p} onUploadLidar={onUploadLidar} readOnly={ro} />
      <div className="review">
        <span className="review-status" title={p.reviewed_at ? `Saved ${fmtStamp(p.reviewed_at)}` : p.dismissed_at ? `Dismissed ${fmtStamp(p.dismissed_at)}` : undefined}>
          <span className={`dot${p.review_state === "reviewed" ? " done" : p.review_state === "dismissed" ? " dismissed" : ""}`} />
          {p.review_state === "reviewed" ? `Reviewed ${fmtStamp(p.reviewed_at)}` : p.review_state === "dismissed" ? "Dismissed as false detection" : "Pending review"}
        </span>
        {!ro && (
          <div className="review-actions">
            {p.review_state === "dismissed"
              ? <button className="btn" onClick={() => onReview("pending")} disabled={busy}><RotateCcw size={18} />Restore</button>
              : <button className="btn" onClick={() => onReview("dismissed")} disabled={busy} title="Remove it from the picture, the scan, the map, the totals and the report">Not a pothole</button>}
            {p.review_state === "reviewed"
              ? <button className="btn" onClick={() => onReview("pending")} disabled={busy}><RotateCcw size={18} />Undo</button>
              : p.review_state !== "dismissed" && <button className="btn primary" onClick={() => onReview("reviewed")} disabled={busy}><Check size={20} />Mark as reviewed</button>}
          </div>
        )}
        {ro && <span className="hint">Example survey · read-only</span>}
      </div>
    </aside>
  );
}
