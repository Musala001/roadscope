import { ReportView } from "@/components/ReportView";
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <ReportView id={(await params).id} />; }
