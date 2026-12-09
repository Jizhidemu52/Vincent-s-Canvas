import { useMemo } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { nanoid } from "nanoid";
import { imageModelDisplayName, imageModelIdentityHidden } from "@/lib/model-display";
import { deploymentFeatures } from "@/lib/deployment-features";
import { createWorkspaceStorage } from "@/lib/workspace-storage";
import { DEFAULT_CANVAS_IMAGE_MODEL, DEFAULT_IMAGE_MODEL, preferredImageModel } from "@/lib/default-image-model";
import { useBusinessConfigStore } from "@/stores/use-business-config-store";
import { resolveToolModel } from "@/services/api/business-config";

export type ApiCallFormat = "openai" | "gemini";

export type ModelChannel = {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    models: string[];
};

export type AiConfig = {
    channelMode: "remote" | "local";
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    channels: ModelChannel[];
    model: string;
    imageModel: string;
    videoModel: string;
    textModel: string;
    audioModel: string;
    audioVoice: string;
    audioFormat: string;
    audioSpeed: string;
    audioInstructions: string;
    videoSeconds: string;
    videoMode: string;
    vquality: string;
    videoGenerateAudio: string;
    videoWatermark: string;
    videoSeed: string;
    videoAudioSetting?: string;
    videoNsfwCheck?: string;
    videoOutputFormat: string;
    claudeStream: string;
    claudeThinking: string;
    claudeMaxTokens: string;
    systemPrompt: string;
    models: string[];
    imageModels: string[];
    videoModels: string[];
    textModels: string[];
    audioModels: string[];
    quality: string;
    imageOptions?: string;
    /** Personal opt-in: compile fixed scenes, then confirm the exact task snapshot. */
    promptPreview?: boolean;
    size: string;
    count: string;
    canvasImageCount: string;
};

export const CONFIG_STORE_KEY = "wireless-canvas:ai_config_store";
const employeeConfigStorage = deploymentFeatures.authenticationEnabled ? createWorkspaceStorage("app_state") : null;
export type ModelCapability = "image" | "video" | "text" | "audio";
const CHANNEL_MODEL_SEPARATOR = "::";
const OPENAI_BASE_URL = "https://api.openai.com";
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
const DEFAULT_SERVER_TEXT_MODEL = "gemini-3.1-pro-preview";

export const defaultConfig: AiConfig = {
    channelMode: "local",
    baseUrl: OPENAI_BASE_URL,
    apiKey: "",
    apiFormat: "openai",
    channels: [
        {
            id: "default",
            name: "默认渠道",
            baseUrl: OPENAI_BASE_URL,
            apiKey: "",
            apiFormat: "openai",
            models: ["gpt-image-2", "gpt-image-2.5-flare", "gpt-image-2.5-sunburst", "gemini-3.1-flash-image", "doubao-seedance-2.5", "seedance-2-5-flash", "happyhorse-1.1", "kling-v4-flash", "magi-2", DEFAULT_SERVER_TEXT_MODEL, "gpt-5.5", "gpt-4o-mini-tts"],
        },
    ],
    model: DEFAULT_IMAGE_MODEL,
    imageModel: DEFAULT_IMAGE_MODEL,
    videoModel: "default::doubao-seedance-2.5",
    textModel: `default::${DEFAULT_SERVER_TEXT_MODEL}`,
    audioModel: "default::gpt-4o-mini-tts",
    audioVoice: "alloy",
    audioFormat: "mp3",
    audioSpeed: "1",
    audioInstructions: "",
    videoSeconds: "5",
    videoMode: "auto",
    vquality: "720p",
    videoGenerateAudio: "false",
    videoWatermark: "false",
    videoSeed: "",
    videoAudioSetting: "auto",
    videoNsfwCheck: "false",
    videoOutputFormat: "mp4",
    claudeStream: "true",
    claudeThinking: "false",
    claudeMaxTokens: "2048",
    systemPrompt: "",
    models: ["default::gpt-image-2", "default::gpt-image-2.5-flare", "default::gpt-image-2.5-sunburst", "default::gemini-3.1-flash-image", "default::doubao-seedance-2.5", "default::seedance-2-5-flash", "default::happyhorse-1.1", "default::kling-v4-flash", "default::magi-2", `default::${DEFAULT_SERVER_TEXT_MODEL}`, "default::gpt-5.5", "default::gpt-4o-mini-tts"],
    imageModels: ["default::gpt-image-2", "default::gpt-image-2.5-flare", "default::gpt-image-2.5-sunburst", "default::gemini-3.1-flash-image"],
    videoModels: ["default::doubao-seedance-2.5", "default::seedance-2-5-flash", "default::happyhorse-1.1", "default::kling-v4-flash", "default::magi-2"],
    textModels: [`default::${DEFAULT_SERVER_TEXT_MODEL}`, "default::gpt-5.5"],
    audioModels: ["default::gpt-4o-mini-tts"],
    quality: "high",
    imageOptions: "",
    promptPreview: false,
    size: "1:1",
    count: "1",
    canvasImageCount: "3",
};

type ConfigStore = {
    config: AiConfig;
    isConfigOpen: boolean;
    shouldPromptContinue: boolean;
    updateConfig: <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => void;
    isAiConfigReady: (config: AiConfig, model: string) => boolean;
    openConfigDialog: (shouldPromptContinue?: boolean) => void;
    setConfigDialogOpen: (isOpen: boolean) => void;
    clearPromptContinue: () => void;
};

function isVideoModelName(model: string) {
    const value = modelOptionName(model).toLowerCase();
    return value === "magi-2" || value === "gemini-omni-1.2-flash" || value.includes("seedance") || value.includes("video") || value.includes("sora") || value.includes("veo") || value.includes("kling") || value.includes("wan") || value.includes("hailuo") || value.includes("happyhorse") || value.includes("minimax");
}

function isImageModelName(model: string) {
    const value = modelOptionName(model).toLowerCase();
    return (
        !isVideoModelName(model) &&
        !isAudioModelName(model) &&
        (value.includes("seedream") ||
            value.includes("gpt-image") ||
            value.includes("image") ||
            value.includes("dall-e") ||
            value.includes("dalle") ||
            value.includes("imagen") ||
            value.includes("flux") ||
            value.includes("sdxl") ||
            value.includes("stable-diffusion") ||
            value.includes("midjourney"))
    );
}

function isAudioModelName(model: string) {
    const value = modelOptionName(model).toLowerCase();
    return value.includes("audio") || value.includes("tts") || value.includes("speech") || value.includes("voice") || value.includes("music") || value.includes("sound");
}

function isTextModelName(model: string) {
    return !isImageModelName(model) && !isVideoModelName(model) && !isAudioModelName(model);
}

export function modelMatchesCapability(model: string, capability?: ModelCapability) {
    if (!capability) return true;
    if (capability === "image") return isImageModelName(model);
    if (capability === "video") return isVideoModelName(model);
    if (capability === "audio") return isAudioModelName(model);
    return isTextModelName(model);
}

export function filterModelsByCapability(models: string[], capability?: ModelCapability) {
    return capability ? models.filter((model) => modelMatchesCapability(model, capability)) : models;
}

export function selectableModelsByCapability(config: AiConfig, capability?: ModelCapability) {
    if (!capability) return config.models;
    return config[modelListKey(capability)];
}

function modelListKey(capability: ModelCapability) {
    return `${capability}Models` as "imageModels" | "videoModels" | "textModels" | "audioModels";
}

function isAiConfigReady(config: AiConfig, model: string) {
    const channel = resolveModelChannel(config, model);
    return Boolean(model.trim() && channel.baseUrl.trim() && channel.apiKey.trim());
}

export const useConfigStore = create<ConfigStore>()(
    persist(
        (set, get) => ({
            config: defaultConfig,
            isConfigOpen: false,
            shouldPromptContinue: false,
            updateConfig: (key, value) =>
                set((state) => ({
                    config: {
                        ...state.config,
                        [key]: value,
                    },
                })),
            isAiConfigReady: (config, model) => isAiConfigReady(config, model),
            openConfigDialog: (shouldPromptContinue = false) => set({ isConfigOpen: true, shouldPromptContinue }),
            setConfigDialogOpen: (isConfigOpen) => set({ isConfigOpen }),
            clearPromptContinue: () => set({ shouldPromptContinue: false }),
        }),
        {
            name: CONFIG_STORE_KEY,
            ...(employeeConfigStorage ? {
                skipHydration: !employeeConfigStorage.available,
                storage: createJSONStorage(() => ({
                    getItem: (key) => employeeConfigStorage.getItem<string>(key),
                    setItem: async (key, value) => { if (employeeConfigStorage.isCurrent()) await employeeConfigStorage.setItem(key, value); },
                    removeItem: async (key) => { if (employeeConfigStorage.isCurrent()) await employeeConfigStorage.removeItem(key); },
                })),
            } : {}),
            partialize: (state) => ({ config: stripClientProviderSecrets(state.config) }),
            merge: (persisted, current) => {
                const persistedState = (persisted || {}) as Partial<ConfigStore>;
                const persistedConfig = stripClientProviderSecrets((persistedState.config || {}) as AiConfig);
                const config = { ...defaultConfig, ...persistedConfig };
                if (!Array.isArray(persistedConfig.channels)) config.channels = [];
                const channels = ensureServerTextModel(normalizeChannels(config));
                const models = modelOptionsFromChannels(channels);
                return {
                    ...current,
                    config: {
                        ...config,
                        channelMode: "local",
                        apiFormat: normalizeApiFormat(config.apiFormat),
                        channels,
                        models,
                        imageModel: normalizeModelOptionValue(config.imageModel || config.model, channels),
                        videoModel: normalizeVideoModelOption(config.videoModel, channels),
                        textModel: shouldUpgradeDefaultTextModel(config.textModel)
                            ? encodeChannelModel("default", DEFAULT_SERVER_TEXT_MODEL)
                            : normalizeModelOptionValue(config.textModel || config.model, channels),
                        audioModel: normalizeModelOptionValue(config.audioModel || defaultConfig.audioModel, channels),
                        audioVoice: config.audioVoice || defaultConfig.audioVoice,
                        audioFormat: config.audioFormat || defaultConfig.audioFormat,
                        audioSpeed: config.audioSpeed || defaultConfig.audioSpeed,
                        audioInstructions: config.audioInstructions || "",
                        videoSeconds: config.videoSeconds || "6",
                        videoMode: config.videoMode || "auto",
                        vquality: config.vquality || "1080P",
                        videoGenerateAudio: config.videoGenerateAudio || "true",
                        videoWatermark: config.videoWatermark || "false",
                        videoSeed: config.videoSeed || "",
                        videoOutputFormat: config.videoOutputFormat || "mp4",
                        claudeStream: config.claudeStream === "false" ? "false" : "true",
                        claudeThinking: config.claudeThinking === "true" ? "true" : "false",
                        claudeMaxTokens: config.claudeMaxTokens || "2048",
                        canvasImageCount: config.canvasImageCount || "3",
                        imageModels: Array.isArray(persistedConfig.imageModels) ? normalizeModelList(config.imageModels, channels) : filterModelsByCapability(models, "image"),
                        videoModels: Array.isArray(persistedConfig.videoModels) ? normalizeModelList(config.videoModels, channels) : filterModelsByCapability(models, "video"),
                        textModels: uniqueRawModels([
                            ...(Array.isArray(persistedConfig.textModels) ? normalizeModelList(config.textModels, channels) : filterModelsByCapability(models, "text")),
                            encodeChannelModel("default", DEFAULT_SERVER_TEXT_MODEL),
                        ]),
                        audioModels: Array.isArray(persistedConfig.audioModels) ? normalizeModelList(config.audioModels, channels) : filterModelsByCapability(models, "audio"),
                    },
                };
            },
        },
    ),
);

function ensureServerTextModel(channels: ModelChannel[]) {
    return channels.map((channel) => channel.id === "default"
        ? { ...channel, models: uniqueRawModels([...channel.models, DEFAULT_SERVER_TEXT_MODEL]) }
        : channel);
}

function shouldUpgradeDefaultTextModel(value: string | undefined) {
    return !value || value === "gpt-5.5" || value === "default::gpt-5.5";
}

function normalizeModelList(models: string[], channels: ModelChannel[]) {
    const allModelOptions = channels.flatMap((channel) => channel.models.map((model) => encodeChannelModel(channel.id, model)));
    return Array.from(new Set((models || []).map((model) => model.trim()).filter(Boolean)))
        .map((model) => normalizeModelOptionValue(model, channels))
        .filter((model) => !allModelOptions.length || allModelOptions.includes(model) || !isChannelModelValue(model));
}

export function stripClientProviderSecrets(config: Partial<AiConfig>): AiConfig {
    return {
        ...defaultConfig,
        ...config,
        apiKey: "",
        channels: Array.isArray(config.channels) ? config.channels.map((channel) => ({ ...channel, apiKey: "" })) : [],
    };
}

export function useEffectiveConfig(scope?: "canvas" | "image") {
    const config = useConfigStore((state) => state.config);
    const models = useBusinessConfigStore((state) => state.models);
    const tools = useBusinessConfigStore((state) => state.tools);
    const status = useBusinessConfigStore((state) => state.status);
    return useMemo(() => {
        const available = models.filter(model => !model.modelId.startsWith("demo-") && model.capabilities.some(capability => capability === "generate" || capability === "edit"));
        // Image defaults seed new work only; callers overlay saved drafts, nodes and explicit choices.
        const imageDefault = scope === "canvas" ? DEFAULT_CANVAS_IMAGE_MODEL : DEFAULT_IMAGE_MODEL;
        const preferred = scope ? [] : [config.imageModel, config.model].filter(value => value !== DEFAULT_IMAGE_MODEL);
        const fallback = scope ? imageDefault : config.imageModel;
        const selected = status === "ready" ? preferredImageModel(available, preferred) : undefined;
        const imageModel = selected?.modelId || fallback;
        const textModel = status === "ready" ? resolveToolModel({ models, tools, prices: [] }, "canvas-chat")?.modelId || "" : "";
        return { ...config, channelMode: "local" as const, imageModel, textModel,
            ...(scope && selected?.imageDefaults?.size ? { size: selected.imageDefaults.size } : {}),
            ...(scope && selected?.imageDefaults && (selected.imageDefaults.quality || ["gemini", "resolution", "resolution-1k", "resolution-8k", "resolution-4k", "pixel", "gpt"].includes(selected.imageParameterProfile || "") && selected.imageDefaults.resolution)
                ? { quality: selected.imageDefaults.quality || selected.imageDefaults.resolution! } : {}),
            model: scope || config.model === config.imageModel || config.model === DEFAULT_IMAGE_MODEL ? imageModel : config.model };
    }, [config, models, tools, status, scope]);
}

export function createModelChannel(channel?: Partial<ModelChannel>): ModelChannel {
    const apiFormat = normalizeApiFormat(channel?.apiFormat);
    return {
        id: channel?.id?.trim() || nanoid(),
        name: channel?.name?.trim() || "新渠道",
        baseUrl: channel?.baseUrl?.trim() || defaultBaseUrlForApiFormat(apiFormat),
        apiKey: channel?.apiKey || "",
        apiFormat,
        models: uniqueRawModels(channel?.models || []),
    };
}

export function encodeChannelModel(channelId: string, model: string) {
    return `${channelId}${CHANNEL_MODEL_SEPARATOR}${model.trim()}`;
}

export function isChannelModelValue(value: string) {
    return value.includes(CHANNEL_MODEL_SEPARATOR);
}

export function decodeChannelModel(value: string) {
    const index = value.indexOf(CHANNEL_MODEL_SEPARATOR);
    if (index < 0) return null;
    return { channelId: value.slice(0, index), model: value.slice(index + CHANNEL_MODEL_SEPARATOR.length) };
}

export function modelOptionName(value: string) {
    return decodeChannelModel(value)?.model || value;
}

export function modelOptionLabel(config: AiConfig, value: string) {
    if (imageModelIdentityHidden(value)) return imageModelDisplayName(value);
    const decoded = decodeChannelModel(value);
    if (!decoded) return value;
    const channel = config.channels.find((item) => item.id === decoded.channelId);
    return channel ? `${decoded.model}（${channel.name}）` : decoded.model;
}

export function modelOptionsFromChannels(channels: ModelChannel[]) {
    return uniqueModelOptions(channels.flatMap((channel) => channel.models.map((model) => encodeChannelModel(channel.id, model))));
}

export function normalizeModelOptionValue(value: string | undefined, channels: ModelChannel[]) {
    const model = (value || "").trim();
    if (!model) return "";
    const decoded = decodeChannelModel(model);
    if (decoded) {
        const channel = channels.find((item) => item.id === decoded.channelId);
        return channel && channel.models.includes(decoded.model) ? model : "";
    }
    const channel = channels.find((item) => item.models.includes(model)) || channels[0];
    return channel && channel.models.includes(model) ? encodeChannelModel(channel.id, model) : model;
}

export function resolveModelChannel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    const model = decoded?.model || value;
    const matched = decoded ? config.channels.find((channel) => channel.id === decoded.channelId) : config.channels.find((channel) => channel.models.includes(model));
    return matched || config.channels[0] || createModelChannel({ id: "default", name: "默认渠道", baseUrl: config.baseUrl, apiKey: config.apiKey, apiFormat: config.apiFormat, models: config.models.map(modelOptionName) });
}

export function resolveModelRequestConfig(config: AiConfig, value: string) {
    const channel = resolveModelChannel(config, value);
    return {
        ...config,
        model: modelOptionName(value || config.model),
        baseUrl: channel.baseUrl,
        apiKey: channel.apiKey,
        apiFormat: channel.apiFormat,
    };
}

function normalizeChannels(config: AiConfig) {
    const persistedChannels = Array.isArray(config.channels) ? config.channels : [];
    const channels = persistedChannels.map((channel, index) =>
        createModelChannel({
            ...channel,
            id: channel.id || (index === 0 ? "default" : `channel-${index + 1}`),
            name: channel.name || (index === 0 ? "默认渠道" : `渠道 ${index + 1}`),
            models: uniqueRawModels(channel.models || []).filter((model) => !["grok-imagine-video", "happyhorse-1.0"].includes(model.toLowerCase())),
        }),
    );
    if (!channels.length) {
        channels.push(
            createModelChannel({
                id: "default",
                name: "默认渠道",
                baseUrl: config.baseUrl || defaultConfig.baseUrl,
                apiKey: config.apiKey || "",
                apiFormat: config.apiFormat || defaultConfig.apiFormat,
                models: uniqueRawModels([...(config.models || []), config.model, config.imageModel, config.videoModel, config.textModel, config.audioModel]),
            }),
        );
    }
    return channels.map((channel) => ({ ...channel, models: uniqueRawModels(channel.models) }));
}

function normalizeVideoModelOption(value: string | undefined, channels: ModelChannel[]) {
    const normalized = normalizeModelOptionValue(value || "happyhorse-1.1", channels);
    return ["grok-imagine-video", "happyhorse-1.0"].includes(modelOptionName(normalized).toLowerCase())
        ? normalizeModelOptionValue("happyhorse-1.1", channels)
        : normalized;
}

export function defaultBaseUrlForApiFormat(apiFormat: ApiCallFormat) {
    return apiFormat === "gemini" ? GEMINI_BASE_URL : OPENAI_BASE_URL;
}

function normalizeApiFormat(apiFormat: unknown): ApiCallFormat {
    return apiFormat === "gemini" ? "gemini" : "openai";
}

function uniqueRawModels(models: string[]) {
    return Array.from(new Set((models || []).map((model) => modelOptionName(model).trim()).filter(Boolean)));
}

function uniqueModelOptions(models: string[]) {
    return Array.from(new Set((models || []).map((model) => model.trim()).filter(Boolean)));
}

export function buildApiUrl(baseUrl: string, path: string) {
    let normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
    normalizedBaseUrl = normalizeArkPlanBaseUrl(normalizedBaseUrl);
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    const apiBaseUrl = lowerBaseUrl.endsWith("/v1") || lowerBaseUrl.endsWith("/api/v3") || lowerBaseUrl.endsWith("/api/plan/v3") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1`;
    return `${apiBaseUrl}${path}`;
}

function normalizeArkPlanBaseUrl(baseUrl: string) {
    try {
        const url = new URL(baseUrl);
        const path = url.pathname.replace(/\/+$/, "");
        const lowerPath = path.toLowerCase();
        const arkPlanIndex = lowerPath.indexOf("/api/plan/v3");
        if (arkPlanIndex < 0) return baseUrl;
        const end = arkPlanIndex + "/api/plan/v3".length;
        if (lowerPath.length !== end && lowerPath[end] !== "/") return baseUrl;
        url.pathname = path.slice(0, end);
        url.search = "";
        url.hash = "";
        return url.toString().replace(/\/+$/, "");
    } catch {
        return baseUrl;
    }
}
