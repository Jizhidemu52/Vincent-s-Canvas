import { test, expect, IMAGE, newCanvas } from "./fixtures";
import { toolDefinitions } from "../../shared/feature-catalog";
import { backupImageModels } from "../../shared/backup-image-models";

const mainId = "10000000-0000-4000-8000-000000000026";
const model = (id: string, name: string, backupImage = false) => ({
    id, modelId: id, name, publicName: name, imageParameterProfile: "standard",
    capabilities: ["generate", "edit", "batch"], creditCost: 0, rmbCost: 0,
    isFeatured: !backupImage, isDefaultImageModel: !backupImage, backupImage,
});
const backups = backupImageModels.map(value => model(value.id, value.name, true));

test("designer can choose an enabled backup and the submitted edit keeps its configuration ID", async ({ page, api }, info) => {
    const selected = backups[1]!;
    await page.route("**/api/models", route => route.fulfill({ json: {
        models: [model(mainId, "APIMart GPT 2.6"), selected], prices: [],
        tools: toolDefinitions.map(item => ({ ...item, enabled: true, modelConfigId: null, configurationVersion: 1 })),
    } }));
    await newCanvas(page);
    await page.getByRole("button", { name: "展开创建面板", exact: true }).click();
    const panel = page.getByTestId("canvas-quick-generate-panel");
    await panel.getByRole("combobox", { name: "选择模型", exact: true }).click();
    const list = page.getByTestId("canvas-model-picker-menu");
    await expect(list.getByRole("option", { name: selected.name })).toHaveCount(0);
    await list.getByRole("button", { name: /备用入口/ }).click();
    await expect(list.getByRole("option", { name: /备用模型/ })).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("备用入口.png") });
    await list.getByRole("option", { name: selected.name }).click();
    await expect(panel.getByRole("combobox", { name: "选择模型" })).toContainText(selected.name);
    await page.goto("/image?tool=image-edit");
    await page.getByRole("button", { name: "切换生成图片模型", exact: true }).click();
    const settings = page.getByRole("dialog", { name: /^切换生成图片模型/ });
    await settings.getByRole("combobox", { name: "生成图片模型", exact: true }).click();
    await page.getByRole("option", { name: new RegExp(selected.name) }).click();
    await settings.getByRole("button", { name: "关闭模型设置", exact: true }).click();
    const prompt = page.getByRole("textbox", { name: "图像提示词", exact: true });
    await prompt.fill("只把帽子的翻边改成酒红色，其他细节保留。");
    await prompt.evaluate((element, bytes) => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(bytes)], "source.png", { type: "image/png" }));
        element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, [...IMAGE]);
    await expect(page.getByRole("img", { name: "source.png", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "开始编辑", exact: true }).click();
    await expect.poll(() => api.submissions.length).toBe(1);
    expect(api.submissions[0]?.modelConfigId).toBe(selected.id);
    expect(api.submissions[0]?.sourceUrls).toHaveLength(1);
});

test("administrator opens the platform below APIMart and enables one model", async ({ page, api }, info) => {
    api.role = "super_admin";
    await page.route("**/api/auth/methods", route => route.fulfill({ json: { password: true, wecom: false, oa: false } }));
    for (const [key, json] of Object.entries({ accounts: { users: [] }, departments: { departments: [] }, "audit-logs": { auditLogs: [] }, history: { tasks: [] }, "credit-policy": { creditsEnabled: false } })) {
        await page.route("**/api/admin/" + key + "*", route => route.fulfill({ json }));
    }
    let enabledValue = "";
    await page.route("**/api/admin/model-configuration/backup-images", async route => {
        if (route.request().method() === "PUT") {
            const body = route.request().postDataJSON();
            expect(body).toEqual({ enabledModelIds: [backupImageModels[0].modelId] });
            enabledValue = body.enabledModelIds[0];
        }
        await route.fulfill({ json: { configured: true, models: backupImageModels.map(value => ({ ...value, enabled: value.modelId === enabledValue })) } });
    });
    await page.goto("/admin?tab=backup-images");
    const panel = page.getByRole("region", { name: "备用生图模型" });
    await expect(panel.getByRole("switch")).toHaveCount(2);
    await expect(page.getByRole("link", { name: "APIMart 平台", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "备用平台", exact: true })).toBeVisible();
    await panel.getByRole("switch", { name: /2.6 Flare/ }).click();
    await panel.getByRole("button", { name: "保存备用设置" }).click();
    await expect(page.getByText("备用生图设置已保存", { exact: true })).toBeVisible();
    await page.reload();
    await expect(panel.getByRole("switch", { name: /2.6 Flare/ })).toBeChecked();
    await expect(panel.getByRole("switch", { name: /2.5 Flare/ })).not.toBeChecked();
    await expect(panel.getByText(/Sunburst|Nano 3/)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("备用平台.png") });
});
