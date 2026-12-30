import { handler, imageTensor, session } from "@/lib/server/model";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const PRIVATE = [1, 2, 3, 4, 6, 8]; // COCO: person, bicycle, car, motorcycle, bus, truck

/** One frame in, areas to blur out: rows of centre x, centre y, width, height (0..1). */
export const POST = handler(async (req) => {
  const s = await session("private/model.onnx");
  const x = await imageTensor(req, 384, true);
  const t0 = Date.now();
  const r = await s.run({ [s.inputNames[0]]: x });
  const b = r["dets"].data as Float32Array, l = r["labels"].data as Float32Array, k = r["labels"].dims[2], regions: number[][] = [];
  for (let q = 0; q < r["labels"].dims[1]; q++) {
    if (PRIVATE.some((c) => 1 / (1 + Math.exp(-l[q * k + c])) >= 0.3)) regions.push(Array.from(b.subarray(q * 4, q * 4 + 4)));
  }
  return Response.json({ regions, ms: Date.now() - t0 });
});
