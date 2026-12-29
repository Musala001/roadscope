export const metadata = { title: "About", description: "What RoadScope is building, how we work, and what we can and cannot measure." };

export default function About() {
  return (
    <section style={{ borderBottom: 0 }}>
      <div className="prose">
        <div className="eyebrow">About</div>
        <h1 className="s-h2" style={{ fontSize: 38, marginTop: 14 }}>Evidence for road teams, from ordinary video.</h1>

        <h2>What we are building and why</h2>
        <p>RoadScope turns road video into a pothole survey. You record a drive with a forward-facing camera and upload it. RoadScope finds the potholes, follows each one across the frames so it is counted once, and shows it on the frame where it is clearest. A person then confirms or dismisses each detection, and the result becomes a report.</p>
        <p>We are starting with South African roads, because the network is large, reporting depends heavily on the public, and repairs get more expensive the longer damage waits.</p>

        <h2>How we work</h2>
        <ul>
          <li><strong>Real data only.</strong> Every number, outline and pin comes from an uploaded video, a track, a scan, or something a user typed. Nothing is simulated, and a failed run never shows as “0 potholes”.</li>
          <li><strong>A person makes the final decision.</strong> Detections are suggestions until someone reviews them. Dismissed detections leave the totals and the reports.</li>
          <li><strong>Every measurement shows where it came from.</strong> If something was not measured, it shows “—”.</li>
        </ul>

        <h2>What we cannot do yet</h2>
        <ul>
          <li><strong>No depth or volume from video.</strong> A single camera cannot measure depth reliably, so depth, volume and the depth profile need a LiDAR scan.</li>
          <li><strong>No size from video yet.</strong> Length, width and area from video need a calibrated camera, and we will only show them once we have measured how accurate they are.</li>
          <li><strong>Results depend on the footage.</strong> Light, rain, glare, speed, camera angle and image quality all affect what the model finds. It can miss potholes, and it can mistake patches, shadows, manholes or wet road for potholes.</li>
          <li><strong>The current model is a preview.</strong> RoadScope currently uses a publicly available model trained on international road images. We have not yet evaluated it on a South African test set, so we do not publish accuracy figures for it.</li>
        </ul>

        <h2>Privacy</h2>
        <p>Road video shows people and vehicles. RoadScope blurs every person and vehicle it detects, which covers faces and number plates, in every image it stores or shows, including report images. Original videos are stored encrypted, are never shown to anyone, and are deleted after 30 days by default, or straight after processing if you choose. Details are in the <a href="/privacy">privacy notice</a>.</p>
      </div>
    </section>
  );
}
