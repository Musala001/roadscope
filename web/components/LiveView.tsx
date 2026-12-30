"use client";
import { Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Live } from "@/lib/engine/process";

type Player = HTMLVideoElement & { mozHasAudio?: boolean; webkitAudioDecodedByteCount?: number; audioTracks?: { length: number } };
const audible = (v: Player) => !!(v.mozHasAudio || v.webkitAudioDecodedByteCount || v.audioTracks?.length);

/** The playing video with the potholes being followed drawn on it. People and vehicles are covered before anything is shown. */
export function LiveView({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const player = useRef<Player | null>(null);
  const [sound, setSound] = useState<boolean | null>(null); // null: this video has none
  // The road's own sound plays while this screen is open. Browsers allow it only once the visitor has tapped something.
  useEffect(() => {
    let live: Map<string, Live> | null = null;
    import("@/lib/engine/process").then((m) => { live = m.live; });
    const t = setInterval(() => {
      const v = live?.get(id)?.picture as Player | undefined;
      if (!v || player.current === v || !audible(v)) return;
      player.current = v;
      if (localStorage.getItem("sound") !== "off" && navigator.userActivation?.hasBeenActive) v.muted = false;
      setSound(!v.muted);
    }, 400);
    return () => { clearInterval(t); if (player.current) player.current.muted = true; player.current = null; };
  }, [id]);
  const toggle = () => {
    const v = player.current;
    if (!v) return;
    v.muted = !v.muted; setSound(!v.muted); localStorage.setItem("sound", v.muted ? "off" : "on");
  };
  useEffect(() => {
    const c = ref.current!, g = c.getContext("2d")!, dots = document.createElement("canvas"), k = dots.getContext("2d")!;
    let raf = 0, off = false, was = -1, live: Map<string, Live> | null = null;
    import("@/lib/engine/process").then((m) => { live = m.live; });
    const draw = () => {
      if (off) return;
      raf = requestAnimationFrame(draw);
      const v = live?.get(id);
      if (!v?.picture || !v.hiddenKnown || (v.still ? v.at : v.t) === was) return; // nothing is shown until the first search for people has finished
      const still = v.still;
      was = still ? v.at : v.t;
      const s = Math.min(1, 1280 / Math.max(v.width, v.height)), w = Math.round(v.width * s), h = Math.round(v.height * s);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      g.drawImage(still ? still.picture : v.picture, 0, 0, w, h);
      for (const [x0, y0, x1, y1] of v.hidden) {
        const m = 0.06, X = (x0 - (x1 - x0) * m) * s, Y = (y0 - (y1 - y0) * m) * s, W = (x1 - x0) * (1 + 2 * m) * s, H = (y1 - y0) * (1 + 2 * m) * s; // a little wider: they move between searches
        if (W < 2 || H < 2) continue;
        dots.width = Math.max(1, Math.round(W / 16)); dots.height = Math.max(1, Math.round(H / 16));
        k.drawImage(c, X, Y, W, H, 0, 0, dots.width, dots.height);
        g.drawImage(dots, 0, 0, dots.width, dots.height, X, Y, W, H);
      }
      const age = (v.t - v.at) / 0.2, u = Math.max(w / Math.max(1, c.clientWidth), h / Math.max(1, c.clientHeight)); // so labels read the same size however the video is scaled
      g.font = `700 ${Math.round(13 * u)}px "Archivo Variable", sans-serif`; g.textBaseline = "middle";
      const boxes: [number[], number][] = still ? still.tracks.map((t) => [t.box, t.score]) : [];
      if (!still) for (const t of v.tracks) {
        const old = v.step - t.last.step + age, n = t.obs.length, gap = n > 1 ? t.last.step - t.obs[n - 2].step : 99;
        if (t.misses > 1 || old > 9) continue; // too long ago to say where it is now
        boxes.push([t.predict(gap <= 6 ? Math.min(old, 4) : 0), t.last.score]); // the video has moved on since that frame was analysed
      }
      for (const [box, score] of boxes) {
        const [x, y, bw, bh] = box.map((n) => n * s);
        const L = Math.min(bw, bh, 26 * u) * 0.45;
        g.fillStyle = "rgba(255,210,31,.16)"; g.fillRect(x, y, bw, bh);
        g.beginPath();
        for (const [px, py, a, b] of [[x, y, 1, 1], [x + bw, y, -1, 1], [x, y + bh, 1, -1], [x + bw, y + bh, -1, -1]] as const) { g.moveTo(px + a * L, py); g.lineTo(px, py); g.lineTo(px, py + b * L); }
        g.strokeStyle = "rgba(0,0,0,.55)"; g.lineWidth = 5.5 * u; g.stroke();
        g.strokeStyle = "#ffd21f"; g.lineWidth = 2.8 * u; g.stroke();
        const label = `${Math.round(score * 100)}%`, lw = g.measureText(label).width + 12 * u, lh = 19 * u, ly = y - lh - 4 * u < 0 ? y + bh + 4 * u : y - lh - 4 * u;
        const lx = Math.max(0, Math.min(x, w - lw));
        g.fillStyle = "#ffd21f"; g.fillRect(lx, ly, lw, lh); g.fillStyle = "#000"; g.fillText(label, lx + 6 * u, ly + lh / 2);
      }
    };
    draw();
    return () => { off = true; cancelAnimationFrame(raf); };
  }, [id]);
  return (
    <>
      <canvas ref={ref} className="live" aria-label="The video being analysed, with potholes marked" role="img" />
      {sound != null && <button className="sound" onClick={toggle} aria-label={sound ? "Turn sound off" : "Turn sound on"}>{sound ? <Volume2 size={22} /> : <VolumeX size={22} />}</button>}
    </>
  );
}
