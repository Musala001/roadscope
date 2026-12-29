"use client";
/* Google Maps satellite view. Needs NEXT_PUBLIC_GOOGLE_MAPS_API_KEY in web/.env.local (read at build time).
   No other map provider and no substitute imagery: without a key or without location data we say so. */
import { MapPin, Satellite, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Grade } from "@/lib/api";
import { fmtCoord } from "@/lib/format";

const KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || "";
const MAP_ID = process.env.NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID || "";
export const mapsConfigured = Boolean(KEY);
const COL: Record<Grade, string> = { high: "#ffac85", moderate: "#f7d58d", low: "#79e8c0", ungraded: "#9eaac0" };

export interface Pin { id: string; code: string; lat: number; lon: number; grade: Grade }

let loader: Promise<typeof google> | null = null;
function loadMaps(): Promise<typeof google> {
  if (!loader) {
    loader = import("@googlemaps/js-api-loader").then(({ Loader }) =>
      new Loader({ apiKey: KEY, version: "weekly", libraries: ["marker"] }).load());
  }
  return loader;
}

function pinSvg(color: string, selected: boolean) {
  const s = selected ? 34 : 24;
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s * 1.25}" viewBox="0 0 24 30"><path d="M12 29s9-9.3 9-16.5A9 9 0 0 0 3 12.5C3 19.7 12 29 12 29Z" fill="${selected ? "#c1aeff" : color}" stroke="#121824" stroke-width="1.6"/><circle cx="12" cy="12.5" r="3.6" fill="#121824"/></svg>`)}`;
}

export function MapMessage({ kind, onUpload, compact }: { kind: "no-key" | "no-gps" | "error"; onUpload?: () => void; compact?: boolean }) {
  return (
    <div className="state">
      <div className="state-box" style={compact ? { maxWidth: 360 } : undefined}>
        <div className="state-icon">{kind === "no-gps" ? <MapPin size={18} /> : <Satellite size={18} />}</div>
        {kind === "no-key" && <>
          <h3>Google Maps isn’t connected yet</h3>
          <p>Satellite maps appear here once a Google Maps API key is added to this installation. Pins and routes come only from survey location data.</p>
          {!compact && <div className="code-line">web/.env.local → NEXT_PUBLIC_GOOGLE_MAPS_API_KEY</div>}
        </>}
        {kind === "no-gps" && <>
          <h3>No location for this survey</h3>
          <p>This video has no GPS track, so its potholes are listed by their time in the video. Add a GPX or CSV track recorded during the drive to place them on the map.</p>
          {onUpload && <div className="state-actions"><button className="btn md" onClick={onUpload}><Upload size={13} />Add GPX / CSV track</button></div>}
        </>}
        {kind === "error" && <>
          <h3>Google Maps could not load</h3>
          <p>The key may be invalid or restricted for this address. Check the browser console and the key’s restrictions.</p>
        </>}
      </div>
    </div>
  );
}

export function SatelliteMap({ route, pins, selected, onSelect, height, roadName }: {
  route: [number, number][] | null; pins: Pin[]; selected?: string | null; onSelect?: (id: string) => void; height?: number; roadName?: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<google.maps.Map | null>(null);
  const layers = useRef<{ setMap: (m: google.maps.Map | null) => void }[]>([]);
  const [err, setErr] = useState(false);

  useEffect(() => {
    if (!KEY || !el.current) return;
    let alive = true;
    loadMaps().then((g) => {
      if (!alive || !el.current) return;
      if (!map.current) {
        map.current = new g.maps.Map(el.current, {
          mapTypeId: "satellite", disableDefaultUI: true, gestureHandling: "greedy", tilt: 0, ...(MAP_ID ? { mapId: MAP_ID } : {}),
          zoomControl: false, fullscreenControl: false, keyboardShortcuts: true,
        });
      }
      const m = map.current;
      layers.current.forEach((l) => l.setMap(null));
      layers.current = [];
      const bounds = new g.maps.LatLngBounds();
      if (route && route.length > 1) {
        const path = route.map(([lon, lat]) => ({ lat, lng: lon }));
        path.forEach((p) => bounds.extend(p));
        layers.current.push(new g.maps.Polyline({ path, map: m, strokeOpacity: 0, icons: [{ icon: { path: "M 0,-1 0,1", strokeOpacity: 1, strokeColor: "#ae98ff", strokeWeight: 4, scale: 2 }, offset: "0", repeat: "10px" }] }));
        layers.current.push(new g.maps.Polyline({ path, map: m, strokeColor: "#121824", strokeOpacity: 0.85, strokeWeight: 8, zIndex: -1 }));
      }
      pins.forEach((p) => {
        bounds.extend({ lat: p.lat, lng: p.lon });
        const sel = p.id === selected;
        const mk = new g.maps.Marker({ position: { lat: p.lat, lng: p.lon }, map: m, title: p.code, zIndex: sel ? 10 : 1,
          icon: { url: pinSvg(COL[p.grade], sel), anchor: new g.maps.Point(sel ? 17 : 12, sel ? 42 : 30) } });
        mk.addListener("click", () => onSelect?.(p.id));
        layers.current.push(mk);
      });
      if (!bounds.isEmpty()) m.fitBounds(bounds, 48);
    }).catch(() => setErr(true));
    return () => { alive = false; };
  }, [route, pins, selected, onSelect]);

  if (!KEY) return <MapMessage kind="no-key" />;
  if (err) return <MapMessage kind="error" />;
  const sel = pins.find((p) => p.id === selected);
  return (
    <>
      <div ref={el} style={{ position: "absolute", inset: 0, height }} />
      {sel && (
        <div className="ov" style={{ left: "50%", top: 18, transform: "translateX(-50%)", padding: "10px 13px", minWidth: 210 }}>
          <div className="label" style={{ color: "var(--accent)" }}><span className="dot" style={{ background: "var(--accent)", marginRight: 6 }} />Selected GPS location</div>
          <div style={{ fontSize: 15, fontWeight: 600, marginTop: 6 }}>Pothole {sel.code}</div>
          <div className="mono" style={{ fontSize: 10.5, marginTop: 5 }}>{fmtCoord(sel.lat, "lat")} · {fmtCoord(sel.lon, "lon")}</div>
        </div>
      )}
      {roadName && <div className="ov ov-chip" style={{ left: 14, top: 98 }}>{roadName}</div>}
    </>
  );
}
