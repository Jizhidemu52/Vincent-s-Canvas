export const NANO_BANANA_3_MODEL = "gemini-nano-banana-3";
export const NANO_BANANA_PRO_MODEL = "gemini-3-pro-image-preview-official";
export const NANO_BANANA_PRO_RATIOS = ["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "21:9"];
export const NANO_BANANA_3_RATIOS = [...NANO_BANANA_PRO_RATIOS, "1:4", "4:1", "1:8", "8:1"];
export const NANO_BANANA_PRO_RESOLUTIONS = ["1k", "2k", "4k"];
export const NANO_BANANA_3_RESOLUTIONS = [...NANO_BANANA_PRO_RESOLUTIONS, "8k"];
export const NANO_BANANA_3_THINKING = ["minimal", "medium", "high"];
export const NANO_BANANA_REFERENCE_LIMIT = 14;

export function isNanoBananaImageModel(model: unknown): model is typeof NANO_BANANA_3_MODEL | typeof NANO_BANANA_PRO_MODEL {
  return model === NANO_BANANA_3_MODEL || model === NANO_BANANA_PRO_MODEL;
}
