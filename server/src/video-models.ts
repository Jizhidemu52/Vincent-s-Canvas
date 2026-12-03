import { isApiMartImageMimeType, isPublicHttpUrl } from "./apimart-upload";
import { buildKlingRequest, klingRatios, validateKlingMedia } from "./kling-video";
import { parseVideoSeed } from "../../shared/video-output";
import { isSeedanceVideoModel } from "../../shared/video-model-identity";

export const supportedVideoModelIds = [
  "MiniMax-H3",
  "doubao-seedance-2.5",
  "seedance-2-5-flash",
  "gemini-omni-1.2-flash",
  "wan2.7",
  "happyhorse-1.1",
  "magi-2",
  "kling-v4-flash",
] as const;

export type SupportedVideoModelId = (typeof supportedVideoModelIds)[number];

export type VideoModelCapability = {
  model: SupportedVideoModelId;
  seconds: readonly [number, number];
  resolutions: readonly string[];
  sizes: readonly string[];
  minImages: number;
  maxImages: number;
  firstFrameRequired: boolean;
  /** Whether the channel exposes a generate_audio toggle; not whether output has native sound. */
  supportsAudio: boolean;
  supportsWatermark: boolean;
};

export type ProviderVideoSource = {
  mimeType: string;
  bytes: Uint8Array;
  /** A short-lived URL the upstream provider can retrieve directly. */
  publicUrl?: string;
  byteSize?: number;
  durationMs?: number;
  width?: number;
  height?: number;
  fps?: number;
};

export type VideoMode = "auto" | "text" | "first-frame" | "last-frame" | "first-last-frame" | "reference" | "edit" | "extend";

export type VideoProviderParameters = {
  seconds?: unknown;
  duration?: unknown;
  audioSetting?: unknown;
  size?: unknown;
  resolution?: unknown;
  watermark?: unknown;
  generateAudio?: unknown;
  happyHorseMode?: unknown;
  videoMode?: unknown;
  seed?: unknown;
  outputFormat?: unknown;
  enhancePrompt?: unknown;
  nsfwCheck?: unknown;
};

export type ProviderVideoRequest = {
  body: Record<string, unknown>;
  billingSeconds?: number;
  billingSku?: string;
  duration: number;
  resolution: string;
  size: string;
  mode: Exclude<VideoMode, "auto">;
};

const standardRatios = ["16:9", "9:16", "1:1", "4:3", "3:4"] as const;
const miniMaxRatios = ["21:9", ...standardRatios] as const;
const seedanceRatios = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"] as const;

export const videoModelCapabilities: Record<SupportedVideoModelId, VideoModelCapability> = {
  "kling-v4-flash": {
    model: "kling-v4-flash", seconds: [3, 20], resolutions: ["720p"], sizes: klingRatios,
    minImages: 0, maxImages: 10, firstFrameRequired: false, supportsAudio: false, supportsWatermark: false,
  },
  "magi-2": {
    model: "magi-2",
    seconds: [4, 30],
    resolutions: ["1080p"],
    sizes: [...standardRatios, "21:9"],
    minImages: 0,
    maxImages: 10,
    firstFrameRequired: false,
    supportsAudio: true,
    supportsWatermark: false,
  },
  "MiniMax-H3": {
    model: "MiniMax-H3",
    seconds: [4, 15],
    resolutions: ["768P", "2K"],
    sizes: miniMaxRatios,
    minImages: 0,
    maxImages: 9,
    firstFrameRequired: false,
    supportsAudio: false,
    supportsWatermark: true,
  },
  "doubao-seedance-2.5": {
    model: "doubao-seedance-2.5",
    seconds: [4, 30],
    resolutions: ["480p", "720p", "1080p"],
    sizes: seedanceRatios,
    minImages: 0,
    maxImages: 30,
    firstFrameRequired: false,
    supportsAudio: true,
    supportsWatermark: true,
  },
  "gemini-omni-1.2-flash": {
    model: "gemini-omni-1.2-flash",
    seconds: [3, 15],
    resolutions: ["360p", "720p", "1080p", "4k"],
    sizes: ["16:9", "9:16"],
    minImages: 0,
    maxImages: 10,
    firstFrameRequired: false,
    supportsAudio: false,
    supportsWatermark: false,
  },
  "seedance-2-5-flash": {
    model: "seedance-2-5-flash",
    seconds: [4, 30],
    resolutions: ["480p", "720p"],
    sizes: seedanceRatios,
    minImages: 0,
    maxImages: 10,
    firstFrameRequired: false,
    supportsAudio: true,
    supportsWatermark: true,
  },
  "wan2.7": {
    model: "wan2.7",
    seconds: [2, 15],
    resolutions: ["720P", "1080P"],
    sizes: standardRatios,
    minImages: 0,
    maxImages: 2,
    firstFrameRequired: false,
    supportsAudio: false,
    supportsWatermark: true,
  },
  "happyhorse-1.1": {
    model: "happyhorse-1.1",
    seconds: [3, 15],
    resolutions: ["720P", "1080P"],
    sizes: standardRatios,
    minImages: 0,
    maxImages: 9,
    firstFrameRequired: false,
    supportsAudio: false,
    supportsWatermark: true,
  },
};

export function isSupportedVideoModelId(value: unknown): value is SupportedVideoModelId {
  return supportedVideoModelIds.includes(value as SupportedVideoModelId);
}

export function getVideoModelCapability(model: SupportedVideoModelId) {
  return videoModelCapabilities[model];
}

export function videoTaskStatusPath(taskId: string) {
  return `/tasks/${encodeURIComponent(taskId)}`;
}

export function videoSourceMetadata(metadata: Record<string, unknown> | undefined) {
  const result: Pick<ProviderVideoSource, "durationMs" | "width" | "height" | "fps"> = {};
  for (const key of ["durationMs", "width", "height", "fps"] as const) {
    if (metadata?.[key] !== undefined) result[key] = Number(metadata[key]);
  }
  return result;
}

export function resolveVideoMode(model: SupportedVideoModelId, parameters: VideoProviderParameters, sources: ProviderVideoSource[]): Exclude<VideoMode, "auto"> {
  const explicit = parameters.videoMode ?? (model === "happyhorse-1.1" ? parameters.happyHorseMode : undefined);
  const allowed: Record<SupportedVideoModelId, VideoMode[]> = {
    "kling-v4-flash": ["auto", "text", "first-frame", "reference", "edit", "extend"],
    "magi-2": ["auto", "text", "first-frame", "first-last-frame", "reference"],
    "MiniMax-H3": ["auto", "text", "first-frame", "last-frame", "first-last-frame", "reference"],
    "doubao-seedance-2.5": ["auto", "text", "first-frame", "first-last-frame", "reference", "edit", "extend"],
    "seedance-2-5-flash": ["auto", "text", "first-frame", "first-last-frame", "reference", "edit", "extend"],
    "gemini-omni-1.2-flash": ["auto", "text", "first-frame", "first-last-frame", "reference", "edit", "extend"],
    "wan2.7": ["auto", "text", "first-frame", "first-last-frame", "extend"],
    "happyhorse-1.1": ["auto", "text", "first-frame", "reference"],
  };
  if (explicit !== undefined && !allowed[model].includes(explicit as VideoMode)) throw new Error(`${model} supports ${allowed[model].join(", ")} mode only`);
  if (explicit && explicit !== "auto") return explicit as Exclude<VideoMode, "auto">;
  const images = sources.filter((s) => s.mimeType.startsWith("image/")).length;
  const video = sources.some((s) => s.mimeType.startsWith("video/"));
  const audio = sources.some((s) => s.mimeType.startsWith("audio/"));
  if (model === "magi-2" && images === 2 && !video && !audio) return "first-last-frame";
  if (model === "wan2.7") return video ? "extend" : images === 2 ? "first-last-frame" : images ? "first-frame" : "text";
  if (isSeedanceVideoModel(model)) return sources.length ? "reference" : "text";
  if (model === "gemini-omni-1.2-flash" && video) return "edit";
  return video || audio || images > 1 ? "reference" : images === 1 ? "first-frame" : "text";
}

/** All known media properties are checked before upload, claiming or charging a task. */
export function validateVideoSources(model: SupportedVideoModelId, parameters: VideoProviderParameters, sources: ProviderVideoSource[]) {
  const images = sources.filter((s) => s.mimeType.startsWith("image/"));
  const videos = sources.filter((s) => s.mimeType.startsWith("video/"));
  const audios = sources.filter((s) => s.mimeType.startsWith("audio/"));
  const mode = resolveVideoMode(model, parameters, sources);
  if (images.length + videos.length + audios.length !== sources.length) throw new Error("视频素材仅支持图片、MP4/MOV 视频、WAV/MP3 音频格式");
  const capability = getVideoModelCapability(model);
  const omni = model === "gemini-omni-1.2-flash";
  if (images.length > capability.maxImages) throw new Error(model === "wan2.7" ? "wan2.7 accepts one first frame or a first and last frame" : `${model} accepts up to ${capability.maxImages} image references`);
  const kling = model === "kling-v4-flash";
  const videoLimit = model === "MiniMax-H3" ? 3 : (model === "seedance-2-5-flash" || model === "magi-2" || kling) ? 5 : model === "doubao-seedance-2.5" ? 10 : model === "wan2.7" || omni ? 1 : 0;
  const audioLimit = model === "MiniMax-H3" ? 3 : (model === "seedance-2-5-flash" || model === "magi-2") ? 5 : model === "doubao-seedance-2.5" ? 10 : model === "wan2.7" ? 1 : 0;
  if (videos.length > videoLimit || audios.length > audioLimit) throw new Error(`${model} 最多支持 ${videoLimit} 个视频和 ${audioLimit} 个音频素材`);
  if (mode === "text" && (images.length || videos.length || (audios.length && model !== "wan2.7"))) throw new Error(`${model} text mode does not accept images or reference media`);
  const frame = ["first-frame", "last-frame", "first-last-frame"].includes(mode);
  const frameCount = mode === "first-last-frame" ? 2 : 1;
  if (frame && (omni ? images.length < frameCount : images.length !== frameCount)) throw new Error(`${model} ${mode} mode requires ${omni ? "at least" : "exactly"} ${frameCount === 2 ? "two" : "one"} image(s)`);
  if (frame && (videos.length || (audios.length && model !== "wan2.7"))) throw new Error("首尾帧模式不可混合参考视频或参考音频");
  if (mode === "reference" && !sources.length) throw new Error(`${model} reference mode requires reference media`);
  if (model === "MiniMax-H3" && audios.length && !images.length && !videos.length) throw new Error("MiniMax-H3 音频不能单独作为参考，必须搭配参考图或视频");
  if (["edit", "extend"].includes(mode) && !videos.length) throw new Error("编辑或续写模式至少需要一个视频");
  if (model === "wan2.7" && mode === "extend" && (images.length > 1 || audios.length)) throw new Error("Wan 续写仅允许一个视频和可选的一张尾帧，不可搭配音频或首帧");
  if (model === "wan2.7" && mode === "extend" && videos.some((video) => video.durationMs !== undefined && video.durationMs >= Number(parameters.seconds ?? 5) * 1000)) throw new Error("Wan 续写的输出总时长必须大于源视频时长，请增加生成时长");
  if (kling) validateKlingMedia(mode, images, videos);
  for (const source of sources) {
    const image = source.mimeType.startsWith("image/");
    const video = source.mimeType.startsWith("video/");
    if (image && !isApiMartImageMimeType(source.mimeType)) throw new Error("视频参考图仅支持 JPEG、PNG、WebP 或 GIF 格式");
    if (image && ["MiniMax-H3", "happyhorse-1.1"].includes(model) && source.mimeType === "image/gif") throw new Error(`${model} does not accept GIF reference images; use JPEG, PNG or WebP`);
    if (video && !["video/mp4", "video/quicktime"].includes(source.mimeType)) throw new Error("参考视频仅支持 MP4/MOV 格式");
    if (!image && !video && !["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave"].includes(source.mimeType)) throw new Error("参考音频仅支持 WAV/MP3 格式");
    const maximum = image ? 10 : !video ? 15 : model === "MiniMax-H3" ? 50 : model === "wan2.7" ? 100 : 200;
    const byteSize = Math.max(source.bytes.byteLength, source.byteSize ?? 0);
    if (!Number.isFinite(byteSize) || byteSize <= 0 || byteSize > maximum * 1024 * 1024) throw new Error(`素材必须非空且不超过 ${maximum}MB`);
    for (const key of ["durationMs", "width", "height", "fps"] as const) {
      if (source[key] !== undefined && (!Number.isFinite(source[key]) || source[key]! <= 0)) throw new Error(`素材 ${key} 必须是有效正数`);
    }
    if (!kling && !image && source.durationMs !== undefined) {
      if (omni) {
        if (source.durationMs > 15000) throw new Error("Gemini Omni 参考视频时长不得超过 15 秒");
      } else {
        const min = video && mode === "edit" ? 4000 : 2000;
        const max = model === "MiniMax-H3" ? 15000 : video && model === "wan2.7" ? 10000 : 30000;
        if (source.durationMs < min || source.durationMs > max) throw new Error(`素材时长必须在 ${min / 1000}–${max / 1000} 秒内`);
      }
    }
    const { width, height } = source;
    if (image && model === "happyhorse-1.1" && mode === "first-frame" && width !== undefined && height !== undefined && (Math.min(width, height) < 300 || width / height < 0.4 || width / height > 2.5)) throw new Error("HappyHorse 首帧短边至少 300px，宽高比需在 0.4–2.5 之间");
    if (image && model === "happyhorse-1.1" && mode === "reference" && width !== undefined && height !== undefined && (width / height < 0.4 || width / height > 2.5)) throw new Error("HappyHorse 参考图宽高比需在 0.4–2.5 之间");
    if (!kling && video && model !== "wan2.7" && model !== "magi-2" && !omni && source.fps !== undefined && (source.fps < (model === "MiniMax-H3" ? 23.976 : 24) || source.fps > 60)) throw new Error(`${model} 视频帧率不符合要求`);
    if (!kling && !omni && model !== "magi-2" && (video || (image && (model === "MiniMax-H3" || isSeedanceVideoModel(model))))) {
      const [min, max, minRatio, maxRatio] = model === "MiniMax-H3" ? [256, 5760, 0.4, 2.5] : model === "wan2.7" ? [240, 4096, 0.125, 8] : [300, 6000, 0.4, 2.5];
      if ([width, height].some((edge) => edge !== undefined && (edge < min! || edge > max!))) throw new Error(`${model} 素材尺寸或宽高比超出范围`);
      if (width === undefined || height === undefined) continue;
      if (width / height < minRatio! || width / height > maxRatio!) throw new Error(`${model} 素材尺寸或宽高比超出范围`);
      if (video && isSeedanceVideoModel(model) && (width * height < 409600 || width * height > 8295044)) throw new Error("Seedance 视频总像素必须在 409600–8295044 之间");
    }
  }
  for (const group of [videos, audios]) {
    const total = group.reduce((sum, source) => sum + (source.durationMs || 0), 0);
    if (!kling && total > (model === "MiniMax-H3" ? 15000 : 30000)) throw new Error("参考素材总时长超出模型限制");
  }
  return { images, videos, audios, mode };
}

export function buildVideoProviderRequest(
  model: SupportedVideoModelId,
  prompt: string,
  parameters: VideoProviderParameters = {},
  sources: ProviderVideoSource[] = [],
): ProviderVideoRequest {
  return buildVideoRequest(model, prompt, parameters, sources, false);
}

function buildVideoRequest(
  model: SupportedVideoModelId,
  prompt: string,
  parameters: VideoProviderParameters,
  sources: ProviderVideoSource[],
  allowPendingSources: boolean,
): ProviderVideoRequest {
  const { images, videos, audios, mode } = validateVideoSources(model, parameters, sources);
  const frame = ["first-frame", "last-frame", "first-last-frame"].includes(mode);
  const urls = (items: ProviderVideoSource[]) => items.map((item) => toRemoteMediaUrl(model, item, allowPendingSources));
  const imageUrls = urls(images), videoUrls = urls(videos), audioUrls = urls(audios);
  if (model === "kling-v4-flash") return buildKlingRequest(prompt, parameters, mode, imageUrls, videoUrls, videos);
  if (model === "magi-2") {
    const text = prompt.trim();
    if (!text || Array.from(text).length > 15000) throw new Error("Magi-2 提示词须为 1–15000 个字符");
    const seconds = parameters.seconds ?? 5;
    const duration = typeof seconds === "number" || typeof seconds === "string" ? Number(seconds) : NaN;
    if (!Number.isInteger(duration) || duration < 4 || duration > 30) throw new Error("Magi-2 时长须为 4–30 的整数秒");
    if (String(parameters.resolution ?? "1080p").toLowerCase() !== "1080p") throw new Error("Magi-2 固定输出 1080p");
    const size = frame && parameters.size === "adaptive" ? "auto" : String(parameters.size ?? (frame ? "auto" : "16:9"));
    const ratios: readonly string[] = frame ? ["auto", ...standardRatios] : miniMaxRatios;
    if (!ratios.includes(size)) throw new Error(`Magi-2 当前模式支持的比例为 ${ratios.join("、")}`);
    if (parameters.watermark === true || parameters.outputFormat) throw new Error("Magi-2 不支持水印或自定义输出格式");
    const body: Record<string, unknown> = { model, prompt: text, duration, resolution: "1080p", aspect_ratio: size, generate_audio: true };
    for (const [value, field] of [[parameters.generateAudio, "generate_audio"], [parameters.enhancePrompt, "enhance_prompt"], [parameters.nsfwCheck, "nsfw_check"]] as const) {
      if (value === undefined) continue;
      if (typeof value !== "boolean") throw new Error(`Magi-2 ${field} 参数须为布尔值`);
      body[field] = value;
    }
    const seed = parseVideoSeed(parameters.seed);
    if (seed !== undefined && (seed < -1 || seed > 2147483647)) throw new Error("Magi-2 随机种子须在 -1–2147483647 之间");
    if (seed !== undefined) body.seed = seed;
    if (mode === "reference") body.omni_reference_task_type = "reference";
    if (images.length) body.image_urls = imageUrls;
    if (videos.length) body.video_urls = videoUrls;
    if (audios.length) body.audio_urls = audioUrls;
    return { body, duration, resolution: "1080p", size, mode };
  }
  if (model === "gemini-omni-1.2-flash") {
    if (!prompt.trim()) throw new Error("Video prompt is required");
    const maxDuration = mode === "first-last-frame" || mode === "extend" ? 10 : 15;
    const duration = mode === "edit" ? (videos[0]?.durationMs ?? 15000) / 1000 : omniDuration(parameters.seconds, maxDuration);
    const requestedResolution = String(parameters.resolution ?? "720p").trim().toLowerCase();
    const resolution = requestedResolution === "2160p" ? "4k" : requestedResolution;
    if (!videoModelCapabilities[model].resolutions.includes(resolution)) throw new Error("Gemini Omni 分辨率仅支持 360p、720p、1080p 或 4k");
    const size = normalizeChoice(parameters.size, videoModelCapabilities[model].sizes, "16:9");
    if (mode === "first-last-frame") validateOmniFrameRatios(images.slice(0, 2), size);
    // Omni has native audio and SynthID; it has no audio/watermark/seed/format toggles.
    const body: Record<string, unknown> = { model, prompt: prompt.trim(), aspect_ratio: size, resolution };
    if (mode !== "edit") body.duration = duration;
    if (frame) {
      body.first_frame_image = imageUrls[0];
      if (mode === "first-last-frame") body.last_frame_image = imageUrls[1];
      const references = imageUrls.slice(mode === "first-last-frame" ? 2 : 1);
      if (references.length) body.image_urls = references;
    } else if (images.length) body.image_urls = imageUrls;
    if (videos.length) body.video_urls = videoUrls;
    if (["reference", "edit", "extend"].includes(mode)) body.omni_reference_task_type = mode;
    return { body, duration, resolution, size, mode };
  }
  const maximumPrompt = model === "MiniMax-H3" ? 7000 : model === "wan2.7" ? 5000 : model === "happyhorse-1.1" ? 2500 : 20000;
  if (prompt.length > maximumPrompt) throw new Error(`${model} prompt must be ${maximumPrompt} characters or fewer`);
  const capability = getVideoModelCapability(model);
  const seedance = isSeedanceVideoModel(model);
  const duration = seedance && (mode === "edit" || Number(parameters.seconds) === -1) ? -1 : clampDuration(parameters.seconds, 5, ...capability.seconds);
  if (model === "seedance-2-5-flash" && parameters.resolution !== undefined && !capability.resolutions.includes(String(parameters.resolution).toLowerCase())) throw new Error("Seedance 2.5 Flash 分辨率仅支持 480p 或 720p");
  const resolution = normalizeResolution(parameters.resolution, capability.resolutions, model === "MiniMax-H3" ? "2K" : seedance ? "720p" : "1080P");
  const adaptive = frame || (seedance && ["edit", "extend"].includes(mode)) || (model === "wan2.7" && videos.length > 0);
  const size = adaptive ? "adaptive" : normalizeChoice(parameters.size === "auto" ? "adaptive" : parameters.size, capability.sizes, seedance ? "adaptive" : "16:9");
  const body: Record<string, unknown> = { model: model === "doubao-seedance-2.5" ? "seedance-2.5" : model, prompt, duration, resolution, watermark: parameters.watermark === true };
  if (seedance || model === "happyhorse-1.1") {
    const seed = parseVideoSeed(parameters.seed, model === "happyhorse-1.1" ? 2147483647 : undefined);
    if (seed !== undefined) body.seed = seed;
  }
  if (parameters.outputFormat !== undefined && parameters.outputFormat !== "") {
    if (!seedance || !["mp4", "mov"].includes(String(parameters.outputFormat))) throw new Error("当前视频模型不支持此输出格式");
    body.output_format = parameters.outputFormat;
  }
  if (model === "MiniMax-H3") {
    if (!frame) body.aspect_ratio = size;
    if (mode === "first-frame" || mode === "first-last-frame") body.first_frame_image = imageUrls[0];
    if (mode === "last-frame" || mode === "first-last-frame") body.last_frame_image = imageUrls[mode === "first-last-frame" ? 1 : 0];
    if (!frame && images.length) body.image_urls = imageUrls;
    if (videos.length) body.video_urls = videoUrls;
    if (audios.length) body.audio_urls = audioUrls;
  } else if (seedance) {
    body.size = size;
    body.generate_audio = parameters.generateAudio !== false;
    if (frame) body.image_with_roles = imageUrls.map((url, index) => ({ url, role: index ? "last_frame" : "first_frame" }));
    else if (images.length) body.image_urls = imageUrls;
    if (videos.length) body.video_urls = videoUrls;
    if (audios.length) body.audio_urls = audioUrls;
    if (["reference", "edit", "extend"].includes(mode)) body.omni_reference_task_type = mode;
  } else if (model === "wan2.7") {
    if (!images.length && !videos.length) body.size = size;
    body.prompt_extend = true;
    if (mode === "extend") {
      body.video_urls = videoUrls;
      if (images.length) body.image_with_roles = [{ url: imageUrls[0], role: "last_frame" }];
    } else if (images.length) body.image_urls = imageUrls;
    if (audios.length) body.audio_url = audioUrls[0];
  } else {
    if (!frame) body.size = size;
    if (frame) body.first_frame_image = imageUrls[0];
    else if (images.length) body.image_urls = imageUrls;
  }
  return { body, duration, resolution, size, mode };
}

export function preflightVideoProviderRequest(
  model: SupportedVideoModelId,
  prompt: string,
  parameters: VideoProviderParameters = {},
  sources: ProviderVideoSource[] = [],
) {
  // Owned-asset admission has not issued a per-task URL yet. Only this preflight
  // path may carry its explicit asset:// placeholders; submission never can.
  const request = buildVideoRequest(model, prompt, parameters, sources, true);
  const omni = model === "gemini-omni-1.2-flash";
  const hasVideo = sources.some(source => source.mimeType.startsWith("video/"));
  return {
    request,
    normalized: {
      seconds: model === "kling-v4-flash" && request.mode === "edit" && request.body.duration === undefined ? null : request.duration,
      resolution: request.resolution,
      size: request.size,
      referenceCount: sources.length,
      videoMode: request.mode,
      ...(request.billingSku ? { upstreamBillingSku: request.billingSku } : {}),
      upstreamBillingSeconds: request.billingSeconds ?? (omni ? request.duration : (request.duration === -1 ? 30 : request.duration) + (isSeedanceVideoModel(model) ? sources.filter((source) => source.mimeType.startsWith("video/")).reduce((total, source) => total + (source.durationMs || 0) / 1000, 0) : 0)),
      ...(omni ? { upstreamDepositSeconds: hasVideo ? 15 : Math.max(10, request.duration) } : {}),
    },
  };
}

function clampDuration(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Math.floor(Number(value));
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

function normalizeResolution(value: unknown, options: readonly string[], fallback: string) {
  const normalized = String(value || "").replace(/p$/i, "P").toUpperCase();
  return options.find((option) => option.toUpperCase() === normalized) || fallback;
}

function normalizeChoice(value: unknown, options: readonly string[], fallback: string) {
  const selected = String(value || "");
  return options.includes(selected) ? selected : fallback;
}

function omniDuration(value: unknown, max: number) {
  const duration = value === undefined ? 10 : (typeof value === "number" || typeof value === "string") && String(value).trim() ? Number(value) : NaN;
  if (!Number.isInteger(duration) || duration < 3 || duration > max) throw new Error(`Gemini Omni 当前模式时长必须为 3–${max} 的整数秒`);
  return duration;
}

function validateOmniFrameRatios(frames: ProviderVideoSource[], size: string) {
  const expected = size === "9:16" ? 9 / 16 : 16 / 9;
  for (const frame of frames) {
    if (frame.width === undefined || frame.height === undefined) continue;
    if (Math.abs(frame.width / frame.height / expected - 1) > 0.01) throw new Error("Gemini Omni 首尾帧比例须一致并匹配所选的 16:9 或 9:16");
  }
}

function toRemoteMediaUrl(model: SupportedVideoModelId, source: ProviderVideoSource, allowPending: boolean) {
  const value = source.publicUrl?.trim() || "";
  if (isPublicHttpUrl(value) || (allowPending && /^asset:\/\//i.test(value))) return value;
  throw new Error(`${model} 素材需要上游可访问的公开 HTTP(S) URL；尚未提交或扣费`);
}
