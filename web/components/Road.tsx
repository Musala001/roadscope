"use client";
import { useEffect, useRef } from "react";

// A road made of dots, driven towards you. Potholes are dents in it; each is bracketed as it comes into range.
// Purely a drawing: nothing here is a detection, so it shows no numbers.
interface Pit { z: number; x: number; r: number; wob: number; at: number }
const ROWS = 120, COLS = 76, FAR = 22, HALF = 3.2;

export function Road() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!, g = c.getContext("2d")!, calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0, h = 0, raf = 0, prev = 0, s = 0, look = 0, aim = 0, next = 5, seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let pits: Pit[] = [];
    const add = (z: number) => pits.push({ z, x: (rnd() - 0.5) * HALF * 1.25, r: 0.42 + rnd() * 0.5, wob: rnd() * 6, at: 0 });
    for (let z = 5; z < FAR; z += 3.4 + rnd() * 2.6) { add(z); next = z; }
    const size = () => { const d = Math.min(1.5, devicePixelRatio || 1); w = c.clientWidth; h = c.clientHeight; c.width = w * d; c.height = h * d; g.setTransform(d, 0, 0, d, 0, 0); };
    const hz = () => h * 0.44, f = () => Math.max(w * 0.42, h * 0.62);
    const at = (x: number, y: number, z: number): [number, number] => [w / 2 + ((x - look * 0.5) / z) * f() + (look * w * 0.05 * z) / FAR, hz() + ((1.25 + y) / z) * f()];
    const depth = (x: number, z: number) => {
      let d = 0;
      for (const p of pits) {
        const dx = x - p.x, dz = (z - p.z) * 0.8, a = Math.atan2(dz, dx), r = p.r * (1 + 0.16 * Math.sin(a * 3 + p.wob) + 0.09 * Math.sin(a * 5 - p.wob)), q = Math.hypot(dx, dz) / r;
        if (q < 1) d = Math.max(d, (1 - q ** 4) * 0.4);
      }
      return d;
    };
    const draw = () => {
      g.fillStyle = "#000"; g.fillRect(0, 0, w, h);
      const gap = FAR / ROWS, off = s % gap;
      for (let i = ROWS; i > 0; i--) {
        const z = i * gap - off + 0.9, fade = Math.min(1, (FAR + 1 - z) / 9), dot = Math.max(0.9, Math.min(4.4, 8 / z)), dash = Math.floor((s + z) / 1.7) % 2 === 0;
        for (let k = 0; k <= COLS; k++) {
          const x = (k / COLS - 0.5) * 2 * HALF, edge = k < 1 || k > COLS - 1, mid = Math.abs(k - COLS / 2) < 0.6 && dash, d = depth(x, z), [X, Y] = at(x, d, z);
          if (X < -4 || X > w + 4 || Y > h + 4) continue;
          const shade = edge || mid ? 1 : d > 0.02 ? (z > 1 && depth(x, z + 0.12) < d - 0.05 ? 1 : 0.16) : 0.55;
          g.fillStyle = `rgba(255,255,255,${(shade * fade).toFixed(2)})`;
          const n = edge || mid ? dot * 1.7 : dot;
          g.fillRect(X - n / 2, Y - n / 2, n, n);
        }
      }
      g.strokeStyle = "#fff"; g.lineWidth = 2;
      for (const p of pits) {
        if (p.z > 10.5 || p.z < 1.7) continue;
        p.at = calm ? 1 : Math.min(1, p.at + 0.07);
        const m = p.r * (1.2 + (1 - p.at) * 1.6), [x0, y0] = at(p.x - m, 0, p.z + m * 1.1), [x1] = at(p.x + m, 0, p.z), [, y1] = at(p.x, 0, Math.max(0.9, p.z - m * 1.1)), L = Math.min(22, (x1 - x0) * 0.22);
        g.globalAlpha = p.at; g.beginPath();
        for (const [X, Y, a, b] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]] as const) { g.moveTo(X + a * L, Y); g.lineTo(X, Y); g.lineTo(X, Y + b * L * 0.7); }
        g.stroke(); g.globalAlpha = 1;
      }
    };
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - prev < 30) return;
      const dt = Math.min(0.08, (t - prev) / 1000), move = dt * 2.5;
      prev = t; s += move; look += (aim - look) * 0.06;
      for (const p of pits) p.z -= move;
      pits = pits.filter((p) => p.z > 0.4); next -= move;
      while (next < FAR) { next += 3.4 + rnd() * 2.8; add(next); }
      draw();
    };
    const steer = (e: PointerEvent) => { aim = (e.clientX / innerWidth - 0.5) * 2; };
    const ro = new ResizeObserver(() => { size(); draw(); });
    ro.observe(c); size(); draw();
    if (!calm) { raf = requestAnimationFrame(tick); addEventListener("pointermove", steer); }
    return () => { cancelAnimationFrame(raf); ro.disconnect(); removeEventListener("pointermove", steer); };
  }, []);
  return <canvas ref={ref} className="road" aria-hidden />;
}
