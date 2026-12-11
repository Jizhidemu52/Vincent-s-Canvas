import { reviewedImageAnnotationSchema, type HistoryImageAnnotations } from "../../shared/history-image-annotations";
import { primaryItem } from "../../shared/product-card";
import { productCardSchema } from "../../shared/product-card-schema";
import type { Database } from "./db";

type HistoryForAnnotations = {
  status: string;
  taskId: string;
  userId: string;
  prompt: string;
  sourceUrls: string[];
  resultUrls: string[];
  userInput?: { userText?: unknown };
};

const imageRef = /^\/api\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/content$/i;
const imageId = (url: unknown) => typeof url === "string" ? imageRef.exec(url)?.[1]?.toLowerCase() : undefined;
const productNames = /针织开衫|针织帽|棒球帽|渔夫帽|贝雷帽|棒球夹克|连帽卫衣|针织马甲|针织毛衣|毛衫|毛衣|开衫|连衣裙|半身裙|牛仔裤|休闲裤|长裤|短裤|长袖衬衫|短袖衬衫|衬衫|羽绒服|风衣|大衣|夹克|卫衣|马甲|背心|T恤|上衣|手套|围巾|丝巾|方巾|披肩|帽子|托特包|手提包|斜挎包|双肩包|帆布包|背包|皮包|包包|被套|床单|抱枕|桌布|桌旗|餐垫|围裙/gi;
const changeVerb = /改成|改为|改掉|改动|改款|改色|换成|换为|调整|置换|替换|重绘|移除|删掉|去掉|去除|抹掉|删除|添加|增加|加上|延长|缩短|加宽|收窄|收腰|放宽|变为|变成|做成|提取|转成|换掉|改一下|改短|改长|保留.{0,18}改|change|replace|remove|add|extend|shorten|recolor/i;
const viewLabels = { flat: "平铺图", hanging: "挂拍图", "on-model": "上身图", mannequin: "人台图", sketch: "设计稿", fabric: "面料图", other: "" } as const;
const comparable = (value: string) => value.trim().toLowerCase().replace(/[\s、，,。]+/g, "");
const meaningful = (value: string) => value.trim() && !/^(?:未知|不明|不确定|无明显|unknown|other)$/i.test(value.trim());

export function readHistoryImageRequest(prompt: string): HistoryImageAnnotations["request"] {
  const cleaned = prompt.slice(0, 6000)
    .replace(/参考图片编号[：:][^\n。]*[。]?/g, "")
    .replace(/(?:图片|图)\s*\d+[：:]\s*以此图作为编辑原图[。；;]?/g, "")
    .replace(/以此图作为编辑原图[。；;]?/g, "");
  const products = [...new Set(cleaned.match(productNames) ?? [])];
  const category = products.length === 1 ? products[0]! : null;
  const parts = cleaned.split(/[\n。；;！!?？,，]+/)
    .map(line => line.replace(/^\s*(?:[-•]|\d+[.、)）])\s*/, "").trim())
    .filter(line => changeVerb.test(line) && !/^(?:禁止|不得|不要|不允许|避免|无需|不能|不必)/.test(line));
  const changes = [...new Set(parts)].slice(0, 6).map(line => {
    const explicit = /^(.{0,40}?)(?:由|从)\s*(.{1,40}?)\s*(?:改为|改成|换成|换为|替换为|变成|变为|调整为|到)\s*(.{1,70})$/.exec(line);
    return explicit
      ? { part: explicit[1]!.trim(), before: explicit[2]!.trim(), after: explicit[3]!.trim(), text: line.slice(0, 180) }
      : { part: "", before: null, after: null, text: line.slice(0, 180) };
  });
  return { category, changes };
}

function visualCard(raw: unknown) {
  const parsed = productCardSchema.safeParse(raw);
  if (!parsed.success) return null;
  return { card: parsed.data, product: primaryItem(parsed.data)! };
}

function colorByPart(product: NonNullable<ReturnType<typeof visualCard>>["product"]) {
  const primaryColor = product.colors.find(color => color.primary && !color.part);
  const parts = new Map<string, string>();
  if (primaryColor) parts.set("主色", primaryColor.name);
  for (const color of product.colors) {
    if (!color.part) continue;
    const label = color.part.trim();
    const existing = parts.get(label);
    parts.set(label, existing === undefined || existing === color.name ? color.name : "");
  }
  return parts;
}

function imageObservation(result: unknown, input: unknown) {
  const after = visualCard(result);
  if (!after) return { category: null, description: null, differences: [] };
  const { card, product } = after;
  const color = product.colors.find(item => item.primary) ?? (product.colors.length === 1 ? product.colors[0] : undefined);
  const description = [product.category, color?.name, product.pattern, viewLabels[card.view], card.background]
    .filter((value): value is string => Boolean(value && meaningful(value)));
  const before = visualCard(input);
  const differences: HistoryImageAnnotations["images"][number]["differences"] = [];
  const addChange = (part: string, before: string, after: string) => {
    if (meaningful(before) && meaningful(after) && comparable(before) !== comparable(after)) differences.push({ part, before, after });
  };
  if (before) {
    addChange("背景", before.card.background, card.background);
    if (comparable(before.product.category) === comparable(product.category)) {
      addChange("图案", before.product.pattern, product.pattern);
      const beforeColors = colorByPart(before.product);
      for (const [part, afterColor] of colorByPart(product)) {
        addChange(part, beforeColors.get(part) ?? "", afterColor);
      }
    }
  }
  return { category: product.category, description: [...new Set(description)].join(" · "), differences: differences.slice(0, 5) };
}

export async function readHistoryImageAnnotations(db: Pick<Database, "query">, history: HistoryForAnnotations): Promise<HistoryImageAnnotations | null> {
  if (history.status !== "success" || !Array.isArray(history.resultUrls)) return null;
  const outputIds = history.resultUrls.map(imageId);
  const ids = [...new Set(outputIds.filter((id): id is string => Boolean(id)))];
  if (!ids.length) return null;

  const sourceId = Array.isArray(history.sourceUrls) && history.sourceUrls.length === 1 ? imageId(history.sourceUrls[0]) : undefined;
  const { rows } = await db.query<{ id: string; card: unknown; reviewed: unknown; result: boolean }>(
    `SELECT a.id,COALESCE(o.card,f.card) AS card,
       CASE WHEN annotation.source_asset_id=$4::uuid THEN annotation.label
            ELSE annotation.label - 'differences' || '{"differences":[]}'::jsonb END AS reviewed,
       COALESCE(a.task_id=$2 AND a.id=ANY($3::uuid[]),false) AS result
     FROM assets a
     LEFT JOIN asset_fact_cards f ON f.content_sha256=a.content_sha256 AND f.version=2 AND f.status='ready'
     LEFT JOIN asset_product_card_overrides o ON o.asset_id=a.id AND o.user_id=a.owner_user_id
     LEFT JOIN history_image_annotations annotation ON annotation.asset_id=a.id AND a.task_id=$2
     WHERE a.owner_user_id=$1 AND a.status='ready' AND a.kind='image' AND a.deleted_at IS NULL
       AND ((a.task_id=$2 AND a.id=ANY($3::uuid[])) OR a.id=$4::uuid)`,
    [history.userId, history.taskId, ids, sourceId ?? null],
  );
  const outputs = new Map(rows.filter(row => row.result).map(row => [row.id, row]));
  if (!outputs.size) return null;
  const input = rows.find(row => row.id === sourceId && !row.result)?.card;
  const userText = history.userInput?.userText;
  const request = readHistoryImageRequest(typeof userText === "string" && userText.trim() ? userText : history.prompt);
  return {
    request,
    images: outputIds.flatMap((id, index) => {
      const row = id ? outputs.get(id) : undefined;
      if (!row) return [];
      const reviewed = reviewedImageAnnotationSchema.safeParse(row.reviewed);
      const label = reviewed.success ? { ...reviewed.data, reviewed: true } : imageObservation(row.card, input);
      return [{ position: index + 1, ...label }];
    }),
  };
}
