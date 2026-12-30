// Every analysed video has one report of its own. It is written when it is opened, so it always matches the latest review.
import { loadTrack } from "./process.ts";
import * as db from "./store.ts";

const titleOf = (s: db.Row) => `${s.code} · ${s.name} · PDF`;
export async function autoReport(s: db.Row): Promise<db.ReportRow> {
  const have = (await db.all("reports")).find((r) => r.auto && r.survey_id === s.id);
  if (have) return have;
  const r: db.ReportRow = { id: crypto.randomUUID(), survey_id: s.id, kind: "pdf", title: titleOf(s), size: 0, created_at: Date.now() / 1000, filename: `${s.code}-report.pdf`, auto: true };
  await db.put("reports", r);
  await db.patch("surveys", s.id, { reported: true });
  return r;
}
export async function surveyFile(s: db.Row, csv: boolean, dismissed: boolean): Promise<Blob> {
  const R = await import("./report.ts"), every = await db.holesOf(s.id), shown = dismissed ? every : every.filter((p) => p.review_state !== "dismissed");
  return csv ? R.csv(s, shown) : R.surveyPdf(s, every, shown, (await loadTrack(s))?.line(s.duration_s || 1e12) ?? null, (p) => db.readFile(`${s.id}/frames/${p.code}.jpg`));
}
/** The report's file; an automatic one is written again if anything in its survey has changed since. */
export async function reportFile(r: db.ReportRow): Promise<Blob | undefined> {
  const key = `reports/${r.id}`;
  if (!r.auto) return db.readFile(key);
  const s = await db.get("surveys", r.survey_id!);
  if (s?.status !== "ready") throw new Error("This survey is being processed. Its report is ready as soon as that finishes.");
  const { updated_at: _, ...rest } = s, signature = JSON.stringify([rest, (await db.holesOf(s.id)).map((p) => [p.id, p.review_state, p.reviewed_at, p.dismissed_at, p.severity, p.reviewer_severity, p.lat, p.lon, p.measurement?.candidate_id])]);
  const kept = await db.readFile<{ blob: Blob; signature: string }>(key);
  if (kept?.signature === signature) return kept.blob;
  const blob = await surveyFile(s, false, false);
  await db.writeFile(key, { blob, signature });
  await db.patch("reports", r.id, { size: blob.size });
  return blob;
}
/** Pictures changed (more was blurred): the next opening writes the report again. */
export const reportStale = async (sid: string) => { for (const r of await db.all("reports")) if (r.auto && r.survey_id === sid) await db.removeFile(`reports/${r.id}`); };
