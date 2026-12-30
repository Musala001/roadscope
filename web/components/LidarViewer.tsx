"use client";
import { Link2, Maximize, Minus, Plus, Unlink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Lidar, LidarWindow, Pothole, Survey } from "@/lib/api";
import { toggleFull } from "./CameraView";
import { api, lidarWindow } from "@/lib/api";

const TALLER = (near: boolean) => (near ? 2.5 : 6); // heights are exaggerated so centimetre depressions are visible
const LO = -80, HI = 20; // legend range in mm (as designed); colours clamp outside it
const RAMP = ["#fff0a0", "#ffd21f", "#ffab1a", "#e0742e", "#8d6f6a", "#5b6b78", "#465560"]; // deep is bright: the holes are what matters

function rampColor(mm: number, out: THREE.Color) {
  const t = Math.min(1, Math.max(0, (mm - LO) / (HI - LO)));
  const f = t * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(f));
  out.set(RAMP[i]).lerp(new THREE.Color(RAMP[i + 1]), f - i);
  return out;
}

export default function LidarViewer({ survey, lidar, pothole, onChanged }: { survey: Survey; lidar: Lidar; pothole: Pothole | null; onChanged: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [hdr, setHdr] = useState<LidarWindow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [axes, setAxes] = useState<{ x: number[]; y: number[]; z: number[] }>({ x: [14, 0], y: [0, -14], z: [8, 8] });
  const [labels, setLabels] = useState<{ key: string; text: string; x: number; y: number; kind: string }[]>([]);
  const [linkOpen, setLinkOpen] = useState(false);
  const ctl = useRef<{ zoom: (f: number) => void; fit: () => void } | null>(null);

  useEffect(() => {
    let alive = true;
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x101417);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(38, 1, 0.05, 200);
    const controls = new OrbitControls(cam, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.maxPolarAngle = Math.PI * 0.49;
    const size = () => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h);
      cam.aspect = w / Math.max(h, 1);
      cam.updateProjectionMatrix();
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);
    const anchors: { key: string; text: string; kind: string; p: THREE.Vector3 }[] = [];
    let frame = 0;
    const tick = () => {
      if (!alive) return;
      controls.update();
      renderer.render(scene, cam);
      // axis widget: project world axes with the camera rotation only
      const q = cam.quaternion.clone().invert();
      const proj = (v: THREE.Vector3) => { const r = v.clone().applyQuaternion(q); return [r.x * 15, -r.y * 15]; };
      if (frame % 3 === 0) {
        setAxes({ x: proj(new THREE.Vector3(1, 0, 0)), y: proj(new THREE.Vector3(0, 0, -1)), z: proj(new THREE.Vector3(0, 1, 0)) });
        const w = el.clientWidth, h = el.clientHeight;
        setLabels(anchors.map((a) => { const v = a.p.clone().project(cam); return { key: a.key, text: a.text, kind: a.kind, x: (v.x + 1) / 2 * w, y: (1 - v.y) / 2 * h }; })
          .filter((l) => l.x > 0 && l.y > 0 && l.x < w && l.y < h));
      }
      frame++;
      requestAnimationFrame(tick);
    };
    setErr(null);
    lidarWindow(survey.id, pothole?.id).then(({ data: buf, header: h }) => {
      if (!alive) return;
      const n = buf.length / 4, EXAG = TALLER(!!h.outline);
      const spacing = Math.sqrt((h.window_m[0] * h.window_m[1]) / Math.max(1, n)); // points as large as the gaps between them read as a surface
      const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
      const c = new THREE.Color();
      for (let i = 0; i < n; i++) {
        // scene axes: x east, y up (exaggerated), z south
        pos[i * 3] = buf[i * 4]; pos[i * 3 + 1] = buf[i * 4 + 2] * EXAG; pos[i * 3 + 2] = -buf[i * 4 + 1];
        rampColor(buf[i * 4 + 3], c);
        col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.BufferAttribute(col, 3));
      scene.add(new THREE.Points(g, new THREE.PointsMaterial({ size: Math.min(0.09, Math.max(0.02, spacing * 2.2)), vertexColors: true, sizeAttenuation: true })));
      // height of the road surface at a point, so outlines lie flat on it
      const heightAt = (x: number, y: number) => {
        let s = 0, k = 0;
        for (let i = 0; i < n && k < 60; i += 7) { const dx = buf[i * 4] - x, dy = buf[i * 4 + 1] - y; if (dx * dx + dy * dy < 0.09) { s += buf[i * 4 + 2] - buf[i * 4 + 3] / 1000; k++; } }
        return k ? (s / k) * EXAG + 0.02 : 0.02;
      };
      const loop = (pts: [number, number][], color: number) => {
        const v = pts.map(([x, y]) => new THREE.Vector3(x, heightAt(x, y), -y));
        const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(v), new THREE.LineBasicMaterial({ color }));
        scene.add(line);
        return v;
      };
      for (const cand of h.candidates) {
        const sel = h.outline && cand.xy[0] === 0 && cand.xy[1] === 0;
        const v = loop(cand.outline, sel || cand.linked_to === h.pothole ? 0xffd21f : cand.linked_to ? 0xc8c8c8 : 0x8c8c8c);
        const top = v.reduce((a, b) => (b.z < a.z ? b : a), v[0]);
        anchors.push({ key: cand.id, text: cand.linked_to || `Scan ${cand.depth_mm.toFixed(0)} mm`, kind: cand.linked_to === h.pothole ? "sel" : cand.linked_to ? "other" : "cand", p: top.clone().add(new THREE.Vector3(0, 0.1, 0)) });
      }
      if (h.section) {
        const a = new THREE.Vector3(h.section.a[0], heightAt(h.section.a[0], h.section.a[1]), -h.section.a[1]);
        const b = new THREE.Vector3(h.section.b[0], heightAt(h.section.b[0], h.section.b[1]), -h.section.b[1]);
        const dash = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.04, gapSize: 0.03 }));
        dash.computeLineDistances();
        scene.add(dash);
        anchors.push({ key: "A", text: "A", kind: "ab", p: a }, { key: "A2", text: "A′", kind: "ab", p: b });
      }
      const fit = () => {
        const tall = cam.aspect < 1 ? 1.25 : 1; // a phone held upright sees less to the sides
        if (h.outline) { // close enough to see into the hole, whatever its size
          const r = Math.max(0.5, ...h.outline.map(([x, y]) => Math.hypot(x, y)));
          cam.position.set(r * 1.1 * tall, r * 4.6 * tall, r * 3.6 * tall);
        } else cam.position.set(0, h.window_m[0] * 0.45 * tall, h.window_m[1] * 0.95 * tall);
        controls.target.set(0, 0, 0);
        controls.update();
      };
      ctl.current = {
        zoom: (f: number) => { cam.position.sub(controls.target).multiplyScalar(1 / f).add(controls.target); controls.update(); },
        fit,
      };
      fit();
      setHdr(h);
      tick();
    }).catch((e) => alive && setErr(e.message));
    return () => { alive = false; ro.disconnect(); controls.dispose(); renderer.dispose(); el.innerHTML = ""; };
  }, [survey.id, pothole?.id, pothole?.measurement?.candidate_id, survey.counts?.dismissed]); // a dismissed or newly linked pothole changes what is marked

  const link = async (cid: string | null) => {
    if (!pothole) return;
    setLinkOpen(false);
    try { await api(`/potholes/${pothole.id}/lidar-link`, { method: "POST", json: { candidate_id: cid } }); onChanged(); }
    catch (e) { setErr((e as Error).message); }
  };
  const fullscreen = () => toggleFull(host.current?.closest(".view") as HTMLElement | null);
  const al = lidar.alignment as { message?: string; reason?: string } | null;

  return (
    <>
      <div ref={host} style={{ position: "absolute", inset: 0 }} aria-label="3D point cloud" />
      {labels.map((l) => (
        <div key={l.key} className="ov ov-chip" style={{ left: l.x, top: l.y, transform: "translate(-50%, -120%)", pointerEvents: "none",
          ...(l.kind === "sel" ? { background: "#ffd21f", color: "#15191c", fontWeight: 800 } : {}), padding: l.kind === "ab" ? "3px 6px" : undefined }}>{l.text}</div>
      ))}
      <div className="ov ov-legend">
        <span>LiDAR returns</span>
        <span className="second"><i className="line" />Pothole boundaries</span>
      </div>
      <div className="ov ov-axes" aria-hidden>
        <svg width="58" height="46" viewBox="-29 -23 58 46">
          {([["x", "#8c8c8c"], ["y", "#c8c8c8"], ["z", "#fff"]] as const).map(([k, c]) => (
            <g key={k}><line x1="0" y1="4" x2={axes[k][0]} y2={axes[k][1] + 4} stroke={c} strokeWidth="1.4" />
              <text x={axes[k][0] * 1.25} y={axes[k][1] * 1.25 + 7} fontSize="10" fill={c} textAnchor="middle">{k}</text></g>
          ))}
        </svg>
      </div>
      <div className="ov ov-scale">
        <div className="label">Relative elevation</div>
        <div className="ramp" style={{ background: `linear-gradient(90deg, ${RAMP.join(",")})` }} />
        <div className="label ends"><span>{LO} mm</span><span>0</span><span>+{HI} mm</span></div>
      </div>
      <div className="ov ov-zoom" role="group" aria-label="Zoom">
        <button onClick={() => ctl.current?.zoom(1.25)} aria-label="Zoom in"><Plus size={20} /></button>
        <button onClick={() => ctl.current?.zoom(0.8)} aria-label="Zoom out"><Minus size={20} /></button>
        <button onClick={fullscreen} aria-label="Full screen"><Maximize size={20} /></button>
      </div>
      <div className="ov ov-chip ov-hint">Drag to orbit<span className="cap-sep">·</span>Scroll to zoom<span className="cap-sep">·</span>Height ×{TALLER(!!hdr?.outline)}</div>
      {pothole && hdr && !survey.is_example && (
        <div className="ov-link">
          <button className="btn sm" onClick={() => setLinkOpen((v) => !v)}><Link2 size={16} />{pothole.measurement?.candidate_id ? `Linked to scan · ${pothole.measurement.link}` : "Link to a scan depression"}</button>
          {linkOpen && (
            <div className="menu" style={{ top: 42, left: 0, width: 280, maxHeight: 260, overflow: "auto" }}>
              <span className="label">Depressions found in the scan</span>
              {hdr.all_candidates.length === 0 && <div className="hint" style={{ padding: "4px 12px" }}>None found.</div>}
              {hdr.all_candidates.map((c) => (
                <button key={c.id} onClick={() => link(c.id)}>{c.depth_mm.toFixed(0)} mm · {c.volume_l.toFixed(1)} L{c.linked_to && <span className="faint" style={{ marginLeft: "auto" }}>{c.linked_to}</span>}</button>
              ))}
              {pothole.measurement?.candidate_id && <button onClick={() => link(null)}><Unlink size={16} />Remove link</button>}
            </div>
          )}
          {!linkOpen && al?.message && !pothole.measurement && <p>{al.reason === "no_gps" ? "No GPS track, so potholes are linked to the scan by hand." : al.message}</p>}
        </div>
      )}
      {err && <div className="state"><div className="state-box"><h3>Could not show the point cloud</h3><p>{err}</p></div></div>}
      {hdr && <span className="sr-only">{hdr.points_sent} of {hdr.points_in_window} points shown</span>}
    </>
  );
}
