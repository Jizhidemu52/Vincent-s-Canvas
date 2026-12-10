import { randomUUID } from "node:crypto";
import express, { Router, type Response } from "express";
import { z } from "zod";
import type { PoolClient } from "pg";

import {
  AssetEventError,
  listAssetEvents,
  recordAssetEvent,
  reverseAssetEvent,
  projectAssetEvents,
  type AssetEventRecord,
  type AssetEventType,
} from "../asset-events";
import { writeAudit } from "../audit";
import { assetMetadataSchema } from "../asset-metadata";
import { assertCanvasOwner, CanvasDocumentError } from "../canvas-document";
import { imageResultVariantIds, ImageResultVariantsError, resolveImageResultVariants, type ImageResultAsset } from "../image-result-variants";
import type { Database } from "../db";
import { ObjectStorage } from "../object-storage";
import { requireRole } from "../rbac";
import type { AuthenticatedRequest, SessionUser } from "../types";
import { recraftTools } from "../../../shared/recraft-tools";
import { allowedAssetMimeTypes, normalizeAssetMime, validateAssetUpload, AssetMediaError, streamAssetContent } from "../asset-delivery";
import { assetBatchSchema, assetListMetadataFields, assetPage, parseAssetListQuery } from "../asset-query";
import { scheduleAssetThumbnails } from "../asset-thumbnails";
import { hashAssetContent, requestedContentHash } from "../asset-content-hash";
import { AssetObjectError, isMissingAssetObject } from "../asset-object-error";
import { VideoPreviewError, type AssetVideoPreviewService, type VideoPlaybackAsset } from "../asset-video-preview";
import { archiveLocalProcessing, assertLocalProcessingUploadInput, listLocalProcessing, LocalProcessingError, reserveLocalProcessingUpload } from "../local-processing";

import { isCompanyLibrarySource,isTryoutLibrarySource,ordinaryAsset,personalAssetAccess } from "../tryout-private-assets";

const createSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  mimeType: z.string().min(1).max(120).transform(normalizeAssetMime).refine(value => allowedAssetMimeTypes.has(value), "不支持的文件类型"),
  byteSize: z.number().int().min(1).max(200 * 1024 * 1024),
  kind: z.enum(["image", "video", "text", "other"]).default("image"),
  projectId: z.string().uuid().nullish(),
  clientReferenceId: z.string().trim().min(8).max(160).optional(),
  localProcessingOperationId: z.string().uuid().transform(value => value.toLowerCase()).optional(),
  repairAssetId: z.string().uuid().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});
const shareSchema = z.object({ scope: z.enum(["department", "project", "user"]), targetId: z.string().uuid() });
const eventSchema = z.object({
  eventType: z.enum([
    "asset.candidate_added", "asset.project_added", "asset.edited", "asset.reused",
    "asset.downloaded", "asset.exported", "asset.adopted", "asset.delivered",
    "asset.pending", "asset.rejected",
  ]),
  idempotencyKey: z.string().trim().min(8).max(160),
  projectId: z.string().uuid().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
}).superRefine((input, context) => {
  if (input.eventType === "asset.project_added" && !input.projectId) context.addIssue({ code: "custom", path: ["projectId"], message: "加入正式项目时必须选择项目" });
});
const receiptSchema = z.object({ idempotencyKey: z.string().trim().min(8).max(160), filename: z.string().trim().max(255).optional() });
const visibilitySchema = z.object({ visibility: z.enum(["private", "company"]) });
const reverseSchema = z.object({ idempotencyKey: z.string().trim().min(8).max(160), reason: z.string().trim().min(2).max(500) });

const assetSelect = `a.id,a.owner_user_id AS "ownerUserId",u.display_name AS "ownerName",a.department_id AS "departmentId",d.name AS "departmentName",a.project_id AS "projectId",p.name AS "projectName",a.task_id AS "taskId",a.filename,a.mime_type AS "mimeType",a.byte_size::int AS "byteSize",a.kind,a.source,a.operation_type AS "operationType",a.prompt,m.name AS "modelName",a.status,a.visibility_scope AS "visibilityScope",a.metadata,a.deleted_at AS "deletedAt",a.created_at AS "createdAt"`;
const primaryImageAssetClause = `NOT (COALESCE(a.metadata->'imageResult'->>'version','')='1' AND COALESCE(a.metadata->'imageResult'->>'role','') IN ('provider-original','export'))`;
const variantAssetSelect = `a.id,a.owner_user_id AS "ownerUserId",a.task_id AS "taskId",a.filename,a.mime_type AS "mimeType",a.status,a.metadata,a.deleted_at AS "deletedAt"`;
const recraftVectorField = `EXISTS(SELECT 1 FROM tasks t WHERE t.id=a.task_id AND t.model_config_id='${recraftTools.vectorize.id}') AS "recraftVector"`;
const assetUrls = `'/api/assets/'||a.id||'/content' AS "contentUrl",CASE WHEN a.kind IN ('image','video') THEN '/api/assets/'||a.id||'/thumb?w=256' END AS "thumbnailUrl",CASE WHEN a.kind IN ('image','video') THEN '/api/assets/'||a.id||'/thumb?w=1024' END AS "previewUrl"`;
const lightAssetSelect = assetSelect.replace('a.prompt,', `(COALESCE(NULLIF(btrim(a.prompt),''),NULLIF(btrim(a.metadata->>'prompt'),''),NULLIF(btrim(a.metadata->>'recreatePath'),''),NULLIF(btrim(a.metadata->>'content'),'')) IS NOT NULL) AS "canRecreate",NULL::text AS prompt,`).replace('a.metadata,',
  `jsonb_strip_nulls(jsonb_build_object(${assetListMetadataFields.map(key => `'${key}',a.metadata->'${key}'`).join(',')})) AS metadata,`)
  .replace('a.created_at AS "createdAt"', `to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`);
const assetJoins = "FROM assets a JOIN users u ON u.id=a.owner_user_id LEFT JOIN departments d ON d.id=a.department_id LEFT JOIN projects p ON p.id=a.project_id LEFT JOIN model_configs m ON m.id=a.model_config_id";

export function accessClause(actor: SessionUser, alias = "a") {
  if (actor.role === "super_admin") return { sql: personalAssetAccess(alias,"$1"), values: [actor.id] as unknown[] };
  const values: unknown[] = [actor.id, actor.departmentId];
  if (actor.groupRole === "leader") values.push(actor.groupId);
  const leaderScope = actor.groupRole === "leader"
    ? ` OR EXISTS(SELECT 1 FROM group_memberships gm WHERE gm.group_id=$3 AND gm.user_id=${alias}.owner_user_id AND gm.effective_at<=${alias}.created_at AND (gm.ended_at IS NULL OR gm.ended_at>${alias}.created_at))`
    : "";
  return {
    sql: `${personalAssetAccess(alias,"$1")} AND (${alias}.owner_user_id=$1 OR ${alias}.visibility_scope='company' OR (${alias}.department_id=$2 AND $2::uuid IS NOT NULL AND EXISTS(SELECT 1 FROM asset_shares s WHERE s.asset_id=${alias}.id AND s.department_id=$2)) OR EXISTS(SELECT 1 FROM asset_shares s JOIN project_members pm ON pm.project_id=s.project_id WHERE s.asset_id=${alias}.id AND pm.user_id=$1) OR EXISTS(SELECT 1 FROM asset_shares s WHERE s.asset_id=${alias}.id AND s.user_id=$1)${actor.role === "department_admin" ? ` OR ${alias}.department_id=$2` : ""}${leaderScope})`,
    values,
  };
}

async function withProjections(db: Database, rows: Array<Record<string, unknown>>, light = false) {
  const ids = rows.map(row => String(row.id));
  const projections = light ? new Map<string, { projection: ReturnType<typeof projectAssetEvents> }>() : await listAssetEvents(db, ids);
  if (light && ids.length) {
    const events = await db.query<AssetEventRecord>(`SELECT id,asset_id AS "assetId",event_type AS "eventType",first_effective AS "firstEffective",source_event_id AS "sourceEventId",occurred_at AS "occurredAt" FROM asset_events WHERE asset_id=ANY($1::uuid[]) ORDER BY sequence_no`, [ids]);
    const grouped = new Map<string, AssetEventRecord[]>();
    for (const event of events.rows) { const list = grouped.get(event.assetId) || []; list.push(event); grouped.set(event.assetId, list); }
    for (const id of ids) projections.set(id, { projection: projectAssetEvents(grouped.get(id) || []) });
  }
  return rows.map((row) => ({
    ...row,
    ...(projections.get(String(row.id))?.projection ?? {
      resultStatus: "unused", usabilityScore: 0, downloadCount: 0, firstDownloadedAt: null, eventCount: 0,
    }),
  }));
}

function manageClause(actor: SessionUser) {
  return { sql: "(a.owner_user_id=$1 OR $2='super_admin' OR ($2='department_admin' AND a.department_id=$3 AND $3::uuid IS NOT NULL))", values: [actor.id, actor.role, actor.departmentId] };
}

async function listAssets(db: Database, actor: SessionUser, query: Record<string, unknown>, admin = false, trash = false) {
  const input = parseAssetListQuery(query);
  const access = trash ? manageClause(actor) : admin ? { sql: actor.role === 'department_admin' ? 'a.department_id=$1' : 'TRUE', values: actor.role === 'department_admin' ? [actor.departmentId] : [] } : accessClause(actor);
  const values: unknown[] = [...access.values];
  const where = [trash ? "a.deleted_at>now()-interval '30 days' AND a.purge_after>now() AND a.status='ready'" : 'a.deleted_at IS NULL', primaryImageAssetClause, access.sql];
  const orderColumn = trash ? 'a.deleted_at' : 'a.created_at';
  const direction = input.sort === 'oldest' ? 'ASC' : 'DESC';
  const parameter = (value: unknown) => { values.push(value); return `$${values.length}`; };
  if(admin||trash)where.push(personalAssetAccess("a",parameter(actor.id)));
  if (input.cursor) where.push(`(${orderColumn},a.id)${input.sort === 'oldest' ? '>' : '<'}(${parameter(input.cursor.time)}::timestamptz,${parameter(input.cursor.id)}::uuid)`);
  if (input.kind) where.push(`a.kind=${parameter(input.kind)}`);
  if (input.projectId) where.push(`a.project_id=${parameter(input.projectId)}::uuid`);
  if (input.ownerUserId) where.push(`a.owner_user_id=${parameter(input.ownerUserId)}::uuid`);
  if (input.tag) where.push(`a.metadata->'tags' @> ${parameter(JSON.stringify([input.tag]))}::jsonb`);
  if (input.createdFrom) where.push(`a.created_at>=${parameter(input.createdFrom)}::timestamptz`);
  if (input.createdBefore) where.push(`a.created_at<${parameter(input.createdBefore)}::timestamptz`);
  if (input.q) {
    const term = parameter(`%${input.q.replace(/[\\%_]/g, '\\$&')}%`);
    where.push(`(a.filename ILIKE ${term} OR a.metadata->>'title' ILIKE ${term} OR a.metadata->>'tags' ILIKE ${term} OR a.metadata->>'source' ILIKE ${term} OR a.metadata->>'content' ILIKE ${term} OR a.prompt ILIKE ${term})`);
  }
  const selection = trash ? lightAssetSelect.replace('a.deleted_at AS "deletedAt"', `to_char(a.deleted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "deletedAt"`) : lightAssetSelect;
  const result = await db.query<{ id: string; createdAt: string; deletedAt: string }>(`SELECT ${selection},a.purge_after AS "purgeAfter",${trash ? 'NULL::text AS "contentUrl",NULL::text AS "thumbnailUrl",NULL::text AS "previewUrl"' : assetUrls} ${assetJoins} WHERE ${where.join(' AND ')} ORDER BY ${orderColumn} ${direction},a.id ${direction} LIMIT ${parameter(input.limit + 1)}`, values);
  const page = assetPage(result.rows, input.limit, row => trash ? row.deletedAt : row.createdAt);
  return { ...page, assets: await withProjections(db, page.assets, true) };
}

function sendAssetEventError(response: Response, error: unknown) {
  if (!(error instanceof AssetEventError)) return false;
  response.status(error.status).json({ error: error.code, message: error.message });
  return true;
}

type UploadAsset = { id: string; status: string; object_key: string; mime_type: string; byte_size: number; content_sha256: string | null; metadata: Record<string, unknown> };
const uploadAssetFields = "id,status,object_key,mime_type,byte_size,content_sha256,metadata";

function sendAssetObjectError(response: Response, error: AssetObjectError) {
  response.set("X-Canvas-Asset-Error", error.code);
  response.status(error.status).json({ error: error.code, message: error.message });
}

async function assetObjectMissing(storage: ObjectStorage, objectKey: string) {
  try { await storage.head(objectKey, { abortSignal: AbortSignal.timeout(5_000) }); return false; }
  catch (error) {
    if (isMissingAssetObject(error)) return true;
    throw new AssetObjectError(false);
  }
}

async function respondReusedUpload(response: Response, storage: ObjectStorage, asset: UploadAsset, input: z.infer<typeof createSchema>) {
  if (asset.status !== "ready") {
    response.status(201).json({ assetId: asset.id, uploadUrl: `/api/assets/${asset.id}/upload`, reused: true });
    return;
  }
  if (!await assetObjectMissing(storage, asset.object_key)) {
    response.status(201).json({ assetId: asset.id, uploadUrl: null, reused: true });
    return;
  }
  // A client-provided hash alone cannot authorize changing a historical asset.
  if (!asset.content_sha256 || asset.content_sha256 !== requestedContentHash(input.metadata)
    || Number(asset.byte_size) !== input.byteSize || normalizeAssetMime(asset.mime_type) !== input.mimeType) {
    sendAssetObjectError(response, new AssetObjectError(true));
    return;
  }
  response.status(201).json({ assetId: asset.id, uploadUrl: `/api/assets/${asset.id}/upload?repair=1`, reused: true });
}

export function createAssetsRouter(db: Database, storage: ObjectStorage, playback?: AssetVideoPreviewService) {
  const router = Router();
  // Every response must be checked against the current employee, including
  // original-media reads immediately after switching identities in a browser.
  router.use((_request, response, next) => { response.set("Cache-Control", "private, no-store"); next(); });

  router.get("/", async (request, response, next) => {
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      response.json(await listAssets(db, actor, request.query));
    } catch (error) { next(error); }
  });

  router.get("/local-processing", async (request, response, next) => {
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      assertCanvasOwner(request.get("X-Canvas-Owner-Id"), actor.id);
      response.json(await listLocalProcessing(db, actor, request.query));
    } catch (error) {
      if (error instanceof CanvasDocumentError) response.status(error.status).json({ error: error.code, message: error.message });
      else next(error);
    }
  });

  router.post("/local-processing", async (request, response, next) => {
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      assertCanvasOwner(request.get("X-Canvas-Owner-Id"), actor.id);
      const result = await archiveLocalProcessing(db, storage, actor, request.body);
      if (!result.reused) scheduleAssetThumbnails(db, storage, result.record.outputAssetId);
      response.status(result.reused ? 200 : 201).json(result);
    } catch (error) {
      if (error instanceof LocalProcessingError || error instanceof CanvasDocumentError)
        response.status(error.status).json({ error: error.code, message: error.message });
      else if (error instanceof AssetObjectError) sendAssetObjectError(response, error);
      else next(error);
    }
  });

  router.get('/summary', async (request, response, next) => {
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const access = accessClause(actor);
      const [page, count] = await Promise.all([
        listAssets(db, actor, { limit: 12 }),
        db.query<{ total: number }>(`SELECT count(*)::int AS total FROM assets a WHERE a.deleted_at IS NULL AND ${primaryImageAssetClause} AND ${access.sql}`, access.values),
      ]);
      response.json({ ...page, total: count.rows[0]?.total || 0 });
    } catch (error) { next(error); }
  });

  router.get('/trash', async (request, response, next) => {
    try { response.json(await listAssets(db, (request as unknown as AuthenticatedRequest).auth, request.query, false, true)); }
    catch (error) { next(error); }
  });

  router.post('/:id/restore', async (request, response, next) => {
    let client: PoolClient | undefined;
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const id = z.string().uuid().parse(request.params.id);
      const access = manageClause(actor);
      const values = [...access.values, id];
      const result = await db.query<{ objectKey: string; deletedAt: string; restorable: boolean }>(
        `SELECT a.object_key AS "objectKey",a.deleted_at::text AS "deletedAt",(a.deleted_at>now()-interval '30 days' AND a.purge_after>now()) AS restorable FROM assets a WHERE ${access.sql} AND a.id=$4 AND a.deleted_at IS NOT NULL AND a.status='ready'`, values);
      const asset = result.rows[0];
      if (!asset) { response.status(404).json({ error: 'NOT_FOUND', message: '已删除素材不存在或无权恢复' }); return; }
      if (!asset.restorable) { response.status(410).json({ error: 'RESTORE_EXPIRED', message: '素材已超过 30 天恢复期限' }); return; }
      // Check object existence without retaining a database transaction across S3 I/O.
      try { await storage.head(asset.objectKey, { abortSignal: AbortSignal.timeout(5_000) }); }
      catch (error) {
        const storageError = error as { name?: string; $metadata?: { httpStatusCode?: number } };
        const missing = storageError.$metadata?.httpStatusCode === 404 || ['NotFound', 'NoSuchKey'].includes(storageError.name || '');
        response.status(missing ? 410 : 503).json({ error: missing ? 'ORIGINAL_MISSING' : 'STORAGE_UNAVAILABLE', message: missing ? '原始文件已清理，无法恢复' : '暂时无法验证原始文件，请稍后重试' }); return;
      }
      client = await db.connect();
      await client.query('BEGIN');
      const restored = await client.query<{ department_id: string | null }>(
        `UPDATE assets a SET deleted_at=NULL,purge_after=NULL WHERE ${access.sql} AND a.id=$4 AND a.deleted_at=$5::timestamptz AND a.object_key=$6 AND a.status='ready' AND a.deleted_at>now()-interval '30 days' AND a.purge_after>now() RETURNING a.department_id`, [...values, asset.deletedAt, asset.objectKey]);
      if (!restored.rows[0]) { await client.query('ROLLBACK'); response.status(409).json({ error: 'RESTORE_CHANGED', message: '素材状态已变化，请刷新后重试' }); return; }
      await writeAudit(client, { actor, action: 'asset.restored', targetType: 'asset', targetId: id, departmentId: restored.rows[0].department_id, result: 'success', ip: request.ip });
      await client.query('COMMIT');
      response.status(204).end();
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => undefined);
      if ((error as { code?: string }).code === '23505') response.status(409).json({ error: 'RESTORE_CONFLICT', message: '已有同一来源的有效素材，无法重复恢复' });
      else next(error);
    } finally { client?.release(); }
  });

  router.post("/upload-request", async (request, response, next) => {
    try {
      const input = createSchema.parse(request.body);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      if (request.get("X-Canvas-Owner-Id") !== undefined) assertCanvasOwner(request.get("X-Canvas-Owner-Id"), actor.id);
      assertLocalProcessingUploadInput(input);
      if(isTryoutLibrarySource(input.metadata.source)){
        if(isCompanyLibrarySource(input.metadata.source)&&actor.role!=="super_admin"){response.sendStatus(403);return;}
        if("curatorAnalysis" in input.metadata||"companyPreset" in input.metadata){response.sendStatus(400);return;}
        assertCanvasOwner(request.get("X-Canvas-Owner-Id"),actor.id);
        if(input.kind!=="image"||!input.mimeType.startsWith("image/")||input.projectId||input.localProcessingOperationId){response.status(400).json({message:"个人样图必须是独立的图片素材"});return;}
      }
      if (!storage.configured) {
        response.status(503).json({ error: "STORAGE_NOT_CONFIGURED", message: "公司对象存储尚未配置" });
        return;
      }
      if (input.localProcessingOperationId) {
        assertCanvasOwner(request.get("X-Canvas-Owner-Id"), actor.id);
        const reservation = await reserveLocalProcessingUpload(db, actor, { ...input, localProcessingOperationId: input.localProcessingOperationId });
        if (reservation.reused) await respondReusedUpload(response, storage, reservation.asset, input);
        else response.status(201).json({ assetId: reservation.asset.id, uploadUrl: `/api/assets/${reservation.asset.id}/upload` });
        return;
      }
      if (input.projectId) {
        const project = await db.query(
          `SELECT p.id FROM projects p WHERE p.id=$1 AND (p.owner_user_id=$2
           OR EXISTS(SELECT 1 FROM project_members pm WHERE pm.project_id=p.id AND pm.user_id=$2))`,
          [input.projectId, actor.id],
        );
        if (!project.rows[0]) {
          response.status(403).json({ error: "PROJECT_FORBIDDEN", message: "无权将素材加入此项目" });
          return;
        }
      }
      if (input.repairAssetId) {
        const existing = await db.query<UploadAsset>(
          `SELECT ${uploadAssetFields} FROM assets WHERE id=$1 AND owner_user_id=$2 AND status='ready' AND deleted_at IS NULL`,
          [input.repairAssetId, actor.id],
        );
        const asset = existing.rows[0];
        if (!asset) { response.status(404).json({ error: "NOT_FOUND", message: "素材不存在或无权补传" }); return; }
        if (!asset.content_sha256 || asset.content_sha256 !== requestedContentHash(input.metadata)
          || Number(asset.byte_size) !== input.byteSize || normalizeAssetMime(asset.mime_type) !== input.mimeType) {
          response.status(409).json({ error: "ASSET_REPAIR_MISMATCH", message: "本地文件与原素材的大小、类型或已验证 SHA256 不一致，不能补传" });
          return;
        }
        await respondReusedUpload(response, storage, asset, input);
        return;
      }
      if (input.clientReferenceId) {
        const existing = await db.query<UploadAsset>(
          `SELECT ${uploadAssetFields} FROM assets WHERE owner_user_id=$1 AND client_reference_id=$2 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`,
          [actor.id, input.clientReferenceId],
        );
        const asset = existing.rows[0];
        if (asset) {
          await respondReusedUpload(response, storage, asset, input);
          return;
        }
      }
      const contentHash = requestedContentHash(input.metadata);
      if (contentHash && input.kind === "image" && !input.projectId && !isTryoutLibrarySource(input.metadata.source)) {
        const existing = await db.query<UploadAsset>(
          `SELECT ${uploadAssetFields} FROM assets WHERE ${ordinaryAsset("assets")} AND owner_user_id=$1 AND content_sha256=$2 AND byte_size=$3 AND kind='image' AND status='ready' AND deleted_at IS NULL ORDER BY created_at,id LIMIT 1`,
          [actor.id, contentHash, input.byteSize],
        );
        if (existing.rows[0]) {
          await respondReusedUpload(response, storage, existing.rows[0], input);
          return;
        }
      }
      const id = randomUUID();
      const safe = input.filename.replace(/[^A-Za-z0-9._-]/g, "_");
      const key = `users/${actor.id}/${id}/${safe}`;
      await db.query(
        `INSERT INTO assets(id,owner_user_id,department_id,project_id,object_key,filename,mime_type,byte_size,kind,client_reference_id,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, actor.id, actor.departmentId, input.projectId ?? null, key, input.filename, input.mimeType, input.byteSize, input.kind, input.clientReferenceId ?? null, JSON.stringify(input.metadata)],
      );
      response.status(201).json({ assetId: id, uploadUrl: `/api/assets/${id}/upload` });
    } catch (error) {
      if (error instanceof CanvasDocumentError || error instanceof LocalProcessingError) response.status(error.status).json({ error: error.code, message: error.message });
      else if (error instanceof AssetObjectError) sendAssetObjectError(response, error);
      else next(error);
    }
  });

  router.put("/:id/upload", async (request, response, next) => {
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      if (request.get("X-Canvas-Owner-Id") !== undefined) assertCanvasOwner(request.get("X-Canvas-Owner-Id"), actor.id);
      const id = z.string().uuid().parse(request.params.id);
      const repair = request.query.repair === "1";
      const result = await db.query<UploadAsset>(
        repair ? `SELECT ${uploadAssetFields} FROM assets WHERE id=$1 AND owner_user_id=$2 AND status='ready' AND content_sha256 IS NOT NULL AND deleted_at IS NULL`
          : "SELECT object_key,mime_type,byte_size,metadata FROM assets WHERE id=$1 AND owner_user_id=$2 AND status='pending' AND deleted_at IS NULL",
        [id, actor.id],
      );
      const asset = result.rows[0];
      if (!asset) {
        response.status(404).json({ error: "NOT_FOUND", message: "待上传素材不存在" });
        return;
      }
      response.locals.uploadAsset = asset;
      response.locals.repairUpload = repair;
      next();
    } catch (error) {
      if (error instanceof CanvasDocumentError) response.status(error.status).json({ error: error.code, message: error.message });
      else next(error);
    }
  }, express.raw({ type: "*/*", limit: "200mb" }), async (request, response, next) => {
    let client: PoolClient | undefined;
    try {
      const asset = response.locals.uploadAsset as UploadAsset;
      const repair = response.locals.repairUpload === true;
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const body = request.body as Buffer;
      if (!Buffer.isBuffer(body) || body.length !== Number(asset.byte_size)) {
        response.status(400).json({ error: "SIZE_MISMATCH", message: "上传文件大小与申请不一致" });
        return;
      }
      let actualMime = await validateAssetUpload(body, asset.mime_type);
      const contentHash = hashAssetContent(body);
      // The initial lookup only authorizes reading the bounded request body.
      // Serialize the object write with its ready/hash transition so a second
      // request that passed that lookup cannot overwrite an already-ready blob.
      // Do not use transaction retries around the external object-store write.
      client = await db.connect();
      await client.query("BEGIN");
      const locked = await client.query<UploadAsset>(
        repair ? `SELECT ${uploadAssetFields} FROM assets WHERE id=$1 AND owner_user_id=$2 AND status='ready' AND content_sha256 IS NOT NULL AND deleted_at IS NULL FOR UPDATE`
          : "SELECT object_key,mime_type,byte_size,metadata FROM assets WHERE id=$1 AND owner_user_id=$2 AND status='pending' AND deleted_at IS NULL FOR UPDATE",
        [request.params.id, actor.id],
      );
      const currentAsset = locked.rows[0];
      if (!currentAsset) {
        await client.query("ROLLBACK");
        response.status(404).json({ error: "NOT_FOUND", message: "待上传素材不存在" });
        return;
      }
      if (body.length !== Number(currentAsset.byte_size)) {
        await client.query("ROLLBACK");
        response.status(400).json({ error: "SIZE_MISMATCH", message: "上传文件大小与申请不一致" });
        return;
      }
      if (currentAsset.mime_type !== asset.mime_type) actualMime = await validateAssetUpload(body, currentAsset.mime_type);
      if (repair && actualMime !== normalizeAssetMime(currentAsset.mime_type)) {
        await client.query("ROLLBACK");
        response.status(415).json({ error: "ASSET_REPAIR_MISMATCH", message: "补传文件的真实媒体类型与原素材不一致" });
        return;
      }
      const expectedHash = repair ? currentAsset.content_sha256 : requestedContentHash(currentAsset.metadata);
      if (expectedHash && expectedHash !== contentHash) {
        await client.query("ROLLBACK");
        response.status(400).json({ error: "HASH_MISMATCH", message: "上传文件内容与申请的 SHA256 不一致" });
        return;
      }
      const kind = actualMime.startsWith('image/') ? 'image' : actualMime.startsWith('video/') ? 'video' : actualMime.startsWith('text/') || actualMime === 'application/json' ? 'text' : 'other';
      if (repair) {
        if (!await assetObjectMissing(storage, currentAsset.object_key)) {
          await client.query("COMMIT");
          response.status(204).end();
          return;
        }
        // No read/check race can overwrite an original restored by another writer.
        try { await storage.put(currentAsset.object_key, body, actualMime, { ifNoneMatch: "*", abortSignal: AbortSignal.timeout(30_000) }); }
        catch (error) {
          const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
          if (status !== 412) throw new AssetObjectError(false);
          await client.query("ROLLBACK");
          response.status(409).json({ error: "ASSET_REPAIR_CHANGED", message: "原文件状态已变化，请重新验证素材后重试" });
          return;
        }
        await client.query("UPDATE assets SET updated_at=now() WHERE id=$1 AND owner_user_id=$2 AND status='ready' AND deleted_at IS NULL", [request.params.id, actor.id]);
      } else {
        await storage.put(currentAsset.object_key, body, actualMime);
        await client.query("UPDATE assets SET status='ready',mime_type=$2,kind=$3,content_sha256=$4,updated_at=now() WHERE id=$1 AND owner_user_id=$5 AND status='pending' AND deleted_at IS NULL", [request.params.id, actualMime, kind, contentHash, actor.id]);
      }
      await client.query("COMMIT");
      client.release(); client = undefined;
      if (kind === 'image') scheduleAssetThumbnails(db, storage, request.params.id);
      if (repair && kind === 'video') playback?.invalidate({ id: String(request.params.id), owner_user_id: actor.id, object_key: currentAsset.object_key }, "repaired");
      response.status(204).end();
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => undefined);
      if (error instanceof CanvasDocumentError || error instanceof AssetMediaError) response.status(error.status).json({ error: error.code, message: error.message });
      else if (error instanceof AssetObjectError) sendAssetObjectError(response, error);
      else next(error);
    } finally { client?.release(); }
  });

  router.get("/:id/variants", async (request, response, next) => {
    try {
      const id = z.string().uuid().parse(request.params.id);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const access = accessClause(actor);
      const shifted = access.sql.replace(/\$(\d+)/g, (_, number) => `$${Number(number) + 1}`);
      const result = await db.query<ImageResultAsset>(
        `SELECT ${variantAssetSelect} FROM assets a WHERE a.id=$1 AND a.status='ready' AND a.deleted_at IS NULL AND ${shifted}`,
        [id, ...access.values],
      );
      const primary = result.rows[0];
      if (!primary) { response.status(404).json({ error: "NOT_FOUND", message: "素材不存在或无权访问" }); return; }
      const ids = imageResultVariantIds(primary);
      const relatedAccess = access.sql.replace(/\$(\d+)/g, (_, number) => `$${Number(number) + 3}`);
      const related = ids.length ? await db.query<ImageResultAsset>(
        `SELECT ${variantAssetSelect} FROM assets a WHERE a.id=ANY($1::uuid[]) AND a.owner_user_id=$2 AND a.task_id=$3 AND a.status='ready' AND a.deleted_at IS NULL AND ${relatedAccess}`,
        [ids, primary.ownerUserId, primary.taskId ?? null, ...access.values],
      ) : { rows: [] };
      response.json(resolveImageResultVariants(primary, related.rows));
    } catch (error) {
      if (error instanceof ImageResultVariantsError) response.status(error.status).json({ error: error.code, message: error.message });
      else next(error);
    }
  });

  router.get("/:id/playback", async (request, response, next) => {
    const controller = new AbortController();
    const cancel = () => { if (!response.writableFinished) controller.abort(); };
    request.on("aborted", cancel); response.on("close", cancel);
    try {
      const id = z.string().uuid().parse(request.params.id);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const access = accessClause(actor);
      const shifted = access.sql.replace(/\$(\d+)/g, (_, number) => `$${Number(number) + 1}`);
      const readAllowed = async () => {
        const result = await db.query<VideoPlaybackAsset>(`SELECT a.id,a.owner_user_id,a.object_key,a.filename,a.byte_size FROM assets a WHERE a.id=$1 AND a.kind='video' AND a.status='ready' AND a.deleted_at IS NULL AND ${shifted}`, [id, ...access.values]);
        if (!result.rows[0]) throw new VideoPreviewError(404, "NOT_FOUND", "视频素材不存在或无权访问");
        return result.rows[0];
      };
      const asset = await readAllowed();
      if (!playback) throw new VideoPreviewError(503, "VIDEO_PREVIEW_UNAVAILABLE", "兼容预览暂时不可用，原视频仍可下载。");
      const result = await playback.read(asset, controller.signal, request.method !== "HEAD");
      if (result.status === "pending") { response.status(202).set("Retry-After", "3").end(); return; }
      response.set("X-Canvas-Media-Width", String(result.metadata.width));
      response.set("X-Canvas-Media-Height", String(result.metadata.height));
      response.set("X-Canvas-Media-Duration-Ms", String(result.metadata.durationMs));
      await streamAssetContent(request, response, storage, { object_key: result.objectKey, mime_type: "video/mp4", filename: `${asset.filename}.playback.mp4` }, {
        cacheControl: "no-store", expectedObject: { etag: result.etag, length: result.length },
        beforeSend: async () => playback.verify(await readAllowed(), result.source, controller.signal),
      });
    } catch (error) {
      if (controller.signal.aborted || response.destroyed) return;
      if (!response.headersSent) {
        for (const header of ["X-Canvas-Media-Width", "X-Canvas-Media-Height", "X-Canvas-Media-Duration-Ms", "ETag", "Last-Modified", "Accept-Ranges", "Content-Range", "Content-Length", "Content-Type", "Content-Disposition"]) response.removeHeader(header);
      }
      if (error instanceof VideoPreviewError && !response.headersSent) response.status(error.status).json({ error: error.code, message: error.message });
      else if (error instanceof AssetObjectError && !response.headersSent) response.status(503).json({ error: "VIDEO_PREVIEW_UNAVAILABLE", message: "视频预览文件暂时不可用，原视频仍可下载。" });
      else next(error);
    } finally { request.off("aborted", cancel); response.off("close", cancel); controller.abort(); }
  });

  router.get("/:id/content", async (request, response, next) => {
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const access = accessClause(actor);
      const values = [request.params.id, ...access.values];
      const shifted = access.sql.replace(/\$(\d+)/g, (_, number) => `$${Number(number) + 1}`);
      const result = await db.query<{ object_key: string; mime_type: string; filename: string; recraftVector: boolean }>(
        `SELECT object_key,mime_type,filename,${recraftVectorField} FROM assets a WHERE a.id=$1 AND a.status='ready' AND a.deleted_at IS NULL AND ${shifted}`,
        values,
      );
      const asset = result.rows[0];
      if (!asset) { response.status(404).end(); return; }
      await streamAssetContent(request, response, storage, asset);
    } catch (error) {
      if (error instanceof AssetObjectError && !response.headersSent) sendAssetObjectError(response, error);
      else next(error);
    }
  });

  router.get('/:id/thumb', async (request, response, next) => {
    try {
      const width = z.enum(['256','1024']).default('256').parse(request.query.w);
      const scoped = request.query.usageUserId !== undefined || request.query.usageTaskId !== undefined;
      const binding = scoped ? z.object({ usageUserId: z.string().uuid(), usageTaskId: z.string().uuid() }).parse(request.query) : null;
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const access = accessClause(actor);
      const shifted = access.sql.replace(/\$(\d+)/g, (_, number) => `$${Number(number) + 1}`);
      const values: unknown[] = [request.params.id, ...access.values];
      let taskScope = '';
      if (binding) {
        values.push(binding.usageUserId, binding.usageTaskId);
        taskScope = ` AND a.owner_user_id=$${values.length - 1} AND a.task_id=$${values.length} AND EXISTS(SELECT 1 FROM tasks usage_task WHERE usage_task.id=a.task_id AND usage_task.user_id=a.owner_user_id)`;
        response.set('Cache-Control', 'no-store');
      }
      const result = await db.query<{ object_key: string; thumbnail_key: string | null; mime_type: string; filename: string; kind: string; metadata: Record<string, unknown>; recraftVector: boolean; thumbnail_attempts: number; thumbnail_lease_token: string | null }>(
        `SELECT object_key,thumbnail_${width}_key AS thumbnail_key,mime_type,filename,kind,metadata,thumbnail_attempts,thumbnail_lease_token,${recraftVectorField} FROM assets a WHERE a.id=$1 AND a.kind IN ('image','video') AND a.status='ready' AND a.deleted_at IS NULL AND ${shifted}${taskScope}`, values);
      const asset = result.rows[0];
      if (!asset) { response.status(404).end(); return; }
      if (!binding && asset.recraftVector && asset.mime_type === "image/svg+xml") { await streamAssetContent(request, response, storage, asset); return; }
      const durationMs = Number(asset.metadata?.durationMs);
      if (asset.kind === 'video' && Number.isFinite(durationMs) && durationMs > 0) response.set('X-Canvas-Media-Duration-Ms', String(durationMs));
      if (asset.thumbnail_key) {
        try {
          await streamAssetContent(request, response, storage, {
            object_key: asset.thumbnail_key, mime_type: 'image/webp', filename: asset.filename + ".thumb-" + width + ".webp",
          }, binding ? { cacheControl: 'no-store' } : {});
          return;
        } catch (error) {
          if (!(error instanceof AssetObjectError) || error.status !== 404 || binding || response.headersSent || response.destroyed) throw error;
          if (await assetObjectMissing(storage, asset.object_key)) throw error;
          const column = width === '256' ? 'thumbnail_256_key' : 'thumbnail_1024_key';
          await db.query(
            "UPDATE assets SET " + column + "=NULL,thumbnail_attempts=CASE WHEN thumbnail_lease_token IS NULL THEN 0 ELSE thumbnail_attempts END," +
            "thumbnail_retry_at=CASE WHEN thumbnail_lease_token IS NULL THEN NULL ELSE thumbnail_retry_at END " +
            "WHERE id=$1 AND object_key=$2 AND " + column + "=$3 AND status='ready' AND deleted_at IS NULL",
            [request.params.id, asset.object_key, asset.thumbnail_key],
          );
          asset.thumbnail_attempts = 0;
        }
      }
      if (!binding) scheduleAssetThumbnails(db, storage, request.params.id);
      if (binding || asset.kind === 'video' || request.query.pending === '1') {
        response.set('Cache-Control', 'no-store');
        if (asset.thumbnail_attempts >= 4 && !asset.thumbnail_lease_token) { response.status(422).end(); return; }
        response.set('Retry-After', '3').status(202).end(); return;
      }
      await streamAssetContent(request, response, storage, asset);
    } catch (error) {
      if (response.destroyed || request.aborted) return;
      if (error instanceof AssetObjectError && !response.headersSent) sendAssetObjectError(response, error);
      else next(error);
    }
  });

  router.get('/:id', async (request, response, next) => {
    try {
      const id = z.string().uuid().parse(request.params.id);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const access = accessClause(actor);
      const shifted = access.sql.replace(/\$(\d+)/g, (_, number) => `$${Number(number) + 1}`);
      const result = await db.query(`SELECT ${assetSelect},${assetUrls} ${assetJoins} WHERE a.id=$1 AND a.deleted_at IS NULL AND ${shifted}`, [id, ...access.values]);
      if (!result.rows[0]) { response.status(404).json({ error: 'NOT_FOUND', message: '素材不存在或无权访问' }); return; }
      response.json({ asset: (await withProjections(db, result.rows))[0] });
    } catch (error) { next(error); }
  });

  router.post('/batch', async (request, response, next) => {
    let client: PoolClient | undefined;
    try {
      const input = assetBatchSchema.parse(request.body);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const mutating = input.action === 'delete' || input.action === 'move-project';
      client = await db.connect();
      await client.query('BEGIN');
      const access = mutating ? {
        sql: `(a.owner_user_id=$1 OR $2='super_admin' OR ($2='department_admin' AND a.department_id=$3 AND $3::uuid IS NOT NULL))`,
        values: [actor.id, actor.role, actor.departmentId],
      } : accessClause(actor);
      const shifted = access.sql.replace(/\$(\d+)/g, (_, number) => `$${Number(number) + 1}`);
      const allowed = await client.query<{ id: string; owner_user_id: string; object_key: string; kind: string }>(`SELECT a.id,a.owner_user_id,a.object_key,a.kind FROM assets a WHERE a.id=ANY($1::uuid[]) AND a.status='ready' AND a.deleted_at IS NULL AND ${shifted} FOR UPDATE OF a`, [input.assetIds, ...access.values]);
      if (allowed.rows.length !== input.assetIds.length) {
        await client.query('ROLLBACK');
        response.status(403).json({ error: 'BATCH_FORBIDDEN', message: '部分素材不存在或无权操作，整批未修改' }); return;
      }
      if (input.action === 'move-project') {
        const project = await client.query("SELECT p.id FROM projects p WHERE p.id=$1 AND p.status='active' AND (p.owner_user_id=$2 OR EXISTS(SELECT 1 FROM project_members pm WHERE pm.project_id=p.id AND pm.user_id=$2)) FOR SHARE OF p", [input.projectId, actor.id]);
        if (!project.rows[0]) { await client.query('ROLLBACK'); response.status(403).json({ error: 'PROJECT_FORBIDDEN', message: '无权将素材移入此项目，整批未修改' }); return; }
        await client.query('UPDATE assets SET project_id=$2,updated_at=now() WHERE id=ANY($1::uuid[])', [input.assetIds, input.projectId]);
      }
      if (input.action === 'delete') await client.query("UPDATE assets SET deleted_at=now(),purge_after=now()+interval '30 days',updated_at=now() WHERE id=ANY($1::uuid[])", [input.assetIds]);
      let assets: Record<string, unknown>[] = [];
      if (!mutating) {
        const result = await client.query(`SELECT ${input.action === 'download' ? 'a.id,a.filename,a.mime_type AS "mimeType"' : assetSelect},${assetUrls} ${assetJoins} WHERE a.id=ANY($1::uuid[]) ORDER BY array_position($1::uuid[],a.id)`, [input.assetIds]);
        assets = result.rows;
      }
      if (mutating) await writeAudit(client, { actor, action: `asset.batch_${input.action}`, targetType: 'asset', result: 'success', detail: { assetIds: input.assetIds, projectId: input.projectId }, ip: request.ip });
      await client.query('COMMIT');
      if (input.action === 'delete') for (const asset of allowed.rows) if (asset.kind === 'video') playback?.invalidate(asset, "deleted");
      response.json({ action: input.action, assetIds: input.assetIds, assets, count: input.assetIds.length });
    } catch (error) { if (client) await client.query('ROLLBACK').catch(() => undefined); next(error); }
    finally { client?.release(); }
  });

  router.get("/:id/events", async (request, response, next) => {
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const access = accessClause(actor);
      const shifted = access.sql.replace(/\$(\d+)/g, (_, number) => `$${Number(number) + 1}`);
      const allowed = await db.query(`SELECT a.id FROM assets a WHERE a.id=$1 AND a.deleted_at IS NULL AND ${shifted}`, [request.params.id, ...access.values]);
      if (!allowed.rows[0]) { response.status(404).json({ error: "NOT_FOUND", message: "素材不存在或无权访问" }); return; }
      const result = await listAssetEvents(db, [request.params.id]);
      response.json(result.get(request.params.id) ?? { events: [], projection: { resultStatus: "unused", usabilityScore: 0, downloadCount: 0, firstDownloadedAt: null, eventCount: 0 } });
    } catch (error) { next(error); }
  });

  router.post("/:id/events", async (request, response, next) => {
    try {
      const input = eventSchema.parse(request.body);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const eventId = await recordAssetEvent(db, { assetId: request.params.id, actor, ...input });
      const projected = await listAssetEvents(db, [request.params.id]);
      if (["asset.adopted", "asset.delivered", "asset.pending", "asset.rejected"].includes(input.eventType)) {
        await writeAudit(db, { actor, action: input.eventType, targetType: "asset", targetId: request.params.id, departmentId: actor.departmentId, result: "success", detail: { eventId, idempotencyKey: input.idempotencyKey }, ip: request.ip });
      }
      response.status(201).json({ eventId, projection: projected.get(request.params.id)!.projection });
    } catch (error) { if (!sendAssetEventError(response, error)) next(error); }
  });

  router.post("/:id/download-receipts", async (request, response, next) => {
    try {
      const input = receiptSchema.parse(request.body);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const eventId = await recordAssetEvent(db, {
        assetId: request.params.id,
        actor,
        eventType: "asset.downloaded",
        idempotencyKey: input.idempotencyKey,
        metadata: { filename: input.filename ?? null, channel: "browser-local-save" },
      });
      const projected = await listAssetEvents(db, [request.params.id]);
      response.status(201).json({ eventId, projection: projected.get(request.params.id)!.projection });
    } catch (error) { if (!sendAssetEventError(response, error)) next(error); }
  });

  router.patch("/:id/metadata", async (request, response, next) => {
    try {
      const input = assetMetadataSchema.parse(request.body);
      if(isTryoutLibrarySource(input.source)){response.status(400).json({message:"请在个人试款库修改样图"});return;}
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const result = await db.query<{ id: string; department_id: string | null }>(
        `UPDATE assets SET metadata=COALESCE(metadata,'{}'::jsonb) || $2::jsonb,updated_at=now()
         WHERE id=$1 AND deleted_at IS NULL AND ${ordinaryAsset("assets")} AND (owner_user_id=$3 OR $4='super_admin' OR ($4='department_admin' AND department_id=$5 AND $5::uuid IS NOT NULL))
         RETURNING id,department_id`,
        [request.params.id, JSON.stringify(input), actor.id, actor.role, actor.departmentId],
      );
      if (!result.rows[0]) { response.status(404).json({ error: "NOT_FOUND", message: "素材不存在或无权编辑" }); return; }
      await writeAudit(db, { actor, action: "asset.metadata_updated", targetType: "asset", targetId: request.params.id, departmentId: result.rows[0].department_id, result: "success", detail: { fields: Object.keys(input) }, ip: request.ip });
      response.status(204).end();
    } catch (error) { next(error); }
  });

  router.patch("/:id/visibility", async (request, response, next) => {
    try {
      const input = visibilitySchema.parse(request.body);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const result = await db.query<{ owner_user_id: string; department_id: string | null }>(`SELECT owner_user_id,department_id FROM assets WHERE id=$1 AND deleted_at IS NULL AND ${ordinaryAsset("assets")}`, [request.params.id]);
      const asset = result.rows[0];
      const adminCanManage = actor.role === "super_admin" || (actor.role === "department_admin" && actor.departmentId === asset?.department_id);
      if (!asset || (input.visibility === "company" ? !adminCanManage : actor.id !== asset.owner_user_id && !adminCanManage)) {
        response.status(403).json({ error: "FORBIDDEN", message: "无权修改素材共享范围" });
        return;
      }
      await db.query("UPDATE assets SET visibility_scope=$1,updated_at=now() WHERE id=$2", [input.visibility, request.params.id]);
      await writeAudit(db, { actor, action: "asset.visibility_changed", targetType: "asset", targetId: request.params.id, departmentId: asset.department_id, result: "success", detail: input, ip: request.ip });
      response.status(204).end();
    } catch (error) { next(error); }
  });

  router.delete("/:id", async (request, response, next) => {
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const scope = actor.role === "super_admin" ? "" : actor.role === "department_admin" ? "AND department_id=$2" : "AND owner_user_id=$2";
      const value = actor.role === "department_admin" ? actor.departmentId : actor.id;
      const result = await db.query<{ id: string; owner_user_id: string; object_key: string; department_id: string | null; kind: string }>(
        `UPDATE assets SET deleted_at=now(),purge_after=now()+interval '30 days',updated_at=now() WHERE id=$1 AND deleted_at IS NULL ${scope} RETURNING id,owner_user_id,object_key,department_id,kind`,
        scope ? [request.params.id, value] : [request.params.id],
      );
      if (!result.rows[0]) { response.status(404).end(); return; }
      if (result.rows[0].kind === 'video') playback?.invalidate(result.rows[0], "deleted");
      await writeAudit(db, { actor, action: "asset.deleted", targetType: "asset", targetId: request.params.id, departmentId: result.rows[0].department_id, result: "success", ip: request.ip });
      response.status(204).end();
    } catch (error) { next(error); }
  });

  router.post("/:id/share", async (request, response, next) => {
    try {
      const input = shareSchema.parse(request.body);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const owned = await db.query<{ department_id: string | null }>(`SELECT department_id FROM assets WHERE id=$1 AND owner_user_id=$2 AND deleted_at IS NULL AND ${ordinaryAsset("assets")}`, [request.params.id, actor.id]);
      if (!owned.rows[0]) { response.status(403).json({ error: "FORBIDDEN", message: "只有素材所有者可以主动共享" }); return; }
      if (input.scope === "department" && input.targetId !== actor.departmentId) { response.status(403).json({ error: "FORBIDDEN", message: "只能共享到本人所在部门" }); return; }
      const columns = { department: ["department_id", input.targetId], project: ["project_id", input.targetId], user: ["user_id", input.targetId] } as const;
      const [column, value] = columns[input.scope];
      await db.query(`INSERT INTO asset_shares(asset_id,scope,${column},created_by) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [request.params.id, input.scope, value, actor.id]);
      await writeAudit(db, { actor, action: "asset.shared", targetType: "asset", targetId: request.params.id, departmentId: owned.rows[0].department_id, result: "success", detail: input, ip: request.ip });
      response.status(204).end();
    } catch (error) { next(error); }
  });

  router.delete("/:id/share", async (request, response, next) => {
    try {
      const input = shareSchema.parse(request.body);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const owned = await db.query<{ department_id: string | null }>(`SELECT department_id FROM assets WHERE id=$1 AND owner_user_id=$2 AND deleted_at IS NULL AND ${ordinaryAsset("assets")}`, [request.params.id, actor.id]);
      if (!owned.rows[0]) { response.status(403).json({ error: "FORBIDDEN", message: "只有素材所有者可以取消共享" }); return; }
      const columns = { department: "department_id", project: "project_id", user: "user_id" } as const;
      await db.query(`DELETE FROM asset_shares WHERE asset_id=$1 AND scope=$2 AND ${columns[input.scope]}=$3`, [request.params.id, input.scope, input.targetId]);
      await writeAudit(db, { actor, action: "asset.unshared", targetType: "asset", targetId: request.params.id, departmentId: owned.rows[0].department_id, result: "success", detail: input, ip: request.ip });
      response.status(204).end();
    } catch (error) { next(error); }
  });

  return router;
}

export function createAdminAssetsRouter(db: Database) {
  const router = Router();
  router.use(requireRole("super_admin", "department_admin"));
  router.use((_request, response, next) => { response.set("Cache-Control", "private, no-store"); next(); });
  router.get("/owners", async (request, response, next) => {
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const values = actor.role === "department_admin" ? [actor.departmentId] : [];
      const scope = actor.role === "department_admin" ? "a.department_id=$1" : "TRUE";
      const result = await db.query<{ value: string; label: string }>(
        `SELECT DISTINCT u.id AS value,u.display_name AS label FROM assets a JOIN users u ON u.id=a.owner_user_id
         WHERE a.deleted_at IS NULL AND ${primaryImageAssetClause} AND ${scope} ORDER BY label,value`, values);
      response.json({ owners: result.rows });
    } catch (error) { next(error); }
  });
  router.get("/", async (request, response, next) => {
    try {
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const { ownerUserId } = parseAssetListQuery(request.query);
      if (ownerUserId && actor.role === "department_admin") {
        const allowed = await db.query(
          `SELECT 1 FROM assets a WHERE a.owner_user_id=$1 AND a.department_id=$2
           AND a.deleted_at IS NULL AND ${primaryImageAssetClause} LIMIT 1`, [ownerUserId, actor.departmentId]);
        if (!allowed.rows.length) {
          response.status(403).json({ error: "FORBIDDEN", message: "该设计师不在可查看的素材范围内" });
          return;
        }
      }
      response.json(await listAssets(db, actor, request.query, true));
    } catch (error) { next(error); }
  });
  router.post("/:assetId/events/:eventId/reverse", async (request, response, next) => {
    try {
      const input = reverseSchema.parse(request.body);
      const actor = (request as unknown as AuthenticatedRequest).auth;
      const reverseEventId = await reverseAssetEvent(db, actor, request.params.assetId, request.params.eventId, input.idempotencyKey, input.reason);
      const projected = await listAssetEvents(db, [request.params.assetId]);
      await writeAudit(db, { actor, action: "asset.event_reversed", targetType: "asset", targetId: request.params.assetId, departmentId: actor.departmentId, result: "success", detail: { sourceEventId: request.params.eventId, reverseEventId, reason: input.reason }, ip: request.ip });
      response.status(201).json({ eventId: reverseEventId, projection: projected.get(request.params.assetId)?.projection });
    } catch (error) { if (!sendAssetEventError(response, error)) next(error); }
  });
  return router;
}
