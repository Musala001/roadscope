// Point-cloud work, off the page's own thread. Python and its packages come from this site (public/py) and are kept by the browser.
import { install, match, PACKAGES, scan } from "./scan.ts";
/* eslint-disable @typescript-eslint/no-explicit-any */
const at = `${self.location.origin}/py/`;
let ready: Promise<{ py: any; code: any }> | null = null;
const start = () => (ready ??= (async () => {
  const [{ loadPyodide }, files] = await Promise.all([import(/* webpackIgnore: true */ `${at}pyodide.mjs` as string), fetch(`${at}lidar.json`).then((r) => { if (!r.ok) throw new Error(); return r.json(); })]);
  const py = await loadPyodide({ indexURL: at });
  await py.loadPackage([...PACKAGES, `${at}laspy-2.7.0-py3-none-any.whl`], { messageCallback: () => {} });
  return { py, code: install(py, files) };
})().catch((e) => { console.error(e); throw new Error("The point cloud engine could not be downloaded. Check your connection and try again."); }));
async function laz() {
  (0, eval)(await (await fetch(`${at}laz-perf.js`)).text());
  return (self as any).createLazPerf({ locateFile: (f: string) => at + f });
}
self.onmessage = async ({ data: { op, args } }) => {
  try {
    self.postMessage({ say: ["Loading the point cloud engine", 0.02] });
    const { py, code } = await start();
    const value = op === "scan" ? await scan(code, { py, laz }, args.blob, args.epsg, { say: (...v) => self.postMessage({ say: v }), tile: (name, data) => self.postMessage({ tile: name, data }, { transfer: [data] }) })
      : match(code, args.holes, args.scan);
    self.postMessage({ value });
  } catch (e) {
    const m = String((e as Error).message || e), memory = /memory|allocation|out of bounds/i.test(m);
    self.postMessage({ error: memory ? "This scan is too large for this device's memory. Cut it into shorter pieces, or use a computer." : m.includes("Traceback") ? (console.error(m), "The scan could not be measured. It may be damaged or use an unusual layout.") : m });
  }
};
