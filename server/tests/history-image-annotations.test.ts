import { expect, test } from "bun:test";
import type { Database } from "../src/db";
import { readHistoryImageAnnotations, readHistoryImageRequest } from "../src/admin-history-image-labels";

const base = "10000000-0000-4000-8000-000000000001";
const result = "10000000-0000-4000-8000-000000000002";
const content = (id: string) => `/api/assets/${id}/content`;
const card = (color: string) => ({
  version: 2, view: "flat", background: "白底",
  items: [{
    category: "针织帽", audience: "unisex", material: "针织", parts: ["翻边"],
    colors: [{ name: color, part: "翻边", primary: true }], pattern: "", wearPosition: "head", primary: true,
  }],
});
const history = {
  status: "success", taskId: "task", userId: "owner", sourceUrls: [content(base)],
  resultUrls: ["unavailable", content(result)], prompt: "针织帽翻边由米白色改为藏青色。不要更换图案。",
};

test("shows an observed change and keeps requested targets separate", async () => {
  const db = { query: async (_sql: string, params: unknown[]) => {
    expect(params).toEqual(["owner", "task", [result], base]);
    return { rows: [{id: result, result: true, card: card("深蓝色")}, {id: base, result: false, card: card("米白色")}] };
  }} as Pick<Database, "query">;
  const labels = await readHistoryImageAnnotations(db, history);
  expect(labels?.request.changes).toEqual([{part: "针织帽翻边", before: "米白色", after: "藏青色", text: "针织帽翻边由米白色改为藏青色"}]);
  expect(labels?.images).toEqual([{position: 2, category: "针织帽", description: "针织帽 · 深蓝色 · 平铺图 · 白底", differences: [{part: "翻边", before: "米白色", after: "深蓝色"}]}]);
});

test("does not assume which of several inputs is the original or infer an absent observation", async () => {
  const db = { query: async (_sql: string, params: unknown[]) => {
    expect(params[3]).toBeNull();
    return { rows: [{id: result, result: true, card: null}] };
  }} as Pick<Database, "query">;
  const labels = await readHistoryImageAnnotations(db, { ...history, sourceUrls: [content(base), content(result)] });
  expect(labels?.images).toEqual([{position: 2, category: null, description: null, differences: []}]);
  expect(labels?.request.category).toBe("针织帽");
});

test("does not claim a product type from a prompt that mentions several products", () => {
  expect(readHistoryImageRequest("保留针织帽，参考围巾的花纹。去掉侧面领标。")).toMatchObject({
    category: null,
    changes: [{before: null, after: null, text: "去掉侧面领标"}],
  });
});


test("shows reviewed labels rather than reusing an older visual card", async () => {
  const label = {
    category: "文字图案",
    description: "白底黑色字样",
    differences: [{ part: "帽面图案", before: "立体点阵", after: "黑色圆点" }],
  };
  const db = { query: async () => ({rows: [{id: result, result: true, card: card("米白色"), reviewed: label}]}) } as unknown as Pick<Database, "query">;
  const labels = await readHistoryImageAnnotations(db, history);
  expect(labels?.images).toEqual([{position: 2, ...label, reviewed: true}]);
});
