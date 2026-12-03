import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeMetadata } from "@/types/canvas";

export function canvasVideoConfig(globalConfig: AiConfig, metadata?: CanvasNodeMetadata) {
    return {
        videoSeconds: metadata?.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds,
        videoMode: metadata?.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
        vquality: metadata?.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoSeed: metadata?.videoSeed ?? globalConfig.videoSeed ?? "",
        videoAudioSetting: metadata?.videoAudioSetting || globalConfig.videoAudioSetting || "auto",
        videoNsfwCheck: metadata?.videoNsfwCheck || globalConfig.videoNsfwCheck || "false",
        videoOutputFormat: metadata?.videoOutputFormat || globalConfig.videoOutputFormat || "mp4",
    };
}

export function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    return { [key]: value };
}
