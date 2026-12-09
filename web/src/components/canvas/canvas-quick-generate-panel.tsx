import { TutorialButton } from "@/components/tutorials/tutorial-button";
import { CanvasEntryUsage } from "@/components/canvas/canvas-entry-usage";
import { ImageQualityTierPicker } from "@/components/image-quality-tier-picker";
import { Modal, Tooltip } from "antd";
import { NANO_BANANA_PARTS_PROMPT, nanoBananaQuickRequest, type NanoBananaQuickAction } from "../../../../shared/nano-banana-image-options";
import { buildDirectImagePrompt } from "@/lib/image-reference-prompt";
import { imageOptionValue, readImageOptions } from "@/lib/image-advanced-settings";
import { imageTaskParameters } from "@/services/api/image";
import { useUiText } from "@/lib/i18n";
import { PromptOptimizeButton } from "@/components/prompt-optimize-button";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Code2, Grid2X2, ImageIcon, Info, Layers, LayoutGrid, LoaderCircle, Plus, X } from "lucide-react";
import { Popover } from "radix-ui";
import { CanvasQuickReferenceTray } from "@/components/canvas/canvas-quick-reference-tray";
import { CanvasPromptField } from "./canvas-prompt-field";
import { CanvasMaskComposer, type PreparedCanvasMask } from "./canvas-mask-composer";
import type { CanvasImageMaskEditPayload } from "./canvas-node-mask-edit-dialog";
import type { CanvasNodeData } from "@/types/canvas";
import { CanvasQuickSettingsPopovers } from "@/components/canvas/canvas-quick-settings-popovers";
import { ModelPicker } from "@/components/model-picker";
import { canvasThemes } from "@/lib/canvas-theme";
import { canvasQuickGeneratePanelPropsEqual, type CanvasQuickGeneratePanelRenderState } from "@/lib/canvas/canvas-quick-generate-render-stability";
import { validateImageReferences } from "@/lib/image-reference-policy";
import { modelOptionName, type AiConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useBusinessConfigStore } from "@/stores/use-business-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { resolveCapabilityModel } from "@/lib/model-picker-options";
import { adaptImageModelSettings, imageModelProfile, imageModelSettingsError, imageReferenceSizeIsAutomatic, normalizeImageModelSettings } from "@/lib/image-model-settings";
import type { ReferenceImage } from "@/types/image";
import { canvasToolKey, useToolConfig, useToolEnabled } from "@/hooks/use-tool-config";
import { useImageDrop } from "@/hooks/use-image-drop";
import { CanvasGenerationRecordDetails } from "./canvas-generation-record-details";
import { useImageMentions } from "@/hooks/use-image-mentions";
import { quickMentionImages, quickMentionReferenceIndex } from "@/lib/canvas/canvas-quick-reference-mentions";

type CanvasQuickGeneratePanelProps = Omit<CanvasQuickGeneratePanelRenderState, "embedded" | "config" | "references"> & {
    embedded?: boolean;
    closing?: boolean;
    config: AiConfig;
    references: ReferenceImage[];
    maskDraft?: PreparedCanvasMask | null;
    onDiscardMask?: () => void;
    onSubmitMask?: (node: CanvasNodeData, payload: CanvasImageMaskEditPayload) => Promise<void>;
};

export const CanvasQuickGeneratePanel = memo(function CanvasQuickGeneratePanel({
    embedded = false, open, closing = false, promptRef, promptRevision, model, size, quality, count, imageOptions, references, running,
    config, onClose, maskDraft, onDiscardMask, onSubmitMask,
    onModelChange, onSizeChange, onQualityChange, onCountChange, onImageOptionsChange, onSettingsNormalize, onPickReferences, onRemoveReference,
    onClearReferences, onMoveReference, onReferenceRoleChange, onMissingConfig, onGenerate, positioned, onClearPosition,
    referenceScopeKey = "", referencesLoading = false, onAddReferenceFiles,
    sourceNode, derivatives, mentionImages, onAddMentionReference, onPromptChange, onRestorePrompt, onContinue, onRegenerate, onRestoreGeneration, onLocateDerivative,
}: CanvasQuickGeneratePanelProps) {
    const t = useUiText();
    const [optimizing, setOptimizing] = useState(false);
    const [prompt, setPrompt] = useState(promptRef.current);
    const [mentionError, setMentionError] = useState("");
    const [actionDraft, setActionDraft] = useState<{ scope: string; action?: NanoBananaQuickAction }>({ scope: "" });
    const [requestPreview, setRequestPreview] = useState<{ scope: string; text: string }>({ scope: "", text: "" });
    const [referenceHintOpen, setReferenceHintOpen] = useState(false);
    const panelRef = useRef<HTMLDivElement>(null);
    const wasOpen = useRef(open);
    useLayoutEffect(() => {
        const justClosed = wasOpen.current && !open;
        wasOpen.current = open;
        if (!justClosed) return;
        if (document.activeElement === document.body || panelRef.current?.contains(document.activeElement)) {
            document.querySelector<HTMLButtonElement>('.cw-dock [data-usage-control="canvas-tool.generate"]')?.focus({ preventScroll: true });
        }
    }, [open]);
    useEffect(() => setPrompt(promptRef.current), [promptRef, promptRevision]);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const models = useBusinessConfigStore((state) => state.models);
    const modelStatus = useBusinessConfigStore((state) => state.status);
    const role = useUserStore((state) => state.user?.role);
    const selectedModel = modelStatus === "ready" ? resolveCapabilityModel(config, "image", models, model) : "";
    const toolKey = canvasToolKey("image", references.length > 0, imageModelProfile(selectedModel || model, models, role).kind);
    const boundConfig = useToolConfig({ ...config, model: selectedModel }, toolKey);
    const availableModel = boundConfig.model;
    const toolEnabled = useToolEnabled(toolKey);
    const hasDraftInput = Boolean(prompt.trim() || references.length || sourceNode);
    useEffect(() => {
        if (!running && !hasDraftInput && modelStatus === "ready" && availableModel && model !== availableModel) onSettingsNormalize?.({ model: availableModel });
    }, [availableModel, hasDraftInput, model, modelStatus, onSettingsNormalize, running]);
    const profile = imageModelProfile(model || availableModel, models, role);
    const settings = normalizeImageModelSettings({ size, quality, count: String(count) }, profile);
    const activeQuality = settings.quality;
    const advancedConfig = { ...config, ...settings, imageOptions,
        systemPrompt: sourceNode?.metadata?.systemPrompt ?? sourceNode?.metadata?.generationRecord?.parameters.systemPrompt ?? config.systemPrompt };
    const actionScope = JSON.stringify([referenceScopeKey, model]);
    const supportsNanoReferences = !maskDraft && (profile.kind === "resolution-8k" || profile.kind === "resolution-4k") && model === availableModel && Boolean(availableModel);
    const supportsNanoActions = supportsNanoReferences && profile.kind === "resolution-8k";
    const transparent = supportsNanoActions && imageOptionValue(readImageOptions(imageOptions), "background", profile) === "transparent";
    const action = supportsNanoActions && actionDraft.scope === actionScope ? actionDraft.action : undefined;
    const setAction = (next?: NanoBananaQuickAction) => setActionDraft({ scope: actionScope, action: next });
    const extractingParts = action?.mode === "parts";
    const multiDisabled = activeQuality === "8k";
    const variantCount = action?.mode === "variants" ? action.count : 1;
    const actionError = extractingParts && references.length !== 1 ? t("请选择一张参考图。")
        : variantCount > 1 && multiDisabled ? t("8K 每次生成 1 张。多版出图可选 1K、2K 或 4K。") : "";
    const needsPrompt = profile.requiresPrompt && !extractingParts;
    const generate = () => onGenerate(action);
    const showRequestPreview = () => {
        try {
            const overrides = nanoBananaQuickRequest(action);
            const parameters: Record<string, unknown> = { ...imageTaskParameters(advancedConfig, profile, { referenceCount: references.length }), ...overrides };
            const { size, resolution, background, thinking_level, nsfw_check } = parameters;
            const text = [extractingParts ? NANO_BANANA_PARTS_PROMPT : "", prompt.trim()].filter(Boolean).join("\n\n");
            setRequestPreview({ scope: actionScope, text: JSON.stringify({
                prompt: buildDirectImagePrompt(advancedConfig, text, references),
                size: size || "auto", resolution: String(resolution || "1k").toUpperCase(),
                background: background || profile.modelDefaults?.background || "auto",
                thinking_level: thinking_level || "medium", n: variantCount,
                ...(typeof nsfw_check === "boolean" ? { nsfw_check } : {}),
                ...(references.length ? { references: references.map((reference, index) => ({ image: index + 1, purpose: reference.role || undefined })) } : {}),
            }, null, 2) });
        } catch (error) {
            setRequestPreview({ scope: actionScope, text: error instanceof Error ? error.message : t("暂时无法读取发送参数") });
        }
    };
    const imageDrop = useImageDrop({ scopeKey: referenceScopeKey, disabled: Boolean(maskDraft) || !open || running || referencesLoading || !onAddReferenceFiles, onFiles: files => onAddReferenceFiles?.(files) });
    const referenceBusy = referencesLoading || imageDrop.reading;
    const referenceValidation = validateImageReferences(modelOptionName(availableModel || model), references, profile);
    const sizeError = imageReferenceSizeIsAutomatic(profile, references.length) ? "" : imageModelSettingsError(settings.size, profile, imageOptions);
    const updatePrompt = (value: string) => { promptRef.current = value; setPrompt(value); onPromptChange?.(value); };
    const candidates = useMemo(() => quickMentionImages(references, mentionImages), [references, mentionImages]);
    useEffect(() => setMentionError(""), [referenceScopeKey, references, model]);
    useEffect(() => {
        setActionDraft({ scope: "", action: undefined });
        setRequestPreview({ scope: "", text: "" });
    }, [actionScope, supportsNanoActions]);
    const mentions = useImageMentions({ value: prompt, onChange: updatePrompt, images: candidates, disabled: !open || running || referenceBusy, onSelect: async image => {
        const existing = quickMentionReferenceIndex(references, image);
        if (existing >= 0) return `图${existing + 1}`;
        if (!referenceValidation.supportsReferences || references.length >= referenceValidation.maximum) {
            setMentionError(referenceValidation.supportsReferences ? t("已达到当前模型的 {count} 张参考图上限，请先移除一张。", { count: referenceValidation.maximum }) : t("当前模型不支持参考图，请先选择支持参考图的模型。"));
            return false;
        }
        if (!onAddMentionReference || !await onAddMentionReference(image)) { setMentionError(t("未添加这张图片，请检查图片是否仍可用。")); return false; }
        setMentionError("");
        return `图${references.length + 1}`;
    } });
    useEffect(() => {
        if (running || !availableModel || model !== availableModel) return;
        const normalized: Partial<Pick<CanvasQuickGeneratePanelProps, "size" | "quality" | "count">> = {};
        if (size !== settings.size) normalized.size = settings.size;
        if (quality !== activeQuality) normalized.quality = activeQuality;
        if (Object.keys(normalized).length) onSettingsNormalize?.(normalized);
    }, [availableModel, model, running, size, quality, settings.size, activeQuality, onSettingsNormalize]);
    if (!open && !closing) return null;
    const disabled = !open || !toolEnabled || optimizing || running || referenceBusy || !availableModel || model !== availableModel || (needsPrompt && !prompt.trim()) || !referenceValidation.valid || Boolean(sizeError || actionError);
    const disabledReason = !toolEnabled ? t("当前图片功能已停用，请联系管理员。") : optimizing ? t("正在优化提示词，请稍候。") : running ? t("本次任务正在生成，请稍候。") : referenceBusy ? t("正在读取参考图，完成后即可生成。") : !availableModel ? t("暂未配置可用模型，请联系管理员。") : model !== availableModel ? t("原模型与当前功能绑定不匹配，已保留草稿和参数；请明确选择使用可用模型。") : actionError || (needsPrompt && !prompt.trim() ? t("先填写提示词；输入 @ 可添加参考图。") : !referenceValidation.valid ? referenceValidation.message : sizeError);
    const referenceDisabledReason = running ? t("本次任务正在生成，请稍候。") : referenceBusy ? t("正在读取参考图，完成后即可生成。") : references.length >= referenceValidation.maximum ? t("已达到当前模型的 {count} 张参考图上限，请先移除一张。", { count: referenceValidation.maximum }) : "";
    return (
        <div {...imageDrop.dropProps} ref={panelRef} data-testid="canvas-quick-generate-panel" data-canvas-no-zoom data-panel-closing={closing || undefined} inert={!open} aria-hidden={!open || undefined}
            className={embedded ? "cw-generator" : "cw-generator cw-generator-mobile cw-surface max-h-[calc(100dvh-144px)] overflow-y-auto"}
            style={{ color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}>
            {!embedded ? <div className="cw-tabs"><span>{t("创建")}</span><button className="cw-icon" style={{ marginLeft: "auto" }} aria-label={t("关闭画布生图")} onClick={onClose}><X size={16} /></button></div> : null}
            <CanvasEntryUsage entry="quick-panel" open={open} />
            {maskDraft ? onDiscardMask && onSubmitMask && <CanvasMaskComposer draft={maskDraft} config={config} current={sourceNode} onDiscard={onDiscardMask} onSubmit={onSubmitMask} /> : <>
            <div className="cw-generator-body">
                {sourceNode ? <CanvasGenerationRecordDetails key={sourceNode.id} node={sourceNode} draftPrompt={prompt} derivatives={derivatives} disabled={running || referenceBusy} onRestorePrompt={onRestorePrompt} onContinue={onContinue} onRegenerate={onRegenerate} onRestoreGeneration={onRestoreGeneration} onLocate={onLocateDerivative} /> : null}
                {positioned ? <div className="mb-3 flex items-center justify-between gap-2 text-xs" style={{ color: theme.node.muted }}><span>{t("下一次生成放在右键位置")}</span><button type="button" className="shrink-0 hover:underline" onClick={onClearPosition}>{t("取消定位")}</button></div> : null}
                <div className="cw-media-kind"><ImageIcon size={15} /><span>{!profile.requiresPrompt ? t("多图融合") : references.length ? t("编辑图像") : t("图像")}</span>{profile.documentationUrl ? <Tooltip title={t("{value1} 点击查看接口文档", { value1: profile.tip })}><a className="cw-model-info" href={profile.documentationUrl} target="_blank" rel="noreferrer" aria-label={t("查看当前模型接口文档")}><Info size={14} /></a></Tooltip> : <Tooltip title={profile.tip}><span className="cw-model-info"><Info size={14} /></span></Tooltip>}<TutorialButton topic="canvas-create" label="创建模型选择" caption="模型教学" /></div>
                <div className="cw-model-row">
                <ModelPicker toolKey={toolKey} config={boundConfig} value={availableModel} capability="image" modelsSource="server" disabled={!open || running} fullWidth onChange={value => {
                    const next = adaptImageModelSettings({ size, quality, count: String(count), imageOptions }, imageModelProfile(value, models, role));
                    onModelChange(value);
                    onSizeChange(next.size); onQualityChange(next.quality); onImageOptionsChange(next.imageOptions);
                }}
                    onMissingConfig={onMissingConfig} className="cw-model-picker" />
                </div>
                {profile.requiresPrompt ? <div className="relative">{mentions.menu}<Tooltip title={t("Enter 生成，Shift+Enter 换行")}><CanvasPromptField {...mentions.inputProps} data-canvas-image-paste aria-label={t("描述图像")} placeholder={references.length ? t("描述想如何修改，输入 @ 引用图片…") : t("描述你想创作的图像，输入 @ 引用图片…")}
                    value={prompt} maxLength={profile.kind === "grok-image" ? 8000 : 2000} disabled={!open || running}
                    onChange={mentions.handleChange} onSelect={mentions.handleSelect}
                    onKeyDown={mentions.handleKeyDown} canGenerate={!disabled} onGenerate={generate} /></Tooltip></div> : <p className="my-3 text-xs leading-5" role="status">{t("添加 2–4 张参考图，直接融合，不使用提示词。原有描述会保留，切换模型后可继续编辑。")}</p>}
                {supportsNanoReferences ? <div className="mt-2 flex flex-wrap gap-3 text-xs" style={{ color: theme.node.muted }}>
                    {[["主体与场景", "主体：\n场景与构图：\n光线与材质："], ["画面文字", "在画面中加入标题「填写标题」，放在指定位置并保留留白。"]].map(([label, example]) =>
                        <button type="button" key={label} disabled={running || prompt.length + example.length + 2 > 2000} className="hover:underline disabled:opacity-50"
                            onClick={() => {
                                updatePrompt([prompt.trimEnd(), t(example)].filter(Boolean).join("\n\n"));
                                panelRef.current?.querySelector<HTMLTextAreaElement>("textarea[data-canvas-image-paste]")?.focus();
                            }}>{t(label)}</button>)}
                </div> : null}
                {mentionError ? <p role="alert" className="my-2 text-xs" style={{ color: theme.node.danger }}>{mentionError}</p> : null}
                {profile.requiresPrompt && prompt.trim() ? <PromptOptimizeButton scopeKey={referenceScopeKey} prompt={prompt} disabled={running} onBusyChange={setOptimizing} onApply={updatePrompt} /> : null}
                {imageDrop.dragging || referenceBusy ? <p role="status" className="my-2 text-xs" style={{ color: theme.node.text }}>{t(referenceBusy ? "正在读取拖入图片，请稍候。" : "松开以添加参考图，不会自动生成")}</p> : null}
                <div className="cw-reference-row">
                    <Tooltip title={referenceDisabledReason || undefined}><span className="flex min-w-0 flex-1"><button type="button" className="cw-add-reference" aria-label={t("添加参考图")} aria-description={referenceDisabledReason || undefined} style={referenceDisabledReason ? { pointerEvents: "none" } : undefined} disabled={!open || running || referenceBusy || references.length >= referenceValidation.maximum} onClick={onPickReferences}><Plus size={15} aria-hidden /><span>{t("添加参考图")}</span></button></span></Tooltip>
                    <Popover.Root open={open && referenceHintOpen} onOpenChange={setReferenceHintOpen}>
                        <Tooltip title={t("参考图说明")}><Popover.Trigger asChild><button type="button" className="cw-reference-hint-button" aria-label={t("参考图说明")}><Info size={13} aria-hidden /></button></Popover.Trigger></Tooltip>
                        <Popover.Portal><Popover.Content className="cw-reference-hint-popover" aria-label={t("参考图说明")} side="bottom" align="end" sideOffset={6} collisionPadding={12}
                            style={{ background: theme.node.panel, color: theme.node.text, borderColor: theme.node.stroke }} data-canvas-no-zoom
                            onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
                            <p>{t("可拖入桌面或企业微信原图；框选可添加多张画布参考图。")}</p>
                            <p>{t("选中单图可查看其生成档案；要继续修改该图，请点击“基于此图继续”。")}</p>
                        </Popover.Content></Popover.Portal>
                    </Popover.Root>
                </div>
                {referenceValidation.warning && <p role="status">{referenceValidation.warning}</p>}
                <CanvasQuickReferenceTray references={references} disabled={!open || running || referenceBusy} disabledReason={running || referenceBusy ? referenceDisabledReason : undefined} onMove={onMoveReference} onRemove={onRemoveReference} onClear={onClearReferences} onRoleChange={supportsNanoReferences ? onReferenceRoleChange : undefined} />
                {!referenceValidation.valid ? <p className="cw-reference-error" role="alert">{referenceValidation.message}</p> : null}
            </div>
            <div className="cw-generator-footer">
                {supportsNanoActions ? <section className="@container mb-3 space-y-2" aria-label={t("图片快捷操作")}>
                    <div className="flex justify-end"><TutorialButton topic="canvas-image-actions" label="出图快捷实操" caption="实操教学" /></div>
                    <div className="grid grid-cols-2 gap-1.5 @min-[400px]:grid-cols-4">
                        {[{ key: "variants", label: "多版出图", title: "多版出图", Icon: LayoutGrid }, { key: "parts", label: "提取部件", title: "提取图片部件", Icon: Layers }, { key: "json", label: "发送参数", title: "查看发送参数", Icon: Code2 }].map(({ key, label, title, Icon }) =>
                            <button key={key} type="button" aria-label={t(title)} aria-pressed={key === "json" ? undefined : action?.mode === key}
                                className="flex min-h-9 items-center justify-center gap-1 rounded-md border border-[var(--cw-border)] px-1.5 py-1 text-xs leading-tight transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-muted disabled:opacity-45"
                                disabled={key !== "json" && (running || (key === "variants" && multiDisabled && variantCount === 1))}
                                onClick={() => key === "json" ? showRequestPreview() : setAction(action?.mode === key ? undefined : key === "variants" ? { mode: "variants", count: 4 } : { mode: "parts" })}>
                                <Icon size={14} className="shrink-0" aria-hidden />{t(label)}
                            </button>)}
                        <button type="button" aria-pressed={extractingParts || transparent} disabled={running || extractingParts}
                            className="flex min-h-9 items-center justify-center gap-1 rounded-md border border-[var(--cw-border)] px-1.5 py-1 text-xs leading-tight transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-muted disabled:opacity-45"
                            onClick={() => onImageOptionsChange(JSON.stringify({ ...readImageOptions(imageOptions), background: transparent ? "auto" : "transparent" }))}>
                            <Grid2X2 size={14} className="shrink-0" aria-hidden />{t("透明背景")}
                        </button>
                    </div>
                    {action?.mode === "variants" ? <div className="flex flex-wrap gap-2" role="group" aria-label={t("多版出图张数")}>
                        {([2, 3, 4] as const).map(value => <button key={value} type="button" disabled={running} aria-pressed={value === variantCount}
                            className="rounded-md border border-[var(--cw-border)] px-2 py-1 text-xs aria-pressed:border-primary aria-pressed:bg-muted"
                            onClick={() => setAction({ mode: "variants", count: value })}>{t("{count} 张", { count: value })}</button>)}
                    </div> : null}
                    {extractingParts ? <p className="text-xs" style={{ color: theme.node.muted }}>{t("从一张参考图提取背景与透明 PNG 部件，结果各自放入画布。")}</p> : null}
                    {multiDisabled && !extractingParts && !actionError ? <p className="text-xs" style={{ color: theme.node.muted }}>{t("8K 每次生成 1 张。")}</p> : null}
                </section> : null}
                {extractingParts ? <p className="my-2 text-xs" style={{ color: theme.node.muted }}>{t("本次提取 · 1:1 · 1K")}</p> : <>
                {availableModel && model === availableModel ? <ImageQualityTierPicker profile={profile} size={settings.size} quality={quality} imageOptions={imageOptions} referenceCount={references.length} disabled={!open || running || referenceBusy} onChange={patch => {
                    onQualityChange(patch.quality);
                    onImageOptionsChange(patch.imageOptions);
                }} /> : null}
                        <CanvasQuickSettingsPopovers config={{ ...config, model: model || availableModel, imageModel: model || availableModel, ...settings, quality: activeQuality, imageOptions }} profile={profile} referenceCount={references.length} outputsPerTask={variantCount} uploadContextKey={referenceScopeKey ? JSON.stringify([referenceScopeKey, sourceNode?.id, prompt, references.map(reference => [reference.id, reference.storageKey, reference.dataUrl, reference.url])]) : undefined} theme={theme} disabled={!open || running || !availableModel || model !== availableModel} disabledReason={disabledReason} onConfigChange={(key, value) => {
                            if (key === "size") onSizeChange(value);
                            if (key === "quality") onQualityChange(value);
                            if (key === "count") onCountChange(Number(value));
                            if (key === "imageOptions") onImageOptionsChange(value);
                        }} onConfigNormalize={(key, value) => { if (key !== "count" && model === availableModel && !running) onSettingsNormalize?.({ [key]: value }); }} />
                </>}
                {!action ? <label className="my-2 flex items-center justify-between gap-2 text-xs" style={{ color: theme.node.muted }}>
                    <span>{t("生成张数")} · {t("每张独立任务")}</span>
                    <select aria-label={t("生成张数")} value={count} disabled={!open || running} onChange={event => onCountChange(Number(event.target.value))}
                        className="rounded-md border px-2 py-1" style={{ background: theme.node.panel, color: theme.node.text, borderColor: theme.node.stroke }}>
                        {Array.from({ length: 15 }, (_, index) => index + 1).map(value => <option key={value} value={value}>{t("{count} 张", { count: value })}</option>)}
                    </select>
                </label> : null}
                <Tooltip title={disabledReason || (profile.requiresPrompt ? t("Enter 生成，Shift+Enter 换行") : undefined)}><div className={`cw-generate-action ${disabled ? "is-disabled" : ""}`}>
                    <button type="button" className="cw-generate-button" aria-description={disabled ? disabledReason : undefined} style={disabled ? { pointerEvents: "none" } : undefined} disabled={disabled} onClick={generate}>
                        {running ? <><LoaderCircle size={16} className="animate-spin" />{t("生成中…")}</> : extractingParts ? t("开始提取") : !profile.requiresPrompt ? t("开始融合") : references.length ? t("生成修改图") : t("生成")}
                        {!extractingParts ? <span className="cw-generate-count" aria-label={t("本次生成 {count} 张", { count: action ? variantCount : count })}>×{action ? variantCount : count}</span> : null}
                    </button>
                </div></Tooltip>
                {disabledReason ? <p role="status" className="mt-2 text-xs" style={{ color: theme.node.muted }}>{disabledReason}</p> : null}
                {availableModel && model !== availableModel && hasDraftInput ? <button type="button" className="mt-1 text-xs underline" disabled={running || referenceBusy} onClick={() => onModelChange(availableModel)}>{t("使用当前可用模型")}</button> : null}
            </div>
            <Modal title={t("发送参数 JSON")} open={open && supportsNanoActions && requestPreview.scope === actionScope && Boolean(requestPreview.text)}
                footer={null} onCancel={() => setRequestPreview({ scope: "", text: "" })} destroyOnHidden
                modalRender={node => <div data-canvas-no-zoom onKeyDown={event => { if (event.key !== "Escape") event.stopPropagation(); }} onPointerDown={event => event.stopPropagation()}>{node}</div>}>
                <p className="mb-2 text-sm text-muted-foreground">{t("可核对当前参数和参考图用途。参考图文件和临时地址已隐藏。")}</p>
                <pre aria-label={t("发送参数 JSON")} className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{requestPreview.text}</pre>
            </Modal>
            </>}
        </div>
    );
}, (previous, next) => previous.maskDraft === next.maskDraft && previous.onDiscardMask === next.onDiscardMask &&
    previous.onSubmitMask === next.onSubmitMask && previous.closing === next.closing && canvasQuickGeneratePanelPropsEqual({ ...previous, embedded: Boolean(previous.embedded) }, { ...next, embedded: Boolean(next.embedded) }));
