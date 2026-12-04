import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { Alert, App, Button, InputNumber, Modal, Select, Slider } from "antd";
import {
    ArrowUpRight,
    Brush,
    Crop,
    Eraser,
    Grid2x2,
    MousePointer2,
    Redo2,
    RotateCw,
    Scaling,
    Square,
    Type,
    Undo2,
    ZoomIn,
    ZoomOut,
} from "lucide-react";
import { displayNotice } from "@/hooks/use-display-text";
import { useUiText } from "@/lib/i18n";
import { useAsyncAction } from "@/hooks/use-async-action";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { resolveImageUrl, uploadImage, type UploadedImage } from "@/services/image-storage";
import { canvasImageSource } from "@/lib/canvas/canvas-image-source";
import {
    editorDocumentSize,
    editorImageBlob,
    editorPoint,
    editorRect,
    editorSizeError,
    paintEditorMosaic,
    paintEditorMark,
    renderEditorDocument,
    type EditorPoint,
    type EditorRect,
    type EditorResizeMode,
    type ImageEditorOperation,
} from "@/lib/canvas/image-editor-document";
import {
    annotationBounds,
    annotationTransforms,
    hitsAnnotation,
    isAnnotation,
    translateAnnotation,
} from "@/lib/canvas/editor-annotation";
import { useImageEditorView } from "./use-image-editor-view";
import type { CanvasNodeData } from "@/types/canvas";
import "./image-editor.css";

const tools = [
    ["select", "选择", MousePointer2],
    ["crop", "裁剪", Crop],
    ["brush", "画笔", Brush],
    ["erase", "擦除像素", Eraser],
    ["arrow", "箭头", ArrowUpRight],
    ["rectangle", "矩形", Square],
    ["text", "文字", Type],
    ["eraseAnnotation", "橡皮擦", Eraser],
    ["mosaic", "马赛克", Grid2x2],
    ["resize", "尺寸", Scaling],
] as const;
type Tool = (typeof tools)[number][0];
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Handle = (typeof handles)[number] | "move" | "draw";
function handlePoint(r: EditorRect, handle: Handle) {
    return {
        x: r.x + r.width * (handle.includes("w") ? 0 : handle.includes("e") ? 1 : 0.5),
        y: r.y + r.height * (handle.includes("n") ? 0 : handle.includes("s") ? 1 : 0.5),
    };
}
type Gesture = {
    pointer: number;
    start: EditorPoint;
    end: EditorPoint;
    points: EditorPoint[];
    crop?: EditorRect;
    handle?: Handle;
    erased?: Set<number>;
    index?: number;
    endpoint?: "start" | "end";
};
const presets = [0.003, 0.006, 0.01];
const fonts = [0.025, 0.045, 0.075];
type Props = {
    node: CanvasNodeData;
    onClose: () => void;
    onConfirm: (image: UploadedImage) => Promise<void>;
    initialTool?: "select" | "erase";
    saveHint?: string;
    successMessage?: string;
    cancelDescription?: string;
};

export function CanvasImageEditorDialog({
    node,
    onClose,
    onConfirm,
    initialTool,
    saveHint,
    successMessage,
    cancelDescription,
}: Props) {
    const t = useUiText(),
        theme = canvasThemes[useThemeStore((s) => s.theme)];
    const { message, modal } = App.useApp();
    const { pending: saving, run } = useAsyncAction("canvas-image-edit:" + node.id);
    const [image, setImage] = useState<HTMLImageElement | null>(null),
        [error, setError] = useState(""),
        [reload, setReload] = useState(0);
    const [tool, setTool] = useState<Tool>(initialTool === "erase" ? "erase" : "crop"),
        [menu, setMenu] = useState(false);
    const [color, setColor] = useState("#d23d43"),
        [weight, setWeight] = useState(1),
        [font, setFont] = useState(1),
        [eraserWidth, setEraserWidth] = useState(12),
        [brushWidth, setBrushWidth] = useState<number | null>(null),
        [block, setBlock] = useState(12);
    const [history, setHistory] = useState<{ steps: ImageEditorOperation[][]; cursor: number }>({ steps: [[]], cursor: 0 });
    const ops = history.steps[history.cursor];
    const [selected, setSelected] = useState<number | null>(null),
        [draft, setDraft] = useState<EditorRect | null>(null);
    const [typing, setTyping] = useState<{ at: EditorPoint; text: string; index: number | null } | null>(null);
    const [resize, setResize] = useState<{ width: number | null; height: number | null } | null>(null),
        [resizeMode, setResizeMode] = useState<EditorResizeMode>("contain");
    const stage = useRef<HTMLDivElement>(null),
        base = useRef<HTMLCanvasElement | null>(null),
        overlay = useRef<HTMLCanvasElement>(null);
    const frame = useRef<number | null>(null);
    useEffect(
        () => () => {
            if (frame.current !== null) cancelAnimationFrame(frame.current);
        },
        [],
    );
    const gesture = useRef<Gesture | null>(null),
        uploaded = useRef<UploadedImage | null>(null);
    const [stageSize, setStageSize] = useState({ width: 700, height: 450 });
    const original = useMemo(() => ({ width: image?.naturalWidth || 1, height: image?.naturalHeight || 1 }), [image]);
    const size = useMemo(() => editorDocumentSize(original, ops), [original, ops]);
    const matrices = useMemo(() => annotationTransforms(ops, original), [ops, original]);
    const full = { x: 0, y: 0, ...size },
        crop = draft || full;
    const changedCrop = !!draft && (crop.x !== 0 || crop.y !== 0 || crop.width !== size.width || crop.height !== size.height);
    const selectedOp = selected === null ? undefined : ops[selected];
    const current = selectedOp && isAnnotation(selectedOp) ? selectedOp : null;
    const kind = tool === "select" && current ? current.kind : tool;
    const long = Math.max(size.width, size.height);
    const penWidth = brushWidth ?? Math.max(1, Math.round(long * presets[1]));
    useEffect(() => {
        let active = true;
        setError("");
        void (async () => {
            const url = await resolveImageUrl(node.metadata?.storageKey, canvasImageSource(node.metadata));
            if (!url) throw Error("原图不存在");
            const source = new Image();
            source.crossOrigin = "anonymous";
            source.src = url;
            try {
                await source.decode();
            } catch {
                throw Error("图片读取失败，可能已失效或不允许跨域读取。请重试，或下载后重新上传。");
            }
            const issue = editorSizeError({ width: source.naturalWidth, height: source.naturalHeight });
            if (issue) throw Error(issue);
            if (active) setImage(source);
        })().catch((e) => {
            if (active) setError(String(e.message || e));
        });
        return () => {
            active = false;
        };
    }, [node.id, node.metadata?.storageKey, node.metadata?.content, node.metadata?.serverAssetId, reload]);
    useEffect(() => {
        const el = stage.current;
        if (!el) return;
        const observer = new ResizeObserver(() => setStageSize({ width: el.clientWidth, height: el.clientHeight }));
        observer.observe(el);
        return () => observer.disconnect();
    }, [image]);
    const rasterScale = useMemo(
        () =>
            1 /
            Math.max(
                1,
                ops.reduce(
                    (long, op) => (op.kind === "resize" ? Math.max(long, op.width, op.height) : long),
                    Math.max(original.width, original.height),
                ) / 3072,
            ),
        [ops, original],
    );
    const attach = useCallback(
        (canvas: HTMLCanvasElement | null) => {
            base.current = canvas;
            if (canvas && image) {
                try {
                    renderEditorDocument(canvas, image, ops, rasterScale);
                } catch {
                    setError("图片渲染失败，请缩小尺寸后重试");
                }
            }
        },
        [image, ops, rasterScale],
    );
    function clearGesture() {
        if (frame.current !== null) {
            cancelAnimationFrame(frame.current);
            frame.current = null;
        }
        if (gesture.current?.crop) setDraft(gesture.current.crop);
        gesture.current = null;
        const el = overlay.current;
        const ctx = el?.getContext("2d");
        if (el && ctx) {
            ctx.resetTransform();
            ctx.clearRect(0, 0, el.width, el.height);
        }
        if (base.current) base.current.style.visibility = "";
    }
    const viewport = useImageEditorView(stage, clearGesture, !!image);
    const scale =
        Math.max(0.01, Math.min((stageSize.width - 24) / size.width, (stageSize.height - 24) / size.height, 1)) * viewport.view.zoom;
    function record(next: ImageEditorOperation[]) {
        uploaded.current = null;
        setHistory((h) => ({ steps: [...h.steps.slice(0, h.cursor + 1), next], cursor: h.cursor + 1 }));
    }
    function replace(index: number, op: ImageEditorOperation) {
        record(ops.map((o, i) => (i === index ? op : o)));
    }
    function travel(dir: number) {
        clearGesture();
        setDraft(null);
        setSelected(null);
        setTyping(null);
        setResize(null);
        uploaded.current = null;
        setHistory((h) => ({ ...h, cursor: clamp(h.cursor + dir, 0, h.steps.length - 1) }));
    }
    function withText() {
        if (!typing?.text.trim()) return ops;
        if (typing.index !== null) {
            const index = typing.index;
            return ops.map((o, i) => (i === index && o.kind === "text" ? { ...o, text: typing.text.trim() } : o));
        }
        return [
            ...ops,
            {
                kind: "text" as const,
                at: typing.at,
                text: typing.text.trim(),
                color,
                width: 1,
                fontSize: Math.max(1, Math.round(long * fonts[font])),
            },
        ];
    }
    function pendingOps() {
        let next = withText();
        if (changedCrop) next = [...next, { kind: "crop", rect: crop }];
        return next;
    }
    function applyDraft() {
        const next = pendingOps();
        if (next !== ops) record(next);
        setDraft(null);
        setTyping(null);
    }
    function choose(id: Tool) {
        clearGesture();
        applyDraft();
        setTool(id);
        setSelected(null);
        setMenu(false);
    }
    function remove() {
        if (selected === null) return;
        record(ops.filter((_, i) => i !== selected));
        setSelected(null);
    }
    const dirty = history.cursor > 0 || changedCrop || Boolean(typing?.text.trim());
    function close() {
        if (saving) return;
        if (!dirty) {
            onClose();
            return;
        }
        modal.confirm({
            title: t("放弃这次图片编辑？"),
            content: t(cancelDescription || "画布上的图片不会改变，面板内未保存的修改将丢弃。"),
            okText: t("放弃修改"),
            cancelText: t("继续编辑"),
            onOk: onClose,
        });
    }
    function save() {
        void run(async () => {
            if (!image || !dirty || gesture.current) return;
            const next = pendingOps();
            if (next !== ops) {
                record(next);
                setDraft(null);
                setTyping(null);
            }
            if (!uploaded.current) {
                const canvas = document.createElement("canvas");
                try {
                    renderEditorDocument(canvas, image, next);
                    uploaded.current = await uploadImage(
                        await editorImageBlob(
                            canvas,
                            next.some((o) => isAnnotation(o) || o.kind === "erase") ? "image/png" : node.metadata?.mimeType,
                        ),
                    );
                } finally {
                    canvas.width = canvas.height = 0;
                }
            }
            await onConfirm(uploaded.current);
            onClose();
            message.success(displayNotice(t(successMessage || "编辑结果已另存为新版本，原图保留")));
        });
    }
    function point(e: PointerEvent<HTMLCanvasElement>) {
        return editorPoint({ x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect(), size);
    }
    function local(index: number, p: EditorPoint) {
        return matrices[index].inverse().transformPoint(p);
    }
    function hit(p: EditorPoint, excluded?: Set<number>) {
        const ctx = overlay.current?.getContext("2d");
        if (!ctx) return -1;
        return ops.findLastIndex(
            (o, i) =>
                !excluded?.has(i) && isAnnotation(o) &&
                hitsAnnotation(o, local(i, p), 6 / (scale * Math.max(0.001, Math.hypot(matrices[i].a, matrices[i].b))), ctx),
        );
    }
    function cropHandle(p: EditorPoint): Handle {
        const dx = 9 / scale,
            dy = 9 / scale;
        const x = Math.abs(p.x - crop.x) < dx ? "w" : Math.abs(p.x - crop.x - crop.width) < dx ? "e" : "";
        const y = Math.abs(p.y - crop.y) < dy ? "n" : Math.abs(p.y - crop.y - crop.height) < dy ? "s" : "";
        return (
            ((y + x) as Handle) ||
            (changedCrop && p.x >= crop.x && p.x <= crop.x + crop.width && p.y >= crop.y && p.y <= crop.y + crop.height
                ? "move"
                : "draw")
        );
    }
    function resizedCrop(g: Gesture) {
        const r = g.crop!,
            h = g.handle!,
            p = g.end;
        if (h === "draw") return editorRect(g.start, p, size);
        const dx = Math.round(p.x - g.start.x),
            dy = Math.round(p.y - g.start.y);
        if (h === "move") return { ...r, x: clamp(r.x + dx, 0, size.width - r.width), y: clamp(r.y + dy, 0, size.height - r.height) };
        const x = h.includes("w") ? clamp(r.x + dx, 0, r.x + r.width - 1) : r.x,
            y = h.includes("n") ? clamp(r.y + dy, 0, r.y + r.height - 1) : r.y;
        return {
            x,
            y,
            width: (h.includes("e") ? clamp(r.x + r.width + dx, x + 1, size.width) : r.x + r.width) - x,
            height: (h.includes("s") ? clamp(r.y + r.height + dy, y + 1, size.height) : r.y + r.height) - y,
        };
    }
    function editOp(g: Gesture): ImageEditorOperation {
        if (g.index !== undefined) {
            const op = ops[g.index],
                p = local(g.index, g.end),
                start = local(g.index, g.start);
            if (op.kind === "rectangle" && g.handle) {
                const h = g.handle;
                const x = Math.min(op.start.x, op.end.x),
                    y = Math.min(op.start.y, op.end.y);
                const right = Math.max(op.start.x, op.end.x),
                    bottom = Math.max(op.start.y, op.end.y);
                return {
                    ...op,
                    start: {
                        x: h.includes("w") ? Math.min(right - 1, x + p.x - start.x) : x,
                        y: h.includes("n") ? Math.min(bottom - 1, y + p.y - start.y) : y,
                    },
                    end: {
                        x: h.includes("e") ? Math.max(x + 1, right + p.x - start.x) : right,
                        y: h.includes("s") ? Math.max(y + 1, bottom + p.y - start.y) : bottom,
                    },
                };
            }
            if (op.kind === "arrow" && g.endpoint) return { ...op, [g.endpoint]: { x: p.x, y: p.y } };
            if (!isAnnotation(op)) throw Error("标注不存在");
            return translateAnnotation(op, p.x - start.x, p.y - start.y);
        }
        if (tool === "mosaic") return { kind: "mosaic", rect: editorRect(g.start, g.end, size), blockSize: block };
        if (tool === "brush" || tool === "erase")
            return { kind: tool, points: g.points, width: tool === "erase" ? eraserWidth : penWidth, color };
        return {
            kind: tool === "arrow" ? "arrow" : "rectangle",
            start: g.start,
            end: g.end,
            width: Math.max(1, long * presets[weight]),
            color,
        };
    }
    function eraseAlong(g: Gesture, end: EditorPoint, first = false) {
        const erased = g.erased!;
        const steps = Math.ceil(Math.hypot(end.x - g.end.x, end.y - g.end.y) * scale / 6);
        const before = erased.size;
        for (let i = first ? 0 : 1; i <= steps; i++) {
            const t = steps ? i / steps : 0;
            const index = hit({ x: g.end.x + (end.x - g.end.x) * t, y: g.end.y + (end.y - g.end.y) * t }, erased);
            if (index >= 0) erased.add(index);
        }
        g.end = end;
        return erased.size !== before;
    }
    function down(e: PointerEvent<HTMLCanvasElement>) {
        if (!image || saving || gesture.current || e.button !== 0 || tool === "resize") return;
        e.preventDefault();
        e.currentTarget.focus({ preventScroll: true });
        const p = point(e);
        if (tool === "text") {
            gesture.current = { start: p, end: p, pointer: e.pointerId, points: [p] };
            e.currentTarget.setPointerCapture(e.pointerId);
            return;
        }
        const g: Gesture = { start: p, end: p, points: [p], pointer: e.pointerId };
        if (tool === "crop") {
            g.crop = crop;
            g.handle = cropHandle(p);
        }
        if (tool === "select") {
            const i = hit(p);
            if (i !== -1) {
                setSelected(i);
                g.index = i;
                const o = ops[i];
                if (o.kind === "rectangle" && i === selected && tool === "select") {
                    const r = annotationBounds(o, overlay.current!.getContext("2d")!);
                    g.handle = handles.find((handle) => {
                        const q = matrices[i].transformPoint(handlePoint(r, handle));
                        return Math.hypot(q.x - p.x, q.y - p.y) < 9 / scale;
                    });
                }
                if (o.kind === "arrow") {
                    for (const k of ["start", "end"] as const) {
                        const a = matrices[i].transformPoint(o[k]);
                        if (Math.hypot(a.x - p.x, a.y - p.y) < 9 / scale) g.endpoint = k;
                    }
                }
            } else {
                setSelected(null);
                return;
            }
        }
        if (tool === "eraseAnnotation") {
            g.erased = new Set();
            if (eraseAlong(g, p, true)) drawPreview(g);
        }
        gesture.current = g;
        e.currentTarget.setPointerCapture(e.pointerId);
    }
    function move(e: PointerEvent<HTMLCanvasElement>) {
        const g = gesture.current;
        if (!g || g.pointer !== e.pointerId) return;
        if (g.erased) {
            if (!eraseAlong(g, point(e))) return;
        } else g.end = point(e);
        if (tool === "text") return;
        if (g.crop) {
            setDraft(resizedCrop(g));
            return;
        }
        if (tool === "brush" || tool === "erase") g.points.push(g.end);
        if (frame.current !== null) return;
        frame.current = requestAnimationFrame(() => {
            frame.current = null;
            drawPreview(g);
        });
    }
    function drawPreview(g: Gesture) {
        const el = overlay.current,
            ctx = el?.getContext("2d");
        if (!el || !ctx || !base.current || !image) return;
        if (g.erased) {
            renderEditorDocument(el, image, ops.filter((_, i) => !g.erased!.has(i)), rasterScale);
            base.current.style.visibility = "hidden";
            return;
        }
        const op = editOp(g);
        if (g.index !== undefined) {
            renderEditorDocument(
                el,
                image,
                ops.map((o, i) => (i === g.index ? op : o)),
                rasterScale,
            );
            base.current.style.visibility = "hidden";
            return;
        }
        ctx.setTransform(el.width / size.width, 0, 0, el.height / size.height, 0, 0);
        ctx.clearRect(0, 0, size.width, size.height);
        if (op.kind === "mosaic") paintEditorMosaic(ctx, base.current, op, size);
        else if (isAnnotation(op) || op.kind === "erase") {
            if (op.kind === "erase") {
                ctx.drawImage(base.current, 0, 0, size.width, size.height);
                base.current.style.visibility = "hidden";
            }
            paintEditorMark(ctx, op);
        }
    }
    function up(e: PointerEvent<HTMLCanvasElement>) {
        const g = gesture.current;
        if (!g || g.pointer !== e.pointerId) return;
        if (g.erased) {
            eraseAlong(g, point(e));
            if (g.erased.size) record(ops.filter((_, i) => !g.erased!.has(i)));
            clearGesture();
            return;
        }
        g.end = point(e);
        if (tool === "text") {
            clearGesture();
            if (typing) applyDraft();
            setTyping({ at: g.start, text: "", index: null });
            return;
        }
        if (g.crop) {
            const rect = resizedCrop(g);
            clearGesture();
            if (Math.hypot(g.end.x - g.start.x, g.end.y - g.start.y) > 1 / scale) setDraft(rect);
            return;
        }
        if (tool === "brush" || tool === "erase") g.points.push(g.end);
        if (tool === "brush" || tool === "erase" || Math.hypot(g.end.x - g.start.x, g.end.y - g.start.y) > 1 / scale) {
            const op = editOp(g);
            if (g.index === undefined) {
                record([...ops, op]);
                if (tool === "rectangle") setSelected(ops.length);
            } else replace(g.index, op);
        }
        clearGesture();
    }
    function style(patch: { color?: string; width?: number; fontSize?: number; blockSize?: number }) {
        if (!current || selected === null) return;
        replace(selected, { ...current, ...patch });
    }
    const ctx = overlay.current?.getContext("2d");
    const matrix = selected === null ? null : matrices[selected];
    function projectedBounds() {
        if (!ctx || !matrix || !current) return null;
        const r = annotationBounds(current, ctx),
            a = matrix.transformPoint(r),
            b = matrix.transformPoint({ x: r.x + r.width, y: r.y + r.height });
        return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
    }
    const bounds = tool === "crop" ? crop : projectedBounds();
    const objectHandles =
        matrix && current && ctx && tool === "select"
            ? (current.kind === "arrow"
                  ? [current.start, current.end]
                  : current.kind === "rectangle"
                    ? handles.map((h) => handlePoint(annotationBounds(current, ctx), h))
                    : []
              ).map((p) => matrix.transformPoint(p))
            : [];
    const secondary = !["crop", "brush", "erase"].includes(tool);
    const selectedLabel = tools.find((v) => v[0] === tool)![1];
    const outputSize = resize || size;
    const resizeIssue = editorSizeError({ width: outputSize.width || 0, height: outputSize.height || 0 });
    const textAt = typing && (typing.index === null ? typing.at : matrices[typing.index].transformPoint(typing.at));
    return (
        <Modal
            open
            title={t("编辑图片")}
            centered
            width="min(1320px, 98vw)"
            onCancel={close}
            keyboard={false}
            mask={{ closable: false }}
            closable={!saving}
            footer={null}
            destroyOnHidden
        >
            <div
                className="v2-editor"
                style={
                    {
                        "--ed-border": theme.node.stroke,
                        "--ed-panel": theme.node.panel,
                        "--ed-muted": theme.node.muted,
                        "--ed-paper": theme.canvas.background,
                        "--ed-accent": theme.canvas.selectionStroke,
                        "--ed-active": theme.canvas.selectionFill,
                        color: theme.node.text,
                    } as CSSProperties
                }
                onKeyDownCapture={(e) => {
                    if (e.nativeEvent.isComposing || saving) return;
                    if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        if (typing) setTyping(null);
                        else if (draft) setDraft(null);
                        else if (selected !== null) setSelected(null);
                        else if (menu) setMenu(false);
                        else close();
                        return;
                    }
                    if ((e.target as Element).closest("input,textarea,[contenteditable=true]")) return;
                    if ((e.ctrlKey || e.metaKey) && ["z", "y"].includes(e.key.toLowerCase())) {
                        e.preventDefault();
                        e.stopPropagation();
                        travel(e.shiftKey || e.key.toLowerCase() === "y" ? 1 : -1);
                    }
                    if (e.key === "Delete" && selected !== null) {
                        e.stopPropagation();
                        remove();
                    }
                    if (e.key === "Enter" && changedCrop) {
                        e.preventDefault();
                        applyDraft();
                    }
                }}
            >
                <header>
                    <span>{image ? size.width + " × " + size.height + " px" : t("读取图片中")}</span>
                    <Button
                        aria-label={t("撤销图片编辑")}
                        disabled={!history.cursor || saving}
                        icon={<Undo2 />}
                        onClick={() => travel(-1)}
                    />
                    <Button
                        aria-label={t("重做图片编辑")}
                        disabled={history.cursor === history.steps.length - 1 || saving}
                        icon={<Redo2 />}
                        onClick={() => travel(1)}
                    />
                    <Button type="primary" loading={saving} disabled={!dirty || !!error || !image} onClick={save}>
                        {t(saveHint ? "确定并保存" : "保存为新版本")}
                    </Button>
                </header>
                {error && (
                    <Alert
                        type="error"
                        message={error}
                        action={<Button onClick={() => setReload((v) => v + 1)}>{t("重试")}</Button>}
                    />
                )}
                <div className="editor-work" inert={saving || !image}>
                    <nav aria-label={t("手动图片编辑工具")} data-menu={menu}>
                        {tools.map(([id, label, Icon]) => (
                            <button
                                key={id}
                                disabled={!image || saving}
                                data-secondary={!["crop", "brush", "erase"].includes(id)}
                                aria-pressed={tool === id}
                                onClick={() => choose(id)}
                            >
                                <Icon />
                                {t(label)}
                            </button>
                        ))}
                        <button className="editor-more" aria-expanded={menu} aria-pressed={secondary} onClick={() => setMenu(!menu)}>
                            {t(secondary ? selectedLabel : "标注 / 更多")} ▴
                        </button>
                    </nav>
                    <div
                        className="editor-stage"
                        ref={stage}
                        {...viewport.events}
                        style={{ cursor: viewport.space ? "grab" : undefined }}
                    >
                        {image && (
                            <div
                                className="editor-sheet"
                                style={{
                                    width: size.width * scale,
                                    height: size.height * scale,
                                    left: "calc(50% + " + viewport.view.x + "px)",
                                    top: "calc(50% + " + viewport.view.y + "px)",
                                }}
                            >
                                <canvas ref={attach} aria-label={t("编辑图片预览")} />
                                <canvas
                                    ref={overlay}
                                    width={Math.max(1, Math.round(size.width * rasterScale))}
                                    height={Math.max(1, Math.round(size.height * rasterScale))}
                                    tabIndex={0}
                                    aria-label={t("图片编辑画布")}
                                    style={{
                                        cursor: viewport.space
                                            ? "grab"
                                            : tool === "text"
                                              ? "text"
                                              : tool === "select"
                                                ? "default"
                                                : "crosshair",
                                    }}
                                    onPointerDown={down}
                                    onPointerMove={move}
                                    onPointerUp={up}
                                    onPointerCancel={clearGesture}
                                />
                                {bounds && (
                                    <div
                                        className="editor-bounds"
                                        aria-label={t(
                                            tool === "crop" ? "裁剪框" : current?.kind === "rectangle" ? "选中的矩形标注" : "选中标注",
                                        )}
                                        style={{
                                            left: bounds.x * scale,
                                            top: bounds.y * scale,
                                            width: bounds.width * scale,
                                            height: bounds.height * scale,
                                            boxShadow: tool === "crop" ? "0 0 0 100vmax #0005" : undefined,
                                        }}
                                    >
                                        {tool === "crop" &&
                                            handles.map((h) => (
                                                <i
                                                    key={h}
                                                    style={{
                                                        left: h.includes("w") ? "0%" : h.includes("e") ? "100%" : "50%",
                                                        top: h.includes("n") ? "0%" : h.includes("s") ? "100%" : "50%",
                                                    }}
                                                />
                                            ))}
                                    </div>
                                )}
                                {objectHandles.map((p, i) => (
                                    <i key={i} className="editor-object-handle" style={{ left: p.x * scale, top: p.y * scale }} />
                                ))}
                                {typing && textAt && (
                                    <div
                                        className="editor-text"
                                        style={{
                                            left: clamp(textAt.x * scale, 0, Math.max(0, size.width * scale - 160)),
                                            top: clamp(textAt.y * scale, 0, Math.max(0, size.height * scale - 90)),
                                        }}
                                    >
                                        <textarea
                                            autoFocus
                                            aria-label={t("标注文字")}
                                            maxLength={500}
                                            value={typing.text}
                                            onChange={(e) => setTyping({ ...typing, text: e.target.value })}
                                            onKeyDown={(e) => {
                                                if (!e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey) && e.key === "Enter")
                                                    applyDraft();
                                            }}
                                        />
                                        <Button size="small" onClick={applyDraft}>
                                            {t("完成文字")}
                                        </Button>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                    <aside>
                        <h3>{t(selectedLabel)}</h3>
                        {tool === "eraseAnnotation" && <p>{t("点按或拖过标注即可擦除，底图保留。")}</p>}
                        {tool === "crop" && (
                            <>
                                <p>{t("拖边角调整范围，拖框内移动选区。")}</p>
                                <span>
                                    {crop.width} × {crop.height} px
                                </span>
                                <Button disabled={!changedCrop || saving} onClick={applyDraft}>
                                    {t("应用裁剪")}
                                </Button>
                            </>
                        )}
                        {tool === "select" && !current && <p>{t("点击本次添加的标注，可移动、修改或删除。")}</p>}
                        {(kind === "rectangle" || kind === "arrow" || kind === "text" || kind === "brush") && (
                            <label>
                                {t("颜色")}{" "}
                                <span className="editor-swatches">
                                    {["#d23d43", "#1c875a", "#236bd6", "#efb620"].map((swatch, i) => (
                                        <button
                                            type="button"
                                            key={swatch}
                                            aria-label={t(["红色", "绿色", "蓝色", "黄色"][i])}
                                            style={{ background: swatch }}
                                            onClick={() => {
                                                setColor(swatch);
                                                style({ color: swatch });
                                            }}
                                        />
                                    ))}
                                </span>
                                <input
                                    type="color"
                                    aria-label={t("绘制颜色")}
                                    value={current && "color" in current ? current.color : color}
                                    onChange={(e) => {
                                        setColor(e.target.value);
                                        style({ color: e.target.value });
                                    }}
                                />
                            </label>
                        )}
                        {(kind === "rectangle" || kind === "arrow" || kind === "brush" || kind === "text") && (
                            <div>
                                {t(kind === "text" ? "字号" : "线宽")}{" "}
                                <div className="editor-options">
                                    {(kind === "text" ? fonts : presets).map((ratio, i) => {
                                        const val = Math.max(1, Math.round(long * ratio));
                                        const active =
                                            current && "width" in current
                                                ? Math.abs(
                                                      (current.kind === "text" ? current.fontSize : current.width) - long * ratio,
                                                  ) < 1
                                                : kind === "brush"
                                                  ? penWidth === val
                                                  : i === (kind === "text" ? font : weight);
                                        return (
                                            <button
                                                key={ratio}
                                                aria-pressed={active}
                                                title={val + " px"}
                                                onClick={() => {
                                                    if (kind === "text") {
                                                        setFont(i);
                                                        style({ fontSize: val });
                                                    } else {
                                                        if (kind === "brush") setBrushWidth(val);
                                                        else setWeight(i);
                                                        style({ width: Math.max(1, long * ratio) });
                                                    }
                                                }}
                                            >
                                                {t((kind === "text" ? ["小", "中", "大"] : ["细", "中", "粗"])[i])}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                        {(kind === "brush" || kind === "erase" || kind === "mosaic") && (
                            <label>
                                {t(kind === "mosaic" ? "色块" : "笔宽")}{" "}
                                <Slider
                                    min={1}
                                    max={kind === "brush" ? Math.max(80, Math.ceil(long * 0.01)) : 80}
                                    value={
                                        current?.kind === "brush"
                                            ? current.width
                                            : current?.kind === "mosaic"
                                              ? current.blockSize
                                              : kind === "mosaic"
                                                ? block
                                                : kind === "brush"
                                                  ? penWidth
                                                  : eraserWidth
                                    }
                                    onChange={(v) => {
                                        if (kind === "mosaic") {
                                            setBlock(v);
                                            style({ blockSize: v });
                                        } else {
                                            if (kind === "brush") setBrushWidth(v);
                                            else setEraserWidth(v);
                                            style({ width: v });
                                        }
                                    }}
                                />
                            </label>
                        )}
                        {tool === "text" && <p>{t("点图片输入文字，完成后可用选择工具改字。")}</p>}
                        {current && (
                            <>
                                {current.kind === "text" && (
                                    <Button onClick={() => setTyping({ at: current.at, text: current.text, index: selected })}>
                                        {t("修改文字")}
                                    </Button>
                                )}
                                <Button danger onClick={remove}>
                                    {t("删除这条标注")}
                                </Button>
                            </>
                        )}
                        {tool === "select" && (
                            <Button
                                disabled={!ops.some(isAnnotation)}
                                onClick={() => {
                                    record(ops.filter((o) => !isAnnotation(o)));
                                    setSelected(null);
                                }}
                            >
                                {t("清空全部标注")}
                            </Button>
                        )}
                        {tool === "resize" && (
                            <>
                                <label>
                                    {t("宽度")}{" "}
                                    <InputNumber
                                        min={1}
                                        max={8192}
                                        aria-label={t("图片宽度（像素）")}
                                        value={outputSize.width}
                                        onChange={(width) => setResize({ ...outputSize, width })}
                                    />
                                </label>
                                <label>
                                    {t("高度")}{" "}
                                    <InputNumber
                                        min={1}
                                        max={8192}
                                        aria-label={t("图片高度（像素）")}
                                        value={outputSize.height}
                                        onChange={(height) => setResize({ ...outputSize, height })}
                                    />
                                </label>
                                <Select
                                    value={resizeMode}
                                    onChange={setResizeMode}
                                    options={[
                                        { value: "contain", label: t("完整保留 · 透明留边") },
                                        { value: "cover", label: t("填满画面 · 居中裁剪") },
                                        { value: "stretch", label: t("拉伸变形") },
                                    ]}
                                />
                                {resizeIssue && <span>{t(resizeIssue)}</span>}
                                <Button
                                    disabled={
                                        !!resizeIssue || !resize || (resize.width === size.width && resize.height === size.height)
                                    }
                                    onClick={() => {
                                        record([
                                            ...ops,
                                            { kind: "resize", width: outputSize.width!, height: outputSize.height!, mode: resizeMode },
                                        ]);
                                        setResize(null);
                                    }}
                                >
                                    {t("应用尺寸")}
                                </Button>
                            </>
                        )}
                        {(tool === "resize" || tool === "crop") && (
                            <Button
                                icon={<RotateCw />}
                                onClick={() => {
                                    record([...pendingOps(), { kind: "rotate" }]);
                                    setDraft(null);
                                    setResize(null);
                                }}
                            >
                                {t("旋转 90°")}
                            </Button>
                        )}
                    </aside>
                </div>
                <footer>
                    <span>{t(saveHint || "另存为新版本节点 · 原图保留")}</span>
                    <div>
                        <Button aria-label={t("缩小编辑预览")} icon={<ZoomOut />} onClick={() => viewport.zoomBy(0.8)} />
                        {Math.round(scale * 100)}%
                        <Button aria-label={t("放大编辑预览")} icon={<ZoomIn />} onClick={() => viewport.zoomBy(1.25)} />
                        <Button onClick={viewport.fit}>{t("适应画面")}</Button>
                        <Button onClick={close} disabled={saving}>
                            {t("取消")}
                        </Button>
                    </div>
                </footer>
            </div>
        </Modal>
    );
}
