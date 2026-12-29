// Visual comparison with the approved PNGs at 1440 px.
// TEST ONLY: the fixtures below reproduce the PNGs' sample values so layouts can be pixel-diffed. They are served by
// intercepting the browser's /api calls inside this script; they are not in the app, its API, its database or its build.
// Usage (app running on :3000): node tests/visual/visual.mjs <outdir>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { fixtureRoute as route } from "./fixtures.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] || path.join(here, "out");
fs.mkdirSync(out, { recursive: true });

// ---------- comparison ----------
function readPng(f) { return PNG.sync.read(fs.readFileSync(f)); }
function crop(png, w, h, dy = 0) {
  const o = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sy = y + dy, i = (y * w + x) * 4;
    if (sy < 0 || sy >= png.height || x >= png.width) { o.data[i + 3] = 255; continue; }
    png.data.copy(o.data, i, (sy * png.width + x) * 4, (sy * png.width + x) * 4 + 4);
  }
  return o;
}
function mask(png, rects) { for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * png.width + x) * 4; png.data[i] = 255; png.data[i + 1] = 0; png.data[i + 2] = 255; } }

async function compare(name, shot, baselineFile, rects, dyRange = [-16, 16]) {
  const W = 1440, H = 900;
  const a = readPng(shot);
  const base = readPng(path.join(here, "baseline", baselineFile));
  // The PNG captures are offset by a few pixels. Rank every offset with a cheap colour difference on a pixel grid,
  // then run the full comparison on the three best offsets only.
  const ranked = [];
  const free = (x, y) => !rects.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
  for (let dy = dyRange[0]; dy <= dyRange[1]; dy += 1) {
    let sum = 0, cnt = 0;
    for (let y = 0; y < H; y += 1) for (let x = y % 3; x < W; x += 3) {
      const by = y + dy;
      if (by < 0 || by >= base.height || y >= a.height || x >= base.width || !free(x, y)) continue;
      const i = (y * a.width + x) * 4, j = (by * base.width + x) * 4;
      sum += Math.min(60, Math.abs(a.data[i] - base.data[j]) + Math.abs(a.data[i + 1] - base.data[j + 1]) + Math.abs(a.data[i + 2] - base.data[j + 2])); cnt += 1;
    }
    ranked.push([sum / cnt, dy]);
  }
  ranked.sort((p, q) => p[0] - q[0]);
  let best = null;
  for (const [, dy] of ranked.slice(0, 3)) {
    const A = crop(a, W, H), B = crop(base, W, H, dy);
    mask(A, rects); mask(B, rects);
    const d = new PNG({ width: W, height: H });
    const n = pixelmatch(A.data, B.data, d.data, W, H, { threshold: 0.12, includeAA: false });
    if (!best || n < best.n) best = { n, dy, d, A, B };
  }
  fs.writeFileSync(path.join(out, `${name}-diff.png`), PNG.sync.write(best.d));
  const masked = rects.reduce((s, [x0, y0, x1, y1]) => s + (x1 - x0) * (y1 - y0), 0);
  const pct = (100 * best.n) / (W * H - masked);
  return { name, baseline: baselineFile, offset_px: best.dy, differing_pixels: best.n, pct_of_compared: +pct.toFixed(2) };
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 938 }, deviceScaleFactor: 1 });
await ctx.route("**/api/**", route);
const pg = await ctx.newPage();
const results = [];
const shot = async (name, url, prep) => {
  await pg.goto(`http://127.0.0.1:3000${url}`, { waitUntil: "networkidle" });
  await pg.waitForTimeout(900);
  if (prep) await prep();
  await pg.waitForTimeout(700);
  const f = path.join(out, `${name}.png`);
  await pg.screenshot({ path: f });
  return f;
};
// photo/point/map areas are masked: their pixels are imagery, not layout
const VIEW = [33, 239, 1030, 689];
const f1 = await shot("inspection-frame", "/app/inspections/fx?d=PH-007");
results.push(await compare("inspection-frame", f1, "Aerial Imagery.png", [VIEW, [0, 0, 1440, 6], [1290, 0, 1440, 57]]));
const f2 = await shot("inspection-lidar", "/app/inspections/fx?d=PH-007", () => pg.getByRole("tab", { name: "LiDAR point cloud" }).click());
results.push(await compare("inspection-lidar", f2, "Lidar point cloud.png", [VIEW]));
const f3 = await shot("inspection-map", "/app/inspections/fx?d=PH-007", () => pg.getByRole("tab", { name: "Google Maps satellite" }).click());
results.push(await compare("inspection-map", f3, "Google Maps Satellite.png", [VIEW]));
const f4 = await shot("compare-top", "/app/compare");
results.push(await compare("compare-top", f4, "Road Network Comp_Part 1.png", [[31, 463, 709, 768], [727, 463, 1405, 768]]));
const f5 = await shot("compare-bottom", "/app/compare", () => pg.evaluate(() => window.scrollTo(0, 411)));
results.push(await compare("compare-bottom", f5, "Road Network Comp_Part 2.png", [[33, 52, 711, 357], [729, 52, 1407, 357]]));
await browser.close();
fs.writeFileSync(path.join(out, "visual-report.json"), JSON.stringify(results, null, 1));
console.table(results);
