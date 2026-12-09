import { fetchApiMartImageSubmission } from "./provider-submission-transport";
import { queryProviderTaskStatus } from "./provider-status-query";
import { ProviderSubmissionRejected, isDefinitiveSubmissionRejection } from "./provider-submission-policy";
import { apiMartPollIntervalMs } from "./apimart-poll-interval";
import { apimartGpt26DefaultBackground, validateGpt26GifParameters } from "../../shared/gpt26-image-options";
import { APIMART_IMAGE_MAX_BYTES, isPublicHttpUrl, normalizeApiMartImageUrl, uploadApiMartImage, validateApiMartGenerationImage } from "./apimart-upload";
import { buildSeedream55Request, parseSeedream55Manifest, seedream55PollInterval, type Seedream55Manifest } from "./seedream55-image";
import { QWEN_IMAGE_MAX_EDGE, QWEN_IMAGE_MIN_EDGE, QWEN_IMAGE_MODEL, QWEN_IMAGE_RATIOS, QWEN_IMAGE_REFERENCE_LIMIT, QWEN_IMAGE_REFERENCE_MAX_BYTES, QWEN_IMAGE_REFERENCE_MIMES } from "../../shared/qwen-image-options";

import { NANO_BANANA_3_MODEL, NANO_BANANA_3_RATIOS, NANO_BANANA_REFERENCE_LIMIT, NANO_BANANA_3_RESOLUTIONS, NANO_BANANA_3_THINKING, NANO_BANANA_PRO_MODEL, NANO_BANANA_PRO_RATIOS, NANO_BANANA_PRO_RESOLUTIONS, isNanoBananaImageModel } from "../../shared/nano-banana-image-options";

type MarkImageModel = "gpt-image-2.5-flare" | "gpt-image-2.5-sunburst" | "gpt-image-2.6-flare" | "gpt-image-2.6-sunburst" | "gemini-nano-banana-2.1";
type GrokImageModel = "grok-imagine-image-2.0";
export type ApiMartImageModel = "seedream-5-5" | typeof QWEN_IMAGE_MODEL | typeof NANO_BANANA_3_MODEL | typeof NANO_BANANA_PRO_MODEL | "gpt-image-2" | "gemini-3.1-flash-image-preview" | "midjourney" | "midjourney-blend" | "mai-image-2.6-flash" | "mai-image-2.7-flash" | MarkImageModel | GrokImageModel;
export type ApiMartImageBytes = { bytes: Uint8Array; mimeType: string; filename?: string };
type ImageReference = string | ApiMartImageBytes;

export type ApiMartImageInput = {
  modelId: string;
  prompt: string;
  parameters: Record<string, unknown>;
  sourceDataUrls?: string[];
  /** Owned source bytes stay binary until an upload or inline-JSON boundary. */
  sourceImages?: ImageReference[];
  /** Already-authorized PNG mask; the caller verifies alpha and source dimensions. */
  maskDataUrl?: string;
  maskImage?: ApiMartImageBytes;
  /** Owned, separately validated transparent PNG annotation layer; never a client URL. */
  markupImage?: ApiMartImageBytes;
};

export type ApiMartImageRequest = {
  path: string;
  payload: Record<string, unknown>;
  pollIntervalMs: number;
  timeoutMs: number;
};

const GEMINI_MODELS = new Set([
  "gemini-3.1-flash-image-preview",
  "gemini-3.1-flash-image-preview-official",
  "nano-banana-2-ext",
  "nano-banana-2",
]);

const GPT_MODELS = new Set(["gpt-image-2", "gpt-image-2-ext", "vcen-gpt2"]);
const MARK_IMAGE_MODELS = new Set<string>(["gpt-image-2.5-flare", "gpt-image-2.5-sunburst", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst", "gemini-nano-banana-2.1"]);

const IMAGE_STATUSES = new Set(["pending", "submitted", "processing", "queued", "running"]);
const IMAGE_FAILURE_STATUSES = new Set(["failed", "cancelled", "canceled"]);
// Verified against the provider's live request tables; see docs/manual/image-model-parameters.md.
const GPT_RATIOS = new Set(["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "2:1", "1:2", "3:1", "1:3", "21:9", "9:21"]);
const GEMINI_RATIOS = new Set(["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "21:9", "1:4", "4:1", "1:8", "8:1"]);
const GROK_RATIOS = ["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "9:19.5", "19.5:9", "9:20", "20:9", "1:2", "2:1", "auto"];
const GROK_RESPONSE_VERSION = "2026-07-27";

export function apiMartImageModel(modelId: string): ApiMartImageModel | null {
  const normalized = modelId.trim().toLowerCase();
  if (normalized === "seedream-5-5" || normalized === QWEN_IMAGE_MODEL || isNanoBananaImageModel(normalized)) return normalized;
  if (normalized === "mai-image-2.6-flash" || normalized === "mai-image-2.7-flash") return normalized;
  if (normalized === "grok-imagine-image-2.0") return normalized;
  if (MARK_IMAGE_MODELS.has(normalized)) return normalized as MarkImageModel;
  if (GPT_MODELS.has(normalized)) return "gpt-image-2";
  if (GEMINI_MODELS.has(normalized)) return "gemini-3.1-flash-image-preview";
  if (normalized === "midjourney-blend") return "midjourney-blend";
  if (normalized === "midjourney" || normalized === "midjourney-v7") return "midjourney";
  return null;
}

export function buildApiMartImageRequest(input: ApiMartImageInput): ApiMartImageRequest {
  return buildImageRequest(input, true);
}

/** The same local validation used immediately before uploads, without network I/O. */
export function preflightApiMartImageRequest(input: ApiMartImageInput): ApiMartImageRequest {
  const kind = apiMartImageModel(input.modelId);
  if (!kind) throw new Error(`不支持的 APIMart 图片模型：${input.modelId}`);
  if (kind === "seedream-5-5") return buildSeedream55Request(input, false);
  return isMarkImageModel(kind) ? buildMarkImageRequest(input, kind, true, false)
    : isMaiImageModel(kind) ? buildMaiImageRequest(input, true, false)
    : kind === "grok-imagine-image-2.0" ? buildGrokImageRequest(input, true, false) : buildImageRequest(input, false);
}

function buildImageRequest(input: ApiMartImageInput, encodeReferences: boolean): ApiMartImageRequest {
  const kind = apiMartImageModel(input.modelId);
  if (!kind) throw new Error(`不支持的 APIMart 图片模型：${input.modelId}`);
  if (kind === "seedream-5-5") return buildSeedream55Request(input, encodeReferences);
  if (input.markupImage && !kind.startsWith("gpt-image-2.6-")) throw new Error("当前模型不支持独立标注图层");
  if (kind !== "midjourney-blend" && !input.prompt.trim()) throw new Error("请填写图像生成或编辑描述");
  if (input.parameters.n !== undefined && input.parameters.n !== 1) throw new Error("画布已拆分批量任务，每个图片任务的 n 必须为 1");
  if (kind === QWEN_IMAGE_MODEL) return buildQwenImageRequest(input, encodeReferences);
  if (isNanoBananaImageModel(kind)) return buildNanoBananaImageRequest(input, kind, encodeReferences);
  if (isMaiImageModel(kind)) return buildMaiImageRequest(input, false, encodeReferences);
  if (isMarkImageModel(kind)) return buildMarkImageRequest(input, kind, false, encodeReferences);
  if (kind === "grok-imagine-image-2.0") return buildGrokImageRequest(input);

  const references = imageReferences(input);
  if (kind === "midjourney-blend") {
    if (references.length < 2 || references.length > 4)
      throw new Error("Midjourney Blend requires 2 to 4 reference images");
    if (input.maskDataUrl !== undefined || input.maskImage !== undefined) throw new Error("Midjourney Blend 不支持独立蒙版");
    if (input.parameters.n !== undefined && input.parameters.n !== 1) throw new Error("每个 Midjourney Blend 任务只能提交一次融合");
    for (const reference of references) {
      if (typeof reference !== "string" || reference.startsWith("data:")) {
        if (decodeGenerationReference(reference).bytes.byteLength > 12 * 1024 * 1024) throw new Error("Midjourney Blend 单张参考图不能超过 12 MiB");
      } else if (!isPublicHttpUrl(reference)) throw new Error("Blend 参考图必须为公开 HTTP(S) URL；本地图片请先上传");
    }
    const options = apiMartImageOptions(input.parameters, kind);
    const size = input.parameters.size;
    if (size !== undefined) {
      if (typeof size !== "string" || !/^[1-9]\d*:[1-9]\d*$/.test(size)) throw new Error("Midjourney Blend size 必须为正整数宽高比，例如 16:9");
      delete options.dimensions;
    } else options.dimensions ??= "SQUARE";
    return {
      path: "/midjourney/generations/blend",
      payload: {
        image_urls: referencePayload(references, encodeReferences),
        ...(size !== undefined ? { size } : {}),
        speed: enumParameter(input.parameters.speed !== undefined ? input.parameters.speed : input.parameters.midjourneySpeed, ["relax", "fast", "turbo"], "speed", "relax"),
        ...options,
      },
      pollIntervalMs: 2_000,
      timeoutMs: 15 * 60_000,
    };
  }
  validateInlineReferences(references, kind);
  if (kind === "midjourney") {
    assertSingleMidjourneyGeneration(input.prompt, input.parameters);
    return {
      path: "/midjourney/generations",
      payload: {
        prompt: input.prompt,
        size: normalizeAspect(input.parameters.size, kind),
        ...(input.parameters.midjourneyVersion ? { version: String(input.parameters.midjourneyVersion) } : {}),
        ...(references.length ? { image_urls: referencePayload(references, encodeReferences) } : {}),
        speed: normalizeMidjourneySpeed(input.parameters.midjourneySpeed),
        ...apiMartImageOptions(input.parameters, kind),
      },
      pollIntervalMs: 2_000,
      timeoutMs: 15 * 60_000,
    };
  }

  const maximumReferences = kind === "gpt-image-2" ? 15 : 14;
  if (references.length > maximumReferences) {
    throw new Error(`${kind === "gpt-image-2" ? "GPT-Image-2" : "Gemini 3.1 Flash"} 最多支持 ${maximumReferences} 张参考图`);
  }

  const payload: Record<string, unknown> = {
    model: normalizeModelId(kind, input.modelId),
    prompt: input.prompt,
    n: 1, // UI batch counts are split into independent tasks before reaching the adapter.
    size: normalizeAspect(input.parameters.size, kind),
    resolution: kind === "gpt-image-2" ? normalizeGptResolution(input.parameters.resolution) : normalizeGeminiResolution(input.parameters.resolution),
    ...apiMartImageOptions(input.parameters, kind),
  };
  if (references.length) payload.image_urls = referencePayload(references, encodeReferences);
  // GPT2 preserves the source dimensions only when size is omitted, not when forced to 1:1.
  if (kind === "gpt-image-2" && references.length && input.parameters.size === undefined) delete payload.size;
  if (kind === "gemini-3.1-flash-image-preview") {
    if (String(payload.model).endsWith("-official")) delete payload.official_fallback;
    if (input.parameters.officialFallback === true && !String(payload.model).endsWith("-official")) payload.official_fallback = true;
    if (input.parameters.googleSearch === true) payload.google_search = true;
    if (input.parameters.googleImageSearch === true) {
      payload.google_search = true;
      payload.google_image_search = true;
    }
  }

  return { path: "/images/generations", payload, pollIntervalMs: 2_000, timeoutMs: 15 * 60_000 };
}

function isMarkImageModel(kind: ApiMartImageModel): kind is MarkImageModel {
  return MARK_IMAGE_MODELS.has(kind);
}

const INLINE_EDIT_MODELS = new Set([...MARK_IMAGE_MODELS, "gpt-image-2", "mai-image-2.6-flash", "mai-image-2.7-flash", "midjourney-blend", QWEN_IMAGE_MODEL, "seedream-5-5"]);

export function acceptsInlineEditReferences(modelId: string, baseUrl: string, sources: readonly ApiMartImageBytes[] = []) {
  if (isNanoBananaImageModel(modelId)) return /^https:\/\/api\.(?:apib|apimart)\.ai\/v1\/?$/.test(baseUrl)
    && sources.reduce((sum, image) => sum + image.bytes.byteLength, 0) <= APIMART_IMAGE_MAX_BYTES;
  if ((modelId === "seedream-5-5" || modelId === "gpt-image-2") && sources.reduce((sum, image) => sum + image.bytes.byteLength, 0) > APIMART_IMAGE_MAX_BYTES) return false;
  return INLINE_EDIT_MODELS.has(modelId) && /^https:\/\/api\.apib\.ai\/v1\/?$/.test(baseUrl);
}

function isMaiImageModel(kind: ApiMartImageModel) {
  return kind === "mai-image-2.6-flash" || kind === "mai-image-2.7-flash";
}

function buildNanoBananaImageRequest(input: ApiMartImageInput, kind: typeof NANO_BANANA_3_MODEL | typeof NANO_BANANA_PRO_MODEL, encodeReferences: boolean): ApiMartImageRequest {
  const { parameters } = input;
  const references = imageReferences(input);
  const nano3 = kind === NANO_BANANA_3_MODEL;
  const label = nano3 ? "Nano Banana 3" : "Nano Banana Pro";
  if (input.maskImage || input.maskDataUrl !== undefined) throw new Error(label + " 不支持独立蒙版");
  if (references.length > NANO_BANANA_REFERENCE_LIMIT) throw new Error(label + " 最多支持 14 张参考图");
  for (const reference of references) {
    if (typeof reference !== "string" || reference.startsWith("data:")) {
      const source = decodeGenerationReference(reference);
      if (!nano3 && !["image/jpeg", "image/png", "image/webp"].includes(source.mimeType)) throw new Error("Nano Banana Pro 参考图仅支持 JPEG、PNG 或 WebP");
    } else if (!isPublicHttpUrl(reference)) throw new Error(label + " 参考图须为受支持的图片或公开 HTTP(S) 地址");
  }
  const size = enumParameter(typeof parameters.size === "string" ? parameters.size.toLowerCase().replace("x", ":") : parameters.size, nano3 ? NANO_BANANA_3_RATIOS : NANO_BANANA_PRO_RATIOS, "size", "auto");
  const resolution = enumParameter(typeof parameters.resolution === "string" ? parameters.resolution.toLowerCase() : parameters.resolution, nano3 ? NANO_BANANA_3_RESOLUTIONS : NANO_BANANA_PRO_RESOLUTIONS, "resolution", "1k");
  const count = nano3 && parameters.nanoBananaAction === "variants" ? parameters.nanoBananaCount : 1;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 4 || (resolution === "8k" && count !== 1)) throw new Error("多版出图仅支持 1K、2K、4K，可选 2–4 张");
  if (!nano3 && ((parameters.background !== undefined && parameters.background !== "auto") || parameters.thinking_level !== undefined)) throw new Error("Nano Banana Pro 不支持指定背景或思考程度");
  if (parameters.nsfw_check !== undefined && typeof parameters.nsfw_check !== "boolean") throw new Error("nsfw_check 必须为布尔值");
  return {
    path: "/images/generations",
    payload: {
      model: kind, prompt: input.prompt, n: count, size, resolution: resolution.toUpperCase(),
      ...(nano3 ? {
        background: enumParameter(parameters.background, ["auto", "transparent", "opaque"], "background", "auto"),
        thinking_level: enumParameter(parameters.thinking_level, NANO_BANANA_3_THINKING, "thinking_level", "medium"),
      } : {}),
      ...(parameters.nsfw_check !== undefined ? { nsfw_check: parameters.nsfw_check } : {}),
      ...(references.length ? { image_urls: referencePayload(references, encodeReferences) } : {}),
    },
    pollIntervalMs: 4_000,
    timeoutMs: 15 * 60_000,
  };
}

function buildQwenImageRequest(input: ApiMartImageInput, encodeReferences: boolean): ApiMartImageRequest {
  const parameters = input.parameters;
  if (input.maskDataUrl !== undefined || input.maskImage !== undefined || parameters.mask_url !== undefined) throw new Error("Qwen Image 3.0 不支持独立蒙版");
  const references = imageReferences(input);
  if (references.length > QWEN_IMAGE_REFERENCE_LIMIT) throw new Error(`Qwen Image 3.0 最多支持 ${QWEN_IMAGE_REFERENCE_LIMIT} 张参考图`);
  for (const reference of references) {
    if (typeof reference === "string" && !reference.startsWith("data:")) {
      if (!isPublicHttpUrl(reference)) throw new Error("Qwen Image 3.0 参考图必须使用公开图片链接或图片原件");
      continue;
    }
    const inline = typeof reference === "string" ? /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(reference) : undefined;
    const mimeType = typeof reference === "string" ? inline?.[1] : reference.mimeType;
    const bytes = typeof reference === "string" ? inline && inline[2]!.length % 4 === 0 ? Buffer.byteLength(inline[2]!, "base64") : 0 : reference.bytes.byteLength;
    if (!(QWEN_IMAGE_REFERENCE_MIMES as readonly string[]).includes(mimeType ?? "") || !bytes || bytes > QWEN_IMAGE_REFERENCE_MAX_BYTES) {
      throw new Error("Qwen Image 3.0 参考图必须为 10 MiB 以内的 JPEG、PNG、WebP、BMP、TIFF 或 GIF");
    }
  }
  const size = parameters.size === undefined || parameters.size === "auto" ? "1:1" : String(parameters.size).toLowerCase();
  const ratio = size.replace("x", ":");
  const isRatio = (QWEN_IMAGE_RATIOS as readonly string[]).includes(ratio);
  const pixels = /^([1-9]\d*)x([1-9]\d*)$/.exec(size);
  if (!isRatio && (!pixels || pixels.slice(1).some(edge => Number(edge) < QWEN_IMAGE_MIN_EDGE || Number(edge) > QWEN_IMAGE_MAX_EDGE))) {
    throw new Error("Qwen Image 3.0 需要受支持的宽高比或单边 512–2048 像素的尺寸");
  }
  const resolution = enumParameter(typeof parameters.resolution === "string" ? parameters.resolution.toUpperCase() : parameters.resolution, ["1K", "2K"], "resolution", "1K");
  if (parameters.negative_prompt !== undefined && typeof parameters.negative_prompt !== "string") throw new Error("negative_prompt 必须为文字");
  for (const key of ["nsfw_check", "prompt_extend"]) if (parameters[key] !== undefined && typeof parameters[key] !== "boolean") throw new Error(`${key} 必须为布尔值`);
  const extensionMode = parameters.prompt_extend_mode === undefined ? undefined : enumParameter(parameters.prompt_extend_mode, ["direct", "agent"], "prompt_extend_mode");
  if (extensionMode === "agent" && references.length) throw new Error("Qwen Image 3.0 图生图仅支持 direct 提示词扩写模式");
  return { path: "/images/generations", pollIntervalMs: 3000, timeoutMs: 240_000, payload: {
    model: QWEN_IMAGE_MODEL, prompt: input.prompt, n: 1, size: isRatio ? ratio : size,
    ...(isRatio ? { resolution } : {}),
    ...(references.length ? { image_urls: referencePayload(references, encodeReferences) } : {}),
    ...(parameters.negative_prompt ? { negative_prompt: parameters.negative_prompt } : {}),
    ...(parameters.nsfw_check !== undefined ? { nsfw_check: parameters.nsfw_check } : {}),
    ...(parameters.prompt_extend !== undefined ? { prompt_extend: parameters.prompt_extend } : {}),
    ...(extensionMode ? { prompt_extend_mode: extensionMode } : {}),
  } };
}
function buildMaiImageRequest(input: ApiMartImageInput, allowInlineReferences = false, encodeReferences = true): ApiMartImageRequest {
  if (!input.prompt.trim()) throw new Error("请填写图像生成或编辑描述");
  const parameters = input.parameters;
  const current = input.modelId.trim().toLowerCase() === "mai-image-2.7-flash";
  const label = current ? "MAI Image 2.7 Flash" : "MAI Image 2.6 Flash";
  if (current && input.prompt.length > 20_000) throw new Error("MAI Image 2.7 Flash 提示词最多 20000 字符");
  if (current && (parameters.web_grounding === true || parameters.auto_aspect_ratio === true)) throw new Error("MAI Image 2.7 Flash 不支持联网参考或自动画幅");
  if (current && parameters.background !== undefined && !["auto", "opaque"].includes(String(parameters.background))) throw new Error("MAI Image 2.7 Flash 不支持透明背景");
  if (current && parameters.nsfw_check !== undefined && typeof parameters.nsfw_check !== "boolean") throw new Error("nsfw_check 必须为布尔值");
  for (const key of ["quality", "style", ...(current ? [] : ["background"]), "output_format", "output_compression", "response_format", "mask_url", "maskUrl", "maskDataUrl", "moderation", "official_fallback", "officialFallback", "google_search", "googleSearch", "google_image_search", "googleImageSearch", ...(current ? [] : ["nsfw_check"])]) {
    if (parameters[key] !== undefined) throw new Error(`${label} 不支持参数 ${key}`);
  }
  if (input.maskDataUrl !== undefined || input.maskImage !== undefined) throw new Error(`${label} 不支持独立蒙版`);
  if (parameters.n !== undefined && parameters.n !== 1) throw new Error("每个 MAI 图片任务的 n 必须为 1");
  if (parameters.web_grounding !== undefined && typeof parameters.web_grounding !== "boolean") throw new Error("web_grounding 必须为布尔值");
  if (parameters.auto_aspect_ratio !== undefined && typeof parameters.auto_aspect_ratio !== "boolean") throw new Error("auto_aspect_ratio 必须为布尔值");
  const references = imageReferences(input);
  if (references.length > 5) throw new Error(`${label} 最多支持 5 张参考图`);
  for (const reference of references) {
    if (allowInlineReferences && (typeof reference !== "string" || reference.startsWith("data:"))) decodeGenerationReference(reference);
    else if (typeof reference !== "string" || !isPublicHttpUrl(reference)) throw new Error("MAI 参考图必须为公开 HTTP(S) URL；本地图片请先上传");
  }
  const payload: Record<string, unknown> = { model: current ? "mai-image-2.7-flash" : "mai-image-2.6-flash", prompt: input.prompt, n: 1,
    ...(current ? { ...(parameters.nsfw_check !== undefined ? { nsfw_check: parameters.nsfw_check } : {}), ...(parameters.background !== undefined ? { background: parameters.background } : {}) } : { web_grounding: parameters.web_grounding ?? false }) };
  if (references.length) payload.image_urls = referencePayload(references, encodeReferences);
  else {
    if (!current) payload.resolution = enumParameter(typeof parameters.resolution === "string" ? parameters.resolution.toUpperCase() : parameters.resolution, ["1K", "2K"], "resolution", "1K");
    if (parameters.width !== undefined || parameters.height !== undefined) {
      assertMaiPixelSize(parameters.width, parameters.height, current ? 4_194_304 : 2_359_296);
      payload.width = parameters.width; payload.height = parameters.height;
    } else {
      payload.size = parameters.auto_aspect_ratio === true ? "auto" : normalizeMaiSize(parameters.size, current);
      if (current && String(payload.size).includes(":")) payload.resolution = enumParameter(typeof parameters.resolution === "string" ? parameters.resolution.toUpperCase() : parameters.resolution, ["1K", "2K"], "resolution", "1K");
    }
    if (!current && parameters.auto_aspect_ratio !== undefined) payload.auto_aspect_ratio = parameters.auto_aspect_ratio;
  }
  return { path: "/images/generations", payload, pollIntervalMs: current ? 3_000 : 2_000, timeoutMs: 15 * 60_000 };
}

function assertMaiPixelSize(width: unknown, height: unknown, maxPixels = 2_359_296) {
  if (typeof width !== "number" || typeof height !== "number" || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
    || width < 768 || height < 768 || width * height > maxPixels) throw new Error(`MAI 像素尺寸每边至少 768，总像素不能超过 ${maxPixels}`);
}

function normalizeMaiSize(value: unknown, current = false) {
  if (value === undefined) return "1:1";
  if (value === "auto") { if (current) throw new Error("MAI Image 2.7 Flash 文生图不支持自动画幅，请选择比例或像素尺寸"); return "auto"; }
  if (typeof value !== "string") throw new Error("MAI size 必须为 auto、宽高比或像素尺寸");
  const pixels = /^([1-9]\d*)[x*×]([1-9]\d*)$/.exec(value);
  if (pixels) { assertMaiPixelSize(Number(pixels[1]), Number(pixels[2]), current ? 4_194_304 : 2_359_296); return `${pixels[1]}x${pixels[2]}`; }
  const ratio = /^([1-9]\d*):([1-9]\d*)$/.exec(value);
  if (ratio && Number.isSafeInteger(Number(ratio[1])) && Number.isSafeInteger(Number(ratio[2]))) {
    const aspect = Number(ratio[1]) / Number(ratio[2]);
    if (aspect >= 0.25 && aspect <= 4) return value;
  }
  throw new Error("MAI 比例必须在 1:4 到 4:1 之间");
}

/** Official Grok 2.0 is distinct from the text-only Ext endpoint contract. */
function buildGrokImageRequest(input: ApiMartImageInput, allowInlineReferences = false, encodeReferences = true): ApiMartImageRequest {
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 8000) throw new Error("Grok 2.0 图片描述不能为空，且不能超过 8000 个字符");
  const parameters = input.parameters;
  if (parameters.n !== undefined && parameters.n !== 1) throw new Error("画布已拆分批量任务，每个 Grok 图片任务的 n 必须为 1");
  if (input.maskDataUrl !== undefined || input.maskImage !== undefined) throw new Error("Grok 2.0 不支持独立蒙版参数");
  const references = imageReferences(input);
  if (references.length > 3) throw new Error("Grok 2.0 最多支持 3 张参考图");
  for (const reference of references) {
    if (allowInlineReferences && (typeof reference !== "string" || reference.startsWith("data:"))) {
      const source = decodeGenerationReference(reference);
      if (!["image/jpeg", "image/png", "image/webp"].includes(source.mimeType) || source.bytes.byteLength > 10 * 1024 * 1024) {
        throw new Error("Grok 参考图仅支持不超过 10 MiB 的 JPEG、PNG 或 WebP");
      }
    } else if (typeof reference !== "string" || !isPublicHttpUrl(reference)) throw new Error("Grok 参考图必须为公开 HTTP(S) URL；本地图片请先上传");
  }
  const payload: Record<string, unknown> = {
    model: "grok-imagine-image-2.0", prompt, n: 1,
    aspect_ratio: enumParameter(parameters.aspect_ratio !== undefined ? parameters.aspect_ratio : parameters.size, GROK_RATIOS, "aspect_ratio", "auto"),
    resolution: enumParameter(parameters.resolution, ["1k", "2k"], "resolution", "1k"),
  };
  // Quality is text-to-image only. A previous UI value must never leak into an edit request.
  if (references.length) payload.image_urls = referencePayload(references, encodeReferences);
  else payload.quality = enumParameter(parameters.quality, ["low", "medium"], "quality", "medium");
  if (parameters.nsfw_check !== undefined) {
    if (typeof parameters.nsfw_check !== "boolean") throw new Error("nsfw_check 必须为布尔值");
    payload.nsfw_check = parameters.nsfw_check;
  }
  return { path: "/images/generations", payload, pollIntervalMs: 2_000, timeoutMs: 15 * 60_000 };
}

/** These exact models have a different contract from the legacy GPT2/Nano2 aliases. */
function buildMarkImageRequest(input: ApiMartImageInput, model: MarkImageModel, allowInlineGptReferences = false, encodeReferences = true): ApiMartImageRequest {
  if (!input.prompt.trim()) throw new Error("请填写图像生成或编辑描述");
  const gpt = model !== "gemini-nano-banana-2.1";
  const gpt26 = model.startsWith("gpt-image-2.6-");
  if (gpt26 && input.prompt.length > 32_000) throw new Error("GPT-Image-2.6 图片描述不能超过 32000 个字符");
  const parameters = input.parameters;
  // Business metadata (count, tool, inputArchive, operationType, etc.) is not forwarded.
  const unsupported = ["official_fallback", "officialFallback", "nsfw_check", "google_search", "googleSearch", "google_image_search", "googleImageSearch", "midjourneySpeed", "midjourneyQuality", "mask_url", "maskUrl", "maskDataUrl"];
  // Only authorized asset bytes may create a markup_url. SVG remains deliberately excluded.
  unsupported.push("markup_url", "markup", "svg", "stream", "partial_images", "input_fidelity", "prompt_rewriter", "response_format");
  if (!gpt26) unsupported.push("complexity", "safety_identifier", "frame_count", "frame_duration_ms");
  if (!gpt) unsupported.push("quality", "background", "output_format", "output_compression", "moderation");
  for (const key of unsupported) if (parameters[key] !== undefined) throw new Error(`${model} 不支持参数 ${key}`);
  if (parameters.n !== undefined && parameters.n !== 1) throw new Error("画布已拆分批量任务，每个 APIMart 图片任务的 n 必须为 1");

  const references = imageReferences(input);
  if (gpt && references.length > 16) throw new Error(`${model} 最多支持 16 张参考图`);
  for (const reference of references) {
    if ((typeof reference !== "string" || reference.startsWith("data:")) && (!gpt || allowInlineGptReferences)) decodeGenerationReference(reference);
    else if (typeof reference !== "string" || !isPublicHttpUrl(reference)) throw new Error("参考图必须为公开 HTTP(S) URL；本地图片请先上传");
  }

  const payload: Record<string, unknown> = {
    model, prompt: input.prompt, n: 1,
    resolution: normalizeMarkResolution(parameters.resolution, gpt),
  };
  const gif = gpt26 && parameters.output_format === "gif";
  if (gif) {
    if (references.length || input.maskImage !== undefined || input.maskDataUrl !== undefined || input.markupImage !== undefined) throw new Error("GIF 仅支持文生图，不能同时使用参考图、蒙版或标注图层");
    Object.assign(payload, validateGpt26GifParameters(parameters));
  } else {
    if (parameters.frame_count !== undefined || parameters.frame_duration_ms !== undefined) throw new Error("frame_count 和 frame_duration_ms 仅适用于 GIF");
    if (parameters.size !== undefined) payload.size = normalizeMarkSize(parameters.size, gpt);
  }
  if (references.length) payload.image_urls = referencePayload(references, encodeReferences);
  if (gpt) {
    payload.quality = enumParameter(parameters.quality, ["auto", "low", "medium", "high", "xhigh", "max"], "quality", "auto");
    const defaultBackground = apimartGpt26DefaultBackground(model);
    if (defaultBackground) payload.background = defaultBackground;
    for (const [key, allowed] of Object.entries({ output_format: gpt26 ? ["png", "jpeg", "webp", "gif"] : ["png", "jpeg", "webp"], background: ["auto", "opaque", "transparent"], moderation: ["auto", "low"] })) {
      if (parameters[key] !== undefined) payload[key] = enumParameter(parameters[key], allowed, key);
    }
    const format = payload.output_format || "png";
    if (payload.background === "transparent" && format !== "png" && format !== "webp") throw new Error("透明背景仅支持 PNG 或 WebP，不能使用 JPEG 或 GIF");
    if (parameters.output_compression !== undefined) {
      const compression = parameters.output_compression;
      if (typeof compression !== "number" || !Number.isInteger(compression) || compression < 0 || compression > 100) throw new Error("output_compression 必须为 0–100 的整数");
      if (format !== "jpeg" && format !== "webp") throw new Error("output_compression 仅支持 JPEG 或 WebP");
      payload.output_compression = compression;
    }
    if (gpt26 && parameters.complexity !== undefined) payload.complexity = enumParameter(parameters.complexity, ["low", "medium", "high"], "complexity");
    if (gpt26 && parameters.safety_identifier !== undefined) {
      if (typeof parameters.safety_identifier !== "string" || parameters.safety_identifier.length > 128) throw new Error("safety_identifier 必须为最多 128 字符的文本");
      payload.safety_identifier = parameters.safety_identifier;
    }
  }
  const maskInput = input.maskImage ?? input.maskDataUrl;
  if (maskInput !== undefined) {
    if (!gpt) throw new Error("Nano 2.1 不支持独立蒙版参数");
    if (!references.length) throw new Error("蒙版编辑必须提供第一张原图");
    const mask = decodeGenerationReference(maskInput);
    if (mask.mimeType !== "image/png" || mask.bytes.byteLength >= 4 * 1024 * 1024) throw new Error("蒙版必须为小于 4MB 的 PNG Data URL");
    payload.mask_url = typeof maskInput === 'string' ? maskInput : imageDataUrl(maskInput);
  }
  if (input.markupImage !== undefined) {
    if (!gpt26) throw new Error("当前模型不支持独立标注图层");
    if (!references.length || maskInput !== undefined) throw new Error("标注编辑必须提供第一张原图，且不能同时使用蒙版");
    if (input.markupImage.mimeType !== "image/png" || !input.markupImage.bytes.byteLength || input.markupImage.bytes.byteLength > 50 * 1024 * 1024) throw new Error("标注层必须为不超过 50 MiB 的透明 PNG");
    payload.markup_url = imageDataUrl(input.markupImage);
  }
  return { path: "/images/generations", payload, pollIntervalMs: gpt ? 2_000 : 3_000, timeoutMs: 15 * 60_000 };
}

function enumParameter(value: unknown, allowed: string[], name: string, fallback?: string) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "string" || !allowed.includes(value)) throw new Error(`${name} 必须为 ${allowed.join("/")}`);
  return value;
}

function normalizeMarkResolution(value: unknown, gpt: boolean) {
  const resolution = value === undefined ? "1k" : typeof value === "string" ? value.toLowerCase() : "";
  if (!["1k", "2k", "4k"].includes(resolution)) throw new Error("resolution 仅支持 1K/2K/4K，不能用画质档位或 0.5K");
  return gpt ? resolution : resolution.toUpperCase();
}

function normalizeMarkSize(value: unknown, gpt: boolean) {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  const size = gpt ? raw : raw.replace("x", ":");
  if ((gpt ? GPT_RATIOS : GEMINI_RATIOS).has(size)) return size;
  const pixels = gpt ? /^([1-9]\d*)x([1-9]\d*)$/.exec(size) : null;
  if (pixels) {
    const width = Number(pixels[1]), height = Number(pixels[2]);
    if (width % 16 === 0 && height % 16 === 0 && Math.max(width, height) <= 3840
      && Math.max(width, height) / Math.min(width, height) <= 3 && width * height >= 655_360 && width * height <= 8_294_400) return size;
    throw new Error("GPT Image 像素尺寸须为 16 的倍数，单边不超过 3840，比例不超过 3:1，总像素为 655360–8294400");
  }
  throw new Error(`${gpt ? "GPT Image" : "Nano 2.1"} 不支持尺寸或比例 ${size}`);
}

function imageReferences(input: ApiMartImageInput): ImageReference[] { return input.sourceImages ?? input.sourceDataUrls ?? []; }

function imageDataUrl(source: ApiMartImageBytes) {
  return `data:${source.mimeType};base64,${Buffer.from(source.bytes.buffer, source.bytes.byteOffset, source.bytes.byteLength).toString('base64')}`;
}

function referencePayload(references: ImageReference[], encode: boolean) {
  // Upload-only request builders retain the original views until every upload
  // succeeds; stepApiMartImageTask replaces this field before serialization.
  return references.map(reference => typeof reference === 'string'
    ? reference.startsWith('data:') ? reference : normalizeApiMartImageUrl(reference)
    : encode ? imageDataUrl(reference) : reference);
}

function decodeGenerationReference(value: ImageReference): ApiMartImageBytes {
  if (typeof value !== 'string') { validateApiMartGenerationImage(value); return value; }
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  if (!match || match[2]!.length % 4 !== 0) throw new Error("参考图必须为有效的 JPEG/PNG/WebP/GIF Base64 Data URL");
  const bytes = Buffer.from(match[2]!, "base64");
  const source = { bytes, mimeType: match[1]! };
  validateApiMartGenerationImage(source);
  return source;
}

function assertSingleMidjourneyGeneration(prompt: string, parameters: Record<string, unknown>) {
  const nativeRepeat = /--(?:repeat|r)(?=$|[\s=:\d])/i;
  if ((parameters.repeat !== undefined && parameters.repeat !== 1)
    || nativeRepeat.test(prompt)
    || (typeof parameters.extra === "string" && nativeRepeat.test(parameters.extra))) {
    throw new Error("单次仅允许生成 1 张；请移除 Midjourney repeat 参数及 --repeat/--r 重复生成命令");
  }
}

/** Documented optional fields only; reject malformed values before the paid submission. */
export function apiMartImageOptions(parameters: Record<string, unknown>, kind: Exclude<ApiMartImageModel, MarkImageModel | GrokImageModel>) {
  const options: Record<string, unknown> = {};
  const bool = (key: string) => {
    if (parameters[key] === undefined) return;
    if (typeof parameters[key] !== "boolean") throw new Error(`${key} 必须为布尔值`);
    options[key] = parameters[key];
  };
  bool("nsfw_check");
  if (kind === "gpt-image-2" || kind === "gemini-3.1-flash-image-preview") {
    bool("official_fallback");
    if (kind === "gemini-3.1-flash-image-preview") {
      bool("google_search"); bool("google_image_search");
      if (options.google_image_search) options.google_search = true;
    }
    return options;
  }
  if (parameters.metadata !== undefined) {
    if (!parameters.metadata || typeof parameters.metadata !== "object" || Array.isArray(parameters.metadata)) throw new Error("metadata 必须为对象");
    options.metadata = parameters.metadata;
  }
  if (kind === "midjourney-blend") {
    if (parameters.dimensions !== undefined) {
      if (!["SQUARE", "PORTRAIT", "LANDSCAPE"].includes(String(parameters.dimensions))) throw new Error("dimensions 必须为 SQUARE/PORTRAIT/LANDSCAPE");
      options.dimensions = parameters.dimensions;
    }
    return options;
  }
  assertSingleMidjourneyGeneration("", parameters);
  for (const key of ["tile", "niji", "raw", "draft", "hd"]) bool(key);
  for (const key of ["version", "style", "negative_prompt", "cref", "sref", "dref", "extra"]) {
    if (parameters[key] === undefined) continue;
    if (typeof parameters[key] !== "string" || !parameters[key].trim()) throw new Error(`${key} 必须为非空文本`);
    options[key] = parameters[key];
  }
  if (parameters.midjourneyQuality !== undefined) {
    if (!["0.25", "0.5", "1", "2"].includes(String(parameters.midjourneyQuality))) throw new Error("Midjourney quality 必须为 0.25/0.5/1/2");
    options.quality = String(parameters.midjourneyQuality);
  }
  const ranges: Record<string, [number, number, boolean]> = { seed: [0, 4294967295, true], stylize: [0, 1000, true], chaos: [0, 100, true], weird: [0, 3000, true], iw: [0, 3, false], cw: [0, 100, true], sw: [0, 1000, true], dw: [0, 100, false], stop: [10, 100, true] };
  for (const [key, [min, max, integer]] of Object.entries(ranges)) {
    const value = parameters[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) throw new Error(`${key} 必须为 ${min}–${max} 范围内的${integer ? "整数" : "数值"}`);
    options[key] = value;
  }
  return options;
}

/** Only an explicit provider terminal failure is safe to settle as a failed task. */
export class ApiMartImageProviderFailure extends Error {
  readonly code = "PROVIDER_TERMINAL_FAILURE";
}

export class ApiMartImageTaskPending extends Error {
  constructor(public readonly nextPollMs = 2_000, public readonly queryFailure?: { code: string; httpStatus?: number }, public readonly confirmInputDownloadFailure = false) {
    super(queryFailure ? "图片状态暂时无法确认，等待查询原任务" : "图片仍在生成，等待下一次状态查询");
  }
}

/** A known task's GET was inconclusive, not a failed or unsubmitted generation. */
export class ApiMartImageQueryRetryable extends Error {
  constructor(message: string, readonly code: string, readonly nextPollMs: number, readonly httpStatus?: number, options?: ErrorOptions) {
    // Keep transport diagnostics private in the standard non-enumerable cause;
    // callers persist only the safe outer code/status, never the cause itself.
    super(message, options);
  }
}

export type ApiMartImageTaskInput = ApiMartImageInput & {
  inlineOwnedReferences?: boolean;
  baseUrl: string;
  apiKey: string;
  /** Stable local task UUID; Grok requires it before a new paid submission. */
  submissionKey?: string;
  imageHook?:{webhook:string;webhook_secret:string};
  upstreamTaskId?: string | null;
  submissionStarted?: boolean;
  /** Persisted original submission time; never the current execution/resume time. */
  submissionStartedAt?: string | Date | null;
  /** Durable worker deadline; queued retries never extend this observation window. */
  pollDeadlineAt?: string | Date | null;
  inputDownloadRecheckScheduled?: boolean;
  beforeSubmit?: () => void | Promise<void>;
  onSubmitted?: (taskId: string) => void | Promise<void>;
};

type ImageRuntime = {
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
};

export type ApiMartImageTaskStep =
  | { status: "pending"; upstreamTaskId: string; nextPollMs: number; confirmInputDownloadFailure?: true }
  | { status: "completed"; upstreamTaskId: string; urls: string[]; manifest?: Seedream55Manifest };

/** One paid submission OR one status query; durable workers schedule the next step. */
export async function stepApiMartImageTask(input: ApiMartImageTaskInput, runtime: ImageRuntime = {}): Promise<ApiMartImageTaskStep> {
  if (!input.apiKey.trim()) throw new Error("APIMart 服务端 API Key 未配置");
  const kind = apiMartImageModel(input.modelId);
  if (!kind) throw new Error(`不支持的 APIMart 图片模型：${input.modelId}`);
  if (input.markupImage && !kind.startsWith("gpt-image-2.6-")) throw new Error("当前模型不支持独立标注图层");
  const baseUrl = input.baseUrl.replace(/\/+$/, "");
  const queryHeaders: Record<string, string> = { authorization: `Bearer ${input.apiKey}` };
  if (kind === "grok-imagine-image-2.0") {
    queryHeaders.accept = "application/json";
    queryHeaders["x-apimart-response-version"] = GROK_RESPONSE_VERSION;
  }
  const headers: Record<string, string> = { ...queryHeaders, "content-type": "application/json" };
  const poll = runtime.fetch || fetch;
  const wait = runtime.sleep || sleep;
  let taskId = input.upstreamTaskId?.trim();
  let pollIntervalMs = kind === "seedream-5-5" ? seedream55PollInterval(input.submissionStartedAt, runtime.now?.()) : kind === "gemini-nano-banana-2.1" || kind === "mai-image-2.7-flash" || kind === QWEN_IMAGE_MODEL ? 3_000 : isNanoBananaImageModel(kind) ? 4_000 : 2_000;
  if (!taskId) {
    if (input.submissionStarted) throw new Error("图片提交状态未知；为避免重复收费，不会自动重新提交，请核查上游任务");
    if (kind === "grok-imagine-image-2.0") {
      if (typeof input.submissionKey !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.submissionKey)) {
        throw new Error("Grok 2.0 必须使用已持久化的任务 UUID 作为 submissionKey");
      }
      headers["idempotency-key"] = input.submissionKey;
    }
    // Validate ALL parameters and local reference bytes before the first upload.
    const references = imageReferences(input);
    const inline = input.inlineOwnedReferences && acceptsInlineEditReferences(input.modelId, baseUrl)
      && references.length > 0 && references.every(ref => typeof ref !== "string")
      && references.reduce((sum, ref) => sum + ref.bytes.byteLength,
        (input.maskImage?.bytes.byteLength ?? 0) + (input.markupImage?.bytes.byteLength ?? 0)) <= APIMART_IMAGE_MAX_BYTES;
    const uploadsReferences = !inline && (isMarkImageModel(kind) || isMaiImageModel(kind) || kind === "midjourney-blend" || kind === "grok-imagine-image-2.0");
    const sources = references.map(reference => uploadsReferences && typeof reference === 'string' && reference.startsWith('data:') ? decodeGenerationReference(reference) : reference);
    const preparedInput = { ...input, sourceImages: sources };
    const request = isMarkImageModel(kind) ? buildMarkImageRequest(preparedInput, kind, true, Boolean(inline))
      : isMaiImageModel(kind) ? buildMaiImageRequest(preparedInput, true, Boolean(inline))
      : kind === "grok-imagine-image-2.0" ? buildGrokImageRequest(preparedInput, true, false) : buildImageRequest(preparedInput, !uploadsReferences);
    if (uploadsReferences && sources.length) {
      request.payload.image_urls = await uploadApiMartImageReferences(sources, baseUrl, input.apiKey, runtime);
    }
    pollIntervalMs = request.pollIntervalMs;
    const hook=request.path==="/images/generations"&&kind.startsWith("gpt-image-2.")?input.imageHook:undefined;
    if(hook)Object.assign(request.payload,hook,{language:"zh"});
    // Persist the intent immediately before the paid POST. Never retry a POST here.
    await input.beforeSubmit?.();
    const submitImage = runtime.fetch || ((url: string, init: RequestInit) => fetchApiMartImageSubmission(url, init, input.submissionKey));
    const submit = await submitImage(`${baseUrl}${request.path}`, {
      method: "POST", headers, body: JSON.stringify(request.payload), redirect: "error", signal: AbortSignal.timeout(180_000),
    });
    if (!submit.ok) {
      const detail=await providerMessage(submit,input.apiKey);
      const message = `APIMart 图片任务提交失败：${submit.status} ${hook?detail.replaceAll(hook.webhook_secret,"[redacted]"):detail}`;
      if (submit.status === 429 && !submit.redirected) throw Object.assign(new ProviderSubmissionRejected(message, submit), { code: "PROVIDER_SUBMISSION_HTTP_ERROR" });
      throw Object.assign(!submit.redirected && isDefinitiveSubmissionRejection(submit.status) ? new ApiMartImageProviderFailure(message) : new Error(message), { code: "PROVIDER_SUBMISSION_HTTP_ERROR", httpStatus: submit.status });
    }
    taskId = readTaskId(await submit.json());
    if (!taskId) throw Object.assign(new Error("APIMart 图片任务未返回 task_id；请核查上游状态，不会自动重新提交"), { code: "PROVIDER_TASK_ID_MISSING" });
    // A failed persistence callback must stop before GET; the caller retains the submission intent.
    await input.onSubmitted?.(taskId);
    return { status: "pending", upstreamTaskId: taskId, nextPollMs: pollIntervalMs };
  }

  const now = runtime.now?.() ?? Date.now();
  const nextQueryMs = Math.max(10_000, apiMartPollIntervalMs(input.submissionStartedAt, pollIntervalMs, now));
  const deadline = input.pollDeadlineAt ? new Date(input.pollDeadlineAt).getTime() : undefined;
  if (deadline !== undefined && (!Number.isFinite(deadline) || deadline <= now)) {
    throw Object.assign(new Error("APIMart 图片任务状态查询超时；可恢复查询原任务，不会重新生成"), { code: "PROVIDER_POLL_TIMEOUT" });
  }
  let statusResponse: Response;
  try {
    statusResponse = await queryProviderTaskStatus(`${baseUrl}/tasks/${encodeURIComponent(taskId)}?language=zh`, queryHeaders, {
      fetch: poll, sleep: wait,
      // Durable workers retry through their delayed queue, not a second inner
      // loop that could continue issuing GETs beyond the original deadline.
      ...(deadline === undefined ? {} : { maxAttempts: 1, timeoutMs: Math.min(60_000, deadline - now) }),
    });
  } catch (cause) {
    throw new ApiMartImageQueryRetryable("APIMart 图片任务状态查询暂时中断", "PROVIDER_POLL_NETWORK_ERROR", nextQueryMs, undefined, { cause });
  }
  if (!statusResponse.ok) {
    const message = `APIMart 图片任务状态查询失败：${statusResponse.status} ${await providerMessage(statusResponse, input.apiKey)}`;
    if (statusResponse.status === 408 || statusResponse.status === 429 || statusResponse.status >= 500) {
      throw new ApiMartImageQueryRetryable(message, "PROVIDER_POLL_HTTP_ERROR", nextQueryMs, statusResponse.status);
    }
    // In particular, 400 not-found/expired says nothing about past generation
    // or billing. Keep it paused for reconciliation, never refund or replay it.
    throw Object.assign(new Error(message), { code: "PROVIDER_POLL_HTTP_ERROR", httpStatus: statusResponse.status });
  }
  let statusPayload: unknown;
  try { statusPayload = await statusResponse.json(); }
  catch { throw new ApiMartImageQueryRetryable("APIMart 图片任务状态响应暂时无法读取", "PROVIDER_POLL_RESPONSE_INVALID", nextQueryMs); }
  const status = readStatus(statusPayload);
  if (status === "failed" && isReferenceDownloadFailure(statusPayload)) {
    if (!input.inputDownloadRecheckScheduled) return {status:"pending",upstreamTaskId:taskId,nextPollMs:3_000,confirmInputDownloadFailure:true};
    throw Object.assign(new ApiMartImageProviderFailure("供应商未能读取参考图，复查原任务后仍为失败；未重新提交生成。"),{referenceDownloadConfirmed:true});
  }
  if (IMAGE_FAILURE_STATUSES.has(status)) throw new ApiMartImageProviderFailure(redactProviderCredential(readFailureMessage(statusPayload), input.apiKey) || "APIMart 图片任务失败");
  if (status === "completed") {
    if (kind === "seedream-5-5") {
      const manifest = parseSeedream55Manifest(statusPayload, input.parameters.layer_decomposition === true);
      return { status: "completed", upstreamTaskId: taskId, urls: manifest.items.map(item => item.url), manifest };
    }
    const outputs = readOutputUrls(statusPayload);
    if (!outputs.length) throw new ApiMartImageQueryRetryable("APIMart 图片任务完成但暂时没有结果图片；将查询原任务，不会重新生成", "PROVIDER_RESULT_MISSING", nextQueryMs);
    if ((isMarkImageModel(kind) || isMaiImageModel(kind) || kind === "midjourney-blend" || kind === "grok-imagine-image-2.0") && outputs.some(url => !isPublicHttpUrl(url))) throw Object.assign(new Error("APIMart 图片任务返回了无效结果地址；可恢复查询原任务，不会重新生成"), { code: "PROVIDER_RESULT_URL_INVALID" });
    return { status: "completed", upstreamTaskId: taskId, urls: outputs };
  }
  if (!IMAGE_STATUSES.has(status)) throw new ApiMartImageQueryRetryable("APIMart 返回了暂时无法识别的任务状态；将继续查询原任务", "PROVIDER_STATUS_INVALID", nextQueryMs);
  return { status: "pending", upstreamTaskId: taskId, nextPollMs: kind === "seedream-5-5" ? seedream55PollInterval(input.submissionStartedAt, runtime.now?.()) : apiMartPollIntervalMs(input.submissionStartedAt, pollIntervalMs, runtime.now?.()) };
}

/** Stop claiming new references after failure, but drain every upload already started. */
async function uploadApiMartImageReferences(sources: ImageReference[], baseUrl: string, apiKey: string, runtime: ImageRuntime) {
  const references = new Array<string>(sources.length);
  let nextIndex = 0, failed = false;
  let firstFailure: unknown;
  const uploadNext = async () => {
    while (!failed && nextIndex < sources.length) {
      const index = nextIndex++, source = sources[index]!;
      try {
        references[index] = typeof source !== 'string' || source.startsWith("data:")
          ? await uploadApiMartImage({ baseUrl, apiKey, ...decodeGenerationReference(source), purpose: "image" }, { fetch: runtime.fetch, sleep:runtime.sleep, shouldRetry:() => !failed })
          : normalizeApiMartImageUrl(source);
      } catch (error) {
        if (!failed) { failed = true; firstFailure = error; }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, sources.length) }, uploadNext));
  if (failed) throw firstFailure;
  return references;
}

/** Demo/single-request callers retain the blocking convenience API. */
export async function runApiMartImageTask(input: ApiMartImageTaskInput, runtime: ImageRuntime = {}): Promise<string[]> {
  const wait = runtime.sleep || sleep;
  let result = await stepApiMartImageTask(input, runtime);
  let recheckScheduled = input.inputDownloadRecheckScheduled;
  const deadline = Date.now() + 15 * 60_000;
  while (result.status === "pending" && Date.now() < deadline) {
    recheckScheduled ||= result.confirmInputDownloadFailure;
    await wait(result.nextPollMs);
    result = await stepApiMartImageTask({ ...input, upstreamTaskId: result.upstreamTaskId, submissionStarted: true, inputDownloadRecheckScheduled:recheckScheduled }, runtime);
  }
  if (result.status === "completed") return result.urls;
  throw Object.assign(new Error("APIMart 图片任务状态查询超时；可恢复查询原任务，不会重新生成"), { code: "PROVIDER_POLL_TIMEOUT" });
}

function normalizeModelId(kind: ApiMartImageModel, modelId: string) {
  if (kind === "gpt-image-2") return "gpt-image-2";
  if (kind === "midjourney" || kind === "midjourney-blend") return "midjourney";
  return ["nano-banana-2", "gemini-3.1-flash-image-preview-official"].includes(modelId.trim()) ? "gemini-3.1-flash-image-preview-official" : "gemini-3.1-flash-image-preview";
}

function normalizeAspect(value: unknown, kind: ApiMartImageModel) {
  const raw = String(value || "1:1").toLowerCase();
  if (kind === "gpt-image-2" && (GPT_RATIOS.has(raw) || /^[1-9]\d*x[1-9]\d*$/.test(raw))) return raw;
  if (kind === "gemini-3.1-flash-image-preview" && GEMINI_RATIOS.has(raw)) return raw;
  if (kind.startsWith("midjourney") && /^[1-9]\d*:[1-9]\d*$/.test(raw)) return raw;
  throw new Error(`${kind} 不支持尺寸或比例 ${raw}，请按当前模型的参数面板重新选择`);
}

function validateInlineReferences(references: ImageReference[], kind: ApiMartImageModel) {
  const perImage = kind === "gpt-image-2" ? 20 * 1024 * 1024 : kind === "gemini-3.1-flash-image-preview" ? 10 * 1024 * 1024 : 12 * 1024 * 1024;
  let totalBytes = 0;
  for (const reference of references) {
    if (typeof reference !== 'string') {
      if (kind === "gemini-3.1-flash-image-preview" && !["image/jpeg", "image/png", "image/webp"].includes(reference.mimeType)) throw new Error("Gemini 参考图仅支持 JPEG、PNG 或 WebP");
      totalBytes += reference.bytes.byteLength;
      if (reference.bytes.byteLength > perImage) throw new Error(`单张参考图超过 ${perImage / 1024 / 1024} MB，请压缩后重试`);
      continue;
    }
    if (!reference.startsWith("data:")) continue;
    const match = reference.match(/^data:([^;,]+);base64,(.*)$/s);
    if (!match) throw new Error("参考图必须为完整的 base64 Data URI");
    if (kind === "gemini-3.1-flash-image-preview" && !["image/jpeg", "image/png", "image/webp"].includes(match[1]!)) throw new Error("Gemini 参考图仅支持 JPEG、PNG 或 WebP");
    const bytes = Buffer.byteLength(match[2]!, "base64");
    totalBytes += bytes;
    if (bytes > perImage) throw new Error(`单张参考图超过 ${perImage / 1024 / 1024} MB，请压缩后重试`);
  }
  if (kind === "gpt-image-2" && totalBytes > 256 * 1024 * 1024) throw new Error("GPT-Image-2 参考图总大小不能超过 256 MB");
}

function normalizeMidjourneySpeed(value: unknown) {
  const speed = String(value || "relax").toLowerCase();
  return speed === "fast" || speed === "turbo" ? speed : "relax";
}

function normalizeGptResolution(value: unknown) {
  const resolution = value === undefined ? "1k" : typeof value === "string" ? value.toLowerCase() : "";
  if (!["1k", "2k", "4k"].includes(resolution)) throw new Error("GPT Image 2 resolution 仅支持 1K/2K/4K");
  return resolution;
}

function normalizeGeminiResolution(value: unknown) {
  const resolution = value === undefined ? "1k" : typeof value === "string" ? value.toLowerCase() : "";
  if (!["0.5k", "1k", "2k", "4k"].includes(resolution)) throw new Error("Gemini resolution 仅支持 0.5K/1K/2K/4K");
  if (resolution === "0.5k") return "0.5K";
  if (resolution === "2k") return "2K";
  if (resolution === "4k") return "4K";
  return "1K";
}

function readTaskId(value: unknown) {
  const record = object(value);
  const data = record.data;
  const first = Array.isArray(data) ? object(data[0]) : object(data);
  return string(first.task_id) || string(first.id) || string(record.task_id) || string(record.id);
}

function readStatus(value: unknown) {
  const record = object(value);
  return (string(object(record.data).status) || string(record.status) || "").toLowerCase();
}

function readOutputUrls(value: unknown): string[] {
  const record = object(value);
  const data = object(record.data);
  const result = object(data.result ?? record.result);
  const images = Array.isArray(result.images) ? result.images : [];
  return images.flatMap((image) => {
    const url = object(image).url;
    return Array.isArray(url) ? url.filter((item): item is string => typeof item === "string" && item.length > 0) : typeof url === "string" ? [url] : [];
  });
}

function isReferenceDownloadFailure(value: unknown) {
  const root=object(value), data=object(root.data);
  const code=string(object(data.error).code) || string(object(root.error).code) || string(data.error_code);
  return code?.toLowerCase() === "input_image_download" || /\binput_image_download\b|(?:failed|unable) to (?:download|fetch) (?:the |an? )?(?:first |\d+\w* )?input image\b|输入媒体地址读取失败|(?:输入图(?:片)?|参考图(?:片)?)(?:地址)?(?:无法访问|下载失败|读取失败)|未能下载第.{0,4}张输入图/i.test(readFailureMessage(value) || "");
}

function readFailureMessage(value: unknown) {
  const record = object(value);
  return string(object(object(record.data).error).message) || string(object(record.error).message) || string(object(record.data).message) || string(record.message);
}

function redactProviderCredential(value: string, apiKey: string) {
  value = value.replace(/data:image\/[\w.+-]+;base64,[a-z0-9+/=]*/gi, "[image]");
  // Redact before truncation so a secret crossing the length boundary cannot leak a prefix.
  const variants = [...new Set([apiKey, encodeURIComponent(apiKey), JSON.stringify(apiKey).slice(1, -1)])]
    .filter(Boolean).sort((left, right) => right.length - left.length);
  for (const secret of variants) value = value.split(secret).join("[redacted]");
  // Provider-image grants are 64 hex characters and may be echoed without their
  // URL, including on later polls that no longer carry references. Treat this
  // shape as secret even when percent/JSON-escaped; leave other diagnostics intact.
  value = value.replace(/(?:[a-f0-9]|%(?:3[0-9]|[46][1-6])|\\u00(?:3[0-9]|[46][1-6])){64,}/gi, "[redacted]");
  return value.slice(0, 500);
}

async function providerMessage(response: Response, apiKey: string) {
  const body = await response.json().catch(() => null);
  return redactProviderCredential(readFailureMessage(body), apiKey) || "上游服务拒绝了请求";
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function string(value: unknown) {
  return typeof value === "string" ? value : "";
}

function sleep(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}
