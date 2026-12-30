import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "RoadScope · Road inspection from video", template: "%s · RoadScope" },
  description: "RoadScope finds potholes in ordinary road video while it plays.",
  openGraph: {
    title: "RoadScope · Road inspection from video",
    description: "Find potholes in ordinary road video and review them in one list.",
    type: "website",
  },
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = { themeColor: "#000000", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-ZA">
      <body>{children}</body>
    </html>
  );
}
