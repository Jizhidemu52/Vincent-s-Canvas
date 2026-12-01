import { z } from "zod";

/** Public input vocabulary only. Authoring rules are never bundled into the client. */
export const creativePromptScenes = [
  "text-to-style", "style-to-sketch", "local-restyle", "garment-colorway", "back-design",
  "pattern-extract", "pattern-colorway", "accessory-design", "pattern-craft", "virtual-try-on", "sketch-to-photo",
] as const;
export const promptScenes = [
  ...creativePromptScenes, "series-recipe",
  "workflow-step", "print-placement", "garment-presentation", "free-optimize", "batch-optimize", "reverse-prompt", "video-motion",
] as const;
export const promptInputSchema = z.object({
  scene: z.enum(promptScenes),
  fields: z.record(z.string().max(100), z.unknown()).default({}),
  userText: z.string().max(20_000).default(""),
  referenceRoles: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  mode: z.enum(["generate", "edit", "video"]).default("edit"),
  outputLanguage: z.enum(["en", "zh"]).optional(),
  hasMask: z.boolean().default(false),
  maskReferenceIndex: z.number().int().min(1).max(49).optional(),
  compilationId: z.string().uuid().optional(),
  preparation: z.literal("original").optional(),
}).strict().superRefine((input, context) => {
  if (JSON.stringify(input.fields).length > 30_000) context.addIssue({ code: "custom", message: "场景设置超过 30 KB" });
  if ((input.scene === "video-motion") !== (input.mode === "video")) context.addIssue({ code: "custom", message: "视频动效场景必须使用视频模式" });
  if (input.mode === "video" && (input.hasMask || input.maskReferenceIndex !== undefined)) context.addIssue({ code: "custom", message: "视频动效不支持图片编辑蒙版" });
});
export type PromptInput = z.infer<typeof promptInputSchema>;
export type PromptScene = typeof promptScenes[number];
export type PromptInputData = z.input<typeof promptInputSchema>;

export const promptCompilationRequestSchema = z.object({
  requestId: z.string().min(8).max(200).regex(/^[a-zA-Z0-9:_-]+$/),
  modelConfigId: z.string().min(1).max(200),
  toolKey: z.string().max(100).optional(),
  promptInput: promptInputSchema,
  sourceUrls: z.array(z.string().max(2_000)).max(50).default([]),
}).strict();
export type PromptCompilationRequest = z.infer<typeof promptCompilationRequestSchema>;
export const polishPromptRequestSchema = promptCompilationRequestSchema.pick({ requestId: true }).extend({ text: z.string().trim().min(1).max(20_000) });
export type PolishPromptRequest = z.infer<typeof polishPromptRequestSchema>;
export type PublicPromptCompilation = {
  id: string;
  requestId: string;
  status: "optimizing" | "success" | "failed" | "uncertain";
  prompt?: string;
  summaryZh?: string;
  /** A clarification is a completed planning result, not permission to generate. */
  questions?: string[];
  method?: "template" | "minimal" | "llm";
  optimized: boolean;
  errorCode?: string;
  message?: string;
};

export function requiredPromptScene(toolKey: string | undefined): PromptScene | undefined {
  if (toolKey === "series-recipe") return "series-recipe";
  const key = toolKey?.replace(/^creative-/, "");
  return toolKey?.startsWith("creative-") && (creativePromptScenes as readonly string[]).includes(key!) ? key as PromptScene : undefined;
}

export const promptRecipeSettingsSchema = z.object({
  name: z.string().trim().min(1).max(120), enabled: z.boolean(),
  modelConfigId: z.string().min(1).max(200).nullable(),
  failurePolicy: z.enum(["stop", "fallback"]).default("stop"),
});
export const polishInstructionSettingsSchema = z.object({ polishInstruction: z.string().trim().min(1).max(20_000) }).strict();
export const promptSettingsUpdateSchema = z.union([polishInstructionSettingsSchema, promptRecipeSettingsSchema]);
export const promptRecipeVersionSchema = z.object({
  /** Missing on existing immutable versions means the original LLM strategy. */
  executionStrategy: z.enum(["llm", "minimal", "template-first"]).optional(),
  systemPrompt: z.string().trim().min(1).max(100_000),
  fieldTemplate: z.string().max(30_000).default(""),
  modelOverrides: z.record(z.string().max(200), z.string().max(30_000)).default({}),
  fallbackPrompt: z.string().max(20_000).default(""),
  outputLanguage: z.enum(["en", "zh"]).default("en"),
  changeNote: z.string().trim().max(2_000).default(""),
});
export type PromptRecipeSettings = z.infer<typeof promptRecipeSettingsSchema>;
export type PromptRecipeVersionContent = z.infer<typeof promptRecipeVersionSchema>;
export type AdminPromptRecipeVersion = PromptRecipeVersionContent & { id: string; recipeKey: string; version: number; contentHash: string; createdBy: string; createdAt: string };
export type AdminPromptRecipe = PromptRecipeSettings & { polishInstruction?: string; key: string; currentVersionId: string | null; updatedAt: string };
export type PromptRecipeStats = {
  total: number; success: number; failed: number; cacheHits: number; averageLatencyMs: number | null;
  inputTokens: number; outputTokens: number; actualCost: number; estimatedCost: number; unknownCostCount: number;
  costs: Array<{ currency: string; actual: number; estimated: number; unknownCount: number }>;
  promptQuality?: { measured: number; overRecommended: number; avoidPhrases: number; templateCompilations: number; clarifications: number };
};
export type AdminPromptCompilation = PublicPromptCompilation & {
  /** Server-only: explicit administrator recipe test, never accepted from public input. */
  adminTest?: boolean;
  userId: string; recipeKey: string; recipeVersionId: string;
  modelConfigId: string; targetModelConfigId: string;
  inputSnapshot: { promptInput: PromptInput; sourceUrls: string[] };
  inputHash: string; reusedFromId: string | null; cacheHit: boolean;
  /** Admin-only diagnostics: the compiler accepts a trusted HTTP status and fixed reason category, never provider error text. */
  upstreamStatus?: number; upstreamReason?: string;
  upstreamOutcome?: "unknown";
  rawResponse: string | null; latencyMs: number | null;
  promptMetrics?: { characters: number; words: number; avoidPhrases: number; overRecommended: boolean };
  inputTokens: number | null; outputTokens: number | null;
  actualCost: number | null; estimatedCost: number | null; currency: string;
  createdAt: string; completedAt: string | null;
};
