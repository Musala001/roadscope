// The whole in-browser flow in Node: storage, processing loop, review, re-count, reports. node --test web/tests/engine.test.mjs
// FIXTURES (from make-fixtures.py) gives real frames and detections; the networks themselves are stand-ins here.
import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { localApi, localVideo } from "../lib/engine/local.ts";
import { hideRegions } from "../lib/engine/nets.ts";
import { live, serve } from "../lib/engine/process.ts";
const dir = process.env.FIXTURES, skip = !dir && "FIXTURES not set", N = 40, S = 0.2;
const x = dir && JSON.parse(readFileSync(`${dir}/expected.json`));
let calls = 0, down = false, broken = false, covered = 0, finished = 0, from = [], drawn = 0;
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const media = {
  open: async () => { let now = 0; return { width: x.w, height: x.h, duration: N * S, picture: {}, close() {}, frame: async () => now,
    play: async (t0, onPicture, stop) => { from.push(t0); for (let i = Math.round(t0 / S); i < N && !stop.aborted; i++) { now = i; onPicture(i * S + 0.001); await nap(4); } } }; },
  eyes: () => ({
    load: async () => ({ using: "test", ms: 5, hideMs: 5 }),
    look: async (i, own, people) => { if (broken && i >= 20) throw new Error("The detector stopped unexpectedly."); if ([...live.values()][0]?.tracks.length) drawn++;
      const { dets, m } = x.samples[i], jpg = new Blob([readFileSync(`${dir}/${i}.jpg`)]); return { q: null, m, dets: dets.map((d) => [...d.slice(0, 5), 1]), regions: people ? [] : null, small: own ? jpg : null, full: jpg }; },
    finish: async (blob, boxes) => { finished++; return { outlines: boxes.map(([a, b, w, h]) => [[a, b], [a + w, b], [a + w, b + h], [a, b + h]]), jpeg: blob, small: blob }; },
    cover: async (b) => { covered++; return b; },
  }),
};
globalThis.fetch = async (url) => {
  calls++;
  if (down) throw new TypeError("offline");
  if (url === "/api/detect") return Response.json({ dets: [[0.02, 0.6, 0.06, 0.62, 0.9]] });
  if (url === "/api/private-regions") return Response.json({ regions: [[0.5, 0.5, 0.1, 0.1]] });
  throw new Error(url);
};
const until = async (id, want, ms = 170000) => { for (const end = Date.now() + ms; Date.now() < end;) { const s = await localApi(`/surveys/${id}`); if (want.includes(s.status)) return s; await new Promise((r) => setTimeout(r, 200)); } throw new Error("took too long"); };

test("dashboard is not blurred, a person is", () => {
  assert.deepEqual(hideRegions([[0.5, 0.85, 0.9, 0.3]], 1000, 500), []);
  assert.deepEqual(hideRegions([[0.5, 0.5, 0.1, 0.2]], 1000, 500), [[442, 192, 558, 308]]);
});
test("a survey from video to report", { skip, timeout: 240000 }, async () => {
  const stop = new AbortController();
  const loop = serve(media, stop.signal);
  const s = await localApi("/surveys", "POST", { name: "Test drive", original_policy: "30d", start_station_km: 12 });
  assert.equal(s.code, "RS-001"); assert.equal(s.counts, null);
  await localVideo(media, s.id, new File(["video"], "a.mp4"));
  let r = await until(s.id, ["ready", "failed"]);
  assert.equal(r.status, "ready", r.error);
  assert.ok(r.counts.potholes > 0); assert.equal(r.analysed_s, N * S); assert.ok(drawn > 0);
  let page = await localApi(`/surveys/${s.id}/potholes?severity=all&page=1&per_page=10`);
  console.log(`potholes in the first 10 s: ${r.counts.potholes}; outlined on this page: ${page.items.filter((p) => p.outline).length} of ${page.items.length}`);
  assert.equal(page.total, r.counts.potholes); assert.ok(page.items[0].frame_url);
  const p = page.items[0];
  assert.equal((await localApi(`/potholes/${p.id}`, "PATCH", { review_state: "dismissed" })).review_state, "dismissed");
  assert.equal((await localApi(`/surveys/${s.id}`)).counts.potholes, r.counts.potholes - 1);
  await localApi(`/potholes/${page.items[1].id}`, "PATCH", { review_state: "reviewed", reviewer_severity: "high" });
  const fd = new FormData();
  fd.set("file", new File(["time,lat,lon\n0,-25,28\n60,-25.01,28.01\n"], "t.csv")); fd.set("offset_s", "0");
  assert.equal((await localApi(`/surveys/${s.id}/track`, "POST", fd)).location_source, "csv");
  assert.ok((await localApi(`/potholes/${p.id}`)).lat < -25);
  // reports
  const pdf = await localApi("/reports", "POST", { kind: "pdf", survey_id: s.id }), csv = await localApi("/reports", "POST", { kind: "csv", survey_id: s.id, include_dismissed: true });
  const file = await localApi(`/reports/${pdf.id}/download`), bytes = Buffer.from(await file.blob.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-"); if (process.env.OUT) writeFileSync(process.env.OUT, bytes);
  const text = await (await localApi(`/reports/${csv.id}/download`)).blob.text();
  assert.equal(text.trim().split("\r\n").length, r.counts.potholes + 1); assert.match(text, /KM 12\./);
  await localApi("/compare", "PUT", { survey_a: s.id, survey_b: s.id, currency: "ZAR" });
  assert.equal((await localApi("/compare/metrics")).a.metrics.potholes, r.counts.potholes - 1);
  assert.equal((await localApi("/reports", "POST", { kind: "compare_pdf" })).kind, "compare_pdf");
  for (let i = 0; i < 50 && !covered; i++) await nap(50);
  assert.ok(covered > 0, "saved pictures were not checked again for people and vehicles");
  assert.ok((await (await import("../lib/engine/store.ts")).samples(s.id)).some((k) => k.dets.some((d) => d[5] & 2)), "our own model's answers are missing");
  // re-count without the video; the dismissal is remembered
  for (let i = 0; i < 50 && (await localApi(`/surveys/${s.id}`)).job.state !== "done"; i++) await nap(50);
  const before = finished, played = from.length;
  await localApi(`/surveys/${s.id}`, "PATCH", { sensitivity: 0.7 });
  r = await until(s.id, ["ready", "failed"]);
  assert.equal(r.status, "ready", r.error); assert.ok(finished > before); assert.equal(from.length, played);
  assert.ok((await localApi(`/surveys/${s.id}/potholes?severity=dismissed`)).total >= 1);
  // removing the original stops re-counting; deleting removes everything
  const db = await import("../lib/engine/store.ts");
  await db.removeOriginal(s.id);
  await assert.rejects(localApi(`/surveys/${s.id}`, "PATCH", { sensitivity: 0.3 }), /deleted/);
  await localApi(`/surveys/${s.id}`, "DELETE");
  assert.equal((await db.holesOf(s.id)).length, 0); assert.equal(await db.hasFile(`${s.id}/frames/PH-001.jpg`), false);
  stop.abort(); await loop;
});
test("without the server the live model carries on alone", { skip, timeout: 60000 }, async () => {
  const stop = new AbortController(), loop = serve(media, stop.signal);
  down = true;
  const s = await localApi("/surveys", "POST", { name: "Offline" });
  await localVideo(media, s.id, new File(["video"], "a.mp4"));
  const r = await until(s.id, ["ready", "failed"]);
  assert.equal(r.status, "ready", r.error); assert.ok(r.counts.potholes > 0);
  down = false; stop.abort(); await loop;
});
test("a crash fails loudly, then resumes where it stopped", { skip, timeout: 60000 }, async () => {
  const stop = new AbortController(), loop = serve(media, stop.signal);
  broken = true;
  const s = await localApi("/surveys", "POST", { name: "Drop" });
  await localVideo(media, s.id, new File(["video"], "a.mp4"));
  let r = await until(s.id, ["failed", "ready"]);
  assert.equal(r.status, "failed"); assert.match(r.error, /unexpectedly/); assert.equal(r.counts, null); assert.equal(r.can_reprocess, true);
  const db = await import("../lib/engine/store.ts"), kept = (await db.samples(s.id)).at(-1).step + 1;
  assert.ok(kept > 10 && kept <= 20); // pictures are skipped while the detector is busy, so the position counts, not how many
  broken = false;
  await localApi(`/surveys/${s.id}/process`, "POST");
  r = await until(s.id, ["ready", "failed"]);
  assert.equal(r.status, "ready", r.error); assert.ok(Math.abs(from.at(-1) - kept * S) < 1e-9); const steps = (await db.samples(s.id)).map((k) => k.step);
  assert.ok(steps.at(-1) >= N - 3); assert.deepEqual(steps, [...new Set(steps)].sort((a, b) => a - b));
  stop.abort(); await loop;
});
