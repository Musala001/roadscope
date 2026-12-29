import { TriangleAlert } from "lucide-react";

export const metadata = { title: "Privacy notice (draft)", robots: { index: false } };

export default function Privacy() {
  return (
    <section style={{ borderBottom: 0 }}>
      <div className="prose">
        <div className="eyebrow">Privacy</div>
        <h1 className="s-h2" style={{ fontSize: 34, marginTop: 14 }}>Privacy notice</h1>
        <div className="draft-flag"><TriangleAlert size={14} />Draft for legal review before launch. Not yet a final notice under POPIA.</div>

        <h2>Who is responsible</h2>
        <p>The responsible party’s registered name and contact details will be added here before launch. Until then, RoadScope runs on its operator’s own computer and is not offered to the public.</p>

        <h2>What we process</h2>
        <ul>
          <li><strong>Road videos you upload.</strong> They can show people, vehicles and number plates, which can be personal information under the Protection of Personal Information Act (POPIA).</li>
          <li><strong>Location tracks</strong> (GPX, CSV or subtitle files) you upload with a video.</li>
          <li><strong>Point clouds</strong> (LAS or LAZ files) you upload.</li>
          <li><strong>Survey details and review decisions</strong> you enter, with the date and time of each review.</li>
          <li><strong>A workspace cookie.</strong> There are no accounts. A random, HTTP-only cookie links your browser to your private workspace. It is not used for tracking or advertising.</li>
          <li><strong>Contact form messages</strong>: your name, email, organisation and message, used only to reply.</li>
        </ul>

        <h2>How faces and number plates are protected</h2>
        <p>Every image RoadScope stores or shows, including live previews, best frames, thumbnails and report images, is blurred first. RoadScope detects people and vehicles with an automated model and blurs each one completely, which covers faces and number plates. Automated detection can miss very small or partly hidden people or vehicles; if you see one that is not blurred, tell us and we will remove the image.</p>
        <p>No user and no report ever sees an unblurred frame.</p>

        <h2>Original videos</h2>
        <ul>
          <li>Original videos are stored encrypted (AES-256) and are never shown or downloadable.</li>
          <li>By default they are deleted automatically <strong>30 days</strong> after upload. For each survey you can choose to delete the original straight after processing, or to keep it until you delete the survey.</li>
          <li>While the original exists, RoadScope keeps encrypted copies of the frames where the model saw something, so that potholes can be re-counted at a different sensitivity. They are deleted with the original.</li>
          <li>Once the original is deleted, the survey cannot be reprocessed and no new detections can be made from it. The blurred frames, detections and reviews remain until you delete the survey.</li>
        </ul>

        <h2>Shared installations</h2>
        <p>When RoadScope is shared by link, each visitor’s workspace, including surveys, frames, reports and point clouds, is deleted automatically 7 days after the visitor’s first visit. Clearing cookies or changing device means losing access to the workspace; we cannot recover it, because there is no account.</p>

        <h2>Who we share with</h2>
        <p>We do not sell or share your data. Videos and frames are processed on RoadScope’s own server. The Google Maps view loads map imagery from Google; only map positions are sent to Google, never video or frames.</p>

        <h2>Your rights</h2>
        <p>Under POPIA you may ask what personal information we hold about you, ask us to correct or delete it, and object to its processing. You may also complain to the Information Regulator of South Africa.</p>
      </div>
    </section>
  );
}
