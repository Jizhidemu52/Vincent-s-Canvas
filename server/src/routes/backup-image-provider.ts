import { Router } from "express";
import { z } from "zod";
import { backupImageBaseUrl, backupImageModels, backupImageProviderId } from "../../../shared/backup-image-models";
import { MARK_IMAGE_PROVIDER_ID } from "../../../shared/mark-image-models";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import type { Database } from "../db";
import { withTransaction } from "../db-transaction";
import { encryptSecret } from "../security";
import type { AuthenticatedRequest } from "../types";

const updateInput = z.object({
  apiKey: z.string().trim().min(1).max(10_000).optional(),
  enabledModelIds: z.array(z.string()).max(backupImageModels.length),
}).strict();

async function backupSettings(db: Pick<Database, "query">) {
  const { rows } = await db.query<{ modelId: string; providerId: string; enabled: boolean; configured: boolean }>(
    `SELECT p.id AS "providerId",p.encrypted_credentials IS NOT NULL AS configured,m.model_id AS "modelId",m.enabled
     FROM providers p LEFT JOIN model_configs m ON m.provider_id=p.id WHERE p.id=$1`,
    [backupImageProviderId],
  );
  return {
    configured: rows.some(row => row.configured),
    models: backupImageModels.map(model => ({ ...model, enabled: rows.some(
      row => row.modelId === model.modelId && row.enabled,
    ) })),
  };
}

async function supportsModels(key: string, models: readonly string[]) {
  const response = await fetch(`${backupImageBaseUrl}/models`, {
    headers: { authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return false;
  }
  const payload = await response.json() as { data?: { id?: string }[] };
  return Array.isArray(payload.data) && models.every(id => payload.data!.some(item => item.id === id));
}

export function createBackupImageProviderRouter(db: Database, config: AppConfig) {
  const router = Router();
  router.get("/", async (_request, response, next) => {
    try { response.set("Cache-Control", "no-store").json(await backupSettings(db)); }
    catch (error) { next(error); }
  });
  router.put("/", async (request, response, next) => {
    try {
      const input = updateInput.parse(request.body);
      const models = backupImageModels;
      const enabled = new Set(input.enabledModelIds);
      if ([...enabled].some(id => !models.some(model => model.modelId === id))) {
        response.status(400).json({ error: "BACKUP_IMAGE_INVALID_MODELS" }); return;
      }
      const encryptionKey = config.PROVIDER_ENCRYPTION_KEY;
      if (!encryptionKey) { response.status(503).json({ error: "SECRET_KEY_NOT_CONFIGURED" }); return; }
      if (input.apiKey && !await supportsModels(input.apiKey, models.map(model => model.modelId)).catch(() => false)) {
        response.status(400).json({ error: "BACKUP_IMAGE_MODELS_UNAVAILABLE" }); return;
      }
      const providerId = backupImageProviderId;
      const actor = (request as AuthenticatedRequest).auth;
      const saved = await withTransaction(db, async client => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [providerId]);
        const existing = (await client.query<{ configured: boolean }>(
          "SELECT encrypted_credentials IS NOT NULL AS configured FROM providers WHERE id=$1 FOR UPDATE", [providerId],
        )).rows[0];
        if (!existing?.configured && !input.apiKey) return false;
        const encrypted = input.apiKey ? encryptSecret(JSON.stringify({ apiKey: input.apiKey }), encryptionKey) : null;
        await client.query(`INSERT INTO providers(id,name,protocol,base_url,enabled,encrypted_credentials,created_by)
          VALUES($1,$2,'openai',$3,true,$4,$5) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,
          protocol=EXCLUDED.protocol,base_url=EXCLUDED.base_url,enabled=true,
          encrypted_credentials=COALESCE(EXCLUDED.encrypted_credentials,providers.encrypted_credentials),updated_at=now()`,
        [providerId, "88API · GPT-Adobe 生图", backupImageBaseUrl, encrypted, actor.id]);
        for (const model of models) {
          await client.query(`INSERT INTO model_configs(id,provider_id,name,model_id,capabilities,credit_cost,rmb_cost,concurrency_limit,enabled,created_by)
            VALUES($1,$2,$3,$4,ARRAY['generate','edit','batch']::text[],
              COALESCE((SELECT credit_cost FROM model_configs WHERE provider_id=$7 AND model_id=$4),0),0,2,$5,$6)
            ON CONFLICT(provider_id,model_id) DO UPDATE SET enabled=EXCLUDED.enabled,updated_at=now()`,
          [model.id, providerId, model.name, model.modelId, enabled.has(model.modelId), actor.id, MARK_IMAGE_PROVIDER_ID]);
        }
        await writeAudit(client, { actor, action: "backup_image.configured", targetType: "provider", targetId: providerId,
          result: "success", detail: { credentialsChanged: Boolean(input.apiKey), enabledModelIds: [...enabled] }, ip: request.ip });
        return true;
      });
      if (!saved) { response.status(400).json({ error: "BACKUP_IMAGE_KEY_REQUIRED" }); return; }
      response.set("Cache-Control", "no-store").json(await backupSettings(db));
    } catch (error) { next(error); }
  });
  return router;
}
