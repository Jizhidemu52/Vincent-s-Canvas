import { useUiText } from "@/lib/i18n";
import { CirclePlay } from "lucide-react";
import { lazy, Suspense, useState } from "react";

const TutorialPlayer = lazy(() => import("./tutorial-player"));

export function TutorialButton({ topic, label, caption }: { topic: string; label: string; caption?: string }) {
    const [open, setOpen] = useState(false);
    const t = useUiText();
    const name = t("{label}操作教学", { label: t(label) });
    return <>
        <button type="button" aria-label={name} title={name} aria-haspopup="dialog" onClick={() => setOpen(true)}
            className={caption ? "inline-flex min-h-11 items-center gap-1.5 rounded px-2 text-sm hover:bg-muted" : "grid size-9 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground max-md:size-11"}><CirclePlay size={16}/>{caption && t(caption)}</button>
        {open && <Suspense fallback={null}><TutorialPlayer topic={topic} onClose={() => setOpen(false)} /></Suspense>}
    </>;
}
