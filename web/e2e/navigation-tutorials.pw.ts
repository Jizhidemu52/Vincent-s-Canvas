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
        await expect(player.getByText(/柠檬胸针白底图/)).toBeVisible();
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
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/canvas");
        await page.getByRole("button", { name: "新建教学画布", exact: true }).click();
        await page.getByRole("button", { name: "教学目录", exact: true }).click();
        const directory = page.getByTestId("canvas-example-navigator");
        const entry = directory.getByRole("button", { name: "自由画布操作教学" });
        await entry.click();
        const player = page.getByRole("dialog", { name: "自由画布操作教学" });
        const picker = player.getByRole("combobox", { name: "教学章节" });
        const video = player.locator("video");
        const chapters = clips.filter(item => item.label === "自由画布");
        await expect(picker.locator("option")).toHaveCount(chapters.length);
        for (const clip of chapters) {
            await picker.selectOption({ label: clip.title });
            await expect(player.getByRole("heading", { name: clip.title, exact: true })).toBeVisible();
            await expect(video).toHaveAttribute("src", "/tutorials/" + clip.id + ".mp4");
            await expect.poll(() => video.evaluate(el => el.videoWidth > 0 && el.currentTime > 0.1)).toBe(true);
        }
        await picker.selectOption({ label: "前后对比 · 左右拖动看改款细节" });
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
    await player.getByRole("combobox", { name: "教学章节" }).selectOption({ label: "找到案例并进入练习区" });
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
