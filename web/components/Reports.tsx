"use client";
import { Download, Eye, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { Report, Survey } from "@/lib/api";
import { api, saveReport } from "@/lib/api";
import { bytes, fmtStamp } from "@/lib/format";
import { makeReport, useShell } from "./AppShell";
import { Drawer } from "./Dialogs";
import { Road } from "./Road";

const KIND: Record<string, string> = { pdf: "PDF report", csv: "CSV detections", compare_pdf: "Comparison PDF" };

export function Reports() {
  const { notify } = useShell();
  const router = useRouter();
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
  useEffect(() => { // a video that finishes meanwhile adds its report
    const t = setInterval(() => { if (!document.hidden) api<Report[]>("/reports").then(setList, () => {}); }, 4000);
    return () => clearInterval(t);
  }, []);
  const generate = async () => {
    setBusy(true); setErr(null);
    try { const r = await makeReport(kind, sid, dismissed); router.push(`/app/reports/${r.id}`); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const remove = async (r: Report) => {
    try { await api(`/reports/${r.id}`, { method: "DELETE" }); load(); } catch (e) { notify((e as Error).message, true); }
  };
  return (
    <main className="page">
      <div className="page-head">
        <h1 className="h1">Reports</h1>
        {!!list?.length && <button className="btn primary" onClick={() => setOpen(true)} disabled={surveys.length === 0}><Plus size={20} />Generate report</button>}
      </div>
      {list && list.length === 0 && (
        <div className="empty"><Road /><div className="state"><div className="state-box">
          <h3>No reports yet</h3>
          <p>{surveys.length ? "Generate a PDF for sharing, or a CSV of every detection for a spreadsheet or GIS." : "Each video you analyse gets its report here."}</p>
          {surveys.length > 0 && <div className="state-actions"><button className="btn primary" onClick={() => setOpen(true)}><Plus size={20} />Generate report</button></div>}
        </div></div></div>
      )}
      {list && list.length > 0 && (
        <div className="table list reports">
          <div className="trow thead">{["Type", "Report", "Created", "Size", ""].map((h, i) => <span key={i} className="label">{h}</span>)}</div>
          <div className="tbody">
            {list.map((r) => (
              <div key={r.id} className="trow">
                <span data-label="Type" className="muted">{KIND[r.kind] || r.kind}</span>
                <span data-label="Report"><Link href={`/app/reports/${r.id}`}>{r.title.replace(/ · (PDF|CSV)$/, "")}</Link></span>
                <span data-label="Created" className="muted">{fmtStamp(r.created_at)}</span>
                <span data-label="Size" className="muted">{r.auto ? "Always current" : bytes(r.size)}</span>
                <span className="row-end">
                  <Link className="icon-btn" href={`/app/reports/${r.id}`} aria-label={`View ${r.title}`} title="View"><Eye size={20} /></Link>
                  <button className="icon-btn" title="Download" onClick={() => saveReport(r.id).catch((e) => notify(e.message, true))} aria-label={`Download ${r.title}`}><Download size={20} /></button>
                  <button className="icon-btn" onClick={() => remove(r)} aria-label={`Delete ${r.title}`}><Trash2 size={20} /></button>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {open && (
        <Drawer title="Generate report" onClose={() => setOpen(false)}
          foot={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn primary" onClick={generate} disabled={busy || !sid}>{busy ? "Generating…" : "Generate report"}</button></>}>
          <div className="field"><label htmlFor="rs">Survey</label>
            <select id="rs" className="input" value={sid} onChange={(e) => setSid(e.target.value)}>{surveys.map((s) => <option key={s.id} value={s.id}>{s.is_example ? "Example" : s.code} · {s.name}</option>)}</select></div>
          <div className="field"><label>Format</label>
            <div className="radio-row">
              <label><input type="radio" checked={kind === "pdf"} onChange={() => setKind("pdf")} /><div>PDF report<span>Summary, method and sources, route map when GPS exists, register, and one page per detection with its blurred frame.</span></div></label>
              <label><input type="radio" checked={kind === "csv"} onChange={() => setKind("csv")} /><div>CSV<span>One row per detection with time, position, grade, confidence, measurements and review decision.</span></div></label>
            </div></div>
          <label className="tick"><input type="checkbox" checked={dismissed} onChange={(e) => setDismissed(e.target.checked)} />Include dismissed detections</label>
          {err && <div className="banner error"><b>Could not generate.</b> {err}</div>}
        </Drawer>
      )}
    </main>
  );
}
