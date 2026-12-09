import { expect, test } from "bun:test";
import { NANO_BANANA_3_MODEL, NANO_BANANA_PRO_MODEL } from "../../shared/nano-banana-image-options";
import { imageModelProfile, normalizeImageModelSettings } from "../src/lib/image-model-settings";
import { imageAdvancedParameters } from "../src/lib/image-advanced-settings";
import { referencePolicyForModel } from "../src/lib/image-reference-policy";
import type { PublicModel } from "../src/services/api/business-config";

test("uses the same Nano Banana 3 settings for admins and ordinary designers", () => {
    const model: PublicModel = { id: "configuration-id", modelId: "configuration-id", name: "出图模型21",
        capabilities: ["generate", "edit"], creditCost: 0, rmbCost: 0, imageParameterProfile: "resolution-8k" };
    for (const profile of [imageModelProfile(model.id, [model], "designer"), imageModelProfile(NANO_BANANA_3_MODEL, [], "super_admin")]) {
        expect(profile.qualities).toEqual(["1k", "2k", "4k", "8k"]);
        expect(profile.sizes).toContain("1:8");
        expect(profile.supportsMask).toBe(false);
        expect(referencePolicyForModel(model.id, profile).maximum).toBe(14);
        expect(normalizeImageModelSettings({ size: "1:8", quality: "8k", count: "4" }, profile)).toEqual({ size: "1:8", quality: "8k", count: "1" });
        expect(imageAdvancedParameters(JSON.stringify({ thinking_level: "high", background: "transparent" }), profile)).toEqual({ thinking_level: "high", background: "transparent" });
    }
});

test("advertises 4K and the narrower ratio list for Nano Banana Pro", () => {
    const profile = imageModelProfile(NANO_BANANA_PRO_MODEL, [], "super_admin");
    expect(profile.kind).toBe("resolution-4k");
    expect(profile.qualities).toEqual(["1k", "2k", "4k"]);
    expect(profile.sizes).not.toContain("1:8");
    expect(profile.backgrounds).toEqual([]);
    expect(referencePolicyForModel(NANO_BANANA_PRO_MODEL, profile).maximum).toBe(14);
});
