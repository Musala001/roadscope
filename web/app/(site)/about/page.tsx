import { FIGURES } from "../figures";

export const metadata = { title: "About", description: "What RoadScope does, how it finds potholes, and what it can't do." };
const shown = [FIGURES.joburg, FIGURES.cost, FIGURES.unassigned];

export default function About() {
  return (
    <section className="read">
      <h1>A drive in. Every pothole it can find, out.</h1>
      <div className="prose">
        <h2>What it does</h2>
        <p>Film a road from a moving vehicle and give RoadScope the video. It marks potholes while the video plays, follows each one so it is counted once, and keeps the frame where it is clearest. You confirm or dismiss each one, then export the list as a PDF or a spreadsheet. Add a GPS track from the same drive and they go on a map.</p>

        <h2>How it finds them</h2>
        <p>Two models work together. A small, quick one looks at the road several times a second and is good at the potholes close to you. A larger one, which we trained on road images that include South African dashcam footage, is good at the small ones further away, and looks at as many frames as the computer can manage.</p>
        <p>On 1,835 South African test images it had never seen, our larger model found 56% of the marked potholes, and 74% of what it flagged was right. That was measured on single images. We have not yet measured the two models together, or the count for a whole video.</p>

        <h2>What it can’t do</h2>
        <ul>
          <li><strong>It misses some and gets some wrong.</strong> Patches, shadows and wet road can fool it, so a person checks every result.</li>
          <li><strong>Video can’t measure depth.</strong> Depth and volume appear only when they come from a LiDAR scan.</li>
          <li><strong>A slow computer looks less often.</strong> Analysis keeps up with the video by checking fewer frames, so more can be missed.</li>
        </ul>

        <h2>Why South Africa</h2>
        <p>Most potholes are only known about if somebody reports them. A camera on a vehicle sees the whole route.</p>
        <dl className="facts">
          {shown.map((f) => <div key={f.id}><dt>{f.big}</dt><dd>{f.text}<a href={f.url} target="_blank" rel="noopener noreferrer">{f.source}, {f.date}</a></dd></div>)}
        </dl>

        <h2>Privacy</h2>
        <p>People and vehicles are blurred in every image RoadScope saves. The <a href="/privacy">privacy notice</a> has the details.</p>

        <h2>Built with</h2>
        <p>The quick model is a YOLO26 network trained by <a href="https://github.com/sushant758/Pothole-Detection-Project" target="_blank" rel="noopener noreferrer">sushant758</a> (AGPL-3.0). Ours is based on RF-DETR by Roboflow (Apache-2.0). Full credits are in the <a href="/terms">terms</a>.</p>
      </div>
    </section>
  );
}
