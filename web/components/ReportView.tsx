"use client";
import { ArrowLeft, Download, Minus, Plus } from "lucide-react";
import Link from "next/link";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import type { Report } from "@/lib/api";
import { api, reportBlob, saveBlob } from "@/lib/api";
import { Road } from "./Road";

async function openPdf(blob: Blob) {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  lib.GlobalWorkerOptions.workerPort ??= new Worker(new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
  return lib.getDocument({ data: await blob.arrayBuffer(), standardFontDataUrl: "/pdf-fonts/" }).promise;
}

/** One page, drawn when it comes near the screen and again when it is made larger. */
function Sheet({ doc, n, zoom }: { doc: PDFDocumentProxy; n: number; zoom: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(n === 1);
  useEffect(() => {
    const o = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: "900px 0px" });
    o.observe(ref.current!);
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    const c = ref.current!;
    if (!near) { c.width = c.height = 1; return; } // long reports: only the pages in view keep a picture
    let task: { cancel(): void; promise: Promise<void> } | null = null, off = false;
    doc.getPage(n).then((p) => {
      if (off) return;
      const v = p.getViewport({ scale: Math.min(3.2, (c.clientWidth * Math.min(devicePixelRatio, 2.5)) / p.getViewport({ scale: 1 }).width) });
      c.width = v.width; c.height = v.height;
      task = p.render({ canvasContext: c.getContext("2d")!, viewport: v });
      task.promise.catch(() => {});
    });
    return () => { off = true; task?.cancel(); };
  }, [doc, n, near, zoom]);
  return <canvas ref={ref} className="sheet" role="img" aria-label={`Page ${n} of ${doc.numPages}`} />;
}

function readCsv(t: string): string[][] {
  const rows: string[][] = [[""]];
  let quoted = false;
  for (let i = t.charCodeAt(0) === 0xfeff ? 1 : 0; i < t.length; i++) {
    const c = t[i], row = rows[rows.length - 1];
    if (quoted) { if (c !== '"') row[row.length - 1] += c; else if (t[i + 1] === '"') { row[row.length - 1] += c; i++; } else quoted = false; }
    else if (c === '"') quoted = true; else if (c === ",") row.push(""); else if (c === "\n") rows.push([""]); else if (c !== "\r") row[row.length - 1] += c;
  }
  return rows.filter((r) => r.length > 1);
}

export function ReportView({ id }: { id: string }) {
  const [r, setR] = useState<Report | null>(null);
  const [file, setFile] = useState<{ blob: Blob; filename: string } | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [zoom, setZoom] = useState(1);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let off = false, open: PDFDocumentProxy | null = null;
    (async () => {
      const report = await api<Report>(`/reports/${id}`);
      if (off) return;
      setR(report);
      const f = await reportBlob(id);
      if (off) return;
      setFile(f);
      if (report.kind === "csv") setRows(readCsv(await f.blob.text()));
      else { open = await openPdf(f.blob); if (off) open.destroy(); else setDoc(open); }
    })().catch((e) => !off && setErr((e as Error).message));
    return () => { off = true; open?.destroy(); };
  }, [id]);
  return (
    <main className="page">
      <div className="crumbs"><Link href="/app/reports" className="back"><ArrowLeft size={18} />Reports</Link></div>
      <div className="page-head">
        <h1 className="h1 name">{r ? r.title.replace(/ · (PDF|CSV)$/, "") : "Report"}</h1>
        <div className="report-tools">
          {doc && <div className="zoom" role="group" aria-label="Zoom">
            <button className="icon-btn" onClick={() => setZoom((z) => Math.max(1, z / 1.4))} disabled={zoom <= 1} aria-label="Zoom out"><Minus size={20} /></button>
            <button className="icon-btn" onClick={() => setZoom((z) => Math.min(3.9, z * 1.4))} disabled={zoom > 3.8} aria-label="Zoom in"><Plus size={20} /></button>
          </div>}
          <button className="btn primary" onClick={() => file && saveBlob(file)} disabled={!file}><Download size={19} />Download</button>
        </div>
      </div>
      {err && <div className="banner error"><div><b>Could not open this report.</b> {err}</div></div>}
      {!doc && !rows && !err && <div className="empty"><Road /><div className="state"><div className="state-box"><h3>Writing the report</h3></div></div></div>}
      {doc && <div className="sheets"><div style={{ width: `${zoom * 100}%` }}>{Array.from({ length: doc.numPages }, (_, i) => <Sheet key={i} doc={doc} n={i + 1} zoom={zoom} />)}</div></div>}
      {rows && <div className="sheets csv"><table><thead><tr>{rows[0].map((h) => <th key={h}>{h.replaceAll("_", " ")}</th>)}</tr></thead>
        <tbody>{rows.slice(1).map((x, i) => <tr key={i}>{x.map((v, k) => <td key={k}>{v}</td>)}</tr>)}</tbody></table></div>}
    </main>
  );
}
