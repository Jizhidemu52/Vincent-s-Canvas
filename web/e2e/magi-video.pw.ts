import type { BrowserContext } from "@playwright/test";
import { test, expect, newCanvas } from "./fixtures";
import { toolDefinitions } from "../../shared/feature-catalog";

const model = { id: "10000000-0000-4000-8000-000000000011", name: "MAGI-2", modelId: "magi-2", capabilities: ["video"], creditCost: 0, rmbCost: 0 };

async function enableMagi(context: BrowserContext, bound = true) {
    await context.route("**/api/tasks/preflight", route => route.fulfill({ json: { ok: true, normalized: {} } }));
    await context.route("**/api/models", route => route.fulfill({ json: { models: [{ ...model, id: "10000000-0000-4000-8000-000000000012", modelId: "doubao-seedance-2.5", name: "Seedance" }, model], tools: toolDefinitions.map(tool => ({ ...tool, enabled: true, modelConfigId: bound ? model.id : null, configurationVersion: 1 })), prices: [] } }));
}

test("Magi-2 exposes mode-specific ratios and sends a muted 1080p task", async ({ page, context, api }, info) => {
    api.taskStatus = "queued";
    await enableMagi(context, false);
    await page.goto("/video");
    await page.getByRole("button", { name: "调整", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "参数" });
    await drawer.getByRole("combobox", { name: "选择模型" }).click();
    await page.getByRole("option", { name: "MAGI-2", exact: true }).click();
    const audio = drawer.getByRole("switch", { name: "生成声音" });
    await expect(audio).toBeChecked();
    await audio.click();
    await drawer.getByRole("combobox", { name: "视频生成方式" }).click();
    await page.locator(".ant-select-dropdown:visible").getByText("首尾帧", { exact: true }).click();
    await expect(drawer.getByTestId("video-ratio-options")).toContainText("自适应");
    await expect(drawer.getByTestId("video-ratio-options")).not.toContainText("21:9");
    await drawer.getByRole("combobox", { name: "视频生成方式" }).click();
    await page.locator(".ant-select-dropdown:visible").getByText("文生视频", { exact: true }).click();
    await drawer.getByRole("button", { name: /21:9/ }).click();
    await page.screenshot({ path: info.outputPath("magi-video-settings.png") });
    await drawer.getByRole("button", { name: "关闭", exact: true }).click();
    await page.getByRole("textbox", { name: "视频提示词" }).fill("雨滴落在草叶上，微距慢镜头。");
    await page.getByRole("button", { name: "生成视频", exact: true }).click();
    await expect.poll(() => api.submissions.length).toBe(1);
    expect(api.submissions[0].parameters).toMatchObject({ seconds: 5, size: "21:9", generateAudio: false, resolution: "1080p", videoMode: "text" });
});

test("Magi-2 canvas node opens with 5s, 1080p and sound enabled", async ({ page, context, api }, info) => {
    api.taskStatus = "queued";
    await enableMagi(context);
    const id = await newCanvas(page);
    await page.getByRole("button", { name: "更多工具", exact: true }).click();
    await page.getByRole("menuitem", { name: "视频节点", exact: true }).click();
    await expect.poll(() => api.document(id)?.nodes.length).toBe(1);
    const node = page.locator("[data-node-id]").filter({ has: page.getByRole("button", { name: /1080p.*5s/ }) }).first();
    await node.getByRole("button", { name: /1080p.*5s/ }).click();
    await expect(page.locator(".canvas-image-settings-popover").getByRole("switch", { name: "生成声音" })).toBeChecked();
    await page.screenshot({ path: info.outputPath("magi-canvas-settings.png") });
});
