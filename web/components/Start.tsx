"use client";
import { ArrowUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, type Survey, uploadFile } from "@/lib/api";

/** The one action on the landing page: give it a video (drop it anywhere) and go straight to live detection. */
export function Start() {
  const router = useRouter(), input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false), [sent, setSent] = useState<number | null>(null), [err, setErr] = useState<string | null>(null);
  const busy = useRef(false);
  const go = async (file?: File) => {
    if (!file || busy.current) return;
    busy.current = true; setErr(null); setSent(0);
    let id = "";
    try {
      id = (await api<Survey>("/surveys", { method: "POST", json: { name: file.name.replace(/\.[^.]+$/, "").slice(0, 120) || "Road video", original_policy: "30d" } })).id;
      await uploadFile(id, "video", file, (n, all) => setSent(n / all));
      router.push(`/app/inspections/${id}`);
    } catch (e) {
      if (id) await api(`/surveys/${id}`, { method: "DELETE" }).catch(() => {}); // leave no empty survey behind
      setErr((e as Error).message); setSent(null); busy.current = false;
    }
  };
  const latest = useRef(go);
  latest.current = go;
  useEffect(() => {
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const drag = (e: DragEvent) => { if (has(e)) { e.preventDefault(); setOver(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setOver(false); };
    const drop = (e: DragEvent) => { if (has(e)) { e.preventDefault(); setOver(false); latest.current(e.dataTransfer!.files[0]); } };
    addEventListener("dragover", drag); addEventListener("dragleave", leave); addEventListener("drop", drop);
    return () => { removeEventListener("dragover", drag); removeEventListener("dragleave", leave); removeEventListener("drop", drop); };
  }, []);
  return (
    <>
      <button className="go" onClick={() => input.current?.click()} disabled={sent != null}>
        {sent == null ? <>Choose a video <ArrowUp size={20} strokeWidth={2.4} /></> : sent > 0 && sent < 1 ? `${Math.round(sent * 100)}%` : "Opening…"}
        {sent != null && <i style={{ width: `${sent * 100}%` }} />}
      </button>
      <input ref={input} type="file" accept="video/*,.mp4,.mov,.m4v,.mkv,.avi,.webm" hidden aria-label="Road video" onChange={(e) => { go(e.target.files?.[0]); e.target.value = ""; }} />
      {err && <p className="land-err" role="alert">{err}</p>}
      {over && <div className="land-drop">Drop it</div>}
    </>
  );
}
