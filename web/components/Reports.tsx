"use client";
import { Download, FileText, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { Survey } from "@/lib/api";
import { api } from "@/lib/api";
import { bytes, fmtStamp } from "@/lib/format";
import { downloadReport, useShell } from "./AppShell";
import { Drawer } from "./Dialogs";

interface Report { id: string; survey_id: string | null; kind: string; title: string; size: number; created_at: number }
const KIND: Record<string, string> = { pdf: "PDF report", csv: "CSV detections", compare_pdf: "Comparison PDF" };

export function Reports() {
  const { notify } = useShell();
  const [list, setList] = useState<Report[] | null>(null);
  const [surveys, setSurveys] = useState<Survey[]>([]);
  const [open, setOpen] = useState(false);
  const [sid, setSid] = useState("");
  const [kind, setKind] = useState<"pdf" | "csv">("pdf");
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    api<Report[]>("/reports").then(setList).catch((e) => notify(e.message, true));
    api<Survey[]>("/surveys").then((l) => { const r = l.filter((s) => s.status === "ready"); setSurveys(r); setSid((v) => v || r[0]?.id || ""); }).catch(() => {});
  }, [notify]);
  useEffect(load, [load]);
  const generate = async () => {
    setBusy(true); setErr(null);
    try { await downloadReport(kind, sid, dismissed); setOpen(false); notify("Report ready."); load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const remove = async (r: Report) => {
    try { await api(`/reports/${r.id}`, { method: "DELETE" }); load(); } catch (e) { notify((e as Error).message, true); }
  };
  return (
    <main className="page">
      <div className="crumbs"><span>Reports</span></div>
      <div className="page-head">
        <div><h1 className="h1">Reports</h1><div className="meta">PDF and CSV exports built from your surveys, including review decisions.</div></div>
        <button className="btn primary" style={{ height: 34, marginTop: 10 }} onClick={() => setOpen(true)} disabled={surveys.length === 0}><Plus size={14} />Generate report</button>
      </div>
      {list && list.length === 0 && (
        <div className="card" style={{ marginTop: 23, height: 300, position: "relative" }}><div className="state"><div className="state-box">
          <div className="state-icon"><FileText size={18} /></div><h3>No reports yet</h3>
          <p>{surveys.length ? "Generate a PDF for sharing, or a CSV of every detection for a spreadsheet or GIS." : "Reports can be made once a survey has been processed."}</p>
          {surveys.length > 0 && <div className="state-actions"><button className="btn primary" style={{ height: 34 }} onClick={() => setOpen(true)}><Plus size={14} />Generate report</button></div>}
        </div></div></div>
      )}
      {list && list.length > 0 && (
        <div className="table list" style={{ marginTop: 23 }}>
          <div className="trow thead" style={{ gridTemplateColumns: "160px minmax(0,1fr) 190px 100px 90px" }}>{["Type", "Report", "Created", "Size", ""].map((h, i) => <span key={i} className="label">{h}</span>)}</div>
          <div className="tbody">
            {list.map((r) => (
              <div key={r.id} className="trow" style={{ gridTemplateColumns: "160px minmax(0,1fr) 190px 100px 90px" }}>
                <span data-label="Type" className="mono" style={{ fontSize: 10.5, color: "var(--accent)", textTransform: "uppercase" }}>{KIND[r.kind] || r.kind}</span>
                <span data-label="Report" style={{ fontWeight: 500 }}>{r.title}</span>
                <span data-label="Created" className="muted">{fmtStamp(r.created_at)}</span>
                <span data-label="Size" className="muted">{bytes(r.size)}</span>
                <span style={{ display: "flex", gap: 4, justifyContent: "flex-end", paddingRight: 10 }}>
                  <a className="icon-btn" href={`/api/reports/${r.id}/download`} aria-label={`Download ${r.title}`}><Download size={15} /></a>
                  <button className="icon-btn" onClick={() => remove(r)} aria-label={`Delete ${r.title}`}><Trash2 size={14} /></button>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {open && (
        <Drawer title="Generate report" onClose={() => setOpen(false)}
          foot={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn primary" style={{ height: 34 }} onClick={generate} disabled={busy || !sid}>{busy ? "Generating…" : "Generate and download"}</button></>}>
          <div className="field"><label htmlFor="rs">Survey</label>
            <select id="rs" className="input" value={sid} onChange={(e) => setSid(e.target.value)}>{surveys.map((s) => <option key={s.id} value={s.id}>{s.is_example ? "Example" : s.code} · {s.name}</option>)}</select></div>
          <div className="field"><label>Format</label>
            <div className="radio-row">
              <label><input type="radio" checked={kind === "pdf"} onChange={() => setKind("pdf")} /><div>PDF report<span>Summary, method and sources, route map when GPS exists, register, and one page per detection with its blurred frame.</span></div></label>
              <label><input type="radio" checked={kind === "csv"} onChange={() => setKind("csv")} /><div>CSV<span>One row per detection with time, position, grade, confidence, measurements and review decision.</span></div></label>
            </div></div>
          <label style={{ display: "flex", gap: 8, fontSize: 12 }}><input type="checkbox" checked={dismissed} onChange={(e) => setDismissed(e.target.checked)} />Include dismissed detections</label>
          {err && <div className="banner error"><b>Could not generate.</b> {err}</div>}
        </Drawer>
      )}
    </main>
  );
}
