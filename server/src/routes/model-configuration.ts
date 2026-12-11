import { Router } from "express";
import { z } from "zod";

import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import type { Database } from "../db";
import { requireRole } from "../rbac";
import { encryptSecret } from "../security";
import { assertValidModelReplacement } from "../prompt-templates";
import type { AuthenticatedRequest } from "../types";
import { applyModelPresentation, presentAdminModel, presentPublicModel, selectCreativeModels } from "../model-presentation";
import { readFeaturedModelIds } from "../featured-models";
import { toolDefinitions } from "../../../shared/feature-catalog";
import { createBackupImageProviderRouter } from "./backup-image-provider";
import { createMarkImageProviderRouter } from "./mark-image-provider";
import { createFeaturedModelsRouter } from "./featured-models";
import { withTransaction } from "../db-transaction";
import { applyDefaultChatModel, DEFAULT_CHAT_MODEL_TOOL_KEY } from "../chat-model-policy";
import { readToolConfiguration } from "../tool-configuration";
import { getApimartImageCost } from "../../../shared/apimart-image-costs";
import { configurationErrorHandler } from "./admin-configuration-errors";
import { readConfigurationExport } from "./configuration-export";
import { createQuickImageConfigurationRouter, type QuickImageRouterOptions } from "./quick-image-configuration";
import { layerStudioBindingValid, LAYER_STUDIO_MODEL_ID } from "../layer-studio-policy";
import { createLayerStudioPricingRouter } from "./layer-studio";
import { createImageGenerationDefaultsRouter } from "./image-generation-defaults";
import { getDefaultImageModelId, isGeneralImageDefaultCandidate, readImageGenerationDefaults } from "../image-generation-defaults";

const protocol = z.enum(["openai", "openai-chat", "anthropic", "gemini", "apimart", "volcengine", "runninghub", "comfyui", "custom"]);
const capabilities = z.array(z.enum(["generate", "edit", "upscale", "remove_background", "batch", "chat", "vision", "tools", "video", "audio"])).min(1);
const providerInput = z.object({ name: z.string().trim().min(1).max(100), protocol, baseUrl: z.string().url(), enabled: z.boolean().default(true), credentials: z.record(z.string(), z.string().max(10_000)).optional() });
const providerUpdate = providerInput.partial();
const modelInput = z.object({ providerId: z.string().uuid(), workflowConfigId: z.string().uuid().nullish(), replacementModelConfigId: z.string().uuid().nullish(), name: z.string().trim().min(1).max(120), modelId: z.string().trim().min(1).max(200), capabilities, creditCost: z.number().int().nonnegative(), rmbCost: z.number().nonnegative(), concurrencyLimit: z.number().int().min(1).max(100).default(5), enabled: z.boolean().default(true) });
const modelUpdate = modelInput.partial();
const priceInput = z.object({ operationType: z.enum(["image_generation", "video_generation", "audio_generation", "upscale", "remove_background", "inpaint", "batch_image", "seamless_stitch"]), label: z.string().trim().min(1).max(100), credits: z.number().int().nonnegative(), rmbCost: z.number().nonnegative() });
const toolKey = z.enum(toolDefinitions.map((item) => item.toolKey) as [typeof toolDefinitions[number]["toolKey"], ...Array<typeof toolDefinitions[number]["toolKey"]>]);
const toolConfigurationInput = z.object({ modelConfigId: z.string().uuid().nullable(), enabled: z.boolean(), creditCostOverride: z.number().int().nonnegative().nullable(), rmbCostOverride: z.number().finite().nonnegative().nullable(), allowRawPrompt: z.boolean().default(false) });

const providerSelect = `id,name,protocol,base_url AS "baseUrl",enabled,(encrypted_credentials IS NOT NULL) AS "hasCredentials",created_at AS "createdAt",updated_at AS "updatedAt"`;
const modelSelect = `m.id,m.public_number AS "publicNumber",m.provider_id AS "providerId",p.name AS "providerName",p.protocol,p.enabled AS "providerEnabled",m.workflow_config_id AS "workflowConfigId",w.name AS "workflowName",m.replacement_model_config_id AS "replacementModelConfigId",m.name,m.model_id AS "modelId",m.capabilities,m.credit_cost AS "creditCost",m.rmb_cost::float8 AS "rmbCost",m.concurrency_limit AS "concurrencyLimit",m.enabled,m.created_at AS "createdAt",m.updated_at AS "updatedAt"`;

export function createModelConfigurationRouter(db: Database, config: AppConfig, quickImageOptions: QuickImageRouterOptions = {}) {
    const router = Router();
    router.use((request, response, next) => {
        if (!(request as unknown as AuthenticatedRequest).auth) {
            response.status(401).json({ error: "UNAUTHENTICATED", message: "请先登录" }); return;
        }
        next();
    });
    router.use(requireRole("super_admin"));
    router.param("id", (_request, response, next, id) => {
        if (!z.string().uuid().safeParse(id).success) {
            response.status(400).json({ error: "INVALID_ID", message: "编号格式不正确" }); return;
        }
        next();
    });
    router.use("/mark-images", createMarkImageProviderRouter(db, config));
    router.use("/backup-images", createBackupImageProviderRouter(db, config));
    router.use("/featured-models", createFeaturedModelsRouter(db));
    router.use("/image-defaults", createImageGenerationDefaultsRouter(db));
    router.use("/quick-images", createQuickImageConfigurationRouter(db, quickImageOptions));
    router.use("/layer-studio-pricing", createLayerStudioPricingRouter(db));

    router.get("/export", async (_request, response, next) => {
        try {
            const snapshot = await readConfigurationExport(db);
            response.set({ "Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="canvas-configuration.json"' });
            response.type("application/json").send(`${JSON.stringify(snapshot, null, 2)}\n`);
        } catch (error) { next(error); }
    });

    router.get("/providers", async (_request, response, next) => {
        try { response.json({ providers: (await db.query(`SELECT ${providerSelect} FROM providers ORDER BY name`)).rows }); }
        catch (error) { next(error); }
    });
    router.post("/providers", async (request, response, next) => {
        try {
            const input = providerInput.parse(request.body);
            if (input.credentials && !config.PROVIDER_ENCRYPTION_KEY) { response.status(503).json({ error: "SECRET_KEY_NOT_CONFIGURED", message: "服务器尚未配置 Provider 凭据加密密钥" }); return; }
            const actor = (request as unknown as AuthenticatedRequest).auth;
            const encrypted = input.credentials ? encryptSecret(JSON.stringify(input.credentials), config.PROVIDER_ENCRYPTION_KEY!) : null;
            const provider = await withTransaction(db, async client => {
                const result = await client.query(`INSERT INTO providers(name,protocol,base_url,enabled,encrypted_credentials,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${providerSelect}`,
                    [input.name, input.protocol, input.baseUrl, input.enabled, encrypted, actor.id]);
                await writeAudit(client, { actor, action: "provider.created", targetType: "provider", targetId: result.rows[0].id, result: "success", detail: { name: input.name, protocol: input.protocol, credentialsConfigured: Boolean(input.credentials) }, ip: request.ip });
                return result.rows[0];
            });
            response.status(201).json({ provider });
        } catch (error) { next(error); }
    });
    router.patch("/providers/:id", async (request, response, next) => {
        try {
            const input = providerUpdate.parse(request.body);
            if (input.credentials && !config.PROVIDER_ENCRYPTION_KEY) { response.status(503).json({ error: "SECRET_KEY_NOT_CONFIGURED", message: "服务器尚未配置 Provider 凭据加密密钥" }); return; }
            const actor = (request as unknown as AuthenticatedRequest).auth;
            const encrypted = input.credentials ? encryptSecret(JSON.stringify(input.credentials), config.PROVIDER_ENCRYPTION_KEY!) : undefined;
            const provider = await withTransaction(db, async client => {
                const current = await client.query(`SELECT ${providerSelect} FROM providers WHERE id=$1 FOR UPDATE`, [request.params.id]);
                if (!current.rows[0]) return null;
                const result = await client.query(`UPDATE providers SET name=$1,protocol=$2,base_url=$3,enabled=$4,encrypted_credentials=COALESCE($5,encrypted_credentials),updated_at=now() WHERE id=$6 RETURNING ${providerSelect}`,
                    [input.name ?? current.rows[0].name, input.protocol ?? current.rows[0].protocol, input.baseUrl ?? current.rows[0].baseUrl, input.enabled ?? current.rows[0].enabled, encrypted ?? null, request.params.id]);
                await writeAudit(client, { actor, action: "provider.updated", targetType: "provider", targetId: request.params.id, result: "success", detail: { fields: Object.keys(input), credentialsChanged: Boolean(input.credentials) }, ip: request.ip });
                return result.rows[0];
            });
            if (!provider) { response.status(404).json({ error: "NOT_FOUND", message: "Provider 不存在" }); return; }
            response.json({ provider });
        } catch (error) { next(error); }
    });

    router.get("/models", async (_request, response, next) => {
        try {
            const [models, featuredIds] = await Promise.all([
                db.query(`SELECT ${modelSelect} FROM model_configs m JOIN providers p ON p.id=m.provider_id LEFT JOIN workflow_configs w ON w.id=m.workflow_config_id ORDER BY m.name`),
                readFeaturedModelIds(db),
            ]);
            response.json({ models: applyModelPresentation(models.rows, featuredIds).map(presentAdminModel) });
        }
        catch (error) { next(error); }
    });
    router.post("/models", async (request, response, next) => {
        try {
            const input = modelInput.parse(request.body); const actor = (request as unknown as AuthenticatedRequest).auth;
            input.rmbCost = getApimartImageCost(input.providerId, input.modelId)?.rmbPerImage ?? input.rmbCost;
            const model = await withTransaction(db, async client => {
                const result = await client.query(`INSERT INTO model_configs(provider_id,workflow_config_id,replacement_model_config_id,name,model_id,capabilities,credit_cost,rmb_cost,concurrency_limit,enabled,created_by)
                    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [input.providerId, input.workflowConfigId ?? null, input.replacementModelConfigId ?? null, input.name, input.modelId, input.capabilities, input.creditCost, input.rmbCost, input.concurrencyLimit, input.enabled, actor.id]);
                const saved = (await client.query(`SELECT ${modelSelect} FROM model_configs m JOIN providers p ON p.id=m.provider_id LEFT JOIN workflow_configs w ON w.id=m.workflow_config_id WHERE m.id=$1`, [result.rows[0].id])).rows[0];
                await writeAudit(client, { actor, action: "model.created", targetType: "model", targetId: saved.id, result: "success", detail: { modelId: input.modelId }, ip: request.ip });
                return saved;
            });
            response.status(201).json({ model: presentAdminModel(model) });
        } catch (error) { next(error); }
    });
    router.patch("/models/:id", async (request, response, next) => {
        try {
            const input = modelUpdate.parse(request.body); const actor = (request as unknown as AuthenticatedRequest).auth;
            const model = await withTransaction(db, async client => {
                const current = await client.query(`SELECT ${modelSelect} FROM model_configs m JOIN providers p ON p.id=m.provider_id LEFT JOIN workflow_configs w ON w.id=m.workflow_config_id WHERE m.id=$1 FOR UPDATE OF m`, [request.params.id]);
                if (!current.rows[0]) return null;
                const value = { ...current.rows[0], ...input };
                value.rmbCost = getApimartImageCost(value.providerId, value.modelId)?.rmbPerImage ?? value.rmbCost;
                await assertValidModelReplacement(client, request.params.id, value.replacementModelConfigId ?? null);
                await client.query(`UPDATE model_configs SET provider_id=$1,workflow_config_id=$2,replacement_model_config_id=$3,name=$4,model_id=$5,capabilities=$6,credit_cost=$7,rmb_cost=$8,concurrency_limit=$9,enabled=$10,updated_at=now() WHERE id=$11`,
                    [value.providerId, value.workflowConfigId ?? null, value.replacementModelConfigId ?? null, value.name, value.modelId, value.capabilities, value.creditCost, value.rmbCost, value.concurrencyLimit, value.enabled, request.params.id]);
                if (["modelId", "providerId", "workflowConfigId"].some(key => value[key] !== current.rows[0][key])) {
                    await client.query("UPDATE image_generation_defaults SET model_options=model_options-$1::text,updated_at=now() WHERE model_options ? $1::text", [request.params.id]);
                }
                const saved = (await client.query(`SELECT ${modelSelect} FROM model_configs m JOIN providers p ON p.id=m.provider_id LEFT JOIN workflow_configs w ON w.id=m.workflow_config_id WHERE m.id=$1`, [request.params.id])).rows[0];
                await writeAudit(client, { actor, action: "model.updated", targetType: "model", targetId: saved.id, result: "success", detail: { fields: Object.keys(input) }, ip: request.ip });
                return saved;
            });
            if (!model) { response.status(404).json({ error: "NOT_FOUND", message: "模型不存在" }); return; }
            response.json({ model: presentAdminModel(model) });
        } catch (error) { next(error); }
    });

    router.get("/tool-configurations", async (_request, response, next) => {
        try {
            const rows = (await db.query(`SELECT t.tool_key AS "toolKey",t.model_config_id AS "modelConfigId",t.enabled,
                t.credit_cost_override AS "creditCostOverride",t.rmb_cost_override::float8 AS "rmbCostOverride",t.configuration_version AS "configurationVersion",t.allow_raw_prompt AS "allowRawPrompt",
                m.name AS "modelName",m.model_id AS "modelId",m.capabilities,m.credit_cost AS "modelCreditCost",
                m.rmb_cost::float8 AS "modelRmbCost",m.enabled AS "modelEnabled",p.id AS "providerId",p.name AS "providerName",
                p.protocol,p.base_url AS "baseUrl",p.enabled AS "providerEnabled",(p.encrypted_credentials IS NOT NULL) AS "hasCredentials",
                m.workflow_config_id AS "workflowConfigId",w.name AS "workflowName",w.enabled AS "workflowEnabled"
                FROM tool_api_configurations t LEFT JOIN model_configs m ON m.id=t.model_config_id
                LEFT JOIN providers p ON p.id=m.provider_id LEFT JOIN workflow_configs w ON w.id=m.workflow_config_id`)).rows as Array<Record<string, unknown>>;
            const prices = (await db.query(`SELECT operation_type AS "operationType",credits,rmb_cost::float8 AS "rmbCost",version
                FROM pricing_rule_versions WHERE status='published'`)).rows as Array<Record<string, unknown>>;
            response.json({ tools: applyDefaultChatModel(toolDefinitions.map((definition) => ({
                ...definition,
                ...(rows.find((row) => row.toolKey === definition.toolKey) || { modelConfigId: null, enabled: definition.toolKey !== "layer-studio", creditCostOverride: null, rmbCostOverride: null, configurationVersion: 0, allowRawPrompt: false }),
                capabilities: definition.capabilities,
                price: prices.find((price) => price.operationType === definition.operationType) || null,
            }))).map(tool => {
                const identity: Record<string, unknown> = tool;
                const imageCost = getApimartImageCost(identity.providerId, identity.modelId);
                return imageCost ? { ...tool, imageCost, modelRmbCost: imageCost.rmbPerImage } : tool;
            }) });
        } catch (error) { next(error); }
    });
    router.put("/tool-configurations/:toolKey", async (request, response, next) => {
        try {
            const selectedTool = toolKey.parse(request.params.toolKey);
            const input = toolConfigurationInput.parse(request.body);
            if (selectedTool !== "video") input.allowRawPrompt = false;
            // The canvas slot owns its price and switch, never a second LLM selection.
            if (selectedTool === "canvas-chat") input.modelConfigId = null;
            const definition = toolDefinitions.find((item) => item.toolKey === selectedTool)!;
            if (input.modelConfigId) {
                const model = await db.query<{ modelId: string; capabilities: string[]; protocol: string; workflowConfigId: string | null }>(`SELECT m.model_id AS "modelId",m.capabilities,p.protocol,m.workflow_config_id AS "workflowConfigId" FROM model_configs m JOIN providers p ON p.id=m.provider_id WHERE m.id=$1`, [input.modelConfigId]);
                if (!model.rows[0]) { response.status(400).json({ error: "MODEL_NOT_FOUND", message: "所选模型不存在" }); return; }
                if (!layerStudioBindingValid(selectedTool, model.rows[0])) {
                    response.status(400).json({ error: "TOOL_MODEL_MISMATCH", message: "所选模型不支持当前工具；图层须绑定直接图像模型，豆包生图不支持蒙版" }); return;
                }
                if (selectedTool === "midjourney-blend" && model.rows[0].modelId !== "midjourney-blend") {
                    response.status(400).json({ error: "TOOL_MODEL_MISMATCH", message: "MJ 多图融合板块仅支持 Midjourney Blend 模型" }); return;
                }
                if (!definition.capabilities.some((capability) => model.rows[0]!.capabilities.includes(capability))) {
                    response.status(400).json({ error: "MODEL_CAPABILITY_MISMATCH", message: `所选模型不支持${definition.label}` }); return;
                }
            }
            const actor = (request as unknown as AuthenticatedRequest).auth;
            const saved = await withTransaction(db, async client => {
                const result = await client.query(`INSERT INTO tool_api_configurations(tool_key,model_config_id,enabled,updated_by,credit_cost_override,rmb_cost_override,allow_raw_prompt)
                    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tool_key) DO UPDATE SET model_config_id=EXCLUDED.model_config_id,
                    enabled=EXCLUDED.enabled,credit_cost_override=EXCLUDED.credit_cost_override,rmb_cost_override=EXCLUDED.rmb_cost_override,allow_raw_prompt=EXCLUDED.allow_raw_prompt,
                    configuration_version=tool_api_configurations.configuration_version+1,updated_by=EXCLUDED.updated_by,updated_at=now()
                    RETURNING tool_key AS "toolKey",model_config_id AS "modelConfigId",enabled,credit_cost_override AS "creditCostOverride",
                    rmb_cost_override::float8 AS "rmbCostOverride",configuration_version AS "configurationVersion",updated_at AS "updatedAt",allow_raw_prompt AS "allowRawPrompt"`,
                    [selectedTool, input.modelConfigId, input.enabled, actor.id, input.creditCostOverride, input.rmbCostOverride, input.allowRawPrompt]);
                await writeAudit(client, { actor, action: "tool_api_configuration.updated", targetType: "tool", targetId: selectedTool, result: "success", detail: input, ip: request.ip });
                return selectedTool === "canvas-chat"
                    ? { ...result.rows[0], modelConfigId: (await readToolConfiguration(client, DEFAULT_CHAT_MODEL_TOOL_KEY)).modelConfigId }
                    : result.rows[0];
            });
            response.json({ tool: saved });
        } catch (error) { next(error); }
    });

    router.get("/prices", async (_request, response, next) => {
        try { response.json({ prices: (await db.query(`SELECT id,operation_type AS "operationType",label,credits,rmb_cost::float8 AS "rmbCost",version,status,created_at AS "createdAt",published_at AS "publishedAt" FROM pricing_rule_versions ORDER BY operation_type,version DESC`)).rows }); }
        catch (error) { next(error); }
    });
    router.post("/prices", async (request, response, next) => {
        try {
            const input = priceInput.parse(request.body); const actor = (request as unknown as AuthenticatedRequest).auth;
            const price = await withTransaction(db, async client => {
                const result = await client.query(`INSERT INTO pricing_rule_versions(operation_type,label,credits,rmb_cost,version,status,created_by)
                    SELECT $1,$2,$3,$4,COALESCE(MAX(version),0)+1,'draft',$5 FROM pricing_rule_versions WHERE operation_type=$1 RETURNING id,operation_type AS "operationType",label,credits,rmb_cost::float8 AS "rmbCost",version,status`,
                    [input.operationType, input.label, input.credits, input.rmbCost, actor.id]);
                await writeAudit(client, { actor, action: "price.draft_created", targetType: "price", targetId: result.rows[0].id, result: "success", detail: input, ip: request.ip });
                return result.rows[0];
            });
            response.status(201).json({ price });
        } catch (error) { next(error); }
    });
    router.post("/prices/:id/test", async (request, response, next) => {
        try {
            const actor = (request as unknown as AuthenticatedRequest).auth;
            const changed = await withTransaction(db, async client => {
                const result = await client.query("UPDATE pricing_rule_versions SET status='testing' WHERE id=$1 AND status='draft' RETURNING id", [request.params.id]);
                if (!result.rows[0]) return false;
                await writeAudit(client, { actor, action: "price.testing", targetType: "price", targetId: request.params.id, result: "success", ip: request.ip });
                return true;
            });
            if (!changed) { response.status(409).json({ error: "INVALID_STATE", message: "只有草稿价格可以进入测试" }); return; }
            response.status(204).end();
        } catch (error) { next(error); }
    });
    router.post("/prices/:id/publish", async (request, response, next) => {
        try {
            const actor = (request as unknown as AuthenticatedRequest).auth;
            const changed = await withTransaction(db, async client => {
                const target = await client.query<{ operation_type: string }>("SELECT operation_type FROM pricing_rule_versions WHERE id=$1 AND status IN ('draft','testing') FOR UPDATE", [request.params.id]);
                if (!target.rows[0]) return false;
                await client.query("UPDATE pricing_rule_versions SET status='retired' WHERE operation_type=$1 AND status='published'", [target.rows[0].operation_type]);
                await client.query("UPDATE pricing_rule_versions SET status='published',published_at=now() WHERE id=$1", [request.params.id]);
                await writeAudit(client, { actor, action: "price.published", targetType: "price", targetId: request.params.id, result: "success", detail: { operationType: target.rows[0].operation_type }, ip: request.ip });
                return true;
            });
            if (!changed) { response.status(409).json({ error: "INVALID_STATE", message: "该价格版本不能发布" }); return; }
            response.status(204).end();
        } catch (error) { next(error); }
    });
    router.use(configurationErrorHandler);
    return router;
}

export function createPublicModelRouter(db: Database, creditPolicy: boolean | (() => Promise<boolean>) = true) {
    const router = Router();
    router.get("/", async (request, response, next) => {
        try {
            const creditsEnabled = typeof creditPolicy === "function" ? await creditPolicy() : creditPolicy;
            const [models, prices, tools, featuredIds, defaults] = await Promise.all([
                db.query(`SELECT m.id,m.public_number AS "publicNumber",m.name,m.model_id AS "modelId",m.workflow_config_id AS "workflowConfigId",m.capabilities,m.credit_cost AS "creditCost",m.rmb_cost::float8 AS "rmbCost",p.id AS "providerId",p.protocol,p.name AS "providerName",p.base_url AS "providerBaseUrl",(p.encrypted_credentials IS NOT NULL) AS "hasCredentials" FROM model_configs m JOIN providers p ON p.id=m.provider_id LEFT JOIN workflow_configs w ON w.id=m.workflow_config_id WHERE m.enabled=true AND p.enabled=true AND (m.workflow_config_id IS NULL OR w.enabled=true) ORDER BY m.public_number NULLS LAST,m.name`),
                db.query(`SELECT operation_type AS "operationType",label,credits,rmb_cost::float8 AS "rmbCost",version FROM pricing_rule_versions WHERE status='published' ORDER BY operation_type`),
                db.query(`SELECT t.tool_key AS "toolKey",t.model_config_id AS "modelConfigId",t.enabled,
                    t.credit_cost_override AS "creditCostOverride",t.rmb_cost_override::float8 AS "rmbCostOverride",t.configuration_version AS "configurationVersion",t.allow_raw_prompt AS "allowRawPrompt"
                    FROM tool_api_configurations t`),
                readFeaturedModelIds(db),
                readImageGenerationDefaults(db),
            ]);
            const role = (request as AuthenticatedRequest).auth?.role;
            const effectiveTools = applyDefaultChatModel(toolDefinitions.map(definition => ({
                ...definition,
                ...(tools.rows.find(tool => tool.toolKey === definition.toolKey) ?? { modelConfigId: null, enabled: definition.toolKey !== "layer-studio", creditCostOverride: null, rmbCostOverride: null, configurationVersion: 0, allowRawPrompt: false }),
                ...(!creditsEnabled ? { creditCostOverride: 0 } : {}),
            })));
            const presentedModels = applyModelPresentation(models.rows, featuredIds);
            const selectedModels = selectCreativeModels(presentedModels);
            const selectedIds = new Set(selectedModels.map(model => model.id));
            const boundIds = new Set(effectiveTools.filter(tool => tool.enabled && tool.modelConfigId).map(tool => tool.modelConfigId));
            if (presentedModels.some(model => model.id === defaults.defaultModelConfigId && isGeneralImageDefaultCandidate(model))) boundIds.add(defaults.defaultModelConfigId);
            selectedModels.push(...presentedModels.filter(model => model.modelId !== LAYER_STUDIO_MODEL_ID && boundIds.has(model.id) && !selectedIds.has(model.id)));
            const defaultModelId = getDefaultImageModelId(selectedModels, defaults.defaultModelConfigId);
            response.json({ models: selectedModels.map(model => presentPublicModel({
                ...model, creditCost: creditsEnabled ? model.creditCost : 0, isDefaultImageModel: model.id === defaultModelId,
                imageDefaults: isGeneralImageDefaultCandidate(model) ? defaults.modelOptions[String(model.id)] : undefined,
            }, role)), prices: prices.rows.map(price => ({ ...price, credits: creditsEnabled ? price.credits : 0 })), tools: effectiveTools });
        } catch (error) { next(error); }
    });
    return router;
}
