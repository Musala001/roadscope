"use client";
import { Box, ChevronDown, Image as ImageIcon, Info, Layers as LayersIcon, MapPin, RotateCcw, TriangleAlert, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Grade, Job, Pothole, PotholePage, Survey } from "@/lib/api";
import { api } from "@/lib/api";
import { fmtDate, fmtDuration } from "@/lib/format";
import { useShell } from "./AppShell";
import { CameraView, cameraCaption, type Layers } from "./CameraView";
import { DetectionPanel } from "./DetectionPanel";
import { LidarDialog, TrackDialog } from "./Dialogs";
import { LidarTab } from "./LidarTab";
import { MapMessage, mapsConfigured, SatelliteMap } from "./MapView";
import { ProcessingView } from "./ProcessingView";
import { type Filter, Register } from "./Register";

type Tab = "frame" | "lidar" | "map";

function StatsBox({ s }: { s: Survey | null }) {
  const ok = s?.status === "ready" && s.counts;
  const graded = ok ? s!.counts!.high + s!.counts!.moderate + s!.counts!.low : 0;
  return (
    <div className="stats" aria-label="Survey totals">
      <div className="stat"><b>{ok ? s!.counts!.potholes : "—"}</b><span className="label">Potholes</span></div>
      <div className="stat"><b className={ok && graded ? "high" : ""}>{ok && graded ? s!.counts!.high : "—"}</b><span className="label">High severity</span></div>
      <div className="stat"><b>{ok && s!.coverage_m != null ? `${(s!.coverage_m / 1000).toFixed(1)} km` : "—"}</b><span className="label">Coverage</span></div>
    </div>
  );
}

export function Inspection({ surveyId }: { surveyId?: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const { setExport, notify } = useShell();
  const [list, setList] = useState<Survey[] | null>(null);
  const [survey, setSurvey] = useState<Survey | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [page, setPage] = useState<PotholePage | null>(null);
  const [pageNo, setPageNo] = useState(1);
  const [filter, setFilter] = useState<Filter>("all");
  const [selCode, setSelCode] = useState<string | null>(params.get("d"));
  const [selected, setSelected] = useState<Pothole | null>(null);
  const [tab, setTab] = useState<Tab>("frame");
  const [layers, setLayers] = useState<Layers>({ outlines: true, labels: true, others: true });
  const [layersOpen, setLayersOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [dialog, setDialog] = useState<"track" | "lidar" | null>(null);
  const [lidarJob, setLidarJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [sens, setSens] = useState<number | null>(null);
  const layersRef = useRef<HTMLDivElement>(null);
  const switchRef = useRef<HTMLDivElement>(null);

  // close menus on outside click
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (layersRef.current && !layersRef.current.contains(e.target as Node)) setLayersOpen(false);
      if (switchRef.current && !switchRef.current.contains(e.target as Node)) setSwitchOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  // survey list (for the switcher, and to pick a survey when none is in the URL)
  useEffect(() => {
    api<Survey[]>("/surveys").then((l) => {
      setList(l);
      if (!surveyId) {
        const mine = l.filter((s) => !s.is_example && s.status !== "draft");
        const pick = mine.sort((a, b) => b.updated_at - a.updated_at)[0] || l.find((s) => s.is_example);
        if (pick) router.replace(`/app/inspections/${pick.id}`);
      }
    }).catch((e) => setLoadErr(e.message));
  }, [surveyId, router]);

  const loadSurvey = useCallback(async () => {
    if (!surveyId) return;
    try {
      const s = await api<Survey>(`/surveys/${surveyId}`);
      setSurvey(s);
      setLoadErr(null);
      if (s.lidar) api<{ job: Job | null }>(`/surveys/${surveyId}/lidar`).then((r) => setLidarJob(r.job)).catch(() => {});
    } catch (e) { setLoadErr((e as Error).message); }
  }, [surveyId]);
  useEffect(() => { loadSurvey(); }, [loadSurvey]);

  // poll while something is running
  const running = survey && (survey.status === "queued" || survey.status === "processing" || (lidarJob && ["queued", "running"].includes(lidarJob.state)));
  useEffect(() => {
    if (!running) return;
    const t = setInterval(loadSurvey, 3000);
    return () => clearInterval(t);
  }, [running, loadSurvey]);

  const loadPage = useCallback(async () => {
    if (!survey || survey.status !== "ready") { setPage(null); return; }
    const pg = await api<PotholePage>(`/surveys/${survey.id}/potholes?severity=${filter}&page=${pageNo}&per_page=10`);
    setPage(pg);
  }, [survey, filter, pageNo]);
  useEffect(() => { loadPage().catch((e) => notify(e.message, true)); }, [loadPage, notify]);

  // selection: keep the chosen code if present, else the first row
  useEffect(() => {
    if (!page) { setSelected(null); return; }
    const code = selCode && page.all.find((a) => a.code === selCode) ? selCode : page.items[0]?.code || page.all[0]?.code || null;
    if (!code) { setSelected(null); return; }
    const inPage = page.items.find((p) => p.code === code);
    if (inPage) { setSelected(inPage); return; }
    const id = page.all.find((a) => a.code === code)?.id;
    if (id) api<Pothole>(`/potholes/${id}`).then(setSelected).catch(() => {});
  }, [page, selCode]);

  useEffect(() => {
    if (survey?.status === "ready") setExport({ kind: "pdf", surveyId: survey.id, label: `PDF report for ${survey.code}` });
    else setExport(null);
    return () => setExport(null);
  }, [survey?.id, survey?.status, survey?.code, setExport]);
  useEffect(() => { if (survey) setSens(survey.sensitivity); }, [survey?.sensitivity]); // eslint-disable-line react-hooks/exhaustive-deps

  const select = useCallback((code: string) => {
    setSelCode(code);
    const url = new URL(window.location.href);
    url.searchParams.set("d", code);
    window.history.replaceState(null, "", url.toString());
  }, []);
  const selectById = useCallback((id: string) => {
    const a = page?.all.find((x) => x.id === id);
    if (a) select(a.code);
  }, [page, select]);

  const review = async (state: "reviewed" | "pending" | "dismissed") => {
    if (!selected) return;
    setBusy(true);
    try {
      await api(`/potholes/${selected.id}`, { method: "PATCH", json: { review_state: state } });
      notify(state === "reviewed" ? `${selected.code} marked as reviewed.` : state === "dismissed" ? `${selected.code} dismissed. It no longer counts toward totals.` : `${selected.code} set back to pending.`);
      await Promise.all([loadSurvey(), loadPage()]);
    } catch (e) { notify((e as Error).message, true); } finally { setBusy(false); }
  };
  const grade = async (g: Grade | "clear") => {
    if (!selected) return;
    try {
      await api(`/potholes/${selected.id}`, { method: "PATCH", json: { reviewer_severity: g } });
      await Promise.all([loadSurvey(), loadPage()]);
    } catch (e) { notify((e as Error).message, true); }
  };
  const retry = async () => {
    if (!survey) return;
    try { await api(`/surveys/${survey.id}/process`, { method: "POST" }); loadSurvey(); } catch (e) { notify((e as Error).message, true); }
  };
  const applySensitivity = async () => {
    if (!survey || sens == null) return;
    try {
      await api(`/surveys/${survey.id}`, { method: "PATCH", json: { sensitivity: sens } });
      setLayersOpen(false);
      notify("Re-counting potholes at the new sensitivity…");
      loadSurvey();
    } catch (e) { notify((e as Error).message, true); }
  };

  const pins = useMemo(() => (page?.all || []).filter((a) => a.lat != null && a.lon != null)
    .map((a) => ({ id: a.id, code: a.code, lat: a.lat!, lon: a.lon!, grade: a.grade })), [page]);
  const [route, setRoute] = useState<[number, number][] | null>(null);
  useEffect(() => {
    if (survey?.status === "ready" && survey.location_source !== "none") {
      api<{ coordinates: [number, number][] | null }>(`/surveys/${survey.id}/route`).then((r) => setRoute(r.coordinates)).catch(() => setRoute(null));
    } else setRoute(null);
  }, [survey?.id, survey?.status, survey?.location_source, survey?.track_offset_s]); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- render -----
  if (loadErr) {
    return <main className="page"><div className="banner error" style={{ marginTop: 32 }}><TriangleAlert size={15} /><div><b>Could not open this survey.</b> {loadErr} <Link href="/app/surveys" style={{ textDecoration: "underline" }}>Go to Surveys</Link></div></div></main>;
  }
  if (!surveyId && list && list.length === 0) {
    return (
      <main className="page">
        <div className="crumbs"><span>Inspections</span></div>
        <div className="page-head"><div><h1 className="h1">Inspections</h1><div className="meta">Review each detected pothole and decide what happens next.</div></div><StatsBox s={null} /></div>
        <div className="card" style={{ marginTop: 23, height: 420, position: "relative" }}>
          <div className="state"><div className="state-box">
            <div className="state-icon"><ImageIcon size={18} /></div><h3>No surveys yet</h3>
            <p>Upload a road video and RoadScope will find the potholes, count each one once and outline it on the clearest frame.</p>
            <div className="state-actions"><Link className="btn primary" style={{ height: 34 }} href="/app/surveys?new=1">New survey</Link></div>
          </div></div>
        </div>
      </main>
    );
  }
  if (!survey) return <main className="page"><div className="crumbs"><span>Inspections</span></div></main>;

  const kind = survey.is_example ? "Example survey" : survey.lidar?.status === "ready" ? "Video + LiDAR" : "Video survey";
  const metaParts = [survey.area, [survey.direction, survey.road].filter(Boolean).join(" "), fmtDate(survey.survey_date)].filter(Boolean);
  const processing = survey.status === "queued" || survey.status === "processing";
  const failed = survey.status === "failed" || survey.status === "cancelled";
  const ready = survey.status === "ready";
  const total = survey.counts?.potholes ?? 0;
  const cap = selected ? cameraCaption(survey, selected) : null;

  return (
    <main className="page">
      <div className="crumbs">
        <Link href="/app/inspections">Inspections</Link><span className="sep">/</span>
        <div style={{ position: "relative" }} ref={switchRef}>
          <button onClick={() => setSwitchOpen((v) => !v)} style={{ background: "none", border: 0, padding: 0, color: "inherit", font: "inherit", textTransform: "uppercase", display: "inline-flex", alignItems: "center", gap: 4 }} aria-haspopup="menu" aria-expanded={switchOpen}>
            Survey {survey.code}<ChevronDown size={11} />
          </button>
          {switchOpen && list && (
            <div className="menu" role="menu" style={{ left: -9, top: 20, textTransform: "none", fontFamily: "var(--sans)", width: 300 }}>
              {list.map((s) => <Link key={s.id} href={`/app/inspections/${s.id}`} role="menuitem"><span className="mono" style={{ fontSize: 10, color: "var(--accent)", width: 52 }}>{s.is_example ? "EXAMPLE" : s.code}</span>{s.name}</Link>)}
            </div>
          )}
        </div>
        <span className="sep">/</span><span>{kind}</span>
      </div>
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <h1 className="h1">{survey.name}</h1>
          <div className="meta"><MapPin size={13} strokeWidth={2} />{metaParts.length ? metaParts.map((m, i) => <span key={i}>{i > 0 && <span className="sep">·</span>}{m}</span>) : <span>{survey.video ? `Video · ${fmtDuration(survey.duration_s)}` : "Video survey"}</span>}</div>
        </div>
        <StatsBox s={survey} />
      </div>

      {survey.is_example && (
        <div className="banner info"><Info size={14} /><div><b>Example survey · read-only.</b> A real public video processed by RoadScope’s pipeline, shown so you can see the product before uploading your own. {survey.credit && <>Footage: {survey.credit}</>}</div></div>
      )}
      {failed && (
        <div className="banner error"><TriangleAlert size={15} /><div style={{ flex: 1 }}><b>{survey.status === "failed" ? "Processing failed." : "Processing was cancelled."}</b> {survey.error || ""} No results are shown, because the video was not fully analysed.</div>
          {!survey.is_example && survey.can_reprocess && <button className="btn sm" onClick={retry}><RotateCcw size={12} />Try again</button>}</div>
      )}
      {ready && !!survey.unusable_s && survey.unusable_s > 0.5 && (
        <div className="banner info"><Info size={14} /><div>Analysed {fmtDuration(survey.analysed_s)} of {fmtDuration(survey.duration_s)}. {fmtDuration(survey.unusable_s)} was too dark or too blurred to use; potholes there would not be found.</div></div>
      )}

      {processing && <ProcessingView survey={survey} job={survey.job} onChanged={loadSurvey} />}

      {(ready || failed) && (
        <div className="inspect">
          <section className="card view" aria-label="Survey views">
            <div className="view-head">
              <div className="tabs" role="tablist" aria-label="View">
                <button role="tab" aria-selected={tab === "frame"} onClick={() => setTab("frame")}><ImageIcon size={14} />Video frame</button>
                <button role="tab" aria-selected={tab === "lidar"} onClick={() => setTab("lidar")}><Box size={14} />LiDAR point cloud</button>
                <button role="tab" aria-selected={tab === "map"} onClick={() => setTab("map")}><MapPin size={14} />Google Maps satellite</button>
              </div>
              <span className="label view-mode">{tab === "frame" ? "Camera view" : tab === "lidar" ? "3D view" : "Satellite"}</span>
              <div style={{ position: "relative" }} ref={layersRef}>
                <button className="btn" style={{ height: 33 }} onClick={() => setLayersOpen((v) => !v)} aria-haspopup="menu" aria-expanded={layersOpen}><LayersIcon size={14} />Layers</button>
                {layersOpen && (
                  <div className="menu" role="menu" style={{ right: 0, top: 40, width: 260 }}>
                    <span className="label">Show</span>
                    {([["outlines", "Pothole boundaries"], ["labels", "ID labels"], ["others", "Other potholes in frame"]] as [keyof Layers, string][]).map(([k, l]) => (
                      <button key={k} role="menuitemcheckbox" aria-checked={layers[k]} onClick={() => setLayers((v) => ({ ...v, [k]: !v[k] }))}>{l}{layers[k] && <span className="check">✓</span>}</button>
                    ))}
                    <span className="label" style={{ marginTop: 6 }}>Location</span>
                    <button disabled={survey.is_example} onClick={() => { setDialog("track"); setLayersOpen(false); }}><Upload size={12} />{survey.track ? "Change GPS track / offset" : "Add GPS track"}</button>
                    {ready && sens != null && (
                      <div style={{ padding: "8px 9px 4px", borderTop: "1px solid var(--border)", marginTop: 6 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}><span>Sensitivity</span><span className="mono">{sens.toFixed(2)}</span></div>
                        <input type="range" min={0.1} max={0.9} step={0.05} value={sens} onChange={(e) => setSens(Number(e.target.value))} style={{ width: "100%", accentColor: "#ae98ff" }} disabled={survey.is_example || !survey.can_reprocess} aria-label="Detection sensitivity threshold" />
                        <div className="hint">{survey.can_reprocess ? "Lower finds more, with more false alarms. Re-counting reuses stored detections." : "The original video has been deleted, so potholes cannot be re-counted."}</div>
                        {!survey.is_example && survey.can_reprocess && <button className="btn sm" style={{ marginTop: 8 }} disabled={Math.abs(sens - survey.sensitivity) < 1e-6} onClick={applySensitivity}>Re-count at {sens.toFixed(2)}</button>}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div className="view-body" style={tab === "lidar" ? { background: "var(--lidar-bg)" } : undefined}>
              {failed && <div className="state"><div className="state-box"><div className="state-icon"><TriangleAlert size={18} /></div><h3>No results</h3><p>This survey has no detections because processing did not finish.</p></div></div>}
              {ready && tab === "frame" && (selected ? <CameraView survey={survey} pothole={selected} all={page?.all || []} onSelect={select} layers={layers} />
                : <div className="state"><div className="state-box"><div className="state-icon"><ImageIcon size={18} /></div><h3>{total === 0 && filter === "all" ? "No potholes were counted" : "No detection selected"}</h3>
                  <p>{total === 0 ? `The model found nothing it was confident about in the ${fmtDuration(survey.analysed_s)} analysed. That is not proof the road has no potholes. Lowering the sensitivity under Layers may reveal low-confidence candidates.` : "Choose a row in the register."}</p></div></div>)}
              {ready && tab === "lidar" && selected && <LidarTab survey={survey} lidar={survey.lidar} job={lidarJob} pothole={selected} onUpload={() => setDialog("lidar")} onChanged={loadSurvey} />}
              {ready && tab === "lidar" && !selected && <LidarTab survey={survey} lidar={survey.lidar} job={lidarJob} pothole={null as unknown as Pothole} onUpload={() => setDialog("lidar")} onChanged={loadSurvey} />}
              {ready && tab === "map" && (!mapsConfigured ? <MapMessage kind="no-key" /> : survey.location_source === "none" ? <MapMessage kind="no-gps" onUpload={survey.is_example ? undefined : () => setDialog("track")} /> : (
                <>
                  <SatelliteMap route={route} pins={pins} selected={selected?.id} onSelect={selectById} roadName={survey.road || undefined} />
                  <div className="ov ov-legend"><span className="t">Survey map</span><span><i className="line" />Survey alignment</span><span><i style={{ background: "var(--low)" }} />GPS detections</span></div>
                  <div className="ov ov-chip" style={{ right: 70, bottom: 20 }}>GPS pins only<span className="cap-sep">/</span>Measurements from survey</div>
                </>
              ))}
            </div>
            <div className="view-caption">
              {tab === "frame" && cap && <><span className="label">{cap.left.map((c, i) => <span key={i}>{i > 0 && <span className="cap-sep">/</span>}{c}</span>)}</span>
                <span className="label">{cap.right.map((c, i) => <span key={i}>{i > 0 && <span className="cap-sep">/</span>}{c}</span>)}</span></>}
              {tab === "lidar" && <span className="label">{survey.lidar?.status === "ready" ? <>LAS {survey.lidar.las_version}<span className="cap-sep">/</span>{survey.lidar.point_count?.toLocaleString("en-ZA")} points<span className="cap-sep">/</span>Elevation</> : "No point cloud"}</span>}
              {tab === "map" && <span className="label">{mapsConfigured ? "Google satellite" : "Google Maps not connected"}<span className="cap-sep">/</span>WGS 84</span>}
              {tab === "map" && selected?.lat != null && <span className="label">{selected.code} GPS</span>}
            </div>
          </section>
          {selected ? (
            <DetectionPanel survey={survey} p={selected} onReview={review} onGrade={grade} onUploadLidar={() => setDialog("lidar")} busy={busy} />
          ) : (
            <aside className="card panel" style={{ position: "relative" }}><div className="panel-top"><span className="label-10">Selected detection</span></div>
              <div className="state"><div className="state-box"><p>{failed ? "No detections." : total === 0 ? "Nothing to review in this survey." : "Choose a detection in the register."}</p></div></div></aside>
          )}
        </div>
      )}

      {ready && (
        <Register survey={survey} page={page} selected={selected?.id || null} onSelect={(p) => select(p.code)} filter={filter}
          setFilter={(f) => { setFilter(f); setPageNo(1); }} setPage={setPageNo} total={total} />
      )}
      {dialog === "track" && <TrackDialog survey={survey} onClose={() => setDialog(null)} onDone={() => { loadSurvey(); loadPage(); }} />}
      {dialog === "lidar" && <LidarDialog survey={survey} onClose={() => setDialog(null)} onDone={() => { loadSurvey(); setTab("lidar"); }} />}
    </main>
  );
}
