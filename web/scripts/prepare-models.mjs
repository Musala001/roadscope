// Puts the model files where the Vercel functions can load them (web/models). Runs before the build on Vercel.
//   node scripts/prepare-models.mjs           put every file in place and check it
//   node scripts/prepare-models.mjs --split   on the owner's computer: cut the models into parts small enough to upload
import { createHash } from "node:crypto";
import { cpSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const cache = join(web, "..", "models", "cache");
const parts = join(web, "models-parts");
// Our own files are not published anywhere else, so they travel in parts small enough to upload.
const FILES = [
  { to: "models/detect/model.onnx", local: "roadscope-rfdetr-small/model.onnx", parts: "own" },
  { to: "models/private/model.onnx", local: "privacy-rfdetr-nano-coco/model.onnx", parts: "private" },
  // the two small networks run in the visitor's browser, each cut for wide and for upright video
  ...["pothole-576x320", "pothole-320x576", "private-640x384", "private-384x640"].map((n) => ({ to: `public/live/${n}.onnx`, local: `live/${n}.onnx`, parts: `live-${n}` })),
];
const LIST = join(parts, "checksums.json");
// Point clouds: the same Python as on the owner's computer, run by Pyodide in the visitor's browser. Fetched only when a scan is added.
const PYODIDE = "0.27.7", PY = ["severity.py", "lidar/surface.py", "lidar/core.py", "lidar/browser.py"], WHEELS = ["scipy", "opencv-python", "pyproj"];
const LASPY = { url: "https://files.pythonhosted.org/packages/ed/fb/ae27ebca327117e35cc717a3a87afdcbbf10d5aac52e405d16ebe777357e/laspy-2.7.0-py3-none-any.whl", sha256: "15f5344c62a1023461996bdf5d1ba5fdd813e96694a524fee712931134f3792f" };
function lidarCode() { // roadscope/ is not uploaded to Vercel, so its few files travel with the model parts
  if (!existsSync(join(web, "../roadscope/lidar/core.py"))) return;
  mkdirSync(parts, { recursive: true });
  writeFileSync(join(parts, "lidar.json"), JSON.stringify(Object.fromEntries(PY.map((f) => [`roadscope/${f}`, readFileSync(join(web, "../roadscope", f), "utf8")]))));
}
async function lidar() {
  const out = join(web, "public/py"), keep = join(cache, "py"), mod = (p) => join(web, "node_modules", p);
  mkdirSync(out, { recursive: true });
  for (const f of ["pyodide.mjs", "pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]) cpSync(mod(`pyodide/${f}`), join(out, f));
  for (const f of ["laz-perf.js", "laz-perf.wasm"]) cpSync(mod(`laz-perf/lib/worker/${f}`), join(out, f));
  cpSync(join(parts, "lidar.json"), join(out, "lidar.json"));
  cpSync(mod("pdfjs-dist/standard_fonts"), join(web, "public/pdf-fonts"), { recursive: true });
  const { packages } = JSON.parse(readFileSync(mod("pyodide/pyodide-lock.json"))), need = new Set(), add = (n) => { if (!need.has(n)) { need.add(n); packages[n].depends.forEach(add); } };
  WHEELS.forEach(add);
  const files = [...need].map((n) => ({ url: `https://cdn.jsdelivr.net/pyodide/v${PYODIDE}/full/${packages[n].file_name}`, sha256: packages[n].sha256 })).concat(LASPY);
  await Promise.all(files.map(async ({ url, sha256 }) => {
    const name = url.split("/").pop(), to = join(out, name), kept = join(keep, name), good = async (f) => existsSync(f) && (await sha(f)) === sha256;
    if (await good(to)) return;
    if (await good(kept)) return cpSync(kept, to);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${name}: download failed (${r.status})`);
    writeFileSync(to, Buffer.from(await r.arrayBuffer()));
    if (!(await good(to))) throw new Error(`${name} does not match its published checksum`);
  }));
  // Cut into 1 MB pieces, named by their content: on a poor connection a drop then costs one piece, not a whole file.
  const bits = join(out, "p"), list = {}, n = 1 << 20;
  rmSync(bits, { recursive: true, force: true }); mkdirSync(bits);
  for (const name of ["pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json", "lidar.json", "laz-perf.js", "laz-perf.wasm", ...files.map((f) => f.url.split("/").pop())]) {
    const raw = readFileSync(join(out, name)), gz = /\.(js|json|wasm)$/.test(name), b = gz ? gzipSync(raw, { level: 9 }) : raw;
    list[name] = { gz, size: b.length, parts: [] };
    for (let i = 0; i < b.length; i += n) { const x = b.subarray(i, i + n), id = `${createHash("sha256").update(x).digest("hex").slice(0, 20)}.bin`; writeFileSync(join(bits, id), x); list[name].parts.push([id, x.length]); }
    unlinkSync(join(out, name)); if (name.endsWith(".whl") || name.startsWith("openblas")) { mkdirSync(keep, { recursive: true }); if (!existsSync(join(keep, name))) writeFileSync(join(keep, name), raw); }
  }
  writeFileSync(join(out, "files.json"), JSON.stringify(list));
  console.log("point cloud engine ready:", files.length, "packages");
}
const sha = async (f) => { const h = createHash("sha256"); await pipeline(createReadStream(f), h); return h.digest("hex"); };

lidarCode();
if (process.argv.includes("--code")) process.exit(0);
if (process.argv.includes("--split")) {
  mkdirSync(parts, { recursive: true });
  for (const f of readdirSync(parts)) if (/\.part$|^checksums\.json$/.test(f)) unlinkSync(join(parts, f));
  const sums = {}, n = 4 * 1024 * 1024;
  for (const f of FILES) {
    const b = readFileSync(join(cache, f.local));
    sums[f.parts] = createHash("sha256").update(b).digest("hex");
    for (let i = 0; i * n < b.length; i++) writeFileSync(join(parts, `${f.parts}.${String(i).padStart(3, "0")}.part`), b.subarray(i * n, (i + 1) * n));
  }
  writeFileSync(LIST, JSON.stringify(sums, null, 1));
  console.log(`parts written: ${readdirSync(parts).length - 1} for ${FILES.length} models`);
} else {
  mkdirSync(join(web, "public/ort"), { recursive: true });
  cpSync(join(web, "node_modules/@techstark/opencv-js/dist/opencv.js"), join(web, "public/opencv.js"));
  for (const n of ["ort.webgpu.min.mjs", "ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"]) cpSync(join(web, "node_modules/onnxruntime-web/dist", n), join(web, "public/ort", n));
  if (!existsSync(LIST)) throw new Error('web/models-parts is missing. Run "node scripts/prepare-models.mjs --split" on the computer that has the models.');
  const sums = JSON.parse(readFileSync(LIST));
  for (const f of FILES) {
    const out = join(web, f.to);
    mkdirSync(dirname(out), { recursive: true });
    if (!existsSync(out) || (await sha(out)) !== sums[f.parts]) {
      writeFileSync(out, Buffer.concat(readdirSync(parts).filter((x) => x.startsWith(`${f.parts}.`)).sort().map((x) => readFileSync(join(parts, x)))));
      if ((await sha(out)) !== sums[f.parts]) throw new Error(`${f.to} does not match its recorded checksum`);
    }
    console.log("model ready:", f.to);
  }
  await lidar();
}
