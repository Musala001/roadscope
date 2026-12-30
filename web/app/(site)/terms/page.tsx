import { TriangleAlert } from "lucide-react";

export const metadata = { title: "Terms of use (draft)", robots: { index: false } };

export default function Terms() {
  return (
    <section className="read">
      <h1>Terms of use</h1>
        <div className="draft-flag"><TriangleAlert size={14} />Draft for legal review before launch.</div>
      <div className="prose">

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
        <p>RoadScope is provided as it is, without a guarantee that it will always be available. Surveys are stored only in your browser and are lost if you clear this site’s data or change device. Processing runs on a limited free allowance and may stop when it is used up. Keep your own copies of any reports you need.</p>

        <h2>Third-party components</h2>
        <p>RoadScope’s own code is open source under AGPL-3.0: <a href="https://github.com/Musala001/roadscope" target="_blank" rel="noopener noreferrer">get the source</a>.</p>
        <p>RoadScope uses open-source models and software under their own licences, including YOLO26 by Ultralytics (AGPL-3.0), the YOLO26 pothole model from <a href="https://github.com/sushant758/Pothole-Detection-Project">Pothole-Detection-Project</a> by sushant758 (AGPL-3.0), RF-DETR by Roboflow (Apache-2.0), OpenCV (Apache-2.0), ONNX Runtime (MIT), Pyodide (MPL-2.0), laz-perf (Apache-2.0), laspy (BSD), PROJ (MIT) and pdf.js (Apache-2.0). Maps are provided by Google under Google’s terms.</p>
      </div>
    </section>
  );
}
