import { expect, newCanvas, test, uploadImage } from "./fixtures";
import { navigationTools } from "../src/constant/navigation-tools";
import { creativePresets, isStandaloneCreativePreset } from "../src/lib/creative-presets";
import clips from "../src/components/tutorials/recordings.json" with { type: "json" };

test("每个导航板块都有可加载的视频和对应步骤", async ({ request }) => {
    const topics = ["home", ...navigationTools.map(tool => tool.slug), ...creativePresets.filter(preset => !isStandaloneCreativePreset(preset.id)).map(preset => preset.id)];
    for (const topic of topics) expect(clips.filter(clip => clip.id === topic)).toHaveLength(1);
    for (const clip of clips) {
        expect(clip.steps.length).toBeGreaterThan(1);
        const file = await request.head("/tutorials/" + clip.id + ".mp4");
        expect(file.ok()).toBe(true);
        expect(file.headers()["content-type"]).toContain("video/mp4");
    }
});

test("图片拆层与改图标题旁可以直接播放四个操作视频", async ({ page, api }, info) => {
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.goto("/layer-studio");
    const header = page.locator(".layer-studio-workbench > header");
    const entry = header.getByRole("button", { name: "图片拆层与改图操作教学", exact: true });
    await expect(entry).toBeInViewport();
    await entry.click();
    const player = page.getByRole("dialog", { name: "图片拆层与改图操作教学", exact: true });
    const chapters = player.getByRole("navigation", { name: "图片拆层与改图视频章节" });
    await expect(chapters.getByRole("button")).toHaveCount(4);
    await page.screenshot({ path: info.outputPath("object-editing-video-chapters.png") });
    for (const clip of clips.filter(clip => clip.label === "图片拆层与改图")) {
        await chapters.getByRole("button", { name: clip.title, exact: true }).click();
        const video = player.locator("video");
        await expect(video).toHaveAttribute("src", `/tutorials/${clip.id}.mp4`);
        await expect.poll(() => video.evaluate(element => element.videoWidth > 0 && element.currentTime > 0.15)).toBe(true);
        await player.getByRole("button", { name: "返回教学目录" }).click();
    }
    await player.getByRole("button", { name: "关闭教学视频" }).click();
    await expect(entry).toBeVisible();
    await expect(page).toHaveURL(/\/layer-studio$/);
    expect(api.submissions).toEqual([]);
});

for (const width of [1440, 390]) {
    test(`导航视频直接播放和返回 · ${width}px`, async ({ page, api }, info) => {
        await page.setViewportSize({ width, height: 844 });
        await page.route("**/api/prompt-templates*", route => route.fulfill({ json: { templates: [], total: 0 } }));
        await page.goto("/");
        if (width === 390) await page.getByRole("button", { name: "打开导航菜单" }).click();
        const entry = page.getByRole("button", { name: "一键去背景操作教学", exact: true }).filter({ visible: true }).first();
        await entry.click();
        const player = page.getByRole("dialog", { name: "一键去背景操作教学", exact: true });
        const video = player.locator("video");
        await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(0.3);
        if (width > 640) await player.getByText("查看文字步骤").click();
        await expect(player.getByText(/选择手袋原图/)).toBeVisible();
        expect(await player.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath("tutorial-" + width + ".png") });
        await player.getByRole("button", { name: "关闭教学视频" }).click();
        await expect(entry).toBeVisible();
        await expect(page).toHaveURL(/\/$/);
        expect(api.submissions).toEqual([]);
    });
}

for (const width of [1440, 390]) {
    test(`从教学目录逐章播放自由画布短片 · ${width}px`, async ({ page, api }, info) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/canvas");
        await page.getByRole("button", { name: "新建教学画布", exact: true }).click();
        await page.getByRole("button", { name: "教学目录", exact: true }).click();
        const directory = page.getByTestId("canvas-example-navigator");
        const entry = directory.getByRole("button", { name: "自由画布操作教学" });
        await entry.click();
        const player = page.getByRole("dialog", { name: "自由画布操作教学" });
        const directoryList = player.getByRole("navigation", { name: "画布视频章节" });
        const video = player.locator("video");
        const chapters = clips.filter(item => item.label === "自由画布");
        await expect(directoryList.getByRole("button")).toHaveCount(chapters.length);
        await page.screenshot({ path: info.outputPath("canvas-directory-" + width + ".png") });
        for (const clip of chapters) {
            await directoryList.getByRole("button", { name: clip.title, exact: true }).click();
            await expect(player.getByRole("heading", { name: clip.title, exact: true })).toBeVisible();
            await expect(video).toHaveAttribute("src", "/tutorials/" + clip.id + ".mp4");
            await expect.poll(() => video.evaluate(el => el.videoWidth > 0 && el.currentTime > 0.1)).toBe(true);
            await player.getByRole("button", { name: "返回教学目录" }).click();
        }
        await directoryList.getByRole("button", { name: "高级对比 · 用滑块、叠加和差异图检查改款" }).click();
        expect(await player.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath("canvas-chapters-" + width + ".png") });
        await player.getByRole("button", { name: "关闭教学视频" }).click();
        await expect(entry).toBeVisible();
        expect(api.submissions).toEqual([]);
    });
}

test("画布菜单可切换章节，图片旁直接查看标注，视频失败也可阅读步骤", async ({ page, api }) => {
    await newCanvas(page);
    await page.getByRole("button", { name: "打开画布菜单" }).click();
    await page.getByRole("menuitem", { name: "画布操作视频" }).click();
    const player = page.locator("dialog[open]");
    await player.getByRole("button", { name: "找到案例并进入练习区" }).click();
    await expect(player.locator("video")).toHaveAttribute("src", "/tutorials/canvas-lessons.mp4");
    await page.keyboard.press("Escape");
    await expect(player).toHaveCount(0);
    await uploadImage(page);
    await page.locator("[data-node-id]").filter({ has: page.locator("img") }).first().click();
    await page.route("**/tutorials/canvas-mark.mp4", route => route.fulfill({ status: 200, contentType: "video/mp4", body: "invalid media" }));
    await page.getByRole("button", { name: "图片标注操作教学" }).click();
    await expect(player.getByRole("status")).toContainText("步骤操作");
    await expect(player.getByText("标注已写进旁边的新图，原图可继续使用。")).toBeVisible();
    expect(api.submissions).toEqual([]);
});

for (const width of [1440, 390]) {
    test(`普通画布就地播放主要功能教程 · ${width}px`, async ({ page, api }) => {
        await page.setViewportSize({ width, height: 844 });
        await newCanvas(page);
        const player = page.locator("dialog[open]");
        const playing = async (id: string) => {
            const video = player.locator("video");
            await expect(video).toHaveAttribute("src", "/tutorials/" + id + ".mp4");
            await expect.poll(() => video.evaluate(el => el.currentTime)).toBeGreaterThan(0.15);
            await player.getByRole("button", { name: "关闭教学视频" }).click();
        };
        await page.getByRole("button", { name: "画布视频教程", exact: true }).click();
        await player.getByRole("button", { name: "串联工作流 · 原图依次经过两个配置" }).click();
        await playing("canvas-workflow");
        await page.getByRole("tab", { name: "创建", exact: true }).click();
        const input = page.getByRole("textbox", { name: "描述图像", exact: true });
        await input.fill("保留这段设计要求");
        await page.getByRole("button", { name: "创建模型选择操作教学" }).click();
        await playing("canvas-create");
        await expect(input).toHaveValue("保留这段设计要求");
        await page.getByRole("button", { name: "收起创建面板", exact: true }).click();
        if (width === 390) await page.getByRole("button", { name: "工具", exact: true }).click();
        await page.getByRole("button", { name: "更多工具", exact: true }).click();
        await page.getByRole("menuitem", { name: "批量改图", exact: true }).click();
        const batch = page.getByRole("dialog", { name: "批量一键改图", exact: true });
        await batch.getByRole("button", { name: "批量改图操作教学" }).click();
        await playing("canvas-batch");
        await expect(batch).toBeVisible();
        expect(api.submissions).toHaveLength(0);
        expect(api.batchSubmissions).toHaveLength(0);
    });
}

test("配置节点就地播放串联视频，关闭后仍可编辑同一节点", async ({ page, api }) => {
    const id = await newCanvas(page);
    await page.getByRole("button", { name: "更多工具", exact: true }).click();
    await page.getByRole("menuitem", { name: "生成配置", exact: true }).click();
    const node = page.locator("[data-node-id]").first();
    const field = node.getByRole("textbox", { name: "提示词", exact: true });
    await field.fill("让第二步读取第一步的结果");
    await node.getByRole("button", { name: "串联工作流操作教学" }).click();
    const video = page.locator("dialog[open] video");
    await expect(video).toHaveAttribute("src", "/tutorials/canvas-workflow.mp4");
    await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(0.15);
    await page.keyboard.press("Escape");
    await expect(video).toHaveCount(0);
    await expect(field).toHaveText("让第二步读取第一步的结果");
    await expect.poll(() => api.document(id)?.nodes.length).toBe(1);
    expect(api.submissions).toHaveLength(0);
});
