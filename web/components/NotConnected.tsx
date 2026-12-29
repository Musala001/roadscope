import { Server } from "lucide-react";
import Link from "next/link";
import { SiteFooter, SiteHeader } from "./Site";

/** Shown for every app page when the website is deployed without a processing server. */
export function NotConnected() {
  return (
    <>
      <SiteHeader />
      <main className="page">
        <div className="card" style={{ marginTop: 40, height: 420, position: "relative" }}><div className="state"><div className="state-box">
          <div className="state-icon"><Server size={18} /></div>
          <h3>The processing engine isn’t connected here yet</h3>
          <p>Finding potholes in video needs a server that runs the detection models. This is a preview of the website only, so surveys can’t be created or opened on it.</p>
          <div className="state-actions"><Link className="btn primary" style={{ height: 34 }} href="/about">What RoadScope does</Link><Link className="btn" style={{ height: 34 }} href="/">Back to the website</Link></div>
        </div></div></div>
      </main>
      <SiteFooter />
    </>
  );
}
