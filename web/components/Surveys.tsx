"use client";
import { FileVideo, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Survey } from "@/lib/api";
import { api, uploadFile } from "@/lib/api";
import { bytes, fmtDate, fmtDuration } from "@/lib/format";
import { useShell } from "./AppShell";
import { Drawer, FilePick } from "./Dialogs";

interface WsInfo { surveys: number; mode: string; limits: { max_video_mb: number; max_video_minutes: number; max_surveys: number }; retention_days: number | null; original_retention_days: number }

const STATUS: Record<Survey["status"], string> = { draft: "Waiting for video", queued: "Queued", processing: "Processing", ready: "Ready", failed: "Failed", cancelled: "Cancelled" };

function NewSurvey({ ws, onClose }: { ws: WsInfo | null; onClose: () => void }) {
  const router = useRouter();
  const [f, setF] = useState({ name: "", road: "", area: "", direction: "", lane: "", survey_date: "", start_station_km: "", original_policy: "30d" });
  const [video, setVideo] = useState<File | null>(null);
  const [track, setTrack] = useState<File | null>(null);
  const [sent, setSent] = useState(0);
  const [phase, setPhase] = useState<"form" | "uploading">("form");
  const [err, setErr] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((v) => ({ ...v, [k]: e.target.value }));
  const maxMb = ws?.limits.max_video_mb ?? 1024;
  const tooBig = video && video.size > maxMb * 1024 * 1024;

  const submit = async () => {
    setErr(null);
    if (!f.name.trim()) { setErr("Give the survey a name."); return; }
    if (!video) { setErr("Choose a road video."); return; }
    setPhase("uploading");
    abort.current = new AbortController();
    let created: Survey | null = null;
    try {
      created = await api<Survey>("/surveys", { method: "POST", json: { ...f, name: f.name.trim(), start_station_km: f.start_station_km ? Number(f.start_station_km) : null } });
      if (track) {
        const fd = new FormData();
        fd.set("file", track);
        fd.set("offset_s", "0");
        await api(`/surveys/${created.id}/track`, { method: "POST", body: fd });
      }
      await uploadFile(created.id, "video", video, (s) => setSent(s), abort.current.signal);
      router.push(`/app/inspections/${created.id}`);
    } catch (e) {
      setErr((e as Error).message);
      setPhase("form");
      if (created) await api(`/surveys/${created.id}`, { method: "DELETE" }).catch(() => {});
    }
  };
  const cancel = () => { abort.current?.abort(); onClose(); };

  return (
    <Drawer title="New survey" onClose={cancel}
      foot={<><button className="btn" onClick={cancel}>Cancel</button><button className="btn primary" style={{ height: 34 }} onClick={submit} disabled={phase === "uploading" || !!tooBig}>{phase === "uploading" ? "Uploading…" : "Upload and process"}</button></>}>
      <div className="field"><label htmlFor="n">Survey name</label><input id="n" className="input" value={f.name} onChange={set("name")} placeholder="What and where this footage is" maxLength={120} /></div>
      <div className="grid2">
        <div className="field"><label htmlFor="r">Road</label><input id="r" className="input" value={f.road} onChange={set("road")} maxLength={120} /></div>
        <div className="field"><label htmlFor="a">Area</label><input id="a" className="input" value={f.area} onChange={set("area")} maxLength={120} /></div>
        <div className="field"><label htmlFor="d">Direction</label>
          <select id="d" className="input" value={f.direction} onChange={set("direction")}><option value="">Not recorded</option>{["Northbound", "Southbound", "Eastbound", "Westbound", "Both directions"].map((o) => <option key={o}>{o}</option>)}</select></div>
        <div className="field"><label htmlFor="l">Lane</label><input id="l" className="input" value={f.lane} onChange={set("lane")} maxLength={40} placeholder="e.g. 1" /></div>
        <div className="field"><label htmlFor="dt">Survey date</label><input id="dt" type="date" className="input" value={f.survey_date} onChange={set("survey_date")} /></div>
        <div className="field"><label htmlFor="st">Start station (km)</label><input id="st" className="input" inputMode="decimal" value={f.start_station_km} onChange={set("start_station_km")} placeholder="Optional" /></div>
      </div>
      <span className="hint" style={{ marginTop: -6 }}>Leave fields empty rather than guessing. The start station is only used with a GPS track.</span>
      <FilePick accept="video/*,.mp4,.mov,.m4v,.mkv,.avi,.webm" file={video} setFile={setVideo} label="Drop a road video"
        hint={`MP4, MOV, MKV, AVI or WebM · up to ${maxMb >= 1024 ? `${(maxMb / 1024).toFixed(0)} GB` : `${maxMb} MB`} and ${ws?.limits.max_video_minutes ?? 15} minutes. Facing forward from a vehicle works best.`} />
      {tooBig && <div className="banner error"><b>Too large.</b> This installation accepts videos up to {maxMb} MB.</div>}
      <FilePick accept=".gpx,.csv,.srt" file={track} setFile={setTrack} label="Optional: GPS track from the same drive" hint="GPX, CSV (time, lat, lon) or SRT. Without one, potholes are listed by video time." />
      <div className="field"><label>Original video</label>
        <div className="radio-row">
          {[["30d", `Keep encrypted for ${ws?.original_retention_days ?? 30} days, then delete`, "Allows re-counting at a new sensitivity until then."],
            ["delete", "Delete right after processing", "Only blurred frames are kept. Re-counting becomes impossible."],
            ["keep", "Keep encrypted until I delete the survey", ws?.mode === "shared" ? `On this shared installation all data is deleted after ${ws.retention_days} days anyway.` : "Uses more disk space."]].map(([v, l, h]) => (
            <label key={v}><input type="radio" name="pol" value={v} checked={f.original_policy === v} onChange={set("original_policy")} /><div>{l}<span>{h}</span></div></label>
          ))}
        </div>
      </div>
      {phase === "uploading" && video && <div><div className="progress"><i style={{ width: `${(sent / video.size) * 100}%` }} /></div><div className="hint" style={{ marginTop: 6 }}>Uploading {bytes(sent)} of {bytes(video.size)}. If the connection drops, the upload resumes.</div></div>}
      {err && <div className="banner error"><b>Could not start.</b> {err}</div>}
    </Drawer>
  );
}

export function Surveys() {
  const params = useSearchParams();
  const router = useRouter();
  const { notify } = useShell();
  const [list, setList] = useState<Survey[] | null>(null);
  const [ws, setWs] = useState<WsInfo | null>(null);
  const [open, setOpen] = useState(params.get("new") === "1");
  const [menu, setMenu] = useState<string | null>(null);
  const load = useCallback(() => {
    api<Survey[]>("/surveys").then(setList).catch((e) => notify(e.message, true));
    api<WsInfo>("/workspace").then(setWs).catch(() => {});
  }, [notify]);
  useEffect(load, [load]);
  useEffect(() => {
    if (!list?.some((s) => s.status === "processing" || s.status === "queued")) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [list, load]);
  const remove = async (s: Survey) => {
    setMenu(null);
    if (!confirm(`Delete ${s.code} “${s.name}”? Its video, frames, detections, reviews and point cloud are removed. This cannot be undone.`)) return;
    try { await api(`/surveys/${s.id}`, { method: "DELETE" }); notify(`${s.code} deleted.`); load(); } catch (e) { notify((e as Error).message, true); }
  };
  const mine = list?.filter((s) => !s.is_example) || [];
  const full = ws && mine.length >= ws.limits.max_surveys;

  return (
    <main className="page">
      <div className="crumbs"><span>Surveys</span></div>
      <div className="page-head">
        <div><h1 className="h1">Surveys</h1><div className="meta">Each survey is one road video, with its detections, reviews and any point cloud.</div></div>
        <button className="btn primary" style={{ height: 34, marginTop: 10 }} onClick={() => setOpen(true)} disabled={!!full} title={full ? `Limit of ${ws!.limits.max_surveys} surveys reached` : undefined}><Plus size={14} />New survey</button>
      </div>
      {ws?.mode === "shared" && <div className="banner info">This workspace is private to this browser and is deleted {ws.retention_days} days after your first visit. Clearing cookies or changing device means losing access.</div>}
      {list && mine.length === 0 && (
        <div className="card" style={{ marginTop: 23, height: 300, position: "relative" }}><div className="state"><div className="state-box">
          <div className="state-icon"><FileVideo size={18} /></div><h3>No surveys yet</h3>
          <p>Record a drive with a camera facing forward, then upload the video here. Add a GPS track from the same drive to place potholes on the map.</p>
          <div className="state-actions"><button className="btn primary" style={{ height: 34 }} onClick={() => setOpen(true)}><Plus size={14} />New survey</button>
            {list.some((s) => s.is_example) && <Link className="btn md" href={`/app/inspections/${list.find((s) => s.is_example)!.id}`}>Open the Example survey</Link>}</div>
        </div></div></div>
      )}
      {list && list.length > 0 && (
        <div className="table list" role="table" style={{ marginTop: 23 }}>
          <div className="trow thead" role="row">{["Survey", "Name", "Road / area", "Date", "Status", "Potholes", "Location", ""].map((h, i) => <span key={i} className="label">{h}</span>)}</div>
          <div className="tbody">
            {list.map((s) => (
              <div key={s.id} className="trow link" role="row" onClick={() => router.push(`/app/inspections/${s.id}`)}>
                <span className="mono" data-label="Survey" style={{ fontSize: 11, color: "var(--accent)" }}>{s.is_example ? "EXAMPLE" : s.code}</span>
                <span data-label="Name" style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.name}</span>
                <span data-label="Road / area" className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{[s.road, s.area].filter(Boolean).join(" · ") || "—"}</span>
                <span data-label="Date" className="muted">{fmtDate(s.survey_date) || "—"}</span>
                <span data-label="Status" className={`status ${s.status}`}><span className="dot" />{s.status === "processing" && s.job ? `${Math.round(s.job.progress * 100)}%` : STATUS[s.status]}</span>
                <span data-label="Potholes">{s.status === "ready" && s.counts ? s.counts.potholes : "—"}</span>
                <span data-label="Location" className="muted">{s.location_source === "none" ? "No GPS" : s.coverage_m != null ? `${(s.coverage_m / 1000).toFixed(1)} km` : "Track"}{s.duration_s ? ` · ${fmtDuration(s.duration_s)}` : ""}</span>
                <span style={{ position: "relative" }} onClick={(e) => e.stopPropagation()}>
                  {!s.is_example && <button className="icon-btn" aria-label={`Actions for ${s.code}`} onClick={() => setMenu(menu === s.id ? null : s.id)}><MoreHorizontal size={16} /></button>}
                  {menu === s.id && <div className="menu" style={{ right: 0, top: 32 }}><button onClick={() => remove(s)} style={{ color: "var(--danger)" }}><Trash2 size={13} />Delete survey</button></div>}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {ws && <div className="hint" style={{ marginTop: 12 }}>{mine.length} of {ws.limits.max_surveys} surveys used in this workspace.</div>}
      {open && <NewSurvey ws={ws} onClose={() => { setOpen(false); load(); }} />}
    </main>
  );
}
