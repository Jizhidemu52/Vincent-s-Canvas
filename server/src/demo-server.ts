import { authenticateDemoAccount, demoAccounts } from "./demo-accounts";
import { videoResultMimeType } from "./video-result-type";
import { videoFileExtension } from "../../shared/video-output";
import { publicTaskFailurePayload } from "../../shared/generation-error";
import { readDemoTaskProgress } from "./task-progress";
import { logDemoRequest } from "./request-logging";
import { taskSubmissionSchema, batchSubmissionSchema, type TaskSubmission } from "../../shared/task-contracts";
import type { PromptInput } from "../../shared/prompt-contracts";
import { hashAssetContent, requestedContentHash } from "./asset-content-hash";
import { z, ZodError } from "zod";
import { demoTaskSummary, pageDemoRecords, parseDemoTaskFilters } from "./demo-list-pagination";
import { singleImageTaskParameters } from "./image-task-policy";
import { imageTaskApiReplacer, imageTaskFailureDetail, imageTaskPauseReason, type ImageTaskFailureDetail, type ImageTaskFailurePhase } from "./image-task-diagnostics";
import { assetMetadataSchema } from "./asset-metadata";
import { appendDemoDownloadReceipt, demoDownloadProjection, demoDownloadReceiptSchema, type DemoDownloadReceipt } from "./demo-asset-receipts";
import { assignDemoPublicModelNumbers, isSelectableCreativeModel, presentAdminModel, presentPublicModel } from "./model-presentation";
import { redactDesignerModelData } from "./model-privacy";
import { openAiImageParameters } from "./openai-image-parameters";
import { applyImagePromptExclusions, validateImagePromptExclusions } from "./image-prompt-exclusions";
import { ImageEditInputError, prepareImageEditInput, type ImageEditInput } from "./image-edit-input";
import { deploymentFeatures } from "./deployment-features";
import { billedDemoCredits, resolveStandaloneDemoUser } from "./demo-standalone-mode";
import { serveStandaloneWeb } from "./demo-standalone-web";
import { recraftTools, recraftProviderId, isRecraftAction, type RecraftAction } from "../../shared/recraft-tools";
import { runRecraftImage, validateRecraftSource } from "./recraft-image";
import { queryProviderTaskStatus } from "./provider-status-query";
import { ProviderSubmissionRejected } from "./provider-submission-policy";
import { ApiMartImageProviderFailure, ApiMartImageQueryRetryable, apiMartImageModel, preflightApiMartImageRequest, runApiMartImageTask } from "./apimart-image";
import { createDemoMarkProvider } from "./demo-mark-provider";
import { backupImageBaseUrl, backupImageModel, backupImageModels, backupImageProviderId } from "../../shared/backup-image-models";
import { MARK_IMAGE_PROVIDER_ID } from "../../shared/mark-image-models";
import { QWEN_IMAGE_MODEL, QWEN_IMAGE_REFERENCE_LIMIT } from "../../shared/qwen-image-options";
import { listAvailableDemoModels, resolveDemoExternalProviders, videoModelConfigIds } from "./demo-provider-configuration";
import { applyDemoProviderCredentials } from "./demo-provider-credentials";
import { DEMO_STREAM_IDLE_TIMEOUT_SECONDS } from "./demo-server-config";
import { resolveDemoHost } from "./demo-network-config";
import { download88ApiImageResult, is88ApiImageGateway, is88ApiImageReceiptUncertain, is88ApiImageResultUrl, isOpenTokenImageModel, runOpenTokenImage, type OpenTokenImageModel } from "./opentoken-image";
import { createGenerationTiming } from "./generation-timing";
import { ANTHROPIC_MESSAGES_VERSION, buildClaudeMessagesRequest, buildGeminiRequestBody, ChatProtocolError, chatFailureMetadata, chatFunctionToolsSchema, chatResultWaitFailure, imageAgentModelInput, isClaudeMessagesModel, readClaudeResponse, readGeminiResponse, requestChatCompletion, requestClaudeStream } from "./routes/chat";
import { acceptsChatResultWait, chatResultTimeoutMs, chatResultWaitResponse } from "./chat-result-wait";
import { fetchProviderSubmission, readProviderSubmissionDiagnostics } from "./provider-submission-transport";
import { chatUpstreamFailureMessage } from "./chat-upstream-failure";
import { normalizeDemoPublicAssetOrigin } from "./demo-public-assets";
import { createDemoProviderVideoSources, resolveOwnedDemoVideoSources } from "./demo-video-sources";
import { createDemoVideoPlayback } from "./demo-video-playback";
import { decodeInlineImageResult, type InlineImageResult } from "./demo-task-result-assets";
import { ImageResultPersistenceError, imageResultExtension, storeImageResult } from "./image-result-storage";
import { DemoQuickImageConfigurationStore } from "./demo-quick-image-configuration";
import { ToolConfigurationError } from "./tool-configuration";
import { ImageResultProcessingError, validateQuickImageSource } from "./image-result-processing";
import { ImageResultVariantsError, imageResultVariantIds, isAuxiliaryImageResult, resolveImageResultVariants, type ImageResultAsset } from "./image-result-variants";
import { DemoAssetProjectStore } from "./demo-asset-projects";
import { canRestoreDemoAsset, demoAssetPurgeAfter, demoAssetContentResponse, demoAssetPage, demoAssetThumbnail, scheduleDemoAssetThumbnails } from "./demo-asset-library";
import { allowedAssetMimeTypes, normalizeAssetMime, validateAssetUpload, AssetMediaError } from "./asset-delivery";
import { assetBatchSchema } from "./asset-query";
import { createDemoBatchTaskInputs } from "./demo-batch-tasks";
import { buildVideoProviderRequest, getVideoModelCapability, isSupportedVideoModelId, supportedVideoModelIds, type ProviderVideoSource, type SupportedVideoModelId, type VideoProviderParameters, videoTaskStatusPath } from "./video-models";
import { isPublicHttpUrl, isPublicHttpsUrl } from "./apimart-upload";
import { preflightVideoSources, prepareVideoProviderSources } from "./video-source-preparation";
import { probeMediaBytes, type MediaMetadata } from "./media-probe";
import { readDemoRecovery } from "./demo-state-recovery";
import { DemoStateStore, DemoStorageError, demoAssetByteLength, demoAssetFields, materializeDemoAsset } from "./demo-state-store";
import { DemoDesignLibraryStore, handleDemoDesignLibrary } from "./demo-design-library";
import { DesignLibraryService } from "./design-library";
import { DemoCanvasDocumentStore } from "./demo-canvas-documents";
import { DemoPromptTemplateStore, handleDemoPromptTemplates } from "./demo-prompt-templates";
import { assertCanvasOwner, CanvasDocumentError } from "./canvas-document";
import { fileURLToPath } from "node:url";
import { DemoOaStore } from "./demo-oa-store";
import { verifyOaToken, OaError, OA_SESSION_TTL_SECONDS } from "./oa";
import { readReferenceImportBody, referenceImportFailure, runReferenceImportAction } from "./routes/reference-import";
import { moduleKeys, moduleIsEnabled, toolDefinitions, type ToolKey } from "../../shared/feature-catalog";
import { DemoToolConfigurationError, resolveDemoToolConfiguration } from "./demo-tool-configuration";
import { demoMaterialPresets, demoTryoutTask, type DemoTryoutInput } from "./demo-tryout";
import { outfitTryout, refineTryout, tryoutBatch, tryoutSubmission } from "../../shared/tryout-submission";
import { applyDefaultChatModel, CANVAS_DESIGN_CHAT_TOOL_KEY, INITIAL_CANVAS_DESIGN_CHAT_MODEL_ID, INITIAL_CHAT_MODEL_ID } from "./chat-model-policy";
import { sqlitePromptRecipeStore } from "./demo-prompt-recipes";
import { createDemoPromptCompiler, handleDemoPromptRecipes } from "./demo-prompt-runtime";
import { DemoAdmissionGate, DemoPromptBatchStore } from "./demo-prompt-batches";
import { promptHash } from "./prompt-recipe-store";
import { preparePromptTaskInput } from "./prompt-task-input";
import { prepareChatProfileInput, validateChatProfileOutput, type ChatPromptProfile } from "./prompt-chat-profiles";
import { imageAgentProviderPrompt, readImageAgentGenerationProfile } from "./image-agent-profile";
import { imageAgentClaudeStream } from "./image-agent-stream";
import { PromptOptimizationError } from "./prompt-safety";
import { imageAgentRepairMetadata } from "./image-agent-profile";
import { imageAgentVisionError } from "../../shared/image-agent-capabilities";
import { assertVideoMotionPolicy, ensureVideoMotionRecipe, videoMotionParameters, videoPreflightPrompt } from "./video-motion-input";

const sessions = new Map<string, string>();
const modules = moduleKeys;
const demoHost = resolveDemoHost();
const localTryout = demoHost === "127.0.0.1" && process.env.OA_LOGIN_ENABLED !== "true" && process.env.DEMO_CANVAS_TRYOUT_ENABLED === "true";
const demoModuleFlags = Object.fromEntries(modules.map(key => [key, key !== "canvas-tryout" || localTryout]));
// Preserve existing mock model IDs; adding a formal board must not renumber models.
const legacyDemoTools = ["detail-enhance", "image-edit", "angle-control", "seamless-stitch", "image", "video"]
  .map(key => toolDefinitions.find(item => item.toolKey === key)!);
const apiMartBaseUrl = (
  process.env.APIMART_BASE_URL || process.env.GPT_IMAGE_2_BASE_URL || "https://api.apimart.ai/v1"
).replace(/\/$/, "");
const demoPublicAssetOrigin = normalizeDemoPublicAssetOrigin(process.env.DEMO_PUBLIC_ASSET_ORIGIN);
let apiMartApiKey = process.env.APIMART_API_KEY?.trim() || process.env.GPT_IMAGE_2_API_KEY?.trim() || "";
const gptImage2ProviderId = "30000000-0000-4000-8000-000000000002";
const openTokenProviderId = "30000000-0000-4000-8000-000000000005";
const openTokenBaseUrl = (process.env.OPENTOKEN_BASE_URL || "https://cn2.gw.opentoken.io/v1").replace(/\/$/, "");
let openTokenApiKey = process.env.OPENTOKEN_API_KEY?.trim() || "";
const markImageProvider = createDemoMarkProvider({ apiKey: process.env.MARK_IMAGE_API_KEY, baseUrl: process.env.MARK_IMAGE_BASE_URL, enableSeedream55: process.env.DEMO_SEEDREAM55_ENABLED === "true" });
const demoProviderApiKeys = new Map<string, string>();
const demoBackupImageKey = process.env.BACKUP_ADOBE_API_KEY?.trim() || "";
const externalProviders = resolveDemoExternalProviders({ openTokenApiKey, apiMartApiKey });
const { hasOpenToken, hasApiMart, openTokenGptImage2ModelId, openTokenGptImage2ApiModelId, openTokenGptImage2DisplayName, openTokenGptImage25Models, openTokenGptChatModel, openTokenClaudeModel, officialNanoBanana2ModelId, openTokenGeminiDisplayName, officialNanoBanana2Capabilities, apiMartGptImage2ModelId, apiMartGptImage2PublicModelId, claudeModelIds } = externalProviders;
const gptImage2ModelId = apiMartGptImage2ModelId;
const geminiProviderId = "30000000-0000-4000-8000-000000000003";
const claudeProviderId = "30000000-0000-4000-8000-000000000006";
const openTokenClaudeProviderId = "30000000-0000-4000-8000-000000000007";
function demoChatProviderApiKey(providerId: string) {
  if (providerId === MARK_IMAGE_PROVIDER_ID) return markImageProvider.apiKey;
  if ([openTokenProviderId, openTokenClaudeProviderId].includes(providerId)) return openTokenApiKey;
  return demoProviderApiKeys.get(providerId)
    || ([gptImage2ProviderId, geminiProviderId, claudeProviderId].includes(providerId) ? apiMartApiKey : "");
}
const geminiModelId = "40000000-0000-4000-8000-000000000101";
const geminiFlashImageModelId = "40000000-0000-4000-8000-000000000102";
const midjourneyModelId = "40000000-0000-4000-8000-000000000103";
const midjourneyBlendModelId = "40000000-0000-4000-8000-000000000104";
const demoProviders: Array<Record<string, unknown>> = [
  {
    id: "30000000-0000-4000-8000-000000000001",
    name: "本地模拟 API",
    protocol: "custom",
    baseUrl: "http://127.0.0.1:3100/mock-provider",
    enabled: true,
    hasCredentials: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];
const demoModels: Array<Record<string, unknown>> = legacyDemoTools.map(
  (tool, index) => ({
    id: `40000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    providerId: demoProviders[0]!.id,
    providerName: demoProviders[0]!.name,
    workflowConfigId: null,
    workflowName: null,
    replacementModelConfigId: null,
    name: `${tool.label}模拟模型`,
    modelId: `demo-${tool.toolKey}`,
    capabilities: tool.capabilities,
    creditCost:
      tool.toolKey === "seamless-stitch" ? 0 : tool.toolKey === "video" ? 4 : 2,
    rmbCost:
      tool.toolKey === "seamless-stitch"
        ? 0
        : tool.toolKey === "video"
          ? 0.4
          : 0.2,
    concurrencyLimit: 5,
    enabled: tool.toolKey !== "video",
  }),
);
{
  demoProviders.push({
    id: openTokenProviderId,
    name: "OpenToken",
    protocol: "openai",
    baseUrl: openTokenBaseUrl,
    enabled: true,
    hasCredentials: Boolean(openTokenApiKey),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  demoModels.push({
    id: openTokenGptImage2ModelId,
    providerId: openTokenProviderId,
    providerName: "OpenToken",
    workflowConfigId: null,
    workflowName: null,
    replacementModelConfigId: null,
    name: openTokenGptImage2DisplayName,
    modelId: openTokenGptImage2ApiModelId,
    capabilities: ["generate", "edit"],
    creditCost: 4,
    rmbCost: 0,
    concurrencyLimit: 2,
    enabled: true,
  });
  for (const preset of backupImageModels) {
    if (!demoBackupImageKey) break;
    const providerId = backupImageProviderId;
    if (!demoProviders.some(provider => provider.id === providerId)) demoProviders.push({
      id: providerId, name: "88API", protocol: "openai", baseUrl: backupImageBaseUrl, enabled: true, hasCredentials: true,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    demoModels.push({ ...preset, providerId, providerName: "88API", protocol: "openai", capabilities: ["generate", "edit", "batch"],
      enabled: process.env.DEMO_BACKUP_IMAGE_MODELS?.split(",").includes(preset.modelId) === true,
      creditCost: 0, rmbCost: 0, concurrencyLimit: 2 });
  }
  for (const model of openTokenGptImage25Models) {
    demoModels.push({
      ...model,
      providerId: openTokenProviderId,
      providerName: "OpenToken",
      workflowConfigId: null,
      workflowName: null,
      replacementModelConfigId: null,
      capabilities: ["generate", "edit"],
      creditCost: 4,
      rmbCost: 0,
      concurrencyLimit: 2,
      enabled: true,
    });
  }
  demoProviders.push({
    id: openTokenClaudeProviderId,
    name: "OpenToken Claude",
    protocol: "anthropic",
    baseUrl: openTokenBaseUrl,
    enabled: true,
    hasCredentials: Boolean(openTokenApiKey),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  for (const [model, providerId, providerName] of [
    [openTokenGptChatModel, openTokenProviderId, "OpenToken"],
    [openTokenClaudeModel, openTokenClaudeProviderId, "OpenToken Claude"],
  ] as const) {
    demoModels.push({
      ...model,
      providerId,
      providerName,
      workflowConfigId: null,
      workflowName: null,
      replacementModelConfigId: null,
      capabilities: ["chat", "vision", "tools"],
      creditCost: 0,
      rmbCost: 0,
      concurrencyLimit: 2,
      enabled: true,
    });
  }
  demoModels.push({
    id: officialNanoBanana2ModelId,
    providerId: openTokenProviderId,
    providerName: "OpenToken",
    workflowConfigId: null,
    workflowName: null,
    replacementModelConfigId: null,
    name: openTokenGeminiDisplayName,
    modelId: "gemini-3.1-flash-image",
    capabilities: officialNanoBanana2Capabilities,
    creditCost: 4,
    rmbCost: 0,
    concurrencyLimit: 2,
    enabled: true,
  });
  demoProviders.push({
    id: claudeProviderId,
    name: "Anthropic Claude",
    protocol: "anthropic",
    baseUrl: apiMartBaseUrl.replace(/\/v1$/, ""),
    enabled: true,
    hasCredentials: Boolean(apiMartApiKey),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  for (const [index, modelId] of claudeModelIds.entries()) {
    demoModels.push({
      id: `40000000-0000-4000-8000-00000000012${index + 1}`,
      providerId: claudeProviderId,
      providerName: "Anthropic Claude",
      workflowConfigId: null,
      workflowName: null,
      replacementModelConfigId: null,
      name: modelId,
      modelId,
      capabilities: ["chat", "vision", "tools"],
      creditCost: 0,
      rmbCost: 0,
      concurrencyLimit: 2,
      enabled: true,
    });
  }
}
{
  demoProviders.push({
    id: gptImage2ProviderId,
    name: "APIMart 图片服务",
    protocol: "apimart",
    baseUrl: apiMartBaseUrl,
    enabled: true,
    hasCredentials: Boolean(apiMartApiKey),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  demoModels.push({
    id: gptImage2ModelId,
    providerId: gptImage2ProviderId,
    providerName: "GPT-Image-2",
    workflowConfigId: "demo-gpt-image-2",
    workflowName: "GPT-Image-2 async",
    replacementModelConfigId: null,
    name: "vcen gpt2",
    modelId: apiMartGptImage2PublicModelId,
    capabilities: ["generate", "edit", "upscale"],
    creditCost: 4,
    rmbCost: 0,
    concurrencyLimit: 2,
    enabled: true,
  });
  demoModels.push({
    id: geminiFlashImageModelId,
    providerId: gptImage2ProviderId,
    providerName: "APIMart 图片服务",
    workflowConfigId: null,
    workflowName: null,
    replacementModelConfigId: null,
    name: "Gemini 3.1 Flash 图片",
    modelId: "gemini-3.1-flash-image-preview",
    capabilities: ["generate", "edit"],
    creditCost: 4,
    rmbCost: 0,
    concurrencyLimit: 2,
    enabled: true,
  });
  demoModels.push({
    id: midjourneyModelId,
    providerId: gptImage2ProviderId,
    providerName: "APIMart 图片服务",
    workflowConfigId: null,
    workflowName: null,
    replacementModelConfigId: null,
    name: "Midjourney",
    modelId: "midjourney",
    capabilities: ["generate"],
    creditCost: 4,
    rmbCost: 0,
    concurrencyLimit: 2,
    enabled: true,
  });
  demoModels.push({
    id: midjourneyBlendModelId,
    providerId: gptImage2ProviderId,
    providerName: "APIMart image service",
    workflowConfigId: null,
    workflowName: null,
    replacementModelConfigId: null,
    name: "Midjourney Blend",
    modelId: "midjourney-blend",
    capabilities: ["generate"],
    creditCost: 4,
    rmbCost: 0,
    concurrencyLimit: 2,
    enabled: true,
  });
  demoProviders.push({
    id: geminiProviderId,
    name: "APIMart Gemini",
    protocol: "gemini",
    baseUrl: apiMartBaseUrl.replace(/\/v1$/, ""),
    enabled: true,
    hasCredentials: Boolean(apiMartApiKey),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  demoModels.push({
    id: geminiModelId,
    providerId: geminiProviderId,
    providerName: "APIMart Gemini",
    workflowConfigId: null,
    workflowName: null,
    replacementModelConfigId: null,
    name: "Gemini 3.1 Pro",
    modelId: "gemini-3.1-pro-preview",
    capabilities: ["chat"],
    creditCost: 0,
    rmbCost: 0,
    concurrencyLimit: 2,
    enabled: true,
  });
}
if (!demoProviders.some((provider) => provider.id === gptImage2ProviderId)) {
  demoProviders.push({
    id: gptImage2ProviderId,
    name: "APIMart",
    protocol: "apimart",
    baseUrl: apiMartBaseUrl,
    enabled: true,
    hasCredentials: Boolean(apiMartApiKey),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}
for (const modelId of supportedVideoModelIds) {
  demoModels.push({
    id: videoModelConfigIds[modelId],
    providerId: gptImage2ProviderId,
    providerName: "APIMart",
    workflowConfigId: modelId,
    workflowName: `${modelId} async`,
    replacementModelConfigId: null,
    name: modelId,
    modelId,
    capabilities: ["video"],
    creditCost: 0,
    rmbCost: 0,
    concurrencyLimit: 2,
    enabled: true,
  });
}
demoProviders.push(markImageProvider.provider);
demoModels.push(...markImageProvider.models);
demoProviders.push({ id: recraftProviderId, name: "Recraft", protocol: "custom", baseUrl: "https://external.api.recraft.ai/v1", enabled: true, hasCredentials: Boolean(process.env.RECRAFT_API_TOKEN?.trim()) });
for (const tool of Object.values(recraftTools)) {
  demoModels.push({ id: tool.id, providerId: recraftProviderId, providerName: "Recraft", name: tool.label, modelId: tool.endpoint, enabled: true, capabilities: tool.endpoint === "crispUpscale" ? ["edit","upscale"] : ["edit"], creditCost: 0 });
}
assignDemoPublicModelNumbers(demoModels);
const demoPrices: Array<Record<string, unknown>> = Array.from(
  new Map(toolDefinitions.filter(tool => tool.operationType !== "chat").map((tool) => [tool.operationType, tool])).values(),
).map((tool, index) => ({
  id: `50000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  operationType: tool.operationType,
  label: tool.label,
  credits: tool.toolKey === "video" ? 6 : 2,
  rmbCost: tool.toolKey === "video" ? 0.6 : 0.2,
  version: 1,
  status: "published",
  publishedAt: new Date().toISOString(),
}));
const demoToolConfigurations: Array<{ toolKey: ToolKey; modelConfigId: string | null; enabled: boolean; creditCostOverride: number | null; rmbCostOverride: number | null; configurationVersion: number; allowRawPrompt: boolean }> = toolDefinitions.map((tool) => ({
  toolKey: tool.toolKey,
  modelConfigId: tool.toolKey === CANVAS_DESIGN_CHAT_TOOL_KEY
    ? markImageProvider.models.find(model => model.modelId === INITIAL_CANVAS_DESIGN_CHAT_MODEL_ID)?.id ?? null
    : tool.toolKey === "gpt-chat"
    ? String(markImageProvider.models.find(model => model.modelId === INITIAL_CHAT_MODEL_ID)!.id)
    : ["creative-virtual-try-on", "creative-sketch-to-photo"].includes(tool.toolKey)
      ? String(markImageProvider.models.find(model => model.modelId === "gpt-image-2.6-flare")!.id)
    : tool.toolKey === "seamless-stitch" && !markImageProvider.apiKey ? String(demoModels[3]!.id) : null,
  enabled: true,
  creditCostOverride: null,
  rmbCostOverride: null,
  configurationVersion: 0,
  allowRawPrompt: false,
}));
type DemoAsset = {
  contentSha256?: string;
  deletedAt?: string;
  downloadReceipts?: DemoDownloadReceipt[];
  /** Set only from a provider result by this server, never from upload metadata. */
  upstreamUrl?: string;
  byteSize?: number;
  id: string;
  ownerUserId: string;
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
  createdAt: string;
  clientReferenceId?: string;
  projectId?: string;
  taskId?: string;
  metadata?: Record<string, unknown>;
};
type DemoTask = {
  prompt?: string;
  summaryZh?: string;
  userInput?: PromptInput | null;
  optimized?: boolean;
  promptCompilationId?: string;
  submissionHash?: string;
  batchId?: string;
  itemIndex?: number;
  parameters?: Record<string, unknown>;
  sourceUrls?: string[];
  projectId?: string;
  modelConfigId?: string;
  id: string;
  requestId: string;
  ownerUserId: string;
  operationType: string;
  status: "processing" | "success" | "failed" | "paused";
  submissionStartedAt?: string;
  refundedAt?: string;
  stage?: "preflight" | "submitted" | "polling" | "downloading" | "saving" | "succeeded" | "failed";
  errorCode?: string | null;
  upstreamTaskId?: string | null;
  /** Persisted only on the server so a failed result download can resume without another poll. */
  upstreamResultUrl?: string;
  lastFailure?: ImageTaskFailureDetail;
  providerModel?: SupportedVideoModelId;
  updatedAt?: string;
  resultUrls: string[];
  failureReason: string | null;
  credits: number;
  createdAt: string;
};
type DemoInternalAiConfig = {
  seamlessUrl: string;
  appKey: string | null;
  updatedAt: string | null;
};
const demoAssets = new Map<string, DemoAsset>();
const demoVideoPlayback = createDemoVideoPlayback();
const demoDeletedAssets = new Map<string, DemoAsset>();
const features = deploymentFeatures({ OA_LOGIN_ENABLED: process.env.OA_LOGIN_ENABLED === "true" ? "true" : "false" });
const standaloneDemoUser = resolveStandaloneDemoUser(!features.authenticationEnabled);
const standaloneMode = Boolean(standaloneDemoUser);
const standaloneWebDirectory = process.env.STANDALONE_WEB_DIR?.trim() || "";
const demoPublicVideoAssetAccess = new Map<string, { assetId: string; expiresAt: number }>();
const demoTasks = new Map<string, DemoTask>();
const demoStatePath = process.env.DEMO_STATE_PATH?.trim() || fileURLToPath(new URL("../.data/local-demo.sqlite", import.meta.url));
const demoState = new DemoStateStore<DemoAsset, DemoTask>(demoStatePath);
demoToolConfigurations.find(tool => tool.toolKey === "video")!.allowRawPrompt = demoState.readVideoRawPromptAllowance();
const assetProjects = new DemoAssetProjectStore(demoStatePath);
const canvasDocuments = new DemoCanvasDocumentStore(demoStatePath);
const promptTemplates = new DemoPromptTemplateStore(demoStatePath);
const demoPromptDatabase = sqlitePromptRecipeStore(demoStatePath);
await ensureVideoMotionRecipe(demoPromptDatabase.store);
const demoPromptCompiler = createDemoPromptCompiler(demoPromptDatabase.store, {
  models: demoModels, providers: demoProviders, tools: demoToolConfigurations, flags: demoModuleFlags,
  credential: demoChatProviderApiKey, asset: id => demoAssets.get(id),
});
const demoPromptBatches = new DemoPromptBatchStore(demoPromptDatabase.store.database);
await demoPromptBatches.initialize();
const demoAdmissionGate = new DemoAdmissionGate();
const demoQuickImages = new DemoQuickImageConfigurationStore(demoModels, demoProviders);
type PreparedDemoTask = TaskSubmission & { userInput?: PromptInput; promptCompilationId?: string; summaryZh?: string; optimized: boolean };
type TrustedDemoBatchInput = { prepared: PreparedDemoTask; batchId: string; itemIndex: number };
const oaStore = features.oaLoginEnabled ? new DemoOaStore(demoStatePath) : null;
const demoDesignLibrary = oaStore ? new DemoDesignLibraryStore(demoStatePath, (asset) => { cacheStoredDemoAsset(asset.id); }) : null;
const designLibraryService = demoDesignLibrary ? new DesignLibraryService(demoDesignLibrary, demoDesignLibrary) : null;
const oaLoginRates = new Map<string, { count: number; expiresAt: number }>();
if (!demoState.isInitialized()) {
  const recovered = process.env.DEMO_RECOVERY_FILE
    ? readDemoRecovery(await Bun.file(process.env.DEMO_RECOVERY_FILE).json())
    : { assets: [], tasks: [] };
  demoState.initialize({ assets: recovered.assets as DemoAsset[], tasks: recovered.tasks as DemoTask[] });
}
demoState.recoverInterruptedTasks();
const recoveredState = demoState.load();
for (const asset of recoveredState.assets) (asset.deletedAt ? demoDeletedAssets : demoAssets).set(asset.id, asset);
for (const task of recoveredState.tasks) demoTasks.set(task.id, task);
console.info(`Loaded ${demoAssets.size} local assets and ${demoTasks.size} tasks from durable storage.`);
const internalAiConfig: DemoInternalAiConfig = {
  seamlessUrl: "",
  appKey: null,
  updatedAt: null,
};
const now = () => new Date().toISOString();
const headers = { "content-type": "application/json; charset=utf-8" };
const json = (
  body: unknown,
  status = 200,
  extra: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body, imageTaskApiReplacer), {
    status,
    headers: { ...headers, ...extra },
  });
const empty = (status = 204, extra: Record<string, string> = {}) =>
  new Response(null, { status, headers: extra });

function sessionToken(request: Request) {
  return request.headers
    .get("cookie")
    ?.match(/(?:^|;\s*)wireless_canvas_demo_session=([^;]+)/)?.[1];
}

function demoOwner(id: string) {
  return oaStore?.user(id) || demoAccounts.find((account) => account.id === id)?.user;
}

function sessionUser(request: Request) {
  const token = sessionToken(request);
  if (oaStore) return oaStore.session(token);
  const accountId = token ? sessions.get(token) : null;
  return accountId
    ? demoAccounts.find((account) => account.id === accountId)?.user || null
    : standaloneDemoUser;
}

function publicAccounts() {
  return demoAccounts.map(({ identifier, password, label, portal }) => ({
    identifier,
    password,
    label,
    portal,
  }));
}

type DemoResponseContent = { type: "input_text"; text: string } | { type: "input_image"; image_url: string };
type DemoResponseInput =
  | { role: "system" | "user" | "assistant"; content: string | DemoResponseContent[] }
  | { type: "claude_assistant"; content: Array<Record<string, unknown>> }
  | { type: "responses_assistant"; output: Array<Record<string, unknown>> }
  | { type: "function_call"; call_id: string; name: string; arguments: string; thoughtSignature?: string }
  | { type: "function_call_output"; call_id: string; output: string };

function toGeminiDemoContents(input: DemoResponseInput[]) {
  return input
    .filter((item): item is Extract<DemoResponseInput, { role: string }> => "role" in item)
    .map((item) => ({
      role: item.role === "assistant" ? "model" : "user",
      parts: typeof item.content === "string"
        ? [{ text: item.content }]
        : item.content.map((part) => {
            if (part.type === "input_text") return { text: part.text };
            const dataUrl = /^data:([^;,]+);base64,([a-z0-9+/=]+)$/i.exec(part.image_url);
            if (!dataUrl) throw new Error("Gemini 原生对话仅支持 data URL 图片");
            return { inlineData: { mimeType: dataUrl[1], data: dataUrl[2] } };
          }),
    }));
}

type DemoGeminiPayload = { candidates?: Array<{ content?: { parts?: Array<{ text?: string; thoughtSignature?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }> } }> };
type DemoResponseTool = { type: "function"; name: string; description?: string; parameters: Record<string, unknown>; strict?: boolean };

async function callDemoGemini(input: { input: DemoResponseInput[]; tools: DemoResponseTool[]; toolChoice?: unknown; webSearch?: boolean; gemini?: { maxOutputTokens: number } }) {
  const endpoint = `${apiMartBaseUrl.replace(/\/v1$/, "")}/v1beta/models/gemini-3.1-pro-preview:generateContent`;
  const body = buildGeminiRequestBody(input);
  const upstream = await fetchProviderSubmission(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${apiMartApiKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  if (!upstream.ok) throw new Error(`Gemini Provider ${upstream.status}: ${(await upstream.text()).slice(0, 500)}`);
  // A disconnected paid POST may already have been accepted; never resubmit it automatically.
  return readGeminiResponse(await upstream.json() as DemoGeminiPayload);
}

const demoPort = Number(process.env.DEMO_PORT || 3100);

const demoSourceProbes = new WeakMap<Uint8Array, MediaMetadata>();
const demoStreamProbes = new WeakMap<Uint8Array, MediaMetadata>();
async function createProviderVideoSources(model: SupportedVideoModelId, sources: DemoAsset[], parameters: VideoProviderParameters = {}) {
  const verified: DemoAsset[] = [];
  for (const source of sources) {
    const material = materializeDemoAsset(source);
    const videoStreamDuration = model === "kling-v4-flash" && parameters.videoMode !== "extend" && material.mimeType.startsWith("video/");
    const cache = videoStreamDuration ? demoStreamProbes : demoSourceProbes;
    const metadata = cache.get(material.bytes) || await probeMediaBytes(material.bytes, material.mimeType, videoStreamDuration);
    cache.set(material.bytes, metadata);
    verified.push({ ...material, metadata });
  }
  const prepared = createDemoProviderVideoSources(verified, demoPublicAssetOrigin, demoPublicVideoAssetAccess, model === "kling-v4-flash");
  if (prepared.sources.some(source => !isPublicHttpUrl(source.publicUrl || ""))) {
    revokeProviderVideoSources(prepared.accessTokens);
    throw new Error("视频参考素材尚无自有公开 HTTP(S) URL；本地演示不上传素材到供应商，请使用已配置素材入口的正式服务");
  }
  return prepared;
}

function canManageDemoOwner(user: typeof demoAccounts[number]["user"], ownerUserId: string) {
  const owner = demoOwner(ownerUserId);
  return user.role === "super_admin" || (user.role === "department_admin" && Boolean(user.departmentId) && owner?.departmentId === user.departmentId);
}

async function callDemoClaude(modelId: string, input: { input: DemoResponseInput[]; tools: DemoResponseTool[]; toolChoice?: unknown; stream?: boolean; thinking?: boolean; maxTokens?: number }) {
  const endpoint = `${apiMartBaseUrl.replace(/\/v1$/, "")}/v1/messages`;
  const body = {
    model: modelId,
    ...buildClaudeMessagesRequest(input as never, {
      modelId,
      maxTokens: Math.max(1, Math.min(16_384, Math.floor(input.maxTokens || 2048))),
      stream: false,
      thinking: input.thinking === true,
    }),
  };
  const upstream = await fetchProviderSubmission(endpoint, {
    method: "POST",
    headers: { "x-api-key": apiMartApiKey, "anthropic-version": ANTHROPIC_MESSAGES_VERSION, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  if (!upstream.ok) throw new Error(`Claude Provider ${upstream.status}: ${(await upstream.text()).slice(0, 500)}`);
  return readClaudeResponse(await upstream.json() as never);
}

async function callDemoClaudeStream(modelId: string, input: { input: DemoResponseInput[]; tools: DemoResponseTool[]; toolChoice?: unknown; thinking?: boolean; maxTokens?: number }) {
  const upstream = await fetchProviderSubmission(`${apiMartBaseUrl.replace(/\/v1$/, "")}/v1/messages`, {
    method: "POST",
    headers: { "x-api-key": apiMartApiKey, "anthropic-version": ANTHROPIC_MESSAGES_VERSION, "content-type": "application/json" },
    body: JSON.stringify({
      model: modelId,
      ...buildClaudeMessagesRequest(input as never, {
        modelId,
        maxTokens: Math.max(1, Math.min(16_384, Math.floor(input.maxTokens || 2048))),
        stream: true,
        thinking: input.thinking === true,
      }),
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!upstream.ok) throw new Error(`Claude Provider ${upstream.status}: ${(await upstream.text()).slice(0, 500)}`);
  if (!upstream.body) throw new Error("Claude Provider did not return a streaming body");
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") || "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}

function revokeProviderVideoSources(accessTokens: string[]) {
  for (const accessToken of accessTokens) demoPublicVideoAssetAccess.delete(accessToken);
}

function publicDemoAssetResponse(asset: DemoAsset, request?: Request) {
  return demoAssetContentResponse(asset, request);
}

function saveDemoAsset(asset: DemoAsset) {
  demoState.save({ assets: [asset] });
  scheduleDemoAssetThumbnails(cacheStoredDemoAsset(asset.id));
}

function cacheStoredDemoAsset(id: string) {
  const asset = demoState.getAsset(id);
  if (!asset) throw new DemoStorageError("读取已保存素材", new Error("素材记录不存在"));
  (asset.deletedAt ? demoDeletedAssets : demoAssets).set(id, asset);
  (asset.deletedAt ? demoAssets : demoDeletedAssets).delete(id);
  return asset;
}

function saveDemoAssetMetadata(assets: readonly Omit<DemoAsset, "bytes">[]) {
  demoState.saveAssetMetadata(assets);
  for (const asset of assets) cacheStoredDemoAsset(asset.id);
}

function describeDemoAsset(asset: DemoAsset) {
  const task = asset.taskId ? demoTasks.get(asset.taskId) : undefined;
  const owner = demoOwner(asset.ownerUserId);
  const kind = asset.mimeType.startsWith('image/') ? 'image' : asset.mimeType.startsWith('video/') ? 'video' : asset.mimeType.startsWith('text/') || asset.mimeType === 'application/json' ? 'text' : 'other';
  return { id: asset.id, ownerUserId: asset.ownerUserId, ownerName: owner?.displayName || asset.ownerUserId,
    departmentId: owner?.departmentId || null, departmentName: owner?.departmentName || null,
    projectId: asset.projectId || null, projectName: null,
    taskId: asset.taskId || null, filename: asset.filename, mimeType: asset.mimeType, byteSize: demoAssetByteLength(asset), kind,
    source: task ? 'generation' : 'upload', operationType: task?.operationType || null, prompt: task?.prompt || null,
    modelName: demoModels.find(model => model.id === task?.modelConfigId)?.name || null, status: 'ready', visibilityScope: 'private',
    metadata: asset.metadata || {}, createdAt: asset.createdAt, ...demoDownloadProjection(asset),
    deletedAt: asset.deletedAt || null, purgeAfter: asset.deletedAt ? demoAssetPurgeAfter(asset.deletedAt) : null,
    contentUrl: asset.deletedAt ? null : `/api/assets/${asset.id}/content`, thumbnailUrl: !asset.deletedAt && (kind === 'image' || kind === 'video') ? `/api/assets/${asset.id}/thumb?w=256` : null,
    previewUrl: !asset.deletedAt && (kind === 'image' || kind === 'video') ? `/api/assets/${asset.id}/thumb?w=1024` : null };
}

/** Keep running-task aliases, but expose changes only after the whole transaction commits. */
function updateDemoTask(task: DemoTask, patch: Partial<DemoTask>, assets: DemoAsset[] = []) {
  const next = { ...task, ...patch };
  demoState.save({ tasks: [next], assets });
  for (const asset of assets) cacheStoredDemoAsset(asset.id);
  Object.assign(task, next);
  demoTasks.set(task.id, task);
}

function pauseDemoTaskForStorageFailure(task: DemoTask) {
  // Disk may be full/unavailable. Do not claim this transient diagnostic was saved.
  Object.assign(task, {
    status: "paused", errorCode: "LOCAL_STORAGE_UNAVAILABLE", updatedAt: now(),
    failureReason: "本地磁盘写入失败，任务已暂停，当前状态尚未保存。请检查磁盘空间和写入权限；不要重新生成，已有上游任务可在存储恢复后查询。",
  });
  console.error(`Local persistence unavailable for task ${task.id}; no generation replay or refund performed.`);
}

function finishDemoTaskFailure(task: DemoTask, error: unknown, patch: Partial<DemoTask>, user?: { creditBalance: number }) {
  if (error instanceof DemoStorageError) {
    if (patch.lastFailure) task.lastFailure = patch.lastFailure;
    pauseDemoTaskForStorageFailure(task); return;
  }
  if (error instanceof ImageResultPersistenceError) patch = { ...patch, status: "paused", errorCode: error.code, failureReason: error.message };
  const refund = patch.status === "failed" && Boolean(user) && !task.refundedAt;
  try {
    updateDemoTask(task, { ...patch, updatedAt: now(), ...(refund ? { refundedAt: now() } : {}) });
    if (refund && user) user.creditBalance += task.credits;
  } catch (storageError) {
    if (!(storageError instanceof DemoStorageError)) throw storageError;
    pauseDemoTaskForStorageFailure(task);
  }
}

async function completeDemoImageTask(task: DemoTask, ownerUserId: string, result: string | InlineImageResult, editInput?: ImageEditInput<DemoAsset>) {
  const inlineImage = typeof result === "string" ? decodeInlineImageResult(result) : result;
  if (!inlineImage) throw new Error("图片结果为空或格式无效，未保存为成功任务");
  const primary = await storeImageResult({
    result: inlineImage, parameters: task.parameters ?? {}, resultIndex: 0,
    prepareEditInput: async () => editInput || { references: [] },
    save: async (role, image, metadata) => {
      const filename = `generation-${task.id}${role === "primary" ? "" : `-${role}`}.${imageResultExtension(image.mimeType)}`;
      const existing = [...demoAssets.values()].find(asset => asset.ownerUserId === ownerUserId && asset.taskId === task.id && asset.filename === filename);
      const asset: DemoAsset = { id: existing?.id || crypto.randomUUID(), ownerUserId, filename, taskId: task.id,
        projectId: task.projectId, mimeType: image.mimeType, bytes: image.bytes, createdAt: existing?.createdAt || now(), metadata: task.modelConfigId === recraftTools.vectorize.id ? { ...metadata, recraftVector: true } : metadata };
      saveDemoAsset(asset);
      return { assetId: asset.id, filename, mimeType: asset.mimeType };
    },
    updateMetadata: async (asset, metadata) => {
      const current = demoAssets.get(asset.assetId)!;
      saveDemoAssetMetadata([{ ...demoAssetFields(current), metadata: { ...current.metadata, ...metadata } }]);
    },
  });
  const resultUrl = `/api/assets/${primary.assetId}/content`;
  updateDemoTask(task, { resultUrls: [resultUrl], status: "success", stage: "succeeded", errorCode: null, failureReason: null, lastFailure: undefined, upstreamResultUrl: undefined, updatedAt: now() });
}

Bun.serve({
  maxRequestBodySize: 210 * 1024 * 1024,
  port: demoPort,
  hostname: demoHost,
  idleTimeout: DEMO_STREAM_IDLE_TIMEOUT_SECONDS,
  error(error) {
    if (error instanceof PromptOptimizationError)
      return json({ error: error.code, message: error.message, ...imageAgentRepairMetadata(error) }, error.status, { "cache-control": "no-store" });
    if (error instanceof ZodError)
      return json({ error: "VALIDATION_ERROR", message: "请求参数格式不正确" }, 400);
    if (error instanceof DemoToolConfigurationError || error instanceof ToolConfigurationError)
      return json({ error: error.code, message: error.message }, error.status);
    if (error instanceof DemoStorageError)
      return json({ error: "LOCAL_STORAGE_UNAVAILABLE", message: "本地数据未能保存，请检查磁盘空间与写入权限后重试。" }, 503);
    console.error("Local demo request failed", error);
    return json({ error: "INTERNAL_ERROR", message: "本地服务处理请求失败" }, 500);
  },
  async fetch(request, server) {
    return logDemoRequest(request, async () => {
    const url = new URL(request.url);
    const path = url.pathname;
    const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(
      path.startsWith("/api/") && !path.startsWith("/api/admin/") && path !== "/api/models"
        ? redactDesignerModelData(path.startsWith("/api/tasks") ? publicTaskFailurePayload(body) : body, demoModels, sessionUser(request)?.role) : body,
      (key, value) => key === "promptCompilationId" || key === "submissionHash" ? undefined : imageTaskApiReplacer(key, value),
    ), { status, headers: { ...headers, ...extra } });
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) return json({ message: "拒绝跨站写请求" }, 403);
    }
    if (standaloneWebDirectory) {
      const staticResponse = await serveStandaloneWeb(request, standaloneWebDirectory);
      if (staticResponse) return staticResponse;
    }
    if (path === "/api/health")
      return json({ status: "ok", mode: "local-demo" });
    if (path === "/api/deployment")
      return json(features, 200, { "cache-control": "no-store" });
    // The open demo has no administrator login: never expose built-in demo
    // credentials or allow its shared designer identity to reach admin APIs.
    if (path === "/api/demo/accounts" || path === "/api/auth/login" || path === "/api/auth/change-password" || path.startsWith("/api/auth/wecom/")) {
      return json({ error: "LOGIN_METHOD_DISABLED", message: features.oaLoginEnabled ? "请从公司 OA 进入，无需另外扫码。" : "直接打开创作页面即可使用，无需登录。" }, 404);
    }
    if (path.startsWith("/api/admin/")) {
      return json({ error: "FORBIDDEN", message: "本地演示服务不提供维护接口。" }, 403);
    }
    if (path === "/api/design-library" || path.startsWith("/api/design-library/")) {
      const employee = oaStore?.session(sessionToken(request));
      return (await handleDemoDesignLibrary(request, designLibraryService, employee ? {
        id: employee.id, name: employee.displayName, departmentId: employee.departmentId,
        departmentName: employee.departmentName, role: "designer", kind: "employee",
      } : null))!;
    }
    if (path === "/api/auth/oa/exchange" && request.method === "POST") {
      if (!oaStore) return json({ message: "OA 登录未启用" }, 404);
      oaStore.revoke(sessionToken(request));
      const cookie = (token: string, ttl: number) => `wireless_canvas_demo_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${ttl}${url.protocol === "https:" ? "; Secure" : ""}`;
      const failHeaders = { "set-cookie": cookie("", 0), "cache-control": "no-store" };
      const ip = server.requestIP(request)?.address || "unknown";
      const currentTime = Date.now();
      for (const [key, value] of oaLoginRates) if (value.expiresAt <= currentTime) oaLoginRates.delete(key);
      const rate = oaLoginRates.get(ip) || { count: 0, expiresAt: currentTime + 60000 };
      rate.count++; oaLoginRates.set(ip, rate);
      if (rate.count > 60) return json({ message: "登录请求过于频繁，请稍后重试。" }, 429, failHeaders);
      try {
        if (Number(request.headers.get("content-length") || 0) > 16384) throw new OaError("OA_TOKEN_INVALID", "登录请求过大。", 400);
        const body = await request.text();
        if (body.length > 16384) throw new OaError("OA_TOKEN_INVALID", "登录请求过大。", 400);
        let input: { token?: unknown };
        try { input = JSON.parse(body); } catch { throw new OaError("OA_TOKEN_INVALID", "登录请求格式无效。", 400); }
        const identity = await verifyOaToken(input?.token, process.env.OA_USERINFO_URL);
        const { user, token } = oaStore.login(identity);
        return json({ user }, 200, { "set-cookie": cookie(token, OA_SESSION_TTL_SECONDS), "cache-control": "no-store" });
      } catch (error) {
        if (error instanceof OaError) return json({ error: error.code, message: error.message }, error.status, failHeaders);
        return json({ error: "OA_LOGIN_FAILED", message: "登录未能完成，请稍后重试。" }, 503, failHeaders);
      }
    }
    if (path === "/api/demo/accounts")
      return json({ accounts: publicAccounts() });
    if (path.startsWith("/api/auth/wecom/"))
      return json({ error: "WECOM_UNAVAILABLE_IN_DEMO", message: "本地测试服务不支持真实企业微信扫码，请使用已配置企业微信的正式部署。" }, 503);
    if (path === "/api/auth/login" && request.method === "POST") {
      const input = (await request.json()) as {
        identifier?: string;
        password?: string;
        portal?: "designer" | "admin";
      };
      const account = authenticateDemoAccount(
        input.identifier || "",
        input.password || "",
        input.portal || "designer",
      );
      if (!account)
        return json(
          {
            error: "INVALID_CREDENTIALS",
            message: "测试账号、密码或登录入口不匹配",
          },
          401,
        );
      const token = crypto.randomUUID();
      sessions.set(token, account.id);
      return json({ user: account.user }, 200, {
        "set-cookie": `wireless_canvas_demo_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800`,
      });
    }
    if (path === "/api/auth/session") {
      const user = sessionUser(request);
      return user
        ? json({ user }, 200, { "cache-control": "no-store" })
        : json({ error: "UNAUTHORIZED", message: "请先登录" }, 401);
    }
    if (path === "/api/auth/logout" && request.method === "POST") {
      oaStore?.revoke(sessionToken(request));
      const token = sessionToken(request);
      if (token) sessions.delete(token);
      return empty(204, {
        "set-cookie":
          "wireless_canvas_demo_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
      });
    }
    if (path === "/api/auth/change-password" && request.method === "POST")
      return empty();
    if (
      /^\/api\/assets\/[^/]+\/content$/.test(path) &&
      request.method === "GET" &&
      url.searchParams.has("video_access")
    ) {
      const accessToken = url.searchParams.get("video_access") || "";
      const grant = demoPublicVideoAssetAccess.get(accessToken);
      const assetId = path.split("/")[3]!;
      if (!grant || grant.assetId !== assetId || grant.expiresAt < Date.now()) {
        demoPublicVideoAssetAccess.delete(accessToken);
        return json({ error: "NOT_FOUND", message: "素材不存在或访问已过期" }, 404);
      }
      const asset = demoAssets.get(assetId);
      if (!asset || !demoAssetByteLength(asset))
        return json({ error: "NOT_FOUND", message: "素材不存在或访问已过期" }, 404);
      return publicDemoAssetResponse(asset);
    }
    const user = sessionUser(request);
    if (!user) return json({ error: "UNAUTHORIZED", message: "请先登录" }, 401);

    if (path === "/api/prompt-compilations" || path.startsWith("/api/prompt-compilations/")) {
      const result = await handleDemoPromptRecipes(request, demoPromptCompiler, user, {
        models: async () => demoModels.filter(model => Array.isArray(model.capabilities) && model.capabilities.includes("chat")),
        // The runtime's existing /api/admin gate remains authoritative; this path is public compilation only.
        audit: async () => {},
      });
      if (result) return result;
    }

    if (path === "/api/reference-import/scan" || path === "/api/reference-import/image") {
      if (request.method !== "POST") return json({ code: 405, data: null, msg: "请使用 POST 采集网页图片" }, 405, { "cache-control": "no-store" });
      try {
        assertCanvasOwner(request.headers.get("x-canvas-owner-id"), user.id);
        const body = await readReferenceImportBody(request);
        const data = await runReferenceImportAction(user.id, request.headers.get("x-canvas-owner-id"), path.endsWith("/scan") ? "scan" : "image", body, request.signal);
        return json({ code: 0, data, msg: "" }, 200, { "cache-control": "no-store" });
      } catch (error) {
        const failure = referenceImportFailure(error);
        return json(failure.body, failure.status, { "cache-control": "no-store" });
      }
    }

    if ((features.oaLoginEnabled || path === "/api/assets/upload-request" || /^\/api\/assets\/[^/]+\/content-upload$/.test(path)) && request.headers.has("x-canvas-owner-id") && request.headers.get("x-canvas-owner-id") !== user.id) {
      return json({ error: "CANVAS_OWNER_MISMATCH", message: "当前员工身份已变化，请重新打开画布后再试。" }, 403);
    }

    if (/^\/api\/assets\/[^/]+\/variants$/.test(path) && request.method === "GET") {
      const variantHeaders = { "cache-control": "private, no-store" };
      const asset = demoAssets.get(path.split("/")[3]!);
      if (!asset || (asset.ownerUserId !== user.id && !canManageDemoOwner(user, asset.ownerUserId)) || !demoAssetByteLength(asset))
        return json({ error: "NOT_FOUND", message: "素材不存在或无权访问" }, 404, variantHeaders);
      const asResultAsset = (item: DemoAsset): ImageResultAsset => ({ ...demoAssetFields(item), taskId: item.taskId || null, status: demoAssetByteLength(item) ? "ready" : "pending" });
      try {
        const primary = asResultAsset(asset);
        const related = imageResultVariantIds(primary).flatMap(id => {
          const item = demoAssets.get(id);
          return item ? [asResultAsset(item)] : [];
        });
        return json(resolveImageResultVariants(primary, related), 200, variantHeaders);
      } catch (error) {
        if (error instanceof ImageResultVariantsError) return json({ error: error.code, message: error.message }, 409, variantHeaders);
        throw error;
      }
    }

    if (path === "/api/canvas-documents" || /^\/api\/canvas-documents\/[^/]+$/.test(path)) {
      try {
        assertCanvasOwner(request.headers.get("x-canvas-owner-id"), user.id);
        const responseHeaders = { "cache-control": "no-store" };
        if (path === "/api/canvas-documents" && request.method === "GET") return json({ documents: canvasDocuments.summaries(user.id) }, 200, responseHeaders);
        if (path !== "/api/canvas-documents" && request.method === "GET") {
          let id: string;
          try { id = decodeURIComponent(path.split("/")[3]!); }
          catch { throw new CanvasDocumentError("INVALID_CANVAS_DOCUMENT", "画布 ID 无效"); }
          return json({ document: canvasDocuments.get(user.id, id) }, 200, responseHeaders);
        }
        if (path !== "/api/canvas-documents" && request.method === "PUT") {
          let id: string;
          try { id = decodeURIComponent(path.split("/")[3]!); }
          catch { throw new CanvasDocumentError("INVALID_CANVAS_DOCUMENT", "画布 ID 无效"); }
          let input: unknown;
          try { input = await request.json(); }
          catch { throw new CanvasDocumentError("INVALID_CANVAS_DOCUMENT", "画布请求格式无效"); }
          const result = canvasDocuments.put(user.id, id, input, (assetId) => {
            const asset = demoAssets.get(assetId);
            return Boolean(asset && (asset.ownerUserId === user.id || canManageDemoOwner(user, asset.ownerUserId)) && demoAssetByteLength(asset));
          });
          return result.ok
            ? json({ document: { id: result.document.id, revision: result.document.revision, deleted: result.document.deleted, updatedAt: result.document.updatedAt } }, 200, responseHeaders)
            : json({ error: "CANVAS_REVISION_CONFLICT", message: "画布已在其他设备更新或删除，请保留本地副本后重新同步。", document: result.document }, 409, responseHeaders);
        }
        return json({ error: "METHOD_NOT_ALLOWED", message: "不支持此画布操作" }, 405);
      } catch (error) {
        if (error instanceof CanvasDocumentError) return json({ error: error.code, message: error.message }, error.status, { "cache-control": "no-store" });
        throw error;
      }
    }

    if (path === "/api/modules")
      return json({
        modules: modules.map((moduleKey) => ({
          moduleKey,
          enabled: true,
          updatedAt: now(),
        })),
      });
    if (path === "/api/projects/sync" && request.method === "POST") {
      try {
        if (request.headers.has('X-Canvas-Owner-Id')) assertCanvasOwner(request.headers.get('X-Canvas-Owner-Id'), user.id);
        return json({ project: assetProjects.sync(user.id, await request.json()) });
      } catch (error) {
        return json(
          {
            error: "INVALID_PROJECT",
            message: error instanceof Error ? error.message : "Invalid project identity",
          },
          400,
        );
      }
    }
    if (path === "/api/models")
      return json({
        models: listAvailableDemoModels(demoModels, demoProviders)
          .sort((left, right) => {
            const leftConfigured = demoProviders.find((provider) => provider.id === left.providerId)?.hasCredentials === true ? 1 : 0;
            const rightConfigured = demoProviders.find((provider) => provider.id === right.providerId)?.hasCredentials === true ? 1 : 0;
            return rightConfigured - leftConfigured;
          })
          .map((model) => presentPublicModel({
            ...model,
            protocol: demoProviders.find(provider => provider.id === model.providerId)?.protocol,
            creditCost: billedDemoCredits(!features.creditsEnabled, Number(model.creditCost || 0)),
          }, user.role)),
        prices: demoPrices
          .filter((price) => price.status === "published")
          .map(({ operationType, label, credits, rmbCost, version }) => ({
            operationType,
            label,
            credits: billedDemoCredits(!features.creditsEnabled, Number(credits || 0)),
            rmbCost,
            version,
          })),
        tools: applyDefaultChatModel(demoToolConfigurations),
      });
    if (path === "/api/chat/responses" && request.method === "POST") {
      const chatStartedAt = performance.now();
      const input = (await request.json()) as {
        modelId?: string;
        toolKey?: string;
        profile?: ChatPromptProfile;
        profileContext?: Record<string, unknown>;
        input?: DemoResponseInput[];
        tools?: DemoResponseTool[];
        toolChoice?: unknown;
        webSearch?: boolean;
        gemini?: { maxOutputTokens: number };
        claude?: { stream?: boolean; thinking?: boolean; maxTokens?: number };
      };
      const chatTool = resolveDemoToolConfiguration({ operationType: "chat", toolKey: input.toolKey, modelConfigId: input.modelId }, demoToolConfigurations, demoModels, demoProviders, demoModuleFlags);
      const chatIdentity = { ...chatTool, configurationVersion: demoToolConfigurations.find(item => item.toolKey === chatTool.toolKey)?.configurationVersion ?? 0 };
      const selectedConfig = demoModels.find(model => model.id === chatTool.modelConfigId);
      const selectedModel = String(selectedConfig?.modelId || "");
      const parsedTools = chatFunctionToolsSchema.safeParse(input.tools);
      if (!parsedTools.success) return json({ error: "INVALID_TOOLS", message: "对话只允许已声明的 function 工具；图片生成必须通过图像任务入口" }, 400);
      input.tools = parsedTools.data;
      if (input.profile || chatTool.toolKey === CANVAS_DESIGN_CHAT_TOOL_KEY) {
        const visionError = imageAgentVisionError(input.profile, selectedConfig?.capabilities);
        if (visionError) return json({ error: "CHAT_VISION_REQUIRED", message: visionError }, 422);
        const prepared = await prepareChatProfileInput({ ...input, input: input.input || [], tools: parsedTools.data }, async profile => (await demoPromptCompiler.store.active(profile)).version.systemPrompt);
        const provider = selectedConfig && demoProviders.find(item => item.id === selectedConfig.providerId && item.enabled === true);
        const apiKey = provider ? demoChatProviderApiKey(String(provider.id)) : "";
        if (!provider || !selectedConfig || !apiKey) return json({ error: "PROVIDER_NOT_CONFIGURED", message: "所选对话 API 服务尚未配置服务端密钥" }, 503);
        try {
          const model = { model_id: selectedModel, base_url: String(provider.baseUrl), protocol: String(provider.protocol), encrypted_credentials: null };
          const privateProfile = prepared.privateRules.length > 0;
          const chatInput = imageAgentModelInput(model, {
            ...prepared.input,
            privateProfile,
            waitForResult: acceptsChatResultWait(request.headers.get("accept"), privateProfile, chatTool.toolKey),
            claude: { ...prepared.input.claude, maxTokens: Math.max(1, Math.min(16_384, Math.floor(prepared.input.claude?.maxTokens || 2048))) },
          });
          if (isClaudeMessagesModel(model) && chatInput.claude?.stream) {
            const upstream = await requestClaudeStream(model, { apiKey }, chatInput);
            return privateProfile ? imageAgentClaudeStream(upstream, prepared.privateRules, chatInput.tools)
              : new Response(upstream.body, { status: upstream.status, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" } });
          }
          if (chatInput.waitForResult) return chatResultWaitResponse(async () => {
            const result = validateChatProfileOutput(await requestChatCompletion(model, { apiKey }, chatInput), prepared.privateRules);
            if (!result.content.trim() && !result.toolCalls.length) throw new ChatProtocolError("CHAT_RESPONSE_EMPTY", "模型未返回有效回复；不会自动重新提交。");
            return result;
          }, error => {
            console.error("Chat request failed", chatFailureMetadata(error, performance.now() - chatStartedAt, "response", chatIdentity));
            return chatResultWaitFailure(error, chatResultTimeoutMs(model, chatInput));
          });
          const result = await requestChatCompletion(model, { apiKey }, chatInput);
          const { usage: _internalUsage, ...payload } = validateChatProfileOutput(result, prepared.privateRules);
          if (!payload.content.trim() && !payload.toolCalls.length) return json({ error: "CHAT_RESPONSE_EMPTY", message: "模型未返回有效回复；不会自动重新提交。" }, 502, { "cache-control": "no-store" });
          return json(payload, 200, { "cache-control": "no-store" });
        } catch (error) {
          console.error("Chat request failed", chatFailureMetadata(error, performance.now() - chatStartedAt, "request", chatIdentity));
          if (error instanceof PromptOptimizationError) throw error;
          const failure = chatResultWaitFailure(error, 180_000);
          if (failure.code === "CHAT_REQUEST_TIMEOUT") return json({ error: failure.code, message: failure.message }, 504, { "cache-control": "no-store" });
          const transport = readProviderSubmissionDiagnostics(error);
          const code = error instanceof ChatProtocolError ? error.code : transport?.code || "UPSTREAM_REQUEST_FAILED";
          const upstream = error instanceof ChatProtocolError && error.upstreamStatus && error.upstreamReason
            ? { upstreamStatus: error.upstreamStatus, upstreamReason: error.upstreamReason } : undefined;
          const message = upstream ? chatUpstreamFailureMessage("对话模型服务", upstream.upstreamStatus, upstream.upstreamReason)
            : `对话服务未完成此请求（${code}）；没有提交图片生成，不会自动重新提交。`;
          return json({ error: code, message, ...upstream, ...(transport ? { phase: transport.phase } : {}) }, 502, { "cache-control": "no-store" });
        }
      }
      // Select by the resolved configuration UUID: Mark and OpenToken share upstream model IDs.
      const configuredChatModel = selectedConfig && (selectedConfig.providerId === MARK_IMAGE_PROVIDER_ID
        || [openTokenGptChatModel.id, openTokenClaudeModel.id].includes(String(selectedConfig.id))) ? selectedConfig : undefined;
      if (configuredChatModel) {
        const provider = demoProviders.find((item) => item.id === configuredChatModel.providerId && item.enabled === true);
        if (!provider || configuredChatModel.enabled !== true || !(configuredChatModel.capabilities as string[]).includes("chat"))
          return json({ error: "MODEL_DISABLED", message: "管理员尚未启用该对话模型" }, 400);
        const protocols = configuredChatModel.providerId === MARK_IMAGE_PROVIDER_ID ? ["apimart"]
          : configuredChatModel.id === openTokenClaudeModel.id ? ["anthropic"] : ["openai", "openai-chat"];
        if (!protocols.includes(String(provider.protocol)))
          return json({ error: "MODEL_PROTOCOL_MISMATCH", message: "所选 API 协议与当前对话模型不匹配" }, 400);
        const apiKey = demoChatProviderApiKey(String(provider.id));
        if (!provider.hasCredentials || !apiKey)
          return json({ error: "PROVIDER_NOT_CONFIGURED", message: "所选对话 API 服务尚未配置服务端密钥" }, 503);
        const model = {
          model_id: String(configuredChatModel.modelId),
          base_url: String(provider.baseUrl),
          protocol: String(provider.protocol),
          encrypted_credentials: null,
        };
        const chatInput = {
          input: input.input || [],
          tools: input.tools || [],
          toolChoice: input.toolChoice,
          webSearch: input.webSearch,
          claude: input.claude ? {
            ...input.claude,
            maxTokens: Math.max(1, Math.min(16_384, Math.floor(input.claude.maxTokens || 2048))),
          } : undefined,
        };
        try {
          if (isClaudeMessagesModel(model) && input.claude?.stream) {
            const upstream = await requestClaudeStream(model, { apiKey }, chatInput);
            return new Response(upstream.body, {
              status: upstream.status,
              headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" },
            });
          }
          const { usage: _internalUsage, ...payload } = await requestChatCompletion(model, { apiKey }, chatInput);
          return json(payload);
        } catch (error) {
          return json({ error: "UPSTREAM_REQUEST_FAILED", message: error instanceof Error ? error.message : "Chat provider request failed" }, 502);
        }
      }
      if (selectedModel !== "gemini-3.1-pro-preview" && !claudeModelIds.includes(selectedModel as (typeof claudeModelIds)[number]))
        return json({ error: "MODEL_DISABLED", message: "管理员尚未启用该对话模型" }, 400);
      if (!apiMartApiKey)
        return json({ error: "PROVIDER_NOT_CONFIGURED", message: "本地服务端尚未配置 APIMart 密钥" }, 503);
      try {
        if (selectedModel !== "gemini-3.1-pro-preview" && input.claude?.stream)
          return await callDemoClaudeStream(selectedModel, { input: input.input || [], tools: input.tools || [], toolChoice: input.toolChoice, thinking: input.claude.thinking, maxTokens: input.claude.maxTokens });
        return json(selectedModel === "gemini-3.1-pro-preview"
          ? await callDemoGemini({ input: input.input || [], tools: input.tools || [], toolChoice: input.toolChoice, webSearch: input.webSearch, gemini: input.gemini })
          : await callDemoClaude(selectedModel, { input: input.input || [], tools: input.tools || [], toolChoice: input.toolChoice, stream: input.claude?.stream, thinking: input.claude?.thinking, maxTokens: input.claude?.maxTokens }));
      } catch (error) {
        return json({ error: "UPSTREAM_REQUEST_FAILED", message: error instanceof Error ? error.message : "Gemini request failed" }, 502);
      }
    }
    if (path === "/api/prompt-templates" || path.startsWith("/api/prompt-templates/")) {
      const response = await handleDemoPromptTemplates(request, promptTemplates, user, {
        models: demoModels, providers: demoProviders, prices: demoPrices, tools: demoToolConfigurations,
        creditsEnabled: features.creditsEnabled,
        moduleEnabled: key => moduleIsEnabled(demoModuleFlags, key as ToolKey),
        asset: id => demoAssets.get(id), task: id => demoTasks.get(id), assets: () => [...demoAssets.values()],
      });
      if (response) return response;
    }

    if (path === "/api/assets/upload-request" && request.method === "POST") {
      const input = (await request.json()) as {
        filename?: string;
        mimeType?: string;
        byteSize?: number;
        clientReferenceId?: string;
        projectId?: string;
        metadata?: Record<string, unknown>;
      };
      if (!input.mimeType || !allowedAssetMimeTypes.has(normalizeAssetMime(input.mimeType)))
        return json(
          { error: "INVALID_ASSET", message: "不支持的文件类型" },
          400,
        );
      if (
        !Number.isFinite(input.byteSize) ||
        Number(input.byteSize) <= 0 ||
        Number(input.byteSize) > 200 * 1024 * 1024
      )
        return json(
          { error: "INVALID_ASSET_SIZE", message: "素材大小必须在 200MB 以内" },
          400,
        );
      const existing = input.clientReferenceId
        ? [...demoAssets.values()].find((asset) => asset.ownerUserId === user.id && asset.clientReferenceId === input.clientReferenceId)
        : undefined;
      if (existing)
        return json({ assetId: existing.id, uploadUrl: demoAssetByteLength(existing) ? null : `/api/assets/${existing.id}/content-upload`, reused: true }, 201);
      if (input.projectId && !assetProjects.owns(user.id, input.projectId)) return json({ error: 'PROJECT_FORBIDDEN', message: '无权将素材加入此项目' }, 403);
      const contentHash = requestedContentHash(input.metadata);
      if (contentHash && !input.projectId) {
        const duplicate = [...demoAssets.values()].find(asset => asset.ownerUserId === user.id && asset.contentSha256 === contentHash && demoAssetByteLength(asset) === input.byteSize && asset.mimeType.startsWith("image/"));
        if (duplicate) return json({ assetId: duplicate.id, uploadUrl: null, reused: true }, 201);
      }
      const assetId = crypto.randomUUID();
      saveDemoAsset({
        id: assetId,
        ownerUserId: user.id,
        filename: input.filename || "source-image",
        mimeType: normalizeAssetMime(input.mimeType),
        bytes: new Uint8Array(),
        createdAt: now(),
        clientReferenceId: input.clientReferenceId,
        projectId: input.projectId,
        metadata: input.metadata,
        byteSize: Number(input.byteSize),
      });
      return json(
        { assetId, uploadUrl: `/api/assets/${assetId}/content-upload` },
        201,
      );
    }
    if (
      /^\/api\/assets\/[^/]+\/content-upload$/.test(path) &&
      request.method === "PUT"
    ) {
      const assetId = path.split("/")[3]!;
      const asset = demoAssets.get(assetId);
      if (!asset || asset.ownerUserId !== user.id)
        return json({ error: "NOT_FOUND", message: "上传素材不存在" }, 404);
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (!bytes.byteLength || bytes.byteLength > 200 * 1024 * 1024 || bytes.byteLength !== asset.byteSize)
        return json(
          { error: "INVALID_ASSET_SIZE", message: "素材大小必须在 200MB 以内且与上传申请一致" },
          400,
        );
      const currentAsset = demoAssets.get(assetId);
      if (!currentAsset || currentAsset.ownerUserId !== user.id)
        return json({ error: "NOT_FOUND", message: "上传素材不存在" }, 404);
      let mimeType: string;
      try { mimeType = await validateAssetUpload(bytes, currentAsset.mimeType); }
      catch (error) { if (error instanceof AssetMediaError) return json({ error: error.code, message: error.message }, error.status); throw error; }
      const latestAsset = demoAssets.get(assetId);
      if (!latestAsset || latestAsset.ownerUserId !== user.id || demoAssetByteLength(latestAsset)) return json({ error: 'NOT_FOUND', message: '上传素材不存在' }, 404);
      const contentSha256 = hashAssetContent(bytes);
      const expectedHash = requestedContentHash(latestAsset.metadata);
      if (expectedHash && expectedHash !== contentSha256) return json({ error: "HASH_MISMATCH", message: "上传文件内容与申请的 SHA256 不一致" }, 400);
      saveDemoAsset({ ...demoAssetFields(latestAsset), bytes, mimeType, contentSha256, ...(mimeType.startsWith("text/") || mimeType === 'application/json'
        ? { metadata: { ...latestAsset.metadata, content: new TextDecoder().decode(bytes) } } : {}) });
      return empty();
    }
    if (
      /^\/api\/assets\/[^/]+\/content$/.test(path) &&
      ["GET", "HEAD"].includes(request.method)
    ) {
      const asset = demoAssets.get(path.split("/")[3]!);
      if (!asset || (asset.ownerUserId !== user.id && !canManageDemoOwner(user, asset.ownerUserId)) || !demoAssetByteLength(asset))
        return json(
          { error: "NOT_FOUND", message: "素材不存在或无权访问" },
          404,
        );
      return publicDemoAssetResponse(asset, request);
    }
    if (/^\/api\/assets\/[^/]+\/playback$/.test(path) && ["GET", "HEAD"].includes(request.method)) {
      const id = path.split("/")[3]!;
      return demoVideoPlayback.respond(id, request, () => {
        const asset = demoState.getAsset(id);
        return asset && !asset.deletedAt && (asset.ownerUserId === user.id || canManageDemoOwner(user, asset.ownerUserId)) ? asset : undefined;
      });
    }
    if (/^\/api\/assets\/[^/]+\/thumb$/.test(path) && request.method === 'GET') {
      const width = url.searchParams.get('w') || '256';
      if (width !== '256' && width !== '1024') return json({ error: 'INVALID_WIDTH', message: '缩略图仅支持256或1024' }, 400);
      const asset = demoAssets.get(path.split('/')[3]!);
      if (!asset || !/^(image|video)\//.test(asset.mimeType) || (asset.ownerUserId !== user.id && !canManageDemoOwner(user, asset.ownerUserId)) || !demoAssetByteLength(asset)) return json({ error: 'NOT_FOUND', message: '素材不存在或无权访问' }, 404);
      const thumbnail = demoAssetThumbnail(asset, Number(width) as 256 | 1024);
      if (!thumbnail) return new Response(null, { status: 202, headers: { 'Cache-Control': 'no-store', 'Retry-After': '3' } });
      const result = await demoAssetContentResponse(thumbnail, request);
      const durationMs = Number(thumbnail.metadata?.durationMs);
      if (asset.mimeType.startsWith('video/') && Number.isFinite(durationMs) && durationMs > 0) result.headers.set('X-Canvas-Media-Duration-Ms', String(durationMs));
      return result;
    }
    if (path === "/api/generation-capabilities" && request.method === "GET") {
      const capabilityTool = url.searchParams.get("toolKey") || "video";
      if ((capabilityTool !== "video" && capabilityTool !== "canvas-video") || url.searchParams.getAll("toolKey").length > 1)
        return json({ error: "INVALID_TOOL_KEY", message: "视频能力来源板块无效" }, 400);
      const binding = demoToolConfigurations.find(item => item.toolKey === capabilityTool);
      if (!moduleIsEnabled(demoModuleFlags, capabilityTool) || binding?.enabled === false)
        return json({ error: "MODULE_DISABLED", message: "该功能板块已关闭" }, 403);
      return json({
        models: listAvailableDemoModels(demoModels, demoProviders)
          .filter(model => !binding?.modelConfigId || model.id === binding.modelConfigId)
          .filter((model) => isSupportedVideoModelId(model.modelId))
          .map((model) => {
            const modelId = model.modelId as SupportedVideoModelId;
            return {
              id: model.id,
              name: model.name,
              modelId,
              capability: getVideoModelCapability(modelId),
            };
          }),
      });
    }
    async function submitDemoTask(input: TaskSubmission, trustedBatch?: TrustedDemoBatchInput): Promise<Response> {
      if (!user) return json({ error: "UNAUTHORIZED", message: "请先登录" }, 401);
      const submissionHash = promptHash(input);
      const existingTask = input.requestId
        ? [...demoTasks.values()].find((task) => task.requestId === input.requestId) : undefined;
      if (!input.parameters.quickImageAction && existingTask?.ownerUserId === user.id && existingTask.submissionHash && existingTask.submissionHash !== submissionHash) throw new PromptOptimizationError("PROMPT_REQUEST_CHANGED", "同一任务编号的输入已改变，请新建请求", 409);
      if (existingTask)
        return existingTask.ownerUserId === user.id
          ? json({ task: existingTask })
          : json({ error: "DUPLICATE_REQUEST", message: "任务请求标识已被使用" }, 400);
      readImageAgentGenerationProfile(input.parameters, input.operationType);
      input = demoQuickImages.prepare(input);
      const taskTool = resolveDemoToolConfiguration({ ...input, operationType: input.operationType || "" }, demoToolConfigurations, demoModels, demoProviders, demoModuleFlags);
      assertVideoMotionPolicy({ ...input, toolKey: taskTool.toolKey }, taskTool.allowRawPrompt);
      validateImagePromptExclusions(input);
      input.modelConfigId = taskTool.modelConfigId;
      input.parameters = singleImageTaskParameters(input.operationType || "", { ...input.parameters, tool: taskTool.toolKey });
      // This argument is supplied only by the in-process batch coordinator, never parsed from HTTP.
      let prepared: PreparedDemoTask = trustedBatch
        ? { ...input, prompt: trustedBatch.prepared.prompt, parameters: structuredClone(trustedBatch.prepared.parameters), promptInput: trustedBatch.prepared.promptInput,
            userInput: trustedBatch.prepared.userInput, promptCompilationId: trustedBatch.prepared.promptCompilationId, optimized: trustedBatch.prepared.optimized }
        : input.operationType === "video_generation" || input.parameters.quickImageAction ? { ...input, optimized: false }
        : applyImagePromptExclusions(await preparePromptTaskInput(demoPromptCompiler, user, { ...input, toolKey: taskTool.toolKey }, { fixedToolTarget: (() => {
            const model = demoModels.find(item => item.id === taskTool.modelConfigId);
            const provider = demoProviders.find(item => item.id === model?.providerId);
            return model && provider ? { modelId: String(model.modelId), protocol: String(provider.protocol), providerId: String(model.providerId), workflowConfigId: typeof model.workflowConfigId === "string" ? model.workflowConfigId : null } : undefined;
          })() }), (() => {
            const model = demoModels.find(item => item.id === taskTool.modelConfigId);
            const provider = demoProviders.find(item => item.id === model?.providerId);
            return model && provider ? { modelId: String(model.modelId), protocol: String(provider.protocol) } : undefined;
          })());
      input = prepared;
      const promptMetadata = { userInput: prepared.userInput ?? null, optimized: prepared.optimized,
        ...(prepared.promptCompilationId ? { promptCompilationId: prepared.promptCompilationId } : {}), submissionHash,
        ...(trustedBatch ? { batchId: trustedBatch.batchId, itemIndex: trustedBatch.itemIndex } : {}) };

      if (input.operationType === "video_generation") {
        const duplicate = input.requestId
          ? Array.from(demoTasks.values()).find(
              (task) => task.requestId === input.requestId,
            )
          : undefined;
        if (duplicate)
          return duplicate.ownerUserId === user.id
            ? json({ task: duplicate })
            : json(
                {
                  error: "DUPLICATE_REQUEST",
                  message: "Request identifier has already been used",
                },
                400,
              );
        const model = demoModels.find(
          (item) =>
            item.id === input.modelConfigId &&
            isSupportedVideoModelId(item.modelId) &&
            item.enabled,
        );
        if (!model)
          return json(
            {
              error: "MODEL_DISABLED",
              message: "The selected video model is not enabled",
            },
            400,
          );
        if (!resolveDemoVideoProvider(String(model.id), model.modelId as SupportedVideoModelId))
          return json({ error: "PROVIDER_NOT_CONFIGURED", message: "The selected video provider is not configured" }, 503);
        const sources = resolveOwnedVideoSources(input.sourceUrls || [], user);
        if (sources instanceof Response) return sources;
        const modelId = model.modelId as SupportedVideoModelId;
        const parameters = videoMotionParameters(input.parameters || {}, input.promptInput, sources.map(source => source.mimeType), modelId);
        input.parameters = parameters;
        let accessTokens: string[] = [];
        try {
          const providerSources = await createProviderVideoSources(modelId, sources, parameters);
          accessTokens = providerSources.accessTokens;
          const checked = preflightVideoSources(modelId, videoPreflightPrompt(input), parameters, providerSources.sources);
          Object.assign(parameters, checked.normalized);
        } catch (error) {
          return json(
            {
              error: "INVALID_VIDEO_INPUT",
              message: error instanceof Error ? error.message : "Invalid video parameters",
            },
            400,
          );
        } finally {
          revokeProviderVideoSources(accessTokens);
        }
        // No optimizer or video request is sent until every source has passed media preflight.
        prepared = await preparePromptTaskInput(demoPromptCompiler, user, { ...input, toolKey: taskTool.toolKey }, { videoSourceMimeTypes: sources.map(source => source.mimeType) });
        input = prepared;
        Object.assign(parameters, prepared.parameters);
        Object.assign(promptMetadata, { userInput: prepared.userInput ?? null, optimized: prepared.optimized,
          ...(prepared.promptCompilationId ? { promptCompilationId: prepared.promptCompilationId } : {}),
          ...(prepared.summaryZh ? { summaryZh: prepared.summaryZh } : {}) });
        // Preflight awaits media inspection; another request may have reserved this ID meanwhile.
        const concurrentTask = input.requestId
          ? [...demoTasks.values()].find((task) => task.requestId === input.requestId) : undefined;
        if (concurrentTask)
          return concurrentTask.ownerUserId === user.id
            ? json({ task: concurrentTask })
            : json({ error: "DUPLICATE_REQUEST", message: "任务请求标识已被使用" }, 400);
        const price = demoPrices.find(
          (item) =>
            item.operationType === "video_generation" &&
            item.status === "published",
        );
        const credits = billedDemoCredits(!features.creditsEnabled,
          Number(price?.credits || 0) + Number(model.creditCost || 0));
        if (features.creditsEnabled && user.creditBalance < credits)
          return json(
            {
              error: "INSUFFICIENT_CREDITS",
              message: `Insufficient credits: ${credits} required`,
            },
            400,
          );
        const task: DemoTask = {
          id: crypto.randomUUID(),
          requestId: input.requestId || crypto.randomUUID(),
          ownerUserId: user.id,
          operationType: "video_generation",
          status: "processing",
          resultUrls: [],
          failureReason: null,
          stage: "submitted",
          errorCode: null,
          upstreamTaskId: null,
          providerModel: modelId,
          updatedAt: now(),
          credits,
          createdAt: now(),
        };
        Object.assign(task, { ...promptMetadata, prompt: input.prompt || "", parameters, sourceUrls: input.sourceUrls || [], projectId: input.projectId, modelConfigId: input.modelConfigId });
        updateDemoTask(task, {});
        if (features.creditsEnabled) user.creditBalance -= credits;
        void runVideoTask(task, user, modelId, input.prompt || "", parameters, sources);
        return json({ task }, 201);
      }
      if (
        ["image_generation", "inpaint", "upscale", "batch_image"].includes(
          input.operationType || "",
        ) || (input.operationType === "seamless_stitch" && Boolean(markImageProvider.apiKey) &&
          markImageProvider.models.some(model => model.id === input.modelConfigId))
      ) {
        const action = input.parameters.quickImageAction;
        const recraftAction = isRecraftAction(action) && input.modelConfigId === recraftTools[action].id ? action : undefined;
        if (recraftAction && !process.env.RECRAFT_API_TOKEN?.trim()) return json({ error: "PROVIDER_NOT_CONFIGURED", message: "服务端尚未配置 Recraft API 密钥" }, 503);
        if (!recraftAction && !openTokenApiKey && !apiMartApiKey && !markImageProvider.apiKey && !demoBackupImageKey)
          return json(
            {
              error: "PROVIDER_NOT_CONFIGURED",
              message: "Image generation service credential is not configured",
            },
            503,
          );
        const duplicate = input.requestId
          ? Array.from(demoTasks.values()).find(
              (task) => task.requestId === input.requestId,
            )
          : undefined;
        if (duplicate)
          return duplicate.ownerUserId === user.id
            ? json({ task: duplicate })
            : json(
                {
                  error: "DUPLICATE_REQUEST",
                  message: "Request identifier has already been used",
                },
                400,
              );
        const model = demoModels.find(
          (item) =>
            item.id === input.modelConfigId &&
            typeof item.modelId === "string" &&
            (Boolean(input.parameters.quickImageAction) || isSelectableCreativeModel(item)) &&
            ((recraftAction && item.providerId === recraftProviderId) || (Boolean(openTokenApiKey) &&
              item.providerId === openTokenProviderId &&
              isOpenTokenImageModel(item.modelId)) ||
              Boolean(backupImageModel(item.providerId, item.modelId)) ||
              (Boolean(apiMartApiKey) &&
                item.providerId === gptImage2ProviderId &&
                apiMartImageModel(item.modelId)) ||
              (Boolean(markImageProvider.apiKey) &&
                item.providerId === MARK_IMAGE_PROVIDER_ID &&
                markImageProvider.models.some(markModel => markModel.modelId === item.modelId))) &&
            item.enabled,
        );
        if (!model)
          return json(
            {
              error: "MODEL_DISABLED",
              message: "所选图片模型未启用或当前渠道未配置",
            },
            400,
          );
        const sources: DemoAsset[] = [];
        for (const sourceUrl of input.sourceUrls || []) {
          const assetId = sourceUrl.match(
            /^\/api\/assets\/([0-9a-f-]+)\/content$/i,
          )?.[1];
          const source = assetId ? demoAssets.get(assetId) : undefined;
          if (
            !source ||
            source.ownerUserId !== user.id ||
            !demoAssetByteLength(source)
          )
            return json(
              {
                error: "INVALID_SOURCE",
                message: "A selected reference image is unavailable",
              },
              400,
            );
          sources.push(materializeDemoAsset(source));
        }
        const imageModelId = String(model.modelId);
        let editInput: ImageEditInput<DemoAsset>;
        try {
          editInput = await prepareImageEditInput(sources, input.parameters || {}, { protocol: model.providerId === openTokenProviderId || backupImageModel(model.providerId, imageModelId) ? "openai" : "apimart", modelId: imageModelId, operationType: input.operationType! });
          if (recraftAction) await validateRecraftSource(recraftAction, sources[0]!);
          else if (input.parameters.quickImageAction || imageModelId === "seedream-5-5" || imageModelId === QWEN_IMAGE_MODEL) preflightApiMartImageRequest({ modelId: imageModelId, prompt: input.prompt, parameters: input.parameters, sourceImages: editInput.references });
          await validateQuickImageSource(editInput.references[0], input.parameters || {});
        } catch (error) {
          if (error instanceof ImageEditInputError || error instanceof ImageResultProcessingError) return json({ error: error.code, message: error.message }, 400);
          if (input.parameters.quickImageAction) return json({ error: "QUICK_IMAGE_SOURCE_INVALID", message: error instanceof Error ? error.message : "参考图片或参数无效" }, 400);
          if (imageModelId === "seedream-5-5") return json({ error: "SEEDREAM_INPUT_INVALID", message: error instanceof Error ? error.message : "豆包参考图片或参数无效" }, 400);
          if (imageModelId === QWEN_IMAGE_MODEL) return json({ error: "INVALID_IMAGE_PARAMETERS", message: error instanceof Error ? error.message : "参考图片或参数无效" }, 400);
          throw error;
        }
        if ((imageModelId === "midjourney" || imageModelId === "midjourney-blend") && input.operationType !== "image_generation")
          return json({ error: "MODEL_CAPABILITY_MISMATCH", message: "Midjourney 当前只支持文生图，请选择 GPT-Image-2 或 Gemini 图片模型进行编辑" }, 400);
        const apiMartModel = model.providerId === openTokenProviderId ? null : apiMartImageModel(imageModelId);
        const isGptImage2 = imageModelId.startsWith("gpt-image-2") || apiMartModel === "gpt-image-2";
        const maximumReferences = imageModelId === "midjourney-blend" ? 4
          : imageModelId === "seedream-5-5" ? 10
          : imageModelId === "mai-image-2.6-flash" || imageModelId === "mai-image-2.7-flash" ? 5
          : imageModelId === QWEN_IMAGE_MODEL ? QWEN_IMAGE_REFERENCE_LIMIT
          : imageModelId === "grok-imagine-image-2.0" ? 3
          : apiMartModel === "gpt-image-2" ? 15
          : isGptImage2 || imageModelId === "gemini-nano-banana-2.1" ? 16
          : imageModelId === "midjourney" ? 0 : 14;
        if (editInput.references.length > maximumReferences)
          return json(
            {
              error: "TOO_MANY_REFERENCES",
              message: maximumReferences === 0 ? "Midjourney 文生图不支持上传参考图" : `所选图片模型最多支持 ${maximumReferences} 张参考图`,
            },
            400,
          );
        if (imageModelId === "midjourney-blend" && sources.length < 2)
          return json(
            {
              error: "INSUFFICIENT_REFERENCES",
              message: "Midjourney Blend requires two to four reference images",
            },
            400,
          );
        const price = demoPrices.find(
          (item) =>
            item.operationType === input.operationType &&
            item.status === "published",
        );
        const credits = billedDemoCredits(!features.creditsEnabled,
          Number(price?.credits || 0) + Number(model.creditCost || 0));
        if (features.creditsEnabled && user.creditBalance < credits)
          return json(
            {
              error: "INSUFFICIENT_CREDITS",
              message: `Insufficient credits: ${credits} required`,
            },
            400,
          );
        const task: DemoTask = {
          id: crypto.randomUUID(),
          requestId: input.requestId || crypto.randomUUID(),
          ownerUserId: user.id,
          operationType: input.operationType!,
          status: "processing",
          resultUrls: [],
          failureReason: null,
          credits,
          createdAt: now(),
        };
        Object.assign(task, { ...promptMetadata, prompt: input.prompt || "", parameters: input.parameters || {}, sourceUrls: input.sourceUrls || [], projectId: input.projectId, modelConfigId: input.modelConfigId });
        updateDemoTask(task, {});
        if (features.creditsEnabled) user.creditBalance -= credits;
        if (recraftAction) void runDemoRecraft(task, user, recraftAction, sources[0]!);
        else if (model.providerId === openTokenProviderId || backupImageModel(model.providerId, imageModelId))
          void runOpenTokenImageTaskForDemo(
            task,
            user,
            imageModelId as OpenTokenImageModel,
            input.prompt || "",
            input.parameters || {},
            sources,
            editInput,
          );
        else
          void runApiMartImageTaskForDemo(
            task,
            user,
            imageModelId,
            input.prompt || "",
            input.parameters || {},
            sources,
            String(model.providerId),
            editInput,
          );
        return json({ task }, 201);
      }
      if (input.operationType !== "seamless_stitch")
        return json(
          {
            error: "DEMO_OPERATION_UNAVAILABLE",
            message: "当前服务未配置此任务类型的可用模型，请先在后台配置；图像与视频可使用已启用的模型。",
          },
          400,
        );
      const duplicate = input.requestId
        ? Array.from(demoTasks.values()).find(
            (task) => task.requestId === input.requestId,
          )
        : undefined;
      if (duplicate) {
        if (duplicate.ownerUserId !== user.id)
          return json(
            { error: "DUPLICATE_REQUEST", message: "任务请求标识已被使用" },
            400,
          );
        return json({ task: duplicate });
      }
      const model = demoModels.find(
        (item) => item.id === input.modelConfigId && item.enabled,
      );
      const binding = demoToolConfigurations.find(
        (item) =>
          item.toolKey === "seamless-stitch" &&
          item.enabled &&
          item.modelConfigId === model?.id,
      );
      if (!model || !binding)
        return json(
          { error: "MODEL_DISABLED", message: "管理员尚未启用无缝拼接模型" },
          400,
        );
      const sourceMatch = input.sourceUrls?.[0]?.match(
        /^\/api\/assets\/([0-9a-f-]+)\/content$/i,
      );
      const source = sourceMatch ? demoAssets.get(sourceMatch[1]!) : undefined;
      if (!source || source.ownerUserId !== user.id || !demoAssetByteLength(source))
        return json(
          { error: "INVALID_SOURCE", message: "请先上传一张有效的源图片" },
          400,
        );
      const parameters = readSeamlessParameters(input.parameters);
      if (!parameters)
        return json(
          {
            error: "INVALID_SEAMLESS_PARAMETERS",
            message: "请检查切割宽度、重绘宽度、羽化、重绘强度和步数",
          },
          400,
        );
      const price = demoPrices.find(
        (item) =>
          item.operationType === "seamless_stitch" &&
          item.status === "published",
      );
      const credits = billedDemoCredits(!features.creditsEnabled,
        Number(price?.credits || 0) + Number(model.creditCost || 0));
      if (features.creditsEnabled && user.creditBalance < credits)
        return json(
          {
            error: "INSUFFICIENT_CREDITS",
            message: `额度不足：本次需要 ${credits} 积分`,
          },
          400,
        );
      const task: DemoTask = {
        id: crypto.randomUUID(),
        requestId: input.requestId || crypto.randomUUID(),
        ownerUserId: user.id,
        operationType: input.operationType,
        status: "processing",
        resultUrls: [],
        failureReason: null,
        credits,
        createdAt: now(),
      };
      Object.assign(task, { ...promptMetadata, prompt: input.prompt || "", parameters, sourceUrls: input.sourceUrls || [], projectId: input.projectId, modelConfigId: input.modelConfigId });
      updateDemoTask(task, {});
      if (features.creditsEnabled) user.creditBalance -= credits;
      void runInternalAiSeamlessTask(task, user, source, parameters);
      return json({ task }, 201);
        }

    if (path === "/api/tasks/batch" && request.method === "POST") {
      const input = batchSubmissionSchema.parse(await request.json());
      const inputHash = promptHash(input);
      return demoAdmissionGate.run("batch:" + user.id + ":" + input.requestId, inputHash, async () => {
        const existing = await demoPromptBatches.get(user.id, input.requestId);
        if (existing) {
          if (existing.inputHash !== inputHash) throw new PromptOptimizationError("PROMPT_REQUEST_CHANGED", "同一批次编号的输入已改变，请新建批次", 409);
          return json(demoPromptBatches.result(existing, demoTasks.values()));
        }
        if (input.promptInput && input.promptInput.scene !== "batch-optimize") throw new PromptOptimizationError("PROMPT_RECIPE_MISMATCH", "批处理仅支持批量优化配方");
        const batchTool = resolveDemoToolConfiguration(input, demoToolConfigurations, demoModels, demoProviders, demoModuleFlags);
        validateImagePromptExclusions(input);
        const batchModel = demoModels.find(item => item.id === batchTool.modelConfigId);
        const batchProvider = demoProviders.find(item => item.id === batchModel?.providerId);
        const prepared = applyImagePromptExclusions(await preparePromptTaskInput(demoPromptCompiler, user, {
          ...input, modelConfigId: batchTool.modelConfigId, toolKey: batchTool.toolKey,
          parameters: singleImageTaskParameters(input.operationType, { ...input.parameters, tool: batchTool.toolKey }), sourceUrls: input.items[0]!.sourceUrls,
        }), batchModel && batchProvider ? { modelId: String(batchModel.modelId), protocol: String(batchProvider.protocol) } : undefined);
        const batch = await demoPromptBatches.create(user.id, input.requestId, inputHash, { prompt: prepared.prompt, optimized: prepared.optimized, projectId: input.projectId, operationType: input.operationType, modelConfigId: batchTool.modelConfigId, totalItems: input.items.length });
        const taskInputs = createDemoBatchTaskInputs({ ...input, modelConfigId: batchTool.modelConfigId, prompt: prepared.prompt, parameters: prepared.parameters, toolKey: batchTool.toolKey });
        for (const [itemIndex, taskInput] of taskInputs.entries()) {
          try {
            const parsed = taskSubmissionSchema.parse(taskInput);
            const response = await demoAdmissionGate.run("task:" + user.id + ":" + parsed.requestId, promptHash(parsed), () => submitDemoTask(parsed, { prepared, batchId: batch.id, itemIndex }));
            const body = await response.json() as { task?: { id: string; batchId?: string }; message?: string; error?: string };
            if (!response.ok || !body.task || body.task.batchId !== batch.id) await demoPromptBatches.failure(batch, { index: itemIndex, reason: body.message || "任务创建失败或请求编号已被其他任务使用", code: body.error || "TASK_CREATION_FAILED" });
          } catch (error) {
            if (error instanceof DemoStorageError) throw error;
            await demoPromptBatches.failure(batch, { index: itemIndex, reason: error instanceof PromptOptimizationError || error instanceof DemoToolConfigurationError ? error.message : "任务创建失败，未自动重试", code: error instanceof PromptOptimizationError || error instanceof DemoToolConfigurationError ? error.code : "TASK_CREATION_FAILED" });
          }
        }
        await demoPromptBatches.finish(batch);
        return json(demoPromptBatches.result(batch, demoTasks.values()), 201);
      });
    }
    if (localTryout && (path.startsWith("/api/tryout/") || path === "/api/materials" || path.startsWith("/api/materials/mine/"))) {
      if (request.method !== "GET" || request.headers.has("x-canvas-owner-id")) assertCanvasOwner(request.headers.get("x-canvas-owner-id"), user.id);
      const library = (source: string) => [...demoAssets.values()].filter(asset => asset.ownerUserId === user.id && asset.mimeType.startsWith("image/") && demoAssetByteLength(asset) && asset.metadata?.source === source && asset.metadata?.tryoutArchived !== true);
      if (path === "/api/materials" && request.method === "GET") {
        return json({ presets: demoMaterialPresets, mine: library("material-library").map(asset => ({ id: asset.id, name: String(asset.metadata?.uploadName || asset.filename), description: String(asset.metadata?.description || ""), useColor: asset.metadata?.useColor === true })) });
      }
      if (path === "/api/tryout/models" && request.method === "GET") {
        const portraits = library("model-library");
        return json({ presets: [], mine: portraits.map(asset => ({ id: asset.id, name: String(asset.metadata?.name || asset.filename), audience: asset.metadata?.audience ?? "women" })), preference: { assetId: portraits.find(asset => asset.metadata?.tryoutDefault === true)?.id } });
      }
      if (path === "/api/tryout/models/default" && request.method === "PUT") {
        const { assetId } = z.strictObject({ assetId: z.string().uuid().optional() }).parse(await request.json());
        const portraits = library("model-library");
        if (assetId && !portraits.some(asset => asset.id === assetId)) return json({ message: "个人模特不可用" }, 404);
        saveDemoAssetMetadata(portraits.filter(asset => (asset.metadata?.tryoutDefault === true) !== (asset.id === assetId)).map(asset => ({ ...demoAssetFields(asset), metadata: { ...asset.metadata, tryoutDefault: asset.id === assetId } })));
        return new Response(null, { status: 204 });
      }
      const entry = /^\/api\/(materials|tryout\/models)\/mine\/([0-9a-f-]+)(\/analyze)?$/i.exec(path);
      if (entry) {
        const material = entry[1] === "materials";
        const asset = library(material ? "material-library" : "model-library").find(item => item.id === entry[2]);
        if (!asset) return json({ message: "素材不存在或已移除" }, 404);
        if (material && entry[3] && request.method === "POST") return json({ status: "needs-input" });
        if (!entry[3] && (request.method === "DELETE" || material && request.method === "PATCH")) {
          const { name, ...fields } = request.method === "DELETE" ? { name: undefined, tryoutArchived: true } : z.strictObject({ name: z.string().trim().min(1).max(80).optional(), description: z.string().max(600).optional(), useColor: z.boolean().optional() }).parse(await request.json());
          saveDemoAssetMetadata([{ ...demoAssetFields(asset), metadata: { ...asset.metadata, ...fields, ...(name ? { uploadName: name } : {}) } }]);
          return new Response(null, { status: 204 });
        }
      }
      if (request.method === "POST" && (path === "/api/tryout/prewarm" || /^\/api\/tryout\/results\/[0-9a-f-]+\/display$/i.test(path))) return new Response(null, { status: 204 });
      if (request.method === "POST" && (path === "/api/tryout/quick" || path === "/api/tryout/quick/batch")) {
        const admit = async (input: DemoTryoutInput) => {
          const modelConfigId = markImageProvider.models.find(model => model.modelId === "gpt-image-2" && model.enabled)?.id;
          if (!modelConfigId || !markImageProvider.apiKey) throw new DemoToolConfigurationError("PROVIDER_NOT_CONFIGURED", "本机试款需要先配置 APIMart 图片模型", 503);
          const requestId = `tryout:${user.id}:${input.kind === "refine" ? "hd:" + input.sourceTaskId : input.requestId}`;
          const order = (asset: DemoAsset) => Number(asset.metadata?.tryoutDefault === true);
          const portraits = library("model-library").sort((a,b) => order(b) - order(a)).map(asset => ({ id: asset.id, name: String(asset.metadata?.name || asset.filename) }));
          const materials = new Map(library("material-library").map(asset => [asset.id, { description: String(asset.metadata?.description || ""), useColor: asset.metadata?.useColor === true }]));
          const submission = demoTryoutTask(input, { requestId, modelConfigId, portraits, materials, prior: id => {
            const task = demoTasks.get(id);
            return task?.ownerUserId === user.id && task.requestId.startsWith(`tryout:${user.id}:`) ? task : undefined;
          } });
          const result = await demoAdmissionGate.run("task:" + user.id + ":" + requestId, promptHash(submission), () => submitDemoTask(submission));
          const body = await result.json();
          if (!result.ok) throw new DemoToolConfigurationError(body.error || "TRYOUT_UNAVAILABLE", body.message || "未能提交试款", result.status);
          return { status: result.status, receipt: { taskId: body.task.id, prompt: body.task.prompt, model: body.task.parameters?.tryoutModel } };
        };
        const body = await request.json();
        if (path.endsWith("/batch")) {
          const { items } = tryoutBatch.parse(body);
          const tasks = [];
          for (const item of items) {
            try { tasks.push({ requestId: item.requestId, ...(await admit(item)).receipt }); }
            catch (error) {
              if (!(error instanceof DemoToolConfigurationError) || error.status >= 500) throw error;
              tasks.push({ requestId: item.requestId, error: { code: error.code, message: error.message } });
            }
          }
          return json({ tasks });
        }
        const schema = body?.kind === "refine" ? refineTryout : body?.kind === "outfit" ? outfitTryout : tryoutSubmission;
        const result = await admit(schema.parse(body));
        return json(result.receipt, result.status);
      }
    }

    if (path === "/api/tasks/preflight" && request.method === "POST") {
      const input = taskSubmissionSchema.parse(await request.json());
      if (input.operationType !== "video_generation")
        return json({ error: "UNSUPPORTED_OPERATION", message: "Only video preflight is supported" }, 400);
      const preflightTool = resolveDemoToolConfiguration({ ...input, operationType: input.operationType }, demoToolConfigurations, demoModels, demoProviders, demoModuleFlags);
      assertVideoMotionPolicy({ ...input, toolKey: preflightTool.toolKey }, preflightTool.allowRawPrompt);
      input.modelConfigId = preflightTool.modelConfigId;
      const model = demoModels.find(
        (item) => item.id === input.modelConfigId && isSupportedVideoModelId(item.modelId) && item.enabled,
      );
      if (!model)
        return json({ error: "MODEL_DISABLED", message: "The selected video model is not enabled" }, 400);
      if (!resolveDemoVideoProvider(String(model.id), model.modelId as SupportedVideoModelId))
        return json({ error: "PROVIDER_NOT_CONFIGURED", message: "The selected video provider is not configured" }, 503);
      const sources = resolveOwnedVideoSources(input.sourceUrls || [], user);
      if (sources instanceof Response) return sources;
      const modelId = model.modelId as SupportedVideoModelId;
      let accessTokens: string[] = [];
      try {
        const providerSources = await createProviderVideoSources(modelId, sources, input.parameters);
        accessTokens = providerSources.accessTokens;
        const parameters = videoMotionParameters(input.parameters || {}, input.promptInput, sources.map(source => source.mimeType), modelId);
        const preflight = preflightVideoSources(modelId, videoPreflightPrompt(input), parameters, providerSources.sources);
        return json({ ok: true, requestId: input.requestId || crypto.randomUUID(), normalized: { ...preflight.normalized, ...(input.promptInput?.scene === "video-motion" && modelId !== "gemini-omni-1.2-flash" && modelId !== "kling-v4-flash" ? { generateAudio: parameters.generateAudio !== false } : {}) } });
      } catch (error) {
        return json({ error: "INVALID_VIDEO_INPUT", message: error instanceof Error ? error.message : "Invalid video parameters" }, 400);
      } finally {
        revokeProviderVideoSources(accessTokens);
      }
    }
    if (path === "/api/tasks" && request.method === "POST") {
      const input = taskSubmissionSchema.parse(await request.json());
      return demoAdmissionGate.run("task:" + user.id + ":" + input.requestId, input.parameters.quickImageAction ? input.requestId : promptHash(input), () => submitDemoTask(input));
    }
    if (path === "/api/tasks" && request.method === "GET") {
      const query = Object.fromEntries(url.searchParams);
      const filters = parseDemoTaskFilters(query);
      const owned = [...demoTasks.values()].filter(task => task.ownerUserId === user.id && (!filters.operationType || task.operationType === filters.operationType));
      if (filters.ids) return json({ tasks: owned.filter(task => filters.ids!.includes(task.id)), nextCursor: null, hasMore: false });
      const page = pageDemoRecords(owned, query);
      return json({ tasks: page.items.map(demoTaskSummary), nextCursor: page.nextCursor, hasMore: page.hasMore });
    }
    if (path === "/api/tasks/batches" && request.method === "GET") {
      const page = pageDemoRecords([], Object.fromEntries(url.searchParams));
      return json({ batches: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore });
    }
    const encodedBatchRequestId = path.match(/^\/api\/tasks\/batches\/by-request\/([^/]+)$/)?.[1];
    if (encodedBatchRequestId && request.method === "GET") {
      const responseHeaders = { "cache-control": "private, no-store" };
      let requestId: string;
      try { requestId = batchSubmissionSchema.shape.requestId.parse(decodeURIComponent(encodedBatchRequestId)); }
      catch { return json({ error: "VALIDATION_ERROR", message: "批次请求编号格式无效" }, 400, responseHeaders); }
      const batch = await demoPromptBatches.get(user.id, requestId);
      return batch ? json(demoPromptBatches.result(batch, demoTasks.values()), 200, responseHeaders) : json({ error: "NOT_FOUND", message: "批次不存在或无权访问" }, 404, responseHeaders);
    }
    const encodedTaskRequestId = path.match(/^\/api\/tasks\/by-request\/([^/]+)$/)?.[1];
    if (encodedTaskRequestId && request.method === "GET") {
      const responseHeaders = { "cache-control": "private, no-store" };
      let requestId: string;
      try { requestId = decodeURIComponent(encodedTaskRequestId); }
      catch { return json({ error: "VALIDATION_ERROR", message: "请求编号格式不正确" }, 400, responseHeaders); }
      if (requestId.length < 8 || requestId.length > 200)
        return json({ error: "VALIDATION_ERROR", message: "请求编号长度必须为 8 至 200 个字符" }, 400, responseHeaders);
      const task = [...demoTasks.values()].find((task) => task.requestId === requestId && task.ownerUserId === user.id);
      return task
        ? json({ task }, 200, responseHeaders)
        : json({ error: "NOT_FOUND", message: "任务不存在或无权访问" }, 404, responseHeaders);
    }
    const progressTaskId = path.match(/^\/api\/tasks\/([0-9a-f-]+)\/progress$/i)?.[1];
    if (progressTaskId && request.method === "GET") {
      const task = demoTasks.get(progressTaskId);
      const responseHeaders = { "cache-control": "private, no-store" };
      return task && task.ownerUserId === user.id
        ? json({ progress: readDemoTaskProgress(task, demoTasks.values()) }, 200, responseHeaders)
        : json({ error: "NOT_FOUND", message: "任务不存在或无权访问" }, 404, responseHeaders);
    }
    const taskId = path.match(/^\/api\/tasks\/([0-9a-f-]+)$/i)?.[1];
    if (taskId && request.method === "GET") {
      const task = demoTasks.get(taskId);
      return task && task.ownerUserId === user.id
        ? json({ task })
        : json({ error: "NOT_FOUND", message: "Task not found" }, 404);
    }
    const recoverTaskId = path.match(/^\/api\/tasks\/([0-9a-f-]+)\/recover$/i)?.[1];
    if (recoverTaskId && request.method === "POST") {
      const task = demoTasks.get(recoverTaskId);
      if (!task || task.ownerUserId !== user.id)
        return json({ error: "NOT_FOUND", message: "Task not found" }, 404);
      if (task.status === "success")
        return json({ task, recovered: false, message: "Task has already completed" });
      if (task.status === "failed")
        return json({ task, recovered: false, message: "Task has already failed; no repeated query or refund was performed" });
      const openTokenModel = demoModels.find(model => model.id === task.modelConfigId && (model.providerId === openTokenProviderId || backupImageModel(model.providerId, model.modelId)));
      if (openTokenModel && task.upstreamResultUrl && is88ApiImageResultUrl(task.upstreamResultUrl)) {
        if (task.status === "processing")
          return json({ task, recovered: false, message: "原图片正在保存" });
        const url = task.upstreamResultUrl;
        updateDemoTask(task, { status: "processing", stage: "downloading", errorCode: null, failureReason: null, updatedAt: now() });
        void saveRecovered88ApiImage(task, user, String(openTokenModel.modelId), url);
        return json({ task, recovered: true, message: "正在下载并保存原图片，不会重新提交生成" });
      }
      const markModel = demoModels.find(model => model.id === task.modelConfigId && model.providerId === MARK_IMAGE_PROVIDER_ID);
      if (markModel && task.operationType !== "video_generation") {
        if (task.status === "processing")
          return json({ task, recovered: false, message: "Mark 图片任务正在查询，不会重复启动查询或生成" });
        if (!task.upstreamTaskId?.trim()) {
          updateDemoTask(task, { status: "paused", errorCode: "MARK_IMAGE_SUBMISSION_UNKNOWN", failureReason: "Mark 图片任务缺少已确认的上游任务 ID，保持暂停；为避免重复收费，不会重新提交生成。", updatedAt: now() });
          return json({ task, recovered: false, message: task.failureReason });
        }
        const expiredResult = task.lastFailure?.phase === "download" && task.lastFailure.code === "RESULT_DOWNLOAD_HTTP_ERROR"
          && [401, 403, 404, 410].includes(task.lastFailure.httpStatus || 0);
        if (!markImageProvider.apiKey && (!task.upstreamResultUrl || expiredResult))
          return json({ task, recovered: false, message: "Mark 服务端凭据未配置，保留原任务，未重新提交生成" });
        const sources = (task.sourceUrls || []).map(sourceUrl => {
          const assetId = sourceUrl.match(/^\/api\/assets\/([0-9a-f-]+)\/content$/i)?.[1];
          return assetId ? demoAssets.get(assetId) : undefined;
        });
        if (sources.some(source => !source || source.ownerUserId !== task.ownerUserId || !demoAssetByteLength(source))) {
          updateDemoTask(task, { status: "paused", errorCode: "MARK_IMAGE_INPUT_UNAVAILABLE", failureReason: "原任务的参考图或蒙版已不可用，无法安全恢复结果保存；保留原上游任务，不会重新生成。", updatedAt: now() });
          return json({ task, recovered: false, message: task.failureReason });
        }
        updateDemoTask(task, { status: "processing", stage: "polling", errorCode: null, failureReason: null,
          ...(expiredResult ? { upstreamResultUrl: undefined } : {}), updatedAt: now() });
        void runApiMartImageTaskForDemo(task, user, String(markModel.modelId), task.prompt || "", task.parameters || {}, sources as DemoAsset[], MARK_IMAGE_PROVIDER_ID);
        return json({ task, recovered: true, message: "正在查询原 Mark 上游任务并恢复结果保存；不会重新提交生成" });
      }
      if (!task.upstreamTaskId || !task.providerModel)
        return json({ task, recovered: false, message: "No upstream task is available to query" });
      if (task.status === "processing")
        return json({ task, recovered: false, message: "Task is already being queried" });
      updateDemoTask(task, { status: "processing", stage: "polling", errorCode: null, failureReason: null, updatedAt: now() });
      void recoverVideoTask(task, task.providerModel, task.upstreamTaskId);
      return json({ task, recovered: true, message: "Task status is being queried without a new generation submission" });
    }

    if (/^\/api\/assets\/[^/]+\/download-receipts$/.test(path) && request.method === "POST") {
      const asset = demoAssets.get(path.split("/")[3]!);
      if (!asset || asset.ownerUserId !== user.id || !demoAssetByteLength(asset)) return json({ error: "NOT_FOUND", message: "素材不存在或无权访问" }, 404);
      const parsed = demoDownloadReceiptSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return json({ error: "INVALID_INPUT", message: "下载记录格式不正确" }, 400);
      const current = demoAssets.get(asset.id);
      if (!current || current.ownerUserId !== user.id) return json({ error: "NOT_FOUND", message: "素材不存在或无权访问" }, 404);
      const receipt = appendDemoDownloadReceipt(demoAssetFields(current), parsed.data);
      if (!receipt.duplicate) saveDemoAssetMetadata([receipt.asset]);
      return json({ eventId: receipt.eventId, projection: receipt.projection }, 201);
    }

    if (/^\/api\/assets\/[^/]+\/metadata$/.test(path) && request.method === "PATCH") {
      const asset = demoAssets.get(path.split("/")[3]!);
      if (!asset || asset.ownerUserId !== user.id) return json({ error: "NOT_FOUND", message: "素材不存在或无权编辑" }, 404);
      const parsed = assetMetadataSchema.safeParse(await request.json());
      if (!parsed.success) return json({ error: "INVALID_INPUT", message: "素材名称、标签或备注格式不正确" }, 400);
      const currentAsset = demoAssets.get(asset.id);
      if (!currentAsset || currentAsset.ownerUserId !== user.id)
        return json({ error: "NOT_FOUND", message: "素材不存在或无权编辑" }, 404);
      saveDemoAssetMetadata([{ ...demoAssetFields(currentAsset), metadata: { ...currentAsset.metadata, ...parsed.data } }]);
      return new Response(null, { status: 204 });
    }

    if (path === '/api/assets/batch' && request.method === 'POST') {
      const parsed = assetBatchSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return json({ error: 'INVALID_INPUT', message: '批量操作需选择1至50个不重复素材；移动时需指定项目' }, 400);
      const input = parsed.data;
      const assets = input.assetIds.map(id => demoAssets.get(id));
      if (assets.some(asset => !asset || asset.ownerUserId !== user.id && !canManageDemoOwner(user, asset.ownerUserId) || !demoAssetByteLength(asset))) return json({ error: 'BATCH_FORBIDDEN', message: '部分素材不存在或无权操作，整批未修改' }, 403);
      const permitted = assets as DemoAsset[];
      if (input.action === 'move-project' && !assetProjects.owns(user.id, input.projectId!)) return json({ error: 'PROJECT_FORBIDDEN', message: '无权将素材移入此项目，整批未修改' }, 403);
      if (input.action === 'delete' || input.action === 'move-project') {
        const updated = permitted.map(asset => input.action === 'delete' ? { ...demoAssetFields(asset), deletedAt: now() } : { ...demoAssetFields(asset), projectId: input.projectId });
        saveDemoAssetMetadata(updated);
      }
      return json({ action: input.action, assetIds: input.assetIds, count: permitted.length,
        assets: input.action === 'download' || input.action === 'add-to-canvas' ? permitted.map(describeDemoAsset) : [] });
    }
    if (path === '/api/assets/summary' && request.method === 'GET') {
      const assets = [...demoAssets.values()].filter(asset => asset.ownerUserId === user.id && demoAssetByteLength(asset) && !isAuxiliaryImageResult(asset.metadata));
      return json({ ...demoAssetPage(assets.map(describeDemoAsset), { limit: 12 }), total: assets.length });
    }
    if (path === '/api/assets/trash' && request.method === 'GET') {
      try { return json(demoAssetPage([...demoDeletedAssets.values()].filter(asset => (asset.ownerUserId === user.id || canManageDemoOwner(user, asset.ownerUserId)) && canRestoreDemoAsset(asset) && !isAuxiliaryImageResult(asset.metadata)).map(describeDemoAsset), Object.fromEntries(url.searchParams), true)); }
      catch { return json({ error: 'INVALID_PAGINATION', message: '素材分页或筛选参数无效' }, 400); }
    }
    if (/^\/api\/assets\/[^/]+\/restore$/.test(path) && request.method === 'POST') {
      const asset = demoDeletedAssets.get(path.split('/')[3]!);
      if (!asset || asset.ownerUserId !== user.id && !canManageDemoOwner(user, asset.ownerUserId)) return json({ error: 'NOT_FOUND', message: '已删除素材不存在或无权恢复' }, 404);
      if (!canRestoreDemoAsset(asset)) return json({ error: 'RESTORE_UNAVAILABLE', message: '已超过 30 天恢复期限或原始文件已清理' }, 410);
      if (asset.clientReferenceId && [...demoAssets.values()].some(active => active.ownerUserId === asset.ownerUserId && active.clientReferenceId === asset.clientReferenceId)) return json({ error: 'RESTORE_CONFLICT', message: '已有同一来源的有效素材，无法重复恢复' }, 409);
      saveDemoAssetMetadata([{ ...demoAssetFields(asset), deletedAt: undefined }]);
      return empty();
    }
    if (/^\/api\/assets\/[^/]+$/.test(path) && (request.method === 'GET' || request.method === 'DELETE')) {
      const asset = demoAssets.get(path.split('/')[3]!);
      if (!asset || (asset.ownerUserId !== user.id && !canManageDemoOwner(user, asset.ownerUserId))) return json({ error: 'NOT_FOUND', message: '素材不存在或无权访问' }, 404);
      if (request.method === 'DELETE') { saveDemoAssetMetadata([{ ...demoAssetFields(asset), deletedAt: now() }]); return empty(); }
      return json({ asset: describeDemoAsset(asset) });
    }
    if (path === '/api/projects' && request.method === 'GET') return json({ projects: assetProjects.list(user.id) });
    if ((path === "/api/assets" || path === "/api/admin/assets") && request.method === "GET") {
      const adminView = path === "/api/admin/assets";
      if (adminView && !user.role.includes("admin")) return json({ message: "无权访问管理素材" }, 403);
      try {
        return json(demoAssetPage([...demoAssets.values()].filter(asset => (adminView ? canManageDemoOwner(user, asset.ownerUserId) : asset.ownerUserId === user.id) && demoAssetByteLength(asset) && !isAuxiliaryImageResult(asset.metadata)).map(describeDemoAsset), Object.fromEntries(url.searchParams)));
      } catch { return json({ error: 'INVALID_PAGINATION', message: '素材分页或筛选参数无效' }, 400); }
    }
    if (path === "/api/history" && request.method === "GET") {
      const page = pageDemoRecords([...demoTasks.values()].filter(task => task.ownerUserId === user.id), Object.fromEntries(url.searchParams));
      return json({ history: page.items.map((task) => demoTaskSummary({
        ...task, taskId: task.id, userId: user.id, userName: user.displayName, departmentId: user.departmentId || null,
        departmentName: user.departmentName || null, modelName: demoModels.find((model) => model.id === task.modelConfigId)?.name || "",
        prompt: task.prompt || "", parameters: task.parameters || {}, sourceUrls: task.sourceUrls || [], credits: task.status === "success" ? task.credits : 0, rmbCost: 0,
      })), nextCursor: page.nextCursor, hasMore: page.hasMore });
    }
    const historyId = path.match(/^\/api\/history\/([0-9a-f-]+)$/i)?.[1];
    if (historyId && request.method === "GET") {
      const task = demoTasks.get(historyId);
      return task?.ownerUserId === user.id ? json({ history: task }) : json({ error: "NOT_FOUND", message: "历史不存在或无权访问" }, 404);
    }
    if (!user.role.includes("admin")) {
      if (path === "/api/projects") return json({ projects: [] });
      if (path === "/api/team" && user.groupRole === "leader")
        return json({
          group: {
            id: user.groupId,
            name: user.groupName,
            code: "VIS-01",
            departmentName: user.departmentName,
            memberCount: 3,
          },
          members: [],
          summary: { taskCount: 0, successCount: 0, credits: 0, rmbCost: 0 },
        });
      return json(
        { error: "NOT_FOUND", message: "本地演示接口暂未提供此数据" },
        404,
      );
    }

    if (path === "/api/admin/accounts" && request.method === "GET")
      return json({ users: demoAccounts.map((account) => account.user) });
    if (path === "/api/admin/internal-ai" && request.method === "GET")
      return json(internalAiStatus());
    if (path === "/api/admin/internal-ai" && request.method === "PUT") {
      const input = (await request.json()) as {
        seamlessUrl?: string;
        appKey?: string;
        clearAppKey?: boolean;
      };
      const seamlessUrl = input.seamlessUrl?.trim();
      if (!seamlessUrl || !/^https?:\/\//i.test(seamlessUrl))
        return json(
          { error: { message: "请输入有效的内部 AI HTTP 地址" } },
          400,
        );
      internalAiConfig.seamlessUrl = seamlessUrl;
      if (input.clearAppKey) internalAiConfig.appKey = null;
      else if (input.appKey?.trim())
        internalAiConfig.appKey = input.appKey.trim();
      internalAiConfig.updatedAt = now();
      return json(internalAiStatus());
    }
    if (path === "/api/admin/internal-ai/test" && request.method === "POST") {
      if (!internalAiConfig.seamlessUrl || !internalAiConfig.appKey)
        return json(
          { error: { message: "请先保存内部 AI 地址和 App Key" } },
          400,
        );
      try {
        await callInternalAiSeamless(
          { id: crypto.randomUUID() },
          tinyTestImage,
          {
            cutWidth: 100,
            redrawWidth: 100,
            blurAmount: 50,
            redrawStrength: 0.5,
            steps: 12,
          },
        );
        return json({ ok: true, message: "真实内部 AI 已返回图片结果" });
      } catch (error) {
        return json(
          {
            error: {
              message:
                error instanceof Error ? error.message : "内部 AI 测试失败",
            },
          },
          502,
        );
      }
    }
    if (
      /^\/api\/admin\/accounts\/[^/]+\/credits$/.test(path) &&
      request.method === "POST"
    ) {
      const id = path.split("/")[4];
      const account = demoAccounts.find((item) => item.id === id);
      const input = (await request.json()) as { amount?: number };
      if (!account) return json({ message: "账号不存在" }, 404);
      account.user.creditBalance = Math.max(
        0,
        account.user.creditBalance + Number(input.amount || 0),
      );
      account.user.temporaryCreditAdjustment += Number(input.amount || 0);
      return json({ user: account.user });
    }
    if (
      /^\/api\/admin\/accounts\/[^/]+$/.test(path) &&
      request.method === "PATCH"
    ) {
      const account = demoAccounts.find(
        (item) => item.id === path.split("/")[4],
      );
      if (!account) return json({ message: "账号不存在" }, 404);
      Object.assign(account.user, await request.json());
      return json({ user: account.user });
    }
    if (path === "/api/admin/departments")
      return json({
        departments: [
          {
            id: "10000000-0000-4000-8000-000000000001",
            name: "设计中心",
            code: "DESIGN",
            createdAt: now(),
          },
        ],
      });
    if (path.startsWith("/api/admin/audit-logs"))
      return json({ auditLogs: [] });
    if (path === "/api/admin/history" && request.method === "GET") {
      const page = pageDemoRecords([], Object.fromEntries(url.searchParams));
      return json({ history: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore, total: 0, totalCredits: 0, totalRmbCost: 0 });
    }
    if (path === "/api/admin/history/options")
      return json({ users: [], models: [], operations: [] });
    if (["/api/admin/tasks", "/api/admin/tasks/batches"].includes(path) && request.method === "GET") {
      const page = pageDemoRecords([], Object.fromEntries(url.searchParams));
      return json({ [path.endsWith("/batches") ? "batches" : "tasks"]: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore });
    }
    if (path === "/api/admin/groups") return json({ groups: [] });
    if (path === "/api/admin/workflows") return json({ workflows: [] });
    if (
      path === "/api/admin/model-configuration/providers" &&
      request.method === "GET"
    )
      return json({ providers: demoProviders });
    if (
      path === "/api/admin/model-configuration/providers" &&
      request.method === "POST"
    ) {
      const input = (await request.json()) as Record<string, unknown>;
      const credentials = input.credentials as Record<string, unknown> | undefined;
      const apiKey = typeof credentials?.apiKey === "string" ? credentials.apiKey.trim() : "";
      const provider: Record<string, unknown> = {
        ...input,
        id: crypto.randomUUID(),
        hasCredentials: ["openai", "openai-chat", "anthropic"].includes(String(input.protocol)) ? Boolean(apiKey) : Boolean(input.credentials),
        createdAt: now(),
        updatedAt: now(),
      };
      if (apiKey) demoProviderApiKeys.set(String(provider.id), apiKey);
      delete provider.credentials;
      demoProviders.push(provider);
      return json({ provider }, 201);
    }
    if (
      /^\/api\/admin\/model-configuration\/providers\/[^/]+$/.test(path) &&
      request.method === "PATCH"
    ) {
      const provider = demoProviders.find(
        (item) => item.id === path.split("/").at(-1),
      );
      if (!provider) return json({ message: "API 服务不存在" }, 404);
      const input = (await request.json()) as Record<string, unknown>;
      const credentials = input.credentials as Record<string, unknown> | undefined;
      const apiKey = typeof credentials?.apiKey === "string" ? credentials.apiKey.trim() : "";
      if (apiKey) demoProviderApiKeys.set(String(provider.id), apiKey);
      Object.assign(
        provider,
        input,
        input.credentials ? { hasCredentials: true } : {},
        { updatedAt: now() },
      );
      const updatedCredentials = applyDemoProviderCredentials(
        { apiMartApiKey, openTokenApiKey },
        String(provider.id),
        input.credentials as Record<string, unknown> | undefined,
        { apiMartProviderId: gptImage2ProviderId, openTokenProviderId, openTokenClaudeProviderId },
      );
      apiMartApiKey = updatedCredentials.apiMartApiKey;
      openTokenApiKey = updatedCredentials.openTokenApiKey;
      if ([openTokenProviderId, openTokenClaudeProviderId].includes(String(provider.id))) {
        for (const sharedProvider of demoProviders.filter((item) => [openTokenProviderId, openTokenClaudeProviderId].includes(String(item.id)))) {
          sharedProvider.hasCredentials = Boolean(openTokenApiKey);
          sharedProvider.updatedAt = provider.updatedAt;
        }
      } else if (["openai", "openai-chat", "anthropic"].includes(String(provider.protocol))) {
        provider.hasCredentials = Boolean(demoChatProviderApiKey(String(provider.id)));
      }
      delete provider.credentials;
      return json({ provider });
    }
    if (
      path === "/api/admin/model-configuration/models" &&
      request.method === "GET"
    )
      return json({ models: demoModels.map(presentAdminModel) });
    if (
      path === "/api/admin/model-configuration/models" &&
      request.method === "POST"
    ) {
      const input = (await request.json()) as Record<string, unknown>;
      const provider = demoProviders.find(
        (item) => item.id === input.providerId,
      );
      const model = {
        ...input,
        id: crypto.randomUUID(),
        publicNumber: undefined,
        providerName: provider?.name || "未知 API",
        workflowName: null,
      };
      demoModels.push(model);
      demoProviders.push({ id: recraftProviderId, name: "Recraft", protocol: "custom", baseUrl: "https://external.api.recraft.ai/v1", enabled: true, hasCredentials: Boolean(process.env.RECRAFT_API_TOKEN?.trim()) });
for (const tool of Object.values(recraftTools)) {
  demoModels.push({ id: tool.id, providerId: recraftProviderId, providerName: "Recraft", name: tool.label, modelId: tool.endpoint, enabled: true, capabilities: tool.endpoint === "crispUpscale" ? ["edit","upscale"] : ["edit"], creditCost: 0 });
}
assignDemoPublicModelNumbers(demoModels);
      return json({ model: presentAdminModel(model) }, 201);
    }
    if (
      /^\/api\/admin\/model-configuration\/models\/[^/]+$/.test(path) &&
      request.method === "PATCH"
    ) {
      const model = demoModels.find(
        (item) => item.id === path.split("/").at(-1),
      );
      if (!model) return json({ message: "模型不存在" }, 404);
      const input = (await request.json()) as Record<string, unknown>;
      // Public identity is server-owned and must survive configuration edits.
      delete input.id;
      delete input.publicNumber;
      delete input.publicName;
      const provider = demoProviders.find(
        (item) => item.id === input.providerId,
      );
      Object.assign(
        model,
        input,
        provider ? { providerName: provider.name } : {},
      );
      demoProviders.push({ id: recraftProviderId, name: "Recraft", protocol: "custom", baseUrl: "https://external.api.recraft.ai/v1", enabled: true, hasCredentials: Boolean(process.env.RECRAFT_API_TOKEN?.trim()) });
for (const tool of Object.values(recraftTools)) {
  demoModels.push({ id: tool.id, providerId: recraftProviderId, providerName: "Recraft", name: tool.label, modelId: tool.endpoint, enabled: true, capabilities: tool.endpoint === "crispUpscale" ? ["edit","upscale"] : ["edit"], creditCost: 0 });
}
assignDemoPublicModelNumbers(demoModels);
      return json({ model: presentAdminModel(model) });
    }
    if (
      path === "/api/admin/model-configuration/prices" &&
      request.method === "GET"
    )
      return json({ prices: demoPrices });
    if (
      path === "/api/admin/model-configuration/prices" &&
      request.method === "POST"
    ) {
      const input = (await request.json()) as Record<string, unknown>;
      const version =
        Math.max(
          0,
          ...demoPrices
            .filter((price) => price.operationType === input.operationType)
            .map((price) => Number(price.version)),
        ) + 1;
      const price = {
        ...input,
        id: crypto.randomUUID(),
        version,
        status: "draft",
      };
      demoPrices.push(price);
      return json({ price }, 201);
    }
    if (
      /^\/api\/admin\/model-configuration\/prices\/[^/]+\/publish$/.test(
        path,
      ) &&
      request.method === "POST"
    ) {
      const id = path.split("/")[5];
      const target = demoPrices.find((price) => price.id === id);
      if (!target) return json({ message: "价格不存在" }, 404);
      demoPrices.forEach((price) => {
        if (
          price.operationType === target.operationType &&
          price.status === "published"
        )
          price.status = "retired";
      });
      target.status = "published";
      target.publishedAt = now();
      return empty();
    }
    if (
      /^\/api\/admin\/model-configuration\/prices\/[^/]+\/test$/.test(path) &&
      request.method === "POST"
    )
      return empty();
    if (
      path === "/api/admin/model-configuration/tool-configurations" &&
      request.method === "GET"
    )
      return json({
        tools: toolDefinitions.map((definition) => {
          const binding = applyDefaultChatModel(demoToolConfigurations).find(
            (item) => item.toolKey === definition.toolKey,
          );
          const model = demoModels.find(
            (item) => item.id === binding?.modelConfigId,
          );
          const provider = demoProviders.find(
            (item) => item.id === model?.providerId,
          );
          const price = demoPrices.find(
            (item) =>
              item.operationType === definition.operationType &&
              item.status === "published",
          );
          return {
            ...definition,
            ...binding,
            modelName: model?.name,
            modelId: model?.modelId,
            modelCreditCost: model?.creditCost,
            modelRmbCost: model?.rmbCost,
            modelEnabled: model?.enabled,
            providerId: provider?.id,
            providerName: provider?.name,
            protocol: provider?.protocol,
            baseUrl: provider?.baseUrl,
            providerEnabled: provider?.enabled,
            hasCredentials: provider?.hasCredentials,
            workflowConfigId: null,
            workflowName: null,
            workflowEnabled: null,
            price: price
              ? {
                  operationType: price.operationType,
                  credits: price.credits,
                  rmbCost: price.rmbCost,
                  version: price.version,
                }
              : null,
          };
        }),
      });
    if (
      /^\/api\/admin\/model-configuration\/tool-configurations\/[^/]+$/.test(
        path,
      ) &&
      request.method === "PUT"
    ) {
      const selectedTool = path.split("/").at(-1)!;
      const input = (await request.json()) as {
        modelConfigId: string | null;
        enabled: boolean;
        creditCostOverride: number | null;
        rmbCostOverride: number | null;
        allowRawPrompt?: boolean;
      };
      if (input.allowRawPrompt !== undefined && typeof input.allowRawPrompt !== "boolean") return json({ error: "INVALID_SETTINGS", message: "原文直发开关必须为布尔值" }, 400);
      const allowRawPrompt = selectedTool === "video" && input.allowRawPrompt === true;
      if (selectedTool === "video") demoState.saveVideoRawPromptAllowance(allowRawPrompt);
      input.allowRawPrompt = allowRawPrompt;
      if (selectedTool === "canvas-chat") input.modelConfigId = null;
      const existing = demoToolConfigurations.find(
        (item) => item.toolKey === selectedTool,
      );
      if (existing) Object.assign(existing, input, { configurationVersion: existing.configurationVersion + 1 });
      else
        demoToolConfigurations.push({
          toolKey:
            selectedTool as (typeof demoToolConfigurations)[number]["toolKey"],
          ...input, allowRawPrompt,
          configurationVersion: 1,
        });
      return json({
        tool: { ...applyDefaultChatModel(demoToolConfigurations).find(item => item.toolKey === selectedTool), updatedAt: now() },
      });
    }
    if (path === "/api/admin/projects" && request.method === "GET") {
      const assets = [...demoAssets.values()].filter((asset) => canManageDemoOwner(user, asset.ownerUserId) && demoAssetByteLength(asset));
      const tasks = [...demoTasks.values()].filter((task) => canManageDemoOwner(user, task.ownerUserId));
      const identities = new Map([...assets, ...tasks].filter((item) => item.projectId).map((item) => [`${item.ownerUserId}:${item.projectId}`, item]));
      return json({ projects: [...identities.values()].map((item) => {
        const owner = demoOwner(item.ownerUserId);
        const projectAssets = assets.filter((asset) => asset.projectId === item.projectId && asset.ownerUserId === item.ownerUserId);
        const projectTasks = tasks.filter((task) => task.projectId === item.projectId && task.ownerUserId === item.ownerUserId);
        return { id: `${item.ownerUserId}:${item.projectId}`, externalId: item.projectId, name: item.projectId,
          ownerName: owner?.displayName || item.ownerUserId, departmentName: owner?.departmentName || null, status: "active",
          taskCount: projectTasks.length, assetCount: projectAssets.length, credits: projectTasks.reduce((sum, task) => sum + (task.status === "success" ? task.credits : 0), 0),
          updatedAt: [...projectAssets, ...projectTasks].map((record) => record.createdAt).sort().at(-1) };
      }) });
    }
    if (path === "/api/admin/modules" && request.method === "PATCH") {
      const input = (await request.json()) as {
        moduleKey: string;
        enabled: boolean;
      };
      return json({ module: { ...input, updatedAt: now() } });
    }
    return json(
      { error: "NOT_FOUND", message: "本地演示接口暂未提供此数据" },
      404,
    );
    });
  },
});

console.log(`Local demo API listening on http://${demoHost}:${demoPort}`);

async function runDemoRecraft(task: DemoTask, user: (typeof demoAccounts)[number]["user"], action: RecraftAction, source: DemoAsset) {
  try {
    const image = await runRecraftImage(action, source, async () => { updateDemoTask(task, { submissionStartedAt: now(), updatedAt: now() }); });
    await completeDemoImageTask(task, user.id, image);
  } catch (error) {
    const uncertain = Boolean(task.submissionStartedAt) && !(error instanceof ProviderSubmissionRejected);
    finishDemoTaskFailure(task, error, { status: uncertain ? "paused" : "failed", failureReason: error instanceof Error ? error.message : "Recraft 图片处理失败" }, user);
  }
}

async function runApiMartImageTaskForDemo(
  task: DemoTask,
  user: (typeof demoAccounts)[number]["user"],
  modelId: string,
  prompt: string,
  parameters: Record<string, unknown>,
  sources: DemoAsset[],
  providerId = gptImage2ProviderId,
  preparedInput?: ImageEditInput<DemoAsset>,
) {
  const isMarkImage = providerId === MARK_IMAGE_PROVIDER_ID;
  let phase: ImageTaskFailurePhase = "preflight";
  try {
    sources = sources.map(materializeDemoAsset);
    const editInput = isMarkImage ? preparedInput || await prepareImageEditInput(sources, parameters, { protocol: "apimart", modelId, operationType: task.operationType }) : undefined;
    const providerPrompt = task.upstreamTaskId || task.submissionStartedAt ? prompt
      : await imageAgentProviderPrompt({ prompt, parameters, operationType: task.operationType }, async profile => (await demoPromptCompiler.store.active(profile)).version.systemPrompt);
    phase = "submission";
    if (!isMarkImage) updateDemoTask(task, { submissionStartedAt: now(), updatedAt: now() });
    const resultUrl = await callApiMartImage(modelId, providerPrompt, parameters, sources, providerId, editInput, isMarkImage ? task : undefined);
    phase = "result_store";
    if (isMarkImage) updateDemoTask(task, { stage: "saving", updatedAt: now() });
    await completeDemoImageTask(task, user.id, resultUrl, editInput);
  } catch (error) {
    if (isMarkImage) {
      const providerRejected = error instanceof ApiMartImageProviderFailure || error instanceof ProviderSubmissionRejected;
      const paused = Boolean(task.submissionStartedAt || task.upstreamTaskId) && !providerRejected;
      if (phase === "submission") phase = task.stage === "downloading" ? "download"
        : task.upstreamTaskId ? "polling" : task.submissionStartedAt ? "submission" : "preflight";
      const promptFailure = !paused && phase === "preflight" && error instanceof PromptOptimizationError ? error : undefined;
      finishDemoTaskFailure(task, error, {
        status: paused ? "paused" : "failed", stage: "failed",
        errorCode: promptFailure?.code ?? (paused ? "MARK_IMAGE_STATUS_UNCERTAIN" : "MARK_IMAGE_FAILED"),
        lastFailure: promptFailure ? { phase, code: promptFailure.code } : imageTaskFailureDetail(error, phase),
        failureReason: paused
          ? imageTaskPauseReason(phase)
          : promptFailure ? promptFailure.message : providerRejected
            ? "Mark 图片服务明确返回任务失败；本次积分已退还。"
            : "Mark 图片参数、参考图或上传准备失败；尚未提交生成，请检查输入与服务端配置。",
      }, user);
      return;
    }
    finishDemoTaskFailure(task, error, { status: "failed", failureReason: isProviderNetworkError(error)
      ? "无法与图像服务建立安全连接。请检查服务器外网、TLS 证书策略或稍后重试；本次积分已自动退还。"
      : parameters.imageAgentProfile && !(error instanceof PromptOptimizationError) ? "图片助手任务未完成，服务端已隐藏上游内部详情。"
      : error instanceof Error ? error.message : "APIMart 图片任务失败" }, user);
  }
}

function pause88ApiImageWithReceipt(
  task: DemoTask,
  user: (typeof demoAccounts)[number]["user"],
  error: unknown,
  phase: "download" | "result_store",
) {
  finishDemoTaskFailure(task, error, {
    status: "paused", stage: "failed", errorCode: "IMAGE_RESULT_RECOVERY_PENDING",
    lastFailure: imageTaskFailureDetail(error, phase), failureReason: imageTaskPauseReason(phase),
  }, user);
}

async function saveRecovered88ApiImage(
  task: DemoTask,
  user: (typeof demoAccounts)[number]["user"],
  modelId: string,
  url: string,
) {
  let phase: "download" | "result_store" = "download";
  try {
    const image = await download88ApiImageResult(url);
    phase = "result_store";
    const sources = (task.sourceUrls || []).map(sourceUrl => {
      const assetId = sourceUrl.match(/^\/api\/assets\/([0-9a-f-]+)\/content$/i)?.[1];
      const asset = assetId ? demoAssets.get(assetId) : undefined;
      if (!asset || asset.ownerUserId !== user.id || !demoAssetByteLength(asset))
        throw new Error("原任务参考图不可用");
      return asset;
    });
    const editInput = await prepareImageEditInput(sources, task.parameters || {}, { protocol: "openai", modelId, operationType: task.operationType });
    await completeDemoImageTask(task, user.id, image, editInput);
  } catch (error) {
    pause88ApiImageWithReceipt(task, user, error, phase);
  }
}

async function runOpenTokenImageTaskForDemo(
  task: DemoTask,
  user: (typeof demoAccounts)[number]["user"],
  modelId: OpenTokenImageModel,
  prompt: string,
  parameters: Record<string, unknown>,
  sources: DemoAsset[],
  preparedInput?: ImageEditInput<DemoAsset>,
) {
  const timing = createGenerationTiming({ taskId: task.id, requestId: task.requestId, modelConfigId: task.modelConfigId, runtime: "demo" });
  const backup = backupImageModels.find(model => model.id === task.modelConfigId && model.modelId === modelId);
  const baseUrl = backup ? backupImageBaseUrl : openTokenBaseUrl;
  const apiKey = backup ? demoBackupImageKey : openTokenApiKey;
  try {
    const editInput = preparedInput || await timing.measure("prepare", () => prepareImageEditInput(sources, parameters, { protocol: "openai", modelId, operationType: task.operationType }));
    const providerPrompt = await imageAgentProviderPrompt({ prompt, parameters, operationType: task.operationType }, async profile => (await demoPromptCompiler.store.active(profile)).version.systemPrompt);
    updateDemoTask(task, { submissionStartedAt: now(), updatedAt: now() });
    const resultUrl = await runOpenTokenImage({
      baseUrl,
      apiKey,
      modelId,
      prompt: providerPrompt,
      ...(modelId.startsWith("gemini-") && is88ApiImageGateway(baseUrl)
        ? {
            size: typeof parameters.size === "string" ? parameters.size : undefined,
            resolution: typeof parameters.resolution === "string" ? parameters.resolution : undefined,
          }
        : openAiImageParameters(parameters, modelId)),
      references: editInput.references.map((source) => ({ filename: source.filename, mimeType: source.mimeType, bytes: source.bytes })),
      ...(editInput.mask ? { mask: { filename: editInput.mask.filename, mimeType: editInput.mask.mimeType, bytes: editInput.mask.bytes } } : {}),
    }, timing, (url, requestId) => {
      updateDemoTask(task, { upstreamResultUrl: url, upstreamTaskId: requestId, stage: "downloading", updatedAt: now() });
    });
    if (task.upstreamResultUrl) updateDemoTask(task, { stage: "saving", updatedAt: now() });
    await timing.measure("result_store", () => completeDemoImageTask(task, user.id, resultUrl, editInput));
  } catch (error) {
    if (task.upstreamResultUrl) {
      pause88ApiImageWithReceipt(task, user, error, task.stage === "saving" ? "result_store" : "download");
    } else if (is88ApiImageReceiptUncertain(error) && is88ApiImageGateway(baseUrl)) {
      finishDemoTaskFailure(task, error, {
        status: "paused", stage: "failed", errorCode: "IMAGE_SUBMISSION_UNCERTAIN",
        lastFailure: imageTaskFailureDetail(readProviderSubmissionDiagnostics(error) || error, "submission"),
        failureReason: "88API 原任务结果待核查，请按提交时间核对供应商使用日志，避免重复生成和扣费。",
      }, user);
    } else {
      finishDemoTaskFailure(task, error, { status: "failed", failureReason: parameters.imageAgentProfile && !(error instanceof PromptOptimizationError)
        ? "图片助手任务未完成，服务端已隐藏上游内部详情。" : error instanceof Error ? error.message : "OpenToken image task failed" }, user);
    }
  } finally {
    timing.finish(task.status === "success" ? "success" : task.status === "paused" ? "paused" : "failed");
  }
}

async function callApiMartImage(
  modelId: string,
  prompt: string,
  parameters: Record<string, unknown>,
  sources: DemoAsset[],
  providerId = gptImage2ProviderId,
  preparedInput?: ImageEditInput<DemoAsset>,
  task?: DemoTask,
) {
  const isMarkImage = providerId === MARK_IMAGE_PROVIDER_ID;
  const references = isMarkImage && preparedInput ? preparedInput.references : sources;
  const toDataUrl = (source: DemoAsset) => `data:${source.mimeType};base64,${Buffer.from(source.bytes).toString("base64")}`;
  const urls = isMarkImage && task?.upstreamTaskId && task.upstreamResultUrl ? [task.upstreamResultUrl] : await runApiMartImageTask({
    baseUrl: isMarkImage ? markImageProvider.baseUrl : apiMartBaseUrl,
    apiKey: isMarkImage ? markImageProvider.apiKey : apiMartApiKey,
    modelId,
    prompt,
    parameters,
    ...(modelId === "seedream-5-5" ? { sourceImages: references.map(source => ({ mimeType: source.mimeType, bytes: source.bytes })) } : { sourceDataUrls: references.map(toDataUrl) }),
    ...(isMarkImage && preparedInput?.mask ? { maskDataUrl: toDataUrl(preparedInput.mask) } : {}),
    ...(isMarkImage && preparedInput?.markup ? { markupImage: preparedInput.markup } : {}),
    ...(isMarkImage && task ? {
      submissionKey: task.id,
      upstreamTaskId: task.upstreamTaskId,
      submissionStarted: Boolean(task.submissionStartedAt),
      beforeSubmit: () => { updateDemoTask(task, { submissionStartedAt: now(), stage: "submitted", updatedAt: now() }); },
      onSubmitted: (upstreamTaskId: string) => {
        try { updateDemoTask(task, { upstreamTaskId, stage: "polling", updatedAt: now() }); }
        catch (error) { task.upstreamTaskId = upstreamTaskId; throw error; }
      },
    } : {}),
  });
  if (modelId === "seedream-5-5" && urls.length !== 1) throw Object.assign(new Error("豆包返回数量与单图任务不符，已保留原任务，不会重复生成"), { code: "PROVIDER_OUTPUT_COUNT_INVALID" });
  const first = urls[0];
  if (!first) throw new Error("APIMart 图片任务完成但没有结果图片");
  if (isMarkImage && !isPublicHttpUrl(first)) throw Object.assign(new Error("原图片结果地址无效，不能恢复下载"), { code: "PROVIDER_RESULT_URL_INVALID" });
  if (isMarkImage && task) updateDemoTask(task, { upstreamResultUrl: first, stage: "downloading", updatedAt: now() });
  // Polling or download failure must never restart a paid generation.
  return downloadApiMartImage(first);
}

async function downloadApiMartImage(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw Object.assign(new Error(`APIMart 图片下载失败：${response.status}`), { code: "RESULT_DOWNLOAD_HTTP_ERROR", httpStatus: response.status });
  const mimeType = response.headers.get("content-type")?.split(";")[0] || "image/png";
  return `data:${mimeType};base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`;
}

async function runVideoTask(
  task: DemoTask,
  user: (typeof demoAccounts)[number]["user"],
  model: SupportedVideoModelId,
  prompt: string,
  parameters: VideoProviderParameters,
  sources: DemoAsset[],
) {
  try {
    updateDemoTask(task, { stage: "polling", updatedAt: now() });
    const provider = resolveDemoVideoProvider(task.modelConfigId, model);
    if (!provider) throw new Error("The selected video provider is unavailable; generation was not submitted");
    const outputUrl = await callVideoProvider(model, prompt, parameters, sources, provider, (upstreamTaskId) => {
      // Retain the returned ID in memory even if the following durable write fails.
      try { updateDemoTask(task, { upstreamTaskId, updatedAt: now() }); }
      catch (error) { task.upstreamTaskId = upstreamTaskId; throw error; }
    }, () => { updateDemoTask(task, { submissionStartedAt: now(), updatedAt: now() }); });
    updateDemoTask(task, { stage: "downloading", updatedAt: now() });
    const asset = await downloadDemoVideoResult(task, outputUrl);
    updateDemoTask(task, { resultUrls: [`/api/assets/${asset.id}/content`], status: "success", stage: "succeeded", updatedAt: now() }, [asset]);
  } catch (error) {
    const paused = Boolean(task.submissionStartedAt) && !(error instanceof DemoVideoTerminalError);
    finishDemoTaskFailure(task, error, { status: paused ? "paused" : "failed", stage: "failed",
      errorCode: classifyVideoTaskError(error), failureReason: error instanceof Error ? error.message : "Video task failed" }, user);
  }
}

async function recoverVideoTask(
  task: DemoTask,
  model: SupportedVideoModelId,
  upstreamTaskId: string,
) {
  try {
    const provider = resolveDemoVideoProvider(task.modelConfigId, model);
    if (!provider) throw new Error("The original video provider is unavailable; the existing task remains paused and will not be resubmitted");
    const outputUrl = await pollVideoProviderTask(model, upstreamTaskId, provider);
    updateDemoTask(task, { stage: "downloading", updatedAt: now() });
    const asset = await downloadDemoVideoResult(task, outputUrl);
    updateDemoTask(task, { resultUrls: [`/api/assets/${asset.id}/content`], status: "success", stage: "succeeded", updatedAt: now() }, [asset]);
  } catch (error) {
    const owner = demoOwner(task.ownerUserId);
    finishDemoTaskFailure(task, error, { status: error instanceof DemoVideoTerminalError ? "failed" : "paused",
      stage: "failed", errorCode: classifyVideoTaskError(error),
      failureReason: error instanceof Error ? error.message : "Video task status query failed" }, owner);
  }
}

function resolveOwnedVideoSources(sourceUrls: string[], user: { id: string }): DemoAsset[] | Response {
  try { return resolveOwnedDemoVideoSources(sourceUrls, user.id, demoAssets).map(materializeDemoAsset); }
  catch (error) { return json({ error: "INVALID_SOURCE", message: error instanceof Error ? error.message : "参考素材不可用" }, 400); }
}

function classifyVideoTaskError(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/balance|credit|quota/i.test(message)) return "INSUFFICIENT_CREDITS";
  if (/401|403|permission|unauthori[sz]ed/i.test(message)) return "PROVIDER_AUTHORIZATION";
  if (/status check|timeout|network|fetch/i.test(message)) return "RECOVERABLE_PROVIDER_STATUS";
  return "PROVIDER_FAILURE";
}

type DemoVideoProvider = { baseUrl: string; apiKey: string };

function resolveDemoVideoProvider(modelConfigId: string | undefined, expectedModel: SupportedVideoModelId): DemoVideoProvider | null {
  // Legacy persisted video jobs predate modelConfigId; their fixed legacy UUID is unambiguous.
  const selectedId = modelConfigId || videoModelConfigIds[expectedModel];
  const model = demoModels.find(item => item.id === selectedId && item.modelId === expectedModel && item.enabled === true);
  const provider = model && demoProviders.find(item => item.id === model.providerId && item.enabled === true && item.protocol === "apimart");
  if (!model || !(model.capabilities as string[]).includes("video") || !provider || !provider.hasCredentials) return null;
  const apiKey = demoChatProviderApiKey(String(provider.id));
  const baseUrl = String(provider.baseUrl || "").replace(/\/+$/, "");
  return apiKey && baseUrl ? { apiKey, baseUrl } : null;
}

async function callVideoProvider(
  model: SupportedVideoModelId,
  prompt: string,
  parameters: VideoProviderParameters,
  sources: DemoAsset[],
  provider: DemoVideoProvider,
  onSubmitted?: (upstreamTaskId: string) => void,
  onSubmissionStarting?: () => void,
) {
  const resolved = await createProviderVideoSources(model, sources, parameters);
  try {
  const uploadedSources = await prepareVideoProviderSources({ model, prompt, parameters, sources: resolved.sources, ...provider });
  const { body } = buildVideoProviderRequest(model, prompt, parameters, uploadedSources);
  onSubmissionStarting?.();
  const submitted = await fetch(`${provider.baseUrl}/videos/generations`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${provider.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  if (!submitted.ok)
    throw new (submitted.status < 500 ? DemoVideoTerminalError : Error)(
      `${model} submission failed: ${submitted.status}${await providerErrorDetail(submitted)}`,
    );
  const created = (await submitted.json()) as {
    data?: Array<{ task_id?: string }>;
  };
  const taskId = created.data?.[0]?.task_id;
  if (!taskId) throw new Error(`${model} did not return a task ID`);
  onSubmitted?.(taskId);
  return await pollVideoProviderTask(model, taskId, provider);
  } finally {
    revokeProviderVideoSources(resolved.accessTokens);
  }
}

class DemoVideoTerminalError extends Error {}

async function downloadDemoVideoResult(task: DemoTask, url: string): Promise<DemoAsset> {
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`视频下载失败（${response.status}），可恢复查询原任务`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.byteLength) throw new Error("视频结果为空，可恢复查询原任务");
  const id = crypto.randomUUID();
  const mimeType = await videoResultMimeType(bytes.subarray(0, 8192), response.headers.get("content-type"));
  return { id, ownerUserId: task.ownerUserId, filename: `video-${task.id}.${videoFileExtension(mimeType)}`, mimeType, bytes, createdAt: now(), projectId: task.projectId, taskId: task.id, upstreamUrl: isPublicHttpsUrl(url) ? url : undefined };
}

async function pollVideoProviderTask(model: SupportedVideoModelId, taskId: string, provider: DemoVideoProvider) {
  const deadline = model === "kling-v4-flash" ? Infinity : Date.now() + 20 * 60_000;
  while (Date.now() < deadline) {
    await Bun.sleep(2_000);
    const url = `${provider.baseUrl}${videoTaskStatusPath(taskId)}`;
    const headers = { authorization: `Bearer ${provider.apiKey}` };
    const statusResponse = model === "kling-v4-flash"
      ? await queryProviderTaskStatus(url, headers).catch(() => { throw new Error(`${model} status check failed: 无法连接上游，可恢复查询原任务`); })
      : await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
    if (!statusResponse.ok)
      throw new Error(
        `${model} status check failed: ${statusResponse.status}`,
      );
    const status = (await statusResponse.json()) as {
      data?: {
        status?: string;
        result?: { videos?: unknown[] };
        error?: { message?: string };
      };
    };
    if (["failed", "cancelled"].includes(status.data?.status || ""))
      throw new DemoVideoTerminalError(status.data?.error?.message || `${model} generation failed`);
    if (status.data?.status !== "completed") continue;
    const outputUrl = extractHappyHorseVideoUrl(status.data?.result?.videos);
    if (!outputUrl) throw new Error(`${model} completed without an output video`);
    return outputUrl;
  }
  throw new Error(`${model} generation timed out`);
}

function extractHappyHorseVideoUrl(items: unknown[] | undefined) {
  for (const item of items || []) {
    if (typeof item === "string" && /^https?:\/\//.test(item)) return item;
    if (item && typeof item === "object") {
      const value = item as { url?: string | string[]; video_url?: string; output_url?: string };
      if (typeof value.url === "string") return value.url;
      if (Array.isArray(value.url) && typeof value.url[0] === "string") return value.url[0];
      if (typeof value.video_url === "string") return value.video_url;
      if (typeof value.output_url === "string") return value.output_url;
    }
  }
  return "";
}

async function providerErrorDetail(response: Response) {
  const text = (await response.text()).trim();
  if (!text) return "";
  try {
    const payload = JSON.parse(text) as {
      message?: unknown;
      error?: { message?: unknown } | unknown;
      detail?: unknown;
      code?: unknown;
    };
    const message =
      typeof payload.message === "string"
        ? payload.message
        : payload.error && typeof payload.error === "object" &&
            typeof (payload.error as { message?: unknown }).message === "string"
          ? (payload.error as { message: string }).message
          : typeof payload.detail === "string"
            ? payload.detail
            : "";
    const code = typeof payload.code === "string" || typeof payload.code === "number" ? ` (${payload.code})` : "";
    return message ? `${code}: ${message}` : code;
  } catch {
    return `: ${text.slice(0, 500)}`;
  }
}

async function callGptImage2(
  prompt: string,
  parameters: Record<string, unknown>,
  sources: DemoAsset[],
) {
  return callGptImage2WithBun(prompt, parameters, sources);
}

async function callGptImage2WithBun(
  prompt: string,
  parameters: Record<string, unknown>,
  sources: DemoAsset[],
) {
  const size = normalizeGptImageSize(parameters.size);
  const resolution = normalizeGptImageResolution(parameters.resolution);
  const submitted = await fetchProviderSubmission(`${apiMartBaseUrl}/images/generations`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiMartApiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-image-2",
      prompt,
      n: 1,
      size,
      resolution,
      ...(sources.length
        ? {
            image_urls: sources.map(
              (source) =>
                `data:${source.mimeType};base64,${Buffer.from(source.bytes).toString("base64")}`,
            ),
          }
        : {}),
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!submitted.ok)
    throw new Error(`GPT-Image-2 submission failed: ${submitted.status}`);
  const created = (await submitted.json()) as {
    data?: Array<{ task_id?: string }>;
  };
  const taskId = created.data?.[0]?.task_id;
  if (!taskId) throw new Error("GPT-Image-2 did not return a task ID");
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    await Bun.sleep(2_000);
    const statusResponse = await fetch(
      `${apiMartBaseUrl}/tasks/${encodeURIComponent(taskId)}?language=zh`,
      {
        headers: { authorization: `Bearer ${apiMartApiKey}` },
        signal: AbortSignal.timeout(60_000),
      },
    );
    if (!statusResponse.ok)
      throw new Error(
        `GPT-Image-2 status check failed: ${statusResponse.status}`,
      );
    const status = (await statusResponse.json()) as {
      data?: {
        status?: string;
        result?: { images?: Array<{ url?: string[] }> };
        error?: { message?: string };
      };
    };
    if (status.data?.status === "failed")
      throw new Error(
        status.data.error?.message || "GPT-Image-2 generation failed",
      );
    if (status.data?.status !== "completed") continue;
    const outputUrl = status.data.result?.images?.[0]?.url?.[0];
    if (!outputUrl)
      throw new Error("GPT-Image-2 completed without an output image");
    const image = await fetch(outputUrl, {
      signal: AbortSignal.timeout(120_000),
    });
    if (!image.ok)
      throw new Error(`GPT-Image-2 image download failed: ${image.status}`);
    const mimeType =
      image.headers.get("content-type")?.split(";")[0] || "image/png";
    return `data:${mimeType};base64,${Buffer.from(await image.arrayBuffer()).toString("base64")}`;
  }
  throw new Error("GPT-Image-2 generation timed out");
}

function isLocalCertificateError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /unknown certificate|certificate verification|certificate verify|unable to verify|socket connection was closed unexpectedly|secure TLS connection|TLS handshake/i.test(message);
}

function isProviderNetworkError(error: unknown) {
  // Classification only: never copy the private transport cause into task/UI text.
  if (error instanceof ApiMartImageQueryRetryable) error = error.cause;
  const message = error instanceof Error ? error.message : String(error);
  return isLocalCertificateError(error) || /ECONNRESET|secure TLS connection|fetch failed|TLS handshake/i.test(message);
}


function normalizeGptImageSize(value: unknown) {
  const size = String(value || "1:1").toLowerCase();
  if (size.includes("16:9") || /^(1824x1024|2048x1152|3840x2160)$/.test(size))
    return "16:9";
  if (size.includes("9:16") || /^(1024x1824|1152x2048|2160x3840)$/.test(size))
    return "9:16";
  if (size.includes("3:2") || size === "1536x1024") return "3:2";
  if (size.includes("2:3") || size === "1024x1536") return "2:3";
  if (size.includes("4:3") || size === "1360x1024") return "4:3";
  if (size.includes("3:4") || size === "1024x1360") return "3:4";
  return "1:1";
}

function normalizeGptImageResolution(value: unknown) {
  const resolution = String(value || "1k").toLowerCase();
  return resolution === "2k" || resolution === "4k" ? resolution : "1k";
}

function readSeamlessParameters(value?: Record<string, unknown>) {
  const readInteger = (key: "cutWidth" | "redrawWidth" | "blurAmount") =>
    Number(value?.[key]);
  const cutWidth = readInteger("cutWidth");
  const redrawWidth = readInteger("redrawWidth");
  const blurAmount = readInteger("blurAmount");
  const redrawStrength = Number(value?.redrawStrength);
  const steps = Number(value?.steps);
  const validInteger = (item: number, max = 2_000) =>
    Number.isInteger(item) && item >= 1 && item <= max;
  if (
    !validInteger(cutWidth) ||
    !validInteger(redrawWidth) ||
    !validInteger(blurAmount) ||
    !Number.isFinite(redrawStrength) ||
    redrawStrength < 0 ||
    redrawStrength > 1 ||
    !validInteger(steps, 100)
  )
    return null;
  return { cutWidth, redrawWidth, blurAmount, redrawStrength, steps };
}

function internalAiStatus() {
  const preview = internalAiConfig.appKey
    ? `${internalAiConfig.appKey.slice(0, 4)}...${internalAiConfig.appKey.slice(-4)}`
    : "";
  return {
    seamlessUrl: internalAiConfig.seamlessUrl,
    hasAppKey: Boolean(internalAiConfig.appKey),
    appKeyPreview: preview,
    updatedAt: internalAiConfig.updatedAt,
    protocol: "app-key-json" as const,
  };
}

async function runInternalAiSeamlessTask(
  task: DemoTask,
  user: DemoTask extends never ? never : (typeof demoAccounts)[number]["user"],
  source: DemoAsset,
  parameters: NonNullable<ReturnType<typeof readSeamlessParameters>>,
) {
  try {
    updateDemoTask(task, { submissionStartedAt: now(), updatedAt: now() });
    await completeDemoImageTask(task, user.id, await callInternalAiSeamless(task, source, parameters));
  } catch (error) {
    finishDemoTaskFailure(task, error, { status: "failed", failureReason: error instanceof Error ? error.message : "内部 AI 无缝拼接失败" }, user);
  }
}

async function callInternalAiSeamless(
  task: Pick<DemoTask, "id">,
  source: Pick<DemoAsset, "bytes">,
  parameters: NonNullable<ReturnType<typeof readSeamlessParameters>>,
) {
  if (!internalAiConfig.seamlessUrl || !internalAiConfig.appKey)
    throw new Error("管理员尚未在服务端配置内部 AI App Key");
  const response = await fetch(internalAiConfig.seamlessUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model_code: "sflxjj",
      task_id: task.id,
      app_key: internalAiConfig.appKey,
      input_image: Buffer.from(source.bytes).toString("base64"),
      ...parameters,
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) throw new Error(`内部 AI 返回 ${response.status}`);
  const payload = (await response.json()) as {
    data?: { data?: { list?: unknown[] } };
  };
  const output = payload.data?.data?.list?.[0];
  if (typeof output !== "string" || !output.trim())
    throw new Error("内部 AI 未返回图片结果");
  if (/^https?:\/\//i.test(output)) return downloadApiMartImage(output);
  if (output.startsWith("data:image/")) return output;
  const bytes = Buffer.from(output.replace(/^data:[^,]+,/, ""), "base64");
  const mimeType = bytes
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? "image/png"
    : "image/jpeg";
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

const tinyTestImage = {
  bytes: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL0VQAAAABJRU5ErkJggg==",
    "base64",
  ),
};
