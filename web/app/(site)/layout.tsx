import { SiteFooter, SiteHeader } from "@/components/Site";

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="web">
      <a href="#main" className="sr-only">Skip to content</a>
      <SiteHeader />
      <main id="main">{children}</main>
      <SiteFooter />
    </div>
  );
}
