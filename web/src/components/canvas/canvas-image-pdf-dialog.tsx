import { TutorialButton } from "@/components/tutorials/tutorial-button";
import { displayNotice } from "@/hooks/use-display-text";
import { useUiText, uiText } from "@/lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Empty, Input, Modal, Progress, Radio, theme, Tooltip } from "antd";
import { ArrowDown, ArrowUp, FileDown } from "lucide-react";

import { CanvasPersistedMediaPreview } from "@/components/canvas/canvas-persisted-media-preview";
import { canvasImageExportStem } from "@/lib/canvas/canvas-image-filename";
import { CANVAS_IMAGE_PDF_LIMITS, canvasImageExportSelection, createCanvasImagePdfExport, type CanvasImagePdfMode, type CanvasImagePdfProgress } from "@/lib/canvas/canvas-image-pdf";
import type { CanvasNodeData } from "@/types/canvas";

export type CanvasImagePdfDialogProps = { nodes: CanvasNodeData[]; defaultSelectedIds?: string[]; defaultName?: string; defaultMode?: CanvasImagePdfMode; onClose: () => void };

export function CanvasImagePdfDialog({ nodes, defaultSelectedIds = [], defaultName = "图片集", defaultMode = "merged", onClose }: CanvasImagePdfDialogProps) {
    const t = useUiText();
    const { token } = theme.useToken();
    const { message } = App.useApp();
    const available = useMemo(() => canvasImageExportSelection(nodes), [nodes]);
    const byId = useMemo(() => new Map(available.map((node) => [node.id, node])), [available]);
    const initialIds = canvasImageExportSelection(nodes, defaultSelectedIds).map((node) => node.id);
    const [selectedIds, setSelectedIds] = useState<string[]>(() => initialIds.length ? initialIds : available.map((node) => node.id));
    const [setName, setSetName] = useState(defaultName);
    const [mode, setMode] = useState<CanvasImagePdfMode>(defaultMode);
    const [busy, setBusy] = useState(false);
    const exporting = useRef(false);
    const active = useRef(true);
    const job = useRef<AbortController | null>(null);
    const [error, setError] = useState("");
    const [progress, setProgress] = useState<CanvasImagePdfProgress | null>(null);
    const chosenIds = selectedIds.filter((id) => byId.has(id));
    const chosen = new Set(chosenIds);
    const ordered = [...chosenIds.map((id) => byId.get(id)!), ...available.filter((node) => !chosen.has(node.id))];
    const overLimit = chosenIds.length > CANVAS_IMAGE_PDF_LIMITS.images;
    const mediaIdentity = chosenIds.map(id => { const node = byId.get(id)!; return `${id}:${node.metadata?.storageKey || ""}:${node.metadata?.serverAssetId || ""}:${node.metadata?.content || ""}`; }).join("\n");
    const cancel = () => { job.current?.abort(); job.current = null; exporting.current = false; setBusy(false); setProgress(null); };
    const close = () => { cancel(); onClose(); };

    useEffect(() => {
        active.current = true;
        return () => { active.current = false; job.current?.abort(); job.current = null; };
    }, []);
    useEffect(() => { cancel(); }, [mediaIdentity]);

    const toggle = (id: string) => setSelectedIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
    const move = (id: string, delta: number) => setSelectedIds((current) => {
        const next = current.filter((value) => byId.has(value));
        const from = next.indexOf(id);
        const to = from + delta;
        if (from < 0 || to < 0 || to >= next.length) return next;
        [next[from], next[to]] = [next[to], next[from]];
        return next;
    });
    const exportImages = async () => {
        if (exporting.current) return;
        exporting.current = true;
        const controller = new AbortController(); job.current = controller;
        setBusy(true);
        setError("");
        try {
            const { saveAs } = await import("file-saver");
            const result = await createCanvasImagePdfExport({ nodes: chosenIds.map((id) => byId.get(id)!), setName, mode, signal: controller.signal, onProgress: (value) => { if (active.current && !controller.signal.aborted) setProgress(value); } });
            if (!active.current || controller.signal.aborted) return;
            saveAs(result.blob, result.fileName);
            void message.success(displayNotice(t("已导出 {value1} 张图片：{value2}", { value1: result.imageCount, value2: result.fileName })));
            onClose();
        } catch (cause) {
            if (active.current && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : "图片集导出失败，请重试");
        } finally {
            if (job.current === controller && active.current) {
                job.current = null; exporting.current = false;
                setBusy(false);
                setProgress(null);
            }
        }
    };

    return (
        <Modal title={t("导出图片集")} open onCancel={close} width={720} centered destroyOnHidden footer={
            <div className="flex flex-wrap items-center justify-between gap-3">
                <span style={{ color: token.colorTextSecondary }} className="text-sm">{chosenIds.length} {t(" 张图片 ·")}{mode === "merged" ? t("1 个多页 PDF") : mode === "separate" ? t("{value1} 个单页 PDF（ZIP）", { value1: chosenIds.length }) : mode === "images" ? t("原图 ZIP") : t("{value1} 图片 ZIP", { value1: mode.toUpperCase() })}</span>
                <div className="flex gap-2"><Button onClick={busy ? cancel : close}>{busy ? t("取消处理") : t("取消")}</Button><Button type="primary" icon={<FileDown size={16} />} loading={busy} disabled={!chosenIds.length || !setName.trim() || overLimit} onClick={() => void exportImages()}>{t("导出并下载")}</Button></div>
            </div>
        }>
            <div className="space-y-4 py-2">
                <TutorialButton topic="canvas-export" label="导出图片集" caption="导出教学" />
                <label className="block space-y-2"><span className="text-sm font-medium">{t("图片集名称")}</span><Input aria-label={t("图片集名称")} value={setName} maxLength={100} disabled={busy} onChange={(event) => setSetName(event.target.value)} placeholder={t("例如：秋冬印花方案")} /></label>
                <Radio.Group aria-label={t("图片集导出方式")} value={mode} disabled={busy} onChange={(event) => setMode(event.target.value)} className="flex flex-wrap gap-2" options={[{ value: "png", label: t("PNG 图片（ZIP）") }, { value: "jpg", label: t("JPG 图片（ZIP）") }, { value: "images", label: t("原图（ZIP）") }, { value: "merged", label: t("合并多页 PDF") }, { value: "separate", label: t("每张一个 PDF（ZIP）") }]} />
                <p className="text-xs leading-5" style={{ color: token.colorTextSecondary }}>{t("逐张导出所选图片，不会把整个画布合成一张图。按下方编号导出，勾选后可上移或下移。")}{mode === "images" ? t("保留原始图片格式与文件内容，按图片名称和版本命名，不压缩画质。") : mode === "png" || mode === "jpg" ? t("保持原图像素尺寸，不裁切。{value1}格式转换时，动态图仅导出静态画面。", { value1: mode === "png" ? uiText("PNG 保留已有透明区域。") : uiText("JPG 为高质量有损格式，透明区域填充白色，不保证逐像素一致。") }) : t("每张图独占一页，保持原图比例、不裁切；按 96 px = 72 pt 设置页面（超长图等比缩放）。PNG/JPEG 直接嵌入，其他格式转为静态 PNG。")}</p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium">{t("图片与导出顺序")}</span>
                    <div className="flex flex-wrap gap-1"><Button size="small" type="text" disabled={busy || !available.length} onClick={() => setSelectedIds([...chosenIds, ...available.filter((node) => !chosen.has(node.id)).map((node) => node.id)])}>{t("全选")}</Button><Button size="small" type="text" disabled={busy || !initialIds.length} onClick={() => setSelectedIds(initialIds)}>{t("仅画布已选")}</Button><Button size="small" type="text" disabled={busy || !chosenIds.length} onClick={() => setSelectedIds([])}>{t("清空")}</Button></div>
                </div>
                {available.length ? <div className="max-h-[38vh] space-y-1 overflow-y-auto pr-1" role="list" aria-label={t("图片导出顺序")}>
                    {ordered.map((node) => {
                        const index = chosenIds.indexOf(node.id);
                        const name = canvasImageExportStem(node);
                        return <div key={node.id} role="listitem" className="flex items-center gap-3 rounded-lg px-2 py-2" style={{ background: chosen.has(node.id) ? token.controlItemBgActive : token.colorFillQuaternary }}>
                            <Checkbox aria-label={t("选择 {value1}", { value1: name })} checked={chosen.has(node.id)} disabled={busy} onChange={() => toggle(node.id)} />
                            <span className="w-5 shrink-0 text-center text-xs tabular-nums" style={{ color: token.colorTextSecondary }}>{index >= 0 ? index + 1 : "—"}</span>
                            <CanvasPersistedMediaPreview kind="image" url={node.metadata?.content} storageKey={node.metadata?.storageKey} serverAssetId={node.metadata?.serverAssetId} alt={name} className="size-12 shrink-0 rounded object-contain" />
                            <Tooltip title={name}><span className="min-w-0 flex-1 truncate text-sm">{name}</span></Tooltip>
                            <div className="flex shrink-0"><Tooltip title={t("上移")}><Button size="small" type="text" aria-label={t("上移 {value1}", { value1: name })} icon={<ArrowUp size={15} />} disabled={busy || index <= 0} onClick={() => move(node.id, -1)} /></Tooltip><Tooltip title={t("下移")}><Button size="small" type="text" aria-label={t("下移 {value1}", { value1: name })} icon={<ArrowDown size={15} />} disabled={busy || index < 0 || index === chosenIds.length - 1} onClick={() => move(node.id, 1)} /></Tooltip></div>
                        </div>;
                    })}
                </div> : <Empty description={t("画布中暂无可导出的图片")} />}
                <p className="text-xs" style={{ color: token.colorTextSecondary }}>{t("每批最多 200 张、原图总大小 256 MB")}{mode !== "images" && t("，单张最多 2000 万像素")}{t("。逐张处理，导出不修改画布原图。")}</p>
                {overLimit && <Alert type="warning" showIcon title={t("每批最多导出 200 张图片，请减少选择")} />}
                {error && <Alert type="error" showIcon title={t("未完成导出")} description={error} />}
                {progress && <div aria-live="polite"><Progress percent={Math.round(progress.completed / progress.total * 100)} status="active" /><Tooltip title={progress.label}><p className="truncate text-xs">{progress.label}</p></Tooltip></div>}
            </div>
        </Modal>
    );
}
