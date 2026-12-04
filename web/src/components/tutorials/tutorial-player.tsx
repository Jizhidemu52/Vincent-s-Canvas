import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import clips from "./recordings.json";

type Clip = { id: string; label: string; title: string; steps: string[] };

export default function TutorialPlayer({ topic, onClose }: { topic: string; onClose: () => void }) {
    const chapters: Clip[] = clips.filter(clip => clip.id === topic || topic === "canvas" && clip.id.startsWith("canvas-"));
    const [chapter, setChapter] = useState(0);
    const [failed, setFailed] = useState(false);
    const [showStepsOnOpen] = useState(() => window.matchMedia("(max-width: 640px)").matches);
    const [loadingSlowly, setLoadingSlowly] = useState(false);
    const media = useRef<HTMLVideoElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const el = dialog.current;
        el?.showModal();
        return () => el?.close();
    }, []);
    const clip = chapters[chapter];
    useEffect(() => {
        const timer = window.setTimeout(() => {
            if (media.current && media.current.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) setLoadingSlowly(true);
        }, 8000);
        return () => window.clearTimeout(timer);
    }, [clip?.id]);
    if (!clip) return null;
    return createPortal(<dialog ref={dialog} aria-label={clip.label + "操作教学"} onCancel={e => { e.preventDefault(); onClose(); }}
        onClick={e => { if (e.target === e.currentTarget) onClose(); }}
        onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
        className="fixed inset-0 m-auto max-h-[92dvh] w-[min(920px,96vw)] overflow-auto rounded-xl border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/55">
        <div className="space-y-3 p-3 sm:p-5">
            <header className="flex items-start justify-between gap-3"><div><p className="text-xs text-muted-foreground">{clip.label} · 操作教学</p><h2 className="mt-1 text-lg font-semibold">{clip.title}</h2></div>
                <button type="button" aria-label="关闭教学视频" className="grid size-11 shrink-0 place-items-center rounded hover:bg-muted" onClick={onClose}><X size={20}/></button></header>
            {chapters.length > 1 && <label className="flex items-center gap-3 text-sm">
                <span className="shrink-0">教学章节</span>
                <select value={chapter} onChange={event => {
                    setChapter(Number(event.target.value));
                    setFailed(false);
                    setLoadingSlowly(false);
                }} className="min-h-11 min-w-0 flex-1 rounded border bg-background px-2 text-foreground">
                    {chapters.map((item, index) => <option key={item.id} value={index}>{item.title}</option>)}
                </select>
            </label>}
            <video ref={media} key={clip.id} controls playsInline autoPlay muted preload="metadata" aria-label={clip.title} onLoadedData={() => setLoadingSlowly(false)} onError={() => setFailed(true)}
                className="aspect-[1280/820] w-full rounded bg-black" src={`/tutorials/${clip.id}.mp4`} />
            {(failed || loadingSlowly) && <p role="status">{failed ? "视频暂时无法播放，可以按下面的步骤操作。" : "视频加载较慢，可以先按下面的步骤操作。"}</p>}
            <details key={clip.id + String(failed)} open={failed || loadingSlowly || showStepsOnOpen || undefined}><summary className="cursor-pointer py-2 text-sm font-medium">查看文字步骤</summary>
                <ol className="list-decimal space-y-2 pl-6 text-sm leading-relaxed">{clip.steps.map((step,index) => <li key={index}>{step}</li>)}</ol></details>
        </div>
    </dialog>, document.body);
}
