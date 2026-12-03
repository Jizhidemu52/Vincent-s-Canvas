import type { ProviderVideoRequest, ProviderVideoSource, VideoMode, VideoProviderParameters } from "./video-models";

export const klingRatios = ["16:9", "9:16", "1:1", "21:9"];

export function validateKlingMedia(mode: VideoMode, images: ProviderVideoSource[], videos: ProviderVideoSource[]) {
  if ((mode === "edit" || mode === "extend") && videos.length !== 1) throw new Error("Kling 编辑与续写需要恰好一段输入视频");
  if (mode === "extend" && images.length) throw new Error("Kling 续写不支持图片");
  for (const { width, height } of images) {
    if ([width, height].some(edge => edge !== undefined && edge < 300)
      || (width && height && (width / height < 0.4 || width / height > 2.5))) throw new Error("Kling 图片宽高至少 300px，宽高比须在 2:5–5:2 之间");
  }
  if (mode === "extend") return;
  for (const { durationMs, width, height } of videos) {
    if (durationMs !== undefined && durationMs < 3000) throw new Error("Kling 参考或编辑视频的每段视频流至少 3 秒");
    if ([width, height].some(edge => edge !== undefined && (edge < 700 || edge > 4553))) throw new Error("Kling 参考或编辑视频宽高必须在 700–4553px 之间");
  }
  if (videos.reduce((total, video) => total + (video.durationMs ?? 0), 0) > 20000) throw new Error("Kling 输入视频流总时长不得超过 20 秒");
}

function klingSeconds(value: unknown) {
  const parsed = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(parsed) || parsed < 3 || parsed > 20) throw new Error("Kling 时长须为 3–20 的整数秒");
  return parsed;
}

export function buildKlingRequest(prompt: string, parameters: VideoProviderParameters, mode: Exclude<VideoMode, "auto">,
  imageUrls: string[], videoUrls: string[], videos: ProviderVideoSource[]): ProviderVideoRequest {
  const model = "kling-v4-flash";
  const text = prompt.trim();
  if (!text && mode !== "first-frame") throw new Error("Kling 当前模式需要提示词");
  if (String(parameters.resolution ?? "720p").toLowerCase() !== "720p") throw new Error("Kling 固定输出 720p");
  if (parameters.watermark === true || parameters.generateAudio === false || parameters.seed != null || parameters.enhancePrompt != null || parameters.outputFormat)
    throw new Error("Kling 不支持水印、静音、种子、提示词增强或自定义格式");
  for (const key of ["last_frame_image", "audio_url", "audio_urls", "mode", "negative_prompt", "multi_shot",
    "multi_prompt", "element_list", "video_list", "camera_control", "voice_list"]) {
    if (Object.hasOwn(parameters, key)) throw new Error(`Kling 不支持参数 ${key}`);
  }
  if ("audio" in parameters && parameters.audio === false) throw new Error("Kling 不支持关闭声音");
  const inputRated = videos.length > 0 && (mode === "reference" || mode === "edit");
  if (inputRated && videos.some(video => !video.durationMs)) throw new Error("无法读取 Kling 输入视频流时长");
  const inputSeconds = Math.ceil(videos.reduce((sum, video) => sum + (video.durationMs ?? 0), 0) / 1000);
  const seconds = parameters.seconds == null ? undefined : klingSeconds(parameters.seconds);
  const requestedDuration = parameters.duration == null ? seconds : klingSeconds(parameters.duration);
  if (seconds !== undefined && seconds !== requestedDuration) throw new Error("Kling duration 与 seconds 必须相同");
  const duration = requestedDuration ?? (mode === "edit" ? inputSeconds : 5);
  const size = String(parameters.size || (mode === "text" ? "16:9" : mode === "reference" ? "auto" : ""));
  if (size && (mode === "first-frame" || mode === "extend" || !(klingRatios.includes(size) || (mode === "reference" && size === "auto"))))
    throw new Error("Kling 当前模式不支持该画幅比例");
  const body: Record<string, unknown> = { model, resolution: "720p" };
  if (text) body.prompt = text;
  if (requestedDuration !== undefined || mode !== "edit") body.duration = duration;
  if (size) body.aspect_ratio = size;
  if (imageUrls.length) body.image_urls = imageUrls;
  if (mode === "reference") {
    body.omni_reference_task_type = mode;
    if (videoUrls.length) body.video_urls = videoUrls;
  }
  if (mode === "edit" || mode === "extend") {
    body.omni_reference_task_type = mode;
    body.video_url = videoUrls[0];
  }
  if (parameters.audioSetting !== undefined) {
    if (mode !== "reference" || !videos.length || (parameters.audioSetting !== "origin" && parameters.audioSetting !== "auto")) throw new Error("Kling 原声设置仅适用于带参考视频的参考模式");
    body.audio_setting = parameters.audioSetting;
  }
  if (parameters.nsfwCheck !== undefined) {
    if (typeof parameters.nsfwCheck !== "boolean") throw new Error("Kling 内容审核须为布尔值");
    body.nsfw_check = parameters.nsfwCheck;
  }
  return { body, duration, size, resolution: "720p", mode,
    billingSeconds: inputRated ? duration + Math.max(duration, inputSeconds) : duration,
    billingSku: inputRated ? "kling-v4-flash@720P-input" : "kling-v4-flash@720P" };
}
