// Reads a LAS or LAZ scan and measures it with RoadScope's own Python (roadscope/lidar), running inside this browser.
// Used by lidar.worker.ts and, in Node, by the tests.
/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Candidate { id: string; x: number; y: number; measure: { outline: [number, number][]; section: { a: number[]; b: number[] }; surface: number[]; max_depth_mm: number; volume_l: number; [k: string]: unknown };
  linked: { measurement: any; severity: any; severity_basis: string } }
export interface Scanned { las_version: string; point_count: number; crs: string; epsg: number | null; wkt: string; origin: [number, number, number]; bounds: number[]; density_per_m2: number; noise_mm: number | null;
  candidates: Candidate[]; rest: { x: number; y: number; surface: number[] } | null }
export type ScanAnswer = Scanned | { needs_crs: true; las_version: string; point_count: number };
export interface Tools { py: any; laz(): Promise<any> }
export interface Hear { say(stage: string, part: number): void; tile(name: string, data: ArrayBuffer): Promise<void> | void }

export const MAX_POINTS = 30_000_000, PACKAGES = ["scipy", "opencv-python", "pyproj"];
const AT_ONCE = 400_000;

/** Put RoadScope's Python files where Python can import them. */
export function install(py: any, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const dir = `/app/${name.slice(0, name.lastIndexOf("/"))}`;
    py.FS.mkdirTree(dir); py.FS.writeFile(`/app/${name}`, text);
  }
  for (const d of ["/app/roadscope", "/app/roadscope/lidar"]) py.FS.writeFile(`${d}/__init__.py`, "");
  py.runPython("import sys; sys.path.insert(0, '/app')");
  return py.pyimport("roadscope.lidar.browser");
}

async function* records(blob: Blob, size: number, count: number, from: number, packed: boolean, tools: Tools): AsyncGenerator<Uint8Array> {
  if (!packed) {
    for (let i = 0; i < count; i += AT_ONCE) {
      const b = new Uint8Array(await blob.slice(from + i * size, from + Math.min(count, i + AT_ONCE) * size).arrayBuffer());
      if (b.length < Math.min(AT_ONCE, count - i) * size) throw new Error("This file ends before all its points: the copy may be incomplete.");
      yield b;
    }
    return;
  }
  const L = await tools.laz(), at = L._malloc(blob.size);
  if (!at) throw new Error("This scan is too large for this device's memory. Cut it into shorter pieces, or use a computer.");
  for (let i = 0; i < blob.size; i += 1 << 24) L.HEAPU8.set(new Uint8Array(await blob.slice(i, i + (1 << 24)).arrayBuffer()), at + i);
  const z = new L.LASZip(), out = L._malloc(size * AT_ONCE);
  try {
    z.open(at, blob.size);
    if (z.getPointLength() !== size) throw new Error("This LAZ file uses a point format RoadScope can't unpack. Save it as LAS and try again.");
    for (let i = 0; i < count; i += AT_ONCE) {
      const n = Math.min(AT_ONCE, count - i);
      for (let k = 0; k < n; k++) z.getPoint(out + k * size);
      yield L.HEAPU8.slice(out, out + n * size);
    }
  } catch (e) { throw e instanceof Error ? e : new Error("This LAZ file could not be unpacked. It may be damaged; saving it as LAS can help."); } finally { z.delete(); L._free(out); L._free(at); }
}

export async function scan(code: any, tools: Tools, blob: Blob, epsg: number | null, hear: Hear): Promise<ScanAnswer> {
  const first = new DataView(await blob.slice(0, 375).arrayBuffer());
  if (first.byteLength < 227 || first.getUint32(0) !== 0x4c415346) throw new Error("This is not a LAS or LAZ file."); // "LASF"
  const from = first.getUint32(96, true), packed = (first.getUint8(104) & 0xc0) !== 0;
  const { error, size, ...head } = JSON.parse(code.start(new Uint8Array(await blob.slice(0, from).arrayBuffer()), epsg ?? undefined));
  if (error) throw new Error(error);
  if (head.point_count > MAX_POINTS) throw new Error(`This scan has ${Math.round(head.point_count / 1e6)} million points; up to ${MAX_POINTS / 1e6} million work in a browser. Cut out the stretch of road you need.`);
  if (!head.point_count) throw new Error("This scan has no points.");
  if (head.needs_crs) return head;
  let done = 0;
  hear.say("Reading the scan", 0.06);
  for await (const b of records(blob, size, head.point_count, from, packed, tools)) { code.add(b); done += b.length / size; hear.say("Reading the scan", 0.05 + 0.4 * (done / head.point_count)); }
  const span: Record<string, [number, number]> = { Checking: [0.45, 0], Finding: [0.5, 0.3], Measuring: [0.8, 0.12] };
  const { tiles, ...found } = JSON.parse(code.measure((stage: string, part: number) => { const [a, w] = span[stage.split(" ")[0]] || [0.5, 0]; hear.say(stage, a + w * part); }));
  for (const [i, name] of (tiles as string[]).entries()) {
    const p = code.tile(name), u: Uint8Array = p.toJs(); p.destroy();
    await hear.tile(name, u.slice().buffer as ArrayBuffer);
    hear.say("Saving the scan", 0.92 + 0.06 * ((i + 1) / tiles.length));
  }
  return { ...head, ...found };
}

export interface Matched { updates: Record<string, { measurement: any; severity: any; severity_basis: string }>; alignment: Record<string, unknown> & { aligned: boolean } }
export const match = (code: any, holes: unknown[], s: Pick<Scanned, "wkt" | "candidates" | "density_per_m2" | "noise_mm">): Matched =>
  JSON.parse(code.match(JSON.stringify(holes), s.wkt, JSON.stringify(s.candidates), s.density_per_m2, s.noise_mm ?? undefined));
