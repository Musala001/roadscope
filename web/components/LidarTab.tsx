"use client";
import { Box, Loader2, TriangleAlert, Upload } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";
import type { Job, Lidar, Pothole, Survey } from "@/lib/api";
import { api } from "@/lib/api";

const LidarViewer = dynamic(() => import("./LidarViewer"), { ssr: false, loading: () => <div className="state"><Loader2 className="spin" size={18} /></div> });

export function LidarTab({ survey, lidar, job, pothole, onUpload, onChanged }: {
  survey: Survey; lidar: Lidar | null; job: Job | null; pothole: Pothole; onUpload: () => void; onChanged: () => void;
}) {
  const [epsg, setEpsg] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const running = job && (job.state === "queued" || job.state === "running");
  if (!lidar) {
    return (
      <div className="state" style={{ background: "var(--lidar-bg)" }}><div className="state-box">
        <div className="state-icon"><Box size={18} /></div>
        <h3>No point cloud for this survey</h3>
        <p>Add a LAS or LAZ scan of this road to measure each pothole’s length, width, depth, area and volume against the surrounding road surface. Any standard scanner works: vehicle-mounted, handheld or tripod.</p>
        {!survey.is_example && <div className="state-actions"><button className="btn md" onClick={onUpload}><Upload size={13} />Upload LAS / LAZ</button></div>}
        <p className="hint">The file needs a coordinate reference system, or you can choose one after upload. Video detections are matched to the scan by location, so the survey needs a GPS track for automatic alignment.</p>
      </div></div>
    );
  }
  if (running || lidar.status === "queued" || lidar.status === "running") {
    return (
      <div className="state" style={{ background: "var(--lidar-bg)" }}><div className="state-box">
        <div className="state-icon"><Loader2 size={18} className="spin" /></div>
        <h3>Processing {lidar.filename}</h3>
        <p>{job?.stage || "Queued"} · {Math.round((job?.progress || 0) * 100)}%</p>
        <div className="progress" style={{ width: 260 }}><i style={{ width: `${Math.max(3, (job?.progress || 0) * 100)}%` }} /></div>
      </div></div>
    );
  }
  if (lidar.status === "needs_crs" || lidar.status === "failed" || lidar.status === "cancelled") {
    const needsCrs = lidar.status === "needs_crs";
    const submit = async () => {
      setErr(null);
      const fd = new FormData();
      fd.set("epsg", epsg);
      try { await api(`/surveys/${survey.id}/lidar/crs`, { method: "POST", body: fd }); onChanged(); } catch (e) { setErr((e as Error).message); }
    };
    return (
      <div className="state" style={{ background: "var(--lidar-bg)" }}><div className="state-box">
        <div className="state-icon"><TriangleAlert size={18} /></div>
        <h3>{needsCrs ? "Which coordinate system is this scan in?" : "The point cloud could not be processed"}</h3>
        <p>{needsCrs ? "The file does not say. Enter its EPSG code, for example 32735 (WGS 84 / UTM 35S) or 2054 (Hartebeesthoek94 / Lo29)." : lidar.error}</p>
        {needsCrs && !survey.is_example && (
          <div className="state-actions">
            <input className="input" style={{ width: 120 }} inputMode="numeric" placeholder="EPSG code" value={epsg} onChange={(e) => setEpsg(e.target.value.replace(/\D/g, ""))} aria-label="EPSG code" />
            <button className="btn md" onClick={submit} disabled={!epsg}>Use this system</button>
          </div>
        )}
        {!needsCrs && !survey.is_example && <div className="state-actions"><button className="btn md" onClick={onUpload}><Upload size={13} />Upload another file</button></div>}
        {err && <p style={{ color: "var(--danger)" }}>{err}</p>}
      </div></div>
    );
  }
  return <LidarViewer survey={survey} lidar={lidar} pothole={pothole} />;
}
