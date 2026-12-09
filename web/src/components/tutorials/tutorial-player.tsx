import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CirclePlay, X } from "lucide-react";
import clips from "./recordings.json";

type Clip = { section?: string; id: string; label: string; title: string; steps: string[]; exampleId?: string };

export default function TutorialPlayer({ topic, onClose }: { topic: string; onClose: () => void }) {
    const grouped = topic === "canvas" || topic === "layer-studio" || topic === "canvas-image-actions";
    const chapters: Clip[] = clips.filter(clip => clip.id === topic || grouped && clip.id.startsWith(`${topic}-`));
    const [chapter, setChapter] = useState<number | null>(grouped ? null : 0);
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
    const clip = chapter === null ? undefined : chapters[chapter];
    useEffect(() => {
        const timer = window.setTimeout(() => {
            if (media.current && media.current.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) setLoadingSlowly(true);
        }, 8000);
        return () => window.clearTimeout(timer);
    }, [clip?.id]);
    if (!chapters.length) return null;
    const label = topic === "canvas-image-actions" ? "出图快捷实操" : chapters[0]!.label;
    const choose = (index: number | null) => {
        setChapter(index);
        setFailed(false);
        setLoadingSlowly(false);
    };
    return createPortal(<dialog ref={dialog} aria-label={label + "操作教学"} onCancel={e => { e.preventDefault(); onClose(); }}
        onClick={e => { if (e.target === e.currentTarget) onClose(); }}
        onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
        className="fixed inset-0 m-auto max-h-[92dvh] w-[min(920px,96vw)] overflow-auto rounded-xl border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/55">
        <div className="space-y-3 p-3 sm:p-5">
            <header className="flex items-start justify-between gap-3"><div><p className="text-xs text-muted-foreground">{label} · 操作教学</p><h2 className="mt-1 text-lg font-semibold">{clip?.title ?? "选择要学的操作"}</h2></div>
                <button type="button" aria-label="关闭教学视频" className="grid size-11 shrink-0 place-items-center rounded hover:bg-muted" onClick={onClose}><X size={20}/></button></header>
            {!clip && topic === "canvas" && <a className="inline-flex min-h-10 items-center text-sm underline" href="/design-examples/real/index.html#canvas-batch-1" target="_blank" rel="noopener noreferrer">查看画布实操案例</a>}
            {clip ? <>
            {chapters.length > 1 && <button className="min-h-10 text-sm underline" type="button" onClick={() => choose(null)}>返回教学目录</button>}
            <video ref={media} key={clip.id} controls playsInline autoPlay muted preload="metadata" aria-label={clip.title} onLoadedData={() => setLoadingSlowly(false)} onError={() => setFailed(true)}
                className="aspect-[1280/820] w-full rounded bg-black" src={`/tutorials/${clip.id}.mp4`} />
            {clip.exampleId && <a className="inline-flex min-h-11 items-center text-sm font-medium underline" href={`/design-examples/real/index.html#${clip.exampleId}`} target="_blank" rel="noopener noreferrer">查看本模块实操原图和结果</a>}
            {(failed || loadingSlowly) && <p role="status">{failed ? "视频暂时无法播放，可以按下面的步骤操作。" : "视频加载较慢，可以先按下面的步骤操作。"}</p>}
            <details key={clip.id + String(failed)} open={failed || loadingSlowly || showStepsOnOpen || undefined}><summary className="cursor-pointer py-2 text-sm font-medium">查看文字步骤</summary>
                <ol className="list-decimal space-y-2 pl-6 text-sm leading-relaxed">{clip.steps.map((step,index) => <li key={index}>{step}</li>)}</ol></details>
            </> : <nav aria-label={topic === "canvas" ? "画布视频章节" : topic === "canvas-image-actions" ? "出图快捷实操视频章节" : "图片拆层与改图视频章节"} className="grid gap-4 sm:grid-cols-2">
                {Array.from(new Set(chapters.map(item => item.section))).map(section => <section key={section}>
                    <h3 className="border-b pb-1 text-sm font-semibold">{section}</h3>
                    {chapters.map((item, index) => item.section === section && <button key={item.id} type="button"
                        onClick={() => choose(index)} className="flex min-h-11 w-full items-center gap-2 rounded px-1 text-left text-sm hover:bg-muted focus-visible:outline">
                        <CirclePlay size={16} className="shrink-0" />{item.title}
                    </button>)}
                </section>)}
            </nav>}
        </div>
    </dialog>, document.body);
}
