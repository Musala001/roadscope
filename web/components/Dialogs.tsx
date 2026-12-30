"use client";
import { X } from "lucide-react";
import { useRef, useState } from "react";
import type { Survey } from "@/lib/api";
import { api, IN_BROWSER, uploadFile } from "@/lib/api";
import { bytes } from "@/lib/format";

export function Drawer({ title, onClose, children, foot }: { title: string; onClose: () => void; children: React.ReactNode; foot?: React.ReactNode }) {
  return (
    <>
      <div className="drawer-back" onClick={onClose} />
      <div className="drawer" role="dialog" aria-modal="true" aria-label={title} onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="drawer-head"><h3>{title}</h3><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={24} /></button></div>
        <div className="drawer-body">{children}</div>
        {foot && <div className="drawer-foot">{foot}</div>}
      </div>
    </>
  );
}

export function FilePick({ accept, file, setFile, label, hint }: { accept: string; file: File | null; setFile: (f: File | null) => void; label: string; hint: string }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={`drop${over ? " over" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f) setFile(f); }}>
      {file ? <div>{file.name} <span className="faint">· {bytes(file.size)}</span></div> : <div>{label}</div>}
      <div className="hint">{hint}</div>
      <button type="button" className="btn sm" onClick={() => input.current?.click()}>{file ? "Choose another file" : "Choose file"}</button>
      <input ref={input} type="file" accept={accept} hidden onChange={(e) => setFile(e.target.files?.[0] || null)} />
    </div>
  );
}

export function TrackDialog({ survey, onClose, onDone }: { survey: Survey; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [offset, setOffset] = useState(String(survey.track_offset_s || 0));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      if (file) {
        const fd = new FormData();
        fd.set("file", file);
        fd.set("offset_s", String(Number(offset) || 0));
        await api(`/surveys/${survey.id}/track`, { method: "POST", body: fd });
      } else {
        await api(`/surveys/${survey.id}`, { method: "PATCH", json: { track_offset_s: Number(offset) || 0 } });
      }
      onDone(); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Drawer title={survey.track ? "Location track" : "Add a location track"} onClose={onClose}
      foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={submit} disabled={busy || (!file && !survey.track)}>{busy ? "Saving…" : "Save"}</button></>}>
      <p>A track recorded during the same drive (for example by a GPS logger app) places each pothole at the position the vehicle was at when the pothole was seen. RoadScope never guesses positions.</p>
      {survey.track && <div className="banner info" style={{ marginTop: 0 }}>Current track: <b>{survey.track.filename}</b> · {survey.track.points} points</div>}
      <FilePick accept=".gpx,.csv,.srt" file={file} setFile={setFile} label="Drop a GPX, CSV or SRT file" hint="CSV needs time, lat and lon columns. Time can be ISO dates or seconds from the start." />
      <div className="field">
        <label htmlFor="offset">Time offset (seconds)</label>
        <input id="offset" className="input" inputMode="decimal" value={offset} onChange={(e) => setOffset(e.target.value)} />
        <span className="hint">0 means the track starts when the video starts. Use a positive number if the track started that many seconds before the video.</span>
      </div>
      {err && <div className="banner error"><b>Could not save.</b> {err}</div>}
    </Drawer>
  );
}

export function LidarDialog({ survey, onClose, onDone }: { survey: Survey; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [sent, setSent] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const submit = async () => {
    if (!file) return;
    setBusy(true); setErr(null);
    abort.current = new AbortController();
    try {
      await uploadFile(survey.id, "lidar", file, (s) => setSent(s), abort.current.signal);
      onDone(); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Drawer title="Add a point cloud" onClose={() => { abort.current?.abort(); onClose(); }}
      foot={<><button className="btn" onClick={() => { abort.current?.abort(); onClose(); }}>Cancel</button><button className="btn primary" onClick={submit} disabled={!file || busy}>{busy ? (IN_BROWSER ? "Opening…" : "Uploading…") : IN_BROWSER ? "Process scan" : "Upload and process"}</button></>}>
      <p>Any standard LAS or LAZ file of this road: vehicle-mounted, handheld or tripod scanner. RoadScope fits the road surface around each pothole and measures depth, area and volume from the points.</p>
      <FilePick accept=".las,.laz" file={file} setFile={setFile} label="Drop a LAS or LAZ file" hint="Point density of 1,500 points per m² or more, with noise under 5 mm, is needed for shallow (20 mm) potholes." />
      {IN_BROWSER && <p className="hint">Up to 500 MB and 30 million points. The scan stays on this device. The first scan also downloads the measuring engine, about 55 MB.</p>}
      {busy && file && !IN_BROWSER && <div><div className="progress"><i style={{ width: `${(sent / file.size) * 100}%` }} /></div><div className="hint" style={{ marginTop: 6 }}>{bytes(sent)} of {bytes(file.size)}</div></div>}
      {err && <div className="banner error"><b>{IN_BROWSER ? "Could not add this scan." : "Upload failed."}</b> {err}</div>}
    </Drawer>
  );
}
