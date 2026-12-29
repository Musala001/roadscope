"use client";
import { ChevronDown, GitCompare } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Grade, Survey } from "@/lib/api";
import { api } from "@/lib/api";
import { useShell } from "./AppShell";
import { MapMessage, mapsConfigured, SatelliteMap } from "./MapView";

interface Metrics { potholes: number | null; length_km: number | null; volume_l: number | null; volume_per_km: number | null; measured: number; total: number; with_gps: number }
interface Side { survey: Survey; metrics: Metrics; route: [number, number][] | null; pins: { id: string; code: string; lat: number; lon: number; grade: Grade }[] }
interface Cmp { config: { survey_a: string | null; survey_b: string | null; rate: number | null; currency: string }; a: Side | null; b: Side | null }

const CUR: Record<string, string> = { ZAR: "R", USD: "$", EUR: "€", GBP: "£", BWP: "P", NAD: "N$", KES: "KSh ", NGN: "₦" };
const money = (v: number, c: string) => `${CUR[c] ?? c + " "}${Math.round(v).toLocaleString("en-ZA")}`;

function Awaiting({ small }: { small?: boolean }) {
  return <div className="net-big none" style={small ? { fontSize: 13 } : undefined}>Awaiting LiDAR</div>;
}

function NetCard({ side, which, options, value, onChange, rate, currency }: {
  side: Side | null; which: "a" | "b"; options: Survey[]; value: string | null; onChange: (id: string) => void; rate: number | null; currency: string;
}) {
  const m = side?.metrics;
  const cost = m?.volume_l != null && rate ? m.volume_l * rate : null;
  return (
    <div className="card net-card">
      <span className={`net-label ${which}`}><i />Network {which.toUpperCase()}</span>
      <div style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 6, maxWidth: "100%" }}>
        <select className="cmp-select" value={value || ""} onChange={(e) => onChange(e.target.value)} aria-label={`Survey for network ${which.toUpperCase()}`}>
          <option value="" disabled>Choose a survey</option>
          {options.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <ChevronDown size={15} color="var(--text-2)" style={{ marginTop: 10, pointerEvents: "none" }} />
      </div>
      <div className="net-sub">{side ? [`Survey ${side.survey.is_example ? "Example" : side.survey.code}`, side.survey.area].filter(Boolean).join(" · ") : "—"}</div>
      <div className="net-split">
        <div><span className="label">Est. patching cost</span>{cost != null ? <div className="net-big">{money(cost, currency)}</div> : m?.volume_l != null ? <div className="net-big none">Enter a rate</div> : <Awaiting />}</div>
        <div style={{ textAlign: "right" }}><span className="label">Pothole volume</span>{m?.volume_l != null ? <div className={`net-big ${which}`}>{m.volume_l.toFixed(0)} L</div> : <Awaiting small />}</div>
      </div>
    </div>
  );
}

export function Compare() {
  const { setExport, notify } = useShell();
  const [surveys, setSurveys] = useState<Survey[] | null>(null);
  const [cmp, setCmp] = useState<Cmp | null>(null);
  const [rateText, setRateText] = useState("");
  const load = useCallback(async () => {
    const [l, c] = await Promise.all([api<Survey[]>("/surveys"), api<Cmp>("/compare/metrics")]);
    setSurveys(l);
    setCmp(c);
    setRateText(c.config.rate != null ? String(c.config.rate) : "");
  }, []);
  useEffect(() => { load().catch((e) => notify(e.message, true)); }, [load, notify]);
  const ready = useMemo(() => (surveys || []).filter((s) => s.status === "ready"), [surveys]);

  // default to the two most recent ready surveys
  useEffect(() => {
    if (!cmp || ready.length < 2) return;
    if (!cmp.config.survey_a || !cmp.config.survey_b) {
      const a = cmp.config.survey_a || ready[0].id;
      const b = cmp.config.survey_b || ready.find((s) => s.id !== a)!.id;
      save({ survey_a: a, survey_b: b });
    }
  }, [cmp, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (patch: Partial<Cmp["config"]> & { clear_rate?: boolean }) => {
    if (!cmp) return;
    const body = { survey_a: cmp.config.survey_a, survey_b: cmp.config.survey_b, currency: cmp.config.currency, ...patch };
    try {
      await api("/compare", { method: "PUT", json: body });
      setCmp(await api<Cmp>("/compare/metrics"));
    } catch (e) { notify((e as Error).message, true); }
  };
  const commitRate = () => {
    const v = rateText.trim() === "" ? null : Number(rateText.replace(",", "."));
    if (v === null) save({ clear_rate: true });
    else if (Number.isFinite(v) && v >= 0) save({ rate: v });
    else notify("Enter the rate as a number, for example 85.", true);
  };
  const both = cmp?.a && cmp?.b;
  useEffect(() => {
    setExport(both ? { kind: "compare_pdf", label: "PDF of this comparison" } : null);
    return () => setExport(null);
  }, [both, setExport]);

  if (surveys && ready.length < 2) {
    return (
      <main className="page">
        <div className="crumbs"><span>Compare</span><span className="sep">/</span><span>Repair planning</span></div>
        <h1 className="h1">Road network comparison</h1>
        <div className="meta">Compare surveyed road coverage, measured pothole volume, and estimated patching costs.</div>
        <div className="card" style={{ marginTop: 23, height: 360, position: "relative" }}><div className="state"><div className="state-box">
          <div className="state-icon"><GitCompare size={18} /></div><h3>Comparison needs two surveys</h3>
          <p>You have {ready.length} processed survey{ready.length === 1 ? "" : "s"}. Process another road video to compare pothole counts, surveyed length and, with LiDAR, volume and cost.</p>
          <div className="state-actions"><Link className="btn primary" style={{ height: 34 }} href="/app/surveys?new=1">New survey</Link></div>
        </div></div></div>
      </main>
    );
  }
  if (!cmp || !surveys) return <main className="page"><div className="crumbs"><span>Compare</span></div></main>;

  const { a, b, config } = cmp;
  const rate = config.rate;
  const ca = a?.metrics.volume_l != null && rate ? a.metrics.volume_l * rate : null;
  const cb = b?.metrics.volume_l != null && rate ? b.metrics.volume_l * rate : null;
  const max = Math.max(ca || 0, cb || 0);
  const fmt = (v: number | null | undefined, unit: string, d = 0) => (v == null ? "—" : `${v.toFixed(d)}${unit}`);
  const diff = (x: number | null | undefined, y: number | null | undefined, unit: string, d = 0) => (x == null || y == null ? "—" : `${x === y ? "" : x > y ? "+" : "−"}${Math.abs(x - y).toFixed(d)}${unit}`);
  const rows: [string, string, string, string][] = [
    ["Surveyed length", fmt(a?.metrics.length_km, " km", 1), fmt(b?.metrics.length_km, " km", 1), diff(a?.metrics.length_km, b?.metrics.length_km, " km", 1)],
    ["Detected potholes", fmt(a?.metrics.potholes, ""), fmt(b?.metrics.potholes, ""), diff(a?.metrics.potholes, b?.metrics.potholes, "")],
    ["Total pothole volume", fmt(a?.metrics.volume_l, " L"), fmt(b?.metrics.volume_l, " L"), diff(a?.metrics.volume_l, b?.metrics.volume_l, " L")],
    ["Pothole volume per km", fmt(a?.metrics.volume_per_km, " L/km", 1), fmt(b?.metrics.volume_per_km, " L/km", 1), diff(a?.metrics.volume_per_km, b?.metrics.volume_per_km, " L/km", 1)],
  ];
  const mapCard = (side: Side | null, which: "a" | "b") => (
    <div className="card map-card">
      <div className="map-card-head"><span style={{ display: "flex", alignItems: "center", fontSize: 13, fontWeight: 500 }}><span className={`ab ${which}`}>{which.toUpperCase()}</span>{side?.survey.name || "—"}</span>
        <span className="label" style={{ color: which === "a" ? "var(--accent)" : "var(--low)" }}>{side?.metrics.potholes ?? "—"} detected</span></div>
      <div className="map-card-body">
        {!mapsConfigured ? <MapMessage kind="no-key" compact /> : !side || side.survey.location_source === "none" ? <MapMessage kind="no-gps" compact /> : <SatelliteMap route={side.route} pins={side.pins} />}
      </div>
      <div className="map-card-foot">{side ? (side.survey.location_source === "none" ? `No GPS: the ${side.metrics.potholes ?? 0} detections in ${side.survey.is_example ? "the Example survey" : side.survey.code} cannot be placed on a map` : `${side.metrics.with_gps} of ${side.metrics.potholes} detections shown from ${side.survey.is_example ? "the Example survey" : `survey ${side.survey.code}`}`) : ""}</div>
    </div>
  );

  return (
    <main className="page">
      <div className="crumbs"><span>Compare</span><span className="sep">/</span><span>Repair planning</span></div>
      <div className="page-head">
        <div><h1 className="h1">Road network comparison</h1><div className="meta">Compare surveyed road coverage, measured pothole volume, and estimated patching costs.</div></div>
        <span className="count-chip mono" style={{ fontSize: 9, marginTop: 17, height: 22, padding: "0 9px" }}>CURRENCY · {config.currency}</span>
      </div>
      <div className="cmp-top">
        <NetCard side={a} which="a" options={ready.filter((s) => s.id !== config.survey_b)} value={config.survey_a} onChange={(id) => save({ survey_a: id })} rate={rate} currency={config.currency} />
        <NetCard side={b} which="b" options={ready.filter((s) => s.id !== config.survey_a)} value={config.survey_b} onChange={(id) => save({ survey_b: id })} rate={rate} currency={config.currency} />
        <div className="card cost-card net-card">
          <span className="net-label" style={{ color: "var(--text-2)" }}>Cost difference · A vs B</span>
          {ca != null && cb != null ? <>
            <div className="net-big" style={{ color: "var(--accent)", marginTop: 14 }}>{ca - cb >= 0 ? "+" : "−"}{money(Math.abs(ca - cb), config.currency)}</div>
            <div style={{ fontSize: 14, fontWeight: 600, marginTop: 14 }}>{cb > 0 ? `Network ${ca >= cb ? "A" : "B"} costs ${Math.round(Math.abs(ca - cb) / Math.min(ca, cb) * 100)}% more` : "Network B has no measured volume"}</div>
            <div className="muted" style={{ marginTop: 10, lineHeight: 1.55 }}>The same rate is applied to both networks. {ca >= cb ? "A" : "B"} has {Math.abs((a!.metrics.volume_l || 0) - (b!.metrics.volume_l || 0)).toFixed(0)} L more pothole volume.</div>
          </> : <>
            <div className="net-big none" style={{ marginTop: 16 }}>Awaiting LiDAR</div>
            <div className="muted" style={{ marginTop: 12, lineHeight: 1.55 }}>Repair cost is measured pothole volume × your unit rate. Video gives counts, not volume, so cost appears once both surveys have an aligned LiDAR scan and a rate is entered.</div>
          </>}
        </div>
      </div>

      <div className="cmp-sec" style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", marginTop: 22 }}>
        <div><h3 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>Pothole detections on the map</h3><div className="muted" style={{ marginTop: 5 }}>See where potholes were detected along each surveyed network.</div></div>
        <div style={{ display: "flex", alignItems: "center", gap: 18, fontSize: 11, color: "var(--text-2)" }}>
          <span><span className="dot" style={{ background: "var(--text)", marginRight: 7 }} />Pothole detection</span>
          <span><span style={{ display: "inline-block", width: 16, borderTop: "2px dashed var(--text-2)", verticalAlign: 3, marginRight: 7 }} />Surveyed road</span>
          <span className="label code-line" style={{ padding: "5px 9px" }}>{mapsConfigured ? "Google satellite" : "Maps not connected"}</span>
        </div>
      </div>
      <div className="cmp-maps" style={{ marginTop: 12 }}>{mapCard(a, "a")}{mapCard(b, "b")}</div>

      <div className="cmp-row">
        <div className="card cost-chart">
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <div><h3 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>Estimated repair cost</h3><div className="muted" style={{ marginTop: 5 }}>Volume-based patching estimate for each network</div></div>
            <span className="label code-line" style={{ height: 22, padding: "4px 8px" }}>{config.currency}</span>
          </div>
          {ca != null && cb != null ? <>
            {[["a", a!, ca], ["b", b!, cb]].map(([w, side, c]) => (
              <div className="bar-row" key={w as string}>
                <div><span className="label" style={{ color: w === "a" ? "var(--accent)" : "var(--low)" }}>Network {(w as string).toUpperCase()}</span><div className="muted" style={{ marginTop: 2 }}>{(side as Side).metrics.volume_l!.toFixed(0)} L × {CUR[config.currency]}{rate}/L</div></div>
                <div className="bar"><i style={{ width: `${max ? ((c as number) / max) * 100 : 0}%`, background: w === "a" ? "var(--logo)" : "var(--low)" }} /></div>
                <div style={{ textAlign: "right", fontSize: 15, fontWeight: 600 }}>{money(c as number, config.currency)}</div>
              </div>
            ))}
          </> : (
            <div className="cost-wait" style={{ position: "absolute", inset: "70px 19px 19px", border: "1px dashed var(--border)", borderRadius: 8, display: "grid", placeItems: "center", textAlign: "center" }}>
              <div><div className="label" style={{ color: "var(--accent)" }}>Awaiting LiDAR</div><div className="muted" style={{ marginTop: 6, maxWidth: 520 }}>Bars appear when every counted pothole on both networks has a measured volume{rate ? "" : " and a unit rate is entered"}. Measured so far: A {a?.metrics.measured ?? 0} of {a?.metrics.total ?? 0}, B {b?.metrics.measured ?? 0} of {b?.metrics.total ?? 0}.</div></div>
            </div>
          )}
        </div>
        <div className="card assume">
          <h3 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>Estimate assumptions</h3>
          <div className="muted" style={{ marginTop: 10 }}>Use the same unit rate for both networks.</div>
          <div className="rate-box">
            <label htmlFor="rate" style={{ fontWeight: 600, fontSize: 12, flex: 1 }}>Installed patching rate</label>
            <select value={config.currency} onChange={(e) => save({ currency: e.target.value })} aria-label="Currency">{Object.keys(CUR).map((c) => <option key={c} value={c}>{c}</option>)}</select>
            <input id="rate" inputMode="decimal" placeholder="Enter rate" value={rateText} onChange={(e) => setRateText(e.target.value)} onBlur={commitRate} onKeyDown={(e) => e.key === "Enter" && commitRate()} />
            <span style={{ color: "var(--accent)", fontSize: 13 }}>/ L</span>
          </div>
          <div style={{ fontSize: 13, fontWeight: 600, marginTop: 18 }}>Estimate = total pothole volume × unit rate</div>
          <div className="muted" style={{ marginTop: 10, lineHeight: 1.55 }}>Patching only. Excludes mobilisation, traffic control, and taxes. Verify the rate locally before budgeting.</div>
        </div>
      </div>

      <div className="card breakdown">
        <div className="cmp-sec" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>Network breakdown</h3><span className="muted">Volume per km accounts for differences in surveyed length.</span>
        </div>
        <div className="btable">
          <div className="trow thead"><span className="label">Metric</span><span className="label">A<span className="wide"> · {a?.survey.name}</span></span><span className="label">B<span className="wide"> · {b?.survey.name}</span></span><span className="label"><span className="wide">Difference (</span>A − B<span className="wide">)</span></span></div>
          {rows.map((r) => <div key={r[0]} className="trow r"><span>{r[0]}</span><span>{r[1]}</span><span>{r[2]}</span><span className={r[3] === "—" ? "faint" : "diff"}>{r[3]}</span></div>)}
        </div>
      </div>
      <div className="muted" style={{ marginTop: 14, fontSize: 11 }}>Estimates, not a contractor quote. “—” means not measured: length needs a GPS track, volume needs LiDAR.</div>
    </main>
  );
}
