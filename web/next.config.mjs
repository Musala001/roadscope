/** @type {import('next').NextConfig} */
const API = process.env.ROADSCOPE_API_URL || "http://127.0.0.1:8000";
// On Vercel without a processing server, the app runs in the visitor's browser and uses the small model functions in app/api.
const SITE_ONLY = process.env.SITE_ONLY === "1" || (Boolean(process.env.VERCEL) && !process.env.ROADSCOPE_API_URL);
const nextConfig = {
  env: { NEXT_PUBLIC_SITE_ONLY: SITE_ONLY ? "1" : "" },
  poweredByHeader: false,
  serverExternalPackages: ["onnxruntime-node", "sharp"],
  // each model goes only into the function that uses it, and only on Vercel (the size limit is per function)
  outputFileTracingIncludes: SITE_ONLY ? Object.fromEntries([["detect", "detect"], ["private-regions", "private"]]
    .map(([r, m]) => [`/api/${r}`, [`./models/${m}/**`, "./node_modules/onnxruntime-node/bin/napi-v6/linux/x64/**"]])) : {},
  outputFileTracingExcludes: { "*": ["./node_modules/onnxruntime-node/bin/napi-v6/{darwin,win32}/**", "./node_modules/onnxruntime-node/bin/napi-v6/linux/arm64/**", "./models-parts/**"] },
  reactStrictMode: true,
  async rewrites() {
    if (SITE_ONLY) return [];
    return { beforeFiles: [{ source: "/api/:path*", destination: `${API}/api/:path*` }] };
  },
  async redirects() { return [{ source: "/why-south-africa", destination: "/about", permanent: false }]; },
  async headers() {
    // the models and their engine are large and change rarely: a returning visitor should not wait for them again
    const keep = [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=2592000" }];
    return [...["/live/:path*", "/ort/:path*", "/opencv.js", "/pdf-fonts/:path*"].map((source) => ({ source, headers: keep })),
      // the Python packages carry their version in their name; our own code beside them does not, so it is always checked
      ...["/py/:file(.*\\.(?:whl|zip|wasm)|pyodide.*|laz-perf.js)"].map((source) => ({ source, headers: keep })), {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        // lets the detector use every processor core where there is no usable graphics chip
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
      ],
    }];
  },
};
export default nextConfig;
