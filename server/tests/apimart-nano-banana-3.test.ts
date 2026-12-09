import { expect, test } from "bun:test";
import { NANO_BANANA_3_MODEL, NANO_BANANA_PRO_MODEL } from "../../shared/nano-banana-image-options";
import { MARK_IMAGE_PROVIDER_ID } from "../../shared/mark-image-models";
import { acceptsInlineEditReferences, buildApiMartImageRequest, stepApiMartImageTask } from "../src/apimart-image";
import { presentPublicModel } from "../src/model-presentation";

const input = { modelId: NANO_BANANA_3_MODEL, prompt: "保留围巾纹理", parameters: {} };
const reference = { mimeType: "image/png", bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XvVEAAAAASUVORK5CYII=", "base64") };
const endpoint = "https://api.apib.ai/v1";

test("exposes the model options without exposing its provider identity", () => {
  const model = presentPublicModel({ id: "model-id", name: "Nano Banana 3", providerId: MARK_IMAGE_PROVIDER_ID,
    modelId: NANO_BANANA_3_MODEL, protocol: "apimart", capabilities: ["generate", "edit", "batch"] }, "designer");
  expect(model).toMatchObject({ modelId: "model-id", imageParameterProfile: "resolution-8k", imageSupportsMask: false, referenceMaxBytes: 20 * 1024 * 1024 });
});

test("validates Nano Banana 3 parameters before any submission", () => {
  expect(buildApiMartImageRequest(input).payload).toEqual({ model: input.modelId, prompt: input.prompt,
    size: "auto", resolution: "1K", thinking_level: "medium", background: "auto", n: 1 });
  expect(buildApiMartImageRequest({ ...input, parameters: { size: "8x1", resolution: "8K", background: "transparent", thinking_level: "high" } }).payload)
    .toMatchObject({ size: "8:1", resolution: "8K", background: "transparent", thinking_level: "high" });
  for (const parameters of [{ size: "1024x1024" }, { resolution: "0.5K" }, { resolution: "8K", n: 2 }, { thinking_level: "low" }, { nsfw_check: "false" }]) {
    expect(() => buildApiMartImageRequest({ ...input, parameters })).toThrow();
  }
  expect(() => buildApiMartImageRequest({ ...input, sourceImages: Array(15).fill(reference) })).toThrow("14");
  expect(acceptsInlineEditReferences(input.modelId, endpoint, [reference])).toBe(true);
  expect(acceptsInlineEditReferences(input.modelId, "https://api.apimart.ai/v1", [reference])).toBe(true);
  expect(acceptsInlineEditReferences(input.modelId, "https://example.com/v1", [reference])).toBe(false);
});

test("sends owned references in the paid POST and polls the saved ID without re-submitting", async () => {
  const requests: string[] = [];
  const runtime = { fetch: async (url: string, options?: RequestInit) => {
    requests.push(url);
    if (options?.method === "POST") {
      expect(JSON.parse(String(options.body))).toMatchObject({ image_urls: ["data:image/png;base64," + reference.bytes.toString("base64")] });
      return Response.json({ code: 200, data: [{ status: "submitted", task_id: "nano-3-task" }] });
    }
    return Response.json({ code: 200, data: { id: "nano-3-task", status: "completed", result: { images: [{ url: ["https://example.com/image.png"] }] } } });
  } };
  const request = { ...input, baseUrl: endpoint, apiKey: "fixture", inlineOwnedReferences: true, sourceImages: [reference] };
  let saved = "";
  const submitted = await stepApiMartImageTask({ ...request, onSubmitted: (id) => { saved = id; } }, runtime);
  expect(submitted).toMatchObject({ status: "pending", nextPollMs: 4_000 });
  expect(saved).toBe("nano-3-task");
  expect(await stepApiMartImageTask({ ...request, upstreamTaskId: saved, submissionStarted: true }, runtime))
    .toMatchObject({ status: "completed", urls: ["https://example.com/image.png"] });
  expect(requests).toEqual([endpoint + "/images/generations", endpoint + "/tasks/nano-3-task?language=zh"]);
});

test("an explicit variants request sends several outputs in one provider task and rejects 8K", () => {
  const parameters = { nanoBananaAction: "variants", nanoBananaCount: 4, resolution: "2K" };
  expect(buildApiMartImageRequest({ ...input, parameters }).payload).toMatchObject({ n: 4, resolution: "2K" });
  expect(() => buildApiMartImageRequest({ ...input, parameters: { ...parameters, resolution: "8K" } })).toThrow("多版出图");
  expect(buildApiMartImageRequest({ ...input, parameters: { nanoBananaAction: "parts", resolution: "1K", background: "transparent" } }).payload).toMatchObject({ n: 1, background: "transparent" });
  expect(() => buildApiMartImageRequest({ ...input, parameters: { resolution: "2K", n: 4 } })).toThrow("每个图片任务的 n 必须为 1");
});

test("keeps Nano Banana Pro on the official ID and its separate 4K contract", () => {
  const pro = { ...input, modelId: NANO_BANANA_PRO_MODEL, parameters: { size: "21:9", resolution: "4K" } };
  expect(buildApiMartImageRequest(pro).payload).toEqual({
    model: NANO_BANANA_PRO_MODEL, prompt: input.prompt, size: "21:9", resolution: "4K", n: 1,
  });
  for (const parameters of [{ resolution: "8K" }, { size: "1:8" }, { background: "transparent" }]) {
    expect(() => buildApiMartImageRequest({ ...pro, parameters })).toThrow();
  }
  expect(acceptsInlineEditReferences(pro.modelId, endpoint, [reference])).toBe(true);
});
