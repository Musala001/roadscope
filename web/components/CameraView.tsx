"use client";
import { Image as ImageIcon, Maximize, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Grade, Pothole, Survey } from "@/lib/api";
import { fmtCoord, fmtTime, locLabel } from "@/lib/format";

const SEV_STROKE: Record<Grade, string> = { high: "#ffac85", moderate: "#f7d58d", low: "#79e8c0", ungraded: "#9eaac0" };
export interface Layers { outlines: boolean; labels: boolean; others: boolean }

function poly(points: [number, number][]) {
  return points.map((p) => p.join(",")).join(" ");
}

export function CameraView({ survey, pothole, all, onSelect, layers }: {
  survey: Survey; pothole: Pothole; all: { code: string; id: string; grade: Grade }[]; onSelect: (code: string) => void; layers: Layers;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1000, h: 451 });
  const [view, setView] = useState({ s: 1, x: 0, y: 0 });
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const fw = pothole.frame_w, fh = pothole.frame_h;

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const clamp = useCallback((s: number, x: number, y: number) => {
    const W = fw * s, H = fh * s;
    const cx = W <= size.w ? (size.w - W) / 2 : Math.min(0, Math.max(size.w - W, x));
    const cy = H <= size.h ? (size.h - H) / 2 : Math.min(0, Math.max(size.h - H, y));
    return { s, x: cx, y: cy };
  }, [fw, fh, size]);

  // Fill the view and centre the selected pothole.
  const home = useCallback(() => {
    const cover = Math.max(size.w / fw, size.h / fh);
    const [bx, by, bw, bh] = pothole.box;
    const s = Math.min(cover * 1.0, Math.max(size.w / fw, (size.h * 0.32) / Math.max(bh, 1)));
    setView(clamp(s, size.w / 2 - (bx + bw / 2) * s, size.h / 2 - (by + bh / 2) * s));
  }, [size, fw, fh, pothole.box, clamp]);

  useEffect(() => { home(); }, [home, pothole.id]);
  useEffect(() => { setLoaded(false); setFailed(false); }, [pothole.frame_url]);

  const zoom = (f: number, cx = size.w / 2, cy = size.h / 2) => {
    setView((v) => {
      const min = Math.min(size.w / fw, size.h / fh);
      const s = Math.max(min, Math.min(v.s * f, 6));
      return clamp(s, cx - ((cx - v.x) / v.s) * s, cy - ((cy - v.y) / v.s) * s);
    });
  };

  const onWheel = (e: React.WheelEvent) => {
    const r = wrap.current!.getBoundingClientRect();
    zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
  };
  const onDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const d = drag.current;
    setView((v) => clamp(v.s, d.vx + e.clientX - d.x, d.vy + e.clientY - d.y));
  };
  const onUp = () => { drag.current = null; };
  const fullscreen = () => {
    const el = wrap.current?.closest(".view") as HTMLElement | null;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.();
  };

  const sw = 2 / view.s;  // keep strokes 2 px on screen
  const fs = 10 / view.s;
  const others = layers.others ? (pothole.others_in_frame || []) : [];
  const gradeOf = (code: string) => all.find((a) => a.code === code)?.grade || "ungraded";
  const [bx, by, bw, bh] = pothole.box;
  // callout placed up-right of the pothole, kept inside the frame
  const calloutX = Math.min(bx + bw + 40 / view.s, fw - 80 / view.s);
  const calloutY = Math.max(by - 34 / view.s, 6 / view.s);
  const anchor = pothole.outline ? pothole.outline.reduce((a, p) => (p[1] < a[1] ? p : a), pothole.outline[0]) : [bx + bw * 0.6, by];

  return (
    <>
      <div ref={wrap} className={`frame-wrap${drag.current ? " drag" : ""}`} onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove}
        onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={home} role="img"
        aria-label={`Video frame at ${fmtTime(pothole.t_best)} with pothole ${pothole.code} outlined`}>
        {pothole.frame_url && !failed && (
          <div className="frame-stage" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`, width: fw, height: fh }}>
            <img src={pothole.frame_url} width={fw} height={fh} alt="" draggable={false} onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
            {loaded && (
              <svg viewBox={`0 0 ${fw} ${fh}`} width={fw} height={fh}>
                {others.map((o) => {
                  const g = gradeOf(o.code);
                  const [ox, oy, ow, oh] = o.box;
                  return (
                    <g key={o.code} style={{ cursor: "pointer" }} onClick={(e) => { e.stopPropagation(); onSelect(o.code); }}>
                      {layers.outlines && (o.outline
                        ? <polygon points={poly(o.outline)} fill={`${SEV_STROKE[g]}26`} stroke={SEV_STROKE[g]} strokeWidth={sw} />
                        : <rect x={ox} y={oy} width={ow} height={oh} rx={4 / view.s} fill="none" stroke={SEV_STROKE[g]} strokeWidth={sw} strokeDasharray={`${5 / view.s} ${4 / view.s}`} />)}
                      {layers.labels && (
                        <g transform={`translate(${ox + ow + 8 / view.s}, ${oy - 6 / view.s})`}>
                          <rect width={(o.code.length * 6.2 + 12) / view.s} height={17 / view.s} y={-12 / view.s} rx={3 / view.s} fill="rgba(17,24,37,.92)" stroke={SEV_STROKE[g]} strokeWidth={1 / view.s} />
                          <text x={6 / view.s} y={0} fontSize={fs * 0.92} fill={SEV_STROKE[g]} fontFamily="JetBrains Mono, monospace">{o.code}</text>
                        </g>
                      )}
                    </g>
                  );
                })}
                {layers.outlines && (pothole.outline
                  ? <polygon points={poly(pothole.outline)} fill="rgba(193,174,255,.22)" stroke="#c1aeff" strokeWidth={sw} />
                  : <rect x={bx} y={by} width={bw} height={bh} rx={4 / view.s} fill="none" stroke="#c1aeff" strokeWidth={sw} strokeDasharray={`${5 / view.s} ${4 / view.s}`} />)}
                {layers.labels && (
                  <g>
                    <line x1={anchor[0]} y1={anchor[1]} x2={calloutX + 10 / view.s} y2={calloutY + 24 / view.s} stroke="#c1aeff" strokeWidth={1.2 / view.s} />
                    <g transform={`translate(${calloutX}, ${calloutY})`}>
                      <rect width={(pothole.code.length * 6.4 + 34) / view.s} height={25 / view.s} rx={4 / view.s} fill="#121824" stroke="#f1f3fa" strokeWidth={1 / view.s} />
                      <circle cx={11 / view.s} cy={12.5 / view.s} r={2.6 / view.s} fill="#f1f3fa" />
                      <text x={20 / view.s} y={16.5 / view.s} fontSize={fs} fill="#f1f3fa" fontFamily="JetBrains Mono, monospace">{pothole.code}</text>
                    </g>
                  </g>
                )}
              </svg>
            )}
          </div>
        )}
        {(failed || !pothole.frame_url) && (
          <div className="state"><div className="state-box"><div className="state-icon"><ImageIcon size={18} /></div>
            <h3>Frame unavailable</h3><p>The saved frame for {pothole.code} could not be loaded.</p></div></div>
        )}
      </div>
      <div className="ov ov-legend">
        <span><i />Video frame · {fmtTime(pothole.t_best)}</span>
        <span><i style={{ background: "#c1aeff" }} />{pothole.outline ? "Pothole boundaries" : "Detection box (outline not reliable)"}</span>
      </div>
      <div className="ov ov-zoom" role="group" aria-label="Zoom">
        <button onClick={() => zoom(1.25)} aria-label="Zoom in"><Plus size={16} /></button>
        <button onClick={() => zoom(0.8)} aria-label="Zoom out"><Minus size={16} /></button>
        <button onClick={fullscreen} aria-label="Full screen"><Maximize size={14} /></button>
      </div>
    </>
  );
}

export function cameraCaption(s: Survey, p: Pothole) {
  const left = ["Video frame", fmtTime(p.t_best), `${p.frame_w}×${p.frame_h}`, s.location_source === "none" ? "No GPS" : locLabel(s.location_source)];
  const right = p.lat != null && p.lon != null ? [`${p.code} GPS`, fmtCoord(p.lat, "lat"), fmtCoord(p.lon, "lon")] : [p.code, "No GPS position"];
  return { left, right };
}
