import { SiteFooter, SiteHeader } from "@/components/Site";

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <a href="#main" className="sr-only">Skip to content</a>
      <SiteHeader />
      <main id="main" className="site">{children}</main>
      <SiteFooter />
    </>
  );
}
