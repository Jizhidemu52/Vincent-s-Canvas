import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import type { EditorPoint } from "@/lib/canvas/image-editor-document";

type View = { zoom: number; x: number; y: number };
const fit: View = { zoom: 1, x: 0, y: 0 };
function reposition(view: View, from: EditorPoint, to: EditorPoint, factor: number): View {
    const zoom = Math.max(0.25, Math.min(16, view.zoom * factor));
    return { zoom, x: to.x - ((from.x - view.x) * zoom) / view.zoom, y: to.y - ((from.y - view.y) * zoom) / view.zoom };
}

export function useImageEditorView(stage: RefObject<HTMLDivElement | null>, cancelGesture: () => void, ready: boolean) {
    const [view, setView] = useState(fit);
    const [space, setSpace] = useState(false);
    const points = useRef(new Map<number, EditorPoint>());
    const navigating = useRef(false);
    const cancel = useRef(cancelGesture);
    useLayoutEffect(() => {
        cancel.current = cancelGesture;
    });
    const relative = (x: number, y: number) => {
        const rect = stage.current!.getBoundingClientRect();
        return { x: x - rect.left - rect.width / 2, y: y - rect.top - rect.height / 2 };
    };
    useEffect(() => {
        const el = stage.current;
        if (!el || !ready) return;
        const wheel = (event: WheelEvent) => {
            event.preventDefault();
            const p = relative(event.clientX, event.clientY);
            if (!points.current.size) setView((v) => reposition(v, p, p, Math.exp(-Math.sign(event.deltaY) * 0.15)));
        };
        const key = (event: KeyboardEvent) => {
            if (event.code !== "Space") return;
            if (event.type === "keyup") {
                setSpace(false);
                return;
            }
            if ((event.target as Element)?.closest("input,textarea,[contenteditable=true]")) return;
            if ((event.target as Element)?.closest("button") && !el.matches(":hover")) return;
            event.preventDefault();
            setSpace(event.type === "keydown");
        };
        const reset = () => {
            points.current.clear();
            navigating.current = false;
            setSpace(false);
            cancel.current();
        };
        el.addEventListener("wheel", wheel, { passive: false });
        window.addEventListener("keydown", key);
        window.addEventListener("keyup", key);
        window.addEventListener("blur", reset);
        return () => {
            el.removeEventListener("wheel", wheel);
            window.removeEventListener("keydown", key);
            window.removeEventListener("keyup", key);
            window.removeEventListener("blur", reset);
        };
    }, [stage, ready]);
    const finish = (e: PointerEvent) => {
        const wasNavigating = navigating.current;
        points.current.delete(e.pointerId);
        if (!points.current.size) navigating.current = false;
        if (wasNavigating) e.stopPropagation();
    };
    return {
        view,
        space,
        fit: () => setView(fit),
        zoomBy: (factor: number) => setView((v) => reposition(v, { x: 0, y: 0 }, { x: 0, y: 0 }, factor)),
        events: {
            onPointerDownCapture(e: PointerEvent<HTMLDivElement>) {
                if ((e.target as Element).closest("textarea,input,button")) return;
                points.current.set(e.pointerId, relative(e.clientX, e.clientY));
                if (e.target === e.currentTarget) e.currentTarget.setPointerCapture(e.pointerId);
                if (points.current.size >= 2 || space || e.button === 1 || navigating.current) {
                    navigating.current = true;
                    cancel.current();
                    for (const id of points.current.keys()) e.currentTarget.setPointerCapture(id);
                    e.preventDefault();
                    e.stopPropagation();
                }
            },
            onPointerMoveCapture(e: PointerEvent<HTMLDivElement>) {
                const previous = points.current.get(e.pointerId);
                if (!previous) return;
                const current = relative(e.clientX, e.clientY);
                points.current.set(e.pointerId, current);
                if (!navigating.current) return;
                e.stopPropagation();
                const other = [...points.current.entries()].find(([id]) => id !== e.pointerId)?.[1];
                if (other) {
                    const mid = (p: EditorPoint) => ({ x: (other.x + p.x) / 2, y: (other.y + p.y) / 2 });
                    const ratio =
                        Math.hypot(other.x - current.x, other.y - current.y) /
                        Math.max(1, Math.hypot(other.x - previous.x, other.y - previous.y));
                    setView((v) => reposition(v, mid(previous), mid(current), ratio));
                } else setView((v) => ({ ...v, x: v.x + current.x - previous.x, y: v.y + current.y - previous.y }));
            },
            onPointerUpCapture: finish,
            onPointerCancelCapture: finish,
        },
    };
}
