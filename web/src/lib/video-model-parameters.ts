import { modelOptionName, type AiConfig } from "@/stores/use-config-store";
import { useBusinessConfigStore } from "@/stores/use-business-config-store";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { parseVideoSeed } from "../../../shared/video-output";
import { isSeedanceVideoModel } from "../../../shared/video-model-identity";

export type VideoMode = "auto" | "text" | "first-frame" | "last-frame" | "first-last-frame" | "reference" | "edit" | "extend";
export const videoModeLabels: Record<VideoMode, string> = { auto: "自动判断", text: "文生视频", "first-frame": "首帧", "last-frame": "尾帧", "first-last-frame": "首尾帧", reference: "多素材参考", edit: "视频编辑", extend: "视频延长 / 续写" };
export type VideoModelParameterKey = "size" | "vquality" | "videoSeconds" | "videoMode" | "videoGenerateAudio" | "videoWatermark" | "videoSeed" | "videoOutputFormat" | "videoAudioSetting" | "videoNsfwCheck";
type VideoConfig = Pick<AiConfig, "model" | "videoModel" | VideoModelParameterKey>;

export type VideoModelParameterSpec = {
    seconds: readonly [number, number];
    defaultSeconds?: number;
    defaultAudio?: boolean;
    frameSizes?: readonly string[];
    editDurationOptional?: boolean;
    modeSizes?: Partial<Record<VideoMode, readonly string[]>>;
    modeSeconds?: Partial<Record<VideoMode, readonly [number, number]>>;
    resolutions: readonly string[];
    sizes: readonly string[];
    /** Availability of an output-audio toggle, not native audio generation capability. */
    supportsAudio: boolean;
    nativeAudio?: boolean;
    supportsWatermark: boolean;
    supportsAutoDuration: boolean;
    supportsSeed?: boolean;
    seedMaximum?: number;
    outputFormats?: readonly string[];
    defaultResolution: string;
    defaultSize: string;
    maxImages: number;
    modes: readonly VideoMode[];
    maxVideos: number;
    maxAudios: number;
    videoMaxMB: number;
    videoDuration: readonly [number, number];
    videoTotalSeconds: number;
    audioDuration: readonly [number, number];
    audioTotalSeconds: number;
    mediaHint?: string;
    imageInputHint: string;
    ratioHint?: string;
    audioHint?: string;
    resolutionHint?: string;
    extendAddsDuration?: boolean;
};

const standardRatios = ["16:9", "9:16", "1:1", "4:3", "3:4"] as const;

// Verified against the APIMart endpoint documentation, with the implemented
// advanced-media adapter scope recorded in docs/manual/video-model-parameters.md.
// Contract tests also check that UI selections reach the provider unchanged.
const specifications: Record<string, VideoModelParameterSpec> = {
    "kling-v4-flash": {
        seconds: [3, 20], defaultSeconds: 5, resolutions: ["720p"], sizes: ["16:9", "9:16", "1:1", "21:9"],
        modeSizes: { reference: ["auto", "16:9", "9:16", "1:1", "21:9"], edit: ["source", "16:9", "9:16", "1:1", "21:9"], "first-frame": ["source"], extend: ["source"] },
        supportsAudio: false, supportsWatermark: false, supportsAutoDuration: false, editDurationOptional: true,
        defaultResolution: "720p", defaultSize: "16:9", extendAddsDuration: true,
        modes: ["auto", "text", "first-frame", "reference", "edit", "extend"],
        maxImages: 10, maxVideos: 5, maxAudios: 0, videoMaxMB: 200, videoDuration: [3, 20], videoTotalSeconds: 20, audioDuration: [0, 0], audioTotalSeconds: 0,
        imageInputHint: "首帧限 1 张，提示词可留空。参考图最多 10 张，宽高至少 300px，宽高比 2:5–5:2。",
        mediaHint: "参考与编辑支持 MP4/MOV，宽高 700–4553px。每段至少 3 秒，总长最多 20 秒。按顺序用 @Image1、@Video1 指代素材。",
        resolutionHint: "输出 720p、24fps。",
    },
    "magi-2": {
        seconds: [4, 30], defaultSeconds: 5, resolutions: ["1080p"], sizes: [...standardRatios, "21:9"],
        frameSizes: ["adaptive", ...standardRatios], supportsAudio: true, defaultAudio: true,
        supportsWatermark: false, supportsAutoDuration: false, supportsSeed: true, seedMaximum: 2147483647,
        defaultResolution: "1080p", defaultSize: "16:9",
        modes: ["auto", "text", "first-frame", "first-last-frame", "reference"],
        maxImages: 10, maxVideos: 5, maxAudios: 5, videoMaxMB: 200,
        videoDuration: [2, 30], videoTotalSeconds: 30, audioDuration: [2, 30], audioTotalSeconds: 30,
        imageInputHint: "自动模式下，1 张图作为首帧，2 张图作为首尾帧。选择多素材参考可将图片作为外观参考，最多 10 张。",
        mediaHint: "可参考最多 5 段视频和 5 段音频，每段 2–30 秒，视频和音频各自总长最多 30 秒。",
    },
    "MiniMax-H3": {
        seconds: [4, 15], resolutions: ["768P", "2K"], sizes: ["21:9", ...standardRatios],
        supportsAudio: false, supportsWatermark: true, supportsAutoDuration: false,
        defaultResolution: "2K", defaultSize: "16:9",
        modes: ["auto", "text", "first-frame", "last-frame", "first-last-frame", "reference"],
        maxVideos: 3, maxAudios: 3, videoMaxMB: 50, videoDuration: [2, 15], videoTotalSeconds: 15, audioDuration: [2, 15], audioTotalSeconds: 15,
        maxImages: 9, imageInputHint: "自动模式：单图作首帧，2–9 张作为参考图。首尾帧按图片顺序排列，不能混用视频/音频参考。",
        mediaHint: "最多 3 段视频（单个 ≤50MB）及 3 段音频（单个 ≤15MB），每段 2–15 秒，各类合计 ≤15 秒。音频须搭配参考图或视频。",
        ratioHint: "单张首帧模式由原图决定比例；这里的比例仅用于文生或多图参考。",
        audioHint: "模型原生输出带音轨；渠道未提供关闭声音的参数。",
    },
    "doubao-seedance-2.5": {
        supportsSeed: true, outputFormats: ["mp4", "mov"],
        seconds: [4, 30], resolutions: ["480p", "720p", "1080p"], sizes: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"],
        supportsAudio: true, supportsWatermark: true, supportsAutoDuration: true,
        defaultResolution: "720p", defaultSize: "adaptive",
        modes: ["auto", "text", "first-frame", "first-last-frame", "reference", "edit", "extend"],
        maxVideos: 10, maxAudios: 10, videoMaxMB: 200, videoDuration: [2, 30], videoTotalSeconds: 30, audioDuration: [2, 30], audioTotalSeconds: 30,
        maxImages: 30, imageInputHint: "最多 30 张参考图；首尾帧模式按图片顺序排列，使用自适应比例，不混用视频/音频。",
        mediaHint: "最多 10 段视频（单个 ≤200MB）及 10 段音频（单个 ≤15MB），每段 2–30 秒，各类合计 ≤30 秒。支持纯音频参考。真人素材需先完成渠道素材库审核。",
    },
    "gemini-omni-1.2-flash": {
        seconds: [3, 15], defaultSeconds: 10, modeSeconds: { "first-last-frame": [3, 10], extend: [3, 10] },
        resolutions: ["360p", "720p", "1080p", "4k"], sizes: ["16:9", "9:16"],
        supportsAudio: false, nativeAudio: true, supportsWatermark: false, supportsAutoDuration: false,
        defaultResolution: "720p", defaultSize: "16:9", extendAddsDuration: true,
        modes: ["auto", "text", "first-frame", "first-last-frame", "reference", "edit", "extend"],
        maxVideos: 1, maxAudios: 0, videoMaxMB: 200, videoDuration: [0, 15], videoTotalSeconds: 15, audioDuration: [0, 0], audioTotalSeconds: 0,
        maxImages: 10, imageInputHint: "图片与首尾帧合计最多 10 张。自动模式单图作首帧、多图作主体参考；首尾帧模式前两张依次为首帧、尾帧，其余为参考图。",
        mediaHint: "最多 1 段不超过 15 秒的源视频；当前上传入口支持 MP4/MOV、非空且 ≤200MB。不支持音频输入。自动模式有视频时执行编辑，续写需明确选择。",
        ratioHint: "仅支持横屏或竖屏；首尾帧应使用相同比例，并与所选画面比例一致。",
        resolutionHint: "1080p 与 4K 为上采样输出。",
        audioHint: "原生输出 24fps 视频并带音频；不提供静音开关。声音与不希望出现的内容可写进提示词，不保证无声。输出含 SynthID 不可见水印。",
    },
    "seedance-2-5-flash": {
        supportsSeed: true, outputFormats: ["mp4", "mov"],
        seconds: [4, 30], resolutions: ["480p", "720p"], sizes: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"],
        supportsAudio: true, supportsWatermark: true, supportsAutoDuration: true,
        defaultResolution: "720p", defaultSize: "adaptive",
        modes: ["auto", "text", "first-frame", "first-last-frame", "reference", "edit", "extend"],
        maxVideos: 5, maxAudios: 5, videoMaxMB: 200, videoDuration: [2, 30], videoTotalSeconds: 30, audioDuration: [2, 30], audioTotalSeconds: 30,
        maxImages: 10, imageInputHint: "最多 10 张参考图；首尾帧模式按图片顺序排列，使用自适应比例，不混用视频/音频。",
        mediaHint: "最多 5 段视频（单个 ≤200MB）及 5 段音频（单个 ≤15MB），每段 2–30 秒，各类合计 ≤30 秒。支持纯音频参考。真人素材需先完成渠道素材库审核。",
        resolutionHint: "Flash 仅支持 480p / 720p，不支持 1080p 或样片模式。",
    },
    "wan2.7": {
        seconds: [2, 15], resolutions: ["720P", "1080P"], sizes: standardRatios,
        supportsAudio: false, supportsWatermark: true, supportsAutoDuration: false,
        defaultResolution: "1080P", defaultSize: "16:9",
        modes: ["auto", "text", "first-frame", "first-last-frame", "extend"],
        maxVideos: 1, maxAudios: 1, videoMaxMB: 100, videoDuration: [2, 10], videoTotalSeconds: 10, audioDuration: [2, 30], audioTotalSeconds: 30,
        maxImages: 2, imageInputHint: "1 张为首帧；2 张按顺序作为首帧、尾帧。续写时可额外提供 1 张尾帧。",
        mediaHint: "续写需 1 段 2–10 秒视频（≤100MB），不能配音频；文生/图生可配 1 段 2–30 秒音频（≤15MB）。",
        ratioHint: "图生视频比例由输入图片决定；这里的比例仅用于文生视频。",
        audioHint: "渠道未提供生成声音开关；可使用自定义音频输入。",
    },
    "happyhorse-1.1": {
        supportsSeed: true, seedMaximum: 2147483647,
        seconds: [3, 15], resolutions: ["720P", "1080P"], sizes: standardRatios,
        supportsAudio: false, supportsWatermark: true, supportsAutoDuration: false,
        defaultResolution: "1080P", defaultSize: "16:9",
        modes: ["auto", "text", "first-frame", "reference"],
        maxVideos: 0, maxAudios: 0, videoMaxMB: 0, videoDuration: [0, 0], videoTotalSeconds: 0, audioDuration: [0, 0], audioTotalSeconds: 0,
        maxImages: 9, imageInputHint: "支持 1 张首帧或 1–9 张参考图；自动模式单图作首帧、多图作参考。不支持视频/音频输入或编辑。",
        ratioHint: "首帧模式由原图决定比例；这里的比例仅用于文生或参考图模式。",
        audioHint: "渠道文档未提供音频参数，不显示生成声音开关。",
    },
};

/** Undefined uses the UI cache. Null explicitly disables cache fallback for fresh requests. */
export function videoParameterModelId(config: Pick<AiConfig, "model" | "videoModel"> | string, freshParameterModelId?: string | null): string {
    const selected = modelOptionName(typeof config === "string" ? config : config.model || config.videoModel);
    if (freshParameterModelId !== undefined) return freshParameterModelId || selected;
    const configured = useBusinessConfigStore.getState().models.find(item => item.id === selected || item.modelId === selected);
    return configured?.parameterModelId || selected;
}

export function getVideoModelParameterSpec(config: Pick<AiConfig, "model" | "videoModel"> | string, freshParameterModelId?: string | null): VideoModelParameterSpec | undefined {
    const model = videoParameterModelId(config, freshParameterModelId);
    return specifications[model];
}

export function isGeminiOmniVideoConfig(config: Pick<AiConfig, "model" | "videoModel"> | string, freshParameterModelId?: string | null) {
    return videoParameterModelId(config, freshParameterModelId) === "gemini-omni-1.2-flash";
}

/** Apply the selected model's default only when this draft/node has no saved duration. */
export function withVideoModelDefaults(config: AiConfig, savedSeconds?: string, savedAudio?: string): AiConfig {
    const spec = getVideoModelParameterSpec(config);
    return { ...config,
        ...(spec?.defaultSeconds && !savedSeconds?.trim() ? { videoSeconds: String(spec.defaultSeconds) } : {}),
        ...(spec?.defaultAudio !== undefined && !savedAudio ? { videoGenerateAudio: String(spec.defaultAudio) } : {}),
    };
}

export function videoDurationBounds(spec: VideoModelParameterSpec, mode?: string): readonly [number, number] {
    return spec.modeSeconds?.[mode as VideoMode] || spec.seconds;
}

function omniDurationError(config: Partial<Pick<AiConfig, "videoSeconds">>, spec: VideoModelParameterSpec, mode: string) {
    if (mode === "edit" || config.videoSeconds === undefined || !String(config.videoSeconds).trim()) return "";
    const seconds = Number(config.videoSeconds);
    const [min, max] = videoDurationBounds(spec, mode);
    return Number.isInteger(seconds) && seconds >= min && seconds <= max ? "" : `Gemini Omni ${mode === "extend" ? "续写新增" : mode === "first-last-frame" ? "首尾帧插值" : "输出"}时长需为 ${min}–${max} 秒的整数`;
}

export function videoAspectRatioFollowsImage(config: Pick<AiConfig, "model" | "videoModel"> | string, referenceCount = 0, imageMode?: string) {
    const model = videoParameterModelId(config);
    if (model === "MiniMax-H3") return imageMode === "reference" || imageMode === "text" ? false : imageMode && imageMode !== "auto" ? imageMode.includes("frame") : referenceCount === 1;
    if (model === "wan2.7") return referenceCount > 0 || imageMode === "extend";
    return model === "happyhorse-1.1" && referenceCount === 1 && imageMode !== "reference" && imageMode !== "text";
}

export function klingFirstFramePromptOptional(config: Pick<AiConfig, "model" | "videoModel">, mode: string, freshParameterModelId?: string | null) {
    return videoParameterModelId(config, freshParameterModelId) === "kling-v4-flash" && mode === "first-frame";
}

export function videoSizeOptions(spec: VideoModelParameterSpec, mode?: string) {
    return spec.modeSizes?.[mode as VideoMode] || (mode?.includes("frame") && spec.frameSizes ? spec.frameSizes : spec.sizes);
}

export function normalizeVideoModelConfig(config: VideoConfig, freshParameterModelId?: string | null, resolvedMode?: string): Pick<AiConfig, VideoModelParameterKey> {
    const current = { size: config.size, vquality: config.vquality, videoSeconds: config.videoSeconds, videoMode: config.videoMode || "auto", videoGenerateAudio: config.videoGenerateAudio, videoWatermark: config.videoWatermark, videoSeed: config.videoSeed || "", videoOutputFormat: config.videoOutputFormat || "mp4" };
    const spec = getVideoModelParameterSpec(config, freshParameterModelId);
    if (!spec) return current;

    const videoMode = spec.modes.includes(config.videoMode as VideoMode) ? config.videoMode : "auto";
    const actualMode = videoMode === "auto" ? resolvedMode || videoMode : videoMode;
    const seconds = Number(config.videoSeconds);
    const bounds = videoDurationBounds(spec, actualMode);
    const validSeconds = Number.isInteger(seconds) && ((seconds >= bounds[0] && seconds <= bounds[1]) || (spec.supportsAutoDuration && seconds === -1));
    let resolution = String(config.vquality || "").trim().replace(/^(\d+)$/, "$1P").toUpperCase();
    if (isGeminiOmniVideoConfig(config, freshParameterModelId) && resolution === "2160P") resolution = "4K";
    const size = !spec.modeSizes && config.size === "auto" ? "adaptive" : config.size;
    const lockRatio = videoModeLocksRatio({ ...config, videoMode }, freshParameterModelId);
    const edit = actualMode === "edit";
    return {
        videoMode,
        ...(spec.editDurationOptional ? {
            videoAudioSetting: config.videoAudioSetting === "origin" ? "origin" : "auto",
            videoNsfwCheck: config.videoNsfwCheck === "true" ? "true" : "false",
        } : {}),
        size: lockRatio ? "adaptive" : videoSizeOptions(spec, actualMode).includes(size) ? size : spec.modeSizes?.[actualMode as VideoMode]?.[0] ?? (spec.frameSizes && actualMode.includes("frame") ? "adaptive" : spec.defaultSize),
        vquality: spec.resolutions.find((option) => option.toUpperCase() === resolution) || spec.defaultResolution,
        videoSeconds: edit && (!spec.editDurationOptional || !validSeconds) ? "-1" : String(validSeconds ? seconds : spec.defaultSeconds ?? 5),
        videoGenerateAudio: String(spec.nativeAudio || (spec.supportsAudio && config.videoGenerateAudio !== "false")),
        videoWatermark: String(spec.supportsWatermark && config.videoWatermark === "true"),
        videoSeed: spec.supportsSeed ? config.videoSeed || "" : "",
        videoOutputFormat: spec.outputFormats?.includes(config.videoOutputFormat) ? config.videoOutputFormat : "mp4",
    };
}

export function videoModelRequestParameters(config: VideoConfig, freshParameterModelId?: string | null, resolvedMode?: string, videoCount = 0): Record<string, unknown> {
    const spec = getVideoModelParameterSpec(config, freshParameterModelId);
    if (!spec) throw new Error("当前视频模型尚未提供参数规格，请选择已配置的视频模型");
    const actualMode = !config.videoMode || config.videoMode === "auto" ? resolvedMode || "auto" : config.videoMode;
    const omni = isGeminiOmniVideoConfig(config, freshParameterModelId);
    const durationError = omni ? omniDurationError(config, spec, actualMode) : "";
    if (durationError) throw new Error(durationError);
    const normalized = normalizeVideoModelConfig(config, freshParameterModelId, resolvedMode);
    if (videoParameterModelId(config, freshParameterModelId) === "kling-v4-flash") {
        return {
            videoMode: normalized.videoMode, resolution: normalized.vquality,
            ...(normalized.videoSeconds !== "-1" ? { seconds: Number(normalized.videoSeconds) } : {}),
            ...(normalized.size !== "source" ? { size: normalized.size } : {}),
            ...(actualMode === "reference" && videoCount ? { audioSetting: normalized.videoAudioSetting } : {}),
            ...(normalized.videoNsfwCheck === "true" ? { nsfwCheck: true } : {}),
        };
    }
    const magi = videoParameterModelId(config, freshParameterModelId) === "magi-2";
    const randomSeed = magi && normalized.videoSeed.trim() === "-1";
    const seed = spec.supportsSeed && !randomSeed ? parseVideoSeed(normalized.videoSeed, spec.seedMaximum) : undefined;
    return {
        videoMode: normalized.videoMode,
        ...(omni && actualMode === "edit" ? {} : { seconds: Number(normalized.videoSeconds) }),
        size: magi && normalized.size === "adaptive" ? "auto" : normalized.size,
        resolution: normalized.vquality,
        ...(spec.supportsAudio ? { generateAudio: normalized.videoGenerateAudio === "true" } : {}),
        ...(spec.supportsWatermark ? { watermark: normalized.videoWatermark === "true" } : {}),
        ...(seed !== undefined ? { seed } : {}),
        ...(spec.outputFormats ? { outputFormat: normalized.videoOutputFormat } : {}),
    };
}

export function videoModeLocksRatio(config: Pick<AiConfig, "model" | "videoModel" | "videoMode">, freshParameterModelId?: string | null) {
    return isSeedanceVideoModel(videoParameterModelId(config, freshParameterModelId)) && ["first-frame", "last-frame", "first-last-frame", "edit", "extend"].includes(config.videoMode);
}

export function resolveVideoMode(config: Pick<AiConfig, "model" | "videoModel" | "videoMode">, images = 0, videos = 0, audios = 0, legacyMode?: string, freshParameterModelId?: string | null): VideoMode {
    const model = videoParameterModelId(config, freshParameterModelId);
    const requested = config.videoMode || legacyMode || "auto";
    if (requested !== "auto") return requested as VideoMode;
    if (model === "magi-2") return videos || audios || images > 2 ? "reference" : images === 2 ? "first-last-frame" : images ? "first-frame" : "text";
    if (model === "wan2.7") return videos ? "extend" : images > 1 ? "first-last-frame" : images ? "first-frame" : "text";
    if (model === "gemini-omni-1.2-flash") return videos ? "edit" : images > 1 ? "reference" : images ? "first-frame" : "text";
    if (isSeedanceVideoModel(model)) return images || videos || audios ? "reference" : "text";
    return videos || audios || images > 1 ? "reference" : images ? "first-frame" : "text";
}

/** Pure validation runs before local/remote uploads. Unknown metadata is left to server probing. */
export function videoReferenceError(config: Pick<AiConfig, "model" | "videoModel" | "videoMode"> & Partial<Pick<AiConfig, "videoSeconds">>, images: ReferenceImage[] = [], videos: ReferenceVideo[] = [], audios: ReferenceAudio[] = [], legacyMode?: string, allowIncomplete = false, freshParameterModelId?: string | null): string {
    const spec = getVideoModelParameterSpec(config, freshParameterModelId);
    if (!spec) return "当前视频模型尚未提供参数规格";
    const model = videoParameterModelId(config, freshParameterModelId);
    const requested = config.videoMode || legacyMode || "auto";
    if (!spec.modes.includes(requested as VideoMode)) return `当前模型不支持${videoModeLabels[requested as VideoMode] || requested}模式`;
    const mode = resolveVideoMode(config, images.length, videos.length, audios.length, legacyMode, freshParameterModelId);
    const omni = model === "gemini-omni-1.2-flash";
    const durationError = omni ? omniDurationError(config, spec, mode) : "";
    if (durationError) return durationError;
    if (images.length > spec.maxImages) return `当前视频模型最多支持 ${spec.maxImages} 张参考图`;
    if (videos.length > spec.maxVideos) return spec.maxVideos ? `当前视频模型最多支持 ${spec.maxVideos} 段视频` : "当前视频模型不支持视频参考";
    if (audios.length > spec.maxAudios) return spec.maxAudios ? `当前视频模型最多支持 ${spec.maxAudios} 段音频` : "当前视频模型不支持音频参考";
    if (mode === "text" && (images.length || videos.length || (model !== "wan2.7" && audios.length))) return "文生视频模式不接收这些参考素材，请移除素材或切换模式";
    if (mode.includes("frame")) {
        const count = mode === "first-last-frame" ? 2 : 1;
        if (omni ? !allowIncomplete && images.length < count : allowIncomplete ? images.length > count : images.length !== count) return `${videoModeLabels[mode]}模式需要${omni ? "至少" : "恰好"} ${count} 张图片`;
        if (videos.length || (audios.length && model !== "wan2.7")) return "首尾帧与视频/音频参考不可混用，请切换多素材参考模式";
    }
    if ((mode === "edit" || mode === "extend") && !videos.length && !allowIncomplete) return "视频编辑或延长模式至少需要 1 段源视频";
    if (mode === "reference" && !images.length && !videos.length && !audios.length && !allowIncomplete) return "参考模式需要至少 1 个参考素材";
    if (model === "MiniMax-H3" && audios.length && !images.length && !videos.length && !allowIncomplete) return "MiniMax 音频参考必须搭配参考图或视频";
    if (model === "wan2.7" && mode === "extend" && (images.length > 1 || audios.length)) return "Wan 续写仅支持 1 段视频及可选 1 张尾帧，不能使用音频或首帧";
    const kling = model === "kling-v4-flash";
    if (kling && (mode === "edit" || mode === "extend") && videos.length > 1) return "编辑或续写仅支持 1 段源视频";
    if (kling && mode === "extend" && images.length) return "续写仅接受源视频，请移除图片";
    const requestedSeconds = Number(config.videoSeconds);
    const outputSeconds = Number.isInteger(requestedSeconds) && requestedSeconds >= spec.seconds[0] && requestedSeconds <= spec.seconds[1] ? requestedSeconds : 5;
    if (model === "wan2.7" && mode === "extend" && videos.some((video) => video.durationMs !== undefined && video.durationMs >= outputSeconds * 1000)) return "Wan 续写的输出总时长必须大于源视频时长，请增加生成时长";
    const sizeBounds = isSeedanceVideoModel(model) ? [300, 6000, 0.4, 2.5] : model === "MiniMax-H3" ? [256, 5760, 0.4, 2.5] : [240, 4096, 0.125, 8];
    for (const [index, image] of images.entries()) {
        if (image.type && !["image/jpeg", "image/png", "image/webp"].includes(image.type)) return `图片${index + 1} 仅支持 JPEG/PNG/WebP`;
        if (image.bytes !== undefined && (image.bytes <= 0 || image.bytes > 10 * 1024 * 1024)) return `图片${index + 1} 需为非空文件且不超过当前上传入口的 10MB 限制`;
        if ((model === "MiniMax-H3" || isSeedanceVideoModel(model)) && image.width && image.height && !validDimensions(image.width, image.height, sizeBounds)) return `图片${index + 1} 的宽高或比例不符合模型要求（边长 ${sizeBounds[0]}–${sizeBounds[1]}px，比例 ${sizeBounds[2]}–${sizeBounds[3]}）`;
        if (kling && image.width !== undefined && image.height !== undefined && !validDimensions(image.width, image.height, [300, Infinity, 0.4, 2.5])) return "可灵图片宽高至少 300px，宽高比需在 2:5–5:2 之间";
        if (model === "happyhorse-1.1" && mode === "first-frame" && image.width && image.height && (Math.min(image.width, image.height) < 300 || image.width / image.height < 0.4 || image.width / image.height > 2.5)) return "HappyHorse 首帧短边至少 300px，宽高比需在 0.4–2.5 之间";
        if (model === "happyhorse-1.1" && mode === "reference" && image.width && image.height && (image.width / image.height < 0.4 || image.width / image.height > 2.5)) return "HappyHorse 参考图宽高比需在 0.4–2.5 之间";
    }
    for (const [kind, items, maxMB, duration, total] of [["视频", videos, spec.videoMaxMB, spec.videoDuration, spec.videoTotalSeconds], ["音频", audios, 15, spec.audioDuration, spec.audioTotalSeconds]] as const) {
        let sum = 0;
        for (const [index, item] of items.entries()) {
            const label = `${kind}${index + 1}`;
            const formats = kind === "视频" ? ["video/mp4", "video/quicktime"] : ["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave"];
            if (item.type && !formats.includes(item.type)) return `${label} 格式不支持，请使用${kind === "视频" ? " MP4/MOV" : " WAV/MP3"}`;
            if (item.bytes !== undefined && (item.bytes <= 0 || item.bytes > maxMB * 1024 * 1024)) return `${label} 需为非空文件且不超过 ${maxMB}MB`;
            if (kling && mode === "extend") continue;
            if (item.durationMs !== undefined) {
                const min = kind === "视频" && mode === "edit" && !omni && !kling ? 4 : duration[0];
                if (omni && (!Number.isFinite(item.durationMs) || item.durationMs <= 0 || item.durationMs > 15_000)) return `${label} 必须具有有效时长且不超过 15 秒`;
                if (!Number.isFinite(item.durationMs) || item.durationMs < min * 1000 || item.durationMs > duration[1] * 1000) return `${label} 时长需要在 ${min}–${duration[1]} 秒之间`;
                sum += item.durationMs;
            }
            if (kind === "视频") {
                const video = item as ReferenceVideo;
                if (kling && [video.width, video.height].some(side => side !== undefined && !(side >= 700 && side <= 4553))) return `${label} 宽高均须在 700–4553px 之间`;
                if (!kling && !omni && model !== "magi-2" && video.width && video.height) {
                    if (!validDimensions(video.width, video.height, sizeBounds)) return `${label} 宽高或比例不符合模型要求（边长 ${sizeBounds[0]}–${sizeBounds[1]}px，比例 ${sizeBounds[2]}–${sizeBounds[3]}）`;
                    if (isSeedanceVideoModel(model) && (video.width * video.height < 409600 || video.width * video.height > 8295044)) return `${label} 像素总量需在 409600–8295044 之间`;
                }
                const minFps = model === "MiniMax-H3" ? 23.976 : 24;
                if (!kling && !omni && model !== "magi-2" && model !== "wan2.7" && video.fps !== undefined && (video.fps < minFps || video.fps > 60)) return `${label} 帧率需在 ${minFps}–60 FPS 之间`;
            }
        }
        if (sum > total * 1000) return `参考${kind}总时长不能超过 ${total} 秒`;
    }
    return "";
}

function validDimensions(width: number, height: number, [min, max, minRatio, maxRatio]: number[]) {
    return width >= min && width <= max && height >= min && height <= max && width / height >= minRatio && width / height <= maxRatio;
}
