import { MARK_IMAGE_MODELS, MARK_GPT26_IMAGE_MODELS, MARK_EXTRA_IMAGE_MODELS } from "./mark-image-models";

export const IMAGE_REFERENCE_MAX_BYTES = 20 * 1024 * 1024;
const models = new Set<string>(
    [...MARK_IMAGE_MODELS, ...MARK_GPT26_IMAGE_MODELS, ...MARK_EXTRA_IMAGE_MODELS].map((model) => model.modelId),
);
models.add("mai-image-2.6-flash");
models.add("mai-image-2.7-flash");

export function referenceByteLimit(protocol: unknown, modelId: unknown, workflow: unknown) {
    return protocol === "apimart" && !workflow && typeof modelId === "string" && models.has(modelId)
        ? IMAGE_REFERENCE_MAX_BYTES
        : undefined;
}

export function referenceSizeMessage(index: number, bytes: number, limit: number) {
    return bytes === 0
        ? `第 ${index + 1} 张参考图为空，请重新选择原图。`
        : `第 ${index + 1} 张参考图为 ${(bytes / 1048576).toFixed(2)} MiB，超过 ${limit / 1048576} MiB。`;
}
