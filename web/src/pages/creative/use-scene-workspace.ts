import { uiText } from "@/lib/i18n";
import { useWorkbenchTask } from "@/components/workbench-tasks";
import { DEFAULT_WORKBENCH_TASK, matchesWorkbenchTask } from "@/lib/workbench-task-state";
import { deleteHistoryEntries } from "@/lib/history-batch-delete";
import { useEffect, useMemo, useRef, useState } from "react";
import { createWorkspaceStorage } from "@/lib/workspace-storage";
import { consumeDesignHandoff, designDraftScope } from "@/lib/design-handoff";
import { nanoid } from "nanoid";
import { saveAs } from "file-saver";
import { canvasImageDownloadFileName, canvasImageReferenceIdentity } from "@/lib/canvas/canvas-image-filename";
import { imageCopyEditorNode } from "@/lib/image-edit-copy";
import { deploymentFeatures } from "@/lib/deployment-features";
import { adaptImageModelSettings, imageModelProfile, normalizeImageModelSettings, useImageModelProfile } from "@/lib/image-model-settings";
import { validateImageReferences } from "@/lib/image-reference-policy";
import { getDataUrlByteSize, readImageMeta } from "@/lib/image-utils";
import { workbenchSubmissions } from "@/lib/submission-gate";
import { completedTaskDurationMs } from "@/lib/completed-task-duration";
import { generationErrorMessage } from "@/lib/generation-feedback";
import { requestEdit, requestGeneration } from "@/services/api/image";
import { getImageBlob, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { uploadUserImage } from "@/services/user-image-upload";
import { freezeLocalInput, restoreLocalInput } from "@/services/generation-local-inputs";
import { restoreGenerationDraft } from "@/services/api/generation-history";
import { useBusinessConfigStore } from "@/stores/use-business-config-store";
import { modelOptionName, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import type { ReferenceImage } from "@/types/image";
import type { InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import { scenePromptInput, cloneSceneForm, createSceneForm, getSceneSlots, validateSceneForm, type SceneForm, type SceneSlotId } from "./scene-form-model";
import { compositeSelectedImage, createSelectionGuide } from "./image-processing-browser";
import { preferredSelectionSize, selectionSizeMatches } from "./image-processing";
import { useToolConfig, useToolEnabled } from "@/hooks/use-tool-config";
import { useModuleEnabled } from "@/stores/use-module-store";
import type { ToolKey } from "../../../../shared/feature-catalog";
import { createSceneHistory, summarizeSceneLog, type SceneLogSummary } from "./scene-history";
import { requestQueuedImages, QueuedTaskFailedError, QueuedTaskPausedError, recoverQueuedTask } from "@/services/api/generation-tasks";
import { classifyTaskRecovery, watchTaskReconciliation } from "@/services/api/task-result-reconciliation";
import { canRetrySceneResult, prepareSceneRetry, sceneFailure } from "./scene-retry";
import { createSceneResultActions } from "./scene-result-actions";
import { canQuerySceneResult, readSceneRequest, sceneInputMatchesLog, sceneRootRequestId } from "./scene-recovery";
import { restoreSceneObservation, sceneObservation } from "./scene-result-state";
import { taskRepairMessage, type TaskPausedKind } from "../../../../shared/task-repair";
import { freezeSceneSource, saveSceneFinalImage, selectionFinalSave, type SceneFinalSave } from "./scene-final-archive";
import { serverMediaId } from "@/services/canvas-media-links";

export type SceneImage = ReferenceImage & {
    inputSha256?: string;
    width: number; height: number; bytes: number; mimeType: string;
    sourceTaskId?: string; durationMs?: number | null;
};
export type SceneImages = Partial<Record<SceneSlotId, SceneImage>>;
export type SceneParameters = Pick<AiConfig, "model" | "imageModel" | "size" | "quality" | "count" | "imageOptions">;
export type SceneSelection = { sourceId: string; mask: SceneImage };
export type SceneResult = { id: string; status: "pending" | "success" | "failed" | "cancelled"; image?: SceneImage; uncompositedImage?: SceneImage; error?: string;
    pendingFinalImage?: SceneImage; finalSave?: SceneFinalSave; finalAssetId?: string;
    taskId?: string; requestId?: string; compilationId?: string; failureKind?: "terminal" | "uncertain" | "local"; retryLogId?: string;
    recovery?: "resume" | "investigate"; pausedKind?: TaskPausedKind; progress?: "preparing" | "submitting" | "generating" | "saving" | "querying" };
export type SceneLog = {
    inputArchiveVersion?: 1;
    userInput?: import("../../../../shared/prompt-contracts").PromptInputData;
    optimized?: boolean;
    submittedReferences?: SceneImage[];
    id: string; ownerId: string; sceneId: string; createdAt: number; prompt: string;
    workspaceId?: string;
    form: SceneForm; referenceImages: SceneImages; config: SceneParameters;
    results: SceneResult[]; images: SceneImage[]; durationMs: number; successCount: number; failCount: number;
    selection?: SceneSelection | null; operation?: "ai" | "recolor";
    retryOf?: { logId: string; resultId: string; taskId: string };
};
type SceneDraft = { form: SceneForm; images: SceneImages; config: SceneParameters; selection?: SceneSelection | null; systemPromptOverride?: string };

const storage = createWorkspaceStorage("creative_scene_workspaces");
const draftWrites = new Map<string, Promise<void>>();
const slots: SceneSlotId[] = ["primary", "secondary"];
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作未完成，请重试";

/** Only these image settings may enter a local draft or history record. */
export function sceneParameters(config: SceneParameters): SceneParameters {
    return { model: config.model, imageModel: config.imageModel, size: config.size, quality: config.quality, count: config.count, ...(config.imageOptions !== undefined ? { imageOptions: config.imageOptions } : {}) };
}

function storedImage(image: SceneImage): SceneImage {
    return { ...image, dataUrl: serverMediaId(image.dataUrl) ? image.dataUrl : image.storageKey || image.dataUrl.startsWith("blob:") ? "" : image.dataUrl, url: undefined };
}

function mapImages(images: SceneImages, map: (image: SceneImage) => SceneImage): SceneImages {
    return Object.fromEntries(slots.flatMap(slot => images[slot] ? [[slot, map(images[slot]!)]] : []));
}

export function serializeSceneDraft(draft: SceneDraft): SceneDraft {
    return { form: cloneSceneForm(draft.form), images: mapImages(draft.images, storedImage), config: sceneParameters(draft.config),
        selection: draft.selection ? { ...draft.selection, mask: storedImage(draft.selection.mask) } : null };
}

export function serializeSceneLog(log: SceneLog): SceneLog {
    return {
        ...log, form: cloneSceneForm(log.form), config: sceneParameters(log.config),
        referenceImages: mapImages(log.referenceImages, storedImage),
        submittedReferences: log.submittedReferences?.map(storedImage),
        images: log.images.map(storedImage),
        selection: log.selection ? { ...log.selection, mask: storedImage(log.selection.mask) } : null,
        results: log.results.map(result => ({ ...result, image: result.image ? storedImage(result.image) : undefined,
            pendingFinalImage: result.pendingFinalImage ? storedImage(result.pendingFinalImage) : undefined,
            uncompositedImage: result.uncompositedImage ? storedImage(result.uncompositedImage) : undefined })),
    };
}

async function hydrateImage(image: SceneImage): Promise<SceneImage> {
    const dataUrl = await resolveImageUrl(image.storageKey, image.dataUrl || (image.sourceAssetId ? `/api/assets/${image.sourceAssetId}/content` : ""));
    if (!dataUrl) throw new Error(`图片“${image.name}”的本地文件已不可用，请重新上传`);
    return { ...image, dataUrl };
}

async function hydrateImages(images: SceneImages): Promise<SceneImages> {
    return Object.fromEntries(await Promise.all(slots.flatMap(slot => images[slot] ? [hydrateImage(images[slot]!).then(image => [slot, image])] : [])));
}

async function hydrateLog(log: SceneLog): Promise<SceneLog> {
    const results = await Promise.all(log.results.map(async result => ({ ...restoreSceneObservation(result), image: result.image ? await hydrateImage(result.image) : undefined,
        pendingFinalImage: result.pendingFinalImage ? await hydrateImage(result.pendingFinalImage) : undefined,
        uncompositedImage: result.uncompositedImage ? await hydrateImage(result.uncompositedImage) : undefined })));
    return { ...log, results, images: results.flatMap(result => result.image ? [result.image] : []) };
}

export function selectionMatchesSource(selection: SceneSelection | null | undefined, source: SceneImage | undefined) {
    return Boolean(selection && source && selection.sourceId === source.id && selection.mask.width === source.width && selection.mask.height === source.height);
}

async function hydrateSelection(selection: SceneSelection | null | undefined, images: SceneImages) {
    if (!selection) return null;
    if (!selectionMatchesSource(selection, images.primary)) throw new Error("选区与原图不匹配，请重新涂选");
    return { ...selection, mask: await hydrateImage(selection.mask) };
}

export async function storeSceneResult(item: SceneResult, source: (Awaited<ReturnType<typeof requestGeneration>>[number] & { sourceAssetId?: string }) | undefined, index: number, sceneId: string, snapshot: Pick<SceneDraft, "images" | "selection" | "form" | "config">, warning: (message: string) => void, archive: { ownerId: string; prompt: string }): Promise<SceneResult> {
    if (!source) throw new Error("接口没有返回图片");
    let image: SceneImage;
    const identity = canvasImageReferenceIdentity(snapshot.images.primary || snapshot.images.secondary);
    try {
        const stored = await uploadImage(source.dataUrl);
        image = { ...source, ...stored, sourceAssetId: source.sourceAssetId || serverMediaId(source.dataUrl) || undefined, dataUrl: stored.url, name: `设计结果-${index + 1}`, type: stored.mimeType, ...identity };
    } catch (caught) {
        const meta = await readImageMeta(source.dataUrl);
        image = { ...source, ...meta, name: `设计结果-${index + 1}`, type: meta.mimeType, bytes: getDataUrlByteSize(source.dataUrl), ...identity };
        warning(`第 ${index + 1} 张原图未能保存到本地：${errorText(caught)}`);
    }
    if (sceneId === "local-restyle" && snapshot.selection && snapshot.images.primary) {
        const raw = image;
        let finalSave: SceneFinalSave | undefined;
        try {
            finalSave = { ...selectionFinalSave(source.sourceTaskId || item.taskId || "", raw), prompt: item.finalSave?.prompt || source.prompt || archive.prompt };
            const composited = await compositeSelectedImage(snapshot.images.primary.dataUrl, image.dataUrl, snapshot.selection.mask.dataUrl);
            try {
                const stored = await uploadImage(composited);
                image = { ...image, ...stored, sourceAssetId: undefined, inputSha256: undefined, dataUrl: stored.url, type: stored.mimeType, name: `选区合成-${index + 1}.png` };
            } catch {
                image = { ...image, sourceAssetId: undefined, inputSha256: undefined, storageKey: undefined, dataUrl: URL.createObjectURL(composited), width: snapshot.images.primary.width, height: snapshot.images.primary.height, bytes: composited.size, mimeType: composited.type, type: composited.type, name: `选区合成-${index + 1}.png` };
            }
            try {
                const saved = await saveSceneFinalImage({ final: image, finalBlob: composited, original: snapshot.images.primary, mask: snapshot.selection.mask, raw,
                    taskId: source.sourceTaskId || item.taskId, prompt: source.prompt || archive.prompt, form: snapshot.form, config: snapshot.config, save: finalSave, ownerId: archive.ownerId });
                return { ...item, status: "success", image: saved.image, finalAssetId: saved.record.outputAssetId, finalSave, pendingFinalImage: undefined, uncompositedImage: undefined, error: undefined, failureKind: undefined };
            } catch (caught) {
                return { ...item, status: "failed", failureKind: "local", pendingFinalImage: image, uncompositedImage: raw, finalSave,
                    error: `原 AI 任务已成功，最终合成图保存失败：${errorText(caught)}。可仅重试保存，不会重新生成或扣费。` };
            }
        } catch (caught) {
            return { ...item, status: "failed", failureKind: "local", uncompositedImage: raw, finalSave, error: `原 AI 任务已成功，选区合成未完成：${errorText(caught)}。AI 原始结果已保留，可下载检查。` };
        }
    }
    return { ...item, status: "success", image };
}

/** Dedicated scene state; never mutates the original image workbench's settings. */
export function useSceneWorkspace(sceneId: string, handoffToken: string | null = null) {
    const workbenchTask = useWorkbenchTask();
    const effectiveConfig = useEffectiveConfig("image");
    const configRef = useRef(effectiveConfig);
    configRef.current = effectiveConfig;
    const user = useUserStore(state => state.user);
    const models = useBusinessConfigStore(state => state.models);
    const businessStatus = useBusinessConfigStore(state => state.status);
    const refreshBusinessConfig = useBusinessConfigStore(state => state.refresh);
    const estimate = useBusinessConfigStore(state => state.estimate);
    const destination = `creative-${sceneId}`;
    const scope = user ? workbenchTask.draftScope(`${encodeURIComponent(user.id)}:${encodeURIComponent(sceneId)}${handoffToken ? `:${designDraftScope(handoffToken, destination)}` : ""}`) : null;
    const workspaceId = workbenchTask.id === DEFAULT_WORKBENCH_TASK && !handoffToken ? DEFAULT_WORKBENCH_TASK : scope || workbenchTask.id;
    const history = useMemo(() => user ? createSceneHistory(storage, user.id, sceneId) : null, [user?.id, sceneId]);
    const resultActions = useMemo(() => user ? createSceneResultActions(user.id) : null, [user?.id, sceneId]);
    const scopeRef = useRef(scope);
    scopeRef.current = scope;
    const epoch = useRef(0);
    const inputEpoch = useRef<Record<SceneSlotId, number>>({ primary: 0, secondary: 0 });
    const viewEpoch = useRef(0);
    const previewEpoch = useRef(0);
    const observationControllers = useRef(new Set<AbortController>());
    const [observationStopped, setObservationStopped] = useState(false);
    const queryingResult = useRef(false);
    const pendingHistoryWrites = useRef(new Map<string, SceneLog>());
    const [historyWriteRevision, setHistoryWriteRevision] = useState(0);
    const [loadedScope, setLoadedScope] = useState<string | null>();
    const [draftReady, setDraftReady] = useState(false);
    const [form, setForm] = useState(() => createSceneForm(sceneId));
    const [images, setImages] = useState<SceneImages>({});
    const imagesRef = useRef(images); imagesRef.current = images;
    const [selection, setSelection] = useState<SceneSelection | null>(null);
    const [parameters, setParameters] = useState(() => sceneParameters(effectiveConfig));
    const [systemPromptOverride, setSystemPromptOverride] = useState<string | undefined>();
    const [logs, setLogs] = useState<SceneLogSummary[]>([]);
    const [pendingLogIds, setPendingLogIds] = useState<Set<string>>(() => new Set());
    const knownLogIds = useRef(new Set<string>());
    const [recoveredRequestId, setRecoveredRequestId] = useState<string | null>(null);
    const [historyTotal, setHistoryTotal] = useState(0);
    const [historyHasMore, setHistoryHasMore] = useState(false);
    const [historyLoading, setHistoryLoading] = useState(false);
    const historyLoadingRef = useRef(false);
    const [activeLog, setActiveLog] = useState<SceneLog | null>(null);
    // The running task keeps owning its log/result slots while history is inspected.
    const [historyPreviewLog, setHistoryPreviewLog] = useState<SceneLog | null>(null);
    const [selectedPrompt, setSelectedPrompt] = useState<string | null>(null);
    const [previewing, setPreviewing] = useState(false);
    const [results, setResults] = useState<SceneResult[]>([]);
    const [running, setRunning] = useState(false);
    const [restoring, setRestoring] = useState(false);
    const [uploadCount, setUploadCount] = useState(0);
    const [startedAt, setStartedAt] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [resultActionBusy, setResultActionBusy] = useState(false);
    const resultActionGate = useRef(false);
    const loading = loadedScope !== scope || restoring;
    const toolKey = `creative-${sceneId}` as ToolKey;
    const toolEnabled = useToolEnabled(toolKey);
    const selectionEnabled = useModuleEnabled("creative-selection");
    const selectedConfig = useToolConfig({ ...effectiveConfig, ...parameters, model: parameters.imageModel || parameters.model || effectiveConfig.imageModel || effectiveConfig.model }, toolKey);
    const model = selectedConfig.model;
    const profile = useImageModelProfile(model);
    const normalized = normalizeImageModelSettings(parameters, profile);
    const config = useMemo(() => ({ ...effectiveConfig, ...parameters, ...normalized, model, imageModel: model, systemPrompt: systemPromptOverride ?? effectiveConfig.systemPrompt }),
        [effectiveConfig, parameters, normalized.size, normalized.quality, normalized.count, model, systemPromptOverride]);
    const count = Number(normalized.count);
    const sceneSlots = getSceneSlots(sceneId, form);
    const assetImportBusy = useRef(false);
    const assetInputState = useRef({ scope, active: workbenchTask.active, loading, running, toolEnabled, slots: sceneSlots });
    assetInputState.current = { scope, active: workbenchTask.active, loading, running, toolEnabled, slots: sceneSlots };
    const references = sceneSlots.flatMap(slot => images[slot.id] ? [images[slot.id]!] : []);
    const editing = sceneSlots.length > 0;
    const operationType = editing ? "inpaint" as const : "image_generation" as const;
    const selectedModel = models.find(item => item.id === model || item.modelId === modelOptionName(model) || item.name === model);
    const estimateValue = estimate({ toolKey, modelId: modelOptionName(model), operationType, quantity: count });
    const quotaBlocked = deploymentFeatures.creditsEnabled && Boolean(user && estimateValue.configured && user.creditBalance < estimateValue.credits);
    const referenceValidation = validateImageReferences(model, references);
    const validation = loading ? "正在读取当前板块的数据"
        : !draftReady ? handoffToken ? "设计交接草稿尚未准备好，请从原结果重新打开。" : "本地草稿或任务记录读取失败，请刷新页面重试。"
        : !toolEnabled ? "当前创意场景已停用，原有草稿和结果仍保留"
        : selection && !selectionEnabled ? "选区绘制已停用，请清除选区后再生成"
        : uploadCount ? "图片正在保存，请稍候"
        : !user || user.status !== "active" ? "当前设计师账号不可用"
        : businessStatus === "error" ? "模型配置加载失败，请刷新页面重试"
        : businessStatus !== "ready" ? "正在加载可用模型"
        : !selectedModel ? "请选择当前已启用的图像模型"
        : !profile.requiresPrompt ? "当前场景需要理解设计描述，请选择支持提示词的模型"
        : editing && (profile.kind === "midjourney" || !selectedModel.capabilities.includes("edit")) ? "当前场景需要支持图像编辑的模型"
        : !editing && !selectedModel.capabilities.includes("generate") ? "当前模型不支持从文字生成图片"
        : !referenceValidation.valid ? referenceValidation.message || "参考图不符合模型要求"
        : references.some(image => !image.dataUrl) ? "部分参考图的本地文件已不可用，请重新上传"
        : selection && (!selectionMatchesSource(selection, images.primary) || !selection.mask.dataUrl) ? "选区与原图不匹配或文件不可用，请清除后重新涂选"
        : selection && images.primary && !selectionSizeMatches(config.size, images.primary) ? "选区合成需要保持原图比例，请在出图设置中选择相同比例或自适应"
        : deploymentFeatures.creditsEnabled && !estimateValue.configured ? "当前模型暂不可用，请联系管理员。"
        : quotaBlocked ? "当前账号暂时无法提交，请联系管理员。"
        : validateSceneForm(sceneId, form, images);

    useEffect(() => {
        if (businessStatus === "idle") void refreshBusinessConfig().catch(() => undefined);
    }, [businessStatus, refreshBusinessConfig]);

    useEffect(() => {
        const revision = ++epoch.current;
        pendingHistoryWrites.current.clear();
        knownLogIds.current.clear(); setPendingLogIds(new Set()); setRecoveredRequestId(null);
        setObservationStopped(false);
        previewEpoch.current += 1;
        setForm(createSceneForm(sceneId)); setImages({}); setSelection(null); setLogs([]); setResults([]); setActiveLog(null); setHistoryPreviewLog(null); setSelectedPrompt(null); setPreviewing(false);
        setHistoryTotal(0); setHistoryHasMore(false); setHistoryLoading(false); historyLoadingRef.current = false;
        setSystemPromptOverride(undefined);
        setParameters(sceneParameters(configRef.current)); setRunning(false); setRestoring(false); setUploadCount(0); setStartedAt(0); setError(null); setNotice(null); setDraftReady(false);
        if (!scope) { setLoadedScope(null); return () => { epoch.current += 1; }; }
        void (async () => {
            try {
                await draftWrites.get(scope);
                const [storedDraft, page, allPendingLogs, latest] = await Promise.all([storage.getItem<SceneDraft>(`draft:${scope}`), history!.page(), history!.pending(), history!.latest(workspaceId)]);
                const pendingLogs = allPendingLogs.filter(log => matchesWorkbenchTask(log, workspaceId));
                if (revision !== epoch.current) return;
                let draft = storedDraft;
                if (!draft && handoffToken) {
                    const handoff = await consumeDesignHandoff(handoffToken, destination);
                    if (revision !== epoch.current) return;
                    const meta = await readImageMeta(handoff.source.dataUrl);
                    const blob = handoff.source.storageKey ? await getImageBlob(handoff.source.storageKey) : null;
                    if (revision !== epoch.current) return;
                    const source: SceneImage = { ...handoff.source, width: meta.width, height: meta.height,
                        mimeType: handoff.source.type || blob?.type || meta.mimeType, bytes: blob?.size || handoff.source.bytes || getDataUrlByteSize(handoff.source.dataUrl) };
                    const fresh = serializeSceneDraft({ form: { ...createSceneForm(sceneId), carryoverRequirements: [...handoff.brief.requirements] },
                        images: { primary: source }, config: sceneParameters(configRef.current), selection: null });
                    // A token owns a separate draft. Never replace the ordinary scene draft or replay over token edits.
                    draft = await storage.getItem<SceneDraft>(`draft:${scope}`) || fresh;
                    if (revision !== epoch.current) return;
                    if (draft === fresh) await storage.setItem(`draft:${scope}`, fresh);
                    if (revision !== epoch.current) return;
                    setNotice(uiText("已带入结果原图和可编辑要求，保留原任务与普通草稿，未自动生成。"));
                }
                setLogs(page.entries); setHistoryTotal(page.total); setHistoryHasMore(page.hasMore);
                knownLogIds.current = new Set([...page.entries, ...pendingLogs].map(entry => entry.id));
                setPendingLogIds(new Set(pendingLogs.map(log => log.id)));
                if (draft) {
                    setSystemPromptOverride(draft.systemPromptOverride);
                    setForm(cloneSceneForm({ ...createSceneForm(sceneId), ...draft.form })); setParameters(sceneParameters(draft.config)); setImages(draft.images); setSelection(draft.selection || null);
                    try {
                        const restoredImages = await hydrateImages(draft.images);
                        if (revision === epoch.current) setImages(restoredImages);
                        const restoredSelection = await hydrateSelection(draft.selection, restoredImages);
                        if (revision === epoch.current) setSelection(restoredSelection);
                    } catch (caught) { if (revision === epoch.current) setError(uiText(errorText(caught))); }
                }
                // Result previews may be missing without invalidating the successfully read draft.
                if (revision === epoch.current) setDraftReady(true);
                const resume = pendingLogs[0] || latest;
                if (resume) {
                    const pendingLog = await hydrateLog(await history!.read(resume.id));
                    if (revision === epoch.current) {
                        setActiveLog(pendingLog); setResults(pendingLog.results); setSelectedPrompt(pendingLog.prompt); setRecoveredRequestId(pendingLog.id);
                        if (pendingLogs[0]) {
                            setNotice(uiText("已恢复上次任务，正在自动获取结果；不会重新生成。"));
                        }
                    }
                }
            } catch (caught) {
                if (revision === epoch.current) setError(uiText("本地草稿或记录读取失败：{value1}", { value1: errorText(caught) }));
            } finally { if (revision === epoch.current) setLoadedScope(scope); }
        })();
        return () => { epoch.current += 1; for (const controller of observationControllers.current) controller.abort(); };
    }, [scope, sceneId, handoffToken]);

    useEffect(() => {
        if (!scope || loadedScope !== scope || !draftReady) return;
        const draft = serializeSceneDraft({ form, images, config, selection, systemPromptOverride });
        const write = (draftWrites.get(scope) || Promise.resolve()).then(() => storage.setItem(`draft:${scope}`, draft)).then(() => undefined).catch(caught => {
            if (scopeRef.current === scope) setError(uiText("草稿保存失败：{value1}", { value1: errorText(caught) }));
        });
        draftWrites.set(scope, write);
        void write.then(() => { if (draftWrites.get(scope) === write) draftWrites.delete(scope); });
    }, [scope, loadedScope, draftReady, form, images, config, selection, systemPromptOverride]);

    const updateConfig = (key: keyof SceneParameters, value: string) => {
        viewEpoch.current += 1; setRestoring(false); setPreviewing(false);
        setParameters(current => key === "model" || key === "imageModel" ? { ...current, ...adaptImageModelSettings(current, imageModelProfile(value, models)), model: value, imageModel: value } : { ...current, [key]: value });
    };

    const setImage = async (slot: SceneSlotId, file: File | null) => {
        if (loading || running) return;
        const revision = epoch.current;
        const uploadRevision = ++inputEpoch.current[slot];
        if (!file) { if (slot === "primary") { setSelection(null); setForm(current => ({ ...current, targetProduct: "" })); } setImages(current => { const next = { ...current }; delete next[slot]; return next; }); return; }
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) { setError(uiText("请上传 PNG、JPG 或 WebP 图片")); return; }
        setError(null); setUploadCount(value => value + 1);
        try {
            const stored = await uploadUserImage(file, { source: `creative-${sceneId}-reference`, ownerId: user?.id });
            if (revision !== epoch.current || uploadRevision !== inputEpoch.current[slot]) return;
            if (slot === "primary") {
                setSelection(null);
                if (imagesRef.current.primary) {
                    setForm(current => ({ ...current, targetProduct: "" }));
                    setNotice(uiText("参考图已更新，请重新确认要处理的产品。关键特征要求仍保留。"));
                }
            }
            setImages(current => ({ ...current, [slot]: { id: nanoid(), name: file.name, originalFileName: file.name, type: stored.mimeType,
                mimeType: stored.mimeType, dataUrl: stored.url, storageKey: stored.storageKey, sourceAssetId: stored.sourceAssetId, width: stored.width, height: stored.height, bytes: stored.bytes } }));
        } catch (caught) { if (revision === epoch.current) setError(uiText("图片保存失败：{value1}", { value1: errorText(caught) })); }
        finally { if (revision === epoch.current) setUploadCount(value => Math.max(0, value - 1)); }
    };

    const setAsset = async (slot: SceneSlotId, asset: Extract<InsertAssetPayload, { kind: "image" }>) => {
        const revision = epoch.current;
        const expectedOwnerId = user?.id;
        const slotLabel = sceneSlots.find(item => item.id === slot)?.label;
        const assertCurrent = () => {
            const state = assetInputState.current;
            const currentUser = useUserStore.getState().user;
            if (!expectedOwnerId || currentUser?.id !== expectedOwnerId || currentUser.status !== "active" || revision !== epoch.current || state.scope !== scope || !state.active || state.loading || state.running || !state.toolEnabled || !slotLabel || state.slots.find(item => item.id === slot)?.label !== slotLabel) throw new Error("账号、任务或参考图位置已变化，请重新选择素材");
        };
        assertCurrent();
        if (assetImportBusy.current || uploadCount) throw new Error("正在读取参考图，请稍候再选择素材");
        assetImportBusy.current = true;
        const uploadRevision = ++inputEpoch.current[slot];
        setError(null); setNotice(null); setUploadCount(value => value + 1);
        try {
            const original = asset.storageKey ? await getImageBlob(asset.storageKey) : null;
            assertCurrent();
            const url = await resolveImageUrl(asset.storageKey, asset.dataUrl);
            let blob = original;
            if (!blob) {
                const response = await fetch(url);
                if (!response.ok) throw new Error(uiText("图片读取失败（{status}），请重新选择素材", { status: response.status }));
                blob = await response.blob();
            }
            assertCurrent();
            if (!["image/jpeg", "image/png", "image/webp"].includes(blob.type)) throw new Error("请选择 PNG、JPG 或 WebP 图片素材");
            const stored = asset.origin === "upload" && !asset.sourceAssetId
                ? await uploadUserImage(blob, { source: `creative-${sceneId}-reference`, ownerId: expectedOwnerId, name: asset.originalFileName || asset.title })
                : original && asset.storageKey || asset.sourceAssetId
                    ? { ...(await readImageMeta(url)), url, storageKey: asset.storageKey || "", sourceAssetId: asset.sourceAssetId, mimeType: blob.type, bytes: blob.size }
                    : { ...await uploadImage(blob), sourceAssetId: undefined };
            assertCurrent();
            if (uploadRevision !== inputEpoch.current[slot]) throw new Error("参考图已更新，请重新选择素材");
            if (slot === "primary") { setSelection(null); setForm(current => ({ ...current, targetProduct: "" })); }
            setImages(current => ({ ...current, [slot]: { id: nanoid(), name: asset.originalFileName || asset.title, originalFileName: asset.originalFileName,
                imageName: asset.imageName, imageVersion: asset.imageVersion, sourceAssetId: stored.sourceAssetId || asset.sourceAssetId, type: stored.mimeType, mimeType: stored.mimeType,
                dataUrl: stored.url, storageKey: stored.storageKey, width: stored.width, height: stored.height, bytes: stored.bytes } }));
            setNotice((asset.origin === "upload" ? uiText("已加入参考图") : uiText("已从素材库加入{name}；原素材保持不变。", { name: asset.title })) + (slot === "primary" && imagesRef.current.primary ? uiText("请重新确认要处理的产品。") : ""));
        } catch (caught) {
            if (revision === epoch.current && useUserStore.getState().user?.id === expectedOwnerId) setError(uiText("素材读取失败：{value1}", { value1: uiText(errorText(caught)) }));
            throw caught;
        } finally {
            assetImportBusy.current = false;
            if (revision === epoch.current) setUploadCount(value => Math.max(0, value - 1));
        }
    };

    const reset = () => {
        if (running) return;
        previewEpoch.current += 1; setHistoryPreviewLog(null);
        viewEpoch.current += 1; setRestoring(false);
        inputEpoch.current.primary += 1; inputEpoch.current.secondary += 1;
        setForm(createSceneForm(sceneId)); setImages({}); setSelection(null); setResults([]); setActiveLog(null); setSelectedPrompt(null); setPreviewing(false); setError(null); setNotice(null); setStartedAt(0);
    };

    const loadMoreHistory = async () => {
        if (!history || historyLoadingRef.current || !historyHasMore) return;
        historyLoadingRef.current = true; setHistoryLoading(true);
        const revision = epoch.current;
        try {
            const page = await history.page(logs.length);
            if (revision === epoch.current) { setLogs(current => [...current, ...page.entries.filter(entry => !current.some(item => item.id === entry.id))]); setHistoryTotal(page.total); setHistoryHasMore(page.hasMore); }
        } catch (caught) { if (revision === epoch.current) setError(uiText("历史加载失败：{value1}", { value1: errorText(caught) })); }
        finally { if (revision === epoch.current) { historyLoadingRef.current = false; setHistoryLoading(false); } }
    };

    const rememberLog = (log: SceneLog) => {
        const summary = summarizeSceneLog(log);
        setLogs(current => [summary, ...current.filter(item => item.id !== log.id)]);
        if (matchesWorkbenchTask(log, workspaceId)) setPendingLogIds(current => {
            const next = new Set(current);
            if (summary.unresolvedCount) next.add(log.id); else next.delete(log.id);
            return next;
        });
        if (!knownLogIds.current.has(log.id)) { knownLogIds.current.add(log.id); setHistoryTotal(current => current + 1); }
    };

    const deleteLogs = async (requested: SceneLogSummary[]) => {
        if (!history || running || loading || historyLoadingRef.current) return null;
        const selectedIds = new Set(requested.map(log => log.id));
        const selected = logs.filter(log => selectedIds.has(log.id) && log.ownerId === user?.id && log.sceneId === sceneId && !log.unresolvedCount);
        if (!selected.length) return null;
        const revision = epoch.current;
        historyLoadingRef.current = true; setHistoryLoading(true); setError(null);
        try {
            const receipt = await deleteHistoryEntries(selected, log => history.remove(log.id));
            if (revision !== epoch.current) return null;
            const deletedIds = new Set(receipt.deletedIds);
            if (deletedIds.size) {
                viewEpoch.current += 1; setPreviewing(false);
                setLogs(current => current.filter(log => !deletedIds.has(log.id)));
                setHistoryTotal(current => Math.max(0, current - deletedIds.size));
                for (const id of deletedIds) knownLogIds.current.delete(id);
                if (activeLog && deletedIds.has(activeLog.id)) { setActiveLog(null); setSelectedPrompt(null); setResults([]); }
                if (historyPreviewLog && deletedIds.has(historyPreviewLog.id)) { previewEpoch.current += 1; setHistoryPreviewLog(null); }
            }
            if (receipt.failedIds.length) setError(uiText("已删除 {deleted} 条，{failed} 条删除失败；失败记录仍保留并已选中，可重试。", { deleted: deletedIds.size, failed: receipt.failedIds.length }));
            else setNotice(uiText("已从本机历史列表移除 {count} 条记录，原图和服务端任务仍保留。", { count: deletedIds.size }));
            return receipt;
        } catch (caught) { if (revision === epoch.current) setError(uiText(errorText(caught))); return null; }
        finally { if (revision === epoch.current) { historyLoadingRef.current = false; setHistoryLoading(false); } }
    };

    const stopObserving = () => {
        setObservationStopped(true);
        for (const controller of observationControllers.current) controller.abort();
        setNotice(uiText("已停止本页查询；服务端任务可能继续，可查询原任务。"));
    };

    const previewLog = async (log: SceneLogSummary) => {
        if (restoring || historyLoadingRef.current || log.ownerId !== user?.id || log.sceneId !== sceneId) return;
        const revision = epoch.current;
        const viewRevision = viewEpoch.current;
        const previewRevision = ++previewEpoch.current;
        setHistoryPreviewLog(null); setPreviewing(true); setError(null); setNotice(null);
        try {
            const restored = await hydrateLog(await history!.read(log.id));
            if (revision !== epoch.current || viewRevision !== viewEpoch.current || previewRevision !== previewEpoch.current) return;
            setHistoryPreviewLog(restored);
            if (!running && restored.results.some(canQuerySceneResult)) setObservationStopped(false);
        } catch (caught) { if (revision === epoch.current && viewRevision === viewEpoch.current && previewRevision === previewEpoch.current) setError(uiText("结果读取失败：{value1}；当前草稿未改变", { value1: errorText(caught) })); }
        finally { if (revision === epoch.current && viewRevision === viewEpoch.current && previewRevision === previewEpoch.current) setPreviewing(false); }
    };

    const returnToCurrentTask = () => {
        previewEpoch.current += 1; setHistoryPreviewLog(null); setPreviewing(false); setSelectedPrompt(null);
    };

    const selectResultPrompt = (result: SceneResult) => {
        if (!result.image) return;
        const displayedLog = historyPreviewLog || activeLog;
        const log = displayedLog?.results.some(stored => stored.id === result.id && stored.image?.id === result.image?.id) ? displayedLog : null;
        if (log && typeof log.prompt === "string") setSelectedPrompt(log.prompt);
    };

    const restoreLog = async (log: SceneLog) => {
        if (running || restoring || log.ownerId !== user?.id || log.sceneId !== sceneId) return;
        const revision = epoch.current;
        const viewRevision = ++viewEpoch.current;
        inputEpoch.current.primary += 1; inputEpoch.current.secondary += 1;
        setRestoring(true); setPreviewing(false); setError(null);
        try {
            if (log.inputArchiveVersion !== 1) throw new Error("旧记录未保存完整输入归档，无法安全恢复参考图与选区");
            if (log.operation !== "recolor" && !models.some(model => model.id === log.config.imageModel)) throw new Error("历史模型已停用，未恢复任何输入");
            const taskResult = log.results.find(result => result.taskId || result.image?.sourceTaskId);
            const taskId = taskResult?.taskId || taskResult?.image?.sourceTaskId;
            if (log.operation !== "recolor" && !taskId) throw new Error("记录缺少原任务，无法校验完整生成参数");
            const draft = taskId ? await restoreGenerationDraft(taskId) : null;
            const restoredImages: SceneImages = Object.fromEntries(await Promise.all(slots.flatMap(slot => log.referenceImages[slot] ? [restoreLocalInput(log.referenceImages[slot]!).then(image => [slot, image])] : [])));
            const restoredSelection = log.selection ? { ...log.selection, mask: await restoreLocalInput(log.selection.mask) } : null;
            if (restoredSelection && !selectionMatchesSource(restoredSelection, restoredImages.primary)) throw new Error("历史选区与原图不匹配");
            const restored = await hydrateLog(log);
            if (revision !== epoch.current || viewRevision !== viewEpoch.current) return;
            setForm(cloneSceneForm({ ...createSceneForm(sceneId), ...log.form })); setImages(restoredImages); setParameters(sceneParameters(draft ? { ...draft.config, count: log.config.count } : log.config));
            setSystemPromptOverride(draft?.config.systemPrompt);
            setSelection(restoredSelection);
            returnToCurrentTask();
            setActiveLog(restored); setSelectedPrompt(log.prompt); setResults(restored.results); setStartedAt(0);
        } catch (caught) { if (revision === epoch.current && viewRevision === viewEpoch.current) setError(uiText("记录恢复失败：{value1}", { value1: errorText(caught) })); }
        finally { if (revision === epoch.current && viewRevision === viewEpoch.current) setRestoring(false); }
    };

    const saveSelection = async (sourceId: string, blob: Blob) => {
        if (loading || running || uploadCount || imagesRef.current.primary?.id !== sourceId) throw new Error("原图状态已变化，请重新涂选");
        const revision = epoch.current;
        const stored = await uploadImage(blob);
        if (revision !== epoch.current || imagesRef.current.primary?.id !== sourceId) throw new Error("原图已切换，请在新原图上重新涂选");
        const mask: SceneImage = { ...stored, id: nanoid(), name: "修改区域.png", type: stored.mimeType, dataUrl: stored.url };
        if (!selectionMatchesSource({ sourceId, mask }, imagesRef.current.primary)) throw new Error("选区尺寸与原图不一致");
        setParameters(current => ({ ...current, size: preferredSelectionSize(imagesRef.current.primary!, profile.sizes) }));
        setSelection({ sourceId, mask }); setError(null);
    };

    const saveLocalResult = async (sourceId: string, blob: Blob, description: string, save: SceneFinalSave) => {
        if (!user || user.status !== "active" || !scope || loading || running || uploadCount || imagesRef.current.primary?.id !== sourceId) throw new Error("当前图片或账号状态已变化，请重新打开换色工具");
        const revision = epoch.current, start = performance.now();
        returnToCurrentTask();
        viewEpoch.current += 1;
        setRunning(true); setSelectedPrompt(null); setPreviewing(false); setError(null); setStartedAt(start);
        try {
            const original = await freezeSceneSource(images.primary!, user.id);
            let image: SceneImage = { id: nanoid(), name: "精确换色结果.png", dataUrl: URL.createObjectURL(blob), width: original.width, height: original.height,
                bytes: blob.size, mimeType: blob.type, type: blob.type, ...canvasImageReferenceIdentity(original) };
            try { const stored = await uploadImage(blob); URL.revokeObjectURL(image.dataUrl); image = { ...image, ...stored, dataUrl: stored.url }; } catch { }
            let result: SceneResult;
            try {
                const saved = await saveSceneFinalImage({ final: image, finalBlob: blob, original, prompt: description, form, config, save, ownerId: user.id });
                image = saved.image;
                result = { id: nanoid(), status: "success", image, finalSave: save, finalAssetId: saved.record.outputAssetId };
            } catch (caught) {
                result = { id: nanoid(), status: "failed", failureKind: "local", pendingFinalImage: image, finalSave: save,
                    error: `换色已完成，最终成果保存失败：${errorText(caught)}。可仅重试保存，不会调用 AI。` };
            }
            const log: SceneLog = { id: nanoid(), ownerId: user.id, sceneId, workspaceId, createdAt: Date.now(), prompt: description,
                form: cloneSceneForm(form), referenceImages: { primary: original }, config: sceneParameters(config), operation: "recolor", inputArchiveVersion: 1,
                results: [result], images: result.image ? [result.image] : [], durationMs: performance.now() - start, successCount: result.image ? 1 : 0, failCount: result.image ? 0 : 1 };
            if (revision === epoch.current) { setResults([result]); rememberLog(log); setActiveLog(log); if (result.error) setError(uiText(result.error)); }
            try {
                await history!.save(serializeSceneLog(log));
            } catch (caught) { if (revision === epoch.current) setError(uiText("换色结果仍保留在页面，但本地记录保存失败：{value1}", { value1: errorText(caught) })); }
        } finally { if (revision === epoch.current) setRunning(false); }
    };

    const [optimizing, setOptimizing] = useState(false);
    const generate = async (optimize = false) => {
        if (validation || !user || !scope) { setError(uiText(validation || "当前账号不可用")); return; }
        if (activeLog?.results.some(canQuerySceneResult) && sceneInputMatchesLog(activeLog, form, images, config, selection)) {
            setError(uiText("相同输入已有未结束的原请求，请先查询原请求。修改设计输入后才会创建新任务。")); setRecoveredRequestId(activeLog.id); return;
        }
        let prompt = form.description.trim() || form.change.trim();
        const promptInput = scenePromptInput(sceneId, form, images);
        if(!optimize)promptInput.preparation="original";
        let optimized = false;
        const release = workbenchSubmissions.acquire(`creative:${scope}`);
        if (!release) { setError(uiText("图片任务正在处理，请勿重复提交")); return; }
        const revision = epoch.current;
        try {
            for (const summary of await history!.pending()) {
                if (!matchesWorkbenchTask(summary, workspaceId)) continue;
                const prior = await history!.read(summary.id);
                if (revision !== epoch.current) { release(); return; }
                if (sceneInputMatchesLog(prior, form, images, config, selection)) {
                    const restored = await hydrateLog(prior);
                    if (revision === epoch.current) { setActiveLog(restored); setResults(restored.results); setRecoveredRequestId(restored.id); setError(uiText("相同输入已有未结束的原请求，请先查询原请求。修改设计输入后才会创建新任务。")); }
                    release(); return;
                }
            }
        } catch (caught) { release(); if (revision === epoch.current) setError(uiText("无法核对原请求，未提交新任务：{value1}", { value1: errorText(caught) })); return; }
        const requestConfig = { ...config, count: "1" };
        const snapshot: SceneDraft = { form: cloneSceneForm(form), images: { ...images }, config: sceneParameters(config), selection };
        const pending: SceneResult[] = Array.from({ length: count }, () => ({ id: nanoid(), requestId: `${nanoid()}:0`, status: "pending" }));
        const logId = nanoid(), createdAt = Date.now();
        const start = performance.now();
        const storageWarnings: string[] = [];
        const controller = new AbortController(); observationControllers.current.add(controller);
        viewEpoch.current += 1;
        setObservationStopped(false);
        returnToCurrentTask();
        setRunning(true); setError(null); setNotice(null); setActiveLog(null); setSelectedPrompt(null); setPreviewing(false); setResults(pending); setStartedAt(start);
        const updateResult = (index: number, result: SceneResult) => {
            if (revision === epoch.current) setResults(current => current.map((item, itemIndex) => itemIndex === index ? result : item));
        };
        try {
            snapshot.images = Object.fromEntries(await Promise.all(slots.flatMap(slot => snapshot.images[slot] ? [freezeLocalInput(snapshot.images[slot]!).then(image => [slot, image])] : [])));
            if (snapshot.selection) snapshot.selection = { ...snapshot.selection, mask: await freezeLocalInput(snapshot.selection.mask) };
            snapshot.config = { ...snapshot.config, model: selectedModel?.id || model, imageModel: selectedModel?.id || model };
            let requestReferences: SceneImage[] = sceneSlots.flatMap(slot => snapshot.images[slot.id] ? [snapshot.images[slot.id]!] : []);
            if (sceneId === "local-restyle" && snapshot.selection && snapshot.images.primary) {
                const guideBlob = await createSelectionGuide(snapshot.images.primary.dataUrl, snapshot.selection.mask.dataUrl);
                const guide = await uploadImage(guideBlob);
                requestReferences = [snapshot.images.primary, await freezeLocalInput({ id: nanoid(), name: "蓝色选区示意.png", dataUrl: guide.url, storageKey: guide.storageKey, type: guide.mimeType, mimeType: guide.mimeType, width: guide.width, height: guide.height, bytes: guide.bytes })];
                promptInput.fields = { ...promptInput.fields, selectionGuide: true };
                promptInput.referenceRoles = ["服装主图", "蓝色局部修改选区示意图"];
            }
            const preparedValidation = validateImageReferences(model, requestReferences);
            if (!preparedValidation.valid) throw new Error(preparedValidation.message || "参考图数量不受当前模型支持");
            // Preparing a guide is local and may outlive navigation or an account change.
            // Do not start a paid request for a workspace that is no longer active.
            if (revision !== epoch.current) return;
            const runLog: SceneLog = { id: logId, ownerId: user.id, sceneId, workspaceId, createdAt, prompt, userInput: promptInput, optimized, form: snapshot.form, referenceImages: snapshot.images,
                submittedReferences: requestReferences, config: snapshot.config, selection: snapshot.selection, operation: "ai", inputArchiveVersion: 1, results: pending, images: [], durationMs: 0, successCount: 0, failCount: 0 };
            const persistRun = async () => {
                if (revision !== epoch.current || useUserStore.getState().user?.id !== user.id) throw new Error("员工或场景已变化，未继续提交");
                await history!.save(serializeSceneLog(runLog));
                if (revision !== epoch.current || useUserStore.getState().user?.id !== user.id) throw new Error("员工或场景已变化，未继续提交");
                rememberLog(runLog); setActiveLog({ ...runLog });
            };
            const completed = await Promise.all(pending.map(async (item, index) => {
                const itemStart = performance.now();
                let tracked = item;
                const observe = (progress: NonNullable<SceneResult["progress"]>, error: string, taskId = tracked.taskId) => {
                    tracked = sceneObservation(tracked, { status: "pending", progress, error, taskId });
                    runLog.results = runLog.results.map(row => row.id === tracked.id ? tracked : row);
                    updateResult(index, tracked);
                };
                let submitted = false;
                try {
                    const options = { operationType, tool: `creative-${sceneId}`, promptInput, signal: controller.signal, cancelOnAbort: () => false, onOriginalPrompt: () => { if (revision === epoch.current) setNotice(uiText("已按你的原始描述生成（提示词优化未完成，不影响本次出图）")); }, onOptimizing: () => { observe("preparing", "正在准备提示词，请稍候。"); if (revision === epoch.current) setOptimizing(true); }, onCompiled: (finalPrompt: string, wasOptimized: boolean) => { prompt = finalPrompt; optimized = wasOptimized; runLog.prompt = finalPrompt; runLog.optimized = wasOptimized; if (revision === epoch.current) setOptimizing(false); }, requestId: sceneRootRequestId(tracked), onSubmissionStarted: async () => { observe("submitting", "正在提交图片请求。"); await persistRun(); submitted = true; }, onSubmitted: async (ids: string[]) => { observe("generating", "图片正在生成，完成后会自动显示。", ids[0]); await persistRun(); } };
                    const generated = requestReferences.length ? await requestEdit(requestConfig, prompt, requestReferences, undefined, options) : await requestGeneration(requestConfig, prompt, options);
                    const result = await storeSceneResult(sceneObservation(tracked, { status: "pending" }), generated[0], index, sceneId, snapshot, message => storageWarnings.push(message), { ownerId: user.id, prompt });
                    if (result.image) result.image.durationMs = performance.now() - itemStart;
                    updateResult(index, result);
                    return result;
                } catch (caught) {
                    const result: SceneResult = { id: item.id, ...sceneFailure(caught, submitted, tracked.taskId, tracked.requestId) };
                    updateResult(index, result); return result;
                }
            }));
            const successes = completed.flatMap(result => result.image ? [result.image] : []);
            const log: SceneLog = { ...runLog, prompt, userInput: promptInput, optimized, form: snapshot.form, referenceImages: snapshot.images,
                config: snapshot.config, selection: snapshot.selection, operation: "ai", inputArchiveVersion: 1, results: completed, images: successes, durationMs: performance.now() - start, successCount: successes.length, failCount: completed.filter(result => result.status === "failed").length };
            if (revision === epoch.current) {
                setResults(completed); rememberLog(log); setActiveLog(log);
                if (completed.every(result => result.status === "cancelled")) setNotice(uiText(completed[0]?.error || "已取消生成前确认，未提交图片任务。"));
                else if (!successes.length) setError(uiText(completed.find(result => result.status === "failed")?.error || "生成失败"));
                else if (storageWarnings.length) setError(uiText(storageWarnings.join("；")));
            }
            try {
                await history!.save(serializeSceneLog(log));
            } catch (caught) { if (revision === epoch.current) setError(uiText("生成结果仍保留在页面，但本地记录保存失败：{value1}", { value1: errorText(caught) })); }
        } catch (caught) { if (revision === epoch.current) { setError(uiText(errorText(caught))); setResults(pending.map(item => ({ ...item, status: "failed", error: errorText(caught) }))); } }
        finally { observationControllers.current.delete(controller); release(); if (revision === epoch.current) { setRunning(false); setOptimizing(false); } }
    };

    const retryResult = async (result: SceneResult) => {
        const sourceLog = historyPreviewLog || activeLog;
        if (!user || !history || !sourceLog || running || loading || !toolEnabled || !canRetrySceneResult(result)) return;
        const release = workbenchSubmissions.acquire(`creative:${scope}`);
        if (!release) { setError(uiText("当前场景正在处理任务，请勿重复提交")); return; }
        const revision = epoch.current, originalId = sourceLog.id, start = performance.now(), retryId = nanoid();
        returnToCurrentTask();
        const controller = new AbortController(); observationControllers.current.add(controller);
        const pending: SceneResult = { id: nanoid(), status: "pending", requestId: `${nanoid()}:0` };
        let submitted = false;
        setRunning(true); setError(null); setNotice(null); setStartedAt(start); viewEpoch.current += 1;
        try {
            const original = await history.read(originalId);
            const storedResult = original.results.find(item => item.id === result.id);
            if (!storedResult) throw new Error("原失败记录已变化，请重新打开历史");
            const prepared = await prepareSceneRetry(original, storedResult, models, user.id);
            const submittedReferences = await Promise.all(prepared.input.references.map((reference, index) => freezeLocalInput({ ...reference, width: original.submittedReferences?.[index]?.width || 0, height: original.submittedReferences?.[index]?.height || 0, bytes: original.submittedReferences?.[index]?.bytes || 0, mimeType: reference.type })));
            if (revision !== epoch.current) return;
            // Persist consumption of this failure before POST. Returning to the old log must
            // never replay an uncertain retry; the new retry record becomes the next link.
            const consumed = { ...original, results: original.results.map(item => item.id === result.id ? { ...item, retryLogId: retryId } : item) };
            await history.save(serializeSceneLog(consumed));
            if (revision !== epoch.current) return;
            setActiveLog(null); setResults([pending]); setSelectedPrompt(original.prompt);
            const warnings: string[] = [];
            const retryLog: SceneLog = { ...original, id: retryId, workspaceId, createdAt: Date.now(), config: { ...original.config, count: "1" }, results: [pending], images: [], successCount: 0, failCount: 0, durationMs: 0,
                referenceImages: prepared.referenceImages, selection: prepared.selection, userInput: prepared.input.promptInput,
                submittedReferences,
                retryOf: { logId: original.id, resultId: result.id, taskId: result.taskId! } };
            const persistRetry = async () => {
                if (revision !== epoch.current || useUserStore.getState().user?.id !== user.id) throw new Error("员工或场景已变化，未继续重试");
                await history.save(serializeSceneLog(retryLog));
                if (revision !== epoch.current || useUserStore.getState().user?.id !== user.id) throw new Error("员工或场景已变化，未继续重试");
                rememberLog(retryLog); setActiveLog({ ...retryLog });
            };
            let completed: SceneResult;
            try {
                const generated = await requestQueuedImages({ ...prepared.input, requestId: sceneRootRequestId(pending), signal: controller.signal, cancelOnAbort: () => false, onOriginalPrompt: () => { if (revision === epoch.current) setNotice(uiText("已按你的原始描述生成（提示词优化未完成，不影响本次出图）")); }, onOptimizing: () => { if (revision === epoch.current) setOptimizing(true); }, onCompiled: (prompt, optimized) => { retryLog.prompt = prompt; retryLog.optimized = optimized; if (revision === epoch.current) setOptimizing(false); },
                    onSubmissionStarted: async () => { await persistRetry(); submitted = true; }, onSubmitted: async ids => { pending.taskId = ids[0]; await persistRetry(); } });
                completed = await storeSceneResult(pending, generated[0], 0, sceneId, { images: prepared.referenceImages, selection: prepared.selection, form: retryLog.form, config: retryLog.config }, message => warnings.push(message), { ownerId: user.id, prompt: retryLog.prompt });
            } catch (caught) { completed = { id: pending.id, ...sceneFailure(caught, submitted, pending.taskId, pending.requestId) }; }
            const log: SceneLog = { ...retryLog, results: [completed],
                images: completed.image ? [completed.image] : [], successCount: completed.image ? 1 : 0, failCount: completed.status === "failed" ? 1 : 0, durationMs: performance.now() - start,
                retryOf: { logId: original.id, resultId: result.id, taskId: result.taskId! } };
            if (revision === epoch.current) {
                setResults(log.results); setActiveLog(log); rememberLog(log);
                if (completed.status === "cancelled") setNotice(uiText(completed.error || "已取消生成前确认，未提交图片任务。"));
                else if (completed.error || warnings.length) setError(uiText(completed.error || warnings.join("；")));
            }
            try { await history.save(serializeSceneLog(log)); }
            catch (caught) { if (revision === epoch.current) setError(uiText("重试结果仍保留在页面，但本地记录保存失败：{value1}", { value1: errorText(caught) })); }
        } catch (caught) { if (revision === epoch.current) setError(uiText("未提交重试：{value1}", { value1: errorText(caught) })); }
        finally { observationControllers.current.delete(controller); release(); if (revision === epoch.current) { setRunning(false); setOptimizing(false); } }
    };

    const retryFinalSave = async (result: SceneResult) => {
        const sourceLog = historyPreviewLog?.results.some(item => item.id === result.id) ? historyPreviewLog : activeLog;
        if (!user || !history || !sourceLog || running || loading || !result.finalSave || result.status !== "failed") return;
        const release = workbenchSubmissions.acquire(`creative:${scope}`);
        if (!release) return;
        const revision = epoch.current;
        setRunning(true); setError(null); setNotice(null);
        try {
            const log = await hydrateLog(pendingHistoryWrites.current.get(sourceLog.id) || sourceLog);
            if (revision !== epoch.current || useUserStore.getState().user?.id !== user.id || log.ownerId !== user.id) throw new Error("员工或场景已变化，已停止保存");
            const current = log.results.find(item => item.id === result.id);
            if (!current?.finalSave || current.status !== "failed" || !log.referenceImages.primary) throw new Error("原保存记录已变化，请重新打开记录");
            const original = await restoreLocalInput(log.referenceImages.primary);
            const mask = log.selection ? await restoreLocalInput(log.selection.mask) : undefined;
            let completed: SceneResult;
            if (current.pendingFinalImage) {
                const saved = await saveSceneFinalImage({ final: current.pendingFinalImage, original, mask, raw: current.uncompositedImage, taskId: current.taskId,
                    prompt: log.prompt, form: log.form, config: log.config, save: current.finalSave, ownerId: user.id });
                completed = { ...current, status: "success", image: saved.image, finalAssetId: saved.record.outputAssetId, pendingFinalImage: undefined, uncompositedImage: undefined, error: undefined, failureKind: undefined };
            } else if (current.uncompositedImage && mask && log.selection) {
                completed = await storeSceneResult(current, { ...current.uncompositedImage, sourceTaskId: current.taskId || current.uncompositedImage.sourceTaskId || "", durationMs: current.uncompositedImage.durationMs ?? null, prompt: log.prompt, userInput: log.userInput, optimized: log.optimized === true }, 0, sceneId, { images: { ...log.referenceImages, primary: original }, selection: { ...log.selection, mask }, form: log.form, config: log.config }, text => setNotice(uiText(text)), { ownerId: user.id, prompt: log.prompt });
            } else throw new Error("缺少待保存的最终图或原始合成图，不会重新生成");
            if (revision !== epoch.current || useUserStore.getState().user?.id !== user.id) throw new Error("员工或场景已变化，已停止显示结果");
            const nextResults = log.results.map(item => item.id === completed.id ? completed : item);
            const updated = { ...log, results: nextResults, images: nextResults.flatMap(item => item.image ? [item.image] : []), successCount: nextResults.filter(item => item.status === "success").length, failCount: nextResults.filter(item => item.status === "failed").length };
            if (historyPreviewLog?.id === log.id) setHistoryPreviewLog(updated);
            if (activeLog?.id === log.id) { setResults(nextResults); setActiveLog(updated); }
            rememberLog(updated);
            try { await history.save(serializeSceneLog(updated)); }
            catch { pendingHistoryWrites.current.set(updated.id, updated); setHistoryWriteRevision(value => value + 1); }
            if (completed.status === "success") setNotice(uiText("最终成果已保存到账号云端，没有重新生成或扣费。"));
            else setError(uiText(completed.error || "最终成果尚未保存"));
        } catch (caught) { if (revision === epoch.current) setError(uiText(errorText(caught))); }
        finally { release(); if (revision === epoch.current) setRunning(false); }
    };

    const queryResult = async (result: SceneResult, continueSubmission = false, observationSignal?: AbortSignal) => {
        const automatic = Boolean(observationSignal);
        const previewSource = historyPreviewLog?.results.some(item => item.id === result.id) ? historyPreviewLog : null;
        const sourceLog = automatic ? activeLog?.results.some(item => item.id === result.id) ? activeLog : previewSource : previewSource || activeLog;
        if (!user || !history || !sourceLog || running || loading || queryingResult.current || !canQuerySceneResult(result) || (automatic && continueSubmission)) return;
        const release = workbenchSubmissions.acquire(`creative:${scope}`);
        if (!release) return;
        queryingResult.current = true;
        const revision = epoch.current, viewRevision = viewEpoch.current, originalId = sourceLog.id;
        const previewRevision = previewEpoch.current;
        const previewOnly = automatic && sourceLog.id !== activeLog?.id;
        const controller = new AbortController(); observationControllers.current.add(controller);
        const signal = observationSignal ? AbortSignal.any([controller.signal, observationSignal]) : controller.signal;
        const assertCurrent = () => { signal.throwIfAborted(); if (revision !== epoch.current || viewRevision !== viewEpoch.current || (previewOnly && previewRevision !== previewEpoch.current) || useUserStore.getState().user?.id !== user.id) throw new Error("员工或场景已变化，未继续原请求"); };
        if (!automatic) { returnToCurrentTask(); setObservationStopped(false); setRunning(true); setOptimizing(false); setError(null); setNotice(null); }
        try {
            assertCurrent();
            let log = pendingHistoryWrites.current.get(originalId) || await history.read(originalId);
            let currentResult = log.results.find(item => item.id === result.id);
            if (!currentResult) throw new Error("原结果记录已变化，请重新打开历史");
            assertCurrent();
            const commit = async (next: ReturnType<typeof sceneObservation>, patch: Partial<SceneLog> = {}, retainResult = false) => {
                assertCurrent();
                const results = log.results.map(item => item.id === next.id ? next : item);
                log = { ...log, ...patch, results, images: results.flatMap(item => item.image ? [item.image] : []), successCount: results.filter(item => item.status === "success").length, failCount: results.filter(item => item.status === "failed" && item.failureKind !== "uncertain").length };
                let saveError: string | null = null;
                try {
                    await history.save(serializeSceneLog(log)); assertCurrent();
                    if (pendingHistoryWrites.current.delete(log.id)) setHistoryWriteRevision(value => value + 1);
                } catch (caught) {
                    assertCurrent();
                    if (!retainResult) throw caught;
                    pendingHistoryWrites.current.set(log.id, log);
                    setHistoryWriteRevision(value => value + 1);
                    saveError = uiText("生成结果仍保留在页面，但本地记录保存失败：{value1}", { value1: errorText(caught) });
                }
                currentResult = next;
                if (previewOnly) setHistoryPreviewLog(log);
                else {
                    setActiveLog(log); setResults(results); setSelectedPrompt(log.prompt);
                    setHistoryPreviewLog(current => current?.id === log.id ? log : current);
                }
                rememberLog(log); setError(saveError);
            };
            if (!canQuerySceneResult(currentResult)) {
                log = await hydrateLog(log); assertCurrent();
                const saved = log.results.find(item => item.id === result.id)!;
                await commit(sceneObservation(saved, saved), {}, true);
                return;
            }
            let original: Awaited<ReturnType<typeof readSceneRequest>>;
            try {
                original = await readSceneRequest(log, currentResult, user.id, undefined, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
            } catch (caught) {
                assertCurrent();
                await commit(sceneObservation(currentResult, { status: "failed", failureKind: "uncertain", error: "暂时无法读取原任务，请刷新进度；不会重新生成。" }));
                throw caught;
            }
            assertCurrent();
            const restoreSnapshot = async () => {
                if (!log.selection) return { images: log.referenceImages, selection: null };
                const restoredImages: SceneImages = Object.fromEntries(await Promise.all(Object.entries(log.referenceImages).map(async ([slot, image]) => [slot, await restoreLocalInput(image!)])));
                const restoredSelection = { ...log.selection, mask: await restoreLocalInput(log.selection.mask) };
                if (!selectionMatchesSource(restoredSelection, restoredImages.primary)) throw new Error("原选区与参考图不匹配，未恢复或提交");
                assertCurrent(); return { images: restoredImages, selection: restoredSelection };
            };
            if (original.task) {
                let task = original.task;
                if (continueSubmission && classifyTaskRecovery(task) === "resume") {
                    try { task = await recoverQueuedTask(task.id, signal); }
                    catch (caught) { if (!(caught instanceof QueuedTaskFailedError)) throw caught; task = caught.task; }
                    assertCurrent();
                }
                const patch = { prompt: task.prompt || log.prompt, userInput: task.userInput || log.userInput, optimized: task.optimized === true };
                if (task.status === "success") {
                    if (!task.resultUrls[0]) throw new Error("原任务成功但未返回结果图片，请勿重新生成");
                    const snapshot = await restoreSnapshot(); assertCurrent();
                    const completed = await storeSceneResult(sceneObservation(currentResult, { status: "pending", taskId: task.id, finalSave: currentResult.finalSave }), { id: `${task.id}:0`, dataUrl: task.resultUrls[0], sourceTaskId: task.id, durationMs: completedTaskDurationMs(task), prompt: patch.prompt, userInput: patch.userInput, optimized: patch.optimized }, 0, sceneId, { ...snapshot, form: log.form, config: log.config }, text => setNotice(uiText(text)), { ownerId: user.id, prompt: patch.prompt });
                    await commit(sceneObservation(completed, completed), patch, true); setNotice(uiText(completed.status === "success" ? "已找回原任务结果，没有重新生成。" : completed.error || "原任务已成功，最终成果尚未保存。"));
                } else if (classifyTaskRecovery(task) === "terminal") {
                    await commit(sceneObservation(currentResult, sceneFailure(new QueuedTaskFailedError(task), true, task.id, task.requestId)), patch);
                } else if (task.status === "paused") {
                    await commit(sceneObservation(currentResult, sceneFailure(new QueuedTaskPausedError(task), true, task.id, task.requestId)), patch);
                } else if (["waiting", "processing"].includes(task.status)) {
                    await commit(sceneObservation(currentResult, { taskId: task.id, requestId: task.requestId, status: "pending", progress: task.pausedKind === "result_repair" ? "saving" : task.pausedKind === "awaiting_query" ? "querying" : "generating", error: taskRepairMessage(task) ?? "图片正在生成，完成后会自动显示。" }), patch);
                    if (!automatic) setNotice(uiText("图片仍在生成，完成后会自动显示。"));
                } else {
                    await commit(sceneObservation(currentResult, { taskId: task.id, requestId: task.requestId, status: "failed", failureKind: "uncertain", recovery: "investigate", error: "原任务状态待核查，请联系管理员。" }), patch);
                }
                return;
            }
            const compilation = original.compilation;
            if (compilation?.status === "failed") {
                await commit(sceneObservation(currentResult, { status: "failed", failureKind: "local", error: generationErrorMessage(compilation.message || "原提示词优化已失败，未创建图片任务。", 422, compilation.errorCode) }));
                return;
            }
            if (compilation?.status === "optimizing") {
                await commit(sceneObservation(currentResult, log.userInput?.preparation==="original"
                    ? {status:"pending",progress:"submitting",error:"正在核对设计输入，尚未确认出图。"}
                    : {status:"pending",progress:"preparing",error:"正在准备提示词，请稍候。"}));
                return;
            }
            if (compilation?.questions?.length) {
                await commit(sceneObservation(currentResult, { status: "failed", failureKind: "local", error: `请补充要求后重新生成：${compilation.questions.join("；")}` }));
                return;
            }
            if (compilation?.status !== "success" || !compilation.prompt?.trim()) {
                await commit(sceneObservation(currentResult, { status: "failed", failureKind: "uncertain", error: "正在查询原任务，不会重新生成。" }));
                return;
            }
            await commit(sceneObservation(currentResult, { status: "failed", failureKind: "uncertain", compilationId: compilation.id, error: "准备已完成，图片尚未开始生成。点击“继续生成”可沿用已保存的设置。" }), { prompt: compilation.prompt, optimized: compilation.optimized });
            if (!continueSubmission) return;
            if (!toolEnabled || !log.userInput || !log.submittedReferences || !sceneRootRequestId(currentResult)) throw new Error("缺少原始提交归档或场景已停用，无法安全继续原请求");
            const restoredReferences = await Promise.all(log.submittedReferences.map(restoreLocalInput));
            const snapshot = await restoreSnapshot(); assertCurrent();
            const promptInput = { ...log.userInput, compilationId: compilation.id };
            const requestConfig = { ...effectiveConfig, ...log.config, count: "1" };
            let submitted = false;
            try {
                const options = { operationType, tool: `creative-${sceneId}`, requestId: sceneRootRequestId(currentResult), promptInput, signal: controller.signal, cancelOnAbort: () => false,
                    onSubmissionStarted: async () => { await commit(sceneObservation(currentResult!, { status: "pending", progress: "submitting", error: "正在提交原图片请求。" })); submitted = true; },
                    onSubmitted: async (ids: string[]) => { await commit(sceneObservation(currentResult!, { taskId: ids[0], status: "pending", progress: "generating", error: "图片正在生成，完成后会自动显示。" })); } };
                const generated = restoredReferences.length ? await requestEdit(requestConfig, compilation.prompt, restoredReferences, undefined, options) : await requestGeneration(requestConfig, compilation.prompt, options);
                assertCurrent();
                const completed = await storeSceneResult(sceneObservation(currentResult!, { status: "pending", finalSave: currentResult!.finalSave }), generated[0], 0, sceneId, { ...snapshot, form: log.form, config: log.config }, text => setNotice(uiText(text)), { ownerId: user.id, prompt: compilation.prompt });
                await commit(sceneObservation(completed, completed), { prompt: generated[0]?.prompt || compilation.prompt, userInput: generated[0]?.userInput || promptInput, optimized: generated[0]?.optimized ?? compilation.optimized });
            } catch (caught) {
                assertCurrent();
                await commit(sceneObservation(currentResult!, sceneFailure(caught, submitted, currentResult!.taskId, currentResult!.requestId)));
            }
        } catch (caught) { if (!signal.aborted && revision === epoch.current && viewRevision === viewEpoch.current && useUserStore.getState().user?.id === user.id) setError(uiText(automatic ? "暂时无法获取进度，稍后会自动更新。" : errorText(caught))); }
        finally { observationControllers.current.delete(controller); release(); queryingResult.current = false; if (!automatic && revision === epoch.current) { setRunning(false); setOptimizing(false); } }
    };

    // Reuse the shared GET-only observer. A restored request never starts another
    // generation or resumes a paused upstream task without an explicit action.
    const reconcileCurrentResults = useRef<(signal: AbortSignal) => Promise<void>>(async () => {});
    reconcileCurrentResults.current = async signal => {
        const revision = epoch.current;
        for (const log of pendingHistoryWrites.current.values()) {
            signal.throwIfAborted();
            if (!history || log.ownerId !== user?.id || useUserStore.getState().user?.id !== user?.id) return;
            try { await history.save(serializeSceneLog(log)); }
            catch { continue; }
            signal.throwIfAborted();
            if (revision !== epoch.current || useUserStore.getState().user?.id !== log.ownerId) return;
            if (pendingHistoryWrites.current.get(log.id) !== log) continue;
            pendingHistoryWrites.current.delete(log.id); setHistoryWriteRevision(value => value + 1);
            rememberLog(log);
            if (!pendingHistoryWrites.current.size) setError(current => current?.startsWith(uiText("生成结果仍保留在页面，但本地记录保存失败：{value1}", { value1: "" })) ? null : current);
        }
        if (!workbenchTask.active) return;
        const pending = [...results, ...(historyPreviewLog && historyPreviewLog.id !== activeLog?.id ? historyPreviewLog.results : [])].filter(canQuerySceneResult);
        for (const result of pending) {
            signal.throwIfAborted();
            await queryResult(result, false, signal);
        }
    };
    const previewPending = historyPreviewLog?.results.filter(canQuerySceneResult) || [];
    const reconciliationKey = [activeLog ? `${activeLog.id}:${results.filter(canQuerySceneResult).map(result => `${result.id}:${result.taskId || ""}`).join("|")}` : "", previewPending.length ? `${historyPreviewLog!.id}:${previewPending.map(result => `${result.id}:${result.taskId || ""}`).join("|")}` : "", historyWriteRevision].join(";");
    const canReconcile = !observationStopped && !running && !loading && user?.status === "active";
    const autoObserving = Boolean(canReconcile && workbenchTask.active && (results.some(canQuerySceneResult) || previewPending.length));
    const reconciling = autoObserving || Boolean(canReconcile && pendingHistoryWrites.current.size);
    useEffect(() => {
        if (!reconciling || !reconciliationKey) return;
        const controller = new AbortController(); observationControllers.current.add(controller);
        void watchTaskReconciliation({ taskIds: [...results, ...previewPending].flatMap(result => canQuerySceneResult(result) && result.taskId ? [result.taskId] : []), signal: controller.signal,
            reconcile: () => reconcileCurrentResults.current(controller.signal),
        }).catch(() => { /* Unmount, stop, task switch and account changes dispose this observer. */ });
        return () => { controller.abort(); observationControllers.current.delete(controller); };
    }, [scope, reconciliationKey, reconciling, user?.id]);

    const resultAction = async (action: "saveAsset" | "canvas" | "reference", image: SceneImage) => {
        const sourceLog = historyPreviewLog || activeLog;
        if (!resultActions || !sourceLog || resultActionGate.current || running) return;
        const revision = epoch.current;
        resultActionGate.current = true; setResultActionBusy(true); setError(null); setNotice(null);
        try {
            const value = await resultActions[action](image, sourceLog);
            if (revision !== epoch.current) return;
            if (action === "saveAsset") { setNotice(uiText("原图已保存到素材库。")); return; }
            return value;
        } catch (caught) { if (revision === epoch.current) setError(uiText(errorText(caught))); }
        finally { resultActionGate.current = false; if (revision === epoch.current) setResultActionBusy(false); }
    };

    const download = async (image: SceneImage, index = 0) => {
        try {
            const url = await resolveImageUrl(image.storageKey, image.dataUrl);
            if (!url) throw new Error("原图已不可用");
            const response = await fetch(url);
            if (!response.ok) throw new Error(`原图读取失败（${response.status}）`);
            const blob = await response.blob();
            const node = imageCopyEditorNode({ ...image, title: image.name || `设计结果-${index + 1}`, mimeType: blob.type || image.mimeType });
            saveAs(blob, canvasImageDownloadFileName(node));
        } catch (caught) { setError(uiText(errorText(caught))); }
    };

    const updateForm: typeof setForm = (value) => { viewEpoch.current += 1; setRestoring(false); setPreviewing(false); setSelectedPrompt(null); setForm(value); };
    return { form, setForm: updateForm, images, setImage, setAsset, selection, saveSelection, clearSelection: () => { if (!running) { viewEpoch.current += 1; setRestoring(false); setPreviewing(false); setSelectedPrompt(null); setSelection(null); setError(null); } }, saveLocalResult, config, updateConfig, model, profile, count, running, optimizing, loading,
        uploading: uploadCount > 0, logs, historyTotal, historyHasMore, historyLoading, loadMoreHistory, deleteLogs, stopObserving,
        activeLog: historyPreviewLog || activeLog, selectedPrompt: historyPreviewLog?.prompt ?? selectedPrompt,
        previewing, previewLog, isHistoryPreview: Boolean(historyPreviewLog), returnToCurrentTask, selectResultPrompt,
        results: previewing ? [] : historyPreviewLog?.results || results, currentResultCount: results.length, generate, restoreLog, reset, error, validation,
        quotaBlocked, estimatedCredits: estimateValue.credits, download, startedAt, notice, resultActionBusy, resultAction, retryResult, retryFinalSave, queryResult, autoObserving, recoveredRequestId };
}
