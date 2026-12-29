import { Suspense } from "react";
import { Inspection } from "@/components/Inspection";

export const metadata = { title: "Inspections" };
export default function Page() {
  return <Suspense><Inspection /></Suspense>;
}
