import { MARK_GPT26_IMAGE_MODELS, MARK_IMAGE_MODELS, MARK_IMAGE_PROVIDER_ID } from "../../shared/mark-image-models";
import { NANO_BANANA_3_MODEL, NANO_BANANA_PRO_MODEL } from "../../shared/nano-banana-image-options";
import { QWEN_IMAGE_MODEL } from "../../shared/qwen-image-options";

/** Public UI capability hint; never includes provider addresses or credentials. */
export function imageParameterProfile(protocol: unknown, modelId: unknown, providerId?: unknown) {
  const model = String(modelId).toLowerCase();
  if (protocol === "apimart" && providerId === MARK_IMAGE_PROVIDER_ID && [...MARK_IMAGE_MODELS, ...MARK_GPT26_IMAGE_MODELS].some(item => item.modelId === model)) {
    return model === "gemini-nano-banana-2.1" ? "resolution-1k" : model.startsWith("gpt-image-2.6-") ? "quality-resolution-v2" : "quality-resolution";
  }
  if (protocol !== "apimart") return model === "gemini-3.1-flash-image" ? "unverified"
    : model === "gpt-image-2.5-flare" || model === "gpt-image-2.5-sunburst" ? "standard-flex-plus"
      : model === "gpt-image-2" ? "standard-flex" : "standard";
  if (model === "mai-image-2.7-flash") return "mai-image-v2";
  if (model === NANO_BANANA_3_MODEL) return "resolution-8k";
  if (model === NANO_BANANA_PRO_MODEL) return "resolution-4k";
  if (model === QWEN_IMAGE_MODEL) return "qwen-image";
  if (model === "mai-image-2.6-flash") return "mai-image";
  if (model === "seedream-5-5") return "seedream55";
  if (model.includes("midjourney-blend")) return "midjourney-blend";
  if (model === "grok-imagine-image-2.0") return "grok-image";
  if (model.includes("midjourney")) return "midjourney";
  if (model.includes("gemini") || model.includes("nano-banana")) return "gemini";
  if (model.includes("gpt-image-2") || model.includes("vcen-gpt2")) return "gpt";
  return "standard";
}
