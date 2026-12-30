import { Road } from "@/components/Road";
import { Start } from "@/components/Start";

export const metadata = { title: { absolute: "RoadScope" } };

export default function Home() {
  return (
    <section className="land">
      <Road />
      <div className="land-copy">
        <h1>Potholes,<br />found.</h1>
        <Start />
      </div>
    </section>
  );
}
