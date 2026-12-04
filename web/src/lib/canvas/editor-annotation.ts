import {
    editorResizeGeometry,
    type EditorPoint,
    type EditorRect,
    type EditorSize,
    type ImageEditorOperation,
    type ImageEditorMark,
} from "./image-editor-document";

export type Annotation = Exclude<ImageEditorMark, { kind: "erase" }> | Extract<ImageEditorOperation, { kind: "mosaic" }>;
export function isAnnotation(op: ImageEditorOperation): op is Annotation {
    return ["rectangle", "arrow", "text", "mosaic", "brush"].includes(op.kind);
}

export function annotationTransforms(ops: readonly ImageEditorOperation[], source: EditorSize) {
    let size = source;
    const transforms = ops.map((op) => {
        if (op.kind === "crop") {
            size = op.rect;
            return new DOMMatrix().translate(-op.rect.x, -op.rect.y);
        }
        if (op.kind === "rotate") {
            const matrix = new DOMMatrix().translate(size.height, 0).rotate(90);
            size = { width: size.height, height: size.width };
            return matrix;
        }
        if (op.kind === "resize") {
            const geometry = editorResizeGeometry(size, op, op.mode);
            size = op;
            return new DOMMatrix().translate(geometry.x, geometry.y).scale(geometry.scaleX, geometry.scaleY);
        }
        return null;
    });
    let matrix = new DOMMatrix();
    const result: DOMMatrix[] = [];
    for (let i = ops.length - 1; i >= 0; i--) {
        result[i] = matrix;
        if (transforms[i]) matrix = matrix.multiply(transforms[i]!);
    }
    return result;
}

export function annotationBounds(op: Annotation, context: CanvasRenderingContext2D): EditorRect {
    if (op.kind === "mosaic") return op.rect;
    if (op.kind === "text") {
        context.font = op.fontSize + 'px "Microsoft YaHei", sans-serif';
        const lines = op.text.split("\n");
        return {
            ...op.at,
            width: Math.max(1, ...lines.map((line) => context.measureText(line).width)),
            height: op.fontSize * 1.3 * lines.length,
        };
    }
    const points = op.kind === "brush" ? op.points : [op.start, op.end];
    let x = Infinity,
        y = Infinity,
        right = -Infinity,
        bottom = -Infinity;
    for (const point of points) {
        x = Math.min(x, point.x);
        y = Math.min(y, point.y);
        right = Math.max(right, point.x);
        bottom = Math.max(bottom, point.y);
    }
    return { x, y, width: right - x, height: bottom - y };
}

export function hitsAnnotation(op: Annotation, p: EditorPoint, tolerance: number, ctx: CanvasRenderingContext2D) {
    if (op.kind === "arrow" || op.kind === "brush") {
        const points = op.kind === "brush" ? op.points : [op.start, op.end];
        return points.some((b, i) => {
            const a = points[Math.max(0, i - 1)],
                dx = b.x - a.x,
                dy = b.y - a.y;
            const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
            return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) <= tolerance + op.width / 2;
        });
    }
    const r = annotationBounds(op, ctx);
    return p.x >= r.x - tolerance && p.x <= r.x + r.width + tolerance && p.y >= r.y - tolerance && p.y <= r.y + r.height + tolerance;
}

export function translateAnnotation(op: Annotation, dx: number, dy: number): Annotation {
    const move = (p: EditorPoint) => ({ x: p.x + dx, y: p.y + dy });
    if (op.kind === "mosaic") return { ...op, rect: { ...op.rect, ...move(op.rect) } };
    if (op.kind === "text") return { ...op, at: move(op.at) };
    if (op.kind === "brush") return { ...op, points: op.points.map(move) };
    return { ...op, start: move(op.start), end: move(op.end) };
}
