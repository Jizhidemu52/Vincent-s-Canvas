import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const open = async (page: Page) => {
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto("/tests/layer-editor.fixture.html");
    await expect(page.getByRole("button", { name: "导出合成 PNG" })).toBeEnabled();
    await expect.poll(() => pixel(page, 32, 32)).toEqual([0, 255, 0, 255]);
    return errors;
};
const pixel = (page: Page, x: number, y: number) => page.locator("canvas").evaluate((canvas: HTMLCanvasElement, point) => [...canvas.getContext("2d")!.getImageData(point.x, point.y, 1, 1).data], { x, y });
const value = (page: Page) => page.evaluate(() => (window as any).layerEditorFixture.value);
const fixture = (page: Page, method: string) => page.evaluate(method => (window as any).layerEditorFixture[method](), method);

test.afterEach(async ({ page }, testInfo) => {
    await page.screenshot({ path: testInfo.outputPath("final-state.png"), fullPage: true });
});

test("same geometry renders preview and PNG with alpha, original byte hash retained", async ({ page }) => {
    const errors = await open(page);
    await expect.poll(() => pixel(page, 20, 20)).toEqual([0, 0, 255, 255]);
    await expect.poll(() => pixel(page, 2, 2)).toEqual([255, 0, 0, 255]);
    await page.getByRole("checkbox", { name: "显示 红色底图" }).uncheck();
    await expect.poll(() => pixel(page, 2, 2)).toEqual([0, 0, 0, 0]);
    const originalPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "下载 蓝色方块 原件" }).click();
    const original = await originalPromise, bytes = await readFile((await original.path())!);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(await page.evaluate(() => (window as any).layerEditorFixture.digests.blue));
    expect(original.suggestedFilename()).toBe("02-蓝色方块.png");
    const pngPromise = page.waitForEvent("download"); await page.getByRole("button", { name: "导出合成 PNG" }).click();
    const png = await pngPromise, pngBytes = await readFile((await png.path())!);
    const pixels = await page.evaluate(async base64 => {
        const binary = atob(base64), bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0); image.close();
        return { size: [canvas.width, canvas.height], corner: [...context.getImageData(2, 2, 1, 1).data], center: [...context.getImageData(32, 32, 1, 1).data] };
    }, pngBytes.toString("base64"));
    expect(pixels).toEqual({ size: [64, 64], corner: [0, 0, 0, 0], center: [0, 255, 0, 255] });
    const requests = await page.evaluate(() => (window as any).layerEditorFixture.requests);
    expect(requests.every((request: any) => request.method === "GET" && request.headers["x-canvas-owner-id"] === "synthetic-owner-a")).toBe(true);
    expect(errors).toEqual([]);
});
test("selection, drag, resize, numeric edits, ordering, visibility, reset and persistence", async ({ page }) => {
    const errors = await open(page);
    await page.getByRole("button", { name: "蓝色方块 已保存", exact: true }).click();
    await expect(page.getByRole("spinbutton", { name: "图层宽度" })).toBeHidden();
    await page.getByText("精确调整", { exact: true }).click();
    await expect(page.getByRole("spinbutton", { name: "图层宽度" })).toHaveValue("32");
    const stage = page.getByRole("application"), box = (await stage.boundingBox())!;
    const decodes = await page.evaluate(() => (window as any).layerEditorFixture.decodes);
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3); await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.425, box.y + box.height * 0.425, { steps: 4 }); await page.mouse.up();
    await expect.poll(async () => Math.round((await value(page)).layers.find((layer: any) => layer.index === 1).x)).toBe(24);
    expect(await page.evaluate(() => (window as any).layerEditorFixture.decodes)).toBe(decodes);
    await stage.press("Shift+ArrowRight"); await expect(page.getByRole("spinbutton", { name: "X 位置" })).toHaveValue("34");
    await page.getByRole("spinbutton", { name: "图层宽度" }).fill("16"); await page.getByRole("spinbutton", { name: "图层宽度" }).press("Enter");
    await expect(page.getByRole("spinbutton", { name: "图层高度" })).toHaveValue("16");
    await page.getByRole("spinbutton", { name: "缩放百分比" }).fill("200"); await page.getByRole("button", { name: "应用缩放" }).click();
    await expect(page.getByRole("spinbutton", { name: "图层宽度" })).toHaveValue("32");
    await page.getByRole("button", { name: "复位当前组" }).click();
    await expect(page.getByRole("button", { name: "上移一层" })).toBeHidden();
    await page.getByText("更多对象操作", { exact: true }).click();
    await page.getByRole("button", { name: "上移一层" }).click(); await expect.poll(() => pixel(page, 32, 32)).toEqual([0, 0, 255, 255]);
    await page.getByRole("checkbox", { name: "显示 蓝色方块" }).uncheck(); await expect.poll(() => pixel(page, 32, 32)).toEqual([0, 255, 0, 255]);
    const saved = await value(page); await page.reload();
    await expect(page.getByRole("checkbox", { name: "显示 蓝色方块" })).not.toBeChecked(); expect(await value(page)).toEqual(saved);
    await page.getByRole("button", { name: "复位当前组" }).click(); await expect(page.getByRole("checkbox", { name: "显示 蓝色方块" })).toBeChecked();
    const handle = page.getByRole("button", { name: "拖动缩放选中图层" }); const bounds = (await handle.boundingBox())!;
    const stageBounds = (await stage.boundingBox())!;
    await page.mouse.move(bounds.x + 7, bounds.y + 7); await page.mouse.down(); await page.mouse.move(bounds.x + 7 + stageBounds.width / 8, bounds.y + 7 + stageBounds.height / 8, { steps: 4 }); await page.mouse.up();
    await expect.poll(async () => Math.round((await value(page)).layers.find((layer: any) => layer.index === 1).width)).toBe(40);
    await page.screenshot({ path: "../output/seedream55-integration/editor-tests/desktop.png", fullPage: true });
    expect(errors).toEqual([]);
});
test("partial and read errors preserve draft, unknown position and OCR are honest", async ({ page }) => {
    await open(page);
    await page.getByText("精确调整", { exact: true }).click();
    await page.getByRole("spinbutton", { name: "X 位置" }).fill("11"); await page.getByRole("spinbutton", { name: "X 位置" }).press("Enter");
    await fixture(page, "partial"); await expect(page.getByRole("button", { name: "导出合成 PNG" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "下载 绿色方块 原件" })).toBeDisabled();
    await expect(page.getByRole("spinbutton", { name: "X 位置" })).toHaveValue("11");
    await fixture(page, "missingPosition"); await expect(page.getByText("位置未知：", { exact: false })).toBeVisible();
    await page.getByText("文字识别与样式（模型参考值）").click();
    await expect(page.getByText("<script>不执行</script>", { exact: true })).toBeVisible();
    await expect(page.getByText("无真实字体证明", { exact: true })).toBeVisible();
    await fixture(page, "failRead"); await expect(page.getByLabel("图片保存状态", { exact: true }).getByText("图片预览加载失败", { exact: true })).toBeVisible();
    await expect(page.getByRole("spinbutton", { name: "X 位置" })).toHaveValue("11");
    const before = await value(page); await page.getByRole("button", { name: "导出合成 PNG" }).click();
    await expect(page.getByRole("alert")).toContainText("503"); expect(await value(page)).toEqual(before);
});
test("employee switch clears pixels and download URLs; dark narrow layout remains usable", async ({ page }) => {
    await open(page); await fixture(page, "dark"); await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(".layer-editor")).toHaveAttribute("data-theme", "dark");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByText("精确调整", { exact: true }).click();
    await page.getByRole("spinbutton", { name: "图层高度" }).scrollIntoViewIfNeeded();
    await expect(page.getByRole("spinbutton", { name: "图层高度" })).toBeInViewport();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: "../output/seedream55-integration/editor-tests/mobile-dark.png", fullPage: true });
    const download = page.waitForEvent("download"); await page.getByRole("button", { name: "下载 蓝色方块 原件" }).click(); await download;
    expect(await page.evaluate(() => (window as any).layerEditorFixture.urls.size)).toBeGreaterThan(0);
    const count = await page.evaluate(() => (window as any).layerEditorFixture.requests.length);
    await fixture(page, "switchOwner"); await expect(page.getByText("员工会话已变化。请重新打开当前员工的任务，原编辑不会覆盖其他员工的数据。")).toBeVisible();
    await expect(page.locator("canvas")).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).layerEditorFixture.urls.size)).toBe(0);
    expect(await page.evaluate(() => (window as any).layerEditorFixture.requests.length)).toBe(count);
});

test("decoded original dimensions recover without guessing; result groups stay independent", async ({ page }) => {
    const errors = await open(page); await fixture(page, "missingDimensions");
    await page.getByText("精确调整", { exact: true }).click();
    await expect.poll(() => pixel(page, 32, 32)).toEqual([0, 255, 0, 255]);
    await expect(page.getByRole("spinbutton", { name: "图层宽度" })).toHaveValue("32");
    await fixture(page, "multipleGroups");
    await page.getByRole("spinbutton", { name: "X 位置" }).fill("9"); await page.getByRole("spinbutton", { name: "X 位置" }).press("Enter");
    await page.getByRole("combobox", { name: "结果组" }).click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option[title="第 2 组"]').click();
    await expect.poll(() => pixel(page, 1, 1)).toEqual([0, 0, 255, 255]);
    await expect.poll(() => pixel(page, 4, 4)).toEqual([0, 255, 0, 255]);
    await expect(page.getByRole("list", { name: "图层列表，最上方在最前景" }).getByRole("listitem")).toHaveCount(2);
    await page.getByRole("button", { name: "复位当前组" }).click();
    await page.getByRole("combobox", { name: "结果组" }).click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option[title="第 1 组"]').click();
    await page.getByRole("button", { name: "蓝色方块 已保存", exact: true }).click();
    await expect(page.getByRole("spinbutton", { name: "X 位置" })).toHaveValue("9");
    expect(errors).toEqual([]);
});


test("object selection passes through transparent pixels, replacement persists and undo is local", async ({ page }) => {
    await open(page);
    const stage = page.getByRole("application");
    const box = (await stage.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator(".layer-editor-hover")).toHaveText("绿色方块");
    await page.mouse.click(box.x + box.width * 25 / 64, box.y + box.height * 25 / 64);
    await expect(page.getByRole("button", { name: "蓝色方块 已保存" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "从画面移除" }).click();
    await expect.poll(() => pixel(page, 20, 20)).toEqual([255, 0, 0, 255]);
    await page.getByRole("button", { name: "布局对比" }).click();
    const comparison = page.getByRole("slider", { name: "初始与当前布局对比" });
    await comparison.press("Home");
    await expect(comparison).toHaveValue("0");
    await expect(page.getByLabel("初始布局预览")).toBeVisible();
    await page.getByRole("button", { name: "布局对比" }).click();
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect.poll(() => pixel(page, 20, 20)).toEqual([0, 0, 255, 255]);
    const replacement = await page.evaluate(async () => {
        const canvas = document.createElement("canvas"); canvas.width = canvas.height = 8;
        const context = canvas.getContext("2d")!; context.fillStyle = "#ffff00"; context.fillRect(0, 0, 8, 8);
        return canvas.toDataURL("image/png").split(",")[1];
    });
    await page.getByLabel("替换对象", { exact: true }).setInputFiles({ name: "标志.png", mimeType: "image/png", buffer: Buffer.from(replacement, "base64") });
    await expect.poll(() => pixel(page, 20, 20)).toEqual([255, 255, 0, 255]);
    await expect.poll(async () => (await value(page)).layers.find((layer: any) => layer.index === 1).replacement?.id).toBe("replacement");
    await expect(page.getByRole("button", { name: "从画面移除" })).toBeInViewport();
    await page.screenshot({ path: "../output/seedream55-integration/editor-tests/desktop-object.png" });
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect.poll(() => pixel(page, 20, 20)).toEqual([0, 0, 255, 255]);
});

test("only the selected object's prompt and pixels move into the edit draft", async ({ page }) => {
    await open(page);
    await fixture(page, "enableObjectAi");
    const stage = page.getByRole("application");
    const box = (await stage.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.31, box.y + box.height * 0.31);
    const blue = page.getByRole("textbox", { name: "修改 蓝色方块" });
    const prompt = "将蓝色改为酒红，保持边缘和形状。";
    await blue.fill(prompt);
    await page.getByRole("button", { name: "绿色方块 已保存" }).click();
    await expect(page.getByRole("textbox", { name: "修改 绿色方块" })).toHaveValue("");
    await expect(page.getByRole("button", { name: "打开改图草稿" })).toBeDisabled();
    await page.getByRole("button", { name: "蓝色方块 已保存" }).click();
    await expect(blue).toHaveValue(prompt);
    const fixturePage = await page.request.get("/tests/layer-editor.fixture.html");
    await page.route("**/image?tool=image-edit&designToken=*", route => route.fulfill({ response: fixturePage }));
    await page.getByRole("button", { name: "打开改图草稿" }).click();
    await page.waitForURL("**/image?tool=image-edit&designToken=*");
    await expect(page.getByRole("button", { name: "导出合成 PNG" })).toBeEnabled();
    const draft = await page.evaluate(async () => {
        const token = new URLSearchParams(location.search).get("designToken");
        const handoff = await (window as any).layerEditorFixture.readObjectDraft(token);
        return { prompt: handoff.prompt, name: handoff.source.name, width: handoff.source.width };
    });
    expect(draft).toEqual({ prompt, name: "蓝色方块", width: 8 });
});
