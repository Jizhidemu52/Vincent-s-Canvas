import { describe, expect, test } from "bun:test";
import { getVideoModelParameterSpec, klingFirstFramePromptOptional, resolveVideoMode, videoModelRequestParameters, videoReferenceError } from "@/lib/video-model-parameters";
import { defaultConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceVideo } from "@/types/media";

const model = "kling-v4-flash";
const config = { ...defaultConfig, model, videoModel: model, videoSeconds: "5", size: "adaptive", videoAudioSetting: "origin" };
const video: ReferenceVideo = { id: "v", name: "v.mp4", type: "video/mp4", url: "/api/assets/v/content", width: 720, height: 1280, durationMs: 3000 };
const image: ReferenceImage = { id: "i", name: "i.png", type: "image/png", dataUrl: "", width: 750, height: 300 };

describe("可灵 V4 Flash", () => {
    test("routes auto by media and accepts a blank prompt only for a single first frame", () => {
        for (const [images, videos, mode] of [[0, 0, "text"], [1, 0, "first-frame"], [2, 0, "reference"], [1, 1, "reference"]] as const) {
            expect(resolveVideoMode({ ...config, videoMode: "auto" }, images, videos)).toBe(mode);
            expect(klingFirstFramePromptOptional(config, mode)).toBe(mode === "first-frame");
        }
    });
    test("sends only legal fields in each mode", () => {
        const params = (mode: string, videoCount = 0, overrides = {}) => videoModelRequestParameters({ ...config, videoMode: mode, ...overrides }, null, mode, videoCount);
        expect(params("text")).toEqual({ videoMode: "text", seconds: 5, resolution: "720p", size: "16:9" });
        expect(params("first-frame")).toEqual({ videoMode: "first-frame", seconds: 5, resolution: "720p" });
        expect(params("reference")).toEqual({ videoMode: "reference", seconds: 5, resolution: "720p", size: "auto" });
        expect(params("reference", 1, { videoNsfwCheck: "true" })).toMatchObject({ audioSetting: "origin", nsfwCheck: true });
        expect(params("edit", 1, { videoSeconds: "-1" })).toEqual({ videoMode: "edit", resolution: "720p" });
        expect(params("edit", 1, { videoSeconds: "20", size: "21:9" })).toEqual({ videoMode: "edit", resolution: "720p", seconds: 20, size: "21:9" });
        expect(params("extend", 1)).toEqual({ videoMode: "extend", seconds: 5, resolution: "720p" });
    });
    test("checks image geometry and known video metadata without applying edit limits to extension", () => {
        const validate = (videoMode: string, images: ReferenceImage[], videos: ReferenceVideo[]) => videoReferenceError({ ...config, videoMode }, images, videos);
        expect(validate("reference", [image], [video])).toBe("");
        expect(validate("reference", [{ ...image, width: 751 }], [])).toContain("2:5");
        expect(validate("first-frame", [image, image], [])).toContain("恰好");
        expect(validate("edit", [image], [{ ...video, durationMs: 2999 }])).toContain("3–20");
        expect(validate("reference", [], [{ ...video, width: 699 }])).toContain("700");
        expect(validate("reference", [], Array(5).fill({ ...video, durationMs: 4001 }))).toContain("总时长");
        expect(validate("edit", [], [video, video])).toContain("1 段");
        expect(validate("extend", [], [{ ...video, height: 480, durationMs: 2000 }])).toBe("");
        expect(validate("extend", [image], [video])).toContain("移除图片");
        expect(getVideoModelParameterSpec(model)?.modes).not.toContain("first-last-frame");
    });
});
