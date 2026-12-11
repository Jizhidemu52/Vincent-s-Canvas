import { useBusinessConfigStore } from "@/stores/use-business-config-store";
import { referenceSizeMessage } from "../../../shared/image-reference-limit";
import type { ImageReferenceItem, ImageReferenceOrigin, ReferenceImage } from "@/types/image";
import { AVIF_REFERENCE_UNSUPPORTED_MESSAGE } from "../../../shared/generation-error";
import { NANO_BANANA_REFERENCE_LIMIT } from "../../../shared/nano-banana-image-options";
import { QWEN_IMAGE_REFERENCE_LIMIT, QWEN_IMAGE_REFERENCE_MAX_BYTES, QWEN_IMAGE_REFERENCE_MIMES } from "../../../shared/qwen-image-options";
import { uiText } from "./i18n";
import { imageModelProfile } from "./image-model-settings";
import { isAdminRole, useUserStore } from "@/stores/use-user-store";
import { serverMediaId } from "@/services/canvas-media-links";

export type ImageReferenceValidation = {
    warning?: string;
    valid: boolean;
    message?: string;
    minimum: number;
    maximum: number;
    supportsReferences: boolean;
};

export function referencePolicyForModel(modelId: string, profile = imageModelProfile(modelId)): Omit<ImageReferenceValidation, "valid" | "message"> & { label: string } {
    const normalized = modelId.trim().toLowerCase();
    const label = (name: string) => isAdminRole(useUserStore.getState().user?.role) ? name : "当前模型";
    if (profile.backup) return { label: "当前备用模型", minimum: 0, maximum: 10, supportsReferences: true };
    if (profile.kind === "seedream55") return { label: "豆包生图", minimum: 0, maximum: 10, supportsReferences: true };
    if (profile.kind === "qwen-image") return { label: "Qwen Image 3.0", minimum: 0, maximum: QWEN_IMAGE_REFERENCE_LIMIT, supportsReferences: true };
    if (profile.kind === "mai-image") return { label: label(profile.mai27 ? "MAI Image 2.7 Flash" : "MAI Image 2.6 Flash"), minimum: 0, maximum: 5, supportsReferences: true };
    if (profile.kind === "quality-resolution") return { label: label("当前出图模型"), minimum: 0, maximum: 16, supportsReferences: true };
    if (profile.kind === "resolution-8k" || profile.kind === "resolution-4k") return { label: label(profile.kind === "resolution-8k" ? "Nano Banana 3" : "Nano Banana Pro"), minimum: 0, maximum: NANO_BANANA_REFERENCE_LIMIT, supportsReferences: true };
    if (profile.kind === "resolution-1k") return { label: "当前工作台（应用限制，并非渠道固定上限）", minimum: 0, maximum: 16, supportsReferences: true };
    if (profile.kind === "grok-image") return { label: label("Grok Image 2"), minimum: 0, maximum: 3, supportsReferences: true };
    if (profile.kind === "midjourney-blend") return { label: label("Midjourney Blend"), minimum: 2, maximum: 4, supportsReferences: true };
    if (profile.kind === "midjourney") return { label: label("当前工作台的 Midjourney 参考图"), minimum: 0, maximum: 16, supportsReferences: true };
    if (profile.kind === "gpt") return { label: label("APIMart GPT-Image-2"), minimum: 0, maximum: 15, supportsReferences: true };
    if (profile.kind === "gemini") return { label: label("Gemini 3.1 Flash"), minimum: 0, maximum: 14, supportsReferences: true };
    if (normalized.includes("gpt-image-2")) return { label: label("GPT-Image-2"), minimum: 0, maximum: 16, supportsReferences: true };
    return { label: "当前模型", minimum: 0, maximum: 16, supportsReferences: true };
}

export function validateImageReferences(modelId: string, references: ReferenceImage[], profile?: ReturnType<typeof imageModelProfile>): ImageReferenceValidation {
    const policy = referencePolicyForModel(modelId, profile);
    if (!policy.supportsReferences && references.length) return { ...policy, valid: false, message: "当前模型不支持参考图，请移除参考图或切换模型。" };
    if (references.length < policy.minimum || references.length > policy.maximum) {
        const range = policy.minimum === policy.maximum ? `${policy.maximum}` : `${policy.minimum} 至 ${policy.maximum}`;
        return { ...policy, valid: false, message: `${policy.label} 需要 ${range} 张参考图。` };
    }
    const actualProfile = profile || imageModelProfile(modelId);
    const model = useBusinessConfigStore.getState().models.find(item => item.id === modelId || item.modelId === modelId || item.name === modelId);
    const limit = model?.referenceMaxBytes;
    let warning: string | undefined;
    for (const [index, reference] of references.entries()) {
        const dataMatch = /^data:([^;,]+);base64,(.*)$/s.exec(reference.dataUrl || "");
        const bytes = reference.bytes ?? (dataMatch ? Math.floor(dataMatch[2]!.length * 3 / 4) - (dataMatch[2]!.endsWith("==") ? 2 : dataMatch[2]!.endsWith("=") ? 1 : 0) : undefined);
        if (limit && bytes !== undefined && bytes > limit && !warning) warning = referenceSizeMessage(index, bytes, limit) + " 可在提交时压缩副本。";
        const message = imageReferenceFileError({ name: reference.name, size: bytes, type: reference.type || dataMatch?.[1] }, actualProfile);
        if (message) return { ...policy, valid: false, message };
    }
    return { ...policy, valid: true, ...(warning ? { warning } : {}) };
}

/** Recheck the resolved original File before upload; URL references may lack byte metadata. */
export function imageReferenceFileError(file: { name?: string; size?: number; type?: string }, profile: Pick<ReturnType<typeof imageModelProfile>, "kind">) {
    if (file.type?.toLowerCase() === "image/avif") return uiText(AVIF_REFERENCE_UNSUPPORTED_MESSAGE);
    const kind = profile.kind;
    if (kind !== "grok-image" && kind !== "gemini" && kind !== "midjourney-blend" && kind !== "seedream55" && kind !== "qwen-image") return undefined;
    const maximumMiB = kind === "seedream55" ? 30 : kind === "midjourney-blend" ? 12 : 10;
    const label = file.name ? `参考图 ${file.name}` : "参考图";
    if (file.size !== undefined && (!Number.isFinite(file.size) || file.size <= 0)) return `${label}为空或大小无效，请重新添加原图；尚未提交生成。`;
    if (file.size !== undefined && file.size > (kind === "qwen-image" ? QWEN_IMAGE_REFERENCE_MAX_BYTES : maximumMiB * 1024 * 1024)) {
        return `${label}（${(file.size / 1024 / 1024).toFixed(2)} MiB）超过当前模型单张 ${maximumMiB} MiB 上限。请另存较小副本或切换模型；原图未修改，尚未提交生成。`;
    }
    if (kind === "seedream55") {
        if (file.type && !["image/jpeg", "image/png", "image/webp", "image/bmp", "image/tiff", "image/gif", "image/heic", "image/heif"].includes(file.type.toLowerCase())) return `${label}格式不支持，请使用 JPEG、PNG、WebP、BMP、TIFF、GIF、HEIC 或 HEIF；原图未修改，尚未提交生成。`;
    } else if (kind === "qwen-image") {
        if (file.type && !(QWEN_IMAGE_REFERENCE_MIMES as readonly string[]).includes(file.type.toLowerCase())) return `${label}格式不支持，请使用 JPEG、PNG、WebP、BMP、TIFF 或 GIF。`;
    } else if (kind !== "midjourney-blend" && file.type && !["image/jpeg", "image/png", "image/webp"].includes(file.type.toLowerCase())) {
        return `${label}格式不支持，请使用 JPEG、PNG 或 WebP；原图未修改，尚未提交生成。`;
    }
    return undefined;
}

export function dedupeImageReferences(references: ImageReferenceItem[]) {
    const seen = new Set<string>();
    return references.filter((reference) => {
        const identity = imageReferenceIdentity(reference);
        if (seen.has(identity)) return false;
        seen.add(identity);
        return true;
    });
}

export function moveImageReference<T>(references: T[], fromIndex: number, toIndex: number) {
    if (fromIndex < 0 || toIndex < 0 || fromIndex >= references.length || toIndex >= references.length || fromIndex === toIndex) return references;
    const next = [...references];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved!);
    return next;
}

export function imageReferenceIdentity(reference: ImageReferenceItem) {
    const assetId = reference.serverAssetId || reference.sourceAssetId || serverMediaId(reference.url || "") || serverMediaId(reference.dataUrl || "");
    if (assetId) return `server-asset:${assetId}`;
    if (reference.storageKey) return `storage:${reference.storageKey}`;
    if (reference.url && !reference.url.startsWith("data:")) return `url:${reference.url}`;
    if (reference.dataUrl && !reference.dataUrl.startsWith("data:")) return `url:${reference.dataUrl}`;
    return `reference:${reference.referenceKey}`;
}

export function createImageReferenceItem(reference: ReferenceImage, origin: ImageReferenceOrigin): ImageReferenceItem {
    return {
        ...reference,
        referenceKey: `${origin}:${reference.id}`,
        origin,
        originLabel: referenceOriginLabel(origin),
    };
}

function referenceOriginLabel(origin: ImageReferenceOrigin) {
    if (origin === "asset") return "素材库";
    if (origin === "canvas") return "画布";
    if (origin === "connection") return "已连接";
    if (origin === "clipboard") return "剪切板";
    if (origin === "generated") return "生成结果";
    if (origin === "template") return "模板";
    return "上传";
}
