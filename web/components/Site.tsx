"use client";
import { Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Brand } from "./Logo";

const NAV = [
  { href: "/#how", label: "Product" },
  { href: "/why-south-africa", label: "Why South Africa" },
  { href: "/about", label: "About" },
  { href: "/#contact", label: "Contact" },
];

export function SiteHeader() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  return (
    <header className="site-header">
      <Brand href="/" />
      <nav className={`site-nav${open ? " open" : ""}`} aria-label="Main">
        {NAV.map((n) => <Link key={n.href} href={n.href} aria-current={path === n.href ? "page" : undefined} onClick={() => setOpen(false)}>{n.label}</Link>)}
      </nav>
      <Link href="/app/inspections" className="btn primary">Open RoadScope</Link>
      <button className="icon-btn menu-toggle" style={{ marginLeft: 8 }} aria-label="Menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? <X size={18} /> : <Menu size={18} />}</button>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="inner">
        <div style={{ maxWidth: 420 }}>
          <div style={{ color: "var(--text)", fontWeight: 600, fontSize: 14 }}>RoadScope</div>
          <div style={{ marginTop: 8, lineHeight: 1.6 }}>Road inspection from video. Detections are made by an automated model and are confirmed by a person before anyone acts on them.</div>
        </div>
        <nav aria-label="Footer">
          <Link href="/why-south-africa">Why South Africa</Link><Link href="/about">About</Link><Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link><Link href="/#contact">Contact</Link><Link href="/app/inspections">Open RoadScope</Link>
        </nav>
      </div>
    </footer>
  );
}

export function ContactForm() {
  return process.env.NEXT_PUBLIC_SITE_ONLY ? (
    <div className="card contact-form"><h3 style={{ margin: 0, fontSize: 17 }}>Messages aren’t connected yet</h3>
      <p className="muted" style={{ margin: 0, lineHeight: 1.6 }}>This preview of the website can’t deliver messages, so the form is switched off rather than losing what you write.</p></div>
  ) : <LiveContactForm />;
}

function LiveContactForm() {
  const [f, setF] = useState({ name: "", email: "", organisation: "", message: "", website: "" });
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [err, setErr] = useState("");
  const shown = useRef(Date.now());
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((v) => ({ ...v, [k]: e.target.value }));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setState("sending"); setErr("");
    try {
      const r = await fetch("/api/contact", { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin",
        body: JSON.stringify({ ...f, elapsed_ms: Date.now() - shown.current }) });
      if (!r.ok) {
        let msg = "Your message could not be sent.";
        try { const j = await r.json(); if (typeof j.detail === "string") msg = j.detail; else if (Array.isArray(j.detail)) msg = "Please check the fields: a valid email and a message of at least 10 characters are needed."; } catch { /* default */ }
        throw new Error(msg);
      }
      setState("sent");
    } catch (e) {
      setErr(e instanceof TypeError ? "Your message could not be sent: the server is not reachable." : (e as Error).message);
      setState("error");
    }
  };
  if (state === "sent") return <div className="card contact-form"><h3 style={{ margin: 0, fontSize: 17 }}>Message sent</h3><p className="muted" style={{ margin: 0, lineHeight: 1.6 }}>Thank you. We will reply to the email address you gave.</p></div>;
  return (
    <form className="card contact-form" onSubmit={submit} noValidate={false}>
      <div className="grid2">
        <div className="field"><label htmlFor="c-n">Name</label><input id="c-n" className="input" required maxLength={120} value={f.name} onChange={set("name")} autoComplete="name" /></div>
        <div className="field"><label htmlFor="c-e">Email</label><input id="c-e" className="input" type="email" required maxLength={200} value={f.email} onChange={set("email")} autoComplete="email" /></div>
      </div>
      <div className="field"><label htmlFor="c-o">Organisation (optional)</label><input id="c-o" className="input" maxLength={160} value={f.organisation} onChange={set("organisation")} autoComplete="organization" /></div>
      <div className="field"><label htmlFor="c-m">Message</label><textarea id="c-m" className="input" required minLength={10} maxLength={5000} value={f.message} onChange={set("message")} /></div>
      <div aria-hidden style={{ position: "absolute", left: -9999, width: 1, height: 1, overflow: "hidden" }}>
        <label htmlFor="c-w">Leave this empty</label><input id="c-w" tabIndex={-1} autoComplete="off" value={f.website} onChange={set("website")} />
      </div>
      {state === "error" && <div className="banner error" role="alert" style={{ marginTop: 0 }}><b>Not sent.</b> {err}</div>}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <span className="hint">We use your details only to reply.</span>
        <button className="btn primary" style={{ height: 38, padding: "0 18px" }} disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Send message"}</button>
      </div>
    </form>
  );
}
