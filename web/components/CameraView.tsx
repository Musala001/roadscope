"use client";
import { Maximize, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Pothole, Survey } from "@/lib/api";
import { fmtCoord, fmtTime, locLabel } from "@/lib/format";

/** On phones without element full screen (iPhone) the view itself is stretched over the page. */
export function toggleFull(el: HTMLElement | null) {
  if (!el) return;
  if (document.fullscreenElement) document.exitFullscreen();
  else if (el.requestFullscreen) el.requestFullscreen().catch(() => el.classList.toggle("full"));
  else el.classList.toggle("full");
}
export interface Layers { outlines: boolean; labels: boolean; others: boolean }

function poly(points: [number, number][]) {
  return points.map((p) => p.join(",")).join(" ");
}

export function CameraView({ pothole, onSelect, layers }: {
  pothole: Pothole; onSelect: (code: string) => void; layers: Layers;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1000, h: 451 });
  const [view, setView] = useState({ s: 1, x: 0, y: 0 });
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const touches = useRef(new Map<number, [number, number]>());
  const [close, setClose] = useState(false); // zoomed in by hand: one finger then moves the picture instead of the page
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
    setClose(false);
    setView(clamp(s, size.w / 2 - (bx + bw / 2) * s, size.h / 2 - (by + bh / 2) * s));
  }, [size, fw, fh, pothole.box, clamp]);

  useEffect(() => { home(); }, [home, pothole.id]);
  useEffect(() => { setLoaded(false); setFailed(false); }, [pothole.frame_url]);

  const zoom = (f: number, cx = size.w / 2, cy = size.h / 2) => {
    setClose(f > 1 || close);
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
    touches.current.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.current.size > 1) { drag.current = null; return; }
    if (e.pointerType === "mouse") (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  };
  const onMove = (e: React.PointerEvent) => {
    const t = touches.current, before = t.get(e.pointerId);
    if (before && t.size === 2) { // pinch
      const [other] = [...t.entries()].filter(([id]) => id !== e.pointerId).map(([, p]) => p), r = wrap.current!.getBoundingClientRect();
      const far = (p: number[]) => Math.hypot(p[0] - other[0], p[1] - other[1]);
      t.set(e.pointerId, [e.clientX, e.clientY]);
      zoom(far([e.clientX, e.clientY]) / Math.max(1, far(before)), (e.clientX + other[0]) / 2 - r.left, (e.clientY + other[1]) / 2 - r.top);
      return;
    }
    if (!drag.current) return;
    const d = drag.current;
    setView((v) => clamp(v.s, d.vx + e.clientX - d.x, d.vy + e.clientY - d.y));
  };
  const onUp = (e: React.PointerEvent) => { touches.current.delete(e.pointerId); drag.current = null; };
  const fullscreen = () => toggleFull(wrap.current?.closest(".view") as HTMLElement | null);

  const u = 1 / view.s, wide = (t: string) => t.length * 8 + 16; // sizes in screen pixels, whatever the zoom
  const others = layers.others ? (pothole.others_in_frame || []) : [];
  const [bx, by, bw, bh] = pothole.box;
  // white corners round the chosen pothole, with its number on top
  const L = Math.max(10 * u, Math.min(bw * 0.24, 26 * u)), pad = 9 * u;
  const corners = [[bx - pad, by - pad, 1, 1], [bx + bw + pad, by - pad, -1, 1], [bx - pad, by + bh + pad, 1, -1], [bx + bw + pad, by + bh + pad, -1, -1]].map(([x, y, a, b]) => [Math.max(2 * u, Math.min(fw - 2 * u, x)), Math.max(2 * u, Math.min(fh - 2 * u, y)), a, b]).map(([x, y, a, b]) => `M${x + a * L} ${y}H${x}V${y + b * Math.min(L, bh * 0.45 + pad)}`).join("");
  const tagX = Math.max(4 * u, Math.min(bx - pad, fw - (wide(pothole.code) + 4) * u)), tagY = by - pad - 34 * u < 0 ? by + bh + pad + 6 * u : by - pad - 34 * u;

  return (
    <>
      <div ref={wrap} className={`frame-wrap${drag.current ? " drag" : ""}`} onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove}
        onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={home} role="img" style={{ touchAction: close ? "none" : "pan-y" }}
        aria-label={`Video frame at ${fmtTime(pothole.t_best)} with pothole ${pothole.code} outlined`}>
        {pothole.frame_url && !failed && (
          <div className="frame-stage" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`, width: fw, height: fh }}>
            <img src={pothole.frame_url} width={fw} height={fh} alt="" draggable={false} onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
            {loaded && (
              <svg viewBox={`0 0 ${fw} ${fh}`} width={fw} height={fh}>
                {others.map((o) => {
                  const [ox, oy, ow, oh] = o.box, no = o.code.replace(/^PH-0*/, ""), nw = no.length * 8 + 13, tx = Math.min(ox + ow / 2 - (nw * u) / 2, fw - nw * u); // number only: the full code would cover its neighbours
                  return (
                    <g key={o.code} style={{ cursor: "pointer" }} onClick={(e) => { e.stopPropagation(); onSelect(o.code); }}>
                      {layers.outlines && [["#000", 3.6], ["#fff", 1.4]].map(([c, n]) => (o.outline
                        ? <polygon key={c} points={poly(o.outline)} fill="transparent" stroke={c as string} strokeOpacity={c === "#000" ? 0.5 : 0.85} strokeWidth={(n as number) * u} />
                        : <rect key={c} x={ox} y={oy} width={ow} height={oh} fill="transparent" stroke={c as string} strokeOpacity={c === "#000" ? 0.5 : 0.85} strokeWidth={(n as number) * u} strokeDasharray={`${6 * u} ${5 * u}`} />))}
                      {layers.labels && (
                        <g transform={`translate(${Math.max(0, tx)}, ${oy - 27 * u < 0 ? oy + oh + 5 * u : oy - 27 * u}) scale(${u})`}>
                          <rect width={nw} height={22} rx={4} fill="#15191c" /><text x={6.5} y={15.8} fontSize={13} fontWeight={700} fill="#fff">{no}</text>
                        </g>
                      )}
                    </g>
                  );
                })}
                {layers.outlines && pothole.outline && <><polygon points={poly(pothole.outline)} fill="rgba(255,210,31,.2)" stroke="#000" strokeOpacity={0.55} strokeWidth={5.5 * u} /><polygon points={poly(pothole.outline)} fill="none" stroke="#ffd21f" strokeWidth={2.4 * u} /></>}
                {layers.outlines && <><path d={corners} fill="none" stroke="#000" strokeOpacity={0.55} strokeWidth={6 * u} /><path d={corners} fill="none" stroke="#ffd21f" strokeWidth={3 * u} /></>}
                {layers.labels && (
                  <g transform={`translate(${tagX}, ${tagY}) scale(${u})`}>
                    <rect width={wide(pothole.code) + 4} height={28} rx={5} fill="#ffd21f" /><text x={10} y={19.5} fontSize={14.5} fontWeight={800} fill="#000">{pothole.code}</text>
                  </g>
                )}
              </svg>
            )}
          </div>
        )}
        {(failed || !pothole.frame_url) && (
          <div className="state"><div className="state-box"><h3>Frame unavailable</h3><p>The saved frame for {pothole.code} could not be loaded.</p></div></div>
        )}
      </div>
      <div className="ov ov-legend">
        <span>{fmtTime(pothole.t_best)}</span>
        {!pothole.outline && <span className="label second">No reliable outline, box only</span>}
      </div>
      <div className="ov ov-zoom" role="group" aria-label="Zoom">
        <button onClick={() => zoom(1.25)} aria-label="Zoom in"><Plus size={20} /></button>
        <button onClick={() => zoom(0.8)} aria-label="Zoom out"><Minus size={20} /></button>
        <button onClick={fullscreen} aria-label="Full screen"><Maximize size={20} /></button>
      </div>
    </>
  );
}

export function cameraCaption(s: Survey, p: Pothole) {
  const left = ["Video frame", fmtTime(p.t_best), `${p.frame_w}×${p.frame_h}`, s.location_source === "none" ? "No GPS" : locLabel(s.location_source)];
  const right = p.lat != null && p.lon != null ? [`${p.code} GPS`, fmtCoord(p.lat, "lat"), fmtCoord(p.lon, "lon")] : [p.code, "No GPS position"];
  return { left, right };
}
