// Point-cloud work, off the page's own thread. Python and its packages come from this site (public/py) and are kept by the browser.
import { install, match, PACKAGES, scan } from "./scan.ts";
/* eslint-disable @typescript-eslint/no-explicit-any */
const at = `${self.location.origin}/py/`;
let ready: Promise<{ py: any; code: any }> | null = null;
const real = self.fetch.bind(self), kept = new Map<string, ArrayBuffer>(), pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function list() { for (let go = 0; ; go++) try { const r = await real(`${at}files.json`, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`files: ${r.status}`); return r.json(); } catch (e) { if (go === 6) throw e; await pause(1000 * (go + 1)); } }
const text = (name: string) => new TextDecoder().decode(kept.get(at + name));
/** Everything Python needs, in 1 MB pieces that are saved on the device as they arrive. A dropped connection costs one piece, and a later try carries on. */
async function download() {
  const files: Record<string, { gz: boolean; size: number; parts: [string, number][] }> = await list(), pieces = Object.values(files).flatMap((f) => f.parts), total = pieces.reduce((a, p) => a + p[1], 0);
  const store = await caches.open("roadscope-measuring").catch(() => null), have = new Map<string, ArrayBuffer>(), wanted = new Set(pieces.map((p) => `${at}p/${p[0]}`));
  for (const k of (await store?.keys()) || []) if (!wanted.has(k.url)) await store!.delete(k); // an earlier version
  let done = 0;
  const say = () => self.postMessage({ say: [`Loading the measuring engine, ${Math.round(done / 1e6)} of ${Math.round(total / 1e6)} MB`, 0.05 * (done / total)] });
  const one = async ([id, size]: [string, number]) => {
    const url = `${at}p/${id}`;
    for (let go = 0; ; go++) {
      try {
        const old = await store?.match(url), r = old || (await real(url, { signal: AbortSignal.timeout(20000 + 15000 * go) })), b = await r.arrayBuffer();
        if (b.byteLength !== size) { await store?.delete(url); throw new Error(`${id}: ${r.status}, ${b.byteLength} of ${size}`); }
        if (!old) await store?.put(url, new Response(b.slice(0))).catch(() => {}); // no room: it still works this time
        have.set(id, b); done += size; say();
        return;
      } catch (e) { if (go === 9) throw e; await pause(Math.min(8000, 800 * 2 ** go)); }
    }
  };
  say();
  const todo = [...pieces], lane = async () => { for (let p; (p = todo.shift()); ) await one(p); };
  await Promise.all([lane(), lane(), lane(), lane()]);
  for (const [name, f] of Object.entries(files)) {
    const blob = new Blob(f.parts.map(([id]) => have.get(id)!));
    kept.set(at + name, await (f.gz ? new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))) : blob).arrayBuffer());
  }
  self.fetch = (async (u: RequestInfo | URL, o?: RequestInit) => { const url = typeof u === "string" ? u : u instanceof URL ? u.href : u.url, b = kept.get(url);
    return b ? new Response(b, { headers: { "content-type": url.endsWith(".wasm") ? "application/wasm" : "application/octet-stream" } }) : real(u, o); }) as typeof fetch;
}
const start = () => (ready ??= (async () => {
  await download();
  const { loadPyodide } = await import(/* webpackIgnore: true */ `${at}pyodide.mjs` as string);
  (0, eval)(text("pyodide.asm.js")); // Pyodide would import this one by address, past our copy
  const py = await loadPyodide({ indexURL: at });
  await py.loadPackage([...PACKAGES, `${at}laspy-2.7.0-py3-none-any.whl`], { messageCallback: () => {} });
  const missing = ["numpy", "scipy", "opencv-python", "pyproj", "laspy"].filter((n) => !(n in py.loadedPackages));
  if (missing.length) throw new Error(`not loaded: ${missing}`);
  const code = install(py, JSON.parse(text("lidar.json")));
  for (const k of kept.keys()) if (!k.includes("laz-perf")) kept.delete(k); // memory for the scan
  return { py, code };
})().catch((e) => { console.error(e); throw new Error("The point cloud engine could not be downloaded. Check your connection and try again."); }));
async function laz() {
  (0, eval)(text("laz-perf.js"));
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
