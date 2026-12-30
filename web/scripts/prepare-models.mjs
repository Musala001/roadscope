// Puts the model files where the Vercel functions can load them (web/models). Runs before the build on Vercel.
//   node scripts/prepare-models.mjs           put every file in place and check it
//   node scripts/prepare-models.mjs --split   on the owner's computer: cut the models into parts small enough to upload
import { createHash } from "node:crypto";
import { cpSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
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
const sha = async (f) => { const h = createHash("sha256"); await pipeline(createReadStream(f), h); return h.digest("hex"); };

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
}
