"use client";
import { FileText } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, IN_BROWSER } from "@/lib/api";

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

export const makeReport = (kind: string, surveyId?: string, includeDismissed = false, auto = false) =>
  api<{ id: string }>("/reports", { method: "POST", json: { kind, survey_id: surveyId, include_dismissed: includeDismissed, auto } });

export function AppShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [target, setTarget] = useState<ExportTarget>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);
  const [wsOpen, setWsOpen] = useState(false);
  const wsRef = useRef<HTMLDivElement>(null);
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
  useEffect(() => {
    setWsOpen(false);
    const h = (e: MouseEvent) => { if (!wsRef.current?.contains(e.target as Node)) setWsOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [path]);

  const doExport = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const r = await makeReport(target.kind, target.surveyId, false, target.kind === "pdf"); // a survey has one report of its own, always up to date
      router.push(`/app/reports/${r.id}`);
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Ctx.Provider value={{ setExport: setTarget, engineOnline: online, notify }}>
      <header className="app-header">
        <Link href="/" className="wordmark" aria-label="RoadScope home">RoadScope</Link>
        <nav className="app-nav" aria-label="App">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} aria-current={path.startsWith(n.href) ? "page" : undefined}>{n.label}</Link>
          ))}
        </nav>
        <div className="header-right">
          <div style={{ position: "relative" }} ref={wsRef}>
            <button className="ws-chip" aria-label="Your workspace" onClick={() => setWsOpen((v) => !v)}
              aria-expanded={wsOpen} title={online ? "Processing engine online" : "Processing engine offline"}>
              <span className={`dot${online ? " on" : ""}`} aria-hidden /><span className="txt">Private workspace</span>
            </button>
            {wsOpen && (
              <div className="menu ws-note" role="dialog">
                Your surveys are private to this browser. {IN_BROWSER ? "They are stored on this device only. There is no account: clearing this site’s data or switching device means losing them." : "There is no account: clearing cookies or switching device means losing access to this workspace."}
                <div style={{ marginTop: 8 }}>Processing engine: <b>{online == null ? "checking…" : online ? "online" : "offline"}</b></div>
              </div>
            )}
          </div>
          <button className="btn export" aria-label="Open report" onClick={doExport} disabled={!target || busy} title={target ? target.label : "Open a processed survey or a comparison to see its report"}>
            <FileText size={18} className={busy ? "blink" : undefined} /><span className="txt">{busy ? "Preparing…" : "Report"}</span>
          </button>
        </div>
      </header>
      {children}
      {toast && (
        <div role="status" className={`toast${toast.error ? " error" : ""}`}>{toast.msg}</div>
      )}
    </Ctx.Provider>
  );
}
