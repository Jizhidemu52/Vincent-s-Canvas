import { NANO_BANANA_PARTS_PROMPT, type NanoBananaQuickAction } from "../../../../shared/nano-banana-image-options";
import { displayNotice } from "@/hooks/use-display-text";
import { uiText } from "@/lib/i18n";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { canvasToolKey, currentToolConfig } from "@/hooks/use-tool-config";
import { canvasImageReferenceIdentity } from "@/lib/canvas/canvas-image-filename";
import { placeCanvasImageOutputs } from "@/lib/canvas/canvas-image-output-placement";
import { canvasImageUsageInput } from "@/lib/canvas/canvas-image-usage";
import { canvasGenerationEditorState, storeCanvasEditorReferences } from "@/lib/canvas/canvas-generation-editor";
import type { CanvasQuickGenerateSettings } from "@/lib/canvas/canvas-quick-generate-render-stability";
import { createCanvasGenerationRecord, hasIncompleteCanvasGenerationReferences } from "@/lib/canvas/canvas-generation-record";
import { fitNodeSize, nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { type CanvasSelectionReference } from "@/lib/canvas/canvas-selection-references";
import { deploymentFeatures } from "@/lib/deployment-features";
import { imageModelProfile, normalizeImageModelSettings } from "@/lib/image-model-settings";
import { validateImageReferences } from "@/lib/image-reference-policy";
import { useCanvasGraphSetter } from "@/stores/canvas/canvas-graph-store";
import { useCanvasPanelStore } from "@/stores/canvas/use-canvas-panel-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { useBusinessConfigStore } from "@/stores/use-business-config-store";
import { defaultConfig, modelOptionName, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasNodeType, type CanvasConnection, type CanvasImageGenerationType, type CanvasNodeData, type CanvasNodeMetadata, type Position } from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";
import { App } from "antd";
import { nanoid } from "nanoid";
import type { Dispatch, ChangeEvent as ReactChangeEvent, RefObject, SetStateAction } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { buildImageGenerationMetadata, getGenerationCount, isGenerationCanceled } from "./canvas-project-utils";
import { useCanvasBatchEdit } from "./use-canvas-batch-edit";
import { useCanvasGenerationRuntime } from "./use-canvas-generation-runtime";
export type CanvasDockInput={prompt:string;source?:CanvasNodeData;references:CanvasSelectionReference[];size:string;quality:string;imageOptions:string;model:string};
type CanvasQuickGenerationOptions = {
    projectId: string;
    projectLoaded: boolean;
    nodesRef: RefObject<CanvasNodeData[]>;
    connectionsRef?: RefObject<CanvasConnection[]>;
    flushPendingHistoryRef?: RefObject<(() => void) | null>;
    runtime: ReturnType<typeof useCanvasGenerationRuntime>;
    batchEdit: Pick<ReturnType<typeof useCanvasBatchEdit>, "applyBatchEditTemplate" | "batchInputVersionRef">;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    getCanvasCenter: () => Position;
    handleMissingModelConfig: () => void;
    isAiConfigReady: (...args: unknown[]) => boolean;
};

export function useCanvasQuickGeneration({ projectId, projectLoaded, nodesRef, connectionsRef, flushPendingHistoryRef, runtime, batchEdit, setDialogNodeId, getCanvasCenter, handleMissingModelConfig, isAiConfigReady }: CanvasQuickGenerationOptions) {
    const { message, modal } = App.useApp();
    const [searchParams] = useSearchParams();
    const effectiveConfig = useEffectiveConfig("canvas");
    const estimateUsage = useBusinessConfigStore(state => state.estimate);
    const addAsset = useAssetStore(state => state.addAsset);
    const setNodes = useCanvasGraphSetter("nodes");
    const setConnections = useCanvasGraphSetter("connections");
    const setSelectedNodeIds = useCanvasGraphSetter("selectedNodeIds");
    const setSelectedConnectionId = useCanvasGraphSetter("selectedConnectionId");
    const { createOptions, startGenerationRequest, finishGenerationRequest, setRunningNodeId, waitForWriteAccess, isObservationCurrent } = runtime;
    const { applyBatchEditTemplate, batchInputVersionRef } = batchEdit;
    const NODE_STATUS_LOADING = "loading" as const;
    const NODE_STATUS_ERROR = "error" as const;
    const quickGenerateOpen = useCanvasPanelStore(state => state.creationOpen);
    const setQuickGenerateOpen = useCanvasPanelStore(state => state.setCreationOpen);
    const referenceOwner = useUserStore(state => `${state.status}:${state.user?.id || ""}`);
    const draftScope = `${projectId}:${referenceOwner}`;
    const currentDraftScopeRef = useRef(draftScope);
    currentDraftScopeRef.current = draftScope;
    const nodeDraftBindingRef = useRef<{ nodeId: string; scope: string } | null>(null);
    const nodeInputSnapshotRef = useRef<ReturnType<typeof canvasGenerationEditorState> | null>(null);
    const quickInputVersionRef = useRef(0);
    const pendingNodePromptRef = useRef<{ nodeId: string; scope: string; prompt: string; timer: ReturnType<typeof setTimeout> } | null>(null);
    const [quickGenerateNodeId, setQuickGenerateNodeId] = useState<string | null>(null);
    const patchNodeDraft = useCallback((patch: Partial<CanvasNodeMetadata>, binding = nodeDraftBindingRef.current) => {
        quickInputVersionRef.current += 1;
        if (!binding || binding.scope !== currentDraftScopeRef.current) return;
        const account = useUserStore.getState();
        if (binding.scope !== `${projectId}:${account.status}:${account.user?.id || ""}`) return;
        setNodes(current => {
            let changed = false;
            const next = current.map(node => {
                if (node.id !== binding.nodeId || !Object.entries(patch).some(([key, value]) => node.metadata?.[key as keyof CanvasNodeMetadata] !== value)) return node;
                changed = true;
                return { ...node, metadata: { ...node.metadata, ...patch } };
            });
            if (changed) {
                nodesRef.current = next;
                if (nodeInputSnapshotRef.current && binding.nodeId === nodeDraftBindingRef.current?.nodeId) {
                    const input = canvasGenerationEditorState(next.find(node => node.id === binding.nodeId)!, next, connectionsRef?.current || [], effectiveConfig);
                    // Consume only our own writes. An independent node-panel edit
                    // may still be awaiting synchronization in the same render.
                    for (const [field, key] of [["prompt", "draftPrompt"], ["model", "draftModel"], ["size", "size"], ["quality", "quality"], ["count", "count"], ["imageOptions", "imageOptions"], ["references", "draftImageReferences"]] as const) {
                        if (Object.hasOwn(patch, key)) nodeInputSnapshotRef.current = { ...nodeInputSnapshotRef.current, [field]: input[field] };
                    }
                }
            }
            return changed ? next : current;
        });
    }, [connectionsRef, effectiveConfig, nodesRef, projectId, setNodes]);
    const flushQuickNodeDraft = useCallback(() => {
        const pending = pendingNodePromptRef.current;
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingNodePromptRef.current = null;
        patchNodeDraft({ draftPrompt: pending.prompt }, pending);
    }, [patchNodeDraft]);
    const quickGeneratePromptRef = useRef("");
    const [quickGeneratePromptRevision, setQuickGeneratePromptRevision] = useState(0);
    const setQuickGeneratePrompt = useCallback((value: string) => {
        quickInputVersionRef.current += 1;
        quickGeneratePromptRef.current = value;
        setQuickGeneratePromptRevision((revision) => revision + 1);
    }, []);
    const [quickGeneratePosition, setQuickGeneratePosition] = useState<Position | null>(null);
    const [quickGenerateModel, setQuickGenerateModelState] = useState(effectiveConfig.imageModel || effectiveConfig.model);
    const [quickGenerateSize, setQuickGenerateSizeState] = useState(effectiveConfig.size || defaultConfig.size);
    const [quickGenerateQuality, setQuickGenerateQualityState] = useState(effectiveConfig.quality || defaultConfig.quality);
    const [quickGenerateCount, setQuickGenerateCountState] = useState(1);
    const [quickGenerateImageOptions, setQuickGenerateImageOptionsState] = useState(effectiveConfig.imageOptions || "");
    const [quickGenerateReferences, setQuickGenerateReferencesState] = useState<CanvasSelectionReference[]>([]);
    const quickReferencesRef = useRef(quickGenerateReferences);
    const setQuickGenerateModel = useCallback((value: string) => { setQuickGenerateModelState(value); patchNodeDraft({ draftModel: value }); }, [patchNodeDraft]);
    const setQuickGenerateSize = useCallback((value: string) => { setQuickGenerateSizeState(value); patchNodeDraft({ size: value }); }, [patchNodeDraft]);
    const setQuickGenerateQuality = useCallback((value: string) => { setQuickGenerateQualityState(value); patchNodeDraft({ quality: value }); }, [patchNodeDraft]);
    const setQuickGenerateCount = useCallback((value: number) => { setQuickGenerateCountState(value); patchNodeDraft({ count: value }); }, [patchNodeDraft]);
    const setQuickGenerateImageOptions = useCallback((value: string) => { setQuickGenerateImageOptionsState(value); patchNodeDraft({ imageOptions: value }); }, [patchNodeDraft]);
    // Normalization only adapts the live form. Loading a historical node must not
    // fill missing metadata or rewrite its saved inputs. Reject effects from an
    // earlier binding, including A -> B -> A switches before effects finish.
    const normalizationBinding = nodeDraftBindingRef.current;
    const normalizeQuickGenerateSettings = useCallback((settings: Partial<CanvasQuickGenerateSettings>) => {
        if (normalizationBinding !== nodeDraftBindingRef.current || draftScope !== currentDraftScopeRef.current) return;
        const account = useUserStore.getState();
        if (draftScope !== `${projectId}:${account.status}:${account.user?.id || ""}`) return;
        if (settings.model !== undefined) setQuickGenerateModelState(settings.model);
        if (settings.size !== undefined) setQuickGenerateSizeState(settings.size);
        if (settings.quality !== undefined) setQuickGenerateQualityState(settings.quality);
        if (settings.count !== undefined) setQuickGenerateCountState(settings.count);
        if (settings.imageOptions !== undefined) setQuickGenerateImageOptionsState(settings.imageOptions);
    }, [draftScope, normalizationBinding, projectId]);
    const setQuickGenerateReferences = useCallback((update: SetStateAction<CanvasSelectionReference[]>) => {
        const next = typeof update === "function" ? update(quickReferencesRef.current) : update;
        if (next === quickReferencesRef.current) return;
        quickReferencesRef.current = next;
        setQuickGenerateReferencesState(next);
        patchNodeDraft({ draftImageReferences: storeCanvasEditorReferences(next) });
    }, [patchNodeDraft]);
    const onQuickPromptChange = useCallback((prompt: string) => {
        quickInputVersionRef.current += 1;
        quickGeneratePromptRef.current = prompt;
        const binding = nodeDraftBindingRef.current;
        const pending = pendingNodePromptRef.current;
        if (pending) clearTimeout(pending.timer);
        pendingNodePromptRef.current = binding ? { ...binding, prompt, timer: setTimeout(flushQuickNodeDraft, 180) } : null;
    }, [flushQuickNodeDraft]);
    const loadQuickGenerationNode = useCallback((node: CanvasNodeData | null) => {
        // Commit the old node before rebinding; rapid selection must never move a draft to its neighbor.
        const pending = pendingNodePromptRef.current;
        flushQuickNodeDraft();
        referenceRead.current = null;
        setQuickReferencesLoading(false);
        if (node || nodeDraftBindingRef.current) quickInputVersionRef.current += 1;
        nodeDraftBindingRef.current = node ? { nodeId: node.id, scope: currentDraftScopeRef.current } : null;
        nodeInputSnapshotRef.current = null;
        setQuickGenerateNodeId(node?.id || null);
        if (!node) return;
        const state = canvasGenerationEditorState(node, nodesRef.current, connectionsRef?.current || [], effectiveConfig);
        nodeInputSnapshotRef.current = state;
        setQuickGeneratePrompt(pending?.nodeId === node.id && pending.scope === currentDraftScopeRef.current ? pending.prompt : state.prompt);
        setQuickGenerateModelState(state.model);
        setQuickGenerateSizeState(state.size);
        setQuickGenerateQualityState(state.quality);
        setQuickGenerateCountState(state.count);
        setQuickGenerateImageOptionsState(state.imageOptions);
        quickReferencesRef.current = state.references;
        setQuickGenerateReferencesState(state.references);
    }, [connectionsRef, effectiveConfig, flushQuickNodeDraft, nodesRef, setQuickGeneratePrompt]);
    const syncQuickGenerationNode = useCallback((node: CanvasNodeData) => {
        const binding = nodeDraftBindingRef.current;
        const previous = nodeInputSnapshotRef.current;
        const account = useUserStore.getState();
        if (!previous || binding?.nodeId !== node.id || binding.scope !== currentDraftScopeRef.current
            || binding.scope !== `${projectId}:${account.status}:${account.user?.id || ""}`) return;
        const next = canvasGenerationEditorState(node, nodesRef.current, connectionsRef?.current || [], effectiveConfig);
        const referencesChanged = previous.references.length !== next.references.length || previous.references.some((reference, index) => {
            const other = next.references[index];
            return !other || reference.id !== other.id || reference.canvasNodeId !== other.canvasNodeId || reference.storageKey !== other.storageKey
                || (reference.dataUrl || reference.url) !== (other.dataUrl || other.url) || reference.name !== other.name || reference.type !== other.type
                || reference.originalFileName !== other.originalFileName || reference.imageName !== other.imageName || reference.imageVersion !== other.imageVersion;
        });
        nodeInputSnapshotRef.current = next;
        if (next.prompt !== previous.prompt || next.model !== previous.model || next.size !== previous.size || next.quality !== previous.quality
            || next.count !== previous.count || next.imageOptions !== previous.imageOptions || referencesChanged) quickInputVersionRef.current += 1;
        // Only changed persisted inputs refresh the form: node movement, progress
        // and normalization must not reset an in-progress textarea or its settings.
        if (next.prompt !== previous.prompt && !pendingNodePromptRef.current) setQuickGeneratePrompt(next.prompt);
        if (next.model !== previous.model) setQuickGenerateModelState(next.model);
        if (next.size !== previous.size) setQuickGenerateSizeState(next.size);
        if (next.quality !== previous.quality) setQuickGenerateQualityState(next.quality);
        if (next.count !== previous.count) setQuickGenerateCountState(next.count);
        if (next.imageOptions !== previous.imageOptions) setQuickGenerateImageOptionsState(next.imageOptions);
        if (referencesChanged) { quickReferencesRef.current = next.references; setQuickGenerateReferencesState(next.references); }
    }, [connectionsRef, effectiveConfig, nodesRef, projectId, setQuickGeneratePrompt]);
    useEffect(() => () => flushQuickNodeDraft(), [flushQuickNodeDraft]);
    useLayoutEffect(() => {
        nodeDraftBindingRef.current = null;
        nodeInputSnapshotRef.current = null;
        quickInputVersionRef.current += 1;
        if (pendingNodePromptRef.current) clearTimeout(pendingNodePromptRef.current.timer);
        pendingNodePromptRef.current = null;
        setQuickGenerateNodeId(null);
    }, [draftScope]);
    const [quickGenerateRunning, setQuickGenerateRunning] = useState(false);
    const [quickReferencesLoading, setQuickReferencesLoading] = useState(false);
    const referenceScope = `${draftScope}:${quickGenerateNodeId || "creation"}`;
    const referenceRead = useRef<symbol | null>(null);
    const referenceContext = useRef({ scope: referenceScope, running: quickGenerateRunning, model: quickGenerateModel, references: quickGenerateReferences });
    useLayoutEffect(() => { referenceContext.current = { scope: referenceScope, running: quickGenerateRunning, model: quickGenerateModel, references: quickGenerateReferences }; });
    useLayoutEffect(() => {
        referenceRead.current = null;
        setQuickReferencesLoading(false);
        return () => { referenceRead.current = null; };
    }, [referenceScope]);
    const quickSubmissionRef = useRef<symbol | null>(null);
    const quickOptimizedDraft = useRef<{ prompt: string; input: import("../../../../shared/prompt-contracts").PromptInputData; references: ReferenceImage[]; model: string; scope: string; binding: typeof normalizationBinding } | undefined>(undefined);
    const onQuickOptimizedPrompt = useCallback((prompt: string, input: import("../../../../shared/prompt-contracts").PromptInputData, references: ReferenceImage[]) => {
        const account = useUserStore.getState();
        if (normalizationBinding !== nodeDraftBindingRef.current || draftScope !== currentDraftScopeRef.current
            || draftScope !== `${projectId}:${account.status}:${account.user?.id || ""}`) return;
        quickOptimizedDraft.current = { prompt, input: structuredClone(input), references: structuredClone(references),
            model: quickGenerateModel || effectiveConfig.imageModel || effectiveConfig.model, scope: referenceScope, binding: normalizationBinding };
    }, [draftScope, effectiveConfig.imageModel, effectiveConfig.model, normalizationBinding, projectId, quickGenerateModel, referenceScope]);
    const loadedReuseTokenRef = useRef(new Set<string>());
    const quickGenerateRef = useRef<() => Promise<void>>(async () => undefined);

    useEffect(() => {
        setQuickGenerateModelState((current) => current || effectiveConfig.imageModel || effectiveConfig.model);
        setQuickGenerateSizeState((current) => current || effectiveConfig.size || defaultConfig.size);
    }, [effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size]);

    const quickGenerateEstimate = useMemo(
        () => estimateUsage(canvasImageUsageInput(quickGenerateModel || effectiveConfig.imageModel || effectiveConfig.model, quickGenerateReferences.length)),
        [effectiveConfig.imageModel, effectiveConfig.model, estimateUsage, quickGenerateModel, quickGenerateReferences.length],
    );

    const addQuickReferenceFiles = useCallback(
        async (input: File[]) => {
            if (quickGenerateRunning || referenceRead.current) return;
            const token = Symbol();
            referenceRead.current = token;
            setQuickReferencesLoading(true);
            const current = () => {
                const account = useUserStore.getState();
                return referenceRead.current === token && referenceContext.current.scope === referenceScope && !referenceContext.current.running
                    && `${account.status}:${account.user?.id || ""}` === referenceOwner;
            };
            try {
                const { uploadCanvasQuickReferences } = await import("./canvas-quick-reference-upload");
                await uploadCanvasQuickReferences(input, { model: quickGenerateModel, references: quickGenerateReferences, current,
                    latest: () => referenceContext.current, append: setQuickGenerateReferences, message });
            } catch (error) {
                if (current()) message.error(displayNotice(error instanceof Error ? error.message : uiText("参考图上传失败")));
            } finally {
                if (referenceRead.current === token) { referenceRead.current = null; setQuickReferencesLoading(false); }
            }
        },
        [message, quickGenerateModel, quickGenerateReferences, quickGenerateRunning, referenceOwner, referenceScope],
    );
    const handleQuickReferenceInputChange = useCallback((event: ReactChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files || []);
        event.target.value = "";
        void addQuickReferenceFiles(files);
    }, [addQuickReferenceFiles]);

    const runQuickCanvasGeneration = useCallback(async (dock?:CanvasDockInput, action?: NanoBananaQuickAction) => {
        if (quickSubmissionRef.current || referenceRead.current) return;
        if (!isObservationCurrent()) return;
        const account = useUserStore.getState();
        if (normalizationBinding !== nodeDraftBindingRef.current || draftScope !== currentDraftScopeRef.current
            || draftScope !== `${projectId}:${account.status}:${account.user?.id || ""}`) return;
        flushQuickNodeDraft();
        const user = account.user;
        const sourceNode = dock ? dock.source : nodeDraftBindingRef.current?.scope === currentDraftScopeRef.current ? nodesRef.current.find(node => node.id === nodeDraftBindingRef.current?.nodeId) : undefined;
        if(dock&&sourceNode&&!nodesRef.current.includes(sourceNode)){message.warning(uiText("所选图片已变化，请重新选择。"));return;}
        if (!dock && sourceNode && sourceNode.metadata?.draftImageReferences === undefined && hasIncompleteCanvasGenerationReferences(sourceNode)) {
            message.warning(uiText("旧版记录参考信息不完整，请先恢复历史输入或明确设置新的参考图"));
            return;
        }
        const references = structuredClone(dock?.references??quickGenerateReferences);
        const selectedModel = dock?.model || quickGenerateModel || effectiveConfig.imageModel || effectiveConfig.model;
        const toolKey = canvasToolKey("image", references.length > 0, imageModelProfile(selectedModel).kind);
        const model = currentToolConfig({ ...effectiveConfig, model: selectedModel }, toolKey).model;
        const modelId = modelOptionName(model);
        const profile = imageModelProfile(model);
        if(dock&&model!==dock.model){message.warning(uiText("模型配置已变化，请核对后再生成。"));return;}
        const inputPrompt = profile.requiresPrompt ? (dock?.prompt ?? quickGeneratePromptRef.current).trim() : "";
        const nanoAction = profile.kind === "resolution-8k" ? action : undefined;
        if (action && !nanoAction) {
            message.warning(uiText("模型配置已变化，请核对后再生成。"));
            return;
        }
        if (nanoAction?.mode === "parts" && references.length !== 1) {
            message.warning(uiText("提取图片部件需要且只接受一张参考图"));
            return;
        }
        const prompt = nanoAction?.mode === "parts" ? [NANO_BANANA_PARTS_PROMPT, inputPrompt].filter(Boolean).join("\n\n") : inputPrompt;
        const count = dock || nanoAction ? 1 : getGenerationCount(String(quickGenerateCount));
        const settings = normalizeImageModelSettings({ size: dock?.size??quickGenerateSize, quality: dock?.quality??quickGenerateQuality, count: String(count) }, profile);
        // Select the compilation before any async preparation. Later edits or
        // optimization results belong to the next run, never this batch.
        const optimized = dock || nanoAction ? undefined : quickOptimizedDraft.current;
        const sameReferences = optimized?.references.length === references.length && optimized.references.every((image, index) => {
            const reference = references[index];
            return reference && image.id === reference.id && image.role === reference.role && image.dataUrl === reference.dataUrl && image.url === reference.url
                && image.storageKey === reference.storageKey && image.sourceAssetId === reference.sourceAssetId;
        });
        const promptInput = optimized?.prompt === prompt && optimized.model === model && optimized.scope === referenceScope
            && optimized.binding === normalizationBinding && sameReferences ? structuredClone(optimized.input) : undefined;
        const operationType = references.length && profile.kind !== "midjourney-blend" ? "inpaint" : "image_generation";
        const toolMode = operationType === "inpaint" ? "image-edit" : "image-generation";
        const generationConfig: AiConfig = {
            ...effectiveConfig,
            systemPrompt: sourceNode?.metadata?.systemPrompt ?? sourceNode?.metadata?.generationRecord?.parameters.systemPrompt ?? effectiveConfig.systemPrompt,
            model,
            imageModel: model,
            ...settings,
            ...(nanoAction?.mode === "parts" ? { size: "1:1", quality: "1k" } : {}),
            imageOptions: dock?.imageOptions??quickGenerateImageOptions,
            count: "1",
            canvasImageCount: "1",
        };
        if (nanoAction?.mode === "variants" && settings.quality === "8k") {
            message.warning(uiText("8K 每次生成 1 张。多版出图可选 1K、2K 或 4K。"));
            return;
        }
        const quantity = nanoAction?.mode === "variants" ? nanoAction.count : nanoAction?.mode === "parts" ? 3 : count;
        const usage = estimateUsage({ operationType, toolKey, modelId, quantity });

        if (!prompt && profile.requiresPrompt) {
            message.error(uiText("请输入生图提示词"));
            return;
        }
        const referenceValidation = validateImageReferences(modelId, references, profile);
        if (!referenceValidation.valid) {
            message.error(displayNotice(referenceValidation.message));
            return;
        }
        if (!isAiConfigReady(generationConfig, model)) {
            handleMissingModelConfig();
            return;
        }
        if (!user || user.status !== "active") {
            message.error(uiText("当前设计师账号不可用"));
            return;
        }
        if (deploymentFeatures.creditsEnabled && usage.configured && user.creditBalance < usage.credits) {
            message.error(uiText("当前账号暂时无法提交生成任务，请联系管理员。"));
            return;
        }

        const origin = getCanvasCenter();
        const imageSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
        const nodeSize = nodeSizeFromRatio(generationConfig.size, imageSpec.width, imageSpec.height) || imageSpec;
        const gap = 36;
        const columns = Math.min(2, count);
        const rows = Math.ceil(count / columns);
        const sourceNodes = sourceNode ? [sourceNode] : references.flatMap((reference) => reference.canvasNodeId ? nodesRef.current.filter((node) => node.id === reference.canvasNodeId) : []);
        const { x: startX, y: startY } = placeCanvasImageOutputs(nodesRef.current, sourceNodes, {
            width: columns * nodeSize.width + (columns - 1) * gap,
            height: rows * nodeSize.height + (rows - 1) * gap,
        }, origin, gap, dock?null:quickGeneratePosition);
        const targetIds = Array.from({ length: count }, () => `quick-image-${nanoid()}`);
        const runId = nanoid();
        const generationType: CanvasImageGenerationType = operationType === "inpaint" ? "edit" : "generation";
        const placeholders: CanvasNodeData[] = targetIds.map((id, index) => ({
            id,
            type: CanvasNodeType.Image,
            title: nanoAction?.mode === "parts" ? "图片部件" : prompt.slice(0, 32) || "画布生图",
            position: {
                x: startX + (index % columns) * (nodeSize.width + gap),
                y: startY + Math.floor(index / columns) * (nodeSize.height + gap),
            },
            width: nodeSize.width,
            height: nodeSize.height,
            metadata: {
                prompt,
                status: NODE_STATUS_LOADING,
                ...buildImageGenerationMetadata(generationType, generationConfig, 1, references),
                generationRecord: createCanvasGenerationRecord({ id: `${runId}:${index}`, sourceNodeId: sourceNode?.id || sourceNodes[0]?.id || "", prompt, inputPrompt: prompt, references, nodes: nodesRef.current, config: generationConfig, generationType, promptInput }),
                ...(sourceNode ? { generationOrigin: { sourceNodeId: sourceNode.id, runId, mode: "image" as const } } : {}),
            },
        }));
        const controller = new AbortController();
        const sourceUrls = references.map((reference) => reference.url || reference.dataUrl).filter(Boolean);
        let successCount = 0;
        let failureCount = 0;

        const submission = Symbol();
        quickSubmissionRef.current = submission;
        const awaitingSubmission = new Set(targetIds);
        const finishSubmission = (targetId: string) => {
            awaitingSubmission.delete(targetId);
            if (!awaitingSubmission.size && quickSubmissionRef.current === submission) {
                quickSubmissionRef.current = null;
                setQuickGenerateRunning(false);
            }
        };
        setQuickGenerateRunning(true);
        flushPendingHistoryRef?.current?.();
        setNodes((current) => [...current, ...placeholders]);
        if (sourceNode) setConnections(current => [...current, ...targetIds.map(targetId => ({ id: `conn-${nanoid()}`, kind: "generation-output" as const, fromNodeId: sourceNode.id, toNodeId: targetId }))]);
        setQuickGeneratePosition(null);
        if (!sourceNodes.length) setSelectedNodeIds(new Set(targetIds));
        setSelectedConnectionId(null);
        setDialogNodeId(null);
        setRunningNodeId(targetIds[0]);
        targetIds.forEach((targetId) => startGenerationRequest(targetId, targetId, targetIds[0], controller));

        await Promise.all(
            targetIds.map(async (targetId, index) => {
                try {
                    const options = await createOptions(targetId, controller, () => finishSubmission(targetId), toolKey, nanoAction);
                    const { metadata, uploaded, additionalUploads } = await options.generate(generationConfig, prompt, references, undefined, operationType === "inpaint", promptInput);
                    if (!await waitForWriteAccess()) return;
                    const resultSize = fitNodeSize(uploaded.width, uploaded.height, nodeSize.width, nodeSize.height);
                    if (!nanoAction) setNodes((current) =>
                        current.map((node) =>
                            node.id === targetId
                                ? {
                                      ...node,
                                      position: !dock && quickGeneratePosition ? node.position : {
                                          x: node.position.x + node.width / 2 - resultSize.width / 2,
                                          y: node.position.y + node.height / 2 - resultSize.height / 2,
                                      },
                                      width: resultSize.width,
                                      height: resultSize.height,
                                      metadata: {
                                          ...node.metadata,
                                          ...metadata,
                                          prompt: metadata.prompt ?? prompt,
                                      },
                                  }
                                : node,
                        ),
                    );
                    for (const [outputIndex, output] of [uploaded, ...(additionalUploads ?? [])].entries()) addAsset({
                        kind: "image",
                        title: nanoAction?.mode === "parts" ? `图片部件 ${outputIndex + 1}` : count > 1 || nanoAction ? `${inputPrompt.slice(0, 24) || "画布生图"} ${nanoAction ? outputIndex + 1 : index + 1}` : inputPrompt.slice(0, 28) || "画布生图",
                        coverUrl: output.url,
                        tags: ["无线画布", references.length ? "参考图编辑" : "画布生图"],
                        source: "无线画布-画布生图",
                        data: { dataUrl: output.url, storageKey: output.storageKey, width: output.width, height: output.height, bytes: output.bytes, mimeType: output.mimeType },
                        metadata: {
                            source: "canvas",
                            module: "画布生图",
                            ...canvasImageReferenceIdentity(references[0]),
                            prompt,
                            model,
                            modelId,
                            projectId,
                            nodeId: outputIndex ? `${targetId}-result-${outputIndex + 1}` : targetId,
                            size: generationConfig.size,
                            referenceUrls: sourceUrls,
                            toolMode,
                            recreatePath: `/image${references.length ? "?tool=image-edit&" : "?"}prompt=${encodeURIComponent(prompt)}&model=${encodeURIComponent(model)}`,
                        },
                    });
                    successCount += 1 + (additionalUploads?.length ?? 0);
                } catch (error) {
                    const reason = error instanceof Error ? error.message : "画布生图失败";
                    if (await waitForWriteAccess() && !isGenerationCanceled(error)) {
                        failureCount += 1;
                        setNodes((current) => current.map((node) => (node.id === targetId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails: reason } } : node)));
                    }
                } finally {
                    finishSubmission(targetId);
                    finishGenerationRequest(targetId, controller);
                }
            }),
        );

        if (!await waitForWriteAccess()) return;
        setRunningNodeId((current) => current === targetIds[0] ? null : current);
        if (failureCount) {
            message.warning(displayNotice(uiText("画布生图完成，成功 {value1} 张，失败 {value2} 张", { value1: successCount, value2: failureCount })));
        } else {
            message.success(displayNotice(uiText("画布生图完成：{value1} 张", { value1: successCount })));
        }
    }, [
        addAsset,
        createOptions,
        draftScope,
        effectiveConfig,
        estimateUsage,
        finishGenerationRequest,
        flushPendingHistoryRef,
        flushQuickNodeDraft,
        getCanvasCenter,
        handleMissingModelConfig,
        isAiConfigReady,
        message,
        normalizationBinding,
        projectId,
        quickGenerateCount,
        quickGenerateImageOptions,
        quickGenerateModel,
        quickGeneratePosition,
        quickGenerateReferences,
        quickGenerateSize,
        quickGenerateQuality,
        referenceScope,
        startGenerationRequest,
        waitForWriteAccess,
        isObservationCurrent,
    ]);
    quickGenerateRef.current = runQuickCanvasGeneration;

    useEffect(() => {
        const token = searchParams.get("reuseToken");
        if (!projectLoaded || !token || loadedReuseTokenRef.current.has(token)) return;
        loadedReuseTokenRef.current.add(token);
        let active = true;
        let consumed = false;
        const ownerCurrent = () => {
            const account = useUserStore.getState();
            return active && isObservationCurrent() && draftScope === currentDraftScopeRef.current
                && draftScope === `${projectId}:${account.status}:${account.user?.id || ""}`;
        };
        const captureInput = () => {
            const version = quickInputVersionRef.current, binding = nodeDraftBindingRef.current, batchVersion = batchInputVersionRef.current;
            return () => ownerCurrent() && quickInputVersionRef.current === version && nodeDraftBindingRef.current === binding && batchInputVersionRef.current === batchVersion;
        };
        const inputCurrent = captureInput();
        void import("./canvas-quick-template-reuse").then(({ fillCanvasQuickTemplate }) => fillCanvasQuickTemplate({
            token, batch: searchParams.get("promptTool") === "batch-edit", fallbackModel: effectiveConfig.imageModel || effectiveConfig.model,
            current: ownerCurrent, inputCurrent, captureInput, consume: () => { consumed = true; }, message, modal,
            generate: () => quickGenerateRef.current(),
            apply: (prompt, settings, references, batch) => {
                if (batch) {
                    applyBatchEditTemplate(prompt, { ...settings, imageModel: settings.model });
                } else {
                    loadQuickGenerationNode(null);
                    setQuickGeneratePrompt(prompt);
                    setQuickGenerateModel(settings.model);
                    setQuickGenerateSize(settings.size);
                    setQuickGenerateQuality(settings.quality);
                    setQuickGenerateImageOptions(settings.imageOptions);
                    setQuickGenerateCount(Math.min(4, Number(settings.count)));
                    setQuickGenerateReferences(references);
                    setQuickGenerateOpen(true);
                }
            },
        }))
            .catch((error) => {
                if (!ownerCurrent()) return;
                loadedReuseTokenRef.current.delete(token);
                message.error(displayNotice(error instanceof Error ? error.message : uiText("模板复用失败")));
            });
        return () => { active = false; if (!consumed) loadedReuseTokenRef.current.delete(token); };
    }, [message, modal, projectLoaded, searchParams]);

    return {
        quickGenerateOpen, setQuickGenerateOpen, quickGeneratePromptRef, quickGeneratePromptRevision,
        quickGenerateNodeId, loadQuickGenerationNode, syncQuickGenerationNode, onQuickPromptChange, flushQuickNodeDraft,
        setQuickGeneratePrompt, quickGeneratePosition, setQuickGeneratePosition, quickGenerateModel,
        setQuickGenerateModel, quickGenerateSize, setQuickGenerateSize, quickGenerateQuality,
        setQuickGenerateQuality, quickGenerateCount, setQuickGenerateCount, quickGenerateImageOptions,
        setQuickGenerateImageOptions, quickGenerateReferences, setQuickGenerateReferences, quickGenerateRunning,
        normalizeQuickGenerateSettings,
        setQuickGenerateRunning, quickGenerateEstimate, onQuickOptimizedPrompt, handleQuickReferenceInputChange, addQuickReferenceFiles, quickReferencesLoading,
        runQuickCanvasGeneration,
    };
}
