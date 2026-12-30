// Everything the app remembers lives in this browser's IndexedDB: nothing is kept on a server.
import type { Pothole, Survey } from "../api";
import type { Sample } from "./tracking.ts";

export type Row = Omit<Survey, "job" | "counts" | "model" | "lidar" | "has_preview" | "can_reprocess" | "track"> & { track: { filename: string; points: number; source: string } | null; coverage_m: number | null; reported?: boolean };
export type Hole = Omit<Pothole, "frame_url" | "grade">;
export interface JobRow { id: string; survey_id: string; kind: "video" | "retrack" | "lidar" | "match"; state: "queued" | "running" | "done" | "failed" | "cancelled"; stage: string; progress: number; error: string | null;
  created_at: number; started_at: number | null; finished_at: number | null; cancel: boolean; sampled: number; fps: number | null; feed: { track: number; t: number; score: number }[] }
export interface ReportRow { id: string; survey_id: string | null; kind: string; title: string; size: number; created_at: number; filename: string; auto?: boolean }
interface Tables { surveys: Row; potholes: Hole; jobs: JobRow; reports: ReportRow }

let opened: Promise<IDBDatabase> | null = null;
function open() {
  return (opened ??= new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open("roadscope", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("surveys", { keyPath: "id" });
      for (const n of ["potholes", "jobs"]) r.result.createObjectStore(n, { keyPath: "id" }).createIndex("survey_id", "survey_id");
      r.result.createObjectStore("reports", { keyPath: "id" });
      r.result.createObjectStore("files"); // videos, frames, tracks, stored detections, reports; keys start with the survey id
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { opened = null; no(new Error("This browser is blocking storage, so RoadScope can't keep a survey. Private browsing often causes this.")); };
  }));
}
async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  const d = await open();
  return new Promise<T>((ok, no) => {
    const t = d.transaction(stores, mode), r = fn(t);
    t.oncomplete = () => ok(r ? r.result : (undefined as T));
    t.onerror = t.onabort = () => no(t.error?.name === "QuotaExceededError" ? new Error("This device is out of storage space for RoadScope. Delete an old survey or free some space, then try again.") : t.error || new Error("Storage failed."));
  });
}
const under = (p: string) => IDBKeyRange.bound(`${p}/`, `${p}/\uffff`);

export const get = <K extends keyof Tables>(s: K, id: string) => tx<Tables[K] | undefined>([s], "readonly", (t) => t.objectStore(s).get(id));
export const all = <K extends keyof Tables>(s: K) => tx<Tables[K][]>([s], "readonly", (t) => t.objectStore(s).getAll());
export const put = <K extends keyof Tables>(s: K, v: Tables[K]) => tx<unknown>([s], "readwrite", (t) => { t.objectStore(s).put(v); });
export const del = (s: keyof Tables, id: string) => tx<unknown>([s], "readwrite", (t) => { t.objectStore(s).delete(id); });
export const of = <K extends "potholes" | "jobs">(s: K, survey: string) => tx<Tables[K][]>([s], "readonly", (t) => t.objectStore(s).index("survey_id").getAll(survey));
/** Change some fields of a row in one step, so the processing loop and the screens never overwrite each other. False if the row is gone. */
export const patch = <K extends keyof Tables>(s: K, id: string, v: Partial<Tables[K]>) => {
  let found = false;
  return tx<unknown>([s], "readwrite", (t) => { const o = t.objectStore(s), r = o.get(id); r.onsuccess = () => { if (r.result) { found = true; o.put({ ...r.result, ...v }); } }; }).then(() => found);
};
export const holesOf = (survey: string) => of("potholes", survey).then((l) => l.sort((a, b) => a.seq - b.seq));
export const jobOf = (survey: string, lidar = false) => of("jobs", survey).then((l) => l.filter((j) => (j.kind === "lidar" || j.kind === "match") === lidar).sort((a, b) => b.created_at - a.created_at)[0] || null);

export const readFile = <T = Blob>(key: string) => tx<T | undefined>(["files"], "readonly", (t) => t.objectStore("files").get(key));
export const writeFile = (key: string, v: unknown) => tx<unknown>(["files"], "readwrite", (t) => { t.objectStore("files").put(v, key); });
export const hasFile = (key: string) => tx<number>(["files"], "readonly", (t) => t.objectStore("files").count(key)).then((n) => n > 0);
export const removeFiles = (prefix: string) => tx<unknown>(["files"], "readwrite", (t) => { t.objectStore("files").delete(under(prefix)); });
export const removeFile = (key: string) => tx<unknown>(["files"], "readwrite", (t) => { t.objectStore("files").delete(key); });
export const samples = (survey: string) => readFile<Sample[]>(`${survey}/samples`).then((s) => s || []);

/** Swap in a finished result: old potholes and frames go, new ones and the "ready" status arrive, all together. */
export const finish = (survey: string, holes: Hole[], frames: [string, Blob][], v: Partial<Row>) =>
  tx<unknown>(["surveys", "potholes", "files"], "readwrite", (t) => {
    const s = t.objectStore("surveys"), p = t.objectStore("potholes"), f = t.objectStore("files"), r = s.get(survey);
    r.onsuccess = () => {
      if (!r.result) return; // deleted meanwhile
      f.delete(under(`${survey}/frames`));
      const k = p.index("survey_id").getAllKeys(survey);
      k.onsuccess = () => { k.result.forEach((x) => p.delete(x)); holes.forEach((h) => p.put(h)); };
      frames.forEach(([n, b]) => f.put(b, `${survey}/frames/${n}`));
      s.put({ ...r.result, ...v });
    };
  });
export const removeSurvey = (survey: string) =>
  tx<unknown>(["surveys", "potholes", "jobs", "files", "reports"], "readwrite", (t) => {
    const r = t.objectStore("reports"), q = r.getAll();
    q.onsuccess = () => (q.result as ReportRow[]).filter((x) => x.auto && x.survey_id === survey).forEach((x) => { r.delete(x.id); t.objectStore("files").delete(`reports/${x.id}`); });
    t.objectStore("surveys").delete(survey);
    t.objectStore("files").delete(under(survey));
    for (const n of ["potholes", "jobs"]) { const o = t.objectStore(n), k = o.index("survey_id").getAllKeys(survey); k.onsuccess = () => k.result.forEach((x) => o.delete(x)); }
  });
/** The original video and the unblurred frames kept for re-counting. */
export const removeOriginal = async (survey: string) => { await removeFile(`${survey}/video`); await removeFiles(`${survey}/candidates`); await patch("surveys", survey, { original_deleted_at: Date.now() / 1000 }); };
