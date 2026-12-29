"use client";
import { Check, Copy, MapPin, RotateCcw, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Grade, Pothole, Survey } from "@/lib/api";
import { fmtCoord, fmtStamp, GRADE_LABEL, GRADE_SEVERITY_LABEL, station } from "@/lib/format";

export function SevChip({ grade, children }: { grade: Grade; children?: React.ReactNode }) {
  return <span className={`sev-chip sev-${grade}`}>{children ?? GRADE_LABEL[grade]}</span>;
}

function Tile({ k, v, unit, accent, est }: { k: string; v: string | null; unit?: string; accent?: boolean; est?: boolean }) {
  return (
    <div className="tile">
      <div className="k">{k}</div>
      {v == null ? <div className="v none">—</div> : (
        <div className={`v${accent ? " accent" : ""}`}>{v}{unit && <span className="u">{unit}</span>}{est && <span className="est">EST.</span>}</div>
      )}
    </div>
  );
}

export function DepthProfile({ p, onUploadLidar, readOnly }: { p: Pothole; onUploadLidar: () => void; readOnly: boolean }) {
  const prof = p.measurement?.profile;
  if (!prof || prof.length < 3) {
    return (
      <div className="chart">
        <svg width="100%" height="98" viewBox="0 0 326 98" preserveAspectRatio="none" aria-hidden>
          {[8, 34, 60].map((y) => <line key={y} x1="36" x2="322" y1={y} y2={y} stroke="#273143" strokeDasharray="2 3" />)}
        </svg>
        <div className="chart-await">
          <span className="label" style={{ color: "var(--accent)" }}>Awaiting LiDAR</span>
          <span style={{ fontSize: 11, color: "var(--text-2)", maxWidth: 250 }}>A depth profile needs a point cloud aligned with this survey.</span>
          {!readOnly && <button className="btn sm" onClick={onUploadLidar}><Upload size={12} />Add LAS/LAZ</button>}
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
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Depth profile, deepest ${deepest.depth_mm.toFixed(0)} mm`}>
        {ticks.map((t) => (
          <g key={t}>
            <text x={L - 14} y={y(t) + 3} textAnchor="end" fontSize="8" fill="#7b8599" fontFamily="JetBrains Mono">{t === 0 ? "0" : `−${t}`}</text>
          </g>
        ))}
        <polygon points={area} fill="#33284f" />
        <polyline points={line} fill="none" stroke="#ae98ff" strokeWidth="1.6" />
        <line x1={x(deepest.d_m)} x2={x(deepest.d_m)} y1={y(0)} y2={y(deepest.depth_mm)} stroke="#ae98ff" strokeDasharray="3 3" />
        <circle cx={x(deepest.d_m)} cy={y(deepest.depth_mm)} r="3.2" fill="#c1aeff" />
        <text x={L - 30} y={H - 4} fontSize="8" fill="#7b8599" fontFamily="JetBrains Mono">mm</text>
        {[0, deepest.d_m, len].map((d, i) => (
          <text key={i} x={x(d)} y={H - 4} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"} fontSize="8" fill="#7b8599" fontFamily="JetBrains Mono">{d.toFixed(2)} m</text>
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
    <aside className="card panel" aria-label="Selected detection">
      <div className="panel-top">
        <span className="label-10">Selected detection</span>
        <div style={{ position: "relative" }} ref={menuRef}>
          <button className={`sev-chip sev-${p.grade}`} onClick={() => !ro && setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu}
            title={ro ? p.severity_basis || "" : "Set a reviewer grade"} disabled={ro} style={ro ? { cursor: "default" } : undefined}>
            {GRADE_SEVERITY_LABEL[p.grade]}
          </button>
          {menu && (
            <div className="menu" role="menu" style={{ right: 0, top: 28, width: 250 }}>
              <span className="label">Reviewer grade</span>
              {(["high", "moderate", "low"] as Grade[]).map((g) => (
                <button key={g} role="menuitemradio" aria-checked={p.reviewer_severity === g} onClick={() => { onGrade(g); setMenu(false); }}>
                  <span className={`dot`} style={{ background: `var(--${g === "moderate" ? "mod" : g})` }} />{GRADE_LABEL[g]}
                  {p.reviewer_severity === g && <Check size={13} className="check" />}
                </button>
              ))}
              {p.reviewer_severity && <button onClick={() => { onGrade("clear"); setMenu(false); }}><RotateCcw size={12} />Clear reviewer grade</button>}
              <div className="hint" style={{ padding: "6px 9px 4px" }}>Automatic grade: {GRADE_LABEL[p.severity]}. {p.severity_basis}</div>
            </div>
          )}
        </div>
      </div>
      <h2 className="h2">Pothole {p.code}</h2>
      <div className="sub">{sub}{basis && <span style={{ color: "var(--mod)", marginLeft: 8, fontSize: 10.5 }}>· {basis}</span>}</div>
      <div className="gps">
        <div>
          <div className="label"><MapPin size={11} />GPS location<span style={{ margin: "0 6px", color: "var(--text-3)" }}>/</span>WGS 84</div>
          {p.lat != null && p.lon != null
            ? <div className="val">{fmtCoord(p.lat, "lat")}<span className="s">·</span>{fmtCoord(p.lon, "lon")}</div>
            : <div className="val" style={{ color: "var(--text-2)" }}>{survey.location_source === "none" ? "No GPS for this survey" : "Outside the uploaded track"}</div>}
        </div>
        <button className="btn sm" onClick={copy} disabled={p.lat == null}>{copied ? <Check size={12} /> : <Copy size={12} />}{copied ? "Copied" : "Copy"}</button>
      </div>
      <div className="rule" />
      <div className="sect-head"><h4>Geometry measurements</h4><span className="label">Metric</span></div>
      <div className="tiles">
        <Tile k="Length" v={m?.length_m != null ? m.length_m.toFixed(2) : null} unit="m" />
        <Tile k="Width" v={m?.width_m != null ? m.width_m.toFixed(2) : null} unit="m" />
        <Tile k="Max. depth" v={m?.max_depth_mm != null ? m.max_depth_mm.toFixed(0) : null} unit="mm" accent />
        <Tile k="Plan area" v={m?.area_m2 != null ? m.area_m2.toFixed(2) : null} unit="m²" />
        <Tile k="Volume" v={m?.volume_l != null ? m.volume_l.toFixed(1) : null} unit="L" />
        <Tile k="Confidence" v={(p.confidence * 100).toFixed(1)} unit="%" />
      </div>
      <div className="note">{note}</div>
      <div className="rule" />
      <div className="sect-head"><h4>Depth profile</h4><span className="label" style={{ color: "var(--accent)" }}>Section A–A′</span></div>
      <DepthProfile p={p} onUploadLidar={onUploadLidar} readOnly={ro} />
      <div className="review">
        <span className="review-status" title={p.reviewed_at ? `Saved ${fmtStamp(p.reviewed_at)}` : p.dismissed_at ? `Dismissed ${fmtStamp(p.dismissed_at)}` : undefined}>
          <span className={`dot${p.review_state === "reviewed" ? " done" : p.review_state === "dismissed" ? " dismissed" : ""}`} />
          {p.review_state === "reviewed" ? `Reviewed ${fmtStamp(p.reviewed_at)}` : p.review_state === "dismissed" ? "Dismissed as false detection" : "Pending review"}
        </span>
        {!ro && (
          <div className="review-actions">
            {p.review_state === "dismissed"
              ? <button className="btn md" onClick={() => onReview("pending")} disabled={busy}><RotateCcw size={13} />Restore</button>
              : <button className="btn md ghost" onClick={() => onReview("dismissed")} disabled={busy} title="Not a pothole: remove it from counts and reports">Dismiss</button>}
            {p.review_state === "reviewed"
              ? <button className="btn md" onClick={() => onReview("pending")} disabled={busy}><RotateCcw size={13} />Undo</button>
              : p.review_state !== "dismissed" && <button className="btn primary" onClick={() => onReview("reviewed")} disabled={busy}><Check size={14} />Mark as reviewed</button>}
          </div>
        )}
        {ro && <span className="hint">Example survey · read-only</span>}
      </div>
    </aside>
  );
}
