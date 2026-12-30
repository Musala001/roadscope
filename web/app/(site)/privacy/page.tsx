import { TriangleAlert } from "lucide-react";

export const metadata = { title: "Privacy notice (draft)", robots: { index: false } };

export default function Privacy() {
  return (
    <section className="read">
      <h1>Privacy notice</h1>
        <div className="draft-flag"><TriangleAlert size={14} />Draft for legal review before launch. Not yet a final notice under POPIA.</div>
      <div className="prose">

        <h2>Who is responsible</h2>
        <p>The responsible party’s registered name and contact details will be added here before launch. Until then, this website is a preview.</p>

        <h2>Where your surveys are kept</h2>
        <p>On this website, your surveys stay in your own browser, on your own device: the video, the frames, the detections, your reviews and your reports. There are no accounts and we keep no copy, so we cannot see, recover or delete them for you. Deleting a survey, or clearing this site’s data in your browser, removes them.</p>
        <p>Your browser finds the potholes itself. Beside that, it sends single frames of the video to RoadScope’s own model, which runs on Vercel’s servers and may be outside South Africa, and small copies of the saved frames for a second check for people and vehicles. <strong>These frames are sent before blurring</strong>, over an encrypted connection. Each one is analysed in memory and then discarded: RoadScope does not store it, log it or use it for training. The whole video, its sound, your location track and your LiDAR scans are never sent.</p>

        <h2>What we process</h2>
        <ul>
          <li><strong>Frames from road videos you add.</strong> They can show people, vehicles and number plates, which can be personal information under the Protection of Personal Information Act (POPIA).</li>
          <li><strong>Location tracks</strong> (GPX, CSV or subtitle files) you add to a survey. They are read in your browser.</li>
          <li><strong>LiDAR scans</strong> (LAS or LAZ files) you add to a survey. They are read and measured in your browser and stay there.</li>
          <li><strong>Survey details and review decisions</strong> you enter, with the date and time of each review. They stay in your browser.</li>
          <li><strong>Technical request data.</strong> Like any web host, Vercel handles your IP address and browser type to deliver the site. RoadScope sets no tracking or advertising cookies.</li>
        </ul>

        <h2>How faces and number plates are protected</h2>
        <p>Every image RoadScope saves, including report images, is blurred first, then checked again by a larger model. While a video is being analysed, the picture on your own screen is blurred too, but the blur can lag behind something that moves quickly. RoadScope detects people and vehicles with an automated model and blurs each one completely, which covers faces and number plates. Automated detection can miss very small or partly hidden people or vehicles; if you see one that is not blurred, mark that detection “Not a pothole” or delete the survey before you share a report.</p>

        <h2>Original videos</h2>
        <ul>
          <li>The original video is kept in your browser’s storage on your device. RoadScope does not add its own encryption to it, so anyone who can use your device and browser profile could reach it.</li>
          <li>By default it is deleted <strong>30 days</strong> after you add it, the next time you open RoadScope. For each survey you can choose to delete it straight after processing, or to keep it until you delete the survey.</li>
          <li>While the original exists, unblurred copies of the frames where the model saw something are kept beside it, so that potholes can be re-counted at a different sensitivity. They are deleted with the original.</li>
          <li>Once the original is deleted, no new detections can be made from it. The blurred frames, detections and reviews remain until you delete the survey.</li>
        </ul>

        <h2>Who we share with</h2>
        <p>We do not sell your data. Vercel hosts this website and runs our server models. If the Google Maps view is switched on, it loads map imagery from Google; only map positions are sent to Google, never video or frames.</p>

        <h2>Your rights</h2>
        <p>Under POPIA you may ask what personal information we hold about you, ask us to correct or delete it, and object to its processing. You may also complain to the Information Regulator of South Africa.</p>
      </div>
    </section>
  );
}
