import { expect, test, IMAGE } from "./fixtures";

test("administrator sees the image description and distinguishes an edit request from an observed change", async ({page,api},info) => {
    api.role = "super_admin";
    const source = "20000000-0000-4000-8000-000000000001";
    const result = "20000000-0000-4000-8000-000000000002";
    const id = "10000000-0000-4000-8000-000000000002";
    const task = {
        id, taskId:id, userId:id, userName:"测试设计师", departmentName:"示例", projectId:"测试项目",
        operationType:"inpaint", modelName:"测试模型", status:"success", createdAt:"2026-12-11T12:00:00Z",
        prompt:"针织帽翻边由米白色改为藏青色。", parameters:{}, failureReason:null,
        sourceUrls:[`/api/assets/${source}/content`], resultUrls:[`/api/assets/${result}/content`],
    };
    await page.route("**/api/auth/methods", route => route.fulfill({ json: { password: true, wecom: false, oa: false } }));
    await page.route("**/api/admin/accounts*", route => route.fulfill({json:{users:[]}}));
    await page.route("**/api/admin/departments*", route => route.fulfill({json:{departments:[]}}));
    await page.route("**/api/admin/audit-logs*", route => route.fulfill({json:{auditLogs:[]}}));
    await page.route("**/api/admin/history?*", route => route.fulfill({json:{history:[task],total:1,totalCredits:0,totalRmbCost:0,limit:60,hasMore:false,nextCursor:null}}));
    await page.route("**/api/admin/history/options", route => route.fulfill({json:{users:[],models:[],operations:[]}}));
    await page.route(`**/api/admin/history/${id}`, route => route.fulfill({json:{history:{...task,imageAnnotations:{
        request:{category:"针织帽",changes:[{part:"翻边",before:"米白色",after:"藏青色",text:task.prompt}]},
        images:[{position:1,reviewed:true,category:"针织帽",description:"针织帽 · 深蓝色 · 平铺图 · 白底",differences:[{part:"翻边",before:"米白色",after:"深蓝色"}]}],
    }}}}));
    await page.route(/\/api\/assets\/20000000-0000-4000-8000-00000000000[12]\//, route => route.fulfill({contentType:"image/png",body:IMAGE}));
    await page.goto("/admin?tab=history");
    await page.getByRole("button",{name:"查看",exact:true}).click();
    const tags = page.getByRole("region",{name:"出图标签"});
    await expect(tags).toContainText("针织帽 · 深蓝色 · 平铺图 · 白底");
    await expect(tags.getByText("已复核",{exact:true})).toBeVisible();
    await expect(tags.getByRole("list",{name:"前后图识别对照"})).toContainText("米白色 → 深蓝色");
    await expect(tags).toContainText("米白色 → 藏青色");
    await page.screenshot({path:info.outputPath("管理员历史出图标签.png")});
});
