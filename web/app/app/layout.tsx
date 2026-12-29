import { AppShell } from "@/components/AppShell";
import { NotConnected } from "@/components/NotConnected";

export const metadata = { robots: { index: false } };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  if (process.env.NEXT_PUBLIC_SITE_ONLY) return <NotConnected />;
  return <AppShell>{children}</AppShell>;
}
