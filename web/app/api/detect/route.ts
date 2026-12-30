import { handler, imageTensor, session } from "@/lib/server/model";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

/** RoadScope's own model (RF-DETR Small, trained on Kaggle). One frame in, potholes out: rows of x1, y1, x2, y2 (0..1) and score. */
export const POST = handler(async (req) => {
  const s = await session("detect/model.onnx"), x = await imageTensor(req, 512, true), t0 = Date.now();
  const r = await s.run({ [s.inputNames[0]]: x });
  const b = r["dets"].data as Float32Array, l = r["labels"].data as Float32Array, k = r["labels"].dims[2], dets: number[][] = [];
  for (let q = 0; q < r["labels"].dims[1]; q++) {
    const p = 1 / (1 + Math.exp(-l[q * k])), [cx, cy, w, h] = b.subarray(q * 4, q * 4 + 4);
    if (p >= 0.2) dets.push([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2, p].map((v) => Math.round(v * 1e5) / 1e5));
  }
  return Response.json({ dets, ms: Date.now() - t0 });
});
