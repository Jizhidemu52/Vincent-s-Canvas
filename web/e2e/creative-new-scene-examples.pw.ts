import { test, expect } from "./fixtures";
import type { Locator } from "@playwright/test";
import { designExamplesForScene } from "../src/lib/design-examples";

async function expectDecodedImage(image: Locator) {
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0 && element.naturalHeight > 0)).toBe(true);
}

test("all creative cards load real cover images and the two added cards remain complete at 390px", async ({ page, api }, info) => {
    await page.goto("/creative");
    await expect(page.getByRole("heading", { name: "创意设计", exact: true })).toBeVisible();
    const covers = page.locator(".creative-card .creative-cover");
    await expect(covers).toHaveCount(8);
    for (const cover of await covers.all()) {
        await expect(cover.getByText("实际输出", { exact: true })).toBeVisible();
        for (const image of await cover.locator("img").all()) await expectDecodedImage(image);
    }
    for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 844 });
        for (const [id, source] of [["virtual-try-on", "knit-source"], ["sketch-to-photo", "knit-sketch"]]) {
            const card = page.locator(`.creative-card:has(a[href='/creative/${id}'])`);
            const images = card.locator(".creative-cover img");
            await expect(images).toHaveCount(2);
            await expect(images.first()).toHaveAttribute("src", `/design-examples/${source}.webp`);
            await expect(images.last()).toHaveAttribute("src", `/design-examples/real/creative-${id}.webp`);
            for (const image of await images.all()) {
                await expectDecodedImage(image);
                expect((await image.boundingBox())!.width).toBeGreaterThanOrEqual(80);
                expect(await image.evaluate(element => getComputedStyle(element).objectFit)).toBe("contain");
            }
            await expect(card.locator("figcaption")).toHaveText(["原图", "实际输出"]);
            await card.screenshot({ path: info.outputPath(`${id}-${width}-card.png`) });
        }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(api.submissions).toHaveLength(0);
    expect(api.batchSubmissions).toHaveLength(0);
});

for (const [sceneId, draftLabel, action] of [
    ["virtual-try-on", "成人模特与试穿要求", "生成试穿效果"],
    ["sketch-to-photo", "材质方向", "生成实拍效果"],
]) {
    test(`${sceneId} offers two real input-output examples without changing the draft or submitting`, async ({ page, context, api }, info) => {
        const writes: string[] = [];
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        context.on("request", request => {
            const path = new URL(request.url()).pathname;
            if (path.startsWith("/api/") && !path.startsWith("/api/usage") && !["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(`${request.method()} ${path}`);
        });
        await page.goto(`/creative/${sceneId}`);
        const draft = page.getByRole("textbox", { name: draftLabel!, exact: true });
        await draft.fill("我的未提交草稿，操作示例不能覆盖");
        const records = page.getByTestId("practice-example-record");
        await expect(records).toHaveCount(2);
        await expect(page.getByRole("button", { name: /^最近任务/ })).toHaveText("最近任务");
        for (const record of await records.all()) {
            await record.getByTestId("practice-example-toggle").click();
            const article = record.getByTestId("design-example-article");
            await expect(article).toContainText(action!);
            await expect(article.getByRole("img", { name: "结果 · 本次生成" })).toHaveAttribute("src", `/design-examples/real/${await record.getAttribute("data-example-id")}.webp`);
            for (const image of await article.locator("img").all()) await expectDecodedImage(image);
            const exampleId = await record.getAttribute("data-example-id");
            const example = designExamplesForScene(sceneId!).find(item => item.id === exampleId);
            expect(example?.prompt, `the ${exampleId} example has its own copyable requirements`).toBeTruthy();
            // A fresh sentinel makes every click prove its own clipboard write;
            // neither a previous copy nor a still-visible success notice can pass it.
            const sentinel = `not-copied:${exampleId}`;
            await page.evaluate(value => navigator.clipboard.writeText(value), sentinel);
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(sentinel);
            const copyButton = article.getByRole("button", { name: "复制示例要求", exact: true });
            await copyButton.click();
            await expect(copyButton).toHaveText("已复制 ✓");
            await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, "\n"))).toBe(example!.prompt!.replace(/\r\n/g, "\n"));
            await expect(page.getByText("示例要求已复制", { exact: true })).toHaveCount(0);
            await expect(copyButton).toHaveText("复制示例要求");
            await expect(draft).toHaveValue("我的未提交草稿，操作示例不能覆盖");
        }
        await page.screenshot({ path: info.outputPath(`${sceneId}-examples-desktop.png`), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: "查看结果", exact: true }).click();
        for (const image of await page.getByTestId("design-example-article").locator("img").all()) await expectDecodedImage(image);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        await page.screenshot({ path: info.outputPath(`${sceneId}-examples-mobile.png`), fullPage: true });
        await page.reload();
        await expect(draft).toHaveValue("我的未提交草稿，操作示例不能覆盖");
        await expect(records).toHaveCount(2);
        expect(api.submissions).toHaveLength(0);
        expect(api.batchSubmissions).toHaveLength(0);
        expect(writes).toEqual([]);
    });
}
