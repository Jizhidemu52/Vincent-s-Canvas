import type { Page } from "@playwright/test";
import { toolDefinitions } from "../../shared/feature-catalog";
import { expect, fixturePng, newCanvas, test, uploadImage } from "./fixtures";

async function configureNanoModel(page: Page) {
    const model = { id: "10000000-0000-4000-8000-000000000083", modelId: "10000000-0000-4000-8000-000000000083", name: "高清创作",
        imageParameterProfile: "resolution-8k", capabilities: ["generate", "edit", "batch"], creditCost: 0, rmbCost: 0, isFeatured: true };
    await page.route("**/api/models", route => route.fulfill({ json: { models: [model], prices: [], tools: toolDefinitions.map(tool => ({ ...tool, enabled: true, modelConfigId: null, configurationVersion: 1 })) } }));
}

async function openImageEditor(page: Page) {
    await configureNanoModel(page);
    await page.goto("/image?tool=image-edit");
    await expect(page.getByRole("button", { name: "多版出图", exact: true })).toBeVisible();
}

async function uploadSource(page: Page) {
    await page.locator('input[type="file"]').first().setInputFiles({ name: "scarf.png", mimeType: "image/png", buffer: fixturePng(55) });
    await expect(page.getByRole("img", { name: "scarf.png", exact: true })).toBeVisible();
}

test("quick variants preview matches a single submission and restores all four results after reload", async ({ page, api }, info) => {
    api.taskStatus = "processing";
    await openImageEditor(page);
    await uploadSource(page);
    await page.getByRole("textbox", { name: "图像提示词", exact: true }).fill("保留围巾花型，调整产品拍摄角度");
    await page.getByRole("button", { name: "多版出图", exact: true }).click();
    await page.screenshot({ path: info.outputPath("nano-banana-quick-actions.png") });
    await page.getByRole("button", { name: "查看发送参数", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "发送参数 JSON", exact: true });
    const content = await preview.getByLabel("发送参数 JSON", { exact: true }).last().textContent();
    expect(JSON.parse(content!)).toMatchObject({ n: 4, references: [{ image: 1 }] });
    expect(content).not.toMatch(/base64|\/api\/assets|gemini-nano-banana/);
    expect(api.submissions).toHaveLength(0);
    await page.screenshot({ path: info.outputPath("nano-banana-json-preview.png") });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "生成 4 张", exact: true }).click();
    await expect.poll(() => api.submissions.length).toBe(1);
    expect(api.submissions[0]).toMatchObject({ parameters: { nanoBananaAction: "variants", nanoBananaCount: 4 } });
    const task = [...api.tasks.values()][0]!;
    await page.reload();
    task.status = "success";
    task.resultUrls = Array.from({ length: 4 }, (_, index) => {
        const key = `${task.id}-${index}`;
        api.assetBytes.set(key, fixturePng(40 + index * 40));
        return `/api/assets/${key}/content`;
    });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const gallery = page.getByRole("group", { name: "结果缩略图", exact: true }).filter({ visible: true });
    await expect(gallery.getByRole("button")).toHaveCount(4);
    await gallery.getByRole("button").nth(3).click();
    await expect(page.getByRole("img", { name: "生成结果 4", exact: true })).toBeVisible();
    expect(api.submissions).toHaveLength(1);
    await page.screenshot({ path: info.outputPath("nano-banana-four-results.png") });
});

test("parts requires one source and submits the assembly instructions only on Generate", async ({ page, api }) => {
    await openImageEditor(page);
    const actions = page.getByLabel("图片快捷操作", { exact: true });
    await actions.getByRole("button", { name: "提取图片部件", exact: true }).click();
    const submit = page.getByRole("button", { name: "提取图片部件", exact: true }).last();
    await expect(submit).toBeDisabled();
    await uploadSource(page);
    await expect(submit).toBeEnabled();
    expect(api.submissions).toHaveLength(0);
    await submit.click();
    await expect.poll(() => api.submissions.length).toBe(1);
    expect(api.submissions[0]).toMatchObject({ parameters: { nanoBananaAction: "parts", background: "transparent", resolution: "1k" } });
    expect(api.submissions[0].prompt).toContain("将参考图拆成三个独立的图片文件");
});

test("canvas creates and restores four separate nodes from one variants task", async ({ page, api }, info) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await configureNanoModel(page);
    api.taskStatus = "processing";
    const projectId = await newCanvas(page);
    await page.getByRole("button", { name: "展开创建面板", exact: true }).click();
    const panel = page.getByTestId("canvas-quick-generate-panel");
    const prompt = panel.getByRole("textbox", { name: "描述图像", exact: true });
    await panel.getByRole("button", { name: "主体与场景", exact: true }).click();
    await expect(prompt).toHaveValue(/场景与构图/);
    await prompt.fill("一顶深蓝粗针帽，正面平视，柔光");
    await panel.getByRole("button", { name: "多版出图", exact: true }).click();
    await panel.getByRole("button", { name: "查看发送参数", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "发送参数 JSON", exact: true });
    expect(JSON.parse(await preview.locator("pre").innerText())).toMatchObject({ n: 4, prompt: "一顶深蓝粗针帽，正面平视，柔光" });
    expect(api.submissions).toHaveLength(0);
    await preview.getByRole("button", { name: /close|关闭/i }).click();
    const generate = panel.locator("button.cw-generate-button");
    await expect(generate).toContainText("×4");
    await page.screenshot({ path: info.outputPath("canvas-nano-shortcuts.png"), animations: "disabled" });
    await generate.click();
    await expect.poll(() => api.submissions.length).toBe(1);
    const task = [...api.tasks.values()][0]!;
    expect(api.submissions[0]).toMatchObject({ parameters: { nanoBananaAction: "variants", nanoBananaCount: 4 } });
    await expect.poll(() => api.document(projectId)?.nodes.find((node: any) => node.metadata?.imageTask?.taskId === task.id)?.metadata.imageTask.allResults).toBe(true);
    await page.reload();
    task.status = "success";
    task.resultUrls = Array.from({ length: 4 }, (_, index) => {
        const key = `${task.id}-canvas-${index}`;
        api.assetBytes.set(key, fixturePng(30 + index * 50));
        return `/api/assets/${key}/content`;
    });
    const outputs = () => api.document(projectId)?.nodes.filter((node: any) => node.metadata?.sourceTaskId === task.id && node.metadata?.status === "success") ?? [];
    await expect.poll(() => outputs().length).toBe(4);
    const ids = outputs().map((node: any) => node.id);
    expect(new Set(ids).size).toBe(4);
    expect(new Set(outputs().map((node: any) => JSON.stringify(node.position))).size).toBe(4);
    await page.reload();
    for (const id of ids) await expect(page.locator(`[data-node-id="${id}"]`)).toBeAttached();
    expect(outputs().map((node: any) => node.id)).toEqual(ids);
    expect(api.submissions).toHaveLength(1);
    await page.screenshot({ path: info.outputPath("canvas-nano-restored.png"), animations: "disabled" });
});

test("canvas reference roles and transparent output are previewable; parts keeps every returned file", async ({ page, api }, info) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await configureNanoModel(page);
    api.taskStatus = "processing";
    const projectId = await newCanvas(page);
    const dock = page.getByRole("region", { name: "试款输入条" });
    await dock.getByRole("textbox", { name: "设计要求", exact: true }).fill("保留这条快捷草稿");
    await page.getByRole("button", { name: "展开创建面板", exact: true }).click();
    await expect(dock).toBeHidden();
    const panel = page.getByTestId("canvas-quick-generate-panel");
    const generate = panel.locator("button.cw-generate-button");
    const chooser = page.waitForEvent("filechooser");
    await panel.getByRole("button", { name: "添加参考图", exact: true }).click();
    await (await chooser).setFiles([
        { name: "scarf.png", mimeType: "image/png", buffer: fixturePng(60) },
        { name: "pattern.png", mimeType: "image/png", buffer: fixturePng(90) },
    ]);
    await panel.getByRole("button", { name: /参考图 1.*scarf/ }).click();
    await panel.getByRole("combobox", { name: "参考图用途" }).selectOption("参考此图中的主体。");
    await panel.getByRole("button", { name: /参考图 2.*pattern/ }).click();
    await panel.getByRole("combobox", { name: "参考图用途" }).selectOption("只参考此图的风格。");
    await panel.getByRole("button", { name: "透明背景", exact: true }).click();
    await panel.getByRole("button", { name: "查看发送参数", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "发送参数 JSON", exact: true });
    const json = await preview.locator("pre").innerText();
    expect(JSON.parse(json)).toMatchObject({ background: "transparent", references: [{ image: 1, purpose: "参考此图中的主体。" }, { image: 2, purpose: "只参考此图的风格。" }] });
    expect(json).not.toMatch(/base64|\/api\/assets|gemini-nano-banana/);
    await preview.getByRole("button", { name: /close|关闭/i }).click();
    const quality = panel.getByRole("button", { name: "分辨率", exact: true });
    await quality.click();
    await page.getByRole("button", { name: "8K", exact: true }).click();
    await page.getByRole("button", { name: "返回创建面板", exact: true }).click();
    await expect(panel.getByRole("button", { name: "多版出图", exact: true })).toBeDisabled();
    await panel.getByRole("button", { name: "提取图片部件", exact: true }).click();
    await expect(generate).toBeDisabled();
    await panel.getByRole("button", { name: "移除参考图 2", exact: true }).click();
    await expect(generate).toBeEnabled();
    await page.screenshot({ path: info.outputPath("canvas-nano-parts.png"), animations: "disabled" });
    expect(api.submissions).toHaveLength(0);
    await generate.click();
    await expect.poll(() => api.submissions.length).toBe(1);
    const task = [...api.tasks.values()][0]!;
    expect(api.submissions[0]).toMatchObject({ parameters: { nanoBananaAction: "parts", size: "1:1", resolution: "1k", background: "transparent" } });
    expect(api.submissions[0].prompt).toContain("参考此图中的主体。");
    expect(api.submissions[0].prompt).toContain("将参考图拆成三个独立的图片文件");
    task.resultUrls = Array.from({ length: 3 }, (_, index) => {
        const key = `${task.id}-part-${index}`;
        api.assetBytes.set(key, fixturePng(50 + index * 50));
        return `/api/assets/${key}/content`;
    });
    task.status = "success";
    await expect.poll(() => api.document(projectId)?.nodes.filter((node: any) => node.metadata?.sourceTaskId === task.id && node.metadata?.status === "success").length).toBe(3);
    expect(api.submissions).toHaveLength(1);
    await page.getByRole("button", { name: "收起创建面板", exact: true }).click();
    await expect(dock.getByRole("textbox", { name: "设计要求", exact: true })).toHaveValue("保留这条快捷草稿");
});

test("canvas shortcut tutorials play from the creation panel without clearing the draft", async ({ page, api }) => {
    await configureNanoModel(page);
    await newCanvas(page);
    await page.getByRole("button", { name: "展开创建面板", exact: true }).click();
    const panel = page.getByTestId("canvas-quick-generate-panel");
    const prompt = panel.getByRole("textbox", { name: "描述图像", exact: true });
    await prompt.fill("保留正在编辑的帽子设计");
    await panel.getByRole("button", { name: "出图快捷实操操作教学", exact: true }).click();
    const chapters = page.getByRole("navigation", { name: "出图快捷实操视频章节" });
    for (const [title, id] of [["文生图与多版出图", "create"], ["参考图与透明背景", "references"], ["提取部件", "parts"]]) {
        await chapters.getByRole("button", { name: new RegExp(title!) }).click();
        const video = page.locator("dialog[open] video");
        await expect(video).toHaveAttribute("src", `/tutorials/canvas-image-actions-${id}.mp4`);
        await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(0.15);
        await page.getByRole("button", { name: "返回教学目录", exact: true }).click();
    }
    await page.getByRole("button", { name: "关闭教学视频", exact: true }).click();
    await expect(prompt).toHaveValue("保留正在编辑的帽子设计");
    expect(api.submissions).toHaveLength(0);
});

test("an existing canvas image opens parts extraction without changing its edit draft", async ({ page, api }) => {
    await configureNanoModel(page);
    api.taskStatus = "processing";
    const projectId = await newCanvas(page);
    await uploadImage(page, "source-for-parts.png");
    const source = page.locator("[data-node-id]").first();
    await expect(source.locator("img").first()).toBeVisible();
    await source.click();
    await page.getByRole("button", { name: "展开创建面板", exact: true }).click();
    const prompt = page.getByTestId("canvas-quick-generate-panel").getByRole("textbox", { name: "描述图像", exact: true });
    await prompt.fill("后续改款仍使用原来的草稿");
    const actions = page.getByTestId("canvas-image-quick-actions");
    await actions.getByRole("button", { name: "提取部件", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "提取图片部件", exact: true });
    await expect(dialog).toContainText("source-for-parts.png");
    await dialog.getByRole("textbox", { name: "想提取哪些部件（可选）" }).fill("单独提取布包");
    expect(api.submissions).toHaveLength(0);
    await dialog.getByRole("button", { name: "开始提取", exact: true }).click();
    await expect.poll(() => api.submissions.length).toBe(1);
    expect(api.submissions[0]).toMatchObject({ parameters: { nanoBananaAction: "parts", resolution: "1k" } });
    expect(api.submissions[0].prompt).toContain("单独提取布包");
    expect(api.submissions[0].prompt).not.toContain("后续改款");
    await expect(prompt).toHaveValue("后续改款仍使用原来的草稿");
    expect(api.document(projectId)?.nodes.length).toBe(2);
});
