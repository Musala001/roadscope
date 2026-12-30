// Shared by the three model functions. Nothing sent here is stored or logged: an image is read, analysed in memory and dropped.
import path from "node:path";
import * as ort from "onnxruntime-node";
import sharp from "sharp";

const MAX_BYTES = 3 * 1024 * 1024;
const sessions = new Map<string, Promise<ort.InferenceSession>>();

export function session(file: string): Promise<ort.InferenceSession> {
  let s = sessions.get(file);
  if (!s) {
    s = ort.InferenceSession.create(path.join(process.cwd(), "models", file), { graphOptimizationLevel: "all" });
    s.catch(() => sessions.delete(file)); // a failed load is tried again next time
    sessions.set(file, s);
  }
  return s;
}

export class BadRequest extends Error {}

/** Read one JPEG from the request as an n x n RGB tensor. */
export async function imageTensor(req: Request, n: number, normalise: boolean): Promise<ort.Tensor> {
  const buf = Buffer.from(await req.arrayBuffer());
  if (!buf.length || buf.length > MAX_BYTES || buf[0] !== 0xff || buf[1] !== 0xd8) throw new BadRequest("Send one JPEG image, up to 3 MB.");
  let rgb: Buffer;
  try {
    rgb = await sharp(buf, { limitInputPixels: 4096 * 4096 }).removeAlpha().toColourspace("srgb").resize(n, n, { fit: "fill", kernel: "linear" }).raw().toBuffer();
  } catch { throw new BadRequest("That image could not be read."); }
  const p = n * n, x = new Float32Array(3 * p);
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let c = 0; c < 3; c++) for (let i = 0; i < p; i++) {
    const v = rgb[i * 3 + c];
    x[c * p + i] = normalise ? (v / 255 - mean[c]) / std[c] : v;
  }
  return new ort.Tensor("float32", x, [1, 3, n, n]);
}

/** Only pages of this site may use the functions, so others can't spend the free allowance from their own pages. */
export function handler(fn: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    const site = req.headers.get("sec-fetch-site");
    if (site && site !== "same-origin") return Response.json({ detail: "Not allowed from another site." }, { status: 403 });
    try { return await fn(req); } catch (e) {
      if (e instanceof BadRequest) return Response.json({ detail: e.message }, { status: 400 });
      console.error("model function failed:", (e as Error).message);
      return Response.json({ detail: "The model could not analyse this frame." }, { status: 500 });
    }
  };
}
