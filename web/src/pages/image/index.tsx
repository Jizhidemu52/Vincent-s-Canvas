import { MobileOptions } from "@/components/mobile-options";
import { MobileWorkbenchSwitch, type WorkbenchPane } from "@/components/mobile-workbench-switch";
import { uiText, useUiText, getUiLocale } from "@/lib/i18n";
import { displayNotice, DisplayText, DisplayTranslationPreview, useDisplayText  } from "@/hooks/use-display-text";
import { GenerationAccountHistory } from "@/components/generation-account-history";
import { formatBeijingDateTime } from "@/lib/beijing-time";
import { PromptOptimizeButton } from "@/components/prompt-optimize-button";
import type { PromptInputData, PromptScene } from "../../../../shared/prompt-contracts";
import { NANO_BANANA_PARTS_PROMPT, nanoBananaQuickRequest, type NanoBananaQuickAction } from "../../../../shared/nano-banana-image-options";
import { carryoverRequirementsSchema } from "../../../../shared/design-brief";
import { ArrowLeft, ArrowRight, BookmarkPlus, BookOpen, CheckSquare, ClipboardPaste, Code2, Download, FolderPlus, History, ImagePlus, Layers, LayoutGrid, LoaderCircle, PenLine, Plus, Share2, SlidersHorizontal, Sparkles, Trash2, Upload } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { handleSubmitShortcut } from "@/lib/submit-shortcut";
import { App, Button, Checkbox, Dropdown, Empty, Image, Input, Modal, Tag, Tooltip, Typography } from "antd";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { createWorkspaceStorage } from "@/lib/workspace-storage";
import { saveAs } from "file-saver";

import { ImagePrimarySettings, imageQualityLabel, imageSizeLabel } from "@/components/image-settings-panel";
import { ModelPicker } from "@/components/model-picker";
import { canvasModelPresentation } from "@/lib/canvas/canvas-model-picker-options";
import { ImageGenerationSettingsDialog } from "@/components/image-generation-settings-dialog";
import { GenerationElapsed } from "@/components/generation-elapsed";
import { GenerationQueueProgress } from "@/components/generation-queue-progress";
import { upsertGenerationLog } from "@/lib/generation-log-update";
import { deleteHistoryEntries } from "@/lib/history-batch-delete";
import { useGenerationDraft } from "@/hooks/use-generation-draft";
import { isOrdinaryPromptUrl, usePromptUrlHandoff } from "@/hooks/use-prompt-url-handoff";
import { useImageDrop } from "@/hooks/use-image-drop";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { generationErrorMessage, generationErrorDiagnostic, isImageResultProcessingFailure, mergeGenerationDiagnostics, shouldConfirmPromptReuse } from "@/lib/generation-feedback";
import { GenerationDiagnostic } from "@/components/generation-diagnostic";
import { useResultCanvas } from "@/hooks/use-result-canvas";
import { GenerationTaskCancel } from "@/components/generation-task-cancel";
import { useGenerationWorkspace } from "@/hooks/use-generation-workspace";
import { WorkbenchTasks, useWorkbenchTask } from "@/components/workbench-tasks";
import { DEFAULT_WORKBENCH_TASK, matchesWorkbenchTask } from "@/lib/workbench-task-state";
import { useImageCopyEditor } from "@/hooks/use-image-copy-editor";
import { useImagePreview } from "@/hooks/use-image-preview";
import { imageCopyEditorNode } from "@/lib/image-edit-copy";
import { canvasImageDownloadFileName, canvasImageReferenceIdentity } from "@/lib/canvas/canvas-image-filename";
import { workbenchSubmissions } from "@/lib/submission-gate";
import { ReferenceImageTray } from "@/components/reference-images/reference-image-tray";
import { useToolConfig } from "@/hooks/use-tool-config";
import { requireToolKey } from "@/services/api/tool-runtime";
import { PromptSelectDialog } from "@/components/prompts/prompt-select-dialog";
import { AssetPickerModal, type InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import { deploymentFeatures } from "@/lib/deployment-features";
import { pastedImageFiles, readClipboardImages } from "@/lib/clipboard-images";
import { useCanManageConfig } from "@/hooks/use-can-manage-config";
import { toolModeOperation, type AdminToolMode } from "@/lib/admin-domain";
import { createImageReferenceItem, dedupeImageReferences, validateImageReferences } from "@/lib/image-reference-policy";
import { buildDirectImagePrompt, imageReferenceRoles, imageReferencesMatch, initializeImageReferenceRoles } from "@/lib/image-reference-prompt";
import { readImageOptions } from "@/lib/image-advanced-settings";
import { modelOptionLabel, modelOptionName, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { imageModelDisplayName } from "@/lib/model-display";
import { nanoid } from "nanoid";
import { formatBytes, formatDuration, getDataUrlByteSize, readImageMeta } from "@/lib/image-utils";
import { completedTaskDurationMs } from "@/lib/completed-task-duration";
import { imageTaskParameters, requestEdit, requestGeneration } from "@/services/api/image";
import { deleteStoredImages, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { uploadUserImage } from "@/services/user-image-upload";
import { useBusinessConfigStore } from "@/stores/use-business-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { fetchServerAssetContent, recordServerAssetEvent } from "@/services/api/server-assets";
import { useAssetStore } from "@/stores/use-asset-store";
import type { ImageReferenceItem, ImageReferenceOrigin, ReferenceImage } from "@/types/image";
import { hydrateImageLogMedia } from "./image-log-media";
import { refreshImageLogDuration } from "./image-log-duration";
import { imageLogMatchesTool, partitionImageLogs } from "./image-log-scope";
import { getQueuedTask, getQueuedTaskByRequestId, recoverQueuedTask, waitForTasks, QueuedTaskFailedError, QueuedTaskPausedError, QueuedTaskSubmissionUncertainError } from "@/services/api/generation-tasks";
import { TaskObservationStoppedError } from "@/services/api/task-observation";
import { imageInvestigationMessage, imageSubmissionPause, observesPendingImage, findPendingImageTask, pendingImagesForWorkspace, snapshotImageRequest, updateImageResultForRecord, type PendingImage, type ImageRequestSnapshot } from "./image-pending";
import { classifyTaskRecovery, submissionInvestigationMessage, watchTaskReconciliation } from "@/services/api/task-result-reconciliation";
import { restoreGenerationDraft } from "@/services/api/generation-history";
import { ImageLogThumbnail } from "@/components/image-log-thumbnail";
import { GarmentRecipePanel } from "../creative/garment-recipe-panel";
import { garmentReferencesMatch, type GarmentRecipe } from "@/lib/garment-recipe";
import { CREATIVE_REQUIREMENT_PLACEHOLDER, type CreativePreset } from "@/lib/creative-presets";
import "./image-workbench.css";
const SeamlessStitchPage = lazy(() => import("@/pages/image/seamless-stitch").then(module => ({ default: module.SeamlessStitchPage })));
const CanvasImageEditorDialog = lazy(() => import("@/components/canvas/canvas-image-editor-dialog").then(module => ({ default: module.CanvasImageEditorDialog })));
import { hydratePromptReuse, savePromptFromTask } from "@/services/api/prompts";
import { promptImageSettings } from "@/lib/prompt-editor-parameters";
import { useDesignLibraryShare } from "@/pages/design-library/use-design-library-share";
import { consumePlacementAiHandoff, placementDraftScope, placementHandoffToken } from "@/pages/design-workbench/local/placement/ai-handoff";
import { consumeDesignHandoff, designDraftScope, designHandoffToken } from "@/lib/design-handoff";
import { PracticeExampleRecord } from "@/components/design-examples";
import { isQuickImageTool, quickImageReferenceFileError } from "@/lib/quick-image-tools";
import "./image-workbench.css";

type GeneratedImage = {
    id: string;
    dataUrl: string;
    storageKey?: string;
    durationMs: number | null;
    width: number;
    height: number;
    bytes: number;
    mimeType?: string;
    sourceTaskId?: string;
    imageName?: string;
    imageVersion?: number;
    imageOriginId?: string;
    prompt?: string;
    userInput?: PromptInputData;
    optimized?: boolean;
};

type GenerationResult = {
    id: string;
    // View-only identity: retry may replace the request id without replacing its gallery slot.
    displayId?: string;
    status: "pending" | "success" | "failed" | "paused";
    image?: GeneratedImage;
    error?: string;
    diagnostic?: string;
    reviewTaskId?: string;
    storageWarning?: string;
    recovery?: PendingImage;
    origin?: Pick<PendingImage, "tool" | "workspaceId">;
    snapshot?: ImageRequestSnapshot;
    createdAt?: number;
    taskId?: string;
    requestId?: string;
};

type ReturnedImage = { id: string; dataUrl: string; durationMs?: number | null; sourceTaskId?: string; prompt?: string; optimized?: boolean; userInput?: PromptInputData };
type ConfirmedImageResult = { images: GeneratedImage[]; cacheWarning?: string; storageWarning?: string; savePending?: boolean };
type ImageResultCommit = { stopped: boolean; record: PendingImage; confirmed?: ConfirmedImageResult; promise?: Promise<GeneratedImage> };

type GenerationLog = {
    id: string;
    ownerId?: string;
    tool?: string;
    workspaceId?: string;
    createdAt: number;
    title: string;
    prompt: string;
    userInput?: PromptInputData;
    optimized?: boolean;
    time: string;
    model: string;
    config: GenerationLogConfig;
    references: ReferenceImage[];
    durationMs: number | null;
    successCount: number;
    failCount: number;
    imageCount: number;
    size: string;
    quality: string;
    status: "成功" | "失败";
    images: GeneratedImage[];
    thumbnails: string[];
};

type GenerationLogConfig = Pick<AiConfig, "model" | "imageModel" | "quality" | "size" | "count" | "imageOptions">;

type UpdateAiConfig = <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => void;

import { adaptImageModelSettings, imageModelProfile, imageReferenceSizeIsAutomatic, normalizeImageModelSettings, useImageModelProfile } from "@/lib/image-model-settings";

const LOG_STORE_KEY = "wireless-canvas:image_generation_logs";
const RESULT_ACTION_BUTTON_CLASS = "min-w-0 px-2 [&_.ant-btn-icon]:shrink-0 [&>span:last-child]:min-w-0 [&>span:last-child]:truncate";
const logStore = createWorkspaceStorage("image_generation_logs");
const creativeLogStore = createWorkspaceStorage("creative_generation_logs");
const pendingImageStore = createWorkspaceStorage("image_pending_tasks");
// Saved results notify only the matching employee/tool workspace.
const imageLogListeners = new Set<(log: GenerationLog, preserveView?: boolean) => void>();
// A remounted workspace may observe the same completed task while its original
// view is still importing the image. Share only that in-flight commit lifetime.
const imageResultCommits = new Map<string, ImageResultCommit>();

type GenerationToolMode = Exclude<AdminToolMode, "gpt-chat" | "batch-image-edit" | "seamless-stitch">;

const imageToolModes: Record<GenerationToolMode, { title: string; description: string; placeholder: string; button: string; projectId: string; requiresReference: boolean }> = {
    "remove-background": { title: "一键去背景", description: "上传图片，一键去除背景，可下载透明 PNG 或白底 JPG。", placeholder: "", button: "一键去背景", projectId: "tool-remove-background", requiresReference: true },
    "vectorize": { title: "图片转矢量图", description: "上传图片，生成可编辑的 SVG 矢量图。", placeholder: "", button: "转为 SVG", projectId: "tool-vectorize", requiresReference: true },
    "hd-upscale": { title: "高清放大", description: "上传图片，生成可下载的高清大图。", placeholder: "", button: "高清放大", projectId: "tool-hd-upscale", requiresReference: true },
    "item-extract": { title: "提取产品图", description: "上传一张产品来源图，生成白底平放的完整产品图。AI 会补足必要遮挡，不是仅删除背景，也不代表真实隐藏结构。", placeholder: "", button: "提取产品图", projectId: "tool-item-extract", requiresReference: true },
    "midjourney-blend": {
        title: "MJ 多图融合",
        description: "上传 2–4 张参考图进行融合，不使用提示词。可独立调整生成速度、布局与自由比例。",
        placeholder: "",
        button: "开始融合",
        projectId: "tool-midjourney-blend",
        requiresReference: true,
    },
    "image-generation": {
        title: "图像生成",
        description: "用提示词生成新图片，生成结果会保存到历史记录。",
        placeholder: "描述画面主体、风格、构图、光线和用途",
        button: "开始生成",
        projectId: "image-workbench",
        requiresReference: false,
    },
    "detail-enhance": {
        title: "细节增强",
        description: "上传原图，增强细节与质感，原图保持不变。",
        placeholder: "描述需要增强的细节、材质、清晰度和保留要求",
        button: "开始增强",
        projectId: "tool-detail-enhance",
        requiresReference: true,
    },
    "image-edit": {
        title: "图片编辑",
        description: "基于参考图做局部编辑、替换、修复或风格调整。",
        placeholder: "描述要编辑的位置、保留内容和希望得到的结果",
        button: "开始编辑",
        projectId: "tool-image-edit",
        requiresReference: true,
    },
    "angle-control": {
        title: "角度控制",
        description: "让产品或角色换一个视角。",
        placeholder: "描述目标角度，例如正面、侧面、俯视、三视图或 45 度视角",
        button: "生成角度图",
        projectId: "tool-angle-control",
        requiresReference: true,
    },
};

function resolveImageToolMode(value: string | null): GenerationToolMode {
    if (value === "detail-enhance" || value === "image-edit" || value === "angle-control" || value === "midjourney-blend" || isQuickImageTool(value)) return value;
    return "image-edit";
}

export default function ImagePage() {
    useUiText();
    const [searchParams] = useSearchParams();
    return searchParams.get("tool") === "seamless-stitch" ? <Suspense fallback={<div className="wb-page wb-empty" role="status">{uiText("正在打开无缝拼接…")}</div>}><SeamlessStitchPage /></Suspense> : <ImageGenerationPage />;
}

export function ImageGenerationPage({ creativePreset }: { creativePreset?: CreativePreset } = {}) {
    useUiText();
    const [searchParams] = useSearchParams();
    const { pathname, key: navigationKey } = useLocation();
    const ownerId = useUserStore(state => state.user?.id);
    const historyTool = creativePreset ? `creative-${creativePreset.id}` : resolveImageToolMode(isQuickImageTool(pathname.slice(1)) ? pathname.slice(1) : searchParams.get("tool"));
    const placementToken = placementHandoffToken(searchParams, historyTool);
    const designToken = historyTool === "image-edit" ? searchParams.get("designToken") : null;
    const boardKey = JSON.stringify([historyTool, placementToken, designToken]);
    return <WorkbenchTasks key={JSON.stringify([ownerId, boardKey])} ownerId={ownerId} boardKey={boardKey} urlInputKey={isOrdinaryPromptUrl(searchParams) ? navigationKey : undefined}><ImageGenerationWorkspace creativePreset={creativePreset} historyTool={historyTool} /></WorkbenchTasks>;
}

function ImageGenerationWorkspace({ creativePreset, historyTool }: { creativePreset?: CreativePreset; historyTool: string }) {
    useUiText();
    const display = useDisplayText();
    const workbenchTask = useWorkbenchTask();
    const acceptsUrlInput = workbenchTask.id === DEFAULT_WORKBENCH_TASK;
    const quickTool = isQuickImageTool(historyTool);
    const standaloneImageTool = quickTool && historyTool !== "item-extract";
    const { message, modal } = App.useApp();
    const libraryShare = useDesignLibraryShare();
    const resultCanvas = useResultCanvas();
    const [searchParams] = useSearchParams();
    const designRequested = acceptsUrlInput && historyTool === "image-edit" && searchParams.has("designToken");
    const designToken = designRequested ? designHandoffToken(searchParams, "image-edit") : null;
    const placementToken = designRequested || !acceptsUrlInput ? null : placementHandoffToken(searchParams, historyTool);
    const inputDraftScope = workbenchTask.draftScope(designToken ? designDraftScope(designToken, "image-edit") : designRequested ? "image-edit:design:invalid" : placementToken ? placementDraftScope(placementToken) : historyTool);
    const workspaceId = workbenchTask.id === DEFAULT_WORKBENCH_TASK && !designRequested && !placementToken ? DEFAULT_WORKBENCH_TASK : inputDraftScope;
    const [placementStatus, setPlacementStatus] = useState<"loading" | "ready" | "error">(placementToken ? "loading" : "ready");
    const [placementError, setPlacementError] = useState("");
    const [placementAttempt, setPlacementAttempt] = useState(0);
    const [designStatus, setDesignStatus] = useState<"loading" | "ready" | "error">(designRequested ? "loading" : "ready");
    const [designError, setDesignError] = useState("");
    const [designAttempt, setDesignAttempt] = useState(0);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const loadedRecreateAssetsRef = useRef(new Set<string>());
    const loadedReuseTokenRef = useRef(new Set<string>());
    const generateRef = useRef<() => Promise<void>>(async () => undefined);
    const restoredInitialResultRef = useRef(false);
    const pendingRestoreRevision = useRef(0);
    const removedPendingIds = useRef(new Set<string>());
    const resultViewPinnedRef = useRef(false);
    const inputRevision = useRef(0);
    const previewRevision = useRef(0);
    const logRefreshRevision = useRef(0);
    const {
        logs, setLogs, running, setRunning, startedAt, setStartedAt, activeTaskId, setActiveTaskId,
        previewLoading, setPreviewLoading, logsOpen, setLogsOpen, settingsOpen, setSettingsOpen,
        promptDialogOpen, setPromptDialogOpen, assetPickerOpen, setAssetPickerOpen,
        selectedLogIds, setSelectedLogIds, previewLog, setPreviewLog, deleteConfirmOpen, setDeleteConfirmOpen,
        deletingLogs, deleteSelectedHistory,
    } = useGenerationWorkspace<ImageReferenceItem, GenerationLog>();
    const [deleteLogIds, setDeleteLogIds] = useState<string[]>([]);
    const restoreBusy = useRef(false);
    const [restoringHistory, setRestoringHistory] = useState(false);
    const defaults = useEffectiveConfig("image");
    const [draftConfig, setDraftConfig, configReady] = useGenerationDraft<Partial<AiConfig>>(`${inputDraftScope}:settings`, {});
    const baseConfig = { ...defaults, ...draftConfig };
    const config = baseConfig;
    const referenceMode = historyTool === "image-generation" || historyTool === "creative-text-to-style" ? "generate" : "edit";
    const [references, setReferences, referencesReady] = useGenerationDraft<ImageReferenceItem[]>(`${inputDraftScope}:references`, [], async items => initializeImageReferenceRoles(await Promise.all(items.map(async item => ({ ...item, dataUrl: await resolveImageUrl(item.storageKey, item.dataUrl) }))), referenceMode));
    const toolKey = requireToolKey(historyTool === "detail-enhance" || historyTool === "hd-upscale" ? "upscale" : historyTool === "image-generation" || historyTool === "midjourney-blend" || historyTool === "creative-text-to-style" ? "image_generation" : "inpaint", historyTool === "remove-background" || historyTool === "vectorize" || historyTool === "item-extract" ? "image-edit" : historyTool === "hd-upscale" ? "detail-enhance" : historyTool);
    const businessModels = useBusinessConfigStore(state => state.models);
    const blendModels = businessModels.filter(item => item.imageParameterProfile === "blend" || item.imageParameterProfile === "midjourney-blend" || item.modelId === "midjourney-blend");
    const baseImageModel = baseConfig.imageModel || baseConfig.model;
    const selectedImageModel = historyTool === "midjourney-blend"
        ? (blendModels.find(item => item.modelId === baseImageModel || item.id === baseImageModel) || blendModels[0])?.modelId || ""
        : baseImageModel;
    const managedConfig = useToolConfig({ ...baseConfig, model: selectedImageModel, imageModel: selectedImageModel }, toolKey);
    const effectiveConfig = quickTool ? { ...baseConfig, model: "", imageModel: "", count: "1", size: "auto", quality: "", imageOptions: "", systemPrompt: "" } : managedConfig;
    const updateConfig: UpdateAiConfig = useCallback((key, value) => setDraftConfig(current => current[key] === value ? current : { ...current, [key]: value }), [setDraftConfig]);
    const updateInputConfig: UpdateAiConfig = (key, value) => { inputRevision.current += 1; updateConfig(key, value); };
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const canManageConfig = useCanManageConfig();
    const user = useUserStore((state) => state.user);
    const estimate = useBusinessConfigStore((state) => state.estimate);
    const addAsset = useAssetStore((state) => state.addAsset);
    const [optimizingPrompt, setOptimizingPrompt] = useState(false);
    const [actualPreviewOpen, setActualPreviewOpen] = useState(false);
    const [optimizedDraft, setOptimizedDraft] = useState<{ prompt: string; input: PromptInputData; references: ReferenceImage[]; context?: string }>();
    const [prompt, setPrompt, promptReady] = useGenerationDraft(`${inputDraftScope}:prompt`, creativePreset?.prompt || "", designRequested ? async value => {
        if (typeof value !== "string") throw new Error("设计草稿提示词无法读取");
        return value;
    } : undefined);
    const [carryoverRequirements, setCarryoverRequirements, carryoverReady] = useGenerationDraft<string[]>(`${inputDraftScope}:carryoverRequirements`, [], async value => {
        if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw new Error("设计草稿要求无法读取");
        return value;
    });
    const normalizedCarryover = carryoverRequirements.map(value => value.trim()).filter(Boolean);
    const carryoverValidation = carryoverRequirementsSchema.safeParse(normalizedCarryover);
    const carryoverError = designRequested && !carryoverValidation.success ? uiText("沿用设计要求最多 12 条，每条 800 字符，总计 6000 字符。请调整后再提交。") : "";
    const historyStore = creativePreset ? creativeLogStore : logStore;
    const [mobilePane, setMobilePane] = useState<WorkbenchPane>("form");
    const [results, setResults] = useState<GenerationResult[]>([]);
    // Browsing history must never replace the slots still owned by a submitted task.
    const displayedResults: GenerationResult[] = previewLog
        ? previewLog.images.map(image => ({ id: image.id, status: "success", image }))
        : results;
    const resultViewKey = JSON.stringify([historyTool, workbenchTask.id, workspaceId, previewLog?.id ?? null]);
    const [selectedResultIds, setSelectedResultIds] = useState<Record<string, string>>({});
    const selectedResultIndex = Math.max(0, displayedResults.findIndex(result => (result.displayId || result.id) === selectedResultIds[resultViewKey]));
    const imageEditor = useImageCopyEditor((copy, image) => {
        pendingRestoreRevision.current += 1;
        setResults(current => current.some(result => result.id === copy.assetId) ? current : [...current, { id: copy.assetId, status: "success", image: {
            id: copy.assetId, dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType, durationMs: null,
            imageName: copy.node.metadata?.imageName, imageVersion: copy.node.metadata?.imageVersion, imageOriginId: copy.originId,
            prompt: copy.node.metadata?.prompt,
        } }]);
    });
    const [unclassifiedLogs, setUnclassifiedLogs] = useState<GenerationLog[]>([]);
    const mountedRef = useRef(false);
    const activeSubmissionRef = useRef(false);
    const observationControllers = useRef(new Set<AbortController>());
    const manuallyStoppedIds = useRef(new Set<string>());
    const observationStopRequested = useRef(false);
    const finishingImages = useRef(imageResultCommits);
    const confirmedImageResults = useRef(new Map<string, ConfirmedImageResult>());
    const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
    const [pendingReady, setPendingReady] = useState(false);
    const [pendingReadError, setPendingReadError] = useState("");
    const [pendingReadAttempt, setPendingReadAttempt] = useState(0);
    const latestPendingImages = useRef(pendingImages);
    latestPendingImages.current = pendingImages;
    const pendingStatusCount = pendingImages.filter(record => !confirmedImageResults.current.has(record.id)).length;
    const submitToolbarRef = useRef<HTMLDivElement>(null);
    const [submitToolbarHeight, setSubmitToolbarHeight] = useState(190);
    const [referenceAssetPickerOpen, setReferenceAssetPickerOpen] = useState(false);
    const [readingReferences, setReadingReferences] = useState(false);
    const [referenceScope, setReferenceScope] = useState(0);
    const referenceScopeRef = useRef(referenceScope);
    referenceScopeRef.current = referenceScope;
    const isCurrentReferenceScope = (scope: number) => mountedRef.current && referenceScopeRef.current === scope;
    const resetReferenceScope = () => {
        referenceScopeRef.current += 1;
        setReferenceScope(referenceScopeRef.current);
        setReadingReferences(false);
    };
    useUnsavedGuard(readingReferences, uiText("参考图正在读取，离开可能中断上传。"));
    const [garmentEpoch, setGarmentEpoch] = useState(0);
    const [garmentDraft, setGarmentDraft] = useState<{ scope: string; dirty: boolean; appliedReferences: ReferenceImage[] | null } | null>(null);

    const toolMode = creativePreset?.tool || resolveImageToolMode(historyTool);
    const initialGarmentScenario = creativePreset?.garment;
    const garmentScope = `${user?.id || ""}:${toolMode}:${initialGarmentScenario || ""}:${garmentEpoch}`;
    const activeGarmentDraft = toolMode === "image-edit" && garmentDraft?.scope === garmentScope ? garmentDraft : null;
    const garmentNeedsApply = Boolean(activeGarmentDraft && (activeGarmentDraft.dirty || (activeGarmentDraft.appliedReferences && !garmentReferencesMatch(activeGarmentDraft.appliedReferences, references))));
    const incompleteCreativePrompt = Boolean(creativePreset && prompt.includes(CREATIVE_REQUIREMENT_PLACEHOLDER));
    const resetGarment = useCallback(() => {
        setGarmentEpoch(value => value + 1);
        setGarmentDraft(null);
    }, []);
    const replacePrompt = (text: string) => { inputRevision.current += 1; resetGarment(); setPrompt(text); };
    const reusePrompt = (next: string) => {
        if (!shouldConfirmPromptReuse(prompt, next)) { replacePrompt(next); return; }
        modal.confirm({ title: uiText("替换当前草稿？"), content: uiText("当前提示词已有内容，复用将替换现有输入；浏览结果不会更改草稿。"), okText: uiText("确认替换"), cancelText: uiText("保留草稿"), onOk: () => replacePrompt(next) });
    };
    const handleGarmentDraftChange = useCallback((dirty: boolean) => {
        if (dirty) inputRevision.current += 1;
        setGarmentDraft(current => ({ scope: garmentScope, dirty, appliedReferences: current?.scope === garmentScope ? current.appliedReferences : null }));
    }, [garmentScope]);
    const applyGarmentRecipe = (recipe: GarmentRecipe) => {
        inputRevision.current += 1;
        setPrompt(recipe.prompt);
        setOptimizedDraft({ prompt: recipe.prompt, input: recipe.promptInput, references: recipe.references });
        setReferences(recipe.references.map(item => references.find(reference => reference.id === item.id) || createImageReferenceItem(item, "template")));
        setGarmentDraft({ scope: garmentScope, dirty: false, appliedReferences: recipe.references });
        message.success(uiText("已套用到提示词；检查后点击开始编辑"));
    };
    const toolModeConfig = creativePreset ? { ...imageToolModes[toolMode], title: creativePreset.title, description: creativePreset.description, projectId: `creative-${creativePreset.id}` } : imageToolModes[toolMode];
    const operationType = toolModeOperation(toolMode) as "image_generation" | "inpaint" | "upscale";
    const model = effectiveConfig.imageModel || effectiveConfig.model;
    const optimizationContext = JSON.stringify([effectiveConfig, model, operationType, toolKey, ...(designRequested ? [normalizedCarryover] : [])]);
    const matchingOptimizedDraft = optimizedDraft?.prompt === prompt && imageReferencesMatch(optimizedDraft.references, references) ? optimizedDraft : undefined;
    const compiledPreview = matchingOptimizedDraft?.input.compilationId && matchingOptimizedDraft.context === optimizationContext ? matchingOptimizedDraft.prompt : undefined;
    const needsCompiledPreview = Boolean(!compiledPreview && (creativePreset || designRequested || matchingOptimizedDraft));
    useEffect(() => {
        setOptimizedDraft(current => !current?.input.compilationId || current.context === optimizationContext ? current
            : current.input.scene === "free-optimize" ? undefined : { ...current, input: { ...current.input, compilationId: undefined } });
    }, [optimizationContext]);
    const adminModelId = modelOptionName(model);
    const selectedModelProfile = useImageModelProfile(adminModelId);
    // The dedicated entry keeps its input contract even before a model is configured.
    const isBlend = !quickTool && (historyTool === "midjourney-blend" || selectedModelProfile.kind === "midjourney-blend");
    const [selectedQuickAction, setSelectedQuickAction] = useState<NanoBananaQuickAction>();
    const [requestJson, setRequestJson] = useState("");
    const nanoQuickActionsEnabled = selectedModelProfile.kind === "resolution-8k" && !creativePreset && !placementToken && !designRequested && ["image", "image-edit"].includes(toolKey);
    const nanoQuickAction = nanoQuickActionsEnabled ? selectedQuickAction : undefined;
    useEffect(() => { if (!nanoQuickActionsEnabled) { setSelectedQuickAction(undefined); setRequestJson(""); } }, [nanoQuickActionsEnabled]);
    useEffect(() => { setSelectedQuickAction(undefined); setRequestJson(""); }, [inputDraftScope]);
    const extractingParts = nanoQuickAction?.mode === "parts";
    const variantCount = nanoQuickAction?.mode === "variants" ? nanoQuickAction.count : 1;
    const resolvedNanoResolution = normalizeImageModelSettings(effectiveConfig, selectedModelProfile).quality;
    const multiImageDisabled = resolvedNanoResolution.toLowerCase() === "8k";
    const invalidNanoAction = extractingParts ? references.length !== 1 : variantCount > 1 && multiImageDisabled;
    const requiresPrompt = !isBlend && !quickTool && !extractingParts;
    const actualPromptPreview = extractingParts ? buildDirectImagePrompt(effectiveConfig, [NANO_BANANA_PARTS_PROMPT, prompt.trim()].filter(Boolean).join("\n\n"), references)
        : requiresPrompt ? compiledPreview ?? (needsCompiledPreview ? undefined : buildDirectImagePrompt(effectiveConfig, prompt, references)) : "";
    let previewNegativePrompt = "";
    try { previewNegativePrompt = readImageOptions(effectiveConfig.imageOptions).negative_prompt || ""; } catch { /* Existing submission validation reports invalid image settings. */ }
    const generationCount = quickTool ? 1 : Number(normalizeImageModelSettings(config, selectedModelProfile).count);
    const showNanoRequestJson = () => {
        try {
            const parameters: Record<string, unknown> = { ...imageTaskParameters(effectiveConfig, selectedModelProfile, { referenceCount: references.length }), ...nanoBananaQuickRequest(nanoQuickAction) };
            const { size, resolution, background, thinking_level, nsfw_check } = parameters;
            setRequestJson(JSON.stringify({ prompt: actualPromptPreview, size: size || "auto", resolution: String(resolution || "1k").toUpperCase(), background: background || "auto",
                thinking_level: thinking_level || "medium", n: variantCount, ...(typeof nsfw_check === "boolean" ? { nsfw_check } : {}),
                ...(references.length ? { references: references.map((reference, index) => ({ image: index + 1, purpose: reference.role || undefined })) } : {}) }, null, 2));
        } catch (error) { message.warning(displayNotice(error instanceof Error ? error.message : uiText("暂时无法读取发送参数"))); }
    };
    const quickReferenceError = quickTool ? references.map(reference => quickImageReferenceFileError({ type: reference.type, size: reference.bytes }, historyTool)).find(Boolean) : undefined;
    const referenceValidation = quickTool
        ? { valid: references.length <= 1 && !quickReferenceError, minimum: 1, maximum: 1, supportsReferences: true, message: references.length > 1 ? uiText("请只添加一张原图") : quickReferenceError }
        : validateImageReferences(adminModelId, references, isBlend ? { ...selectedModelProfile, kind: "midjourney-blend" } : selectedModelProfile);
    const estimatedUsage = estimate({ operationType, toolKey, modelId: adminModelId, quantity: extractingParts ? 3 : variantCount > 1 ? variantCount : generationCount });
    const quotaBlocked = !quickTool && deploymentFeatures.creditsEnabled && Boolean(user && estimatedUsage.configured && user.creditBalance < estimatedUsage.credits);
    const missingReference = !isBlend && toolModeConfig.requiresReference && references.length === 0;
    const invalidBlendReferences = isBlend && (references.length < 2 || references.length > 4);
    const draftReady = configReady && referencesReady && promptReady && (!designRequested || carryoverReady);
    const handoffReady = placementStatus === "ready" && designStatus === "ready";
    usePromptUrlHandoff({ ready: draftReady && handoffReady, prompt, applyPrompt: replacePrompt, applyModel: value => updateConfig("imageModel", value) });
    const canGenerate = draftReady && handoffReady && pendingReady && !carryoverError && !(quickTool && pendingImages.length) && !((placementToken || designRequested) && isBlend) && !readingReferences && !optimizingPrompt && (quickTool || Boolean(model)) && Boolean(user && user.status === "active") && (!requiresPrompt || Boolean(prompt.trim())) && !quotaBlocked && !missingReference && !invalidBlendReferences && !invalidNanoAction && referenceValidation.valid && !garmentNeedsApply && !incompleteCreativePrompt;

    const appendReferences = (items: ReferenceImage[], origin: ImageReferenceOrigin) => { inputRevision.current += 1; setReferences((value) => { const next = dedupeImageReferences([...value, ...items.map((item) => createImageReferenceItem(value.length ? { ...item, role: item.role ?? "" } : item, origin))]); return value.length ? next : initializeImageReferenceRoles(next, referenceMode); }); };
    const restoreReferences = (items: ReferenceImage[], origin: ImageReferenceOrigin = "template") => { inputRevision.current += 1; setReferences(initializeImageReferenceRoles(dedupeImageReferences(items.map((item) => createImageReferenceItem(item, origin))), referenceMode)); };

    const handleMissingModelConfig = () => {
        if (canManageConfig) {
            message.warning(uiText("请先完成配置"));
            openConfigDialog(true);
            return;
        }
        message.warning(uiText("当前没有可用模型，请联系管理员统一配置模型和 API"));
    };

    useEffect(() => {
        mountedRef.current = true;
        const onSaved = (log: GenerationLog, preserveView = false) => {
            if (log.ownerId !== user?.id || !log.tool || !imageLogMatchesTool(log.tool, historyTool)) return;
            logRefreshRevision.current += 1;
            setLogs(current => upsertGenerationLog(current, log));
            if (!matchesWorkbenchTask(log, workspaceId)) return;
            if (preserveView && log.images.length) {
                removedPendingIds.current.add(log.id);
                setPendingImages(current => current.filter(record => record.id !== log.id));
                setResults(current => updateImageResultForRecord(current, log, { status: "success", image: log.images[0], recovery: undefined, error: undefined }));
            }
            if (!preserveView && !activeSubmissionRef.current && !resultViewPinnedRef.current && log.images.length) {
                pendingRestoreRevision.current += 1;
                previewRevision.current += 1;
                restoredInitialResultRef.current = true;
                setResults(log.images.map(image => ({ id: image.id, status: "success", image })));
            }
        };
        imageLogListeners.add(onSaved);
        void refreshLogs();
        return () => { mountedRef.current = false; for (const controller of observationControllers.current) controller.abort(); imageLogListeners.delete(onSaved); logRefreshRevision.current += 1; };
    }, []);

    useEffect(() => {
        let active = true;
        const restoreRevision = pendingRestoreRevision.current;
        setPendingReady(false);
        setPendingReadError("");
        const pending: PendingImage[] = [];
        void pendingImageStore.iterate<PendingImage, void>(value => { pending.push(value); }).then(() => {
            // StrictMode can replay this effect while its first IndexedDB read
            // is still pending. A per-effect lifetime rejects that stale read.
            if (!active || !mountedRef.current) return;
            const records = pendingImagesForWorkspace(pending, user?.id || "", historyTool, workspaceId).filter(record => !removedPendingIds.current.has(record.id));
            setPendingImages(current => [...records.filter(record => !current.some(item => item.id === record.id)), ...current]);
            // Restore only the untouched initial view. A slow browser database
            // must not replace a task or preview the user has started meanwhile.
            if (records.length && restoreRevision === pendingRestoreRevision.current && !activeSubmissionRef.current && !resultViewPinnedRef.current) {
                restoredInitialResultRef.current = true;
                setResults(records.map(record => ({ id: record.id, status: "paused", error: record.recovery === "investigate" ? imageInvestigationMessage(record, submissionInvestigationMessage) : record.stopped ? "已停止本页查询；可手动刷新原任务状态。" : "已找回原任务，正在核对已有结果，不会重新生成", recovery: record, snapshot: record.snapshot, origin: { tool: record.tool, workspaceId: record.workspaceId } })));
            }
            setPendingReady(true);
        }).catch(error => { if (active && mountedRef.current) setPendingReadError(uiText("在途记录读取失败：{value1}", { value1: error instanceof Error ? error.message : "浏览器存储不可用" })); });
        return () => { active = false; };
    }, [pendingReadAttempt]);

    useEffect(() => {
        if (restoredInitialResultRef.current || running || !logs.length || results.length) return;
        restoredInitialResultRef.current = true;
        const latest = logs.find((log) => matchesWorkbenchTask(log, workspaceId) && log.status === "成功" && log.images.length);
        if (!latest) return;
        const revision = ++previewRevision.current;
        void hydrateImageLogMedia(latest, resolveImageUrl, false).then(log => {
            if (revision === previewRevision.current) setResults(log.images.map(image => ({ id: image.id, status: "success", image })));
        }).catch(() => undefined);
    }, [logs, results.length, running]);

    useEffect(() => () => { previewRevision.current += 1; }, []);

    useEffect(() => {
        inputRevision.current += 1;
        previewRevision.current += 1;
        setPreviewLoading(false);
        return () => { inputRevision.current += 1; previewRevision.current += 1; };
    }, [searchParams, user?.id]);

    useEffect(() => {
        loadedRecreateAssetsRef.current.clear();
        loadedReuseTokenRef.current.clear();
    }, [user?.id]);

    useEffect(() => { resetGarment(); }, [toolMode, user?.id, initialGarmentScenario, resetGarment]);

    useEffect(() => {
        if (!placementToken) return;
        let active = true;
        setPlacementStatus("loading");
        setPlacementError("");
        void consumePlacementAiHandoff(placementToken).then(payload => {
            if (!active) return;
            replacePrompt(payload.prompt);
            restoreReferences(payload.references, "upload");
            setDraftConfig(payload.settings);
            setPlacementStatus("ready");
        }).catch(error => {
            if (!active) return;
            setPlacementError(error instanceof Error ? error.message : "定位参考图带入失败，请重试。");
            setPlacementStatus("error");
        });
        return () => { active = false; };
    }, [placementToken, placementAttempt]);

    useEffect(() => {
        if (!designRequested) return;
        let active = true;
        const storage = createWorkspaceStorage("generation_drafts");
        const assertCurrent = () => {
            if (!active) throw new DOMException("设计交接读取已停止", "AbortError");
            storage.assertIdentity();
        };
        setDesignStatus("loading");
        setDesignError("");
        void (async () => {
            if (!designToken) throw new Error("设计交接链接无效，请从原结果重新打开。");
            const readyKey = `${inputDraftScope}:designReady`;
            let ready = await storage.getItem<boolean>(readyKey);
            assertCurrent();
            if (!ready) {
                const payload = await consumeDesignHandoff(designToken, "image-edit");
                assertCurrent();
                // Another mount may have completed initialization during media hydration.
                ready = await storage.getItem<boolean>(readyKey);
                assertCurrent();
                if (!ready) {
                    const source = createImageReferenceItem(payload.source, "generated");
                    await storage.setItem(`${inputDraftScope}:prompt`, payload.prompt ?? "");
                    assertCurrent();
                    await storage.setItem(`${inputDraftScope}:references`, [{ ...source, dataUrl: "" }]);
                    assertCurrent();
                    await storage.setItem(`${inputDraftScope}:carryoverRequirements`, payload.brief.requirements);
                    assertCurrent();
                    // Only a complete destination is considered initialized. Keep the source immutable.
                    await storage.setItem(readyKey, true);
                    assertCurrent();
                }
            }
            const [savedPrompt, savedReferences, savedRequirements] = await Promise.all([
                storage.getItem<string>(`${inputDraftScope}:prompt`),
                storage.getItem<ImageReferenceItem[]>(`${inputDraftScope}:references`),
                storage.getItem<string[]>(`${inputDraftScope}:carryoverRequirements`),
            ]);
            assertCurrent();
            if (typeof savedPrompt !== "string" || !Array.isArray(savedReferences) || !Array.isArray(savedRequirements) || savedRequirements.some(value => typeof value !== "string")) throw new Error("设计草稿暂时无法完整读取，请重试；不会重新覆盖已保存的编辑。");
            const restored = await Promise.all(savedReferences.map(async reference => {
                const dataUrl = await resolveImageUrl(reference.storageKey, reference.storageKey ? "" : reference.dataUrl);
                assertCurrent();
                if (!dataUrl) throw new Error("交接参考图暂时无法读取，请重试；不会自动生成。");
                const image = document.createElement("img");
                image.src = dataUrl;
                try { await image.decode(); } catch { throw new Error("交接参考图暂时无法读取，请重试；不会自动生成。"); }
                assertCurrent();
                return { ...reference, dataUrl };
            }));
            assertCurrent();
            replacePrompt(savedPrompt);
            setReferences(restored);
            setCarryoverRequirements(savedRequirements);
            setOptimizedDraft(undefined);
            setDesignStatus("ready");
        })().catch(error => {
            if (!active) return;
            setDesignError(error instanceof Error ? error.message : "设计交接读取失败，请重试。");
            setDesignStatus("error");
        });
        return () => { active = false; };
    }, [designRequested, designToken, designAttempt]);

    useEffect(() => {
        if (!acceptsUrlInput || placementToken || designRequested || isOrdinaryPromptUrl(searchParams)) return;
        const presetPrompt = searchParams.get("prompt");
        const presetModel = searchParams.get("model");
        if (presetPrompt) replacePrompt(presetPrompt);
        if (presetModel) updateConfig("imageModel", presetModel);
    }, [searchParams, updateConfig]);

    useEffect(() => {
        if (!acceptsUrlInput || placementToken || designRequested) return;
        const sourceAssetId = searchParams.get("sourceAssetId");
        if (!sourceAssetId || loadedRecreateAssetsRef.current.has(sourceAssetId)) return;
        loadedRecreateAssetsRef.current.add(sourceAssetId);
        const revision = inputRevision.current;
        let restored = false;
        void fetchServerAssetContent(sourceAssetId)
            .then(async (blob) => {
                if (revision !== inputRevision.current) return;
                const image = await uploadImage(blob);
                if (revision !== inputRevision.current) return;
                restored = true;
                appendReferences([{ id: nanoid(), name: "复刻来源.png", type: image.mimeType, dataUrl: image.url, storageKey: image.storageKey, sourceAssetId }], "asset");
                const eventType = searchParams.get("sourceOwnerId") === user?.id ? "asset.edited" : "asset.reused";
                await recordServerAssetEvent(sourceAssetId, eventType, { channel: "one-click-recreate", destination: toolMode });
                message.success(uiText("已带入原素材、提示词和模型"));
            })
            .catch((error) => {
                loadedRecreateAssetsRef.current.delete(sourceAssetId);
                if (revision !== inputRevision.current) return;
                message.error(displayNotice(error instanceof Error ? uiText(error.message) : uiText("复刻来源加载失败")));
            });
        return () => { if (!restored) loadedRecreateAssetsRef.current.delete(sourceAssetId); };
    }, [message, searchParams, toolMode, user?.id]);

    useEffect(() => {
        if (!acceptsUrlInput || placementToken || designRequested) return;
        const token = searchParams.get("reuseToken");
        if (!token || loadedReuseTokenRef.current.has(token)) return;
        loadedReuseTokenRef.current.add(token);
        const revision = inputRevision.current;
        let restored = false;
        void hydratePromptReuse(token).then(async (payload) => {
            if (revision !== inputRevision.current) return;
            const nextReferences = await Promise.all(payload.template.referenceAssetIds.map(async (assetId) => {
                const blob = await fetchServerAssetContent(assetId);
                if (revision !== inputRevision.current) return null;
                const image = await uploadImage(blob);
                return { id: nanoid(), name: "模板参考图.png", type: image.mimeType, dataUrl: image.url, storageKey: image.storageKey, sourceAssetId: assetId };
            }));
            if (revision !== inputRevision.current) return;
            // Apply a complete prompt/reference set in the same render, never half a template.
            restored = true;
            replacePrompt(payload.template.prompt);
            restoreReferences(nextReferences.filter((item): item is NonNullable<typeof item> => item !== null), "template");
            const parameters = payload.template.parameters;
            const selectedModel = payload.pricing.selectedModel?.modelId;
            if (selectedModel) updateConfig("imageModel", selectedModel);
            const settings = promptImageSettings(parameters, selectedModel || effectiveConfig.model);
            for (const key of ["size", "quality", "count", "imageOptions"] as const) updateConfig(key, settings[key]);
            payload.warnings.forEach((warning) => message.warning(displayNotice(uiText(warning))));
            if (payload.pricing.modelChanged) message.warning(displayNotice(payload.pricing.selectedModel ? uiText("模型已变更，当前使用 {name}", { name: payload.pricing.selectedModel.name }) : uiText("模型已变更，请先选择管理员当前启用的模型")));
            if (payload.mode === "fill_and_generate") {
                modal.confirm({ title: uiText("确认使用当前配置生成？"), content: uiText("确认后将直接提交生成任务。"), okText: uiText("确认生成"), cancelText: uiText("仅保留填入"), onOk: () => generateRef.current() });
            } else message.success(uiText("模板已填入，请核对后生成。"));
        }).catch((error) => { loadedReuseTokenRef.current.delete(token); if (revision === inputRevision.current) message.error(displayNotice(error instanceof Error ? uiText(error.message) : uiText("模板复用失败"))); });
        return () => { if (!restored) loadedReuseTokenRef.current.delete(token); };
    }, [message, modal, searchParams, updateConfig, user?.id]);

    const addReferences = async (files?: FileList | File[] | null) => {
        if (!draftReady || !handoffReady || readingReferences || !files?.length) return;
        const scope = referenceScopeRef.current;
        const stillCurrent = () => isCurrentReferenceScope(scope);
        setReadingReferences(true);
        try {
        const imageFiles = Array.from(files || []);
        if (imageFiles.some(file => !file.type.startsWith("image/"))) throw new Error("请选择图片文件，其他格式无法作为参考图。");
        if (quickTool) {
            if (references.length + imageFiles.length > 1) throw new Error("请只添加一张原图");
            const error = imageFiles.map(file => quickImageReferenceFileError(file, historyTool)).find(Boolean);
            if (error) throw new Error(error);
        }
        const nextReferences = await Promise.all(
            imageFiles.map(async (file) => {
                const image = await uploadUserImage(file, { source: "image-reference", ownerId: user?.id });
                return { id: nanoid(), name: file.name, type: image.mimeType, dataUrl: image.url, storageKey: image.storageKey, sourceAssetId: image.sourceAssetId, bytes: file.size };
            }),
        );
        if (!stillCurrent()) return;
        appendReferences(nextReferences, "upload");
        message.success(uiText("参考图已添加"));
        } catch (error) { if (stillCurrent()) message.error(displayNotice(uiText(generationErrorMessage(error)))); }
        finally { if (stillCurrent()) setReadingReferences(false); }
    };

    const addReferencesFromClipboard = async () => {
        if (!draftReady || !handoffReady || readingReferences) return;
        const scope = referenceScopeRef.current;
        setReadingReferences(true);
        try {
            const blobs = await readClipboardImages(navigator.clipboard);
            if (quickTool) {
                if (references.length + blobs.length > 1) throw new Error("请只添加一张原图");
                const error = blobs.map(file => quickImageReferenceFileError(file, historyTool)).find(Boolean);
                if (error) throw new Error(error);
            }
            const nextReferences = await Promise.all(
                blobs.map(async (blob, index) => {
                    const name = `clipboard-${index + 1}.png`;
                    const image = await uploadUserImage(blob, { source: "image-clipboard", ownerId: user?.id, name });
                    return { id: nanoid(), name, type: image.mimeType, dataUrl: image.url, storageKey: image.storageKey, sourceAssetId: image.sourceAssetId, bytes: blob.size };
                }),
            );
            if (!isCurrentReferenceScope(scope)) return;
            appendReferences(nextReferences, "clipboard");
            message.success(displayNotice(uiText("已读取 {length} 张参考图", { length: nextReferences.length })));
        } catch (error) {
            if (isCurrentReferenceScope(scope)) message.error(displayNotice(error instanceof Error ? uiText(error.message) : uiText("剪贴板图片读取失败")));
        } finally { if (isCurrentReferenceScope(scope)) setReadingReferences(false); }
    };

    const generate = async () => {
        if (!pendingReady) { message.warning(uiText("请先完成原任务记录核对，再提交生成。")); return; }
        if (quickTool && latestPendingImages.current.length) { message.warning(uiText("暂时无法获取进度，请先刷新原任务进度")); return; }
        if (!draftReady || designStatus !== "ready") { message.warning(uiText("请先完成设计草稿读取，再提交生成。")); return; }
        if (placementStatus !== "ready") {
            message.warning(uiText("请先完成定位参考图带入，再提交生成。"));
            return;
        }
        if ((placementToken || designRequested) && isBlend) {
            message.warning(displayNotice(uiText(designRequested ? "沿用设计要求需要文字提示词，请选择支持文字要求的图片编辑模型。" : "定位效果需要位置保持提示词，请选择支持文字要求的图片编辑模型。")));
            return;
        }
        const text = prompt;
        if (!text.trim() && requiresPrompt) {
            message.error(uiText("请输入生图提示词"));
            return;
        }
        if (missingReference) {
            message.error(displayNotice(uiText("{title}需要先添加参考图", { title: uiText(toolModeConfig.title) })));
            return;
        }
        if (!user || user.status !== "active") {
            message.error(uiText("当前设计师账号不可用"));
            return;
        }
        if (quotaBlocked) {
            message.error(uiText("当前账号暂时无法提交，请联系管理员。"));
            return;
        }

        const snapshot = buildRequestSnapshot();
        if (!snapshot) return;

        const release = workbenchSubmissions.acquire(`image:${user.id}:${inputDraftScope}`);
        if (!release) { message.info(uiText("图片任务正在处理，请勿重复提交")); return; }

        pendingRestoreRevision.current += 1;
        observationStopRequested.current = false;
        setMobilePane("results");
        setRunning(true);
        setActiveTaskId(null);
        activeSubmissionRef.current = true;
        resultViewPinnedRef.current = false;
        previewRevision.current += 1;
        setPreviewLoading(false);
        setPreviewLog(null);
        setLogsOpen(false);
        setResults(Array.from({ length: generationCount }, () => ({ id: nanoid(), status: "pending", createdAt: Date.now() })));
        const batchStartedAt = performance.now();
        setStartedAt(batchStartedAt);

        const tasks = Array.from({ length: generationCount }, (_, index) => runGenerationSlot(index, snapshot));

        try {
            const result = await Promise.allSettled(tasks);
            const succeeded = result.filter(item => item.status === "fulfilled").length;
            if (mountedRef.current && succeeded) message.success(uiText("生成完成"));
        } finally {
            release();
            activeSubmissionRef.current = false;
            setRunning(false);
        }
    };
    generateRef.current = generate;

    const resultEditorNode = (image: GeneratedImage, index: number) => imageCopyEditorNode({ ...image, title: image.imageName || `生成结果 ${index + 1}` });

    const openResultEditor = (image: GeneratedImage, index: number) => {
        const sourceLog = logs.find(log => log.images.some(item => item.id === image.id));
        imageEditor.open({ node: resultEditorNode(image, index), originId: image.imageOriginId, sourceTaskId: quickTool ? undefined : image.sourceTaskId, prompt: quickTool ? "" : image.prompt ?? sourceLog?.prompt ?? prompt, model: quickTool ? "" : sourceLog?.model || model });
    };

    const selectResultPrompt = (image: GeneratedImage) => {
        const sourceLog = [...logs, ...unclassifiedLogs].find(log => log.images.some(item => item.id === image.id));
        reusePrompt(image.prompt ?? sourceLog?.prompt ?? "");
    };

    const downloadImage = async (image: GeneratedImage, index: number, format?: "png" | "jpg") => {
        try {
            if (format) {
                const { downloadCanvasImage } = await import("@/lib/canvas/canvas-export");
                await downloadCanvasImage(resultEditorNode(image, index), format);
            } else saveAs(await resolveImageUrl(image.storageKey, image.dataUrl), canvasImageDownloadFileName(resultEditorNode(image, index)));
        }
        catch (error) { message.error(displayNotice(error instanceof Error ? uiText(error.message) : uiText("原图读取失败"))); }
    };

    const shareResultDesign = (image: GeneratedImage, index: number) => {
        const sourceLog = [...logs, ...unclassifiedLogs].find(log => log.images.some(item => item.id === image.id));
        return libraryShare.share({ ownerId: user?.id || "", title: image.imageName ? `${image.imageName}_v${image.imageVersion || 1}` : `生成结果 ${index + 1}`,
            dataUrl: image.dataUrl, storageKey: image.storageKey, filename: canvasImageDownloadFileName(resultEditorNode(image, index)),
            prompt: quickTool ? "" : image.prompt ?? sourceLog?.prompt ?? "", model: quickTool ? "" : sourceLog?.model || "", tags: [] });
    };

    const addResultToReferences = async (image: GeneratedImage, index: number) => {
        if (!draftReady || !handoffReady || readingReferences) return;
        const scope = referenceScopeRef.current;
        setReadingReferences(true);
        try {
        const stored = await uploadImage(image.dataUrl);
        if (!isCurrentReferenceScope(scope)) return;
        appendReferences([{ id: nanoid(), name: image.imageName || `result-${index + 1}.png`, imageName: image.imageName, imageVersion: image.imageVersion, type: stored.mimeType, dataUrl: stored.url, storageKey: stored.storageKey }], "generated");
        message.success(uiText("已加入参考图"));
        } catch (error) { if (isCurrentReferenceScope(scope)) message.error(displayNotice(uiText(generationErrorMessage(error)))); }
        finally { if (isCurrentReferenceScope(scope)) setReadingReferences(false); }
    };

    const saveResultToAssets = async (image: GeneratedImage, index: number) => {
        try {
        const stored = await uploadImage(image.dataUrl);
        addAsset({
            kind: "image",
            title: image.imageName ? `${image.imageName}_v${image.imageVersion || 1}` : `生成结果 ${index + 1}`,
            coverUrl: stored.url,
            tags: [],
            source: "生图工作台",
            data: { dataUrl: stored.url, storageKey: stored.storageKey, width: stored.width, height: stored.height, bytes: stored.bytes, mimeType: stored.mimeType },
            metadata: {
                source: "image-page",
                imageName: image.imageName, imageVersion: image.imageVersion || 1,
                module: toolModeConfig.title,
                prompt: quickTool ? "" : image.prompt ?? logs.find(log => log.images.some(item => item.id === image.id))?.prompt ?? "",
                toolMode,
                operationType,
                projectId: toolModeConfig.projectId,
                designerId: user?.id,
                model: quickTool ? "" : model,
                modelId: quickTool ? "" : adminModelId,
                recreatePath: quickTool ? `/${historyTool}` : `/image?tool=${toolMode}&prompt=${encodeURIComponent(image.prompt || "")}&model=${encodeURIComponent(model)}`,
            },
        });
        message.success(uiText("已加入我的素材"));
        } catch (error) { message.error(displayNotice(uiText(generationErrorMessage(error)))); }
    };

    const saveResultPrompt = async (image: GeneratedImage) => {
        if (!image.sourceTaskId) {
            message.warning(uiText("旧记录没有服务端任务编号，请先保存到素材库后再保存提示词"));
            return;
        }
        try {
            await savePromptFromTask(image.sourceTaskId);
            message.success(uiText("已保存到我的提示词"));
        } catch (error) {
            message.error(displayNotice(error instanceof Error ? uiText(error.message) : uiText("保存提示词失败")));
        }
    };

    const insertPickedAsset = async (payload: InsertAssetPayload) => {
        if (!draftReady || !handoffReady || readingReferences) return;
        const scope = referenceScopeRef.current;
        setReadingReferences(true);
        try {
        if (payload.kind === "text") {
            reusePrompt(payload.content);
            message.success(uiText("已选择"));
        } else if (payload.kind === "image") {
            const stored = await uploadImage(payload.dataUrl);
            if (!isCurrentReferenceScope(scope)) return;
            appendReferences([{ id: nanoid(), name: payload.title, type: stored.mimeType, dataUrl: stored.url, storageKey: stored.storageKey, imageName: payload.imageName, imageVersion: payload.imageVersion }], payload.origin || "asset");
            message.success(uiText("已加入参考图"));
        } else {
            message.warning(uiText("生图工作台只能使用文本或图片素材"));
            return;
        }
        setAssetPickerOpen(false);
        } catch (error) { if (isCurrentReferenceScope(scope)) throw error; }
        finally { if (isCurrentReferenceScope(scope)) setReadingReferences(false); }
    };

    const createTask = async () => {
        // Keep this workspace and its observer intact. Close the portal only
        // after the new independent task has been durably registered.
        if (await workbenchTask.createNewTask()) { setLogsOpen(false); setMobilePane("form"); }
    };

    const confirmDeleteSelected = () => {
        if (running || deletingLogs) return;
        const ids = logs.filter(log => selectedLogIds.includes(log.id)).map(log => log.id);
        if (!ids.length) return;
        setDeleteLogIds(ids); setLogsOpen(false); setDeleteConfirmOpen(true);
    };

    const deleteSelectedLogs = async () => {
        if (running) return;
        try {
            const deleted = await deleteSelectedHistory(async (selected) => {
                const receipt = await deleteHistoryEntries(selected, log => historyStore.removeItem(log.id));
                const imageKeys = selected.filter(log => receipt.deletedIds.includes(log.id)).flatMap(log => log.images.map(image => image.storageKey).filter((key): key is string => Boolean(key)));
                try { await deleteStoredImages(imageKeys); }
                catch { message.warning(uiText("记录已移除，但部分本地图片文件未能清理。")); }
                return receipt;
            }, deleteLogIds);
            if (deleted) {
                const deletedImages = new Set(logs.filter(log => deleted.deletedIds.includes(log.id)).flatMap(log => log.images.map(image => image.id)));
                setResults(current => current.filter(result => !result.image || !deletedImages.has(result.image.id)));
                setDeleteLogIds(deleted.failedIds);
                if (deleted.failedIds.length) message.error(displayNotice(uiText("已删除 {deleted} 条，{failed} 条删除失败；失败记录仍保留并已选中，可重试。", { deleted: deleted.deletedIds.length, failed: deleted.failedIds.length })));
                else message.success(displayNotice(uiText("已删除 {count} 条生成记录", { count: deleted.deletedIds.length })));
            }
        } catch (error) {
            message.error(displayNotice(error instanceof Error ? uiText(error.message) : uiText("记录删除失败")));
        }
    };

    const saveLog = async (log: GenerationLog, preserveView = false, assertCurrent = () => {}, origin = { tool: historyTool, workspaceId }) => {
        if (quickTool) log = { ...log, title: `${toolModeConfig.title} · ${log.references[0]?.name || "图片"}` };
        assertCurrent();
        if (!user || useUserStore.getState().user?.id !== user.id) throw new Error("员工会话已变化，未写入其他账号的记录");
        const scopedLog = { ...log, ownerId: user.id, ...origin };
        await historyStore.setItem(log.id, serializeLog(scopedLog));
        assertCurrent();
        for (const onSaved of imageLogListeners) onSaved(scopedLog, preserveView);
    };

    const refreshLogs = async () => {
        const revision = ++logRefreshRevision.current;
        try {
            const next = await readStoredLogs(historyStore, { ownerId: user?.id || "", tool: historyTool });
            if (revision === logRefreshRevision.current) { setLogs(next.logs); setUnclassifiedLogs(next.unclassified); }
        } catch (error) {
            if (revision === logRefreshRevision.current) message.error(displayNotice(error instanceof Error ? uiText(error.message) : uiText("历史记录读取失败，请检查浏览器存储")));
        }
    };

    const previewGenerationLog = async (log: GenerationLog) => {
        if (deletingLogs || !handoffReady) return;
        pendingRestoreRevision.current += 1;
        resultViewPinnedRef.current = true;
        const revision = ++previewRevision.current;
        const ownerId = user?.id;
        const isCurrent = () => mountedRef.current && revision === previewRevision.current && useUserStore.getState().user?.id === ownerId;
        setPreviewLoading(true);
        try {
            const hydrated = await hydrateImageLogMedia(log, resolveImageUrl, false);
            if (!isCurrent()) return;
            const corrected = await refreshImageLogDuration(hydrated, id => getQueuedTask(id, AbortSignal.timeout(10_000)));
            if (!isCurrent()) return;
            if (corrected.durationMs !== log.durationMs || corrected.images.some((image, index) => image.durationMs !== log.images[index]?.durationMs)) {
                try { await historyStore.setItem(corrected.id, serializeLog(corrected)); }
                catch { if (isCurrent()) message.warning(uiText("耗时已核对，但本地记录保存失败；下次打开时将重新核对。")); }
                if (!isCurrent()) return;
                logRefreshRevision.current += 1;
                setLogs(current => current.map(item => item.id === corrected.id ? corrected : item));
                setUnclassifiedLogs(current => current.map(item => item.id === corrected.id ? corrected : item));
            }
            setPreviewLog(corrected);
            setLogsOpen(true);
        } catch (error) {
            if (isCurrent()) message.error(displayNotice(error instanceof Error ? uiText(error.message) : uiText("生成记录读取失败，请重试")));
        } finally { if (isCurrent()) setPreviewLoading(false); }
    };

    const returnToCurrentTask = () => {
        previewRevision.current += 1;
        resultViewPinnedRef.current = false;
        setPreviewLoading(false);
        setPreviewLog(null);
        setLogsOpen(false);
    };

    const restoreHistoryDraft = async () => {
        if (!handoffReady || !previewLog || previewLog.tool === "image-generation" || running || restoreBusy.current) return;
        const taskId = previewLog.images.find(image => image.sourceTaskId)?.sourceTaskId;
        if (!taskId) { message.warning(uiText("这条旧记录没有完整输入归档，无法完整恢复；可复制提示词后新建草稿")); return; }
        resetReferenceScope();
        const settingsBeforeRestore = draftConfig;
        const revision = inputRevision.current;
        const preview = previewRevision.current;
        restoreBusy.current = true; setRestoringHistory(true);
        try {
            const draft = await restoreGenerationDraft(taskId);
            if (draft.maskReferenceIndex !== undefined) throw new Error("历史包含蒙版，请在支持蒙版的原编辑入口恢复；未套用任何输入");
            if (draft.tool && requireToolKey(draft.operationType, draft.tool) !== toolKey) throw new Error(`请先切换到历史原工具“${imageToolModes[draft.tool as GenerationToolMode]?.title || draft.tool}”再恢复，当前草稿未改变`);
            const restoredCarryover = designRequested ? carryoverRequirementsSchema.parse(draft.userInput?.fields?.carryoverRequirements ?? []) : null;
            if (revision !== inputRevision.current || preview !== previewRevision.current || settingsBeforeRestore !== draftConfig) throw new Error("草稿或所选记录已改变，已取消恢复");
            replacePrompt(draft.prompt);
            if (restoredCarryover) setCarryoverRequirements(restoredCarryover);
            setOptimizedDraft(draft.userInput ? { prompt: draft.prompt, input: { ...draft.userInput, compilationId: undefined }, references: draft.references } : undefined);
            setReferences(draft.references.map(item => createImageReferenceItem(item, "template")));
            updateConfig("imageModel", draft.config.imageModel);
            updateConfig("size", draft.config.size); updateConfig("quality", draft.config.quality);
            updateConfig("imageOptions", draft.config.imageOptions || "");
            updateConfig("count", previewLog.config.count); updateConfig("systemPrompt", draft.config.systemPrompt);
            message.success(uiText("已完整恢复为草稿，可继续修改；尚未生成，AI 再次生成不保证结果相同"));
        } catch (error) { message.error(displayNotice(error instanceof Error ? uiText(error.message) : uiText("历史恢复失败，当前草稿未改变"))); }
        finally { restoreBusy.current = false; setRestoringHistory(false); }
    };

    const buildRequestSnapshot = (): ImageRequestSnapshot | null => {
        if (invalidNanoAction) {
            message.warning(uiText(extractingParts ? "提取图片部件需要且只接受一张参考图" : "多版出图可选 1K、2K 或 4K"));
            return null;
        }
        if (carryoverError) { message.warning(displayNotice(carryoverError)); return null; }
        previewRevision.current += 1;
        setPreviewLoading(false);
        if (!quickTool && !model) {
            handleMissingModelConfig();
            return null;
        }
        if (garmentNeedsApply || incompleteCreativePrompt) {
            message.warning(displayNotice(garmentNeedsApply ? uiText("服装要求或参考图已改变，请重新套用到提示词") : uiText("请先把提示词中的填写位置替换成你的设计要求")));
            return null;
        }
        const text = extractingParts ? [NANO_BANANA_PARTS_PROMPT, prompt.trim()].filter(Boolean).join("\n\n") : prompt.trim();
        if (!text && requiresPrompt) {
            message.error(uiText("请输入生图提示词"));
            return null;
        }
        if (invalidBlendReferences) {
            message.error(uiText("当前合成模型需要 2–4 张参考图。"));
            return null;
        }
        if (!referenceValidation.valid) {
            message.error(displayNotice(uiText(referenceValidation.message || "")));
            return null;
        }
        let promptInput = optimizedDraft?.prompt === text && imageReferencesMatch(optimizedDraft.references, references) ? optimizedDraft.input
            : creativePreset ? { scene: creativePreset.id as PromptScene, userText: text, fields: {}, mode: operationType === "image_generation" ? "generate" as const : "edit" as const, referenceRoles: imageReferenceRoles(references) } : undefined;
        if (promptInput?.compilationId && optimizedDraft?.context !== optimizationContext) {
            promptInput = promptInput.scene === "free-optimize" ? undefined : { ...promptInput, compilationId: undefined };
        }
        if (designRequested) promptInput = {
            ...(promptInput || { scene: "free-optimize", userText: text, mode: "edit", referenceRoles: imageReferenceRoles(references) }),
            fields: { ...promptInput?.fields, carryoverRequirements: [...normalizedCarryover] },
        };
        // Upscaling accepts plain instructions, not the image compiler contract.
        if (operationType === "upscale" || isBlend || quickTool || nanoQuickAction) promptInput = undefined;
        return { text: quickTool ? "" : text || "Blend reference images", promptInput, config: { ...effectiveConfig, model, count: "1" }, references: [...references], nanoBananaQuickAction: nanoQuickAction };
    };

    const persistPending = async (record: PendingImage) => {
        if (useUserStore.getState().user?.id !== record.ownerId) throw new Error("员工会话已变化，未写入其他账号记录");
        record = { ...record, stopped: record.stopped || manuallyStoppedIds.current.has(record.id) || (activeSubmissionRef.current && observationStopRequested.current) };
        await pendingImageStore.setItem(record.id, record);
        if (useUserStore.getState().user?.id !== record.ownerId) return;
        removedPendingIds.current.delete(record.id);
        if (mountedRef.current) setPendingImages(current => [...current.filter(item => item.id !== record.id), record]);
    };

    const removePending = async (record: PendingImage) => {
        if (useUserStore.getState().user?.id !== record.ownerId) return;
        await pendingImageStore.removeItem(record.id);
        removedPendingIds.current.add(record.id);
        if (mountedRef.current) setPendingImages(current => current.filter(item => item.id !== record.id));
    };

    const finishImages = async (record: PendingImage, images: ReturnedImage[]) => {
        if (!images.length) throw new Error("原任务尚无可读取结果，请稍后继续查询");
        const showResults = (confirmed: ConfirmedImageResult) => {
            if (!mountedRef.current) return;
            const siblingPrefix = `${record.id}:result:`;
            setResults(value => value.flatMap(result => {
                if (result.id.startsWith(siblingPrefix)) return [];
                if (result.id !== record.id && result.recovery?.id !== record.id) return [result];
                return confirmed.images.map((image, index) => ({ ...result, id: index === 0 ? record.id : `${siblingPrefix}${index}`, status: "success" as const,
                    image, recovery: undefined, error: undefined, storageWarning: confirmed.storageWarning, snapshot: record.snapshot }));
            }));
        };
        const commitKey = JSON.stringify([record.ownerId, record.tool, record.id]);
        const existing = finishingImages.current.get(commitKey);
        if (existing?.promise && !existing.stopped) {
            const result = await existing.promise;
            if (!existing.stopped && !manuallyStoppedIds.current.has(record.id) && !observationStopRequested.current && useUserStore.getState().user?.id === record.ownerId && existing.confirmed) {
                if (existing.confirmed.savePending) confirmedImageResults.current.set(record.id, existing.confirmed);
                showResults(existing.confirmed);
            }
            return result;
        }
        const commit: ImageResultCommit = { stopped: false, record };
        const assertCurrent = () => {
            // Leaving a view ends observation, not persistence of an already
            // confirmed result. Explicit stop and employee changes still win.
            if (commit.stopped || manuallyStoppedIds.current.has(record.id) || observationStopRequested.current || useUserStore.getState().user?.id !== record.ownerId) throw new DOMException("结果保存已停止或员工会话已变化", "AbortError");
        };
        const finish = (async () => {
            assertCurrent();
            let confirmed = confirmedImageResults.current.get(record.id);
            if (!confirmed) {
                let cacheWarning: string | undefined;
                const cachedImages: GeneratedImage[] = [];
                for (const [index, image] of images.entries()) {
                    assertCurrent();
                    let cached: Pick<GeneratedImage, "dataUrl" | "storageKey" | "width" | "height" | "bytes" | "mimeType">;
                    try {
                        const stored = await uploadImage(image.dataUrl);
                        cached = { dataUrl: stored.url, storageKey: stored.storageKey, width: stored.width, height: stored.height, bytes: stored.bytes, mimeType: stored.mimeType };
                    } catch (error) {
                        assertCurrent();
                        const meta = await readImageMeta(image.dataUrl);
                        assertCurrent();
                        cached = { ...meta, dataUrl: image.dataUrl, bytes: getDataUrlByteSize(image.dataUrl) };
                        cacheWarning = uiText("图片已生成，但本地图片缓存保存失败：{value1}", { value1: error instanceof Error ? error.message : "浏览器存储不可用" });
                    }
                    cachedImages.push({ ...image, ...cached, ...(images.length > 1 ? { id: `${record.id}:${index}`, imageName: uiText("生成结果 {count}", { count: index + 1 }) } : {}), prompt: image.prompt ?? record.snapshot.text,
                        durationMs: typeof image.durationMs === "number" && Number.isFinite(image.durationMs) && image.durationMs >= 0 ? image.durationMs : null, ...canvasImageReferenceIdentity(record.snapshot.references[0]) });
                }
                confirmed = { images: cachedImages, cacheWarning, storageWarning: cacheWarning };
            }
            assertCurrent();
            commit.confirmed = confirmed;
            confirmedImageResults.current.set(record.id, confirmed);
            const nextImage = confirmed.images[0]!;
            showResults(confirmed);
            // Stable ID makes a crash between saving the result and deleting the
            // in-flight marker idempotent on the next recovery.
            try {
                await saveLog({ ...buildLog({ prompt: nextImage.prompt ?? record.snapshot.text, model: record.snapshot.config.model, config: record.snapshot.config, references: record.snapshot.references, durationMs: nextImage.durationMs, successCount: confirmed.images.length, failCount: 0, status: "成功", images: confirmed.images }), id: record.id, createdAt: record.createdAt, userInput: nextImage.userInput || record.snapshot.promptInput, optimized: nextImage.optimized }, true, assertCurrent, { tool: record.tool, workspaceId: record.workspaceId || DEFAULT_WORKBENCH_TASK });
                assertCurrent();
                await removePending(record); assertCurrent();
                confirmed.savePending = false; confirmed.storageWarning = confirmed.cacheWarning;
                confirmedImageResults.current.delete(record.id);
            } catch (error) {
                assertCurrent();
                confirmed.savePending = true;
                confirmed.storageWarning = uiText("生成结果仍保留在页面，但本地记录保存失败：{value1}", { value1: error instanceof Error ? error.message : "浏览器存储不可用" });
                removedPendingIds.current.delete(record.id);
                if (mountedRef.current) setPendingImages(current => [...current.filter(item => item.id !== record.id), record]);
            }
            showResults(confirmed);
            return nextImage;
        })();
        commit.promise = finish;
        finishingImages.current.set(commitKey, commit);
        try { return await finish; }
        finally { if (finishingImages.current.get(commitKey) === commit) finishingImages.current.delete(commitKey); }
    };

    const runGenerationSlot = async (index: number, snapshot: ImageRequestSnapshot, origin?: Pick<PendingImage, "tool" | "workspaceId">) => {
        const controller = new AbortController();
        observationControllers.current.add(controller);
        const record: PendingImage = { id: nanoid(), requestId: nanoid(), ownerId: user!.id, tool: origin?.tool || historyTool, workspaceId: origin?.workspaceId || workspaceId, createdAt: Date.now(), snapshot: snapshotImageRequest(snapshot) };
        let submissionStarted = false;
        try {
            const snapshotIsBlend = record.tool === "midjourney-blend" || imageModelProfile(modelOptionName(snapshot.config.model), businessModels).kind === "midjourney-blend";
            const requestOperationType = snapshotIsBlend || record.tool === "image-generation" ? "image_generation" as const : operationType;
            const requestOptions = {
                operationType: requestOperationType, tool: record.tool,
                promptInput: snapshot.promptInput, nanoBananaQuickAction: snapshot.nanoBananaQuickAction,
                onOptimizing: () => { if (mountedRef.current) setOptimizingPrompt(true); },
                onOriginalPrompt: () => { if (mountedRef.current) message.info(uiText("已按你的原始描述生成（提示词优化未完成，不影响本次出图）")); },
                onCompiled: () => { if (mountedRef.current) setOptimizingPrompt(false); },
                requestId: record.requestId, signal: controller.signal, cancelOnAbort: () => false,
                onSubmissionStarted: async () => { if (mountedRef.current) setResults(value => updateResultAt(value, index, { id: record.id })); await persistPending(record); submissionStarted = true; },
                onSubmitted: async (taskIds: string[]) => { record.taskId = taskIds[0]; await persistPending(record); if (mountedRef.current) { setActiveTaskId(record.taskId || null); setResults(current => updateResultAt(current, index, { taskId: record.taskId, createdAt: record.createdAt })); } },
            };
            const result = requestOperationType === "image_generation"
                ? await requestGeneration(snapshot.config, snapshot.text, requestOptions, snapshot.references)
                : await requestEdit(snapshot.config, snapshot.text, snapshot.references, undefined, requestOptions);
            return await finishImages(record, snapshot.nanoBananaQuickAction ? result : result.slice(0, 1));
        } catch (error) {
            if (mountedRef.current) setOptimizingPrompt(false);
            const taskId = error instanceof QueuedTaskFailedError || error instanceof QueuedTaskPausedError || error instanceof QueuedTaskSubmissionUncertainError ? error.taskId || record.taskId : record.taskId;
            const requestId = error instanceof QueuedTaskFailedError || error instanceof QueuedTaskPausedError || error instanceof QueuedTaskSubmissionUncertainError ? error.requestId || `${record.requestId}:0` : `${record.requestId}:0`;
            record.diagnostic = generationErrorDiagnostic(error);
            const uncertain = submissionStarted && !(error instanceof QueuedTaskFailedError) && (Boolean(record.taskId) || error instanceof QueuedTaskSubmissionUncertainError || controller.signal.aborted || error instanceof TaskObservationStoppedError || error instanceof QueuedTaskPausedError);
            if (!uncertain && submissionStarted) await removePending(record);
            if (uncertain) {
                if (error instanceof QueuedTaskPausedError) record.submissionPause = imageSubmissionPause(error.task);
                record.recovery = error instanceof QueuedTaskPausedError ? error.recovery : "observe";
                record.stopped = record.stopped || manuallyStoppedIds.current.has(record.id) || observationStopRequested.current;
                await persistPending(record);
            }
            if (mountedRef.current) setResults((value) => updateResultAt(value, index, { status: uncertain ? "paused" : "failed", reviewTaskId: error instanceof QueuedTaskFailedError && error.task.pausedKind === "needs_review" ? error.taskId : undefined, error: record.recovery === "investigate" ? imageInvestigationMessage(record, submissionInvestigationMessage) : controller.signal.aborted ? "已停止本页查询；服务端任务可能继续，可查询原任务。" : error instanceof Error ? error.message : "生成失败", diagnostic: record.diagnostic, taskId, requestId, recovery: uncertain ? record : undefined, snapshot }));
            throw error;
        } finally { observationControllers.current.delete(controller); }
    };

    const resumePendingImages = async (records: PendingImage[], resumePaused = false) => {
        if (activeSubmissionRef.current || !records.length) return;
        const release = workbenchSubmissions.acquire(`image:${user?.id}:${inputDraftScope}`);
        if (!release) return;
        pendingRestoreRevision.current += 1;
        observationStopRequested.current = false;
        activeSubmissionRef.current = true;
        resultViewPinnedRef.current = false;
        returnToCurrentTask();
        setRunning(true); setStartedAt(performance.now());
        setResults(current => records.map(record => current.find(result => result.id === record.id && result.status === "success") || { id: record.id, status: "pending", snapshot: record.snapshot, origin: { tool: record.tool, workspaceId: record.workspaceId }, diagnostic: record.diagnostic, taskId: record.taskId, requestId: `${record.requestId}:0` }));
        try {
            await Promise.allSettled(records.map(async record => {
                const controller = new AbortController();
                observationControllers.current.add(controller);
                try {
                    manuallyStoppedIds.current.delete(record.id);
                    record = { ...record, stopped: false };
                    const confirmed = confirmedImageResults.current.get(record.id);
                    if (confirmed) { await finishImages(record, confirmed.images); return; }
                    let task = await findPendingImageTask(record, { byId: id => getQueuedTask(id, controller.signal), byRequest: id => getQueuedTaskByRequestId(id, controller.signal) });
                    if (useUserStore.getState().user?.id !== record.ownerId) throw new Error("员工会话已变化");
                    record = { ...record, taskId: task.id };
                    await persistPending(record);
                    if (mountedRef.current) setActiveTaskId(task.id);
                    if (task.status !== "success" && classifyTaskRecovery(task) === "terminal") throw new QueuedTaskFailedError(task);
                    if (task.status === "paused") {
                        if (!resumePaused || classifyTaskRecovery(task) !== "resume") throw new QueuedTaskPausedError(task);
                        task = await recoverQueuedTask(task.id, controller.signal);
                    }
                    const [completed] = ["success", "failed", "cancelled"].includes(task.status) ? [task] : await waitForTasks([task.id], controller.signal, undefined, true);
                    if (!completed || completed.status !== "success") throw new QueuedTaskFailedError(completed || task);
                    const urls = record.snapshot.nanoBananaQuickAction ? completed.resultUrls : completed.resultUrls.slice(0, 1);
                    await finishImages(record, urls.map(dataUrl => ({ id: record.id, dataUrl, durationMs: completedTaskDurationMs(completed), sourceTaskId: completed.id, prompt: completed.prompt, optimized: completed.optimized, userInput: completed.userInput })));
                } catch (error) {
                    const terminal = error instanceof QueuedTaskFailedError;
                    const diagnostic = terminal ? generationErrorDiagnostic(error) : record.diagnostic || generationErrorDiagnostic(error);
                    if (terminal) await removePending(record);
                    else {
                        record = { ...record, diagnostic, submissionPause: error instanceof QueuedTaskPausedError ? imageSubmissionPause(error.task) : record.submissionPause, recovery: error instanceof QueuedTaskPausedError ? error.recovery : "observe", stopped: record.stopped || manuallyStoppedIds.current.has(record.id) || observationStopRequested.current };
                        await persistPending(record);
                    }
                    if (mountedRef.current) setResults(value => updateImageResultForRecord(value, record, { status: terminal ? "failed" : "paused", reviewTaskId: terminal && error.task.pausedKind === "needs_review" ? error.taskId : undefined, error: terminal ? error.message : record.recovery === "investigate" ? imageInvestigationMessage(record, submissionInvestigationMessage) : controller.signal.aborted ? "已停止本页查询；可手动刷新原任务状态。" : error instanceof Error ? error.message : "原任务查询暂不可用", diagnostic, taskId: record.taskId, requestId: `${record.requestId}:0`, recovery: terminal ? undefined : record, snapshot: record.snapshot }));
                } finally { observationControllers.current.delete(controller); }
            }));
        } finally { release(); activeSubmissionRef.current = false; if (mountedRef.current) setRunning(false); }
    };

    const retryResult = async (index: number) => {
        const previous = results[index];
        if (isImageResultProcessingFailure(previous?.error)) return;
        if (previous?.recovery) { await resumePendingImages([previous.recovery], previous.recovery.recovery === "resume"); return; }
        if (!handoffReady) { message.warning(uiText("请先完成参考图带入，再提交新任务。")); return; }
        const snapshot = previous?.snapshot;
        if (!snapshot) return;
        const release = workbenchSubmissions.acquire(`image:${user?.id}:${inputDraftScope}`);
        if (!release) { message.info(uiText("图片任务正在处理，请勿重复提交")); return; }
        pendingRestoreRevision.current += 1;
        observationStopRequested.current = false;
        setRunning(true);
        setActiveTaskId(null);
        activeSubmissionRef.current = true;
        resultViewPinnedRef.current = false;
        returnToCurrentTask();
        setStartedAt(performance.now());
        setPreviewLog(null);
        setResults((value) => updateResultAt(value, index, { status: "pending", error: undefined, image: undefined }));
        try {
            await runGenerationSlot(index, snapshot, previous.origin);
        } catch (error) {
            message.error(displayNotice(error instanceof Error ? uiText(error.message) : uiText("重试未完成")));
        } finally { release(); activeSubmissionRef.current = false; setRunning(false); }
    };

    const reconcilePendingImage = async (original: PendingImage, signal: AbortSignal) => {
        if (removedPendingIds.current.has(original.id)) return;
        let record = original;
        const assertCurrent = () => {
            signal.throwIfAborted();
            if (!mountedRef.current || activeSubmissionRef.current || manuallyStoppedIds.current.has(record.id) || useUserStore.getState().user?.id !== record.ownerId) throw new DOMException("原任务核对已停止", "AbortError");
        };
        try {
            assertCurrent();
            const confirmed = confirmedImageResults.current.get(record.id);
            if (confirmed) { await finishImages(record, confirmed.images); return; }
            const querySignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
            const task = await findPendingImageTask(record, { byId: id => getQueuedTask(id, querySignal), byRequest: id => getQueuedTaskByRequestId(id, querySignal) });
            assertCurrent();
            record = { ...record, taskId: task.id };
            if (task.status === "success") {
                const urls = record.snapshot.nanoBananaQuickAction ? task.resultUrls : task.resultUrls.slice(0, 1);
                await finishImages(record, urls.map(dataUrl => ({ id: record.id, dataUrl, durationMs: completedTaskDurationMs(task), sourceTaskId: task.id, prompt: task.prompt, optimized: task.optimized, userInput: task.userInput })));
                return;
            }
            if (classifyTaskRecovery(task) === "terminal") {
                assertCurrent();
                const failure = new QueuedTaskFailedError(task);
                setResults(value => updateImageResultForRecord(value, record, { status: "failed", reviewTaskId: task.pausedKind === "needs_review" ? task.id : undefined, recovery: undefined, error: failure.message, diagnostic: generationErrorDiagnostic(failure), taskId: task.id, requestId: task.requestId, snapshot: record.snapshot }));
                await removePending(record);
                return;
            }
            const recovery = classifyTaskRecovery(task);
            record = { ...record, submissionPause: imageSubmissionPause(task), recovery: recovery === "terminal" ? "investigate" : recovery };
            // Saving the discovered identity may rebuild the watch; do it only
            // after terminal results have been committed, never mid-import.
            if (record.taskId !== original.taskId || record.recovery !== original.recovery || record.submissionPause !== original.submissionPause) await persistPending(record);
            assertCurrent();
            const error = record.recovery === "investigate" ? imageInvestigationMessage(record, submissionInvestigationMessage) : record.recovery === "resume" ? "原任务的上游查询已暂停；可明确恢复查询，不会重新生成。" : "原任务仍在处理中，完成后会自动取回结果；也可刷新状态。";
            setResults(value => updateImageResultForRecord(value, record, { status: "paused", recovery: record, error, diagnostic: record.diagnostic || task.failureReason || undefined, taskId: task.id, requestId: task.requestId, snapshot: record.snapshot }));
        } catch (error) {
            if (signal.aborted || !mountedRef.current || activeSubmissionRef.current || manuallyStoppedIds.current.has(record.id) || useUserStore.getState().user?.id !== record.ownerId) return;
            setResults(value => updateImageResultForRecord(value, record, { status: "paused", recovery: record, error: record.recovery === "investigate" ? imageInvestigationMessage(record, submissionInvestigationMessage) : error instanceof Error ? error.message : "暂时无法核对原任务，稍后将自动刷新", diagnostic: record.diagnostic || generationErrorDiagnostic(error), taskId: record.taskId, requestId: `${record.requestId}:0`, snapshot: record.snapshot }));
        }
    };

    const reconciliationKey = pendingImages.filter(observesPendingImage).map(record => `${record.id}:${record.taskId || ""}`).sort().join("|");
    useEffect(() => {
        if (running || !reconciliationKey || user?.status !== "active") return;
        const controller = new AbortController();
        observationControllers.current.add(controller);
        const records = latestPendingImages.current.filter(observesPendingImage);
        void watchTaskReconciliation({
            taskIds: records.flatMap(record => record.taskId ? [record.taskId] : []),
            signal: controller.signal,
            reconcile: async () => {
                if (activeSubmissionRef.current) return;
                await Promise.allSettled(latestPendingImages.current.filter(record => observesPendingImage(record) && !removedPendingIds.current.has(record.id)).map(record => reconcilePendingImage(record, controller.signal)));
            },
        }).catch(() => { /* A disposed view or changed employee cannot keep observing. */ });
        return () => { controller.abort(); observationControllers.current.delete(controller); };
    }, [reconciliationKey, running, user?.id, user?.status]);

    const stopPendingQueries = () => {
        observationStopRequested.current = true;
        const records = latestPendingImages.current.filter(record => !removedPendingIds.current.has(record.id)).map(record => ({ ...record, stopped: true }));
        for (const record of records) {
            manuallyStoppedIds.current.add(record.id);
            const commit = finishingImages.current.get(JSON.stringify([record.ownerId, record.tool, record.id]));
            if (commit) { commit.stopped = true; commit.record.stopped = true; }
        }
        for (const controller of observationControllers.current) controller.abort();
        setPendingImages(records);
        setResults(value => value.map(result => result.recovery ? { ...result, recovery: { ...result.recovery, stopped: true }, error: result.recovery.recovery === "investigate" ? imageInvestigationMessage(result.recovery, submissionInvestigationMessage) : "已停止本页查询；可手动刷新原任务状态。" } : result));
        void Promise.all(records.map(persistPending)).catch(error => message.warning(displayNotice(error instanceof Error ? error.message : "停止状态保存失败")));
    };

    useEffect(() => {
        const toolbar = submitToolbarRef.current;
        if (!toolbar || typeof ResizeObserver === "undefined") return;
        const measure = () => setSubmitToolbarHeight(Math.ceil(toolbar.getBoundingClientRect().height));
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(toolbar);
        return () => observer.disconnect();
    }, []);

    const imageDrop = useImageDrop({
        onFiles: addReferences,
        scopeKey: `${historyTool}:${referenceScope}`,
        disabled: !workbenchTask.active || !draftReady || !handoffReady || readingReferences || running || restoringHistory || user?.status !== "active",
    });

    const quickSourceNames = useMemo(() => {
        const names = new Map<string, string>();
        if (standaloneImageTool) for (const log of logs) {
            const name = log.references[0]?.name;
            if (name) for (const image of log.images) if (image.sourceTaskId) names.set(image.sourceTaskId, name);
        }
        return names;
    }, [standaloneImageTool, logs]);
    const logPanel = <LogPanel
        quickTitle={quickTool ? toolModeConfig.title : undefined}
        logs={logs} unclassifiedLogs={unclassifiedLogs} selectedLogIds={selectedLogIds}
        activeLogId={previewLog?.id} disabled={deletingLogs || !handoffReady} deleteDisabled={running}
        createDisabled={!workbenchTask.ready || workbenchTask.creating}
        onSelectedLogIdsChange={setSelectedLogIds} onCreateTask={() => void createTask()}
        onDeleteSelected={confirmDeleteSelected} onPreviewLog={log => void previewGenerationLog(log)}
    />;
    const showAllHistory = () => {
        returnToCurrentTask();
        setMobilePane("results");
        setLogsOpen(true);
    };
    const newImageTaskButton = standaloneImageTool && <Button icon={<Plus className="size-4" />} aria-label={uiText("新建任务，继续创作")} loading={workbenchTask.creating} disabled={!workbenchTask.ready || workbenchTask.creating} onClick={() => void createTask()}>{uiText("新建任务")}</Button>;
    const recoveryControls = running ? <Button block onClick={stopPendingQueries}>{uiText("停止本页查询（不取消服务端任务）")}</Button> : pendingImages.length ? <><Button block onClick={() => void resumePendingImages(pendingImages)}>{pendingStatusCount ? <>{uiText("刷新进度（")}{pendingStatusCount}）</> : uiText("重试保存")}</Button>{pendingImages.some(observesPendingImage) && <Button block onClick={stopPendingQueries}>{uiText("停止自动刷新")}</Button>}</> : null;
    return (
        <div className="wb-page image-workbench generation-workbench flex h-full flex-col overflow-hidden" style={{ "--generation-submit-height": `${submitToolbarHeight}px` } as CSSProperties}>
            <MobileWorkbenchSwitch pane={mobilePane} onChange={setMobilePane} />
            <main data-mobile-pane={mobilePane} className="image-workbench-layout min-h-0 flex-1">
                    <div {...imageDrop.dropProps} aria-busy={imageDrop.reading || readingReferences} className={`wb-surface generation-form flex min-w-0 flex-col p-6 lg:min-h-0 lg:overflow-hidden${imageDrop.dragging ? " outline outline-2 outline-offset-2 outline-primary" : ""}`}>
                        {imageDrop.dragging || imageDrop.reading ? <p role="status" className="mb-3 rounded-lg bg-primary/10 p-3 text-sm text-foreground">{uiText(imageDrop.dragging ? "松开以添加参考图片，不会自动生成。" : "正在读取拖入图片，请稍候。")}</p> : null}
                        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto">
                        <div>
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0 flex-1">
                                    {creativePreset ? <Link className="wb-eyebrow inline-flex items-center gap-1" to="/creative"><ArrowLeft className="size-3" />{uiText("创意设计")}</Link> : <p className="wb-eyebrow">{uiText("图像工作室")}</p>}<div className="flex items-center justify-between gap-3"><h1 className="wb-title">{uiText(toolModeConfig.title || "")}</h1>{newImageTaskButton}</div>
                                    <p className="wb-description">{uiText(toolModeConfig.description || "")}</p>
                                    {standaloneImageTool && <GenerationAccountHistory board={historyTool} active={!logsOpen || mobilePane === "form"} onViewAll={showAllHistory}
                                        revision={`${activeTaskId || ""}:${running}:${logs[0]?.id || ""}`} sourceNames={quickSourceNames} />}
                                </div>
                            </div>
                        </div>

                        {placementToken ? <div className="mt-4 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm leading-6" role={placementStatus === "error" ? "alert" : "status"}>
                            <strong>{uiText("服装定位 · AI 效果图")}</strong>
                            <p className="!mb-1">{placementStatus === "loading" ? uiText("正在带入定位合成图、服装原图和图案原稿…") : placementStatus === "error" ? display(uiText(placementError)) : uiText("参考图与位置保持要求已带入独立草稿。检查模型与输出比例后点“开始编辑”提交；原图片编辑草稿未改动。AI 结果仍需核对定位。")}</p>
                            <div className="flex flex-wrap gap-3">
                                <Link to="/creative/pattern-placement">{uiText("返回调整定位")}</Link>
                                <Link to="/image?tool=image-edit">{uiText("打开原图片编辑草稿")}</Link>
                                {placementStatus === "error" ? <Button size="small" onClick={() => setPlacementAttempt(value => value + 1)}>{uiText("重试带入")}</Button> : null}
                            </div>
                        </div> : null}
                        {designRequested ? <div className="mt-4 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm leading-6" role={designStatus === "error" ? "alert" : "status"}>
                            <strong>{uiText("设计结果 · 继续编辑")}</strong>
                            <p className="!mb-1">{designStatus === "loading" ? uiText("正在读取设计原图与独立草稿…") : designStatus === "error" ? display(uiText(designError)) : uiText("原图与设计要求已带入独立草稿。填写本次修改后再提交；原图及原图片编辑草稿不会改动。")}</p>
                            <div className="flex flex-wrap gap-3">
                                <Link to="/image?tool=image-edit">{uiText("打开原图片编辑草稿")}</Link>
                                {designStatus === "error" ? <Button size="small" onClick={() => setDesignAttempt(value => value + 1)}>{uiText("重新读取设计交接")}</Button> : null}
                            </div>
                        </div> : null}
                        <fieldset disabled={!draftReady || !handoffReady} className="mt-6 min-w-0 space-y-5 border-0 p-0">
                            {initialGarmentScenario ? <GarmentRecipePanel key={garmentScope} references={references} disabled={running || !requiresPrompt} initialScenario={initialGarmentScenario} onApply={applyGarmentRecipe} onDraftChange={handleGarmentDraftChange} /> : null}
                            {requiresPrompt || extractingParts ? <div>
                                <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
                                    <span className="text-base font-semibold">{uiText("提示词")}</span>
                                    <div className="flex flex-wrap gap-2">
                                        <Button size="small" icon={<BookOpen className="size-3.5" />} onClick={() => setPromptDialogOpen(true)}>
                                            {uiText("查看提示词库")}</Button>
                                        <Button size="small" icon={<FolderPlus className="size-3.5" />} onClick={() => setAssetPickerOpen(true)}>
                                            {uiText("查看我的素材")}</Button>
                                    </div>
                                </div>
                                <Input.TextArea aria-label={uiText("图像提示词")} showCount value={prompt} onPaste={event => { const files = pastedImageFiles(event.clipboardData); if (files.length) { event.preventDefault(); void addReferences(files); } }} onChange={(event) => { inputRevision.current += 1; setPrompt(event.target.value); }} onKeyDown={(event) => handleSubmitShortcut(event, canGenerate && !running, () => void generate())} rows={4} placeholder={extractingParts ? uiText("可补充要提取哪个物体或图案") : uiText(toolModeConfig.placeholder)} />
                                <DisplayTranslationPreview text={prompt} />
                            </div> : !quickTool ? <p className="rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground">{uiText("请选择 2–4 张参考图。此模型不会提交提示词；生成结果取决于图片内容及下方融合参数。")}</p> : null}

                            {designRequested ? <div>
                                <label htmlFor="image-carryover-requirements" className="mb-2 block text-base font-semibold">{uiText("沿用设计要求")}</label>
                                <Input.TextArea id="image-carryover-requirements" aria-label={uiText("沿用设计要求")} value={carryoverRequirements.join("\n")} rows={3} onChange={event => { inputRevision.current += 1; setCarryoverRequirements(event.target.value.split("\n")); setOptimizedDraft(undefined); }} />
                                <DisplayTranslationPreview text={carryoverRequirements.join("\n")} />
                                <p className="mt-1 text-xs text-muted-foreground">{uiText("每行一条，可修改或清空；与本次提示词一起提交，不会自动生成。")}</p>
                                {carryoverError ? <p role="alert" className="mt-1 text-xs text-destructive">{display(carryoverError)}</p> : null}
                            </div> : null}
                            {requiresPrompt && prompt.trim() ? <PromptOptimizeButton prompt={prompt} scopeKey={inputDraftScope} disabled={running || !draftReady || !handoffReady} onBusyChange={setOptimizingPrompt} onApply={value => { replacePrompt(value); setOptimizedDraft(undefined); }} /> : null}
                            <ReferenceImageTray
                                references={references}
                                loading={readingReferences}
                                validation={referenceValidation}
                                onChange={(next) => { if (!handoffReady) return; inputRevision.current += 1; setReferences(dedupeImageReferences(next)); }}
                                onRequestUpload={() => fileInputRef.current?.click()}
                                onRequestAssets={() => setReferenceAssetPickerOpen(true)}
                                onRequestClipboard={() => void addReferencesFromClipboard()}
                            />
                            {nanoQuickActionsEnabled ? <div className="space-y-2" aria-label={uiText("图片快捷操作")}>
                                <div className="grid grid-cols-1 gap-2 min-[390px]:grid-cols-3">
                                    {[{ key: "variants", icon: LayoutGrid, label: "多版出图" }, { key: "parts", icon: Layers, label: "提取图片部件" }, { key: "json", icon: Code2, label: "查看发送参数" }].map(({ key, icon: Icon, label }) => <button key={key} type="button" aria-pressed={key === "json" ? undefined : nanoQuickAction?.mode === key}
                                        className="flex min-h-12 items-center justify-center gap-2 rounded-lg border border-border px-2 py-2 text-sm font-medium leading-tight transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-muted disabled:opacity-50"
                                        disabled={key !== "json" && (running || !handoffReady || (key === "variants" && multiImageDisabled && variantCount === 1))}
                                        onClick={() => key === "json" ? showNanoRequestJson() : setSelectedQuickAction(current => current?.mode === key ? undefined : key === "variants" ? { mode: "variants", count: 4 } : { mode: "parts" })}>
                                        <Icon className="size-4 shrink-0" aria-hidden /><span>{uiText(label)}</span>
                                    </button>)}
                                </div>
                                {nanoQuickAction?.mode === "variants" ? <div className="flex flex-wrap items-center gap-2 text-xs" role="group" aria-label={uiText("生成张数")}>
                                    {([2, 3, 4] as const).map(count => <button type="button" key={count} disabled={running} aria-pressed={variantCount === count} onClick={() => setSelectedQuickAction({ mode: "variants", count })}
                                        className="rounded border border-border px-2 py-1 aria-pressed:border-primary aria-pressed:bg-muted">{uiText("{count} 张", { count })}</button>)}
                                </div> : null}
                                {extractingParts ? <p className="text-xs text-muted-foreground">{uiText("使用一张参考图，按 1K 生成背景和透明 PNG 部件，可分别下载。")}</p> : null}
                                {multiImageDisabled ? <p className="text-xs text-muted-foreground">{uiText("8K 每次生成 1 张。多版出图可选 1K、2K 或 4K。")}</p> : null}
                            </div> : null}
                            {!quickTool && <MobileOptions label="模型与出图设置">
                            {!quickTool ? <ImagePrimarySettings config={effectiveConfig} profile={selectedModelProfile} referenceCount={references.length} onConfigChange={updateInputConfig}
                                modelControl={<ModelPicker toolKey={toolKey} config={effectiveConfig} value={model} capability="image" modelsSource="server" fullWidth disabled={!handoffReady}
                                    onChange={value => {
                                        const next = adaptImageModelSettings(effectiveConfig, imageModelProfile(value));
                                        updateInputConfig("imageModel", value);
                                        for (const key of ["size", "quality", "count", "imageOptions"] as const) updateInputConfig(key, next[key]);
                                    }} onMissingConfig={() => openConfigDialog(false)} />} /> : null}
                            {!quickTool && requiresPrompt ? <details className="rounded-md border border-border p-3 text-sm" onToggle={event => setActualPreviewOpen(event.currentTarget.open)}>
                                <summary className="cursor-pointer font-medium">{uiText("查看实际发送内容")}</summary>
                                <p className="my-2 text-xs text-muted-foreground">{uiText("自由输入不会自动改写。参考图按以下顺序发送；蒙版和标注层不占参考图编号。")}</p>
                                {actualPromptPreview === undefined ? <p role="status">{uiText("此工具需要先编译提示词；请先优化并核对预览，当前原文还不是最终发送文本。")}</p> : <><strong>{uiText(previewNegativePrompt.trim() ? "主提示词" : "实际发送文本")}</strong><pre aria-label={uiText(previewNegativePrompt.trim() ? "主提示词" : "实际发送文本")} className="max-h-80 overflow-auto whitespace-pre-wrap break-words bg-muted/30 p-3 font-sans text-sm">{actualPromptPreview}</pre>{actualPreviewOpen ? <DisplayTranslationPreview text={actualPromptPreview} /> : null}</>}
                                {previewNegativePrompt.trim() ? <section className="mt-2"><strong>{uiText("排除要求")}</strong><p className="my-1 text-xs text-muted-foreground">{uiText("由服务端按模型规则加入正文或原生排除参数；上方仅为主提示词。")}</p><pre className="whitespace-pre-wrap break-words font-sans text-sm">{previewNegativePrompt}</pre>{actualPreviewOpen ? <DisplayTranslationPreview text={previewNegativePrompt} /> : null}</section> : null}
                                {references.length ? <ol className="mt-2 space-y-1">{references.map((image, index) => <li key={image.referenceKey}>{uiText("图片{count}", { count: index + 1 })} · {actualPreviewOpen ? display(image.name) : image.name} · {image.role ? actualPreviewOpen ? display(image.role) : image.role : uiText("用途未指定")}</li>)}</ol> : null}
                            </details> : null}

                            </MobileOptions>}
                        </fieldset>
                        </div>
                        <div ref={submitToolbarRef} className="generation-submit shrink-0 pt-4">
                            {!quickTool && <div className="mb-2 flex items-center justify-between rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm">
                                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                    {display(canvasModelPresentation(imageModelDisplayName(modelOptionLabel(effectiveConfig, model), businessModels, user?.role)).name)} · {extractingParts ? uiText("1K · 透明 PNG 部件") : imageReferenceSizeIsAutomatic(selectedModelProfile, references.length) ? uiText(selectedModelProfile.mai27 ? "模型决定尺寸 · PNG" : "模型决定尺寸 · 约 100 万像素") : <>{imageSizeLabel(effectiveConfig.size)} · {imageQualityLabel(nanoQuickActionsEnabled ? resolvedNanoResolution : effectiveConfig.quality)}</>}
                                </span>
                                <Button className="shrink-0" size="small" type="text" disabled={!handoffReady} icon={<SlidersHorizontal className="size-4" />} onClick={() => setSettingsOpen(true)}>
                                    {uiText("切换生成图片模型")}</Button>
                            </div>}

                            <div className="generation-status mb-3 rounded-md border border-border bg-muted/50 px-3 py-2 text-xs leading-5 text-muted-foreground">
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                    <span>{deploymentFeatures.authenticationEnabled ? uiText("个人工作区") : uiText("本机试用")}</span>
                                </div>
                                {missingReference ? <div className="mt-1 text-amber-600 dark:text-amber-300">{uiText(toolModeConfig.title || "")}{uiText("需要先添加至少一张参考图。")}</div> : null}
                                {!referenceValidation.valid ? <div className="mt-1 text-red-500">{display(referenceValidation.message || "")}</div> : null}
                                {quotaBlocked ? <div className="mt-1 text-red-500">{uiText("当前账号暂时无法提交，请联系管理员。")}</div> : null}
                                {placementToken && isBlend ? <div className="mt-1 text-red-500">{uiText("定位效果需要位置保持提示词，请选择支持文字要求的图片编辑模型。")}</div> : null}
                                {designRequested && isBlend ? <div className="mt-1 text-red-500">{uiText("沿用设计要求需要文字提示词，请选择支持文字要求的图片编辑模型。")}</div> : null}
                                {garmentNeedsApply ? <div className="mt-1" role="status">{uiText("服装要求或参考图已改变，请重新套用。")}<Button size="small" type="link" className="!h-auto !p-0" onClick={resetGarment}>{uiText("改用当前提示词")}</Button></div> : null}
                                {incompleteCreativePrompt ? <div className="mt-1" role="status">{uiText("请把「")}{display(CREATIVE_REQUIREMENT_PLACEHOLDER)}{uiText("」替换成你的设计要求。")}</div> : null}
                                {!draftReady || readingReferences || optimizingPrompt || (!quickTool && !model) || (requiresPrompt && !prompt.trim()) || invalidBlendReferences || !user || user.status !== "active" ? <div role="status">{!draftReady ? uiText("正在恢复草稿…") : readingReferences ? uiText("正在读取参考图，请稍候") : optimizingPrompt ? uiText("正在优化提示词，请稍候") : !quickTool && !model ? uiText("还差：选择模型") : requiresPrompt && !prompt.trim() ? uiText("还差：填写提示词") : invalidBlendReferences ? uiText("还差：添加 2–4 张参考图") : uiText("当前设计师账号不可用")}</div> : null}
                                {running ? <div role="status">{uiText(quickTool ? "当前图片正在处理，原图不会覆盖；可新建独立任务继续创作。" : "当前任务继续处理；可新建独立任务，无需等待。")}</div> : null}
                                {quickTool && !running && pendingStatusCount > 0 ? <div role="status">{uiText(pendingImages.every(record => record.submissionPause) ? "已有任务暂停，可新建任务继续工作" : "暂时无法获取进度，请先刷新原任务进度")}</div> : null}
                                {!pendingReady && !pendingReadError ? <div role="status">{uiText("正在核对原任务记录…")}</div> : null}
                                {pendingReadError ? <div role="alert" className="mt-1 text-destructive">
                                    <p>{display(pendingReadError)}</p><p>{uiText("原记录已保留；读取成功前不能提交或关闭此任务。")}</p>
                                    <Button size="small" onClick={() => setPendingReadAttempt(value => value + 1)}>{uiText("重试读取原任务")}</Button>
                                </div> : null}
                            </div>
                            {running && !standaloneImageTool ? <Button block icon={<Plus className="size-4" />} loading={workbenchTask.creating} disabled={!workbenchTask.ready || workbenchTask.creating} onClick={() => void createTask()}>{uiText("新建任务，继续创作")}</Button> : null}

                            {/* Keep the primary action bottom-most so a second pointer click cannot hit a newly inserted action. */}
                            <Button type="primary" size="large" block icon={<Sparkles className="size-4" />} loading={running} disabled={!canGenerate || running} onClick={() => void generate()}>
                                {optimizingPrompt ? uiText("正在优化提示词…") : running ? uiText("正在生成，请稍候…") : extractingParts ? uiText("提取图片部件") : variantCount > 1 ? uiText("生成 {count} 张", { count: variantCount }) : uiText(toolModeConfig.button)}
                            </Button>
                        </div>
                    </div>

                    <div className="wb-surface image-results-panel thin-scrollbar min-w-0 p-6">
                        {standaloneImageTool && <div className="image-mobile-next-task">{newImageTaskButton}</div>}
                        {recoveryControls}
                        <div className="image-result-tabs" role="tablist" aria-label={uiText("结果视图")}>
                            <button type="button" role="tab" aria-selected={!logsOpen} onClick={returnToCurrentTask}>{uiText("本次结果")}{running ? <LoaderCircle className="size-4 animate-spin" /> : null}</button>
                            <button type="button" role="tab" aria-selected={logsOpen} onClick={standaloneImageTool ? showAllHistory : () => setLogsOpen(true)}><History className="size-4" />{uiText("历史记录")}{!standaloneImageTool && <span>{logs.length}</span>}</button>
                        </div>
                        <div className="image-history-panel" hidden={!logsOpen || Boolean(standaloneImageTool && previewLog)}><GenerationAccountHistory board={historyTool} active={logsOpen} sourceNames={quickSourceNames} />{standaloneImageTool ? <details className="quick-local-history"><summary>{uiText("此浏览器的记录")} <span>{logs.length + unclassifiedLogs.length}</span></summary>{logPanel}</details> : logPanel}</div>
                        {!logsOpen || previewLog ? <><div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                            <div>
                                <h2 className="text-xl font-semibold">{uiText(previewLog ? "历史预览" : "生成结果")}</h2>
                            </div>
                            {previewLog ? <div className="flex flex-wrap gap-2"><Button size="small" onClick={returnToCurrentTask}>{uiText("返回当前任务")}</Button>{!quickTool ? <>{previewLog.tool !== "image-generation" ? <Button size="small" disabled={running || previewLoading} loading={restoringHistory} onClick={() => modal.confirm({ title: uiText("恢复为草稿？"), content: uiText("将替换当前提示词、参数与参考图，不会提交生成任务。"), okText: uiText("确认恢复"), cancelText: uiText("保留草稿"), onOk: restoreHistoryDraft })}>{uiText("恢复为草稿继续改")}</Button> : null}<Button size="small" onClick={() => reusePrompt(previewLog.prompt)}>{uiText("复用提示词")}</Button></> : null}</div> : null}
                            {previewLoading ? <span role="status" className="text-sm text-muted-foreground">{uiText("正在读取记录…")}</span> : running ? <Tag className="m-0 px-2 py-1">{uiText("等待 ")}<GenerationElapsed startedAt={startedAt} /></Tag> : null}
                        </div>
                        <GenerationQueueProgress taskId={activeTaskId} active={running} />
                        {displayedResults.length ? (
                            <div className="image-result-gallery">
                                {displayedResults.length > 1 ? <p className="image-result-position">{uiText("结果 {current} / {total}", { current: selectedResultIndex + 1, total: displayedResults.length })}</p> : null}
                                <div className="image-result-stage">
                                {displayedResults.map((result, index) =>
                                    <div key={result.displayId || result.id} className="image-result-slot" data-result-slot={result.displayId || result.id} data-result-index={index} hidden={index !== selectedResultIndex}>
                                    {result.status === "success" && result.image ? (<>
                                        {result.storageWarning && <p role="status" className="mb-3 text-sm text-amber-700 dark:text-amber-300"><DisplayText text={result.storageWarning} /></p>}
                                        <ResultImageCard image={result.image} index={index} active={index === selectedResultIndex} hidePromptActions={quickTool} chooseDownloadFormat={historyTool === "remove-background"} onSelect={selectResultPrompt} onEdit={addResultToReferences} onEditOriginal={openResultEditor} onDownload={downloadImage} onSaveAsset={saveResultToAssets} onSavePrompt={saveResultPrompt} onPlaceCanvas={resultCanvas.enabled ? image => { const source = logs.find(log => log.images.some(item => item.id === image.id)); void resultCanvas.place({ id: image.id, kind: "image", url: image.dataUrl, storageKey: image.storageKey, title: image.imageName || (quickTool ? toolModeConfig.title : "图像生成结果"), width: image.width, height: image.height, prompt: quickTool ? undefined : image.prompt || source?.prompt, model: quickTool ? undefined : source?.model, sourceTaskId: quickTool ? undefined : image.sourceTaskId }); } : undefined} placingCanvas={resultCanvas.busy} onShareDesign={libraryShare.canShare ? shareResultDesign : undefined} sharingDesign={libraryShare.busy} />
                                    </>) : result.status === "failed" || result.status === "paused" ? (
                                        <FailedImageCard reviewTaskId={result.reviewTaskId === result.taskId ? result.reviewTaskId : undefined} error={result.error || uiText("生成失败")} diagnostic={result.diagnostic} recovery={result.recovery} taskId={result.taskId || result.recovery?.taskId} requestId={result.requestId || (result.recovery ? `${result.recovery.requestId}:0` : undefined)} disabled={running || (!result.recovery && !result.snapshot)} onRetry={() => retryResult(index)} />
                                    ) : (
                                        <PendingImageCard createdAt={result.createdAt || result.recovery?.createdAt} taskId={result.taskId || result.recovery?.taskId} />
                                    )}</div>,
                                )}
                                </div>
                                {displayedResults.length > 1 ? <div className="image-result-thumbnails thin-scrollbar" role="group" aria-label={uiText("结果缩略图")}>
                                    {displayedResults.map((result, index) => {
                                        const id = result.displayId || result.id;
                const status = uiText(result.status === "success" ? "已完成" : result.status === "failed" ? "失败" : result.status === "paused" ? "暂未完成" : "生成中");
                                        return <button key={id} type="button" className="image-result-thumbnail" aria-label={uiText("查看结果 {number}：{status}", { number: index + 1, status })} aria-pressed={index === selectedResultIndex}
                                            onClick={() => setSelectedResultIds(current => ({ ...current, [resultViewKey]: id }))}>
                                            {result.status === "success" && result.image ? <ImageLogThumbnail image={result.image} /> : <span className="image-result-thumbnail-status" aria-hidden>{result.status === "pending" ? <LoaderCircle className="size-5 animate-spin" /> : status}</span>}
                                            <span>{index + 1} · {status}</span>
                                        </button>;
                                    })}
                                </div> : null}
                            </div>
                        ) : (
                            <div className="wb-empty lg:min-h-[480px]">
                                <ImagePlus size={42} strokeWidth={1.2} />
                                <strong>{quickTool ? uiText("上传原图，一键完成处理") : requiresPrompt ? uiText("第一张作品，从一句描述开始") : uiText("上传参考图，开始多图融合")}</strong><p>{quickTool ? uiText("添加一张图片") : requiresPrompt ? uiText("在左侧写下画面内容，选择模型和参数") : uiText("在左侧上传 2–4 张参考图，选择融合参数")}{uiText("，点击「")}{uiText(toolModeConfig.button || "")}{uiText("」。结果会出现在这里。")}</p>
                            </div>
                        )}</> : null}
                    </div>
            </main>
            <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple={!quickTool}
                disabled={!draftReady || !handoffReady}
                className="hidden"
                onChange={(event) => {
                    void addReferences(event.target.files);
                    event.target.value = "";
                }}
            />
            <ImageGenerationSettingsDialog open={!quickTool && settingsOpen} onClose={() => setSettingsOpen(false)} toolKey={toolKey}
                config={effectiveConfig} model={model} referenceCount={references.length}
                uploadContextKey={JSON.stringify([historyTool, inputDraftScope, referenceScope, references.map(reference => [reference.id, reference.storageKey || reference.dataUrl])])}
                updateConfig={updateInputConfig} openConfigDialog={openConfigDialog} />
            <PromptSelectDialog open={promptDialogOpen} onOpenChange={setPromptDialogOpen} onSelect={reusePrompt} />
            <Modal title={uiText("发送参数 JSON")} open={Boolean(requestJson)} footer={null} onCancel={() => setRequestJson("")}>
                <p className="mb-2 text-sm text-muted-foreground">{uiText("可核对当前参数和参考图用途。参考图文件和临时地址已隐藏。")}</p>
                <pre aria-label={uiText("发送参数 JSON")} className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{requestJson}</pre>
            </Modal>
            <AssetPickerModal open={assetPickerOpen} defaultTab="my-assets" onInsert={insertPickedAsset} onClose={() => setAssetPickerOpen(false)} />
            <AssetPickerModal
                open={referenceAssetPickerOpen}
                defaultTab="my-assets"
                selectionMode="multiple-images"
                onInsertMany={async (payloads) => {
                    if (!draftReady || !handoffReady || readingReferences) return;
                    const scope = referenceScopeRef.current;
                    setReadingReferences(true);
                    try {
                    const items = await Promise.all(payloads.filter((payload): payload is Extract<InsertAssetPayload, { kind: "image" }> => payload.kind === "image").map(async (payload) => {
                        const stored = await uploadImage(payload.dataUrl);
                        return { id: nanoid(), name: payload.title, type: stored.mimeType, dataUrl: stored.url, storageKey: stored.storageKey, imageName: payload.imageName, imageVersion: payload.imageVersion };
                    }));
                    if (isCurrentReferenceScope(scope)) {
                        appendReferences(items, payloads.every(payload => payload.kind === "image" && payload.origin === "upload") ? "upload" : "asset");
                        message.success(uiText("已加入参考图"));
                        setReferenceAssetPickerOpen(false);
                    }
                    } catch (error) { if (isCurrentReferenceScope(scope)) throw error; }
                    finally { if (isCurrentReferenceScope(scope)) setReadingReferences(false); }
                }}
                onClose={() => setReferenceAssetPickerOpen(false)}
            />
            <Modal title={uiText("批量删除生成记录")} open={deleteConfirmOpen} onCancel={() => { if (!deletingLogs) setDeleteConfirmOpen(false); }} onOk={deleteSelectedLogs} confirmLoading={deletingLogs} cancelButtonProps={{ disabled: deletingLogs }} okText={uiText("确认删除")} okButtonProps={{ danger: true, disabled: running || !deleteLogIds.length }} cancelText={uiText("取消")}>
                <p>{uiText("确定删除选中的")}{deleteLogIds.length} {uiText("条生成记录吗？")}</p>
                <p className="mt-2 text-xs text-muted-foreground">{uiText("将移除本机生成记录及其本地结果图片，不会删除服务端任务或取消生成。")}</p>
            </Modal>
            {imageEditor.node ? <Suspense fallback={<Modal title={uiText("编辑原图")} open footer={null} onCancel={imageEditor.close}><p role="status">{uiText("正在读取图片编辑器…")}</p></Modal>}>
                <CanvasImageEditorDialog node={imageEditor.node} onClose={imageEditor.close} onConfirm={imageEditor.confirm}
                    saveHint={uiText("另存到我的素材 · 原图和生成历史保持不变 · 不调用 AI")}
                    successMessage={uiText("新版本已保存到我的素材，原图和生成历史保持不变")}
                    cancelDescription={uiText("原图和生成历史不会改变，未保存的修改将丢弃。")} />
            </Suspense> : null}
        </div>
    );
}

function ResultImageCard({
    active = true,
    hidePromptActions,
    chooseDownloadFormat,
    image,
    index,
    onSelect,
    onEdit,
    onEditOriginal,
    onDownload,
    onSaveAsset,
    onSavePrompt,
    onShareDesign,
    sharingDesign,
    onPlaceCanvas,
    placingCanvas,
}: {
    active?: boolean;
    hidePromptActions?: boolean;
    chooseDownloadFormat?: boolean;
    image: GeneratedImage;
    index: number;
    onSelect: (image: GeneratedImage) => void;
    onEdit: (image: GeneratedImage, index: number) => void;
    onEditOriginal: (image: GeneratedImage, index: number) => void;
    onDownload: (image: GeneratedImage, index: number, format?: "png" | "jpg") => void | Promise<void>;
    onSaveAsset: (image: GeneratedImage, index: number) => void;
    onSavePrompt: (image: GeneratedImage) => void;
    onShareDesign?: (image: GeneratedImage, index: number) => Promise<void>;
    sharingDesign?: boolean;
    onPlaceCanvas?: (image: GeneratedImage) => void;
    placingCanvas?: boolean;
}) {
    useUiText();
    const previewUrl = useImagePreview(image, 1024, active);
    const [downloading, setDownloading] = useState(false);
    const download = async (format?: "png" | "jpg") => {
        if (downloading) return;
        setDownloading(true);
        try { await onDownload(image, index, format); }
        finally { setDownloading(false); }
    };
    return (
        <div className="image-result-card overflow-hidden rounded-lg border border-border bg-background">
            <Image src={previewUrl || undefined} preview={{ src: image.dataUrl }} alt={uiText("生成结果 {value1}", { value1: index + 1 })} loading="lazy" decoding="async" className="object-contain" />
            <div className="space-y-2 border-t border-border px-3 py-3">
                {image.imageName ? <Tooltip title={<DisplayText text={`${image.imageName}_v${image.imageVersion || 1}`} />}><div className="truncate text-xs font-medium"><DisplayText text={image.imageName} />_v{image.imageVersion || 1}</div></Tooltip> : null}
                <div className="flex min-w-0 gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span>
                        {image.width}x{image.height}
                    </span>
                    <span>{formatBytes(image.bytes)}</span>
                    <span>{image.durationMs == null ? uiText("耗时未知") : formatDuration(image.durationMs)}</span>
                </div>
                <div className="grid min-w-0 grid-cols-2 gap-2">
                    {!hidePromptActions && <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" onClick={() => onSelect(image)}>{uiText("复用提示词")}</Button>}
                    {onPlaceCanvas ? <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" loading={placingCanvas} onClick={() => onPlaceCanvas(image)}>{uiText("放入画布")}</Button> : null}
                    <Tooltip title={uiText("直接编辑原始图片，另存为新版本，不调用 AI")}>
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<PenLine className="size-3.5" />} onClick={() => onEditOriginal(image, index)}>
                            {uiText("编辑原图")}</Button>
                    </Tooltip>
                    <Tooltip title={uiText("添加到素材")}>
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<FolderPlus className="size-3.5" />} onClick={() => void onSaveAsset(image, index)}>
                            {uiText("保存到素材库")}</Button>
                    </Tooltip>
                    <Tooltip title={uiText("加入参考图")}>
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<PenLine className="size-3.5" />} onClick={() => void onEdit(image, index)}>
                            {uiText("加入参考图")}</Button>
                    </Tooltip>
                    {chooseDownloadFormat ? <Dropdown trigger={["click"]} disabled={downloading} menu={{
                        items: [{ key: "png", label: uiText("透明 PNG") }, { key: "jpg", label: uiText("普通图片 JPG（白底）") }],
                        onClick: ({ key }) => { if (key === "png" || key === "jpg") void download(key); },
                    }}>
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" loading={downloading} icon={<Download className="size-3.5" />}>{uiText("下载")}</Button>
                    </Dropdown> : <Tooltip title={uiText("下载")}>
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" loading={downloading} icon={<Download className="size-3.5" />} onClick={() => void download()}>
                            {uiText("下载")}</Button>
                    </Tooltip>}
                    {!hidePromptActions && <Tooltip title={uiText("保存为个人提示词模板")}>
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<BookmarkPlus className="size-3.5" />} onClick={() => void onSavePrompt(image)}>
                            {uiText("存为提示词")}</Button>
                    </Tooltip>}
                    {onShareDesign && <Tooltip title={uiText("复用或保存本人私有原图，再核对公开内容；不会自动发布")}>
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<Share2 className="size-3.5" />} loading={sharingDesign} onClick={() => void onShareDesign(image, index)}>{uiText("分享到灵感库")}</Button>
                    </Tooltip>}
                </div>
            </div>
        </div>
    );
}

function PendingImageCard({ createdAt, taskId }: { createdAt?: number; taskId?: string }) {
    useUiText();
    return (
        <div role="status" className="relative aspect-square overflow-hidden rounded-lg border border-dashed border-border bg-muted/50">
            <div
                className="absolute inset-0 opacity-60"
                style={{
                    backgroundImage: "radial-gradient(circle, var(--border) 1.4px, transparent 1.6px)",
                    backgroundSize: "16px 16px",
                }}
            />
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
                <LoaderCircle className="size-6 animate-spin" />
                <span>{uiText("已等待 ")}<GenerationElapsed startedAt={createdAt ? performance.now() - (Date.now() - createdAt) : 0} /></span>
                <GenerationQueueProgress taskId={taskId} active />
                <GenerationTaskCancel taskId={taskId} />
            </div>
        </div>
    );
}

function FailedImageCard({ error, diagnostic, reviewTaskId, recovery, taskId, requestId, disabled, onRetry }: { error: string; diagnostic?: string; reviewTaskId?: string; recovery?: PendingImage; taskId?: string; requestId?: string; disabled?: boolean; onRetry: () => void }) {
    useUiText();
    const postprocessFailure = isImageResultProcessingFailure(error);
    return (
        <div className="overflow-hidden rounded-lg border border-red-200 bg-red-50 dark:border-red-950 dark:bg-red-950/20">
            <div className="flex aspect-square flex-col items-center justify-center gap-3 p-5 text-center">
                <div className="text-sm font-medium text-red-600 dark:text-red-300">{reviewTaskId ? uiText("需要管理员协助") : postprocessFailure ? uiText("图片保存失败") : recovery?.submissionPause ? uiText("已暂停，待核查") : recovery ? uiText("暂未完成") : uiText("生成失败")}</div>
                <GenerationDiagnostic error={error} reviewTaskId={reviewTaskId} details={mergeGenerationDiagnostics(diagnostic, taskId ? `taskId: ${taskId}` : "", requestId ? `requestId: ${requestId}` : "")} />
                {!postprocessFailure && recovery && !recovery.stopped && recovery.recovery !== "investigate" && <GenerationTaskCancel taskId={taskId} />}
            </div>
            {!reviewTaskId && !postprocessFailure && <div className="flex justify-end border-t border-red-200 p-3 dark:border-red-950">
                <Button size="small" danger={!recovery} disabled={disabled} onClick={onRetry}>
                    {recovery?.recovery === "resume" ? uiText("继续获取结果") : recovery ? uiText("刷新进度") : uiText("按原参数重试")}
                </Button>
            </div>}
        </div>
    );
}

function updateResultAt(results: GenerationResult[], index: number, next: Partial<GenerationResult>) {
    return results.map((item, itemIndex) => (itemIndex === index ? { ...item, displayId: item.displayId || item.id, ...next } : item));
}

function LogPanel({
    quickTitle,
    logs,
    unclassifiedLogs,
    selectedLogIds,
    activeLogId,
    disabled,
    deleteDisabled,
    createDisabled,
    onSelectedLogIdsChange,
    onCreateTask,
    onDeleteSelected,
    onPreviewLog,
}: {
    quickTitle?: string;
    logs: GenerationLog[];
    unclassifiedLogs: GenerationLog[];
    selectedLogIds: string[];
    activeLogId?: string;
    disabled?: boolean;
    deleteDisabled?: boolean;
    createDisabled: boolean;
    onSelectedLogIdsChange: (ids: string[]) => void;
    onCreateTask: () => void;
    onDeleteSelected: () => void;
    onPreviewLog: (log: GenerationLog) => void;
}) {
    useUiText();
    const selectedCount = logs.filter(log => selectedLogIds.includes(log.id)).length;
    const allSelected = Boolean(logs.length) && selectedCount === logs.length;
    const toggleAll = () => onSelectedLogIdsChange(allSelected ? [] : logs.map((log) => log.id));

    return (
        <>
            <div className="mb-3 flex items-center justify-between gap-3">
                <div>
                    <h2 className="text-base font-semibold">{uiText("生成记录")}</h2>
                </div>
                <Tag className="m-0">{logs.length}</Tag>
            </div>
            <div className="mb-4 flex flex-wrap gap-2">
                <Tooltip title={createDisabled ? uiText("正在准备工作区，请稍候") : undefined}><Button size="small" icon={<Plus className="size-3.5" />} disabled={createDisabled} onClick={onCreateTask}>
                    {uiText("新建")}</Button></Tooltip>
                <Tooltip title={disabled ? uiText("正在准备工作区，请稍候") : !logs.length ? uiText("暂无生成记录") : undefined}><Button size="small" icon={<CheckSquare className="size-3.5" />} disabled={disabled || !logs.length} onClick={toggleAll}>
                    {allSelected ? uiText("取消全选") : uiText("全选")}
                </Button></Tooltip>
                <Tooltip title={disabled ? uiText("正在准备工作区，请稍候") : deleteDisabled ? uiText("任务处理中，暂不能删除记录") : !selectedCount ? uiText("请先选择记录") : undefined}><Button size="small" danger icon={<Trash2 className="size-3.5" />} disabled={disabled || deleteDisabled || !selectedCount} onClick={onDeleteSelected}>
                    {uiText("批量删除")}{selectedCount ? `（${selectedCount}）` : ""}</Button></Tooltip>
            </div>
            <div className="space-y-3">
                <PracticeExampleRecord />
                {logs.map((log) => (
                    <LogCard
                        key={log.id}
                        log={log}
                        displayTitle={quickTitle}
                        selected={selectedLogIds.includes(log.id)}
                        active={activeLogId === log.id}
                        disabled={disabled}
                        onSelectedChange={(checked) => onSelectedLogIdsChange(checked ? [...selectedLogIds, log.id] : selectedLogIds.filter((id) => id !== log.id))}
                        onClick={() => onPreviewLog(log)}
                    />
                ))}
                {!logs.length ? <div className="wb-surface wb-empty min-h-48"><History className="size-8" aria-hidden="true" /><p>{uiText("暂无生成记录")}</p><Tooltip title={createDisabled ? uiText("正在准备工作区，请稍候") : undefined}><Button disabled={createDisabled} onClick={onCreateTask} icon={<Plus className="size-4" />}>{uiText("新建任务，继续创作")}</Button></Tooltip></div> : null}
                {!!unclassifiedLogs.length && <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer py-2">{uiText("未分类记录（")}{unclassifiedLogs.length}）</summary>
                    <p className="mb-2">{uiText("以下记录的原任务来源无法确认，保留查看，不自动归入当前板块。")}</p>
                    <div className="space-y-3">{unclassifiedLogs.map(log => <LogCard key={log.id} log={log} displayTitle={quickTitle} active={activeLogId === log.id} onClick={() => onPreviewLog(log)} />)}</div>
                </details>}
            </div>
        </>
    );
}

function LogCard({ log, displayTitle, selected, active, disabled, onSelectedChange, onClick }: { log: GenerationLog; displayTitle?: string; selected?: boolean; active: boolean; disabled?: boolean; onSelectedChange?: (checked: boolean) => void; onClick: () => void }) {
    useUiText();
    const display = useDisplayText();
    const thumbnails = log.images.slice(0, 4);
    const title = displayTitle ? uiText(displayTitle) : display(log.title);
    const sourceName = displayTitle ? log.references[0]?.name : undefined;

    return (
        <button
            type="button"
            disabled={disabled}
            className={`image-history-card block min-w-0 w-full rounded-lg border p-2 text-left transition ${active ? "border-foreground bg-muted" : "border-border bg-background hover:bg-muted/50"}`}
            onClick={onClick}
        >
            <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
                <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
                    {onSelectedChange && <Checkbox className="mt-1" aria-label={uiText("选择记录：{title}", { title })} disabled={disabled} checked={selected} onClick={(event) => event.stopPropagation()} onChange={(event) => onSelectedChange(event.target.checked)} />}
                    <div className="min-w-0">
                        <div className="truncate text-sm font-semibold leading-5">{sourceName || title}</div>
                        {thumbnails.length ? (
                            <div className="mt-2 flex gap-1 overflow-hidden">
                                {thumbnails.map((image, index) => (
                                    <ImageLogThumbnail key={`${log.id}-${index}`} image={image} />
                                ))}
                            </div>
                        ) : null}
                    </div>
                </div>
                <div className="image-history-card-meta flex min-w-0 flex-wrap items-center gap-2">
                    <div className="flex gap-1">
                        <Tag className="m-0 flex h-6 items-center rounded-md px-2 text-xs leading-none" color="blue">
                            {uiText("成功")}{log.successCount ?? log.imageCount}
                        </Tag>
                        {log.failCount ? (
                            <Tag className="m-0 flex h-6 items-center rounded-md px-2 text-xs leading-none" color="red">
                                {uiText("失败")}{log.failCount}
                            </Tag>
                        ) : null}
                    </div>
                    <div className="flex flex-wrap justify-end gap-1">
                        <Tag className="m-0 flex h-6 items-center rounded-md px-2 text-xs leading-none">{log.imageCount} {uiText(" 张")}</Tag>
                        <Tag className="m-0 flex h-6 items-center rounded-md px-2 text-xs leading-none" color="green">
                            {log.durationMs === null ? uiText("耗时未知") : formatDuration(log.durationMs)}
                        </Tag>
                    </div>
                    <div className="flex justify-end">
                        <Tag className="m-0 flex h-6 items-center rounded-md px-2 text-xs leading-none">{formatBeijingDateTime(log.createdAt)} {uiText("北京时间")}</Tag>
                    </div>
                </div>
            </div>
        </button>
    );
}

async function readStoredLogs(store: typeof logStore, scope: { ownerId: string; tool: string }) {
    if (typeof window === "undefined" || !scope.ownerId) return { logs: [], unclassified: [] };
    try {
        const values: GenerationLog[] = [];
        await store.iterate<GenerationLog, void>((value) => {
            values.push(value);
        });
        const logs = values.map(normalizeLog);
        return partitionImageLogs(logs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)), scope, getQueuedTask);
    } catch (error) {
        throw new Error(`图片历史读取失败：${error instanceof Error ? error.message : "浏览器存储不可用"}`);
    }
}

function normalizeLog(log: Partial<GenerationLog>): GenerationLog {
    const references = log.references || [];
    const images = log.images || [];
    const config = normalizeLogConfig(log);
    return {
        id: log.id || nanoid(),
        ownerId: log.ownerId,
        tool: log.tool,
        workspaceId: log.workspaceId,
        createdAt: log.createdAt ?? Number.NaN,
        title: log.title || log.model || "未命名",
        prompt: log.prompt || log.title || "",
        time: log.time || "—",
        model: log.model || config.imageModel || "",
        config,
        references,
        durationMs: typeof log.durationMs === "number" && Number.isFinite(log.durationMs) && log.durationMs >= 0 ? log.durationMs : null,
        successCount: log.successCount ?? log.imageCount ?? 0,
        failCount: log.failCount || 0,
        imageCount: log.imageCount || log.successCount || 0,
        size: log.size || config.size || "",
        quality: log.quality || config.quality || "",
        status: log.status || "成功",
        images,
        thumbnails: images.map((image) => image.dataUrl).filter(Boolean),
    };
}

function serializeLog(log: GenerationLog): GenerationLog {
    return {
        ...log,
        references: log.references.map((item) => ({ ...item, dataUrl: item.storageKey ? "" : item.dataUrl })),
        images: log.images.map((image) => ({ ...image, dataUrl: image.storageKey ? "" : image.dataUrl })),
        thumbnails: [],
    };
}

function normalizeLogConfig(log: Partial<GenerationLog>): GenerationLogConfig {
    return {
        model: log.config?.model || log.model || "",
        imageModel: log.config?.imageModel || log.model || "",
        quality: log.config?.quality || log.quality || "",
        imageOptions: log.config?.imageOptions || "",
        size: log.config?.size || log.size || "",
        count: log.config?.count || String(log.imageCount || log.successCount || 1),
    };
}

function moveListItem<T>(items: T[], index: number, offset: number) {
    const targetIndex = index + offset;
    if (targetIndex < 0 || targetIndex >= items.length) return items;
    const next = [...items];
    [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
    return next;
}

function ReferenceOrderButtons({ index, total, onMove }: { index: number; total: number; onMove: (offset: number) => void }) {
    useUiText();
    if (total <= 1) return null;
    return (
        <div className="absolute inset-x-1 bottom-1 flex justify-between">
            <Tooltip title={uiText(index <= 0 ? "已是第一张参考图" : "向前移动参考图")}><span><Button size="small" aria-label={uiText("向前移动参考图")} className="!h-8 !w-8 !min-w-8 !rounded-md !bg-card/85 !p-0 !shadow-none" icon={<ArrowLeft className="size-3" />} disabled={index <= 0} onClick={() => onMove(-1)} /></span></Tooltip>
            <Tooltip title={uiText(index >= total - 1 ? "已是最后一张参考图" : "向后移动参考图")}><span><Button size="small" aria-label={uiText("向后移动参考图")} className="!h-8 !w-8 !min-w-8 !rounded-md !bg-card/85 !p-0 !shadow-none" icon={<ArrowRight className="size-3" />} disabled={index >= total - 1} onClick={() => onMove(1)} /></span></Tooltip>
        </div>
    );
}

function buildLog({
    prompt,
    model,
    config,
    references,
    durationMs,
    successCount,
    failCount,
    status,
    images,
}: {
    prompt: string;
    model: string;
    config: GenerationLogConfig;
    references: ReferenceImage[];
    durationMs: number | null;
    successCount: number;
    failCount: number;
    status: GenerationLog["status"];
    images: GeneratedImage[];
}): GenerationLog {
    const logConfig = {
        model: config.model,
        imageModel: config.imageModel,
        quality: config.quality,
        imageOptions: config.imageOptions || "",
        size: config.size,
        count: config.count,
    };
    return {
        id: nanoid(),
        createdAt: Date.now(),
        title: prompt.slice(0, 12) || "未命名",
        prompt,
        time: new Date().toLocaleString(getUiLocale(), { hour12: false }),
        model,
        config: logConfig,
        references,
        durationMs,
        successCount,
        failCount,
        imageCount: Number(logConfig.count) || successCount,
        size: logConfig.size,
        quality: logConfig.quality,
        status,
        images,
        thumbnails: images.map((image) => image.dataUrl).filter(Boolean),
    };
}
