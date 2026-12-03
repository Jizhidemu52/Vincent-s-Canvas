import type { PromptInputData } from "../../../../shared/prompt-contracts";
import { normalizeVideoMotionSettings, type VideoMotionSettings } from "../../../../shared/video-motion-options";
import { isSeedanceVideoModel } from "../../../../shared/video-model-identity";
import { getVideoModelParameterSpec, normalizeVideoModelConfig, resolveVideoMode, videoParameterModelId } from "@/lib/video-model-parameters";
import type { AiConfig } from "@/stores/use-config-store";

/** Only the standalone motion page uses frame defaults; saved explicit modes remain intact. */
export function motionVideoConfig(config: AiConfig, settings: VideoMotionSettings, counts: { images: number; videos: number; audios: number }, planning: boolean): AiConfig {
    const next = { ...config };
    if (planning) {
        if (isSeedanceVideoModel(videoParameterModelId(next)) && (!next.videoMode || next.videoMode === "auto") && !counts.videos && !counts.audios) {
            next.videoMode = counts.images === 1 ? "first-frame" : counts.images === 2 ? "first-last-frame" : counts.images ? "reference" : "text";
        }
        if (getVideoModelParameterSpec(next)?.supportsAudio) next.videoGenerateAudio = settings.audio === "none" ? "false" : "true";
    }
    const mode = resolveVideoMode(next, counts.images, counts.videos, counts.audios);
    return { ...next, ...normalizeVideoModelConfig(next, undefined, mode) };
}

export function createVideoMotionInput(userText: string, settings: VideoMotionSettings, config: AiConfig, counts: { images: number; videos: number; audios: number }): PromptInputData {
    const mode = resolveVideoMode(config, counts.images, counts.videos, counts.audios);
    const spec = getVideoModelParameterSpec(config);
    const motion = normalizeVideoMotionSettings(settings);
    if (spec?.nativeAudio && motion.audio === "none") motion.audio = "ambient";
    const followsDuration = mode === "edit" && (spec?.nativeAudio || (spec?.editDurationOptional && config.videoSeconds === "-1"));
    return {
        scene: "video-motion", mode: "video", outputLanguage: "zh", userText,
        fields: { ...motion, ...(followsDuration ? {} : { duration: Number(config.videoSeconds) }), ...(config.size === "source" ? {} : { ratio: config.size }), resolution: config.vquality, video_mode: mode, ...(spec?.editDurationOptional ? {} : { generate_audio: spec?.nativeAudio || config.videoGenerateAudio === "true" }) },
        referenceRoles: Array.from({ length: counts.images }, (_, index) => (mode === "first-frame" || mode === "first-last-frame") && index === 0 ? "首帧" : mode === "first-last-frame" && index === 1 ? "尾帧" : `参考图片${index + 1}`),
    };
}

export function videoMotionSummary(task: { summaryZh?: string; parameters?: Record<string, unknown> }): string | undefined {
    if (typeof task.summaryZh === "string") return task.summaryZh;
    const optimization = task.parameters?.promptOptimization;
    return optimization && typeof optimization === "object" && "summaryZh" in optimization && typeof optimization.summaryZh === "string" ? optimization.summaryZh : undefined;
}
