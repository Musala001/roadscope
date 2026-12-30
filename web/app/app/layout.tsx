import type { Viewport } from "next";
import { AppShell } from "@/components/AppShell";
import "./app.css";

export const metadata = { robots: { index: false } };

export const viewport: Viewport = { themeColor: "#15191c", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <div className="app"><AppShell>{children}</AppShell></div>;
}
