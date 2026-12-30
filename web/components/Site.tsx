"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export function SiteHeader() {
  const path = usePathname();
  return (
    <header className="topline">
      <Link href="/" className="wordmark">RoadScope</Link>
      <nav aria-label="Main">
        <Link href="/about" aria-current={path === "/about" ? "page" : undefined}>About</Link>
        <Link href="/app/surveys">My surveys</Link>
      </nav>
    </header>
  );
}

export function SiteFooter() {
  return usePathname() === "/" ? null : (
    <footer className="foot"><Link href="/about">About</Link><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link><a href="https://github.com/Musala001/roadscope" target="_blank" rel="noopener noreferrer">Source</a></footer>
  );
}
