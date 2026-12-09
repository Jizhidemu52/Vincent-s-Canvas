import type { Dispatch, RefObject, SetStateAction } from "react";
import { flushSync } from "react-dom";
import { observeCanvasImageTask, type CanvasImageTaskBinding } from "@/lib/canvas/canvas-image-task-recovery";
import { placeCanvasImageOutputs } from "@/lib/canvas/canvas-image-output-placement";
import type { NanoBananaQuickAction } from "../../../../shared/nano-banana-image-options";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { getQueuedTask, getQueuedTaskByRequestId, recoverQueuedTask, QueuedTaskFailedError, imageTaskPrompts } from "@/services/api/generation-tasks";
import { restoreCanvasMaskResult } from "@/lib/canvas/canvas-mask-adaptation";
import { requestEdit, requestGeneration } from "@/services/api/image";
import { uploadImage } from "@/services/image-storage";
import { confirmCanvasBeforeImageSubmission, flushCanvasPersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import type { ToolKey } from "../../../../shared/feature-catalog";
import { imageModelProfile } from "@/lib/image-model-settings";
import { compiledCanvasGenerationRecord } from "@/lib/canvas/canvas-generation-record";
import { shouldCancelCanvasGeneration } from "@/lib/canvas/canvas-project-async-lifecycle";
import { imageResultProcessingFailureMessage, isImageResultProcessingFailure } from "@/lib/generation-feedback";
import {serverMediaId} from "@/services/canvas-media-links";

export type CanvasImageTaskScope = { projectId: string; mounted: boolean; recoveries: Map<string, AbortController>; waitForWriteAccess?: () => Promise<boolean>; isObservationCurrent?: () => boolean };
type RecoveryOutput = { nodeId: string; status: "success" | "failed"; url?: string; storageKey?: string; error?: string };

type Context = {
    nodes: RefObject<CanvasNodeData[]>;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    saveQueue: RefObject<{ flush(): void } | null>;
    scope: CanvasImageTaskScope;
    ownerId: string | undefined;
    generating: RefObject<{ has(nodeId: string): boolean }>;
};

/** Loaded only when a generation is about to submit or an existing task needs observation. */
export default function createCanvasImageTaskRuntime({ nodes, setNodes, saveQueue, scope, ownerId, generating }: Context) {
    const flushPendingSave = () => saveQueue.current?.flush();
    const inScope = () => scope.mounted && (scope.isObservationCurrent?.() ?? true) && Boolean(ownerId) && useUserStore.getState().user?.id === ownerId;
    const waitForWriteAccess = async () => {
        if (!inScope() || (scope.waitForWriteAccess && !await scope.waitForWriteAccess()) || !inScope()) throw new DOMException("画布编辑权已变化", "AbortError");
    };
    const current = (nodeId: string, binding: CanvasImageTaskBinding, requireBinding = true) => {
        const node = nodes.current.find(item => item.id === nodeId);
        return inScope() && binding.ownerId === ownerId && binding.projectId === scope.projectId
            && Boolean(node) && (!requireBinding || node?.metadata?.imageTask?.requestId === binding.requestId);
    };
    const patch = async (nodeId: string, binding: CanvasImageTaskBinding, metadata: Partial<CanvasNodeMetadata>, requireBinding = true, extraResults: CanvasNodeMetadata[] = []) => {
        await waitForWriteAccess();
        if (!current(nodeId, binding, requireBinding)) throw new DOMException("画布或任务已变化", "AbortError");
        const addedIds = new Set<string>();
        flushSync(() => setNodes(previous => {
            const target = previous.find(node => node.id === nodeId);
            const updated = previous.map(node => {
                const primary = metadata.status === "success" && target?.metadata?.batchRootId === node.id
                    && node.metadata?.isBatchRoot && !node.metadata.imageTask && (!node.metadata.primaryImageId || node.metadata.primaryImageId === nodeId);
                if (node.id !== nodeId && !primary) return node;
                return {
                    ...node,
                    ...(!binding.tryoutSwap && metadata.status === "success" && metadata.naturalWidth && metadata.naturalHeight
                        ? fitNodeSize(metadata.naturalWidth, metadata.naturalHeight, node.width, node.height) : {}),
                    metadata: { ...node.metadata, ...metadata, ...(node.metadata?.generationRecord ? { generationRecord: compiledCanvasGenerationRecord(node.metadata.generationRecord, metadata.prompt, metadata.submittedPrompt) } : {}), ...(primary ? { primaryImageId: nodeId } : {}) },
                };
            });
            const anchor = updated.find(node => node.id === nodeId);
            if (anchor) for (const [index, extra] of extraResults.entries()) {
                const id = `${anchor.id}-result-${index + 2}`;
                if (updated.some(node => node.id === id)) continue;
                const size = fitNodeSize(extra.naturalWidth ?? anchor.width, extra.naturalHeight ?? anchor.height, target!.width, target!.height);
                const position = placeCanvasImageOutputs(updated, [anchor], size, anchor.position);
                const record = anchor.metadata?.generationRecord;
                updated.push({
                    ...anchor, ...size, id, position, title: `${anchor.title} · ${index + 2}`,
                    metadata: { ...anchor.metadata, ...extra, ...(record ? { generationRecord: { ...record, id: `${record.id}:${index + 2}` } } : {}) },
                });
                addedIds.add(id);
            }
            return updated;
        }));
        // Flush the editor before the store so an older debounce cannot overwrite the binding.
        flushPendingSave();
        useCanvasStore.getState().updateProject(binding.projectId, { nodes: nodes.current });
        try {
            await flushCanvasPersistence();
        } catch (error) {
            const node = nodes.current.find(item => item.id === nodeId);
            if ("imageTask" in metadata && metadata.imageTask === undefined && current(nodeId, binding, false)
                && !node?.metadata?.imageTask && node?.metadata?.sourceTaskId === metadata.sourceTaskId) {
                flushSync(() => setNodes(previous => previous.filter(item => !addedIds.has(item.id)).map(item => {
                    const rolledBackCover = node?.metadata?.batchRootId === item.id && item.metadata?.primaryImageId === nodeId
                        && item.metadata.sourceTaskId === metadata.sourceTaskId;
                    if (item.id !== nodeId && !rolledBackCover) return item;
                    return { ...item, metadata: {
                        ...item.metadata, ...(item.id === nodeId ? { imageTask: binding } : {}),
                        status: "error", errorDetails: "图片任务结果保存失败，已保留原任务，请重试查询。",
                    } };
                })));
                flushPendingSave();
                useCanvasStore.getState().updateProject(binding.projectId, { nodes: nodes.current });
            }
            throw error;
        }
        await waitForWriteAccess();
        if (!current(nodeId, binding, metadata.imageTask === undefined && "imageTask" in metadata ? false : true)) throw new DOMException("画布或任务已变化", "AbortError");
    };

    const storeResults = async (nodeId: string, binding: CanvasImageTaskBinding, urls: string[], metadata: Partial<CanvasNodeMetadata>) => {
        const outputs = [];
        for (const url of urls) {
            await waitForWriteAccess();
            if (!current(nodeId, binding)) throw new DOMException("画布或任务已变化", "AbortError");
            const uploaded = await uploadImage(url);
            outputs.push({
                uploaded,
                metadata: {
                    ...metadata, imageTask: undefined, status: "success" as const, errorDetails: undefined, optimizingPrompt: false,
                    content: uploaded.url, storageKey: uploaded.storageKey, naturalWidth: uploaded.width, naturalHeight: uploaded.height,
                    bytes: uploaded.bytes, mimeType: uploaded.mimeType,
                    ...(uploaded.originalFileName ? { originalFileName: uploaded.originalFileName, imageName: uploaded.originalFileName.replace(/\.[^.]+$/, ""), imageVersion: 1 } : {}),
                },
            });
        }
        const [first, ...extra] = outputs;
        if (!first) throw new Error("原图片任务已完成，但结果暂不可用；再次点击仅查询原任务。");
        await patch(nodeId, binding, first.metadata, true, extra.map(item => item.metadata));
        return outputs;
    };

    const runtime = {
        createOptions(nodeId: string, controller: AbortController, requestId: string, onSubmitted?: () => void, toolKey?: ToolKey, nanoBananaQuickAction?: NanoBananaQuickAction) {
            if (!ownerId) throw new Error("当前账号不可用");
            const binding: CanvasImageTaskBinding = { ownerId, projectId: scope.projectId, requestId: `${requestId}:0`, resultIndex: 0, ...(nanoBananaQuickAction ? { allResults: true as const } : {}) };
            let prepared = false;
            const assertCurrent = () => {
                controller.signal.throwIfAborted();
                if (!current(nodeId, binding, prepared)) throw new DOMException("画布或任务已变化", "AbortError");
            };
            assertCurrent();
            const options = {
                requestId,
                signal: controller.signal,
                cancelOnAbort: () => shouldCancelCanvasGeneration(controller.signal) && current(nodeId, binding, prepared),
                assertCurrent,
                async generate(config: Parameters<typeof requestGeneration>[0], prompt: string, references?: Parameters<typeof requestEdit>[2], mask?: Parameters<typeof requestEdit>[3], edit = Boolean(references?.length || mask), promptInput?: import("../../../../shared/prompt-contracts").PromptInputData, exactPrompt = false) {
                    await waitForWriteAccess();
                    assertCurrent();
                    if (!mask && imageModelProfile(config.model || config.imageModel).kind === "midjourney-blend") { edit = false; prompt = ""; }
                    config = { ...config, count: "1", canvasImageCount: "1" };
                    const requestOptions = { ...options, nanoBananaQuickAction, exactPrompt, promptInput: exactPrompt ? undefined : promptInput?.compilationId ? promptInput : promptInput ? { ...promptInput, userText: prompt, fields: { ...promptInput.fields, ...(promptInput.scene === "workflow-step" || Object.hasOwn(promptInput.fields || {}, "instruction") ? { instruction: prompt } : {}) }, hasMask: Boolean(mask) } : undefined, onOptimizing: () => { if (current(nodeId, binding, prepared)) setNodes(previous => previous.map(node => node.id === nodeId ? { ...node, metadata: { ...node.metadata, optimizingPrompt: true } } : node)); }, onCompiled: (finalPrompt: string, optimized: boolean, submittedPrompt?: string) => { if (current(nodeId, binding, prepared)) setNodes(previous => previous.map(node => node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt: finalPrompt, submittedPrompt, generationRecord: compiledCanvasGenerationRecord(node.metadata?.generationRecord, finalPrompt, submittedPrompt), optimized, optimizingPrompt: false } } : node)); }, tool: toolKey || (edit ? "canvas-edit" : "canvas-image") };
                    return options.receiveResult(edit
                        ? requestEdit(config, prompt, references || [], mask, requestOptions)
                        : requestGeneration(config, prompt, requestOptions, references));
                },
                async receiveResult<T extends { dataUrl: string; sourceTaskId?: string; prompt?: string; submittedPrompt?: string; optimized?: boolean; userInput?: import("../../../../shared/prompt-contracts").PromptInputData }>(request: Promise<T[]>) {
                    try {
                        const images = await request;
                        const image = images[0];
                        await waitForWriteAccess();
                        assertCurrent();
                        if (!image) throw new Error("接口没有返回图片");
                        if (binding.allResults) {
                            const results = await storeResults(nodeId, binding, images.map(item => item.dataUrl), {
                                sourceTaskId: image.sourceTaskId ?? nodes.current.find(node => node.id === nodeId)?.metadata?.imageTask?.taskId,
                                ...(image.prompt !== undefined ? { prompt: image.prompt, submittedPrompt: image.submittedPrompt, optimized: image.optimized, userInput: image.userInput } : {}),
                            });
                            return { image, ...results[0]!, additionalUploads: results.slice(1).map(item => item.uploaded) };
                        }
                        const target = nodes.current.find(node => node.id === nodeId)!;
                        const uploaded = await uploadImage(await restoreCanvasMaskResult(target, image.dataUrl));
                        await waitForWriteAccess();
                        assertCurrent();
                        const metadata: CanvasNodeMetadata = {
                            imageTask: undefined, errorDetails: undefined, sourceTaskId: image.sourceTaskId,
                            ...(image.prompt !== undefined ? { prompt: image.prompt, submittedPrompt: image.submittedPrompt, optimized: image.optimized, userInput: image.userInput } : {}), optimizingPrompt: false,
                            content: uploaded.url, storageKey: uploaded.storageKey, status: "success",
                            ...(nodes.current.find(node => node.id === nodeId)?.metadata?.generationRecord ? { generationRecord: compiledCanvasGenerationRecord(nodes.current.find(node => node.id === nodeId)?.metadata?.generationRecord, image.prompt, image.submittedPrompt) } : {}),
                            naturalWidth: uploaded.width, naturalHeight: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType,
                            ...(uploaded.originalFileName ? { originalFileName: uploaded.originalFileName, imageName: uploaded.originalFileName.replace(/\.[^.]+$/, ""), imageVersion: 1 } : {}),
                        };
                        return { image, uploaded, metadata, additionalUploads: undefined };
                    } catch (error) {
                        await waitForWriteAccess();
                        assertCurrent();
                        const failedTask = error instanceof QueuedTaskFailedError ? error.task : (error as { task?: { status?: string; id?: string } } | null)?.task;
                        if (failedTask?.status !== "cancelled" && failedTask?.status !== "success" && isImageResultProcessingFailure(error)) {
                            const existing = nodes.current.find(node => node.id === nodeId)?.metadata?.imageTask;
                            const taskId = existing?.taskId || failedTask?.id || (error as { taskId?: string } | null)?.taskId;
                            await patch(nodeId, binding, {
                                imageTask: { ...binding, ...existing, ...(taskId ? { taskId } : {}), postprocessFailed: true },
                                ...(taskId ? { sourceTaskId: taskId } : {}), status: "error", optimizingPrompt: false,
                                errorDetails: imageResultProcessingFailureMessage,
                            }, prepared);
                        } else if (error instanceof QueuedTaskFailedError || (error as { submissionRejected?: boolean })?.submissionRejected) {
                            setNodes(previous => previous.map(node => node.id === nodeId ? {
                                ...node, metadata: { ...node.metadata, imageTask: undefined, optimizingPrompt: false, ...(failedTask?.id ? { sourceTaskId: failedTask.id } : {}) },
                            } : node));
                        }
                        throw error;
                    }
                },
                onSubmissionStarted: async () => {
                    await waitForWriteAccess();
                    assertCurrent();
                    await runtime.prepare(nodeId, binding, controller.signal);
                    prepared = true;
                    assertCurrent();
                },
                onSubmitted: async (ids: string[]) => {
                    await waitForWriteAccess();
                    assertCurrent();
                    await runtime.submitted(nodeId, binding, ids);
                    onSubmitted?.();
                },
            };
            return options;
        },
        async recoverPending(nodeId?: string, signal?: AbortSignal): Promise<RecoveryOutput[] | null> {
            if (!inScope() || signal?.aborted) return [];
            await waitForWriteAccess();
            if (signal?.aborted) return [];
            const source = nodes.current.find(node => node.id === nodeId);
            if (nodeId && !source) return [];
            const pending = nodes.current.filter(node => node.type === CanvasNodeType.Image && node.metadata?.imageTask
                && (!nodeId || node.id === nodeId || (source?.metadata?.isBatchRoot && node.metadata.batchRootId === nodeId)));
            if (!pending.length) return null;
            // Keep blocked bindings in the returned result, so retry callers cannot fall through to a new POST.
            await Promise.all(pending.filter(node => !node.metadata!.imageTask!.postprocessFailed)
                .map(node => runtime.recoverImageTask(node.id, node.metadata!.imageTask!, Boolean(nodeId), signal)));
            return pending.map(node => {
                const restored = nodes.current.find(item => item.id === node.id);
                return restored?.metadata?.status === "success"
                    ? { nodeId: node.id, status: "success", url: restored.metadata.content, storageKey: restored.metadata.storageKey }
                    : { nodeId: node.id, status: "failed", error: restored?.metadata?.errorDetails || "原图片任务仍待查询" };
            });
        },
        async recoverImageTask(nodeId: string, binding: CanvasImageTaskBinding, explicit = false, signal?: AbortSignal) {
            const recoveries = scope.recoveries;
            if (signal?.aborted || binding.postprocessFailed || !current(nodeId, binding) || recoveries.has(nodeId) || generating.current.has(nodeId)) return;
            const controller = new AbortController();
            // Recovery only observes the existing attempt; abort never calls cancel.
            const abort = () => controller.abort(signal?.reason);
            signal?.addEventListener("abort", abort, { once: true });
            // No await precedes this shared lock, including after concurrent imports.
            recoveries.set(nodeId, controller);
            try {
                await runtime.recover(nodeId, binding, controller.signal, explicit);
            } finally {
                signal?.removeEventListener("abort", abort);
                if (recoveries.get(nodeId) === controller) recoveries.delete(nodeId);
            }
        },
        async prepare(nodeId: string, binding: CanvasImageTaskBinding, signal: AbortSignal) {
            const previous = nodes.current.find(node => node.id === nodeId)?.metadata;
            if (previous?.imageTask) throw new Error(previous.imageTask.postprocessFailed ? imageResultProcessingFailureMessage : "该图片已有原任务，请先恢复查询");
            const previousSourceTaskId = previous?.sourceTaskId;
            try {
                await patch(nodeId, binding, { imageTask: binding, sourceTaskId: undefined, status: "loading", errorDetails: undefined }, false);
                await confirmCanvasBeforeImageSubmission(binding.projectId, nodeId, binding.requestId);
                signal.throwIfAborted();
            } catch (error) {
                // This callback is awaited before POST: a failed first save is known not to have submitted.
                if (current(nodeId, binding)) {
                    flushSync(() => setNodes(previous => previous.map(node => node.id === nodeId ? {
                        ...node, metadata: { ...node.metadata, imageTask: undefined, sourceTaskId: previousSourceTaskId },
                    } : node)));
                    flushPendingSave();
                    useCanvasStore.getState().updateProject(binding.projectId, { nodes: nodes.current });
                }
                throw error;
            }
        },
        async submitted(nodeId: string, binding: CanvasImageTaskBinding, ids: string[]) {
            const taskId = ids[0];
            if (!taskId) throw new Error("服务器没有返回图片任务编号");
            await patch(nodeId, binding, { imageTask: { ...binding, taskId }, sourceTaskId: taskId });
        },
        async recover(nodeId: string, binding: CanvasImageTaskBinding, signal: AbortSignal, explicit = false) {
            const valid = () => current(nodeId, binding) && !signal.aborted;
            try {
                await patch(nodeId, binding, { status: binding.tryoutSwap?"success":"loading", errorDetails: undefined });
                const task = await observeCanvasImageTask(binding, {
                    signal, isCurrent: valid,
                    getTask: getQueuedTask, getByRequestId: getQueuedTaskByRequestId,
                    ...(explicit && !binding.tryoutSwap ? { recoverTask: recoverQueuedTask } : {}),
                    onTask: async task => {
                        if (nodes.current.find(node => node.id === nodeId)?.metadata?.imageTask?.taskId !== task.id) {
                            await patch(nodeId, binding, { imageTask: { ...binding, taskId: task.id }, ...(binding.tryoutSwap?{}:{sourceTaskId:task.id}) });
                        }
                    },
                });
                await waitForWriteAccess();
                if (!valid()) return;
                if (!task) throw new Error("未找到原图片任务，提交状态待核查；再次点击仅查询原任务，不会重新生成。");
                if (task.status !== "success") {
                    const postprocess = task.status !== "cancelled" && isImageResultProcessingFailure(task);
                    const terminal = task.status === "failed" || task.status === "cancelled";
                    await patch(nodeId, binding, {
                        status: binding.tryoutSwap?"success":"error", ...(binding.tryoutSwap?{}:{sourceTaskId:task.id}),
                        errorDetails: postprocess ? imageResultProcessingFailureMessage : task.failureReason || (terminal ? "原图片任务已失败或取消" : "原图片任务已暂停，提交状态待核查，请勿重复生成。"),
                        ...(postprocess ? { imageTask: { ...binding, taskId: task.id, postprocessFailed: true } } : terminal ? { imageTask: undefined } : {}),
                    });
                    return;
                }
                if (binding.allResults) {
                    await storeResults(nodeId, binding, task.resultUrls, {
                        sourceTaskId: task.id,
                        ...(task.prompt !== undefined ? imageTaskPrompts(task) : {}),
                        ...(task.optimized !== undefined ? { optimized: task.optimized } : {}),
                        ...(task.userInput !== undefined ? { userInput: task.userInput } : {}),
                    });
                    return;
                }
                const url = task.resultUrls[binding.resultIndex];
                if (!url) throw new Error("原图片任务已完成，但结果暂不可用；再次点击仅查询原任务。");
                const target = nodes.current.find(node => node.id === nodeId)!;
                const image = await uploadImage(await restoreCanvasMaskResult(target, url));
                await waitForWriteAccess();
                if (!valid()) return;
                // Refill the original node at its existing position, respecting the image ratio.
                await patch(nodeId, binding, {
                    imageTask: undefined, sourceTaskId: task.id, content: image.url, storageKey: image.storageKey,
                    ...(target.metadata?.tryout && target.metadata.tryout.kind!=="original"?{
                        serverAssetId:serverMediaId(url)||undefined,
                        tryout:{...target.metadata.tryout,...(binding.tryoutSwap?{tier:binding.tryoutSwap.tier,quickTaskId:binding.tryoutSwap.quickTaskId}:{})},
                    }:{}),
                    naturalWidth: image.width, naturalHeight: image.height, bytes: image.bytes, mimeType: image.mimeType,
                    status: "success", errorDetails: undefined, optimizingPrompt: false,
                    // Older task records omit these fields; missing metadata must not erase the saved request.
                    ...(task.prompt !== undefined ? imageTaskPrompts(task) : {}),
                    ...(task.optimized !== undefined ? { optimized: task.optimized } : {}),
                    ...(task.userInput !== undefined ? { userInput: task.userInput } : {}),
                });
            } catch (error) {
                if (valid() && !(error instanceof Error && error.name === "AbortError")) {
                    await patch(nodeId, binding, { status: binding.tryoutSwap?"success":"error", errorDetails: `${error instanceof Error ? error.message : "原图片任务查询失败"}（保留原任务，可重试查询）` }).catch(() => undefined);
                }
            }
        },
    };
    return runtime;
}
