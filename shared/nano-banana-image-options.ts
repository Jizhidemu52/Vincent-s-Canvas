export const NANO_BANANA_3_MODEL = "gemini-nano-banana-3";
export const NANO_BANANA_PRO_MODEL = "gemini-3-pro-image-preview-official";
export const NANO_BANANA_PRO_RATIOS = ["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "21:9"];
export const NANO_BANANA_3_RATIOS = [...NANO_BANANA_PRO_RATIOS, "1:4", "4:1", "1:8", "8:1"];
export const NANO_BANANA_PRO_RESOLUTIONS = ["1k", "2k", "4k"];
export const NANO_BANANA_3_RESOLUTIONS = [...NANO_BANANA_PRO_RESOLUTIONS, "8k"];
export const NANO_BANANA_3_THINKING = ["minimal", "medium", "high"];
export const NANO_BANANA_REFERENCE_LIMIT = 14;

export type NanoBananaQuickAction = { mode: "variants"; count: 2 | 3 | 4 } | { mode: "parts" };

export function nanoBananaQuickRequest(action: NanoBananaQuickAction | undefined) {
  if (action?.mode === "variants") return { nanoBananaAction: "variants", nanoBananaCount: action.count } as const;
  if (action?.mode === "parts") return { nanoBananaAction: "parts", size: "1:1", resolution: "1k", background: "transparent" } as const;
  return {};
}

export const NANO_BANANA_PARTS_PROMPT = "将参考图拆成三个独立的图片文件。第一张是去除所有主体及其投影后补齐的背景，第二张是主要物体的透明 PNG，第三张是另一处独立物体或图案的透明 PNG。保留物体原有的形状、材质、颜色、大小和相对位置，三张均使用相同画幅。每份单独输出，禁止拼成九宫格、画上说明文字或混入其他部件。";

export function isNanoBananaImageModel(model: unknown): model is typeof NANO_BANANA_3_MODEL | typeof NANO_BANANA_PRO_MODEL {
  return model === NANO_BANANA_3_MODEL || model === NANO_BANANA_PRO_MODEL;
}
