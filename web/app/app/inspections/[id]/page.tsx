import { Suspense } from "react";
import { Inspection } from "@/components/Inspection";

export const metadata = { title: "Inspection" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Suspense><Inspection surveyId={id} /></Suspense>;
}
