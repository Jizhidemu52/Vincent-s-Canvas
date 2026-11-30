import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { test, expect, newCanvas } from "./fixtures";
import type { Page } from "@playwright/test";
import { readCanvasViewState } from "./canvas-view-state";

async function skipGuide(page: Page) {
    await expect(page.getByTestId("canvas-onboarding-tour")).toBeHidden();
    await page.getByRole("button", { name: "跟我走一遍", exact: true }).click();
    const skip = page.getByRole("button", { name: "跳过引导", exact: true });
    await expect(skip).toBeVisible();
    await skip.click();
}

test("命令搜索、节点键盘编辑与微移、历史提示和刷新显示全部", async ({ page, api }, testInfo) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const id = await newCanvas(page);
    await skipGuide(page);
    await expect(page.getByRole("button", { name: "展开创建面板", exact: true })).toBeVisible();
    await page.keyboard.press("Control+k");
    const search = page.getByRole("combobox", { name: "搜索命令、节点和素材" });
    await search.fill("添加文本");
    await search.press("Enter");
    await expect(page.getByRole("dialog", { name: "命令与搜索" })).toBeHidden();
    await expect.poll(() => api.document(id)?.nodes.length).toBe(1);
    await expect.poll(() => page.workers().some(worker => worker.url().includes("canvas-storage-serializer.worker"))).toBe(true);
    const nodeId = api.document(id)!.nodes[0].id;
    const node = page.locator(`[data-node-id="${nodeId}"]`);
    await node.focus();
    await node.press("Enter");
    const editor = node.locator("textarea:not([placeholder])");
    await editor.fill("键盘与命令验收");
    // Editing owns shortcuts, so Ctrl+K must not open the canvas command palette.
    await editor.press("Control+k");
    await expect(page.getByRole("dialog", { name: "命令与搜索" })).toHaveCount(0);
    await editor.press("Escape");
    await expect.poll(() => api.document(id)?.nodes[0].metadata.content).toBe("键盘与命令验收");
    const before = { ...api.document(id)!.nodes[0].position };
    await node.focus();
    await node.press("Shift+ArrowRight");
    await expect.poll(() => api.document(id)?.nodes[0].position.x).toBe(before.x + 10);
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(page.getByText(/已撤销：移动/)).toBeVisible();
    await expect.poll(() => api.document(id)?.nodes[0].position.x).toBe(before.x);
    await page.getByRole("button", { name: "重做", exact: true }).click();
    await expect(page.getByText(/已重做：移动/)).toBeVisible();
    await node.focus();
    await page.getByRole("button", { name: "画布缩放与视图", exact: true }).click();
    await page.getByRole("button", { name: "50%", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await readCanvasViewState(page, id))?.viewport.k).toBe(.5);
    await expect.poll(async () => (await readCanvasViewState(page, id))?.selectedNodeIds).toEqual([nodeId]);
    await page.reload();
    await expect(node).toHaveAttribute("aria-label", /已选择/);
    // Reopening fits all content; this single small text node fits at the 100% cap.
    await expect.poll(async () => (await readCanvasViewState(page, id))?.viewport.k).toBe(1);
    await expect(node).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("canvas-onboarding-tour")).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await search.fill("文本");
    await expect(page.locator(".cw-command-group-heading").filter({ hasText: /^画布节点$/ })).toHaveCount(1);
    const nodeResult = page.getByRole("option", { name: `${api.document(id)!.nodes[0].title} 定位`, exact: true });
    await expect(nodeResult).toHaveCount(1);
    await nodeResult.click();
    await expect(node).toHaveAttribute("aria-label", /已选择/);
    await page.screenshot({ path: testInfo.outputPath("canvas-keyboard-1366.png") });
    await node.hover();
    await page.getByRole("button", { name: "加入我的素材", exact: true }).click();
    await expect(page.getByText("已加入我的素材", { exact: true })).toBeVisible();
    await page.keyboard.press("Control+k");
    await search.fill("画布文本");
    await expect(page.locator(".cw-command-group-heading").filter({ hasText: /^本地素材$/ })).toHaveCount(1);
    const assetResult = page.getByRole("option").filter({ hasText: /插入$/ });
    await expect(assetResult).toHaveCount(1);
    await assetResult.click();
    await expect.poll(() => api.document(id)?.nodes.length).toBe(2);
    expect(api.document(id)!.nodes[1].metadata.content).toBe("键盘与命令验收");
    expect(api.submissions).toHaveLength(0);
});

test("二十项常用命令可搜索，主题背景与重命名实际执行", async ({ page, api }) => {
    const id = await newCanvas(page); await skipGuide(page);
    await page.keyboard.press("Control+k");
    const search = page.getByRole("combobox", { name: "搜索命令、节点和素材" });
    for (const query of ["上传素材", "添加文本", "添加图片节点", "添加视频节点", "添加音频节点", "添加生成配置", "打开画布生图", "批量改图", "我的素材", "使用设计模板", "适应全部内容", "切换小地图", "导出画布备份", "全部工具与板块", "重新查看新手引导", "切换主题", "清空画布", "移动画布", "显示图片信息", "快捷键"]) {
        await search.fill(query);
        await expect(page.getByRole("option").filter({ hasText: query })).toHaveCount(1);
    }
    await search.fill("画布背景：网格");
    await search.press("Enter");
    await expect.poll(() => api.document(id)?.backgroundMode).toBe("lines");
    await page.keyboard.press("Control+k");
    await search.fill("添加文本"); await search.press("Enter");
    await expect.poll(() => api.document(id)?.nodes.length).toBe(1);
    await page.keyboard.press("Control+k");
    await search.fill("重命名选中节点"); await search.press("Enter");
    const rename = page.getByRole("dialog", { name: "重命名图片或节点" });
    await expect(rename).toBeVisible();
    await rename.getByRole("textbox").fill("命令命名验证");
    await rename.getByRole("button", { name: "保存名称" }).click();
    await expect.poll(() => api.document(id)?.nodes[0].title).toBe("命令命名验证");
    await page.keyboard.press("Control+k"); await search.fill("快捷键"); await search.press("Enter");
    await expect(page.getByRole("dialog", { name: "快捷键与画布操作" })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(api.submissions).toHaveLength(0);
});

test("连续本机写入失败五秒内只升级一次且立即导出保留内存内容", async ({ page, api }, testInfo) => {
    const id = await newCanvas(page);
    await skipGuide(page);
    await expect.poll(() => api.document(id)?.id).toBe(id);
    await page.evaluate(() => {
        const original = IDBObjectStore.prototype.put;
        (window as any).__restoreCanvasWrites = () => { IDBObjectStore.prototype.put = original; };
        IDBObjectStore.prototype.put = function(value: any, key?: IDBValidKey) {
            if (String(key).includes(":project-documents:v1")) throw new DOMException("E2E full storage", "QuotaExceededError");
            return original.call(this, value, key!);
        };
    });
    await page.getByRole("button", { name: "文本", exact: true }).click();
    const warning = page.getByText("画布连续保存失败，请立即备份", { exact: true });
    await expect(warning).toBeVisible({ timeout: 5_000 });
    await page.getByRole("button", { name: "文本", exact: true }).click();
    await expect(page.locator("[data-node-id]")).toHaveCount(2);
    await expect(warning).toHaveCount(1);
    const downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: "立即导出备份", exact: true }).click();
    const archive = await downloaded;
    await archive.saveAs(testInfo.outputPath("failed-save-backup.zip"));
    const files = unzipSync(await readFile((await archive.path())!));
    const payload = JSON.parse(strFromU8(files["projects.json"]!));
    const projects = Array.isArray(payload) ? payload : payload.projects;
    expect(projects).toHaveLength(1);
    expect(projects[0].project.nodes).toHaveLength(2);
    expect(projects[0].project.selectedNodeIds).toHaveLength(1);
    await page.screenshot({ path: testInfo.outputPath("save-failure-backup.png") });
    await page.evaluate(() => (window as any).__restoreCanvasWrites());
    await page.getByTestId("canvas-save-status").click();
    await expect(warning).toBeHidden();
    await expect.poll(() => api.document(id)?.nodes.length).toBe(2);
    expect(api.submissions).toHaveLength(0);
});

test("两处快捷键入口共用真实说明，命令可从菜单打开", async ({ page, api }) => {
    await newCanvas(page); await skipGuide(page);
    await page.getByRole("button", { name: "打开画布菜单", exact: true }).click();
    await page.getByRole("menuitem", { name: "快捷键", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "快捷键与画布操作", exact: true });
    const first = await dialog.locator(".cw-shortcuts-list").innerText();
    const modifier = await page.evaluate(() => /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "⌘" : "Ctrl");
    expect(first).toContain(`${modifier} + K`);
    expect(first).toContain("选择工具 + 空白处拖动");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "画布缩放与视图", exact: true }).click();
    await page.getByRole("button", { name: "快捷键", exact: true }).click();
    await expect(dialog).toBeVisible();
    expect(await dialog.locator(".cw-shortcuts-list").innerText()).toBe(first);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "打开画布菜单", exact: true }).click();
    await page.getByRole("menuitem", { name: /搜索命令、节点和素材/ }).click();
    await expect(page.getByRole("combobox", { name: "搜索命令、节点和素材" })).toBeFocused();
    expect(api.submissions).toHaveLength(0);
});

test("搜索切换主题真实生效并保存，菜单与命令使用相同节点动作", async ({ page, api }) => {
    const id = await newCanvas(page); await skipGuide(page);
    const workspace = page.locator("main.cw-workspace");
    const initialTheme = await workspace.getAttribute("data-theme");
    const otherTheme = initialTheme === "light" ? "dark" : "light";
    const search = page.getByRole("combobox", { name: "搜索命令、节点和素材" });
    const command = async (query: string) => {
        await page.keyboard.press("Control+k");
        await search.fill(query);
        await expect(page.getByRole("listbox", { name: "搜索结果", exact: true }).getByRole("option")).toHaveCount(1);
        await search.press("Enter");
    };
    await command("切换主题");
    await expect(workspace).toHaveAttribute("data-theme", otherTheme);
    await page.reload();
    await expect(workspace).toHaveAttribute("data-theme", otherTheme);
    // The refresh shell already carries the saved theme, but has no command
    // handler yet. Wait for the real editor before sending a keyboard shortcut.
    await expect(page.getByRole("button", { name: "上传素材", exact: true })).toBeEnabled();
    await command("切换主题");
    await expect(workspace).toHaveAttribute("data-theme", initialTheme!);
    await command("添加文本");
    await expect.poll(() => api.document(id)?.nodes.length).toBe(1);
    const node = page.locator("[data-node-id]").first();
    await node.click({ button: "right", position: { x: 30, y: 15 } });
    const context = page.getByRole("menu", { name: "节点操作" });
    const duplicate = context.getByRole("menuitem", { name: /^创建副本/ });
    await expect(duplicate).toContainText("Ctrl / Cmd + D");
    await duplicate.click();
    await expect.poll(() => api.document(id)?.nodes.length).toBe(2);
    await command("快速复制选中节点");
    await expect.poll(() => api.document(id)?.nodes.length).toBe(3);
    await command("清空画布");
    await expect(page.getByRole("dialog").filter({ hasText: "清空" })).toBeVisible();
    await page.getByRole("dialog", { name: "清空画布？" }).getByRole("button", { name: /^取\s*消$/ }).click();
    await expect.poll(() => api.document(id)?.nodes.length).toBe(3);
    expect(api.submissions).toHaveLength(0);
});
