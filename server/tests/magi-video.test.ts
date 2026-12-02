import { expect, test } from "bun:test";
import { buildVideoProviderRequest, preflightVideoProviderRequest, type ProviderVideoSource, type VideoProviderParameters } from "../src/video-models";
import { stepApiMartVideoTask } from "../src/media-runtime";

const model = "magi-2";
const image: ProviderVideoSource = { mimeType: "image/png", bytes: new Uint8Array([1]), publicUrl: "https://example.org/first.png" };
const video = { ...image, mimeType: "video/mp4", durationMs: 2500, fps: 15, publicUrl: "https://example.org/reference.mp4" };
const audio = { ...image, mimeType: "audio/mpeg", durationMs: 3000, publicUrl: "https://example.org/sound.mp3" };
const request = (parameters: VideoProviderParameters = {}, sources: ProviderVideoSource[] = []) =>
  buildVideoProviderRequest(model, "商品展示", parameters, sources);

test("Magi-2 defaults and opt-in parameters match the upstream contract", () => {
  expect(request().body).toEqual({ model, prompt: "商品展示", duration: 5, resolution: "1080p", aspect_ratio: "16:9", generate_audio: true });
  expect(request({ seconds: 30, size: "21:9", seed: 0, generateAudio: false, enhancePrompt: false, nsfwCheck: true }).body)
    .toMatchObject({ duration: 30, aspect_ratio: "21:9", seed: 0, generate_audio: false, enhance_prompt: false, nsfw_check: true });
  for (const seed of [-1, 2147483647]) expect(request({ seed }).body.seed).toBe(seed);
});

test("frame order and image-only references stay distinct; mixed references keep all modalities", () => {
  const last = { ...image, publicUrl: "https://example.org/last.png" };
  const frames = request({}, [image, last]);
  expect(request({ size: "adaptive" }, [image]).body.aspect_ratio).toBe("auto");
  expect(frames.mode).toBe("first-last-frame");
  expect(frames.body).toMatchObject({ image_urls: [image.publicUrl, last.publicUrl], aspect_ratio: "auto" });
  expect(frames.body).not.toHaveProperty("omni_reference_task_type");
  expect(request({ videoMode: "reference" }, [image, last]).body.omni_reference_task_type).toBe("reference");
  expect(request({}, [audio]).body).toMatchObject({ audio_urls: [audio.publicUrl], omni_reference_task_type: "reference" });
  const media = [...Array(10).fill(image), ...Array(5).fill(video), ...Array(5).fill(audio)];
  const preflight = preflightVideoProviderRequest(model, "商品展示", { seconds: 4 }, media);
  expect(preflight.normalized.upstreamBillingSeconds).toBe(4);
  expect(preflight.request.body.video_urls).toHaveLength(5);
  expect(preflight.request.body.audio_urls).toHaveLength(5);
  expect(preflight.request.body.image_urls).toHaveLength(10);
});

test("invalid duration, dimensions, seed, mode, and references fail before submission", () => {
  for (const parameters of [{ seconds: 0 }, { seconds: 31 }, { seconds: 4.5 }, { resolution: "720p" }, { seed: -2 },
    { seed: 2147483648 }, { videoMode: "edit" }, { videoMode: "extend" }, { size: "7:8" }, { watermark: true }, { outputFormat: "mov" }])
    expect(() => request(parameters)).toThrow();
  for (const [source, count] of [[image, 11], [video, 6], [audio, 6]] as const)
    expect(() => request({}, Array(count).fill(source))).toThrow();
  expect(() => request({ size: "21:9" }, [image])).toThrow();
  expect(() => request({}, [{ ...video, durationMs: 1999 }])).toThrow();
  expect(() => request({}, [{ ...audio, durationMs: 16000 }, { ...audio, durationMs: 16000 }])).toThrow();
  expect(() => buildVideoProviderRequest(model, "x".repeat(15001))).toThrow();
});

test("submitted Magi-2 tasks resume by ID, extract a nested URL and reported cost without resubmitting", async () => {
  const input = { apiKey: "fixture-key", baseUrl: "https://example.org/v1", modelId: model, prompt: "商品展示",
    parameters: {}, sources: [], beforeSubmit: async () => true, onSubmitted: async (id: string) => { expect(id).toBe("task-example"); } };
  const submitted = await stepApiMartVideoTask(input, { fetch: async (url, init) => {
    expect(url).toBe("https://example.org/v1/videos/generations");
    expect(JSON.parse(String(init?.body))).toEqual(request().body);
    return Response.json({ data: [{ task_id: "task-example" }] });
  } });
  expect(submitted.status).toBe("pending");
  const url = "https://example.org/final.mp4";
  const result = await stepApiMartVideoTask({ ...input, upstreamTaskId: "task-example" }, { fetch: async (path, init) => {
    expect(init?.method || "GET").toBe("GET");
    expect(path).toBe("https://example.org/v1/tasks/task-example");
    return Response.json({ data: { status: "completed", cost: 0.2, result: { videos: [{ url: [url] }] } } });
  } });
  expect(result).toEqual({ status: "completed", upstreamTaskId: "task-example", url, costUsd: 0.2 });
});
