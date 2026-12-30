// Point-cloud work, off the page's own thread. Python and its packages come from this site (public/py) and are kept by the browser.
import { install, match, PACKAGES, scan } from "./scan.ts";
/* eslint-disable @typescript-eslint/no-explicit-any */
const at = `${self.location.origin}/py/`;
let ready: Promise<{ py: any; code: any }> | null = null;
const real = self.fetch.bind(self), kept = new Map<string, ArrayBuffer>(), pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Everything Python needs, fetched before it starts: tried again when the connection drops, and never started with a part missing. */
async function download() {
  const sizes: Record<string, number> = await (await real(`${at}files.json`)).json(), total = Object.values(sizes).reduce((a, b) => a + b, 0), got = new Map<string, number>();
  const say = () => { const n = [...got.values()].reduce((a, b) => a + b, 0); self.postMessage({ say: [`Loading the measuring engine, ${Math.round(n / 1e6)} of ${Math.round(total / 1e6)} MB`, 0.05 * (n / total)] }); };
  const one = async (name: string) => {
    for (let go = 0; ; go++) {
      try {
        const r = await real(at + name), b = new Uint8Array(sizes[name]), from = r.body!.getReader();
        if (!r.ok) throw new Error(`${name}: ${r.status}`);
        let n = 0, told = 0;
        for (let late: ReturnType<typeof setTimeout> | undefined; ;) {
          const x = await Promise.race([from.read(), new Promise<never>((_, no) => { late = setTimeout(() => no(new Error("stalled")), 25000); })]).finally(() => clearTimeout(late));
          if (x.done) break;
          b.set(x.value, n); n += x.value.length; got.set(name, n);
          if (n - told > 5e5) { told = n; say(); }
        }
        if (n !== sizes[name]) throw new Error(`${name} arrived incomplete`);
        kept.set(at + name, b.buffer);
        return;
      } catch (e) { got.set(name, 0); if (go === 4) throw e; await pause(1500 * (go + 1)); }
    }
  };
  const names = Object.keys(sizes), lane = async () => { for (let n; (n = names.shift()); ) await one(n); };
  await Promise.all([lane(), lane(), lane()]);
  self.fetch = (async (u: RequestInfo | URL, o?: RequestInit) => { const url = typeof u === "string" ? u : u instanceof URL ? u.href : u.url, b = kept.get(url);
    return b ? new Response(b, { headers: { "content-type": url.endsWith(".wasm") ? "application/wasm" : "application/octet-stream" } }) : real(u, o); }) as typeof fetch;
}
const start = () => (ready ??= (async () => {
  await download();
  const [{ loadPyodide }, files] = await Promise.all([import(/* webpackIgnore: true */ `${at}pyodide.mjs` as string), fetch(`${at}lidar.json`).then((r) => { if (!r.ok) throw new Error(); return r.json(); })]);
  const py = await loadPyodide({ indexURL: at });
  await py.loadPackage([...PACKAGES, `${at}laspy-2.7.0-py3-none-any.whl`], { messageCallback: () => {} });
  const missing = ["numpy", "scipy", "opencv-python", "pyproj", "laspy"].filter((n) => !(n in py.loadedPackages));
  if (missing.length) throw new Error(`not loaded: ${missing}`);
  kept.clear();
  return { py, code: install(py, files) };
})().catch((e) => { console.error(e); throw new Error("The point cloud engine could not be downloaded. Check your connection and try again."); }));
async function laz() {
  (0, eval)(await (await fetch(`${at}laz-perf.js`)).text());
  return (self as any).createLazPerf({ locateFile: (f: string) => at + f });
}
self.onmessage = async ({ data: { op, args } }) => {
  try {
    self.postMessage({ say: ["Loading the measuring engine", 0] });
    const { py, code } = await start();
    const value = op === "scan" ? await scan(code, { py, laz }, args.blob, args.epsg, { say: (...v) => self.postMessage({ say: v }), tile: (name, data) => self.postMessage({ tile: name, data }, { transfer: [data] }) })
      : match(code, args.holes, args.scan);
    self.postMessage({ value });
  } catch (e) {
    const m = String((e as Error).message || e), memory = /memory|allocation|out of bounds/i.test(m);
    self.postMessage({ error: memory ? "This scan is too large for this device's memory. Cut it into shorter pieces, or use a computer." : m.includes("Traceback") ? (console.error(m), "The scan could not be measured. It may be damaged or use an unusual layout.") : m });
  }
};
