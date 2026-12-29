"use client";
import { Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Job, Survey } from "@/lib/api";
import { api } from "@/lib/api";
import { fmtDuration, fmtTime } from "@/lib/format";
import { useShell } from "./AppShell";

export function ProcessingView({ survey, job, onChanged }: { survey: Survey; job: Job | null | undefined; onChanged: () => void }) {
  const { engineOnline, notify } = useShell();
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 3000); return () => clearInterval(t); }, []);
  const p = job?.progress ?? 0;
  const elapsed = job?.started_at ? Date.now() / 1000 - job.started_at : 0;
  const eta = p > 0.03 && elapsed > 20 ? elapsed * (1 - p) / p : null;
  const dur = survey.duration_s || survey.video?.duration_s || null;
  const cancel = async () => {
    if (!job) return;
    try { await api(`/jobs/${job.id}/cancel`, { method: "POST" }); onChanged(); } catch (e) { notify((e as Error).message, true); }
  };
  const queuedBehind = job?.state === "queued";
  return (
    <div className="proc">
      <div className="card view">
        <div className="view-head">
          <div className="tabs" role="tablist"><button role="tab" aria-selected="true"><Loader2 size={14} className="spin" />Live detection</button></div>
          <span className="label view-mode">Preview · people and vehicles blurred</span>
        </div>
        <div className="view-body">
          {survey.has_preview ? (
            <div className="proc-frame"><img src={`/api/surveys/${survey.id}/preview.jpg?t=${tick}`} alt="Latest analysed frame, blurred" /></div>
          ) : (
            <div className="state"><div className="state-box"><div className="state-icon"><Loader2 size={18} className="spin" /></div>
              <h3>{queuedBehind ? "Waiting for the processing engine" : "Starting…"}</h3>
              <p>{queuedBehind ? (engineOnline === false ? "The processing engine is offline. Start RoadScope with ./roadscope.sh start." : "Another survey is being processed first.") : "Loading the models. The first preview frame appears within a minute."}</p></div></div>
          )}
        </div>
        <div className="view-caption">
          <span className="label">{job?.stage || "Queued"}<span className="cap-sep">/</span>{Math.round(p * 100)}%<span className="cap-sep">/</span>{eta ? `about ${fmtDuration(eta)} left` : "estimating time"}</span>
          <span className="label">{survey.video ? `${survey.video.width}×${survey.video.height} · ${fmtTime(dur)}` : ""}</span>
        </div>
      </div>
      <aside className="card panel">
        <div className="panel-top"><span className="label-10">Processing</span><span className="sev-chip sev-ungraded">{job?.state === "running" ? "Running" : "Queued"}</span></div>
        <h2 className="h2">{survey.code}</h2>
        <div className="sub">{survey.name}</div>
        <div className="progress" style={{ marginTop: 14 }}><i style={{ width: `${Math.max(2, p * 100)}%` }} /></div>
        <div className="proc-stats">
          <div className="tile"><div className="k">Engine</div><div className="v" style={{ fontSize: 12.5 }}>{engineOnline ? "CPU" : "Offline"}</div></div>
          <div className="tile"><div className="k">Frames / s</div><div className="v">{job?.fps_processing ?? "—"}</div></div>
          <div className="tile"><div className="k">Analysed</div><div className="v">{job?.sampled ?? 0}<span className="u">frames</span></div></div>
        </div>
        <div className="note">Model: {survey.model?.label ?? "—"}. The count shows “—” until the whole video has been analysed.</div>
        <div className="rule" />
        <div className="sect-head"><h4>Live feed</h4><span className="label">{job?.feed?.length ?? 0} candidates</span></div>
        <div className="feed">
          {(job?.feed || []).length === 0 && <div className="hint" style={{ marginTop: 6 }}>Potholes appear here as soon as one is seen in two or more frames. The final count is made after the whole video has been analysed.</div>}
          {(job?.feed || []).map((f) => (
            <div key={f.track} className="feed-item"><span>Candidate at {fmtTime(f.t)}</span><span className="mono">{(f.score * 100).toFixed(0)}%</span></div>
          ))}
        </div>
        <div className="review">
          <span className="review-status"><span className="dot" style={{ background: "var(--accent)" }} />{job?.state === "running" ? "Analysing video" : "In queue"}</span>
          {!survey.is_example && <button className="btn md" onClick={cancel}><X size={13} />Cancel</button>}
        </div>
      </aside>
    </div>
  );
}
