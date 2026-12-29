import { ArrowRight, Check, Minus } from "lucide-react";
import Link from "next/link";
import { ContactForm } from "@/components/Site";
import { FIGURES } from "./figures";

export const metadata = { title: { absolute: "RoadScope · Turn a drive into a pothole survey" } };

function Illustration() {
  // A plain drawing with no numbers: a road in perspective, one outlined pothole, and an empty review list.
  return (
    <figure className="illus" style={{ margin: 0 }}>
      <svg viewBox="0 0 560 360" width="100%" role="img" aria-label="Illustration: a road with one pothole outlined, beside a review list">
        <rect width="560" height="360" fill="#0d121c" />
        <path d="M150 360 L268 120 L292 120 L410 360 Z" fill="#161d2a" />
        <path d="M280 128 L280 150 M280 172 L280 200 M280 226 L280 262 M280 292 L280 340" stroke="#3a4558" strokeWidth="4" strokeLinecap="round" />
        <path d="M150 360 L268 120 M410 360 L292 120" stroke="#273143" strokeWidth="2" />
        <path d="M305 262 C 318 248, 352 248, 364 262 C 372 274, 352 290, 330 288 C 310 287, 296 276, 305 262 Z" fill="rgba(193,174,255,.22)" stroke="#c1aeff" strokeWidth="2.2" />
        <line x1="352" y1="252" x2="392" y2="214" stroke="#c1aeff" strokeWidth="1.4" />
        <rect x="392" y="198" width="70" height="24" rx="4" fill="#121824" stroke="#f1f3fa" />
        <circle cx="404" cy="210" r="2.6" fill="#f1f3fa" />
        <rect x="412" y="207" width="40" height="6" rx="3" fill="#9eaac0" />
        <rect x="24" y="24" width="170" height="122" rx="8" fill="#121824" stroke="#273143" />
        {[0, 1, 2].map((i) => (
          <g key={i} transform={`translate(38 ${44 + i * 32})`}>
            <circle cx="4" cy="8" r="3" fill={["#c1aeff", "#9eaac0", "#9eaac0"][i]} />
            <rect x="14" y="5" width="56" height="6" rx="3" fill="#3a4558" />
            <rect x="96" y="2" width="48" height="12" rx="3" fill="#1f2737" />
          </g>
        ))}
      </svg>
      <figcaption className="illus-cap"><span>Illustration</span><span>Not a screenshot</span></figcaption>
    </figure>
  );
}

export default function Landing() {
  const shown = [FIGURES.joburg, FIGURES.cost, FIGURES.valazonke];
  return (
    <>
      <section className="hero">
        <div>
          <div className="eyebrow">Road inspection from video</div>
          <h1>Turn a drive into a pothole survey.</h1>
          <p className="lede">RoadScope finds potholes in ordinary road video, places them on a map when location data is available, and gives your team one list to review and act on.</p>
          <div className="cta-row">
            <Link className="btn primary" href="/app/inspections">Open RoadScope <ArrowRight size={15} /></Link>
            <Link className="btn" href="/why-south-africa">Why South Africa needs this</Link>
          </div>
        </div>
        <Illustration />
      </section>

      <section id="how">
        <div className="eyebrow">How it works</div>
        <h2 className="s-h2">Four steps, and a person decides.</h2>
        <div className="steps">
          {[["Record the road", "Mount a camera facing forward and drive the route. A GPS logger running at the same time lets RoadScope place each pothole on a map."],
            ["Upload the video", "Upload the file and watch it being analysed. People and vehicles it detects are blurred in every image RoadScope keeps."],
            ["Review the detections", "Each pothole is counted once and outlined on its clearest frame. Confirm it, or dismiss it if it is not a pothole."],
            ["Export the report", "Download a PDF to share, or a CSV with one row per pothole for spreadsheets and GIS."]].map(([t, d], i) => (
            <div key={t} className="step"><div className="n">0{i + 1}</div><h3>{t}</h3><p>{d}</p></div>
          ))}
        </div>
      </section>

      <section>
        <div className="eyebrow">What you get</div>
        <h2 className="s-h2">One list of potholes, with the evidence for each.</h2>
        <div className="feature-list">
          {[["Counted once", "A pothole seen in many frames is one detection with one ID, not forty."],
            ["Outlined", "Each pothole is outlined on the frame where it is clearest, so a reviewer can judge it quickly."],
            ["A map", "When a GPS track from the drive is added, every pothole gets a position and the route is drawn."],
            ["A review step", "A person confirms or dismisses each detection. Dismissed ones leave the totals and the reports."],
            ["Network comparison", "Compare two surveys side by side: pothole counts and surveyed length now, volume and repair cost with LiDAR."],
            ["PDF and CSV", "Reports carry the method, the data sources and every review decision, with blurred images."]].map(([t, d]) => (
            <div key={t} className="feature"><b>{t}</b><span>{d}</span></div>
          ))}
        </div>
      </section>

      <section>
        <div className="eyebrow">Video now, LiDAR next</div>
        <h2 className="s-h2">What each kind of data can honestly tell you.</h2>
        <p className="s-intro">A single camera cannot measure depth. RoadScope shows a depth or a volume only when it was measured from a LiDAR scan, and says “—” otherwise.</p>
        <div className="compare-cols">
          <div className="card">
            <span className="label-10">Video</span><h3>Available now</h3>
            <ul>
              {["Detection of potholes along the route", "Each pothole counted once, with its clearest frame", "An outline on that frame", "A position, when a GPS track is available", "Review, comparison of counts, PDF and CSV"].map((t) => <li key={t}><Check size={15} color="var(--low)" />{t}</li>)}
              {["No depth, volume or size"].map((t) => <li key={t}><Minus size={15} color="var(--text-3)" />{t}</li>)}
            </ul>
          </div>
          <div className="card">
            <span className="label-10" style={{ color: "var(--low)" }}>Video + LiDAR scan</span><h3>Adds measurement</h3>
            <ul>
              {["Length, width and plan area from the scan", "Maximum depth, measured against the surrounding road surface", "Volume and a depth profile across the pothole", "A volume-based repair estimate at your own unit rate", "Works with any standard LAS or LAZ file"].map((t) => <li key={t}><Check size={15} color="var(--low)" />{t}</li>)}
            </ul>
          </div>
        </div>
      </section>

      <section>
        <div className="eyebrow">Why South Africa</div>
        <h2 className="s-h2">A large network, a large backlog, and repairs that get dearer with time.</h2>
        <div className="figures">
          {shown.map((f) => (
            <div key={f.id} className="card figure">
              <span className="label">{f.label}</span>
              <div className="big">{f.big}</div>
              <p>{f.text}</p>
              <div className="src">{f.source} · <a href={f.url} target="_blank" rel="noopener noreferrer">{f.date}</a></div>
            </div>
          ))}
        </div>
        <div className="cta-row"><Link className="btn" href="/why-south-africa">Read the full case <ArrowRight size={15} /></Link></div>
      </section>

      <section>
        <div className="eyebrow">Who it is for</div>
        <h2 className="s-h2">Who we are building RoadScope for.</h2>
        <p className="s-intro">These are the teams we are designing for. RoadScope is new, and we do not claim any of them as customers.</p>
        <div className="audience">
          {[["Municipalities", "Road teams who need a record of every street, not only the ones residents report."],
            ["Provincial road departments", "Planners who prioritise maintenance across long rural and regional routes."],
            ["Road contractors", "Crews who need to find, verify and report the potholes on a contract."],
            ["Consulting engineers", "Engineers who assess condition and need evidence they can check."]].map(([t, d]) => (
            <div key={t} className="card"><b>{t}</b><p>{d}</p></div>
          ))}
        </div>
      </section>

      <section id="contact">
        <div className="contact-grid">
          <div>
            <div className="eyebrow">Contact</div>
            <h2 className="s-h2">Talk to us.</h2>
            <p className="s-intro">Tell us about the roads you look after, or ask us anything about how RoadScope works and what it can measure.</p>
          </div>
          <ContactForm />
        </div>
      </section>
    </>
  );
}
