import type { BrowserContext } from "@playwright/test";
import { test, expect, newCanvas } from "./fixtures";
import { toolDefinitions } from "../../shared/feature-catalog";

const model = { id: "10000000-0000-4000-8000-000000000117", name: "Kling V4 Flash", modelId: "kling-v4-flash", capabilities: ["video"], creditCost: 0, rmbCost: 0 };

async function enableKling(context: BrowserContext, bound = true) {
    await context.route("**/api/tasks/preflight", route => route.fulfill({ json: { ok: true, normalized: {} } }));
    await context.route("**/api/models", route => route.fulfill({ json: { models: [{ ...model, id: "10000000-0000-4000-8000-000000000012", modelId: "doubao-seedance-2.5", name: "Seedance" }, model], tools: toolDefinitions.map(tool => ({ ...tool, enabled: true, modelConfigId: bound ? model.id : null, configurationVersion: 1 })), prices: [] } }));
}

test("bound standalone Kling preserves the five mode controls and submits only supported fields", async ({ page, context, api }, info) => {
    api.taskStatus = "queued";
    await enableKling(context);
    await page.goto("/video");
    await page.getByRole("button", { name: "调整", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "参数" });
    const selectMode = async (name: string) => {
        await drawer.getByRole("combobox", { name: "视频生成方式" }).click();
        await page.locator(".ant-select-dropdown:visible").getByText(name, { exact: true }).click();
    };
    await selectMode("首帧");
    await expect(drawer).toContainText("跟随首帧图片比例");
    await selectMode("多素材参考");
    await expect(drawer.getByTestId("video-ratio-options")).toContainText("自适应");
    await selectMode("视频编辑");
    await expect(drawer.getByRole("combobox", { name: "视频时长" })).toBeEnabled();
    await expect(drawer).toContainText("跟随源视频");
    await selectMode("视频延长 / 续写");
    await expect(drawer).toContainText("仅返回新增");
    await selectMode("文生视频");
    await drawer.getByRole("button", { name: /21:9/ }).click();
    await drawer.getByRole("switch", { name: "提交前审核提示词与图片" }).click();
    await page.screenshot({ path: info.outputPath("kling-video-settings.png") });
    await drawer.getByRole("button", { name: "关闭", exact: true }).click();
    await page.getByRole("textbox", { name: "视频提示词" }).fill("雨落在玻璃窗上");
    await page.getByRole("button", { name: "生成视频", exact: true }).click();
    await expect.poll(() => api.submissions.length).toBe(1);
    expect(api.submissions[0].parameters).toMatchObject({ seconds: 5, size: "21:9", nsfwCheck: true, resolution: "720p", videoMode: "text" });
});

test("canvas video node selects Kling from enabled video models", async ({ page, context, api }, info) => {
    await enableKling(context, false);
    const id = await newCanvas(page);
    await page.getByRole("button", { name: "更多工具", exact: true }).click();
    await page.getByRole("menuitem", { name: "视频节点", exact: true }).click();
    await expect.poll(() => api.document(id)?.nodes.length).toBe(1);
    const node = page.locator("[data-node-id]").filter({ has: page.getByRole("combobox", { name: "选择模型" }) }).first();
    await node.getByRole("combobox", { name: "选择模型" }).click();
    const menu = page.getByTestId("canvas-model-picker-menu");
    const choice = menu.getByRole("option", { name: "Kling V4 Flash", exact: true });
    if (!await choice.count()) await menu.locator(".canvas-model-family-toggle").filter({ hasText: "可灵" }).click();
    await choice.first().click();
    await expect(node.getByRole("combobox", { name: "选择模型" })).toContainText("Kling V4 Flash");
    await node.getByRole("button", { name: /720p.*5s/ }).click();
    await expect(page.locator(".canvas-image-settings-popover")).toContainText("输出 720p、24fps");
    await page.screenshot({ path: info.outputPath("kling-canvas-settings.png") });
});
