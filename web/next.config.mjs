/** @type {import('next').NextConfig} */
const API = process.env.ROADSCOPE_API_URL || "http://127.0.0.1:8000";
// On Vercel without a processing server, only the public website works. The app area then says so.
const SITE_ONLY = Boolean(process.env.VERCEL) && !process.env.ROADSCOPE_API_URL;
const nextConfig = {
  env: { NEXT_PUBLIC_SITE_ONLY: SITE_ONLY || process.env.SITE_ONLY === "1" ? "1" : "" },
  poweredByHeader: false,
  reactStrictMode: true,
  async rewrites() {
    if (SITE_ONLY) return [];
    return [{ source: "/api/:path*", destination: `${API}/api/:path*` }];
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
      ],
    }];
  },
};
export default nextConfig;
