"use client";
import { Download, Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { Brand } from "./Logo";

type ExportTarget = { kind: "pdf" | "compare_pdf"; surveyId?: string; label: string } | null;
interface ShellCtx { setExport: (t: ExportTarget) => void; engineOnline: boolean | null; notify: (msg: string, error?: boolean) => void }
const Ctx = createContext<ShellCtx>({ setExport: () => {}, engineOnline: null, notify: () => {} });
export const useShell = () => useContext(Ctx);

const NAV = [
  { href: "/app/inspections", label: "Inspections" },
  { href: "/app/surveys", label: "Surveys" },
  { href: "/app/compare", label: "Compare" },
  { href: "/app/reports", label: "Reports" },
];

export async function downloadReport(kind: string, surveyId?: string, includeDismissed = false) {
  const r = await api<{ id: string; title: string }>("/reports", { method: "POST", json: { kind, survey_id: surveyId, include_dismissed: includeDismissed } });
  const a = document.createElement("a");
  a.href = `/api/reports/${r.id}/download`;
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
  return r;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [target, setTarget] = useState<ExportTarget>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [wsOpen, setWsOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const notify = useCallback((msg: string, error?: boolean) => {
    setToast({ msg, error });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), error ? 7000 : 3500);
  }, []);

  useEffect(() => {
    let alive = true;
    const poll = () => api<{ worker_online: boolean }>("/health").then((h) => alive && setOnline(h.worker_online)).catch(() => alive && setOnline(false));
    poll();
    const t = setInterval(poll, 10000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  useEffect(() => setNavOpen(false), [path]);

  const doExport = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await downloadReport(target.kind, target.surveyId);
      notify("Report ready. It is also listed under Reports.");
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Ctx.Provider value={{ setExport: setTarget, engineOnline: online, notify }}>
      <header className="app-header">
        <Brand href="/" />
        <nav className={`app-nav${navOpen ? " open" : ""}`} aria-label="App">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} aria-current={path.startsWith(n.href) ? "page" : undefined}>{n.label}</Link>
          ))}
        </nav>
        <div className="header-right">
          <div style={{ position: "relative" }}>
            <button className="ws-chip" style={{ background: "none", border: 0, padding: 0 }} onClick={() => setWsOpen((v) => !v)}
              aria-expanded={wsOpen} title={online ? "Processing engine online" : "Processing engine offline"}>
              <span className={`dot${online ? " on" : ""}`} aria-hidden />Private workspace
            </button>
            {wsOpen && (
              <div className="menu" style={{ right: 0, top: 28, width: 290, padding: 12, fontSize: 11.5, color: "var(--text-2)", lineHeight: 1.5 }} role="dialog">
                <div className="label" style={{ padding: 0, marginBottom: 6, color: "var(--accent)" }}>Your workspace</div>
                Your surveys are private to this browser. There is no account: clearing cookies or switching device means losing access to this workspace.
                <div style={{ marginTop: 8 }}>Processing engine: <b style={{ color: online ? "var(--ok)" : "var(--text)" }}>{online == null ? "checking…" : online ? "online" : "offline"}</b></div>
              </div>
            )}
          </div>
          <button className="btn" onClick={doExport} disabled={!target || busy} title={target ? target.label : "Open a processed survey or a comparison to export a report"}>
            <Download size={14} strokeWidth={2} />{busy ? "Preparing…" : "Export report"}
          </button>
          <button className="icon-btn menu-toggle" aria-label="Menu" onClick={() => setNavOpen((v) => !v)}>{navOpen ? <X size={18} /> : <Menu size={18} />}</button>
        </div>
      </header>
      {children}
      {toast && (
        <div role="status" style={{ position: "fixed", bottom: 20, left: "50%", transform: "translateX(-50%)", zIndex: 60, maxWidth: "min(560px, calc(100vw - 32px))",
          background: toast.error ? "var(--danger-bg)" : "var(--card)", border: `1px solid ${toast.error ? "#5a2f38" : "var(--border)"}`, borderRadius: 8,
          padding: "10px 14px", fontSize: 12, boxShadow: "0 10px 30px rgba(0,0,0,.45)", color: toast.error ? "#ffd9de" : "var(--text)" }}>{toast.msg}</div>
      )}
    </Ctx.Provider>
  );
}
