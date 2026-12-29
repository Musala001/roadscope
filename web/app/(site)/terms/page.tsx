import { TriangleAlert } from "lucide-react";

export const metadata = { title: "Terms of use (draft)", robots: { index: false } };

export default function Terms() {
  return (
    <section style={{ borderBottom: 0 }}>
      <div className="prose">
        <div className="eyebrow">Terms</div>
        <h1 className="s-h2" style={{ fontSize: 34, marginTop: 14 }}>Terms of use</h1>
        <div className="draft-flag"><TriangleAlert size={14} />Draft for legal review before launch.</div>

        <h2>What RoadScope is</h2>
        <p>RoadScope is a tool that suggests where potholes may be in road video. Its detections are produced by automated models and can be wrong: it can miss potholes and can flag things that are not potholes. Every detection must be checked by a person before it is used for any decision.</p>

        <h2>No engineering advice</h2>
        <p>RoadScope does not assess structural condition, safety or repair needs. Reports are an aid to inspection, not an engineering assessment. Repair estimates are only as good as the measured volume and the unit rate you enter, and are not contractor quotes.</p>

        <h2>Your uploads</h2>
        <ul>
          <li>Only upload footage, tracks and scans you have the right to use, recorded lawfully. Do not fly or drive in ways that break traffic or aviation rules to collect data.</li>
          <li>You keep the rights to your uploads. You allow RoadScope to process them to provide the service.</li>
          <li>Do not upload footage whose main purpose is to identify people.</li>
        </ul>

        <h2>Availability and data</h2>
        <p>RoadScope is provided as it is, without a guarantee that it will always be available. On shared installations, workspaces are deleted after 7 days, and access is lost if cookies are cleared. Keep your own copies of any reports you need.</p>

        <h2>Third-party components</h2>
        <p>RoadScope uses open-source models and software under their own licences, including RF-DETR (Apache-2.0), SAM 2.1 (Apache-2.0), and Pothole RF-DETR Nano by Infra Intelligence (Apache-2.0), trained on images from the RDD2022 dataset (CC BY-SA 4.0) and the Hazels Space road damage dataset (CC BY 4.0). Maps are provided by Google under Google’s terms.</p>
      </div>
    </section>
  );
}
