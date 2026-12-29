"use client";
import { Check, ChevronLeft, ChevronRight, ListFilter } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Pothole, PotholePage, Survey } from "@/lib/api";
import { GRADE_LABEL, laneShort, station } from "@/lib/format";
import { SevChip } from "./DetectionPanel";

export type Filter = "all" | "high" | "moderate" | "low" | "ungraded" | "dismissed";
const FILTER_LABEL: Record<Filter, string> = { all: "All severities", high: "High", moderate: "Moderate", low: "Low", ungraded: "Ungraded", dismissed: "Dismissed" };

function cell(v: number | null | undefined, unit: string, digits: number) {
  return v == null ? <span className="tcell-none">—</span> : <span>{v.toFixed(digits)} {unit}</span>;
}

export function Register({ survey, page, selected, onSelect, filter, setFilter, setPage, total }: {
  survey: Survey; page: PotholePage | null; selected: string | null; onSelect: (p: Pothole) => void;
  filter: Filter; setFilter: (f: Filter) => void; setPage: (n: number) => void; total: number;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const items = page?.items || [];
  const onKey = (e: React.KeyboardEvent, p: Pothole) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(p); }
  };
  return (
    <section aria-label="Detection register">
      <div className="reg-head">
        <div className="reg-title"><h3>Detection register</h3><span className="count-chip">{total} detected</span></div>
        <div style={{ position: "relative" }} ref={ref}>
          <button className="btn md" style={{ fontWeight: 600 }} onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open}>
            <ListFilter size={14} />{FILTER_LABEL[filter]}
          </button>
          {open && (
            <div className="menu" role="menu" style={{ right: 0, top: 38 }}>
              {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => (
                <button key={f} role="menuitemradio" aria-checked={filter === f} onClick={() => { setFilter(f); setOpen(false); }}>
                  {FILTER_LABEL[f]}{filter === f && <Check size={13} className="check" />}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="table" role="table">
        <div className="trow thead" role="row">
          {["Detection", "Station / lane", "Severity", "Max depth", "Plan area", "Volume", "Review status"].map((h) => (
            <span key={h} className="label" role="columnheader">{h}</span>
          ))}
        </div>
        <div className="tbody" role="rowgroup">
          {items.length === 0 && (
            <div className="trow" style={{ cursor: "default", color: "var(--text-2)", gridTemplateColumns: "1fr" }}>
              {filter === "all" ? "No potholes were counted in the analysed footage." : `No detections match “${FILTER_LABEL[filter]}”.`}
            </div>
          )}
          {items.map((p) => (
            <div key={p.id} role="row" tabIndex={0} aria-selected={selected === p.id}
              className={`trow${selected === p.id ? " sel" : ""}${p.review_state === "dismissed" ? " dismissed" : ""}`}
              onClick={() => onSelect(p)} onKeyDown={(e) => onKey(e, p)}>
              <span className="id" data-label="Detection"><span className={`dot ${p.grade}`} />{p.code}</span>
              <span data-label="Station / lane">{station(survey, p)}<span style={{ margin: "0 7px" }}>/</span>{laneShort(survey)}</span>
              <span data-label="Severity"><SevChip grade={p.grade}>{GRADE_LABEL[p.grade]}</SevChip></span>
              <span data-label="Max depth">{cell(p.measurement?.max_depth_mm, "mm", 0)}</span>
              <span data-label="Plan area">{cell(p.measurement?.area_m2, "m²", 2)}</span>
              <span data-label="Volume">{cell(p.measurement?.volume_l, "L", 1)}</span>
              <span data-label="Review status">{p.review_state === "reviewed" ? "Reviewed" : p.review_state === "dismissed" ? "Dismissed" : "Pending review"}</span>
            </div>
          ))}
        </div>
      </div>
      {page && page.total > 0 && (
        <div className="pager">
          <span className="muted">Showing {items.length} of {page.total} detections</span>
          <span className="pager-ctl">
            <button onClick={() => setPage(page.page - 1)} disabled={page.page <= 1} aria-label="Previous page"><ChevronLeft size={14} /></button>
            {page.page} / {page.pages}
            <button onClick={() => setPage(page.page + 1)} disabled={page.page >= page.pages} aria-label="Next page"><ChevronRight size={14} /></button>
          </span>
        </div>
      )}
    </section>
  );
}
