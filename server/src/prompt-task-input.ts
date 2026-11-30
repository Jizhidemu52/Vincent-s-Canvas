import { promptInputSchema, requiredPromptScene, type PromptInput } from "../../shared/prompt-contracts";
import type { PromptActor, PromptCompiler } from "./prompt-compiler";
import { assertVideoMotionTimeline, PromptOptimizationError } from "./prompt-safety";
import { promptImageBackground } from "./prompt-image-background";
import { readImageAgentGenerationProfile } from "./image-agent-profile";
import { normalizeVideoMotionSettings } from "../../shared/video-motion-options";
import { assertImageEditMarkupSupport } from "./image-edit-input";
import { prepareFixedToolPrompt, type FixedToolPromptTarget } from "./fixed-tool-prompt";
import { resolveVideoMode } from "./video-models";
import { allowsOriginalPrompt, originalFallbackPrompt } from "./prompt-original-fallback";

export type PromptTaskInput = {
  requestId: string; operationType: string; toolKey?: string; modelConfigId?: string | null;
  prompt: string; promptInput?: PromptInput; parameters: Record<string, unknown>; sourceUrls: string[];
};

/** Runs before queue admission/credit reservation; output contains no authoring rules. */
export async function preparePromptTaskInput<T extends PromptTaskInput>(compiler: PromptCompiler, actor: PromptActor, input: T, options: { videoSourceMimeTypes?: string[]; fixedToolTarget?: FixedToolPromptTarget } = {}): Promise<T & { userInput?: PromptInput; promptCompilationId?: string; summaryZh?: string; optimized: boolean }> {
  const imageAgentProfile = readImageAgentGenerationProfile(input.parameters, input.operationType);
  if (imageAgentProfile && input.promptInput) throw new PromptOptimizationError("IMAGE_AGENT_PROMPT_ALREADY_PLANNED", "图片助手已完成本轮规划，不应再次提交提示词扩写。", 400);
  const expectedScene = requiredPromptScene(input.toolKey);
  if (expectedScene && !input.promptInput) throw new PromptOptimizationError("PROMPT_INPUT_REQUIRED", "此场景必须提交设计表单设置，未提交生成");
  if (expectedScene && input.promptInput?.scene !== expectedScene) throw new PromptOptimizationError("PROMPT_RECIPE_MISMATCH", "优化场景与功能板块不一致，未提交生成");
  let parameters = { ...input.parameters };
  delete parameters.promptOptimization;
  if (!input.promptInput) return { ...prepareFixedToolPrompt({ ...input, parameters }, options.fixedToolTarget), optimized: false };
  if (!["image_generation", "inpaint", "batch_image", "video_generation"].includes(input.operationType)) throw new PromptOptimizationError("PROMPT_OPERATION_INVALID", "此任务类型不支持提示词优化");
  if (!input.modelConfigId) throw new PromptOptimizationError("MODEL_REQUIRED", "请先选择生成模型");
  const promptInput = promptInputSchema.parse(input.promptInput);
  if (!promptInput.userText.trim() && allowsOriginalPrompt(compiler.fallbackPolicy, input.toolKey, promptInput)) promptInput.userText = input.prompt.trim();
  const isVideo = input.operationType === "video_generation";
  const expectedMode = isVideo ? "video" : input.operationType === "image_generation" ? "generate" : "edit";
  if (promptInput.mode !== expectedMode || (promptInput.scene === "video-motion") !== isVideo) throw new PromptOptimizationError("PROMPT_OPERATION_INVALID", "优化模式与实际生成操作不一致，未提交生成");
  let sourceUrls = input.sourceUrls;
  let videoTimelineDuration = parameters.seconds;
  if (isVideo) {
    const mimeTypes = options.videoSourceMimeTypes;
    if (!mimeTypes || mimeTypes.length !== input.sourceUrls.length) throw new PromptOptimizationError("VIDEO_PREFLIGHT_REQUIRED", "视频素材尚未完成预检，未调用动效规划");
    const target = await compiler.runtime.resolveTarget(actor, { requestId: input.requestId, modelConfigId: input.modelConfigId, toolKey: input.toolKey, promptInput, sourceUrls: input.sourceUrls });
    const omni = target.protocol === "apimart" && target.modelId === "gemini-omni-1.2-flash";
    const videoMode = omni ? resolveVideoMode("gemini-omni-1.2-flash", parameters, mimeTypes.map(mimeType => ({ mimeType, bytes: new Uint8Array() }))) : parameters.videoMode;
    if (omni && videoMode === "edit") videoTimelineDuration = undefined;
    const imageIndexes = mimeTypes.flatMap((mime, index) => mime.startsWith("image/") ? [index] : []);
    sourceUrls = imageIndexes.map(index => input.sourceUrls[index]!);
    const roles = promptInput.referenceRoles;
    if (roles.length && roles.length !== input.sourceUrls.length && roles.length !== imageIndexes.length) throw new PromptOptimizationError("PROMPT_REFERENCE_INVALID", "素材分工数量与实际素材不一致");
    const counters = { video: 0, audio: 0 };
    const mediaReferences = mimeTypes.flatMap((mime, index) => {
      const kind = mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : null;
      return kind ? [{ kind, index: ++counters[kind], role: roles.length === mimeTypes.length ? roles[index] ?? "" : "" }] : [];
    });
    promptInput.referenceRoles = roles.length === mimeTypes.length ? imageIndexes.map(index => roles[index]!) : roles;
    if (!promptInput.referenceRoles.length) promptInput.referenceRoles = imageIndexes.map((_, index) => videoMode === "first-last-frame"
      ? index === 0 ? "首帧" : !omni || index === 1 ? "尾帧" : "参考图片"
      : videoMode === "first-frame" && (!omni || index === 0) ? "首帧" : "参考图片");
    promptInput.fields = { ...normalizeVideoMotionSettings(promptInput.fields), ...(videoTimelineDuration !== undefined ? { duration: videoTimelineDuration } : {}), ratio: parameters.size,
      resolution: parameters.resolution, video_mode: videoMode, generate_audio: omni || parameters.generateAudio !== false, media_references: mediaReferences,
      ...(omni ? { duration_mode: videoMode === "edit" ? "source" : videoMode === "extend" ? "added" : "output", native_audio: true,
        ...(videoMode === "edit" ? { source_duration: parameters.seconds } : {}) } : {}),
      media_source_ids: mimeTypes.flatMap((mime, index) => mime.startsWith("image/") ? [] : [input.sourceUrls[index]!]) };
    promptInput.outputLanguage = "zh";
  }
  const archive = parameters.inputArchive && typeof parameters.inputArchive === "object" ? parameters.inputArchive as Record<string, unknown> : undefined;
  const markupIndex = archive?.markupReferenceIndex;
  if (markupIndex !== undefined) {
    const target = await compiler.runtime.resolveTarget(actor, { requestId: input.requestId, modelConfigId: input.modelConfigId,
      toolKey: input.toolKey, promptInput, sourceUrls: input.sourceUrls });
    assertImageEditMarkupSupport(parameters, { ...target, operationType: input.operationType, workflow: Boolean(target.workflowConfigId) }, input.sourceUrls.length);
    // The optimizer saw ordinary references only; the independently validated overlay remains in the task archive.
    sourceUrls = input.sourceUrls.filter((_, index) => index !== markupIndex);
  }
  const archiveMask = archive?.maskReferenceIndex;
  if (archiveMask !== undefined) {
    if (typeof archiveMask !== "number" || (promptInput.maskReferenceIndex !== undefined && promptInput.maskReferenceIndex !== archiveMask)) throw new PromptOptimizationError("PROMPT_MASK_INVALID", "优化蒙版与生成蒙版索引不一致");
    promptInput.maskReferenceIndex = archiveMask;
    promptInput.hasMask = true;
  } else if (promptInput.hasMask) throw new PromptOptimizationError("PROMPT_MASK_INVALID", "生成输入缺少优化时使用的选区蒙版");
  const compilation = await compiler.compile(actor, { requestId: input.requestId, modelConfigId: input.modelConfigId,
    toolKey: input.toolKey, promptInput, sourceUrls });
  const original = originalFallbackPrompt(compiler.fallbackPolicy, input.toolKey, promptInput, compilation);
  const finalPrompt = original ?? compilation.prompt;
  if ((!original && compilation.status !== "success") || !finalPrompt) throw new PromptOptimizationError(compilation.errorCode || "PROMPT_OPTIMIZING",
    compilation.message || "提示词仍在优化，未提交生成，请查询原请求", compilation.status === "failed" ? 422 : 409);
  if (compilation.questions?.length) throw new PromptOptimizationError("PROMPT_CLARIFICATION_REQUIRED", `请先补充要求再生成：${compilation.questions.join("；")}`, 422);
  if (isVideo) assertVideoMotionTimeline(finalPrompt, videoTimelineDuration);
  if (["pattern-extract", "pattern-colorway"].includes(promptInput.scene)) {
    const target = await compiler.runtime.resolveTarget(actor, { requestId: input.requestId, modelConfigId: input.modelConfigId,
      toolKey: input.toolKey, promptInput, sourceUrls: input.sourceUrls }, { adminTest: compilation.adminTest === true });
    parameters = await promptImageBackground(promptInput, target, () => compiler.runtime.readSource(actor, input.sourceUrls[0]!, false), parameters);
  }
  const previewInput = { ...promptInput, compilationId: compilation.id };
  const userInput = original ? { ...promptInput, compilationId: undefined } : previewInput;
  const summaryZh = original ? "已按你的原始描述生成（提示词优化未完成，不影响本次出图）" : compilation.summaryZh;
  const optimized = !original && compilation.optimized;
  parameters.promptOptimization = { optimized, ...(original ? { fallback: true, code: compilation.errorCode } : { compilationId: compilation.id }), ...(summaryZh ? { summaryZh } : {}) };
  if (archive) {
    const config = archive.config && typeof archive.config === "object" ? archive.config as Record<string, unknown> : {};
    parameters.inputArchive = { ...archive, prompt: promptInput.userText, effectivePrompt: finalPrompt, config: { ...config, systemPrompt: "" }, userInput };
  }
  return { ...input, prompt: finalPrompt, promptInput: previewInput, userInput, ...(original ? {} : { promptCompilationId: compilation.id }), ...(summaryZh ? { summaryZh } : {}), optimized, parameters };
}
