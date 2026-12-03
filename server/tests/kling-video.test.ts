import { expect, test } from "bun:test";
import { preflightVideoTask } from "../src/video-task-preflight";
import { buildVideoProviderRequest, type ProviderVideoSource, type VideoProviderParameters } from "../src/video-models";
import { runApiMartVideoTask, stepApiMartVideoTask } from "../src/media-runtime";
import { parseMediaProbe } from "../src/media-probe";
import { createDemoProviderVideoSources } from "../src/demo-video-sources";

const model = "kling-v4-flash";
const image = { bytes: new Uint8Array([1]), mimeType: "image/png", publicUrl: "https://assets.example/frame.png", width: 300, height: 750 };
const video = { ...image, width: 1280, height: 720, mimeType: "video/mp4", publicUrl: "https://assets.example/movie.mp4", durationMs: 3040 };
const input = (parameters: VideoProviderParameters = {}, sources: ProviderVideoSource[] = [], prompt = "move") =>
  preflightVideoTask({ model, parameters, sources, prompt });

test("Kling maps all five modes, references retain order, source edit duration survives admission", () => {
  expect(input().request.body).toEqual({ model, prompt: "move", duration: 5, aspect_ratio: "16:9", resolution: "720p" });
  expect(input({ seconds: 20 }, [image], "").request.body).toEqual({ model, duration: 20, image_urls: [image.publicUrl], resolution: "720p" });
  const images = [image, { ...image, publicUrl: "https://assets.example/second.png" }];
  expect(input({ videoMode: "reference" }, images).request.body).toMatchObject({ image_urls: images.map(source => source.publicUrl), omni_reference_task_type: "reference" });
  const mixed = input({ audioSetting: "origin", seconds: 3, nsfwCheck: true }, [image, video, video]);
  expect(mixed.request.body).toMatchObject({ video_urls: [video.publicUrl, video.publicUrl], aspect_ratio: "auto", audio_setting: "origin", nsfw_check: true });
  expect(mixed.normalized).toMatchObject({ upstreamBillingSeconds: 10, upstreamBillingSku: "kling-v4-flash@720P-input" });
  const edit = input({ videoMode: "edit" }, [video, image]);
  expect(edit.request.body).toEqual({ model, prompt: "move", resolution: "720p", omni_reference_task_type: "edit", video_url: video.publicUrl, image_urls: [image.publicUrl] });
  expect(edit.normalized.upstreamBillingSeconds).toBe(8);
  expect(buildVideoProviderRequest(model, "move", edit.normalized, [video, image]).body).toEqual(edit.request.body);
  expect(input({ videoMode: "edit", seconds: 3 }, [video]).normalized.upstreamBillingSeconds).toBe(7);
  expect(input({ videoMode: "edit", seconds: 5 }, [video]).normalized.upstreamBillingSeconds).toBe(10);
  const extend = input({ videoMode: "extend", seconds: 3 }, [{ ...video, width: 640, height: 480, durationMs: 2000 }]);
  expect(extend.request.body).toEqual({ model, prompt: "move", resolution: "720p", duration: 3, omni_reference_task_type: "extend", video_url: video.publicUrl });
  expect(extend.normalized).toMatchObject({ upstreamBillingSeconds: 3, upstreamBillingSku: "kling-v4-flash@720P" });
});

test("Kling rejects malformed options and media at admission", () => {
  for (const parameters of [{ seconds: 0 }, { duration: 5, seconds: 3 }, { seconds: 20.5 }, { seconds: 21 }, { resolution: "1080p" },
    { size: "auto" }, { videoMode: "last-frame" }, { videoMode: "first-last-frame" }, { videoMode: "edit" }, { generateAudio: false }, { watermark: true }])
    expect(() => input(parameters)).toThrow();
  for (const key of ["audio_url", "audio_urls", "mode", "negative_prompt", "last_frame_image", "camera_control"]) {
    expect(() => input({ [key]: "unexpected" })).toThrow(key);
  }
  for (const parameters of [{ audioSetting: "origin" }, { size: "16:9" }]) expect(() => input(parameters, [image])).toThrow();
  expect(() => input({ videoMode: "reference" }, [image], " ")).toThrow();
  expect(() => input({ videoMode: "extend", size: "1:1" }, [video])).toThrow();
  expect(() => input({ videoMode: "extend" }, [video, image])).toThrow();
  expect(() => input({ videoMode: "extend" }, [video, video])).toThrow();
  expect(() => input({ videoMode: "edit", audioSetting: "auto" }, [video])).toThrow();
  for (const media of [[{ ...video, width: 699 }], [{ ...video, height: 4554 }], [{ ...video, durationMs: 2999 }], [{ ...video, durationMs: 20001 }],
    [{ ...video, durationMs: 15000 }, { ...video, durationMs: 5001 }], [{ ...image, width: 299 }], [{ ...image, height: 751 }],
    [ { ...video, mimeType: "video/webm" } ], [ { ...video, mimeType: "audio/mpeg" } ], Array(11).fill(image), Array(6).fill(video)])
    expect(() => input({}, media)).toThrow();
});

test("reference and edit probes use video track duration even when container length differs", () => {
  const stream = { codec_type: "video", duration: "3.04", width: 1280, height: 720, avg_frame_rate: "24/1" };
  const format = { format_name: "mov,mp4", duration: "21.00" };
  expect(parseMediaProbe({ format, streams: [stream] }, "video/mp4", true).durationMs).toBe(3040);
  expect(() => parseMediaProbe({ format, streams: [{ ...stream, duration: "N/A" }] }, "video/mp4", true)).toThrow("时长");
});

test("promptless first frame submits once and resumes the same task through the production adapter", async () => {
  const owned = { ...image, id: "asset", ownerUserId: "owner" };
  const { sources, accessTokens } = createDemoProviderVideoSources([owned], "https://assets.example", new Map(), true);
  expect(accessTokens).toHaveLength(1);
  const task = { modelId: model, baseUrl: "https://example.org/v1", apiKey: "test", prompt: "", parameters: {}, sources,
    beforeSubmit: async () => true, onSubmitted: async (id: string) => { expect(id).toBe("task-1"); } };
  expect(await stepApiMartVideoTask(task, { fetch: async (url, options) => {
    expect(url).toBe("https://example.org/v1/videos/generations");
    expect(JSON.parse(String(options?.body))).toEqual({ model, image_urls: [sources[0]!.publicUrl], resolution: "720p", duration: 5 });
    return Response.json({ data: [{ task_id: "task-1" }] });
  } })).toMatchObject({ status: "pending", upstreamTaskId: "task-1" });
  expect(await stepApiMartVideoTask({ ...task, upstreamTaskId: "task-1" }, { fetch: async url => {
    expect(url).toBe("https://example.org/v1/tasks/task-1");
    return Response.json({ data: { status: "completed", cost: 0.2, result: { videos: [{ url: ["https://output.example/out.mp4"] }] } } });
  } })).toMatchObject({ status: "completed", upstreamTaskId: "task-1", costUsd: 0.2, url: "https://output.example/out.mp4" });
});

test("Kling keeps querying an accepted upstream task past the ordinary client polling window", async () => {
  let elapsed = 0;
  let count = 0;
  const result = await runApiMartVideoTask({ modelId: model, baseUrl: "https://example.org/v1", apiKey: "test",
    prompt: "", parameters: {}, sources: [], upstreamTaskId: "existing", submissionStarted: true,
    beforeSubmit: async () => { throw new Error("unexpected submission"); }, onSubmitted: async () => {} }, {
    now: () => elapsed, sleep: async () => { elapsed += 21 * 60_000; },
    fetch: async url => {
      expect(url).toBe("https://example.org/v1/tasks/existing");
      return Response.json({ data: ++count === 1 ? { status: "processing" } : { status: "completed", result: { videos: ["https://output.example/out.mp4"] } } });
    },
  });
  expect(result).toBe("https://output.example/out.mp4");
  expect(count).toBe(2);
});
