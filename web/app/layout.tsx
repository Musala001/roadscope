import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "RoadScope · Road inspection from video", template: "%s · RoadScope" },
  description: "RoadScope finds potholes in ordinary road video, places them on a map when location data is available, and gives your team one list to review and act on.",
  openGraph: {
    title: "RoadScope · Road inspection from video",
    description: "Find potholes in ordinary road video and review them in one list.",
    type: "website",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "RoadScope" }],
  },
  twitter: { card: "summary_large_image" },
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = { themeColor: "#0c1019", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-ZA">
      <body>{children}</body>
    </html>
  );
}
