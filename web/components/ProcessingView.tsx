"use client";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Job, Survey } from "@/lib/api";
import { api, IN_BROWSER } from "@/lib/api";
import { fmtDuration, fmtTime } from "@/lib/format";
import { useShell } from "./AppShell";
import { LiveView } from "./LiveView";
import { Road } from "./Road";

export function ProcessingView({ survey, job, onChanged }: { survey: Survey; job: Job | null | undefined; onChanged: () => void }) {
  const { engineOnline, notify } = useShell();
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const p = job?.progress ?? 0;
  const elapsed = job?.started_at ? Date.now() / 1000 - job.started_at : 0;
  const dur = survey.duration_s || survey.video?.duration_s || null;
  const eta = IN_BROWSER ? (dur && p > 0 ? dur * Math.max(0, 1 - p) : null) : p > 0.03 && elapsed > 6 ? elapsed * (1 - p) / p : null; // in the browser the video plays at normal speed
  const cancel = async () => {
    if (!job) return;
    try { await api(`/jobs/${job.id}/cancel`, { method: "POST" }); onChanged(); } catch (e) { notify((e as Error).message, true); }
  };
  const queuedBehind = job?.state === "queued" && (!IN_BROWSER || tick > 3); // here it normally starts within a second or two
  const starting = !(IN_BROWSER ? job?.state === "running" && job.stage !== "Loading models" : survey.has_preview);
  return (
    <div className="proc">
      <section className="view" aria-label="Live detection">
        <div className="view-head"><span className="status processing"><span className="dot" />{starting ? (queuedBehind ? "Waiting" : "Getting ready") : "Live detection"}</span><span className="label">People and vehicles blurred</span></div>
        <div className="view-body">
          {starting ? (
            <><Road /><div className="state"><div className="state-box">
              <h3>{queuedBehind ? "Waiting for the engine" : "Loading the models"}</h3>
              <p>{queuedBehind ? (engineOnline === false ? "The processing engine is offline. Start RoadScope with ./roadscope.sh start." : "Another survey is being processed first.") : IN_BROWSER ? "The first time takes longest. After that they are kept on this device." : "This takes a few seconds."}</p></div></div></>
          ) : IN_BROWSER ? <LiveView id={survey.id} /> : (
            <div className="proc-frame"><img src={survey.preview_url || `/api/surveys/${survey.id}/preview.jpg?t=${tick}`} alt="Latest analysed frame, blurred" /></div>
          )}
        </div>
        <div className="progress" role="progressbar" aria-valuenow={Math.round(p * 100)} aria-label="Progress"><i style={{ width: `${p * 100}%` }} /></div>
        <div className="view-caption"><span className="label">{job?.stage || "Queued"}</span><span className="label">{eta ? `About ${fmtDuration(eta)} left` : dur ? fmtTime(dur) : ""}</span></div>
      </section>
      <aside className="panel">
        <div className="panel-top"><span className="label">{survey.code}</span></div>
        <div className="pct" aria-hidden>{Math.round(p * 100)}<small>%</small></div>
        <div className="tiles">
          <div className="tile"><div className="k">Engine</div><div className={`v${engineOnline ? "" : " none"}`}>{engineOnline ? (IN_BROWSER ? "Device" : "CPU") : "Offline"}</div></div>
          <div className="tile"><div className="k">Frames / s</div><div className="v">{job?.fps_processing ?? "—"}</div></div>
          <div className="tile"><div className="k">Analysed</div><div className="v">{job?.sampled ?? 0}</div></div>
        </div>
        {IN_BROWSER && <div className="banner" style={{ margin: "0 0 22px" }}><span><b>Keep this tab in front.</b> It pauses when hidden.</span></div>}
        <div className="sect-head"><h4>Live feed</h4><span className="label">{job?.feed?.length ?? 0} candidates</span></div>
        <div className="feed">
          {(job?.feed || []).length === 0 && <div className="hint">Potholes appear here as they are seen. The final count comes at the end.</div>}
          {(job?.feed || []).map((f) => (
            <div key={f.track} className="feed-item"><span>{fmtTime(f.t)}</span><b>{(f.score * 100).toFixed(0)}%</b></div>
          ))}
        </div>
        <div className="review">
          <span className="review-status">{survey.model?.label ?? ""}</span>
          {!survey.is_example && <button className="btn" onClick={cancel}><X size={18} />Cancel</button>}
        </div>
      </aside>
    </div>
  );
}
