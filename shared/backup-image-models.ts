export const backupImageProviderId = "9567f5da-bb4d-4e4b-b680-c7184d00a088";
export const backupImageBaseUrl = "https://api.88api.net/v1";
export const backupImageModels = [
  { id: "9567f5da-bb4d-4e4b-b680-c7184d00b261", modelId: "gpt-image-2.6-flare", name: "备用模型：2.6 Flare" },
  { id: "9567f5da-bb4d-4e4b-b680-c7184d00b262", modelId: "gpt-image-2.6-sunburst", name: "备用模型：2.6 Sunburst" },
  { id: "9567f5da-bb4d-4e4b-b680-c7184d00b251", modelId: "gpt-image-2.5-flare", name: "备用模型：2.5 Flare" },
  { id: "9567f5da-bb4d-4e4b-b680-c7184d00b252", modelId: "gpt-image-2.5-sunburst", name: "备用模型：2.5 Sunburst" },
] as const;

export function backupImageModel(providerId: unknown, modelId: unknown) {
  return providerId === backupImageProviderId ? backupImageModels.find(model => model.modelId === modelId) : undefined;
}
