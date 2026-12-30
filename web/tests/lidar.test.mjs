// The website's point-cloud engine (Pyodide in Node here) must give the server's numbers. LIDAR_FIXTURES from make-lidar-fixtures.py.
import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { loadPyodide } from "pyodide";
import { localApi, localScan } from "../lib/engine/local.ts";
import { serve } from "../lib/engine/process.ts";
import { install, match, PACKAGES, scan } from "../lib/engine/scan.ts";
import * as db from "../lib/engine/store.ts";
const dir = process.env.LIDAR_FIXTURES, skip = !dir && "LIDAR_FIXTURES not set", cache = new URL("../../models/cache/py/", import.meta.url).pathname;
const answers = dir && JSON.parse(readFileSync(`${dir}/answers.json`)), file = (n) => new File([readFileSync(`${dir}/${n}`)], n);
let tools, code;
test.before(async () => {
  if (skip) return;
  const py = await loadPyodide({ packageCacheDir: cache });
  await py.loadPackage(PACKAGES, { messageCallback() {} });
  py.FS.writeFile("/laspy.zip", readFileSync(`${cache}laspy-2.7.0-py3-none-any.whl`)); py.runPython("import sys; sys.path.insert(0, '/laspy.zip')");
  code = install(py, JSON.parse(readFileSync(new URL("../models-parts/lidar.json", import.meta.url))));
  tools = { py, laz: () => createRequire(import.meta.url)("laz-perf").createLazPerf() };
});
const media = { scanner: () => ({ scan: (b, e, h) => scan(code, tools, b, e, h), match: async (h, s) => match(code, h, s), close() {} }) };
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: browser ${a}, server ${b}`);

for (const name of dir ? Object.keys(answers) : ["(no fixtures)"]) test(`${name}: same numbers as the server`, { skip }, async () => {
  const want = answers[name], tiles = [], t0 = Date.now();
  const got = await scan(code, tools, file(name), want.epsg, { say() {}, tile: (n, d) => { tiles.push([n, d]); } });
  console.log(`${name}: ${got.point_count} points, ${got.candidates.length} depressions, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  assert.equal(got.point_count, want.points); assert.equal(got.density_per_m2, want.density); near(got.noise_mm, want.noise, 0.1, "noise"); assert.equal(got.crs, want.crs);
  assert.equal(tiles.reduce((n, [, d]) => n + d.byteLength / 16, 0), want.points);
  assert.equal(got.candidates.length, want.found.length);
  got.candidates.forEach((c, i) => { const w = want.found[i]; near(c.x, w.x, 0.02, "x"); near(c.y, w.y, 0.02, "y"); for (const [k, tol] of [["length_m", 0.02], ["width_m", 0.02], ["area_m2", 0.005], ["max_depth_mm", 0.5], ["volume_l", 0.1]]) near(c.measure[k], w[k], tol, k); });
  if (want.potholes.length) { const m = match(code, want.potholes, got); assert.equal(m.alignment.matched, want.matched); assert.deepEqual(Object.fromEntries(Object.entries(m.updates).map(([k, v]) => [k, v.severity])), want.severity); }
});

test("a scan in a survey: added, asked for its system, measured, shown, dismissed, linked, reported, deleted", { skip }, async () => {
  const stop = new AbortController(), loop = serve(media, stop.signal), want = answers["road.laz"];
  const s = await localApi("/surveys", "POST", { name: "Scan" }), hole = (p, i) => ({ ...p, survey_id: s.id, seq: i + 1, t_best: i, t_first: i, t_last: i, hits: 3, confidence: 0.8, box: [0, 0, 9, 9], outline: null, frame_w: 10, frame_h: 10, severity: "ungraded", review_state: "pending", reviewer_severity: null, loc_source: "gpx",
    others_in_frame: [{ code: i ? "PH-001" : "PH-002", box: [0, 0, 1, 1], outline: null }] });
  await db.patch("surveys", s.id, { status: "ready", duration_s: 10 });
  for (const [i, p] of want.potholes.entries()) await db.put("potholes", hole(p, i));
  const settled = async () => { for (let i = 0; i < 600; i++) { const r = await localApi(`/surveys/${s.id}/lidar`); if (r.job && !["queued", "running"].includes(r.job.state)) return r; await new Promise((k) => setTimeout(k, 100)); } throw new Error("too long"); };
  await localScan(s.id, file("nocrs.las"));
  assert.equal((await settled()).lidar.status, "needs_crs");
  const fd = new FormData(); fd.set("epsg", "32735"); await localApi(`/surveys/${s.id}/lidar/crs`, "POST", fd); await new Promise((k) => setTimeout(k, 50));
  assert.equal((await settled()).lidar.status, "ready");
  await localScan(s.id, file("road.laz"));
  let r = await settled();
  assert.equal(r.lidar.status, "ready", r.lidar.error); assert.equal(r.lidar.alignment.matched, 2); assert.equal(await db.hasFile(`${s.id}/lidar/source`), false);
  const win = () => localApi(`/surveys/${s.id}/lidar/window?pothole_id=p1`), w = await win();
  assert.ok(w.data.length / 4 > 20000 && w.header.outline.length > 5);
  const deep = [...Array(w.data.length / 4).keys()].map((i) => w.data[i * 4 + 3]).sort((a, b) => a - b)[200]; near(-deep, 52, 8, "deepest points in the window");
  assert.equal(w.header.all_candidates.length, 2);
  assert.equal((await localApi(`/potholes/p1`)).others_in_frame.length, 1);
  await localApi("/potholes/p2", "PATCH", { review_state: "dismissed" });
  assert.equal((await win()).header.all_candidates.length, 1); assert.deepEqual((await localApi("/potholes/p1")).others_in_frame, []);
  await localApi("/potholes/p2", "PATCH", { review_state: "pending" });
  const other = r.candidates[1].id; await localApi("/potholes/p1/lidar-link", "POST", { candidate_id: other });
  assert.equal((await localApi("/potholes/p1")).measurement.link, "manual");
  await localApi("/compare", "PUT", { survey_a: s.id, survey_b: s.id, currency: "ZAR", rate: 8 });
  assert.ok((await localApi("/compare/metrics")).a.metrics.volume_l > 5);
  // the automatic report: one, rewritten only when the survey changed
  const auto = await localApi("/reports", "POST", { kind: "pdf", survey_id: s.id, auto: true }), get = async () => (await localApi(`/reports/${auto.id}/download`)).blob;
  const one = await get(), two = await get(); assert.equal(Buffer.compare(Buffer.from(await one.arrayBuffer()), Buffer.from(await two.arrayBuffer())), 0); assert.equal((await one.slice(0, 5).text()), "%PDF-");
  const at = async () => (await db.readFile(`reports/${auto.id}`)).signature, sig = await at();
  await localApi("/potholes/p2", "PATCH", { review_state: "dismissed" }); await get(); assert.notEqual(await at(), sig);
  assert.equal((await localApi("/reports")).filter((x) => x.auto).length, 1);
  await localApi(`/surveys/${s.id}`, "DELETE");
  assert.equal((await localApi("/reports")).length, 0); assert.equal(await db.hasFile(`${s.id}/lidar/meta`), false);
  stop.abort(); await loop;
});
