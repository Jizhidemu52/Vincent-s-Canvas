import { fetchProviderSubmission, readProviderSubmissionDiagnostics } from "./provider-submission-transport";
import type { GenerationTiming, GenerationTimingStage } from "./generation-timing";
import { openAiImageParameters, type OpenAiImageParameters } from "./openai-image-parameters";
import { inlineProviderImageDataUrl, providerImageMimeType } from "./provider-image-result";
import { ProviderSubmissionRejected, isDefinitiveSubmissionRejection } from "./provider-submission-policy";
import { readBoundedImage } from "./seedream55-reference";
export { normalizeOpenTokenImageSize } from "./openai-image-parameters";

export type OpenTokenReferenceImage = {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
};

const openTokenImageModelIds = ["gpt-image-2", "gpt-image-2.5-flare", "gpt-image-2.5-sunburst", "gemini-3.1-flash-image"] as const;
const adobe88ApiImageModelIds = ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"] as const;
const native88ApiImageModelIds = ["gemini-nano-banana-2.1", "gemini-nano-banana-3", "gemini-3-pro-image"] as const;
export type OpenTokenImageModel = typeof openTokenImageModelIds[number] | typeof native88ApiImageModelIds[number] | typeof adobe88ApiImageModelIds[number];
export function isOpenTokenImageModel(value: unknown): value is OpenTokenImageModel {
  return openTokenImageModelIds.some(modelId => modelId === value) || native88ApiImageModelIds.some(modelId => modelId === value) || adobe88ApiImageModelIds.some(modelId => modelId === value);
}
export const OPENAI_IMAGE_TIMEOUT_MS = 600_000;

export function is88ApiImageGateway(baseUrl: string): boolean {
  return /^https:\/\/(?:api|us)\.88api\.net(?::443)?(?:\/v1)?\/?$/i.test(baseUrl);
}

export function is88ApiImageResultUrl(value: string): boolean {
  if (value.length > 8192) return false;
  try {
    const url = new URL(value);
    return url.origin === "https://assets.88api.net" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export async function download88ApiImageResult(url: string): Promise<string> {
  if (!is88ApiImageResultUrl(url)) throw new Error("88API 返回了未确认的图片地址");
  const image = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120_000) });
  if (!image.ok || !image.body) {
    await image.body?.cancel().catch(() => undefined);
    throw Object.assign(new Error("88API 原图下载失败"), { code: "RESULT_DOWNLOAD_HTTP_ERROR", httpStatus: image.status });
  }
  const bytes = await readBoundedImage(image.body, 64 * 1024 * 1024);
  const mimeType = providerImageMimeType(bytes, "");
  if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) throw new Error("88API 原图格式不受支持");
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

export function is88ApiImageReceiptUncertain(error: unknown): boolean {
  const phase = readProviderSubmissionDiagnostics(error)?.phase;
  if (phase === "http_started" || phase === "response") return true;
  if (!(error instanceof Error)) return false;
  if (error.cause instanceof Error && error.cause.name === "TimeoutError") return true;
  const { httpStatus } = error as Error & { httpStatus?: number };
  return typeof httpStatus === "number" && httpStatus >= 500 && httpStatus <= 599;
}

export type OpenTokenImageInput = OpenAiImageParameters & {
  baseUrl: string;
  apiKey: string;
  modelId?: OpenTokenImageModel;
  prompt: string;
  resolution?: string;
  references?: OpenTokenReferenceImage[];
  mask?: OpenTokenReferenceImage;
};

export type OpenTokenImageRequest = {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body?: OpenAiImageParameters & {
    model: OpenTokenImageModel;
    prompt: string;
    n: 1;
  };
  form?: FormData;
  geminiBody?: {
    contents: Array<{ role: "user"; parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> }>;
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"];
      imageConfig: { aspectRatio?: string; imageSize: "1K" | "2K" | "4K" };
    };
  };
};

export function buildOpenTokenImageRequest(input: OpenTokenImageInput): OpenTokenImageRequest {
  const rawBaseUrl = input.baseUrl.replace(/\/$/, "");
  const baseUrl = is88ApiImageGateway(rawBaseUrl) && !/\/v1$/i.test(rawBaseUrl) ? rawBaseUrl + "/v1" : rawBaseUrl;
  const references = input.references || [];
  const modelId = input.modelId || "gpt-image-2";
  const is88apiGateway = is88ApiImageGateway(baseUrl);
  const is88api = is88apiGateway && modelId.startsWith("gpt-image-");
  const isNative88ApiModel = native88ApiImageModelIds.some(id => id === modelId);
  const headers = { authorization: `Bearer ${input.apiKey}` };
  if (is88apiGateway && (modelId === "gemini-3.1-flash-image" || isNative88ApiModel)) {
    if (input.mask) throw new Error("88API Gemini 图片模型不支持蒙版");
    if (references.length > (modelId === "gemini-nano-banana-2.1" ? 6 : 14))
      throw new Error("参考图数量超过 88API Gemini 模型支持的上限");
    const aspectRatio = String(input.size || "auto").trim();
    if (aspectRatio !== "auto" && !["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"].includes(aspectRatio))
      throw new Error("88API Gemini 请用宽高比，例如 1:1 或 16:9");
    const imageSize = input.resolution?.trim().toUpperCase() || "1K";
    if (imageSize !== "1K" && imageSize !== "2K" && imageSize !== "4K") throw new Error("88API Gemini 仅支持 1K、2K、4K");
    return {
      url: `${baseUrl.replace(/\/v1$/i, "")}/v1beta/models/${modelId}:generateContent`,
      method: "POST",
      headers: { "x-goog-api-key": input.apiKey, "content-type": "application/json" },
      geminiBody: {
        contents: [{ role: "user", parts: [{ text: input.prompt }, ...references.map(reference => ({
          inlineData: { mimeType: reference.mimeType, data: Buffer.from(reference.bytes).toString("base64") },
        }))] }],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"],
          imageConfig: { ...(aspectRatio === "auto" ? {} : { aspectRatio }), imageSize },
        },
      },
    };
  }
  if (!is88api && adobe88ApiImageModelIds.some(id => id === modelId)) throw new Error("此图片模型需要使用已配置的 88API 线路");
  if (isNative88ApiModel) throw new Error("此 Gemini 图片模型需要使用已配置的 88API 线路");
  if (input.mask && !references.length) throw new Error("蒙版编辑必须提供原图");
  if (input.mask && modelId === "gemini-3.1-flash-image") throw new Error("当前模型没有已确认的蒙版编辑接口");
  const parameters = openAiImageParameters(input, modelId);
  if (is88api) {
    if (input.mask || parameters.background === "transparent")
      throw new Error("88API 普通版图片模型不支持蒙版及透明背景");
    if (parameters.output_format && parameters.output_format !== "png")
      throw new Error("88API 普通版图片模型只支持默认输出格式");
    if (parameters.quality === "xhigh" || parameters.quality === "max")
      throw new Error("88API 普通版图片模型仅支持低、中、高画质");
    if (references.length > (modelId === "gpt-image-2" ? 4 : 10))
      throw new Error("参考图数量超过 88API 当前模型支持的上限");
    if (parameters.quality === "auto") parameters.quality = "low";
    delete parameters.background;
    delete parameters.output_format;
  }
  if (references.length) {
    const form = new FormData();
    form.set("model", modelId);
    form.set("prompt", input.prompt);
    form.set("n", "1");
    if (is88api) form.set("response_format", "url");
    for (const [key, value] of Object.entries(parameters)) form.set(key, String(value));
    for (const reference of references) {
      const bytes = new Uint8Array(reference.bytes).buffer;
      form.append(is88api ? "image[]" : "image", new Blob([bytes], { type: reference.mimeType }), reference.filename);
    }
    if (input.mask) form.set("mask", new Blob([new Uint8Array(input.mask.bytes).buffer], { type: input.mask.mimeType }), input.mask.filename);
    return { url: `${baseUrl}/images/edits`, method: "POST", headers, form };
  }
  return {
    url: `${baseUrl}/images/generations`,
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: {
      model: modelId,
      prompt: input.prompt,
      n: 1,
      ...parameters,
    },
  };
}

export function parseOpenTokenImageResponse(value: unknown): { url: string } | { base64: string } {
  const data = value && typeof value === "object" && "data" in value && Array.isArray(value.data) ? value.data : [];
  const first = data[0];
  if (first && typeof first === "object" && "url" in first && typeof first.url === "string" && first.url)
    return { url: first.url };
  if (first && typeof first === "object" && "b64_json" in first && typeof first.b64_json === "string" && first.b64_json)
    return { base64: first.b64_json };
  throw new Error("OpenToken did not return an image");
}

export function openTokenErrorMessage(value: unknown) {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const error = record.error && typeof record.error === "object" && !Array.isArray(record.error) ? record.error as Record<string, unknown> : {};
  return typeof error.message === "string" && error.message.trim()
    ? error.message
    : typeof record.message === "string" && record.message.trim()
      ? record.message
      : "";
}

export async function runOpenTokenImage(
  input: OpenTokenImageInput,
  timing?: GenerationTiming,
  saveReceipt?: (url: string, requestId?: string) => void | Promise<void>,
  beforeSubmit?: () => Promise<void>,
  onInlineResult?: (result: { base64: string; mimeType: string }) => Promise<void>,
): Promise<string> {
  if (!input.apiKey.trim()) throw new Error("OpenToken API key is not configured");
  const measure = async <T>(stage: GenerationTimingStage, action: () => Promise<T> | T) => timing ? timing.measure(stage, action) : action();
  const request = await measure("prepare", () => buildOpenTokenImageRequest(input));
  await beforeSubmit?.();
  const response = await measure("provider_request", () => fetchProviderSubmission(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.form || JSON.stringify(request.geminiBody || request.body),
    signal: AbortSignal.timeout(OPENAI_IMAGE_TIMEOUT_MS),
  }).catch((error) => {
    throw new Error(`OpenToken image submission transport failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }));
  const expects88ApiUrl = is88ApiImageGateway(input.baseUrl) && !request.geminiBody;
  const result = await measure("provider_response", async () => {
    if (!response.ok) {
      if (beforeSubmit) {
        await response.body?.cancel().catch(() => undefined);
        const message = `备用生图服务请求失败（HTTP ${response.status}）`;
        throw !response.redirected && isDefinitiveSubmissionRejection(response.status)
          ? new ProviderSubmissionRejected(message, response) : new Error(message);
      }
      const message = openTokenErrorMessage(await response.json().catch(() => null));
      throw Object.assign(new Error(`OpenToken image request failed: ${response.status}${message ? `: ${message}` : ""}`), { code: "PROVIDER_SUBMISSION_HTTP_ERROR", httpStatus: response.status });
    }
    const data = await response.json();
    if (request.geminiBody) {
      const candidates = data as { candidates?: Array<{ content?: { parts?: Array<{
        inlineData?: { mimeType?: string; data?: string };
        inline_data?: { mime_type?: string; data?: string };
      }> } }> };
      for (const candidate of candidates.candidates || []) {
        for (const part of candidate.content?.parts || []) {
          const bytes = part.inlineData?.data || part.inline_data?.data;
          const mimeType = part.inlineData?.mimeType || part.inline_data?.mime_type;
          if (bytes && mimeType?.startsWith("image/")) return { base64: bytes, mimeType };
        }
      }
      throw new Error("88API Gemini 未返回图片");
    }
    const parsed = parseOpenTokenImageResponse(data);
    if (expects88ApiUrl && "url" in parsed && !is88ApiImageResultUrl(parsed.url))
      throw new Error("88API returned an unrecognized result URL");
    return parsed;
  }).catch((error) => {
    if (!expects88ApiUrl || !response.ok) throw error;
    throw Object.assign(new Error("88API could not confirm the image result", { cause: error }), { phase: "response", code: "PROVIDER_RESULT_MISSING" });
  });
  if ("base64" in result) {
    const hintedMime = "mimeType" in result && result.mimeType
      ? result.mimeType : `image/${request.body?.output_format || request.form?.get("output_format") || "png"}`;
    const url = inlineProviderImageDataUrl(result.base64, hintedMime);
    await onInlineResult?.({ base64: result.base64, mimeType: url.slice(5, url.indexOf(";")) });
    return url;
  }
  if (expects88ApiUrl) {
    const requestId = response.headers.get("x-oneapi-request-id") || response.headers.get("x-request-id") || "";
    await saveReceipt?.(result.url, /^[A-Za-z0-9_-]{8,128}$/.test(requestId) ? requestId : undefined);
    return measure("result_download", () => download88ApiImageResult(result.url));
  }
  const download = async () => {
    const image = await fetch(result.url, { signal: AbortSignal.timeout(120_000) }).catch((error) => {
      throw new Error(`OpenToken image result download transport failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    });
    if (!image.ok) throw new Error(`OpenToken image download failed: ${image.status}`);
    const bytes = Buffer.from(await image.arrayBuffer());
    const mimeType = providerImageMimeType(bytes, image.headers.get("content-type")?.split(";")[0]);
    return `data:${mimeType};base64,${bytes.toString("base64")}`;
  };
  return /^https?:\/\//i.test(result.url) ? measure("result_download", download) : download();
}
