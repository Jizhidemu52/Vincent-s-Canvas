import { MARK_IMAGE_MODELS, MARK_GPT26_IMAGE_MODELS, MARK_EXTRA_IMAGE_MODELS } from "./mark-image-models";

import { NANO_BANANA_3_MODEL, NANO_BANANA_PRO_MODEL } from "./nano-banana-image-options";

export const IMAGE_REFERENCE_MAX_BYTES = 20 * 1024 * 1024;
const models = new Set<string>(
    [...MARK_IMAGE_MODELS, ...MARK_GPT26_IMAGE_MODELS, ...MARK_EXTRA_IMAGE_MODELS].map((model) => model.modelId),
);
models.add(NANO_BANANA_3_MODEL);
models.add(NANO_BANANA_PRO_MODEL);
models.add("mai-image-2.6-flash");
models.add("mai-image-2.7-flash");

export function referenceByteLimit(protocol: unknown, modelId: unknown, workflow: unknown) {
    return protocol === "apimart" && !workflow && typeof modelId === "string" && models.has(modelId)
        ? IMAGE_REFERENCE_MAX_BYTES
        : undefined;
}

export function referenceSizeMessage(index: number, bytes: number, limit: number) {
    if (bytes === 0) return `第 ${index + 1} 张参考图为空，请重新选择原图。`;
    const size = (bytes / 1048576).toFixed(2);
    const limitMiB = limit / 1048576;
    if (bytes > limit && Number(size) === limitMiB) {
        return `第 ${index + 1} 张参考图超过 ${limitMiB} MiB 上限 ${bytes - limit} 字节。`;
    }
    return `第 ${index + 1} 张参考图为 ${size} MiB，超过 ${limitMiB} MiB。`;
}
