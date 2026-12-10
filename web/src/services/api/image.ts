import { buildDirectImagePrompt } from "@/lib/image-reference-prompt";
import { imageModelProfile, imageModelSettingsError, imageOutputIsGif, imageReferenceSizeIsAutomatic, normalizeImageModelSettings } from "@/lib/image-model-settings";
import { validateImageReferences } from "@/lib/image-reference-policy";
import { readGenerationReferenceDataUrl, requestQueuedImageBatch, requestQueuedImages, uploadImageReference, type QueuedBatchItem } from "@/services/api/generation-tasks";
import { workspaceOwnerHeaders } from "@/services/api/workspace-owner";
import { modelOptionName, type AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import { dataUrlToFile } from "@/lib/image-utils";
import { useUserStore } from "@/stores/use-user-store";
import { createPromptCompilation, type PromptInputData } from "./prompt-compilations";
import { fingerprintImage, generationDraftInput } from "./generation-history";
import { imageAdvancedParameters, imageMarkupReference, readImageOptions } from "@/lib/image-advanced-settings";
import { resolveToolConfig } from "./tool-runtime";
import { createClientId } from "@/lib/client-id";
import { parseCreateImageArguments, parseStrictJson } from "@/lib/strict-json";
import { isQuickImageTool, quickImageAction, type QuickImageAction } from "@/lib/quick-image-tools";
import { imageAgentGenerationParameters, type ImageAgentGenerationOptions } from "@/lib/image-agent-generation-parameters";
import { ImageAgentPlanningError, isImageAgentPlanningIssue, IMAGE_AGENT_REPAIR_CODES } from "../../../../shared/image-agent-iteration";
import { imageAgentVisionError } from "../../../../shared/image-agent-capabilities";
import { nanoBananaQuickRequest, type NanoBananaQuickAction } from "../../../../shared/nano-banana-image-options";

export type AiTextMessage = {
    role: "system" | "user" | "assistant";
    content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
};

export type ResponseToolCall = {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
    thoughtSignature?: string;
};

export type ClaudeAssistantContent = Array<Record<string, unknown>>;
export type ResponseInputMessage = AiTextMessage | { type: "claude_assistant"; content: ClaudeAssistantContent } | { type: "responses_assistant"; output: Array<Record<string, unknown>> } | { type: "function_call"; call_id: string; name: string; arguments: string; thoughtSignature?: string } | { role: "tool"; tool_call_id: string; content: string };

export type ResponseFunctionTool = {
    type: "function";
    function: { name: string; description?: string; parameters: Record<string, unknown>; strict?: boolean };
};

export type ToolResponseResult = { content: string; toolCalls: ResponseToolCall[]; stopReason?: string; claudeAssistantContent?: ClaudeAssistantContent; responsesOutputItems?: Array<Record<string, unknown>> };

type ToolChoice = "auto" | "required" | { type: "function"; name: string };
type RequestOptions = ImageAgentGenerationOptions & { quickImageAction?: QuickImageAction; exactPrompt?: boolean; promptInput?: PromptInputData; onOriginalPrompt?: () => void; onOptimizing?: () => void; onCompiled?: (prompt: string, optimized: boolean, submittedPrompt?: string) => void; chatProfile?: "creative-chat" | "canvas-assistant"; profileContext?: Record<string, unknown>; requestId?: string; chatRequestId?: string; signal?: AbortSignal; operationType?: "image_generation" | "inpaint" | "upscale" | "batch_image"; tool?: string; referencePromptLanguage?: "zh" | "en"; webSearch?: boolean; onToolCallStart?: (name: string) => void; onChatWaiting?: (message: string) => void; onChatSubmissionStarted?: (requestId: string) => void; cancelOnAbort?: () => boolean; onSubmissionStarted?: () => void | Promise<void>; onSubmitted?: (taskIds: string[]) => void | Promise<void> };
type ResponseInputContent = { type: "input_text"; text: string } | { type: "input_image"; image_url: string };
type ResponseInputItem = { role: "system" | "user" | "assistant"; content: string | ResponseInputContent[] } | { type: "claude_assistant"; content: ClaudeAssistantContent } | { type: "responses_assistant"; output: Array<Record<string, unknown>> } | { type: "function_call"; call_id: string; name: string; arguments: string; thoughtSignature?: string } | { type: "function_call_output"; call_id: string; output: string };
type ResponseApiToolDefinition = { type: "function"; name: string; description?: string; parameters: Record<string, unknown>; strict?: boolean };

const CLAUDE_EMPTY_RESPONSE_RETRY_TOKENS = 8192;
type ImageWorkbenchRequestOptions = RequestOptions & { nanoBananaQuickAction?: NanoBananaQuickAction };

export async function requestGeneration(config: AiConfig, prompt: string, options?: ImageWorkbenchRequestOptions, references?: ReferenceImage[]) {
    options?.signal?.throwIfAborted();
    const resolved = await resolveToolConfig(config, options?.operationType || "image_generation", options?.tool);
    options?.signal?.throwIfAborted();
    if (options?.exactPrompt && config.model !== resolved.model.id && modelOptionName(config.model || config.imageModel) !== resolved.model.modelId) throw new Error("原生成模型当前不可用，未替换模型或提交任务");
    return requestResolvedGeneration(resolved, prompt, options, references);
}

function requestResolvedGeneration(resolved: Awaited<ReturnType<typeof resolveToolConfig>>, prompt: string, options?: ImageWorkbenchRequestOptions, references?: ReferenceImage[]) {
    const config = resolved.config;
    options = { ...options, tool: resolved.toolKey };
    const profile = imageModelProfile(resolved.model.modelId, [resolved.model]);
    const normalized = normalizeImageModelSettings(config, profile);
    const count = Number(normalized.count);
    const validation = validateImageReferences(resolved.model.modelId, references || [], profile);
    if (!validation.valid) throw new Error(validation.message);
    const markup = profile.supportsMarkup ? imageMarkupReference(config.imageOptions) : undefined;
    const actualPrompt = profile.requiresPrompt ? options?.promptInput || options?.exactPrompt ? prompt : buildDirectImagePrompt(config, prompt, references, options?.referencePromptLanguage) : "";
    if (!options?.promptInput) validateImagePrompt(actualPrompt, profile);
    return requestQueuedImages({
        resolvedModel: resolved.model,
        modelId: modelOptionName(config.model || config.imageModel),
        prompt: actualPrompt,
        promptInput: options?.promptInput,
        onOptimizing: options?.onOptimizing,
        onCompiled: options?.onCompiled,
        onOriginalPrompt: options?.onOriginalPrompt,
        count,
        operationType: options?.operationType || "image_generation",
        tool: options?.tool,
        parameters: { ...imageTaskParameters(config, profile, { referenceCount: references?.length || 0 }), ...imageAgentGenerationParameters(options), ...nanoBananaQuickRequest(options?.nanoBananaQuickAction) },
        draft: { ...generationDraftInput({ ...config, ...normalized }, profile.requiresPrompt ? options?.promptInput?.userText ?? prompt : ""), ...(markup ? { markupReferenceIndex: references?.length || 0 } : {}) },
        references: markup ? [...(references || []), markup] : references,
        requestId: options?.requestId,
        signal: options?.signal,
        cancelOnAbort: options?.cancelOnAbort,
        onSubmissionStarted: options?.onSubmissionStarted,
        onSubmitted: options?.onSubmitted,
    });
}

export async function requestEdit(config: AiConfig, prompt: string, references: ReferenceImage[], mask?: ReferenceImage, options?: ImageWorkbenchRequestOptions) {
    options?.signal?.throwIfAborted();
    if (isQuickImageTool(options?.tool) || options?.quickImageAction) {
        if (mask || references.length !== 1) throw new Error("请只添加一张原图");
        const action = options!.quickImageAction || quickImageAction(options!.tool!);
        const tool = options?.tool === "canvas-edit" ? "canvas-edit" : action === "hd-upscale" ? "detail-enhance" : "image-edit";
        return requestQueuedImages({ modelId: "", prompt: "", count: 1, operationType: tool === "detail-enhance" ? "upscale" : "inpaint", tool, quickImageAction: action,
            references, requestId: options?.requestId, signal: options?.signal, cancelOnAbort: options?.cancelOnAbort,
            onSubmissionStarted: options?.onSubmissionStarted, onSubmitted: options?.onSubmitted, onOriginalPrompt: options?.onOriginalPrompt, onCompiled: options?.onCompiled });
    }
    if (!mask && imageModelProfile(config.model || config.imageModel).kind === "midjourney-blend") {
        return requestGeneration(config, "", { ...options, operationType: "image_generation", tool: options?.tool === "canvas-edit" ? "canvas-image" : options?.tool }, references);
    }
    const resolved = await resolveToolConfig(config, options?.operationType || "inpaint", options?.tool);
    options?.signal?.throwIfAborted();
    if (options?.exactPrompt && config.model !== resolved.model.id && modelOptionName(config.model || config.imageModel) !== resolved.model.modelId) throw new Error("原生成模型当前不可用，未替换模型或提交任务");
    config = resolved.config;
    options = { ...options, tool: resolved.toolKey };
    const profile = imageModelProfile(resolved.model.modelId, [resolved.model]);
    if (mask && !profile.supportsMask) throw new Error("当前模型不支持蒙版，请使用支持蒙版的图像编辑模型");
    if (profile.kind === "midjourney-blend") {
        if (mask) throw new Error("当前合成模型不支持蒙版编辑");
        return requestResolvedGeneration(resolved, "", { ...options, operationType: "image_generation" }, references);
    }
    if (profile.kind === "midjourney") {
        if (mask) throw new Error("当前模型不支持蒙版，请使用图像编辑模型");
        return requestResolvedGeneration(resolved, prompt, { ...options, operationType: "image_generation" }, references);
    }
    const validation = validateImageReferences(resolved.model.modelId, references, profile);
    if (!validation.valid) throw new Error(validation.message);
    const actualPrompt = options?.promptInput || options?.exactPrompt ? prompt : buildDirectImagePrompt(config, prompt, references, options?.referencePromptLanguage);
    if (!options?.promptInput) validateImagePrompt(actualPrompt, profile);
    const count = Number(normalizeImageModelSettings(config, profile).count);
    const imageOptions = readImageOptions(config.imageOptions);
    const markup = profile.supportsMarkup ? imageMarkupReference(config.imageOptions) : undefined;
    // Structured artwork scenes resolve their background on the server, including direct API callers.
    const serverBackground = options?.promptInput && ["pattern-extract", "pattern-colorway"].includes(options.promptInput.scene);
    const inspectTransparency = !serverBackground && !markup && (profile.kind === "standard" || profile.kind === "quality-resolution") && references.length === 1 && !mask
        && !profile.defaultBackground && !imageOptions.background && !imageOptions.output_format;
    const firstReferenceDataUrl = inspectTransparency ? await readGenerationReferenceDataUrl(references[0]!, options?.signal) : undefined;
    const transparent = firstReferenceDataUrl
        ? await import("@/lib/image-alpha").then(module => module.imageHasTransparency(firstReferenceDataUrl, options?.signal)) : false;
    options?.signal?.throwIfAborted();
    return requestQueuedImages({
        resolvedModel: resolved.model,
        modelId: modelOptionName(config.model || config.imageModel),
        prompt: actualPrompt,
        promptInput: options?.promptInput ? { ...options.promptInput, hasMask: Boolean(mask), ...(mask ? { maskReferenceIndex: references.length } : {}) } : undefined,
        onOptimizing: options?.onOptimizing,
        onCompiled: options?.onCompiled,
        onOriginalPrompt: options?.onOriginalPrompt,
        count,
        operationType: options?.operationType || "inpaint",
        tool: options?.tool,
        parameters: { ...imageTaskParameters(config, profile, { mask: Boolean(mask), referenceCount: references.length }), ...(transparent ? { background: "transparent", output_format: "png" } : {}), ...imageAgentGenerationParameters(options), ...nanoBananaQuickRequest(options?.nanoBananaQuickAction) },
        draft: { ...generationDraftInput({ ...config, ...normalizeImageModelSettings(config, profile) }, options?.promptInput?.userText ?? prompt), ...(mask ? { maskReferenceIndex: references.length } : {}), ...(markup ? { markupReferenceIndex: references.length } : {}) },
        references: [...references, ...(mask ? [mask] : []), ...(markup ? [markup] : [])],
        firstReferenceDataUrl,
        requestId: options?.requestId,
        signal: options?.signal,
        cancelOnAbort: options?.cancelOnAbort,
        onSubmissionStarted: options?.onSubmissionStarted,
        onSubmitted: options?.onSubmitted,
    });
}

export function imageTaskParameters(config: AiConfig, profile = imageModelProfile(config.model || config.imageModel), options: { mask?: boolean; referenceCount?: number } = {}) {
    if (!profile.verified) return imageAdvancedParameters(config.imageOptions, { kind: "unverified" });
    const automaticReferenceSize = imageReferenceSizeIsAutomatic(profile, options.referenceCount || 0);
    const error = automaticReferenceSize ? "" : imageModelSettingsError(config.size, profile, config.imageOptions);
    if (error) throw new Error(error);
    const { size, quality } = normalizeImageModelSettings(config, profile);
    const optionValues = readImageOptions(config.imageOptions);
    const markup = profile.supportsMarkup ? imageMarkupReference(config.imageOptions) : undefined;
    if (markup && (!options.referenceCount || options.mask)) throw new Error(options.mask ? "标注层与蒙版不能同时使用" : "标注层需要至少一张参考图");
    if (imageOutputIsGif(config.imageOptions, profile)) {
        if (options.referenceCount || options.mask || markup) throw new Error("GIF 仅支持文生图，不能使用参考图、蒙版或标注层");
        if (optionValues.background === "transparent") throw new Error("透明背景只能使用 PNG 或 WebP 输出格式");
    }
    // MAI editing ignores dimensions. Every other supported value remains strict:
    // only an explicit UI model change may adapt invalid old selections.
    if (automaticReferenceSize) for (const key of ["size", "resolution", "width", "height"]) delete optionValues[key];
    const advanced = imageAdvancedParameters(JSON.stringify(optionValues), profile);
    if (profile.kind === "seedream55") return { size, resolution: "1k", n: 1, ...advanced };
    if (profile.kind === "qwen-image") return { size, resolution: "1k", ...advanced };
    if (profile.kind === "mai-image") {
        if (automaticReferenceSize) {
            delete advanced.resolution;
            return advanced;
        }
        return { size, resolution: "1k", ...advanced };
    }
    if (profile.kind === "grok-image") return { size, resolution: "1k", ...advanced, ...(options.referenceCount ? {} : { quality }) };
    if (profile.kind === "quality-resolution") {
        if (imageOutputIsGif(config.imageOptions, profile)) return { size, quality, ...advanced };
        const parameters: Record<string, unknown> = { size, quality, resolution: "1k", ...advanced };
        // A mask is defined in the source image's pixel grid; do not reintroduce a global/default resolution.
        if (options.mask && /^[1-9]\d*x[1-9]\d*$/.test(size)) delete parameters.resolution;
        return parameters;
    }
    if (profile.kind === "standard") return { size, quality, ...advanced };
    if (profile.kind === "midjourney" || profile.kind === "midjourney-blend") return { size, midjourneySpeed: quality, ...advanced };
    return { size, resolution: quality, ...advanced };
}

export async function requestBatchEdit(config: AiConfig, prompt: string, files: Array<{ file: File; title: string }>, options?: { optimizePrompt?: boolean; onOptimizing?: () => void; onCompiled?: (prompt: string, optimized: boolean, submittedPrompt?: string) => void | Promise<void>; onSubmissionStarted?: (requestId: string, items: Array<{ itemIndex: number }>) => void | Promise<void>; signal?: AbortSignal; cancelOnAbort?: () => boolean; projectId?: string; onSubmitted?: (batchId: string) => void | Promise<void>; onProgress?: (items: QueuedBatchItem[]) => void | Promise<void> }) {
    if (!files.length || files.length > 100) throw new Error("每批请选择 1–100 张图片，每张独立生成 1 张结果。");
    const resolved = await resolveToolConfig(config, "batch_image", "canvas-batch");
    config = resolved.config;
    const profile = imageModelProfile(resolved.model.modelId, [resolved.model]);
    const actualPrompt = withSystemPrompt(config, prompt);
    if (!options?.optimizePrompt) validateImagePrompt(actualPrompt, profile);
    for (const { file, title } of files) {
        const validation = validateImageReferences(resolved.model.modelId, [{ id: title, name: title, dataUrl: "", bytes: file.size, type: file.type }], profile);
        if (!validation.valid) throw new Error(validation.message);
    }
    return requestQueuedImageBatch({
        resolvedModel: resolved.model,
        modelId: modelOptionName(config.model || config.imageModel),
        prompt: actualPrompt,
        promptInput: options?.optimizePrompt ? { scene: "batch-optimize", userText: prompt, fields: {}, mode: "edit", referenceRoles: ["每个批次条目的独立原图"] } : undefined,
        onOptimizing: options?.onOptimizing,
        onCompiled: options?.onCompiled,
        parameters: imageTaskParameters(config, profile, { referenceCount: 1 }),
        files,
        signal: options?.signal,
        cancelOnAbort: options?.cancelOnAbort,
        projectId: options?.projectId,
        onSubmissionStarted: options?.onSubmissionStarted,
        onSubmitted: options?.onSubmitted,
        onProgress: options?.onProgress,
    });
}

function validateImagePrompt(prompt: string, profile: ReturnType<typeof imageModelProfile>) {
    if (profile.kind === "grok-image" && (!prompt.trim() || Array.from(prompt.trim()).length > 8000)) throw new Error("当前模型的提示词不能为空，且最多 8000 字符（包括系统提示词与参考图说明）。");
}

export async function requestImageQuestion(config: AiConfig, messages: AiTextMessage[], onDelta: (text: string) => void, options?: RequestOptions) {
    const input = toResponseInput(options?.chatProfile ? messages : withSystemMessage(config, messages));
    const modelId = modelOptionName(config.model || config.textModel);
    let result = await requestServerResponse(config, input, [], "auto", options, onDelta);
    const configuredClaudeMaxTokens = normalizeClaudeMaxTokens(config.claudeMaxTokens);
    if (!result.content.trim() && result.stopReason === "max_tokens" && isClaudeModel(modelId) && configuredClaudeMaxTokens < 16_384) {
        const retryMaxTokens = Math.min(16_384, Math.max(CLAUDE_EMPTY_RESPONSE_RETRY_TOKENS, configuredClaudeMaxTokens * 2));
        result = await requestServerResponse({ ...config, claudeMaxTokens: String(retryMaxTokens) }, input, [], "auto", options, onDelta);
    }
    if (!result.content.trim()) {
        throw new Error(result.stopReason === "max_tokens"
            ? "Claude 已耗尽推理额度但没有生成可见回复，请稍后重试。"
            : "模型没有返回可显示的内容，请重试。",
        );
    }
    const answer = result.content;
    onDelta(answer);
    return answer;
}

export async function requestToolResponse(config: AiConfig, messages: ResponseInputMessage[], tools: ResponseFunctionTool[], toolChoice: ToolChoice = "auto", onDelta?: (text: string) => void, options?: RequestOptions): Promise<ToolResponseResult> {
    const result = await requestServerResponse(config, toResponseInput(options?.chatProfile ? messages : withSystemMessage(config, messages)), tools.map(toResponseTool), toolChoice, options, onDelta);
    // Non-streaming/Responses providers can return raw argument strings without using the SSE boundary.
    if (Array.isArray(result.toolCalls)) for (const call of result.toolCalls) {
        if (typeof call.function?.arguments !== "string") continue;
        if (call.function.name === "create_image") call.function.arguments = JSON.stringify(parseCreateImageArguments(call.function.arguments));
        else parsePlanningToolArguments(call.function.arguments, call.function.name, permitsPlanningRepair(options) && !["max_tokens", "length", "incomplete", "error", "content_filter"].includes(result.stopReason || ""));
    }
    if (result.content) onDelta?.(result.content);
    return result;
}

function permitsPlanningRepair(options?: Pick<RequestOptions, "chatProfile" | "profileContext">) {
    return Boolean(options?.chatProfile && ["plan", "continue", "repair"].includes(String(options.profileContext?.stage || "plan")));
}

function parsePlanningToolArguments(source: string, name: string, allowRepair: boolean) {
    try { return parseStrictJson(source); }
    catch (error) {
        if (allowRepair && ["edit_image", "look_at_images"].includes(name) && error instanceof SyntaxError) {
            throw new ImageAgentPlanningError("IMAGE_AGENT_ARGUMENTS_INVALID", "图片规划参数格式无效，图片任务尚未提交，可重新整理一次规划。");
        }
        throw error;
    }
}

/** Only the server's explicit validation refusal can advertise safe plan repair. */
function chatResponseError(value: unknown, fallback: string, allowRepair: boolean) {
    const payload = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const issue = { code: payload.code ?? payload.error, message: payload.message, repairable: payload.repairable, submitted: payload.submitted };
    if (allowRepair && isImageAgentPlanningIssue(issue)) return new ImageAgentPlanningError(issue.code as typeof IMAGE_AGENT_REPAIR_CODES[number], issue.message);
    return new Error(typeof payload.message === "string" && payload.message ? payload.message : fallback);
}

async function requestServerResponse(config: AiConfig, input: ResponseInputItem[], tools: ResponseApiToolDefinition[], toolChoice: ToolChoice, options?: RequestOptions, onDelta?: (text: string) => void): Promise<ToolResponseResult> {
    options?.signal?.throwIfAborted();
    const resolved = await resolveToolConfig(config, "chat", options?.tool || "gpt-chat");
    options?.signal?.throwIfAborted();
    const visionError = imageAgentVisionError(options?.chatProfile, resolved.model.capabilities);
    if (visionError) throw new Error(visionError);
    config = resolved.config;
    const modelId = modelOptionName(config.model || config.textModel);
    const claude = isClaudeModel(resolved.model.parameterModelId || resolved.model.modelId)
        ? { stream: options?.chatProfile ? true : config.claudeStream !== "false", ...(!options?.chatProfile ? { thinking: config.claudeThinking === "true" } : {}), maxTokens: normalizeClaudeMaxTokens(config.claudeMaxTokens) }
        : undefined;
    options?.signal?.throwIfAborted();
    const requestId = options?.chatRequestId || createClientId();
    options?.onChatSubmissionStarted?.(requestId);
    const response = await fetch("/api/chat/responses", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", ...(options?.chatProfile ? { Accept: "text/event-stream" } : {}), ...workspaceOwnerHeaders() },
        body: JSON.stringify({ requestId, toolKey: resolved.toolKey, modelId, input, tools, toolChoice, ...(options?.chatProfile ? { profile: options.chatProfile, profileContext: options.profileContext || {} } : {}), webSearch: options?.webSearch === true, ...(claude ? { claude } : {}) }),
        signal: options?.signal,
    });
    if (!response.ok) {
        const payload: unknown = await response.json().catch(() => ({}));
        throw chatResponseError(payload, `对话请求失败：${response.status}`, response.status === 422 && permitsPlanningRepair(options));
    }
    if (response.headers.get("content-type")?.includes("text/event-stream")) return readClaudeSseResponse(response, onDelta, options?.onToolCallStart, { strictProfile: Boolean(options?.chatProfile), allowPlanningRepair: permitsPlanningRepair(options), onChatWaiting: options?.onChatWaiting });
    return response.json() as Promise<ToolResponseResult>;
}

export function isClaudeModel(modelId: string) {
    return /^claude-(opus|sonnet|fable)-5$/i.test(modelId.trim()) || ["claude-fable-5-1", "claude-sonnet-5-5"].includes(modelId.trim().toLowerCase());
}

function normalizeClaudeMaxTokens(value: string | undefined) {
    const parsed = Math.floor(Number(value));
    return Number.isFinite(parsed) ? Math.max(256, Math.min(16_384, parsed)) : 2048;
}

export function toolResponseToInput(result: Pick<ToolResponseResult, "toolCalls" | "claudeAssistantContent" | "responsesOutputItems">): ResponseInputMessage[] {
    if (result.responsesOutputItems) return [{ type: "responses_assistant", output: result.responsesOutputItems }];
    if (result.claudeAssistantContent) return [{ type: "claude_assistant", content: result.claudeAssistantContent }];
    return result.toolCalls.map((call) => ({ type: "function_call", call_id: call.id, name: call.function.name, arguments: call.function.arguments, ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}) }));
}

type ClaudeSseState = { buffer: string; content: string; stopReason?: string; ended: boolean; waiting?: boolean; result?: ToolResponseResult; blocks: Map<number, { block: Record<string, unknown>; inputJson: string }> };

export async function readClaudeSseResponse(response: Response, onDelta?: (text: string) => void, onToolCallStart?: (name: string) => void, options: { strictProfile?: boolean; allowPlanningRepair?: boolean; onChatWaiting?: (message: string) => void } = {}): Promise<ToolResponseResult> {
    if (!response.body) throw new Error("Claude 流式响应为空");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const state: ClaudeSseState = { buffer: "", content: "", ended: false, blocks: new Map() };
    try {
    while (true) {
        const { done, value } = await reader.read();
        state.buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        state.buffer = state.buffer.replace(/\r\n/g, "\n");
        let boundary = state.buffer.indexOf("\n\n");
        while (boundary >= 0) {
            consumeClaudeSseEvent(state.buffer.slice(0, boundary), state, onDelta, onToolCallStart, options.allowPlanningRepair, options.onChatWaiting);
            state.buffer = state.buffer.slice(boundary + 2);
            boundary = state.buffer.indexOf("\n\n");
        }
        if (state.result) {
            await reader.cancel().catch(() => undefined);
            return state.result;
        }
        if (done) break;
    }
    if (state.buffer.trim()) consumeClaudeSseEvent(state.buffer, state, onDelta, onToolCallStart, options.allowPlanningRepair, options.onChatWaiting, false);
    if (state.waiting) throw new Error("对话流未完整返回，本轮未完成，不会自动重新提交。");
    if (options.strictProfile && !state.ended) throw new Error("对话流未完整返回，本轮未完成，不会自动重新提交。");
    const blocks: ClaudeAssistantContent = Array.from(state.blocks.entries()).sort(([left], [right]) => left - right).map(([, item]) => {
        const input = !item.inputJson ? undefined : item.block.type === "tool_use" && item.block.name === "create_image" ? parseCreateImageArguments(item.inputJson)
            : parsePlanningToolArguments(item.inputJson, String(item.block.name || ""), Boolean(options.allowPlanningRepair) && !["max_tokens", "length", "incomplete", "error", "content_filter"].includes(state.stopReason || ""));
        return { ...item.block, ...(input !== undefined ? { input } : {}) };
    });
    const toolCalls: ResponseToolCall[] = blocks.flatMap((block) => block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string" ? [{
        id: block.id,
        type: "function" as const,
        function: { name: block.name, arguments: JSON.stringify(block.input || {}) },
    }] : []);
    return {
        content: state.content,
        toolCalls,
        ...(toolCalls.length ? { claudeAssistantContent: blocks } : {}),
        ...(state.stopReason ? { stopReason: state.stopReason } : {}),
    };
    } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
    } finally {
        reader.releaseLock();
    }
}

function readChatResult(value: unknown): ToolResponseResult {
    const invalid = () => new Error("对话结果格式不完整，本轮未完成，不会自动重新提交。");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
    const result = value as Record<string, unknown>;
    if (typeof result.content !== "string" || !Array.isArray(result.toolCalls)) throw invalid();
    const ids = new Set<string>();
    const toolCalls: ResponseToolCall[] = result.toolCalls.map(value => {
        if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
        const call = value as Record<string, unknown>;
        const fn = call.function as Record<string, unknown> | undefined;
        if (typeof call.id !== "string" || !call.id.trim() || ids.has(call.id) || call.type !== "function" || !fn || typeof fn !== "object" || Array.isArray(fn)
            || typeof fn.name !== "string" || !fn.name.trim() || typeof fn.arguments !== "string" || !fn.arguments.trim()
            || (call.thoughtSignature !== undefined && typeof call.thoughtSignature !== "string")) throw invalid();
        ids.add(call.id);
        return { id: call.id, type: "function", function: { name: fn.name, arguments: fn.arguments }, ...(call.thoughtSignature !== undefined ? { thoughtSignature: call.thoughtSignature as string } : {}) };
    });
    if (!result.content.trim() && !toolCalls.length) throw invalid();
    if (result.stopReason !== undefined && (typeof result.stopReason !== "string" || ["max_tokens", "length", "incomplete", "error", "content_filter"].includes(result.stopReason))) throw invalid();
    const records = (value: unknown) => Array.isArray(value) && value.every(item => item && typeof item === "object" && !Array.isArray(item));
    if (result.claudeAssistantContent !== undefined && !records(result.claudeAssistantContent)) throw invalid();
    if (result.responsesOutputItems !== undefined && !records(result.responsesOutputItems)) throw invalid();
    return { content: result.content, toolCalls,
        ...(result.stopReason !== undefined ? { stopReason: result.stopReason as string } : {}),
        ...(result.claudeAssistantContent !== undefined ? { claudeAssistantContent: result.claudeAssistantContent as ClaudeAssistantContent } : {}),
        ...(result.responsesOutputItems !== undefined ? { responsesOutputItems: result.responsesOutputItems as Array<Record<string, unknown>> } : {}),
    };
}

function consumeClaudeSseEvent(event: string, state: ClaudeSseState, onDelta?: (text: string) => void, onToolCallStart?: (name: string) => void, allowPlanningRepair = false, onChatWaiting?: (message: string) => void, complete = true) {
    const raw = event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
    if (!raw || raw === "[DONE]") return;
    let payload: { type?: string; index?: number; content_block?: Record<string, unknown>; delta?: { type?: string; text?: string; thinking?: string; signature?: string; partial_json?: string; stop_reason?: string | null }; error?: unknown; message?: unknown; result?: unknown };
    payload = parseStrictJson(raw) as typeof payload;
    if (payload.type === "chat_waiting") {
        if (state.result || state.content || state.blocks.size || state.ended) throw new Error("对话流包含不一致的结果，本轮未完成，不会自动重新提交。");
        state.waiting = true;
        if (complete && typeof payload.message === "string" && payload.message.trim() && payload.message.length <= 300) onChatWaiting?.(payload.message);
        return;
    }
    if (payload.type === "chat_result") {
        if (!complete || state.result || state.content || state.blocks.size || state.ended) throw new Error("对话流包含不完整或重复结果，本轮未完成，不会自动重新提交。");
        state.result = readChatResult(payload.result);
        return;
    }
    const index = payload.index ?? 0;
    if (payload.type === "error") throw chatResponseError(payload.error, "Claude 流式响应失败", allowPlanningRepair);
    if ((state.waiting || state.result) && ["message_start", "message_delta", "message_stop", "content_block_start", "content_block_delta", "content_block_stop"].includes(payload.type || "")) throw new Error("对话流包含不一致的结果，本轮未完成，不会自动重新提交。");
    if (payload.type === "message_stop") { state.ended = true; return; }
    if (payload.type === "content_block_start") {
        state.blocks.set(index, { block: { ...payload.content_block }, inputJson: "" });
        // This reports upstream activity only. Partial arguments are never executed.
        if (payload.content_block?.type === "tool_use" && typeof payload.content_block.name === "string") onToolCallStart?.(payload.content_block.name);
        if (payload.content_block?.type === "text" && typeof payload.content_block.text === "string") {
            state.content += payload.content_block.text;
            onDelta?.(state.content);
        }
        return;
    }
    if (payload.type === "message_delta") {
        if (payload.delta?.stop_reason) state.stopReason = payload.delta.stop_reason;
        return;
    }
    if (payload.type !== "content_block_delta") return;
    const item = state.blocks.get(index);
    if (payload.delta?.text && (payload.delta.type === "text_delta" || !payload.delta.type)) {
        state.content += payload.delta.text;
        if (item) item.block.text = String(item.block.text || "") + payload.delta.text;
        onDelta?.(state.content);
    }
    if (item && payload.delta?.type === "input_json_delta") item.inputJson += payload.delta.partial_json || "";
    if (item && payload.delta?.type === "thinking_delta") item.block.thinking = String(item.block.thinking || "") + (payload.delta.thinking || "");
    if (item && payload.delta?.type === "signature_delta") item.block.signature = String(item.block.signature || "") + (payload.delta.signature || "");
}

function withSystemPrompt(config: AiConfig, prompt: string) {
    const systemPrompt = config.systemPrompt.trim();
    return systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
}

function withSystemMessage<T extends ResponseInputMessage>(config: AiConfig, messages: T[]): ResponseInputMessage[] {
    const systemPrompt = config.systemPrompt.trim();
    return systemPrompt ? [{ role: "system", content: systemPrompt }, ...messages] : messages;
}

function toResponseInput(messages: ResponseInputMessage[]): ResponseInputItem[] {
    return messages.flatMap((message): ResponseInputItem[] => {
        if ("type" in message && message.type === "responses_assistant") return [message];
        if ("type" in message && message.type === "claude_assistant") return [{ type: "claude_assistant", content: message.content }];
        if ("type" in message) return [{ type: "function_call", call_id: message.call_id, name: message.name, arguments: message.arguments, ...(message.thoughtSignature ? { thoughtSignature: message.thoughtSignature } : {}) }];
        if (message.role === "tool") return [{ type: "function_call_output", call_id: message.tool_call_id, output: message.content }];
        return [{ role: message.role, content: toResponseContent(message.content || "") }];
    });
}

function toResponseContent(content: AiTextMessage["content"]): string | ResponseInputContent[] {
    if (!Array.isArray(content)) return String(content || "");
    return content.map((item) => (item.type === "text" ? { type: "input_text" as const, text: item.text } : { type: "input_image" as const, image_url: item.image_url.url }));
}

function toResponseTool(tool: ResponseFunctionTool): ResponseApiToolDefinition {
    return { type: "function", name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters, strict: tool.function.strict };
}


/** Compile only; this never creates an image task. References keep their exact order. */
export async function optimizeImagePrompt(config: AiConfig, promptInput: PromptInputData, references: ReferenceImage[] = [], options: { requestId?: string; operationType?: RequestOptions["operationType"]; toolKey?: string; signal?: AbortSignal } = {}) {
    // A reference can guide generation without turning it into an editing operation.
    const mode = promptInput.mode ?? "edit";
    const operationType = options.operationType ?? (mode === "generate" ? "image_generation" : "inpaint");
    if (operationType === "upscale") throw new Error("细节增强暂不支持提示词优化，请直接填写增强要求后生成。");
    if (mode !== (operationType === "image_generation" ? "generate" : "edit")) throw new Error("优化模式与实际生成操作不一致，未提交优化。");
    const ownerId = useUserStore.getState().user?.id;
    if (!ownerId) throw new Error("当前账号不可用");
    const assertOwner = () => { options.signal?.throwIfAborted(); if (useUserStore.getState().user?.id !== ownerId) throw new Error("员工会话已变化"); };
    const resolved = await resolveToolConfig(config, operationType, options.toolKey);
    const sourceUrls: string[] = [];
    for (const reference of references) {
        assertOwner();
        const file = dataUrlToFile({ ...reference, dataUrl: await readGenerationReferenceDataUrl(reference, options.signal) });
        const hash = await fingerprintImage(file);
        const id = await uploadImageReference(reference, file, hash, ownerId, options.signal);
        sourceUrls.push(`/api/assets/${id}/content`);
    }
    assertOwner();
    const result = await createPromptCompilation({ requestId: options.requestId || createClientId(), modelConfigId: resolved.model.id, toolKey: resolved.toolKey, promptInput, sourceUrls }, options.signal);
    assertOwner();
    return result;
}
