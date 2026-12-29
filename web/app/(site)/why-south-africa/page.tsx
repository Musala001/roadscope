import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { FIGURES, type Figure } from "../figures";

export const metadata = {
  title: "Why South Africa",
  description: "Why South African road teams need a way to survey every road, not only the ones people report, with sources for every figure.",
};

function Stat({ f }: { f: Figure }) {
  return (
    <div className="stat-line">
      <span className="big">{f.big}</span>
      <span className="t">{f.text}<span className="src" style={{ display: "block", marginTop: 6 }}>{f.source} · <a href={f.url} target="_blank" rel="noopener noreferrer">{f.date}</a></span></span>
    </div>
  );
}

export default function WhySouthAfrica() {
  return (
    <section style={{ borderBottom: 0 }}>
      <div className="prose" style={{ maxWidth: 820 }}>
        <div className="eyebrow">Why South Africa</div>
        <h1 className="s-h2" style={{ fontSize: 38, marginTop: 14 }}>Road teams need to see every road, not only the ones people report.</h1>
        <p style={{ fontSize: 17 }}>South Africa’s road authorities look after a very large network with limited people and money. This page sets out why a camera on an ordinary vehicle can help them plan, and what it cannot do.</p>
      </div>
      <div className="argument prose" style={{ maxWidth: 820, marginTop: 40 }}>
        <div><div>
          <h2>The network is too large to inspect by eye often enough</h2>
          <p>Every kilometre has to be looked at regularly to know its condition. Johannesburg alone has more than 13,500 km of roads, and its own assessment found almost three in every ten kilometres in the two worst condition categories.</p>
          <Stat f={FIGURES.joburg} />
        </div></div>
        <div><div>
          <h2>The backlog is already very large</h2>
          <p>Estimates of the national maintenance backlog vary because they count different roads, but all of them run to hundreds of billions of rand.</p>
          <Stat f={FIGURES.backlog} />
          <Stat f={FIGURES.count} />
        </div></div>
        <div><div>
          <h2>Waiting costs more</h2>
          <p>A pothole or a failing surface found early can be patched. Left alone, water gets into the layers below and the road has to be rebuilt. Finding damage early is where the money is saved.</p>
          <Stat f={FIGURES.cost} />
        </div></div>
        <div><div>
          <h2>Reporting depends on people</h2>
          <p>Public reporting apps do useful work and get potholes fixed. But they only know about the potholes somebody reports, and roads where fewer people report can get less attention. Reports also have to reach the authority that owns the road, which depends on good road-network data.</p>
          <Stat f={FIGURES.valazonke} />
          <Stat f={FIGURES.unassigned} />
        </div></div>
        <div><div>
          <h2>What RoadScope adds</h2>
          <p>A vehicle with a camera can cover a whole route and record what is there, whether or not anyone complained. RoadScope turns that video into a list of potholes, each counted once and shown on its clearest frame, for a person to confirm. With a GPS track, each one gets a position; with a LiDAR scan, its depth and volume can be measured.</p>
          <p>It gives road teams evidence to plan with and works alongside existing reporting apps. <strong>It does not fix roads, and it does not replace engineers</strong>: every detection is checked by a person, and a model can miss potholes or mistake other marks for them.</p>
          <div className="cta-row"><Link className="btn primary" href="/app/inspections">Open RoadScope <ArrowRight size={15} /></Link><Link className="btn" href="/about">How we work</Link></div>
        </div></div>
      </div>
      <p className="hint" style={{ marginTop: 30, maxWidth: 820 }}>Figures are quoted as published, with their date. Where a figure is an estimate without a published method, we say so. We are not affiliated with, or endorsed by, SANRAL, any municipality or the Department of Transport.</p>
    </section>
  );
}
