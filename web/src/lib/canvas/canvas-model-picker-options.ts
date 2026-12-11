import type { imageModelProfile } from "@/lib/image-model-settings";

export type CanvasModelOption = {
    value: string;
    name: string;
    description?: string;
    channel?: string;
    family: string;
    icon?: string;
    details: string[];
    usageModelId?: string;
    backupImage?: boolean;
    isFeatured?: boolean;
    displayOrder?: number | null;
};

/** Only inspect the already-published label, never a hidden provider/model identifier. */
export function canvasModelPresentation(label: string) {
    const channel = /^(?:aplmart|apimart)[-\s]+/i.test(label) ? "APIMart" : undefined;
    const visibleName = label.replace(/^(?:aplmart|apimart)[-\s]+/i, "").trim();
    const names: Record<string, string> = {
        "gpt2": "GPT Image 2", "gpt-image-2": "GPT Image 2",
        "gpt2.5-flare": "GPT Image 2.5 Flare", "gpt-image-2.5-flare": "GPT Image 2.5 Flare",
        "gpt2.5-sunburst": "GPT Image 2.5 Sunburst", "gpt-image-2.5-sunburst": "GPT Image 2.5 Sunburst",
        "gpt2.6-flare": "GPT Image 2.6 Flare", "gpt-image-2.6-flare": "GPT Image 2.6 Flare",
        "gpt2.6-sunburst": "GPT Image 2.6 Sunburst", "gpt-image-2.6-sunburst": "GPT Image 2.6 Sunburst",
        "mai2.6-flash": "MAI Image 2.6 Flash", "mai-image-2.6-flash": "MAI Image 2.6 Flash",
        "mai2.7-flash": "MAI Image 2.7 Flash", "mai-image-2.7-flash": "MAI Image 2.7 Flash",
        "seedream-5-5": "豆包生图",
        "nano2.1": "Nano Banana 2.1", "nano2": "Nano Banana 2",
        "gpt6-astra": "GPT-6 Astra", "gpt-6-astra": "GPT-6 Astra",
        "kling-v4-flash": "Kling V4 Flash",
        "happyhorse1.1": "HappyHorse 1.1", "mj-blend": "Midjourney Blend", "grok2": "Grok Image 2",
    };
    const name = names[visibleName.toLowerCase()] || visibleName;
    const families: Array<[RegExp, string, string?]> = [
        [/claude|anthropic/i, "Anthropic", "/icons/claude.svg"],
        [/gemini|google|nano[ -]?banana/i, "Google", "/icons/gemini.svg"],
        [/gpt|openai/i, "OpenAI", "/icons/openai.svg"],
        [/grok|\bxai\b/i, "xAI", "/icons/grok.svg"],
        [/\bmai\b/i, "Microsoft"],
        [/\bqwen\b/i, "阿里千问"],
        [/豆包|seedream/i, "豆包"],
        [/deepseek/i, "DeepSeek", "/icons/deepseek.svg"],
        [/\bglm\b|智谱/i, "智谱", "/icons/glm.svg"],
        [/midjourney|\bmj\b/i, "Midjourney"],
        [/kling|可灵/i, "可灵"],
        [/happyhorse/i, "HappyHorse"],
    ];
    const match = families.find(([pattern]) => pattern.test(name));
    return { name, channel, family: match?.[1] || "其他模型", icon: match?.[2] };
}

export function canvasImageModelDetails(profile: ReturnType<typeof imageModelProfile>, references: { minimum: number; maximum: number; supportsReferences: boolean }, translate?: (source: string, parameters?: Record<string, string | number>) => string) {
    if (!profile.verified) return [translate ? translate("渠道默认参数") : "渠道默认参数"];
    const details: string[] = [];
    const resolutions = profile.resolutions.length ? profile.resolutions : profile.qualities.filter(value => /^\d+(?:\.\d+)?k$/i.test(value));
    if (resolutions.length) details.push(resolutions.map(value => value.toUpperCase()).join(" / "));
    if (profile.kind === "mai-image") details.push(profile.mai27 ? "图生图尺寸由模型决定 · PNG" : "图生图约 100 万像素 · PNG");
    if (references.supportsReferences) {
        const count = references.minimum > 0 ? `${references.minimum}–${references.maximum}` : `最多 ${references.maximum}`;
        const referenceText = translate ? references.minimum > 0
            ? translate("{minimum}–{maximum} 张参考图", { minimum: references.minimum, maximum: references.maximum })
            : translate("最多 {count} 张参考图", { count: references.maximum }) : `${count} 张参考图`;
        const limit = profile.kind === "resolution-1k" ? "（工作台上限）" : "";
        details.push(`${referenceText}${translate ? translate(limit) : limit}`);
    }
    if (!profile.requiresPrompt) details.push("无需提示词");
    return translate ? details.map(detail => translate(detail)) : details;
}

/** Featured membership and order are server-owned; selection never changes their ranking. */
export function commonCanvasModels(options: readonly CanvasModelOption[]) {
    const order = (option: CanvasModelOption) => typeof option.displayOrder === "number" && Number.isFinite(option.displayOrder) ? option.displayOrder : Number.MAX_SAFE_INTEGER;
    return options.filter(option => option.isFeatured === true).sort((left, right) => order(left) - order(right)).slice(0, 5);
}

export function canvasModelGroups(options: readonly CanvasModelOption[]) {
    const groups = new Map<string, CanvasModelOption[]>();
    for (const option of options) groups.set(option.family, [...(groups.get(option.family) || []), option]);
    return [...groups].map(([name, models]) => ({ name, models }));
}
