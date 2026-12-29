import { Suspense } from "react";
import { Surveys } from "@/components/Surveys";

export const metadata = { title: "Surveys" };
export default function Page() {
  return <Suspense><Surveys /></Suspense>;
}
