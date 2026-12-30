// node --test web/tests/parity.test.mjs   (needs FIXTURES=<folder made by make-fixtures.py>)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { Aligned, parseTrack } from "../lib/engine/gps.ts";
import { netFor, people, potholes } from "../lib/engine/nets.ts";
import { bestObservations, config, fuse, run } from "../lib/engine/tracking.ts";
import { CameraMotion, frameQuality, outlineOf } from "../lib/engine/vision.ts";
const dir = process.env.FIXTURES, skip = !dir && "FIXTURES not set", x = dir && JSON.parse(readFileSync(`${dir}/expected.json`));
let cv;
const ready = dir && new Promise((ok) => { cv = createRequire(import.meta.url)("@techstark/opencv-js"); if (cv.Mat) ok(); else cv.onRuntimeInitialized = () => ok(); });

for (const hi of ["0.2", "0.45", "0.7"]) test(`same potholes as Python at sensitivity ${hi}`, { skip }, () => {
  const tr = run(x.samples, config(Number(hi))), best = bestObservations(tr, x.w, x.h);
  assert.deepEqual(tr.map((t) => ({ id: t.id, steps: t.obs.map((o) => o.step), peak: t.peak, best: best.get(t.id).frame })), x.tracks[hi]);
});
test("same camera motion and frame quality as Python", { skip }, async () => {
  await ready;
  const cam = new CameraMotion(cv); let worst = 0, agree = 0;
  x.frames.forEach((e, i) => {
    const p = { data: readFileSync(`${dir}/${i}.rgba`), width: x.w, height: x.h }, m = cam.step(p);
    assert.equal(frameQuality(cv, p), e.q);
    if (!m === !e.m) agree++;
    if (m && e.m) { // where the two say the middle of the road went, in pixels
      const at = (a) => [a[0] * x.w / 2 + a[1] * x.h * 0.7 + a[2], a[3] * x.w / 2 + a[4] * x.h * 0.7 + a[5]], [a, b] = [at(m), at(e.m)];
      worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1]));
    }
  });
  console.log(`motion: both agree on usable/unusable in ${agree} of ${x.frames.length}, largest difference ${worst.toFixed(2)} px`);
  assert.ok(agree >= x.frames.length - 2 && worst < 6);
});
test("same outlines as Python", { skip }, async () => {
  await ready;
  const area = (p) => Math.abs(p.reduce((a, [x1, y1], i) => { const [x2, y2] = p[(i + 1) % p.length]; return a + x1 * y2 - x2 * y1; }, 0)) / 2;
  let same = 0;
  for (const o of x.outlines) {
    const got = outlineOf(cv, { data: readFileSync(`${dir}/${o.frame}.rgba`), width: x.w, height: x.h }, o.box);
    if (!got && !o.poly) same++; else if (got && o.poly && Math.abs(area(got) / area(o.poly) - 1) < 0.15) same++;
  }
  console.log(`outlines: ${same} of ${x.outlines.length} agree, ${x.outlines.filter((o) => o.poly).length} of them drawn`);
  assert.ok(same >= x.outlines.length * 0.85);
});
test("two models merged as in Python", () => {
  assert.deepEqual(fuse([[100, 100, 50, 20, 0.4, 1], [300, 300, 40, 20, 0.9, 1]], [[104, 101, 50, 20, 0.7, 2], [10, 10, 12, 6, 0.5, 2]]),
    [[104, 101, 50, 20, 0.7, 3], [300, 300, 40, 20, 0.9, 1], [10, 10, 12, 6, 0.5, 2]]);
  const once = (d) => run(Array.from({ length: 12 }, (_, i) => ({ step: i, frame: i, t: i / 4, q: null, m: null, dets: i === 3 ? [[50, 50, 30, 10, ...d]] : [] })), config(0.3)).length;
  assert.deepEqual([once([0.4, 1]), once([0.4, 2]), once([0.32, 2]), once([0.8, 1])], [0, 1, 0, 1]);
});
test("network answers become pixels of the video", () => {
  const net = netFor("pothole", 1920, 1080);
  assert.equal(net.file, "/live/pothole-576x320.onnx");
  assert.deepEqual(potholes([288, 10, 160, 10, 57.6, 5, 32, 5, 0.5, 0.05], net, 1920, 1080), [[864, 486, 192, 108, 0.5, 1]]);
  const l = new Float32Array(160).fill(-9); l[80 + 2] = 2; // the second row is a car
  const [[cx, cy, w, h]] = people(l, [0, 0, 0, 0, 0.5, 0.3, 0.2, 0.12], netFor("private", 1920, 1080));
  [[cx, 0.5], [cy, 0.5], [w, 0.2], [h, 0.2]].forEach(([a, b]) => assert.ok(Math.abs(a - b) < 1e-6));
});
test("same positions as Python", { skip }, () => {
  const a = new Aligned(parseTrack("a.gpx", x.gps.gpx), 3), near = (p, q) => assert.ok(Math.abs(p - q) < 1e-6, `${p} ${q}`);
  [-5, 0, 7.3, 31, 40].forEach((t, i) => { const p = a.at(t), e = x.gps.at[i]; if (!e) return assert.equal(p, null); near(p.lat, e[0]); near(p.lon, e[1]); near(p.along, e[2]); });
  near(a.coverage(20), x.gps.cov); assert.deepEqual(a.line(20), x.gps.line);
});
test("CSV and SRT tracks", () => {
  assert.equal(parseTrack("a.csv", 'time,lat,lon\n0,-25,28\n"1",-25.1,28.1\nx,1,1\n').points.length, 2);
  assert.throws(() => parseTrack("a.csv", "a,b\n1,2\n"), /needs time/);
  assert.equal(parseTrack("a.srt", "1\n00:00:01,000 --> 00:00:02,000\nGPS(28.1,-25.2,10)\n\n2\n00:00:02,000 --> 00:00:03,000\n[latitude: -25.3] [longitude: 28.2]\n").points[0].lat, -25.2);
});
