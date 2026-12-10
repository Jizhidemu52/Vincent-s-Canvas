import { closeSubmissionPool } from "./provider-submission-pool";
import { loadConfig } from "./config";
import { videoFileExtension } from "../../shared/video-output";
import { createHash, randomUUID } from "node:crypto";
import { createCache, createDatabase, type Cache, type Database } from "./db";
import { classifyResultFailure, pauseOwnedTask, startTaskRepairScheduler, type PausedKind } from "./task-repair";
import { decryptSecret, encryptSecret } from "./security";
import {tryoutReferenceService,invalidateTryoutReferences,pruneTryoutReferences,lookupReadyTryoutInputs} from "./tryout-reference";
import {publishedFabric} from "./tryout-private-assets";
import {allowedPreset} from "./model-library";
import {createTryoutPrewarm} from "./tryout-prewarm";
import {downloadSingleImageOriginal,downloadTryoutResult,recordTryoutResult,type TryoutResultReceipt} from "./tryout-result-receipt";
import {assertPortraitSubmission,portraitSourceOwner,stageGeneratedPortrait} from "./model-preset-generation";
import {createTryoutPreviewWriter} from "./tryout-result-preview";
import {assertModuleEnabled as assertTryoutModuleEnabled} from "./module-flags";
import {MARK_GPT26_IMAGE_MODELS as tryoutModels} from "../../shared/mark-image-models";
import { settleReservation } from "./billing";
import { withTransaction } from "./db-transaction";
import { popReadyTask, scheduleQueuedTask } from "./task-queue";
import {imageHookSubmission} from "./apimart-image-webhook";
import { acquireModelLease, releaseModelLease, startTaskLeaseHeartbeat, TaskExecutionLost, type TaskLease } from "./model-concurrency";
import { TASK_LEASE_SECONDS, canAutomaticallyRetryTask, queueScore, recalculateBatch, restoreWaitingTasksToQueue, type TaskPriority } from "./tasks";
import { ObjectStorage } from "./object-storage";
import {
  normalizeWorkflowOutputs,
  parsePromptVariables,
  readPath,
  renderTemplate,
} from "./workflow-runtime";
import {
  buildOpenAiAudioRequest,
  stepApiMartVideoTask,
  VideoTaskPending,
  VideoProviderFailure,
  VideoSubmissionClaimLost,
} from "./media-runtime";
import { recordAssetEvent } from "./asset-events";
import { classifyDesignDirection } from "./design-direction";
import { acceptsInlineEditReferences, ApiMartImageProviderFailure, ApiMartImageQueryRetryable, ApiMartImageTaskPending, preflightApiMartImageRequest, stepApiMartImageTask } from "./apimart-image";
import { videoSourceMetadata, type ProviderVideoSource } from "./video-models";
import { probeMediaBytes, probeMediaStream } from "./media-probe";
import { disposeProviderResults, downloadVideoResult, type ProviderResult } from "./media-result-file";
import { fetchProviderSubmission, readProviderSubmissionDiagnostics } from "./provider-submission-transport";
import { ProviderSubmissionRejected, isDefinitiveSubmissionRejection, submissionWasNotSent } from "./provider-submission-policy";
import { createGenerationTiming, type GenerationTiming, type GenerationTimingOutcome } from "./generation-timing";
import { fetchProviderResult } from "./provider-result";
import { inlineProviderImageDataUrl } from "./provider-image-result";
import { assertImageEditMaskSupport, prepareImageEditInput } from "./image-edit-input";
import { NANO_BANANA_3_MODEL } from "../../shared/nano-banana-image-options";
import { imageResultExtension, ImageResultPersistenceError, storeImageResult } from "./image-result-storage";
import { ImageResultProcessingError, validateQuickImageSource } from "./image-result-processing";
import { isRecraftAction, recraftProviderId, recraftTools } from "../../shared/recraft-tools";
import { downloadRecraftResult, isRecraftResult, RecraftOutputInvalid, runRecraftImage } from "./recraft-image";
import { scheduleAssetThumbnails } from "./asset-thumbnails";
import { assertWorkflowTaskContext, workflowTaskContext, WorkflowTaskPending, type WorkflowTaskContext } from "./workflow-task-context";
import { resetWorkerHealth, startWorkerHealth } from "./worker-health";
import { imageAgentProviderPrompt } from "./image-agent-profile";
import { postgresPromptRecipeStore } from "./prompt-recipe-postgres";
import { PromptOptimizationError } from "./prompt-safety";
import { AssetObjectError, readSourceAssetObject } from "./asset-object-error";
import { processUsageRollups, scheduleUsageRollupMaintenance } from "./usage-rollups";
import { ProviderImageAccess } from "./provider-image-access";
import type { LayerStudioResultDocument } from "../../shared/layer-studio";
import { seedream55PublicDocument, Seedream55OutputLimitExceeded, type Seedream55Manifest } from "./seedream55-image";
import { readBoundedImage, validateSeedream55Reference } from "./seedream55-reference";
import { storeSeedream55TaskResults } from "./seedream55-worker-storage";
import { settleLayerStudioReservation } from "./layer-studio-billing";
import { readApiMartVideoReceipt, saveApiMartVideoReceipt, type ApiMartVideoReceipt } from "./video-provider-receipt";

import { readSyncResult, recordSyncResult, type SyncResultReceipt } from "./sync-result-receipt";

type WorkRow = {
  original_size_source_id?: string | null;
  paused_kind: PausedKind | null;
  repair_attempts: number;
  id: string;
  request_id: string;
  batch_id: string | null;
  user_id: string;
  department_id: string | null;
  project_id: string;
  operation_type: string;
  model_config_id: string | null;
  tool_key: string | null;
  result_document: LayerStudioResultDocument | null;
  upstream_result_document: SyncResultReceipt | Seedream55Manifest | ApiMartVideoReceipt | TryoutResultReceipt | { kind: "recraft-image"; version: 1; sealed: string } | null;
  prompt: string;
  parameters: Record<string, unknown>;
  source_urls: string[];
  attempts: number;
  execution_token: string;
  started_at: string | null;
  poll_deadline_at: string | null;
  reference_download_recheck_at?: string | null;
  upstream_task_id: string | null;
  upstream_submission_started_at: string | null;
  upstream_workflow_context: WorkflowTaskContext | null;
  priority: TaskPriority;
  queued_at: string;
  model_id: string | null;
  provider_id: string | null;
  concurrency_limit: number | null;
  protocol: string | null;
  base_url: string | null;
  encrypted_credentials: string | null;
  workflow_config_id: string | null;
  workflow_id: string | null;
  submit_path: string | null;
  status_path: string | null;
  request_template: unknown;
  external_task_path: string | null;
  status_value_path: string | null;
  success_values: string[] | null;
  failure_values: string[] | null;
  output_path: string | null;
  poll_interval_ms: number | null;
  timeout_seconds: number | null;
};

const config = loadConfig();
const db = createDatabase(config.DATABASE_URL);
let cache: Cache;
let writeTryoutPreview:ReturnType<typeof createTryoutPreviewWriter>;
const storage = new ObjectStorage(config);
let stopping = false;
let queueReconciliation: Promise<void> | null = null;
let queueReconciliationTimer: ReturnType<typeof setInterval> | undefined;
let repairScheduler: ReturnType<typeof startTaskRepairScheduler> | undefined;
let repairWork: Promise<void> | undefined;
let usageRollupTimer: ReturnType<typeof setInterval> | undefined;
let usageRollupWork: Promise<void> | null = null;
let portraitTimer:ReturnType<typeof setInterval>|undefined,portraitWork:Promise<void>|undefined;
let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
const activeTaskIds = new Set<string>();

async function nextTask() {
  return popReadyTask(cache);
}

async function runTask(taskId: string) {
  const executionToken = randomUUID();
  const claimed = await db.query<WorkRow>(
    `UPDATE tasks SET status='processing',started_at=COALESCE(started_at,now()),execution_token=$3,
        lease_expires_at=now()+($2::int * interval '1 second'),updated_at=now()
        WHERE id=$1 AND available_at<=now() AND (status='waiting'
          OR (status='processing' AND execution_token IS NULL AND upstream_task_id IS NOT NULL))
        RETURNING id`,
    [taskId, TASK_LEASE_SECONDS, executionToken],
  );
  if (!claimed.rows[0]) return;
  const details = await db.query<WorkRow>(
    `SELECT t.id,t.request_id,t.original_size_source_id,t.paused_kind,t.repair_attempts,t.batch_id,t.user_id,t.department_id,t.project_id,t.operation_type,t.model_config_id,t.tool_key,t.result_document,t.upstream_result_document,t.prompt,t.parameters,t.source_urls,t.attempts,t.execution_token,t.started_at,t.poll_deadline_at,t.reference_download_recheck_at,t.upstream_task_id,t.upstream_submission_started_at,t.upstream_workflow_context,t.priority,t.queued_at,m.model_id,m.provider_id,m.concurrency_limit,m.workflow_config_id,p.protocol,p.base_url,p.encrypted_credentials,w.workflow_id,w.submit_path,w.status_path,w.request_template,w.external_task_path,w.status_value_path,w.success_values,w.failure_values,w.output_path,w.poll_interval_ms,w.timeout_seconds
        FROM tasks t LEFT JOIN model_configs m ON m.id=t.model_config_id LEFT JOIN providers p ON p.id=m.provider_id LEFT JOIN workflow_configs w ON w.id=m.workflow_config_id AND w.enabled=true WHERE t.id=$1 AND t.execution_token=$2`,
    [taskId, executionToken],
  );
  const task = details.rows[0];
  if (!task) return;
  // A durable Seedream receipt remains recoverable even if an administrator
  // changes the model configuration after the paid request completed. A foreign
  // image manifest cannot establish completion for a video/audio task.
  const recraftReceipt = task.upstream_result_document && "kind" in task.upstream_result_document && task.upstream_result_document.kind === "recraft-image";
  const syncReceipt = task.upstream_result_document && "kind" in task.upstream_result_document && task.upstream_result_document.kind === "sync-result";
  const isSeedream55 = !syncReceipt && !recraftReceipt && !task.request_id?.startsWith("tryout:") && ["image_generation", "inpaint", "upscale", "batch_image", "seamless_stitch"].includes(task.operation_type)
    && (task.tool_key === "layer-studio"
    || (task.model_id === "seedream-5-5" && task.protocol === "apimart" && !task.workflow_config_id)
    || (task.upstream_result_document?.version === 1 && !("kind" in task.upstream_result_document)
      && ["generate", "decompose"].includes(task.upstream_result_document.mode)));
  let modelLease: TaskLease | null = null;
  try {
    modelLease = await acquireModelLease(db, cache, { taskId, executionToken, modelConfigId: task.model_config_id, limit: task.concurrency_limit ?? 5 });
    if (!modelLease) {
      await deferTask(task, 2_000, "waiting");
      return;
    }
  } catch (error) {
    // Admission errors never become paid attempts. Redis/database recovery can
    // restore this durable deadline without immediately spinning on the task.
    await deferTask(task, 5_000, task.upstream_task_id ? "polling" : "waiting").catch(() => undefined);
    throw error;
  }
  const heartbeat = startTaskLeaseHeartbeat(db, cache, modelLease, TASK_LEASE_SECONDS);
  const timing = createGenerationTiming({ taskId, requestId: task.request_id, modelConfigId: task.model_config_id, attempt: task.attempts + (task.upstream_submission_started_at ? 0 : 1), runtime: "worker" });
  let outcome: GenerationTimingOutcome = "failed";
  let providerProducedResult = false;
  let keepModelSlot = false;
  let providerResults: ProviderResult[] = [];
  try {
    if (recraftReceipt && task.provider_id !== recraftProviderId) throw new RecraftOutputInvalid("Recraft 原结果与当前服务配置不匹配");
    if (task.repair_attempts > 0 && !task.upstream_task_id && !syncReceipt) throw new TaskExecutionLost("原任务缺少上游身份，不能重新提交");
    const attempted = await db.query<{ attempts: number }>(
      `UPDATE tasks SET attempts=attempts+CASE WHEN upstream_task_id IS NULL AND upstream_submission_started_at IS NULL THEN 1 ELSE 0 END
       WHERE id=$1 AND execution_token=$2 AND status='processing' RETURNING attempts`, [taskId, executionToken],
    );
    if (!attempted.rows[0]) throw new TaskExecutionLost("任务执行权已改变");
    task.attempts = attempted.rows[0].attempts;
    if (config.TASK_MOCK_MODE === "true" && !syncReceipt && (task.operation_type === "video_generation" || task.operation_type === "audio_generation"))
      throw new Error("模拟模式不提供真实视频或音频，请配置真实服务后生成");
    heartbeat.assertOwned();
    providerResults = isSeedream55 && task.upstream_result_document ? [] :
      config.TASK_MOCK_MODE === "true" && !syncReceipt
        ? [{ bytes: Buffer.from(mockSvg(task.id)), mimeType: "image/svg+xml" }]
        : await timing.measure("provider_execution", () => executeProvider(task, timing));
    providerProducedResult = true;
    heartbeat.assertOwned();
    await assertTaskExecution(task);
    let saved=false;
    const first=providerResults[0];
    if(config.TRYOUT_DISPLAY_BEFORE_SAVE==="true"&&task.parameters.tryoutFabricRegion===undefined&&task.upstream_result_document&&"kind" in task.upstream_result_document&&task.upstream_result_document.kind==="tryout-image"&&first&&"bytes" in first)
      void writeTryoutPreview(task,first.bytes,()=>saved).catch(()=>console.warn(JSON.stringify({event:"tryout.preview_unavailable",taskId:task.id})));
    const resultUrls = await timing.measure("result_store", async () => {
      if (!isSeedream55) return storeResults(task, providerResults);
      const manifest = task.upstream_result_document;
      if (!manifest) throw new Error("图层任务缺少已持久化结果清单");
      if ("kind" in manifest || manifest.version !== 1 || (manifest.mode !== "generate" && manifest.mode !== "decompose") || !Array.isArray(manifest.items))
        throw new Error("图层任务结果清单类型无效，已停止恢复");
      task.result_document = await storeSeedream55TaskResults(db, storage, task, manifest, task.result_document);
      return task.result_document.items.map(item => item.contentUrl!);
    });
    await timing.measure("task_finalize", async () => {
      await withTransaction(db, async client => {
        const owned = await client.query("SELECT id FROM tasks WHERE id=$1 AND execution_token=$2 AND status='processing' FOR UPDATE", [task.id, executionToken]);
        if (!owned.rows[0]) throw new TaskExecutionLost("任务执行权已改变，不能重复结算");
        if(task.request_id?.startsWith("preset-gen:"))await stageGeneratedPortrait(client,task,resultUrls);
        if (isSeedream55) await settleLayerStudioReservation(db, task.request_id, task.result_document!.items.map(item => ({ width: item.width!, height: item.height! })), client);
        else await settleReservation(db, task.request_id, "capture", undefined, client, resultUrls.length);
        await client.query(
          "UPDATE tasks SET status='success',paused_kind=NULL,next_repair_at=NULL,repair_error_code=NULL,failure_reason=NULL,upstream_result_document=CASE WHEN upstream_result_document->>'kind'='sync-result' THEN NULL ELSE upstream_result_document END,result_urls=$1,lease_expires_at=NULL,completed_at=now(),updated_at=now() WHERE id=$2",
          [JSON.stringify(resultUrls), task.id],
        );
        await client.query(
          `INSERT INTO generation_history(task_id,user_id,department_id,project_id,operation_type,model_config_id,prompt,parameters,source_urls,result_urls,credits,rmb_cost,status)
                SELECT id,user_id,department_id,project_id,operation_type,model_config_id,prompt,parameters,source_urls,result_urls,credits,rmb_cost,'success' FROM tasks WHERE id=$1 ON CONFLICT(task_id) DO NOTHING`,
          [task.id],
        );
      });
    });
    saved=true;
    outcome = "success";
  } catch (error) {
    if (error instanceof VideoTaskPending || error instanceof ApiMartImageTaskPending || error instanceof WorkflowTaskPending) {
      // Keep the model's upstream-inflight reservation, release only this
      // execution slot. A later short invocation queries the persisted ID.
      keepModelSlot = true;
      if (error instanceof ApiMartImageTaskPending && error.queryFailure) {
        console.warn(JSON.stringify({ event: "worker.image_query_deferred", taskId: task.id, ...error.queryFailure, retryMs: error.nextPollMs }));
      }
      await deferTask(task, error.nextPollMs, "polling", null, error instanceof ApiMartImageTaskPending && error.confirmInputDownloadFailure);
      outcome = "retry";
      return;
    }
    if (error instanceof VideoSubmissionClaimLost || error instanceof TaskExecutionLost) {
      const paused = await pauseOwnedTask(db, task, { kind: "needs_review", code: "TASK_EXECUTION_LOST" }, "执行权或提交回执需要管理员核查，未重新提交", config.RESULT_REPAIR_MAX_ATTEMPTS);
      keepModelSlot = !paused.rowCount; outcome = "paused"; return;
    }
    const transportDiagnostics = readProviderSubmissionDiagnostics(error);
    if (task.provider_id === recraftProviderId) {
      console.warn(JSON.stringify({ event: "worker.recraft_failed", taskId: task.id,
        code: transportDiagnostics?.code ?? (error instanceof Error && error.name === "TimeoutError" ? "TIMEOUT" : undefined),
        phase: transportDiagnostics?.phase,
        upstreamStatus: error instanceof ProviderSubmissionRejected ? error.httpStatus : undefined,
        submissionStarted: Boolean(task.upstream_submission_started_at),
        hasReceipt: Boolean(task.upstream_result_document),
      }));
    }
    const layerOutputLimitFailure = isSeedream55 && error instanceof Seedream55OutputLimitExceeded;
    const reason = layerOutputLimitFailure ? error.message : task.tool_key === "layer-studio" ? "图层任务暂未完成；请恢复原任务或联系管理员核查，未自动重新生成"
      // Keep the local persistence category for safe recovery fencing; provider
      // messages and lookalike error codes still follow image-agent redaction.
      : task.parameters.imageAgentProfile && !(error instanceof PromptOptimizationError) && !(error instanceof AssetObjectError) && !(error instanceof ImageResultPersistenceError)
      ? "图片助手任务未完成，请查询任务状态；服务端已隐藏上游内部详情。"
      : error instanceof Error ? error.message.slice(0, 2_000) : "任务执行失败";
    const rejectedDelay = error instanceof ProviderSubmissionRejected ? error.retryDelay(task.attempts) : null;
    const unsentImageSubmission = task.protocol === "apimart" && !task.workflow_config_id
      && (task.operation_type === "image_generation" || task.operation_type === "inpaint" || task.operation_type === "batch_image")
      && !task.upstream_task_id && !task.upstream_result_document && task.repair_attempts === 0
      && transportDiagnostics?.phase === "initial_tls"
      && (transportDiagnostics.code === "PROVIDER_CIRCUIT_OPEN" || transportDiagnostics.code === "PROVIDER_CONNECT_TIMEOUT");
    const circuitOpen = unsentImageSubmission && transportDiagnostics?.code === "PROVIDER_CIRCUIT_OPEN";
    const startedAt = task.started_at ? new Date(task.started_at).getTime() : Number.NaN;
    const remainingCircuitWait = startedAt + 10 * 60_000 - Date.now();
    const circuitWait = circuitOpen && remainingCircuitWait > 0;
    const jitter = Number.parseInt(task.id.slice(0, 4), 16);
    const unsentDelay = unsentImageSubmission && !circuitOpen && task.attempts < 3
      ? 25_000 * 2 ** (task.attempts - 1) + jitter % 5_000 : null;
    const circuitDelay = circuitWait ? Math.min(65_000 + jitter % 20_000, remainingCircuitWait) : null;
    const submissionDelay = rejectedDelay ?? circuitDelay ?? unsentDelay;
    if (providerProducedResult || (task.upstream_result_document && "kind" in task.upstream_result_document && task.upstream_result_document.kind === "sync-result") || error instanceof RecraftOutputInvalid || task.paused_kind === "result_repair" || (error instanceof Error && "code" in error && error.code === "RESULT_DOWNLOAD_FAILED")) {
      const decision = layerOutputLimitFailure || error instanceof RecraftOutputInvalid ? { kind: "needs_review" as const, code: "RESULT_OUTPUT_INVALID" } : classifyResultFailure(error, isSeedream55);
      if (decision.code === "STORAGE_ENOSPC") console.error(JSON.stringify({ event: "worker.result_storage_full", taskId: task.id }));
      await pauseOwnedTask(db, task, decision,
        layerOutputLimitFailure ? reason : isSeedream55 && task.upstream_result_document
          ? `${task.tool_key === "layer-studio" ? "部分图层" : "图片"}原件尚未保存；可恢复原任务继续保存，不会重新生成，请勿重复提交`
          : task.operation_type === "video_generation" && task.upstream_result_document
            ? `${reason}；视频上游结果已保存，可恢复原任务继续下载和保存，不会重新生成。`
          : `${reason}；上游已返回结果，请检查原任务或已保存素材。`, config.RESULT_REPAIR_MAX_ATTEMPTS,
      );
      outcome = "paused";
    } else if ((task.upstream_task_id || task.upstream_submission_started_at) && !(error instanceof VideoProviderFailure) && !(error instanceof ApiMartImageProviderFailure)
      && !(error instanceof ProviderSubmissionRejected) && !submissionWasNotSent(error)) {
      keepModelSlot = true;
      if (task.operation_type === "video_generation" && task.upstream_result_document != null) {
        try {
          keepModelSlot = !readApiMartVideoReceipt(task.upstream_result_document, {
            taskId: task.id, userId: task.user_id, modelConfigId: task.model_config_id!, modelId: task.model_id!, upstreamTaskId: task.upstream_task_id!,
          });
        } catch { /* An invalid or foreign receipt cannot prove upstream completion. */ }
      }
      const kind = !keepModelSlot ? "result_repair" : task.operation_type === "video_generation" && task.upstream_result_document != null ? "needs_review" : task.upstream_task_id ? "awaiting_query" : "submission_unknown";
      keepModelSlot = kind === "submission_unknown";
      await pauseOwnedTask(db, task, { kind, code: kind === "submission_unknown" ? "SUBMISSION_UNKNOWN" : kind === "awaiting_query" ? "UPSTREAM_QUERY_PENDING" : kind === "needs_review" ? "INVALID_UPSTREAM_RECEIPT" : "RESULT_DOWNLOAD_FAILED" },
        kind === "result_repair" ? `${reason}；视频上游结果已保存，可恢复原任务继续下载和保存，不会重新生成。` : reason, config.RESULT_REPAIR_MAX_ATTEMPTS);
      outcome = "paused";
    } else if (submissionDelay !== null) {
      await releaseModelLease(db, cache, modelLease);
      const retryMode = circuitWait ? "circuit_wait"
        : rejectedDelay !== null || task.upstream_submission_started_at ? "rejected_submission" : "unsent_preparation";
      await deferTask(task, submissionDelay, retryMode,
        rejectedDelay !== null ? "上游提交限流，原任务等待自动重试" : "模型服务暂时无法连接，原任务等待自动重试");
      outcome = "retry";
    } else if (canAutomaticallyRetryTask(task.operation_type, task.upstream_submission_started_at, task.attempts)) {
      await releaseModelLease(db, cache, modelLease);
      await deferTask(task, task.attempts * 5_000, "waiting", reason);
      outcome = "retry";
    } else {
      await withTransaction(db, async client => {
        const owned = await client.query(`SELECT id FROM tasks WHERE id=$1 AND execution_token=$2 AND status='processing'
          AND (NOT $3::boolean OR (lease_expires_at>now() AND upstream_submission_started_at IS NOT NULL
            AND upstream_task_id IS NULL AND upstream_result_document IS NULL)) FOR UPDATE`,
          [task.id, executionToken, error instanceof ProviderSubmissionRejected && error.httpStatus === 429]);
        if (!owned.rows[0]) throw new TaskExecutionLost("任务执行权已改变，不能重复退款");
        await settleReservation(db, task.request_id, "release", undefined, client);
        await client.query(
        "UPDATE tasks SET status='failed',failure_reason=$1,lease_expires_at=NULL,completed_at=now(),updated_at=now() WHERE id=$2",
        [reason, task.id],
      );
        await client.query(
        `INSERT INTO generation_history(task_id,user_id,department_id,project_id,operation_type,model_config_id,prompt,parameters,source_urls,result_urls,credits,rmb_cost,status,failure_reason)
                SELECT id,user_id,department_id,project_id,operation_type,model_config_id,prompt,parameters,source_urls,'[]',0,0,'failed',$2 FROM tasks WHERE id=$1 ON CONFLICT(task_id) DO NOTHING`,
        [task.id, reason],
      );
        await client.query(
        `INSERT INTO audit_logs(actor_user_id,action,target_type,target_id,result,detail)
                SELECT user_id,'task.failed','task',id::text,'failed',jsonb_build_object('reason',$2::text,'attempts',attempts) || $3::jsonb FROM tasks WHERE id=$1`,
        [task.id, reason, JSON.stringify(transportDiagnostics ? { transport: transportDiagnostics } : {})],
      );
      });
    }
  } finally {
    const cleanup = await disposeProviderResults(providerResults);
    if (cleanup.some(result => result.status === "rejected")) console.error(JSON.stringify({ event: "worker.result_cleanup_failed", taskId: task.id }));
    timing.finish(outcome);
    await heartbeat.stop();
    if (!keepModelSlot) await releaseModelLease(db, cache, modelLease);
    await db.query("UPDATE tasks SET execution_token=NULL WHERE id=$1 AND execution_token=$2", [task.id, executionToken]);
    if (task.batch_id) await recalculateBatch(db, task.batch_id);
  }
}

async function deferTask(task: WorkRow, milliseconds: number, mode: "waiting" | "polling" | "rejected_submission" | "unsent_preparation" | "circuit_wait", reason: string | null = null, confirmInputDownload = false) {
  const circuitWait = mode === "circuit_wait";
  const submissionClaimRequired = circuitWait ? Boolean(task.upstream_submission_started_at)
    : mode === "rejected_submission" ? true : mode === "unsent_preparation" ? false : null;
  const changed = await db.query<{ available_at: string }>(
    `UPDATE tasks SET status=$1,available_at=clock_timestamp()+($2::int * interval '1 millisecond'),
        reference_download_recheck_at=CASE WHEN $6 THEN COALESCE(reference_download_recheck_at,clock_timestamp()+($2::int * interval '1 millisecond')) ELSE reference_download_recheck_at END,
        upstream_submission_started_at=CASE WHEN $7::boolean IS TRUE THEN NULL ELSE upstream_submission_started_at END,
        upstream_workflow_context=CASE WHEN $7::boolean IS TRUE THEN NULL ELSE upstream_workflow_context END,
        attempts=attempts-CASE WHEN $8::boolean THEN 1 ELSE 0 END,
        execution_token=NULL,lease_expires_at=NULL,failure_reason=COALESCE($3,failure_reason),updated_at=now()
     WHERE id=$4 AND execution_token=$5 AND status='processing'
       AND ($7::boolean IS NULL OR (lease_expires_at>now() AND (upstream_submission_started_at IS NOT NULL)=$7::boolean AND upstream_task_id IS NULL
         AND upstream_result_document IS NULL AND repair_attempts=0
         AND (($8::boolean AND attempts>0) OR (NOT $8 AND attempts<3)))) RETURNING available_at`,
    [mode === "polling" ? "processing" : "waiting", milliseconds, reason, task.id, task.execution_token, confirmInputDownload, submissionClaimRequired, circuitWait],
  );
  if (!changed.rows[0]) throw new TaskExecutionLost("任务执行权已改变，不能重新排队");
  const due = new Date(changed.rows[0].available_at).getTime();
  await scheduleQueuedTask(cache, task.id, queueScore(task.priority, new Date(task.queued_at).getTime()), due);
}

async function assertTaskExecution(task: WorkRow) {
  const current = await db.query("SELECT id FROM tasks WHERE id=$1 AND execution_token=$2 AND status='processing' AND lease_expires_at>now()", [task.id, task.execution_token]);
  if (!current.rows[0]) throw new TaskExecutionLost("任务执行租约已失效");
}

async function claimProviderSubmission(task: WorkRow, workflowContext: WorkflowTaskContext | null = null) {
  if (task.upstream_submission_started_at || task.upstream_task_id) throw new Error("原任务已提交或结果未知，不能重复提交付费请求");
  const claimed = await db.query(
    "UPDATE tasks SET upstream_submission_started_at=now(),upstream_workflow_context=$3::jsonb,updated_at=now() WHERE id=$1 AND execution_token=$2 AND lease_expires_at>now() AND status='processing' AND upstream_submission_started_at IS NULL AND upstream_task_id IS NULL RETURNING id",
    [task.id, task.execution_token, workflowContext ? JSON.stringify(workflowContext) : null],
  );
  if (!claimed.rows[0]) throw new VideoSubmissionClaimLost("任务提交权已改变，不会重新生成");
  task.upstream_submission_started_at = new Date().toISOString();
  task.upstream_workflow_context = workflowContext;
}

async function assertProviderSubmissionResponse(response: Response, label: string) {
  if (response.ok) return;
  await response.body?.cancel().catch(() => undefined);
  const message = `${label}请求失败（HTTP ${response.status}）`;
  throw !response.redirected && isDefinitiveSubmissionRejection(response.status) ? new ProviderSubmissionRejected(message, response) : new Error(message);
}

import { openAiImageParameters } from "./openai-image-parameters";
import { OPENAI_IMAGE_TIMEOUT_MS } from "./opentoken-image";
import { validateConversationTaskBinding, validateConversationTaskSources } from "./image-conversation-task";

async function executeProvider(task: WorkRow, timing: GenerationTiming) {
  const receipt = task.upstream_result_document;
  if (receipt && "kind" in receipt && receipt.kind === "sync-result") {
    const result = readSyncResult(task, receipt, config.PROVIDER_ENCRYPTION_KEY!);
    if ("outputs" in result) return Promise.all(result.outputs.map(url => fetchProviderResult(url, timing)));
    return [{ bytes: Buffer.from(result.base64, "base64"), mimeType: result.mimeType }];
  }
  if (task.provider_id === recraftProviderId) {
    const action = task.parameters.quickImageAction;
    if (!isRecraftAction(action) || task.model_config_id !== recraftTools[action].id || task.model_id !== recraftTools[action].endpoint || task.source_urls.length !== 1 || task.workflow_config_id || task.protocol !== "custom") throw new Error("Recraft 工具配置与任务不匹配");
    const key = config.PROVIDER_ENCRYPTION_KEY;
    if (!key) throw new Error("Recraft 结果回执加密未配置");
    const binding = [task.id, task.user_id, task.request_id, task.model_config_id, action];
    if (task.upstream_result_document || task.upstream_task_id) {
      const receipt = task.upstream_result_document;
      if (!receipt || !("kind" in receipt) || receipt.kind !== "recraft-image" || receipt.version !== 1) throw new RecraftOutputInvalid("Recraft 原任务缺少已确认的结果回执");
      let saved;
      try { saved = JSON.parse(decryptSecret(receipt.sealed, key)); }
      catch { throw new RecraftOutputInvalid("Recraft 结果回执无法验证"); }
      if (!saved || JSON.stringify(saved.binding) !== JSON.stringify(binding) || !isRecraftResult(saved.image) || saved.image.image_id !== task.upstream_task_id) throw new RecraftOutputInvalid("Recraft 结果回执与原任务不匹配");
      return [await downloadRecraftResult(action, saved.image)];
    }
    const source = await loadSourceAsset(task.source_urls[0]!, task.user_id, 20_000_000);
    const token = task.encrypted_credentials && config.PROVIDER_ENCRYPTION_KEY
      ? (JSON.parse(decryptSecret(task.encrypted_credentials, config.PROVIDER_ENCRYPTION_KEY)) as { apiKey?: string }).apiKey
      : undefined;
    return [await runRecraftImage(action, source, () => claimProviderSubmission(task), token, async image => {
      const receipt = { kind: "recraft-image" as const, version: 1 as const, sealed: encryptSecret(JSON.stringify({ binding, image }), key) };
      const saved = await db.query(`UPDATE tasks SET upstream_task_id=$1,upstream_result_document=$2::jsonb,updated_at=now()
        WHERE id=$3 AND user_id=$4 AND execution_token=$5 AND status='processing' AND lease_expires_at>now()
        AND upstream_submission_started_at IS NOT NULL AND upstream_task_id IS NULL AND upstream_result_document IS NULL RETURNING id`,
        [image.image_id, JSON.stringify(receipt), task.id, task.user_id, task.execution_token]);
      if (saved.rowCount !== 1) throw new TaskExecutionLost("Recraft 原结果回执保存权已改变");
      task.upstream_task_id = image.image_id;
      task.upstream_result_document = receipt;
    }, (url, init) => fetchProviderSubmission(url, init, task.id))];
  }
  if(task.request_id?.startsWith("preset-gen:")&&(task.protocol!=="apimart"||task.workflow_config_id||!tryoutModels.some(m=>m.modelId===task.model_id)))throw new Error("管理员模特生成绑定已变化，请核对原任务和高清配置");
  if (task.original_size_source_id) {
    const receipt = task.parameters.originalSizeReplay as {modelId?: string;providerId?: string;size?: string} | undefined;
    if (!receipt || receipt.modelId !== task.model_id || receipt.providerId !== task.provider_id || receipt.size !== task.parameters.size || task.protocol !== "apimart" || task.workflow_config_id) throw new Error("重出任务的原模型或精确尺寸已变化，未进行新的供应商提交");
  }
  if (task.request_id?.startsWith("ic:")) validateConversationTaskBinding(task);
  if(task.upstream_result_document!=null&&task.request_id?.startsWith("tryout:"))return downloadTryoutResult(task,task.upstream_result_document,config.PROVIDER_ENCRYPTION_KEY!);
  // A completed, identity-bound receipt no longer needs provider credentials or
  // another status query. Invalid non-null documents fail closed in the reader.
  if (task.operation_type === "video_generation" && task.upstream_result_document != null)
    return executeApiMartVideo(task, {});
  // Existing async image submissions must never fall through to a newly edited
  // synchronous provider/workflow configuration and create another paid job.
  if (task.upstream_workflow_context) {
    assertWorkflowTaskContext(task, task.upstream_workflow_context);
  } else if (task.operation_type !== "video_generation" && (task.upstream_task_id || task.upstream_submission_started_at)
    && (task.protocol !== "apimart" || task.workflow_config_id)) {
    throw new Error("原图片任务已提交，但模型渠道配置已变更；请恢复原 APIMart 渠道后查询，不能重新提交生成");
  }
  if (!task.protocol || !task.base_url || !task.model_id)
    throw new Error("任务模型或 Provider 未配置");
  assertImageEditMaskSupport(task.parameters, { protocol: task.protocol, modelId: task.model_id, operationType: task.operation_type, workflow: Boolean(task.workflow_config_id) }, task.source_urls.length);
  if (!task.encrypted_credentials || !config.PROVIDER_ENCRYPTION_KEY)
    throw new Error("Provider 服务端凭据未配置");
  const credentials = JSON.parse(
    decryptSecret(task.encrypted_credentials, config.PROVIDER_ENCRYPTION_KEY),
  ) as Record<string, string>;
  if (task.operation_type === "video_generation") {
    if (task.protocol !== "apimart") throw new Error("当前视频执行器仅支持已配置的 APIMart 视频模型，请检查 Provider 协议");
    return executeApiMartVideo(task, credentials);
  }
  // Planning has already prepared the public prompt. Validate fresh image-agent
  // tasks without injecting another recipe; polling reuses the persisted prompt.
  const providerPrompt = task.upstream_task_id || task.upstream_submission_started_at ? task.prompt
    : await imageAgentProviderPrompt({ prompt: task.prompt, parameters: task.parameters, operationType: task.operation_type }, async profile => (await postgresPromptRecipeStore(db).active(profile)).version.systemPrompt);
  if (task.workflow_config_id && task.submit_path && task.output_path)
    return executeWorkflow(task, credentials, providerPrompt);
  if (task.protocol === "apimart")
    return executeApiMartImage(task, credentials, providerPrompt);
  const authorization: Record<string, string> = credentials.apiKey
    ? { authorization: `Bearer ${credentials.apiKey}` }
    : {};
  if (task.protocol === "openai" && task.operation_type === "audio_generation")
    return executeOpenAiAudio(task, authorization);
  let response: Response;
  if (
    task.protocol === "openai" &&
    task.source_urls.length
  ) {
    const form = new FormData();
    form.set("model", task.model_id);
    form.set("prompt", providerPrompt);
    form.set("n", "1");
    if (!task.model_id.startsWith("gpt-image-")) form.set("response_format", "b64_json");
    for (const [key, value] of Object.entries(openAiImageParameters(task.parameters, task.model_id))) form.set(key, String(value));
    const sourceAssets = await timing.measure("prepare", () => loadSourceAssets(task.source_urls, task.user_id));
    const editInput = await timing.measure("prepare", () => prepareImageEditInput(sourceAssets, task.parameters, { protocol: task.protocol!, modelId: task.model_id!, operationType: task.operation_type }));
    for (const [index, source] of editInput.references.entries()) {
      form.append(
        "image",
        new Blob([Uint8Array.from(source.bytes).buffer], {
          type: source.mimeType,
        }),
        source.filename || `reference-${index + 1}.png`,
      );
    }
    if (editInput.mask) form.set("mask", new Blob([Uint8Array.from(editInput.mask.bytes).buffer], { type: editInput.mask.mimeType }), editInput.mask.filename || "mask.png");
    await claimProviderSubmission(task);
    response = await timing.measure("provider_request", () => fetchProviderSubmission(`${task.base_url!.replace(/\/$/, "")}/images/edits`, {
      method: "POST",
      headers: authorization,
      body: form,
      signal: AbortSignal.timeout(OPENAI_IMAGE_TIMEOUT_MS),
    }));
  } else {
    const endpoint =
      task.protocol === "openai"
        ? `${task.base_url.replace(/\/$/, "")}/images/generations`
        : task.base_url;
    const payload =
      task.protocol === "openai"
        ? {
            model: task.model_id,
            prompt: providerPrompt,
            n: 1,
            ...(!task.model_id.startsWith("gpt-image-") ? { response_format: "b64_json" } : {}),
            ...openAiImageParameters(task.parameters, task.model_id),
          }
        : {
            model: task.model_id,
            prompt: providerPrompt,
            sourceUrls: task.source_urls,
            credentials: Object.fromEntries(
              Object.entries(credentials).filter(([key]) => key !== "apiKey"),
            ),
          };
    const requestBody = JSON.stringify(payload);
    await claimProviderSubmission(task);
    response = await timing.measure("provider_request", () => fetchProviderSubmission(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...authorization },
      body: requestBody,
      signal: AbortSignal.timeout(180_000),
    }));
  }
  const body = (await timing.measure("provider_response", async () => {
    await assertProviderSubmissionResponse(response, "图片 Provider");
    return response.json();
  })) as {
    data?: Array<{ url?: string; b64_json?: string }>;
    resultUrls?: string[];
    url?: string;
  };
  const outputFormat = task.protocol === "openai" ? openAiImageParameters(task.parameters, task.model_id).output_format || "png" : "png";
  const urls =
    body.resultUrls ??
    body.data
      ?.map(
        (item) =>
          item.url ||
          (item.b64_json ? inlineProviderImageDataUrl(item.b64_json, `image/${outputFormat}`) : ""),
      )
      .filter(Boolean) ??
    (body.url ? [body.url] : []);
  if (!urls.length) throw new Error("Provider 未返回图片结果");
  await recordSyncResult(db, task, { outputs: urls }, config.PROVIDER_ENCRYPTION_KEY!);
  return Promise.all(urls.map(url => fetchProviderResult(url, timing)));
}

async function executeApiMartImage(
  task: WorkRow,
  credentials: Record<string, string>,
  providerPrompt: string,
) {
  const isLayerStudio = task.tool_key === "layer-studio";
  const isSeedream55 = isLayerStudio || (task.model_id === "seedream-5-5" && !task.workflow_config_id);
  if (isLayerStudio && task.model_id !== "seedream-5-5") throw new Error("图层工具原模型配置已改变，不能重新提交");
  if (task.upstream_task_id) {
    // Backfill deadlines for image tasks submitted by the old blocking worker.
    // Subsequent queue invocations must retain the same deadline, not restart it.
    if (!task.poll_deadline_at) {
      const initialized = await db.query<{ poll_deadline_at: string }>(
        "UPDATE tasks SET poll_deadline_at=COALESCE(poll_deadline_at,now()+interval '15 minutes'),updated_at=now() WHERE id=$1 AND execution_token=$2 AND status='processing' RETURNING poll_deadline_at",
        [task.id, task.execution_token],
      );
      if (!initialized.rows[0]) throw new VideoSubmissionClaimLost("任务查询权已改变");
      task.poll_deadline_at = initialized.rows[0].poll_deadline_at;
    }
    if (new Date(task.poll_deadline_at).getTime() <= Date.now()) {
      throw new Error("图片状态查询超时；可恢复查询原任务，不会重新生成");
    }
  }
  const fresh=!task.upstream_task_id&&!task.upstream_submission_started_at;
  const portraitOwner=fresh&&task.request_id?.startsWith("preset-gen:")?await portraitSourceOwner(db,task):undefined;
  let tryout: {tier:"quick"|"hd";provider:{providerId:string;baseUrl:string;apiKey:string}}|undefined;
  if(fresh&&task.request_id?.startsWith("tryout:"+task.user_id+":")){
    const tier=task.parameters.tryoutTier;
    if(!task.provider_id||task.workflow_config_id||task.tool_key!=="canvas-edit"||(tier!=="quick"&&tier!=="hd")||!tryoutModels.some(m=>m.modelId===task.model_id)||!task.source_urls.length||task.original_size_source_id)throw new Error("试款任务与当前模型或参考图规格不匹配，未提交生成");
    await assertTryoutModuleEnabled(db,"canvas-tryout");
    tryout={tier,provider:{providerId:task.provider_id,baseUrl:task.base_url!,apiKey:credentials.apiKey||""}};
  }
  const fabric=Boolean(tryout && task.parameters.tryoutKind==="material");
  const presetId=tryout&&(task.parameters.tryoutKind==="wear"||fabric)&&typeof task.parameters.tryoutPresetId==="string"?task.parameters.tryoutPresetId:undefined;
  const hot=tryout?await lookupReadyTryoutInputs(db,config,{...tryout,ownerId:task.user_id,taskId:task.id,sourceUrls:task.source_urls,presetId,fabric}):undefined;
  const sourceAssets = !fresh||hot ? [] : await loadSourceAssets(task.source_urls, portraitOwner??task.user_id, isSeedream55 ? 1 : 4, isSeedream55 ? 30 * 1024 * 1024 : undefined,presetId,fabric);
  if(fresh&&task.parameters.tryoutFabricRegion!==undefined)await validateQuickImageSource(sourceAssets[0]??(await loadSourceAssets(task.source_urls.slice(0,1),task.user_id))[0],task.parameters);
  if (task.request_id?.startsWith("ic:") && !task.upstream_task_id && !task.upstream_submission_started_at) validateConversationTaskSources(task, sourceAssets);
  if (task.original_size_source_id && !task.upstream_task_id && !task.upstream_submission_started_at) {
    const { hashes } = task.parameters.originalSizeReplay as { hashes: string[] };
    if (!Array.isArray(hashes) || hashes.length !== sourceAssets.length || sourceAssets.some((asset,index) => createHash("sha256").update(asset.bytes).digest("hex") !== hashes[index])) throw new Error("原输入在确认后已变化，未提交付费重出任务");
  }
  if (isSeedream55) for (const source of sourceAssets) await validateSeedream55Reference(source);
  const editInput = !isSeedream55 && sourceAssets.length ? await prepareImageEditInput(sourceAssets, task.parameters, {
    protocol: "apimart", modelId: task.model_id!, operationType: task.operation_type,
  }) : { references: sourceAssets };
  if (!task.upstream_task_id && !task.upstream_submission_started_at && task.parameters.quickImageAction) await validateQuickImageSource(editInput.references[0], task.parameters);
  let sourceImages: Array<SourceAsset | string> = hot??editInput.references;
  let inlineOwnedReferences = false;
  if (!task.upstream_task_id && !task.upstream_submission_started_at && editInput.references.length) {
    // Validate the owned bytes before replacing them with URLs: URL-only adapter
    // validation cannot enforce each model's size, MIME or combined-byte limits.
    const preflight = preflightApiMartImageRequest({ modelId: task.model_id!, prompt: providerPrompt, parameters: task.parameters,
      sourceImages: editInput.references, ...(editInput.mask ? { maskImage: editInput.mask } : {}),
      ...(editInput.markup ? { markupImage: editInput.markup } : {}) });
    if (task.original_size_source_id && preflight.payload.size !== task.parameters.size) throw new Error("原模型不再支持已确认的精确尺寸，未提交重出");
    if(tryout){
      if(editInput.mask||editInput.markup)throw new Error("试款参考图规格不匹配，未提交生成");
      const reference=tryoutReferenceService(db,config);
      const uploaded:string[]=[];
      for(const image of editInput.references){
        if(!image.assetId)throw new Error("试款参考图缺少素材身份，未提交生成");
        uploaded.push(await reference({...tryout,...(image.publicCacheOwner?{companyPortrait:true as const}:{}),ownerId:image.publicCacheOwner??task.user_id,taskId:task.id,sha256:createHash("sha256").update(image.bytes).digest("hex"),read:async()=>image}));
      }
      sourceImages=uploaded;
    } else if(portraitOwner){
      const image=editInput.references[0];
      if(editInput.references.length!==1||!image||!task.provider_id)throw new Error("模特取景须使用唯一的同身份全身参考");
      sourceImages=[await tryoutReferenceService(db,config)({ownerId:portraitOwner,tier:"hd",provider:{providerId:task.provider_id,baseUrl:task.base_url!,apiKey:credentials.apiKey||""},sha256:createHash("sha256").update(image.bytes).digest("hex"),taskId:task.id,read:async()=>image})];
    } else if(config.APIMART_CREATIVE_REFERENCE_TRANSPORT==="provider-upload" && task.tool_key?.startsWith("creative-") && task.operation_type==="inpaint" && !task.workflow_config_id && !task.original_size_source_id && !editInput.mask && !editInput.markup && tryoutModels.some(m=>m.modelId===task.model_id) && /^https:\/\/api\.apimart\.ai(?:\/v1)?\/?$/.test(task.base_url??"")){
      if(!task.provider_id||editInput.references.some(image=>!image.assetId||image.publicCacheOwner))throw new Error("创意改图需要本人原始素材，尚未提交生成");
      const ref=tryoutReferenceService(db,config),provider={providerId:task.provider_id,baseUrl:task.base_url!,apiKey:credentials.apiKey||""};
      sourceImages=[];
      for(const image of editInput.references)sourceImages.push(await ref({ownerId:task.user_id,taskId:task.id,tier:"hd",provider,sha256:createHash("sha256").update(image.bytes).digest("hex"),read:async()=>image}));
    } else if (acceptsInlineEditReferences(task.model_id!, task.base_url!, editInput.references)) {
      if (editInput.references.some(source => !source.assetId || source.publicCacheOwner)) throw new Error("改图需要本人已授权的原始素材，尚未提交生成");
      inlineOwnedReferences = true;
    } else if (task.model_id !== "qwen-image-3.0") {
      if (!config.PROVIDER_IMAGE_PUBLIC_ORIGIN) throw Object.assign(
        new Error("服务端未配置参考图访问域名；尚未上传到供应商或提交生成，请联系管理员配置 PROVIDER_IMAGE_PUBLIC_ORIGIN"),
        { code: "PROVIDER_IMAGE_ORIGIN_REQUIRED" },
      );
      const access = new ProviderImageAccess(db, cache, storage, config.PROVIDER_IMAGE_PUBLIC_ORIGIN);
      sourceImages = [];
      for (const source of editInput.references) {
        if (!source.assetId) throw new Error("参考图缺少素材身份；尚未提交生成");
        sourceImages.push(await access.issue({ taskId: task.id, userId: task.user_id, executionToken: task.execution_token,
          source: { ...source, assetId: source.assetId } }));
      }
    }
  }
  let result: Awaited<ReturnType<typeof stepApiMartImageTask>>;
  try { result = await stepApiMartImageTask({
    baseUrl: task.base_url!,
    apiKey: credentials.apiKey || "",
    modelId: task.model_id!,
    submissionKey: task.id,
    ...(fresh&&config.APIMART_IMAGE_WEBHOOK_ORIGIN?{imageHook:imageHookSubmission(config,task.id,task.base_url!)}:{}),
    prompt: providerPrompt,
    parameters: task.parameters,
    sourceImages,
    inlineOwnedReferences,
    ...(editInput.mask ? { maskImage: editInput.mask } : {}),
    ...(editInput.markup ? { markupImage: editInput.markup } : {}),
    upstreamTaskId: task.upstream_task_id,
    submissionStarted: Boolean(task.upstream_submission_started_at),
    submissionStartedAt: task.upstream_submission_started_at || task.started_at,
    pollDeadlineAt: task.poll_deadline_at,
    inputDownloadRecheckScheduled: Boolean(task.reference_download_recheck_at),
    beforeSubmit: async () => {
      const claim=(client:Pick<typeof db,"query">)=>client.query("UPDATE tasks SET upstream_submission_started_at=now(),updated_at=now() WHERE id=$1 AND execution_token=$2 AND lease_expires_at>now() AND status='processing' AND upstream_submission_started_at IS NULL RETURNING id", [task.id, task.execution_token]);
      const claimed=portraitOwner?await withTransaction(db,async client=>{await assertPortraitSubmission(client,task);return claim(client);}):await claim(db);
      if (!claimed.rows[0]) throw new VideoSubmissionClaimLost();
      task.upstream_submission_started_at = new Date().toISOString();
    },
    onSubmitted: async (id) => {
      task.upstream_task_id = id;
      const persisted = await db.query("UPDATE tasks SET upstream_task_id=$1,poll_deadline_at=COALESCE(poll_deadline_at,now()+interval '15 minutes'),updated_at=now() WHERE id=$2 AND (upstream_task_id IS NULL OR upstream_task_id=$1) RETURNING id", [id, task.id]);
      if (!persisted.rows[0]) throw new VideoSubmissionClaimLost("原上游任务身份已改变");
    },
  }); } catch (error) {
    if((task.request_id?.startsWith("tryout:"+task.user_id+":")||(task.tool_key?.startsWith("creative-")&&config.APIMART_CREATIVE_REFERENCE_TRANSPORT==="provider-upload"))&&error instanceof ApiMartImageProviderFailure&&"referenceDownloadConfirmed" in error&&error.referenceDownloadConfirmed===true){
      await invalidateTryoutReferences(db,task.id).catch(()=>console.warn(JSON.stringify({event:"tryout.reference_invalidation_failed",taskId:task.id})));
    }
    if (!(error instanceof ApiMartImageQueryRetryable) || !task.upstream_task_id) throw error;
    const remaining = new Date(task.poll_deadline_at!).getTime() - Date.now();
    if (!(remaining > 0)) throw new Error("图片状态查询超时；可恢复查询原任务，不会重新生成");
    throw new ApiMartImageTaskPending(Math.min(error.nextPollMs, remaining), { code: error.code, httpStatus: error.httpStatus });
  }
  if (result.status === "pending") throw new ApiMartImageTaskPending(result.nextPollMs,undefined,result.confirmInputDownloadFailure);
  if(task.request_id?.startsWith("tryout:")){
    task.upstream_result_document=await recordTryoutResult(db,task,result.urls,config.PROVIDER_ENCRYPTION_KEY!);
    return downloadTryoutResult(task,task.upstream_result_document,config.PROVIDER_ENCRYPTION_KEY!);
  }
  if (isSeedream55) {
    if (!result.manifest) throw new Error("图层任务缺少结果清单");
    const document = seedream55PublicDocument(task.id, result.manifest);
    const persisted = await db.query(`UPDATE tasks SET upstream_result_document=$1::jsonb,result_document=$2::jsonb,updated_at=now()
      WHERE id=$3 AND user_id=$4 AND execution_token=$5 AND status='processing' AND lease_expires_at>now() AND upstream_result_document IS NULL RETURNING id`,
      [JSON.stringify(result.manifest), JSON.stringify(document), task.id, task.user_id, task.execution_token]);
    if (!persisted.rows.length) throw new TaskExecutionLost("图层结果清单持久化权已改变");
    task.upstream_result_document = result.manifest;
    task.result_document = document;
    return [];
  }
  if(task.request_id?.startsWith("preset-gen:"+task.user_id+":"))return downloadSingleImageOriginal(result.urls);
  return Promise.all(result.urls.map(url => fetchProviderResult(url)));
}

async function executeOpenAiAudio(
  task: WorkRow,
  authorization: Record<string, string>,
) {
  const request = buildOpenAiAudioRequest(
    task.model_id!,
    task.prompt,
    task.parameters,
  );
  const requestBody = JSON.stringify(request.payload);
  await claimProviderSubmission(task);
  const response = await fetch(
    `${task.base_url!.replace(/\/$/, "")}/audio/speech`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...authorization },
      body: requestBody,
      signal: AbortSignal.timeout(180_000),
    },
  );
  await assertProviderSubmissionResponse(response, "音频 Provider");
  const bytes = Buffer.from(await response.arrayBuffer());
  const mimeType = response.headers.get("content-type")?.split(";")[0] || request.mimeType;
  await recordSyncResult(db, task, { base64: bytes.toString("base64"), mimeType }, config.PROVIDER_ENCRYPTION_KEY!);
  return [{ bytes, mimeType }];
}

async function executeApiMartVideo(task: WorkRow, credentials: Record<string, string>) {
  if (!storage.configured) throw new Error("公司对象存储尚未配置，不能保存生成视频");
  if (task.upstream_result_document != null) {
    const receipt = readApiMartVideoReceipt(task.upstream_result_document, {
      taskId: task.id, userId: task.user_id, modelConfigId: task.model_config_id!, modelId: task.model_id!, upstreamTaskId: task.upstream_task_id!,
    })!;
    await assertTaskExecution(task);
    return [await downloadVideoResult(receipt.url)];
  }
  if (task.model_id !== "kling-v4-flash" && task.upstream_task_id && task.poll_deadline_at && new Date(task.poll_deadline_at).getTime() <= Date.now()) {
    throw new Error("视频状态查询超时；可恢复查询原任务，不会重新生成");
  }
  const providerSources = task.upstream_task_id || task.upstream_submission_started_at ? [] : await loadVideoSourceAssets(task.source_urls, task.user_id, task);
  const result = await stepApiMartVideoTask({
    baseUrl: task.base_url!, apiKey: credentials.apiKey || "", modelId: task.model_id!, prompt: task.prompt,
    parameters: task.parameters, sources: providerSources, upstreamTaskId: task.upstream_task_id,
    submissionStarted: Boolean(task.upstream_submission_started_at),
    submissionStartedAt: task.upstream_submission_started_at || task.started_at,
    beforeSubmit: async () => {
      const claimed = await db.query(
        "UPDATE tasks SET upstream_submission_started_at=now(),updated_at=now() WHERE id=$1 AND execution_token=$2 AND lease_expires_at>now() AND status='processing' AND upstream_submission_started_at IS NULL RETURNING id",
        [task.id, task.execution_token],
      );
      if (claimed.rows[0]) task.upstream_submission_started_at = new Date().toISOString();
      return Boolean(claimed.rows[0]);
    },
    onSubmitted: async (id) => {
      task.upstream_task_id = id;
      // Even a stale execution may persist the one already-submitted identity;
      // it may never replace a different ID or submit another generation.
      const persisted = await db.query("UPDATE tasks SET upstream_task_id=$1,poll_deadline_at=COALESCE(poll_deadline_at,now()+interval '20 minutes'),updated_at=now() WHERE id=$2 AND (upstream_task_id IS NULL OR upstream_task_id=$1) RETURNING id", [id, task.id]);
      if (!persisted.rows[0]) throw new VideoSubmissionClaimLost("原上游任务身份已改变");
    },
  });
  if (result.status === "pending") throw new VideoTaskPending(result.nextPollMs);
  const receipt = await saveApiMartVideoReceipt(db, {
    taskId: task.id, userId: task.user_id, modelConfigId: task.model_config_id!, modelId: task.model_id!,
    upstreamTaskId: task.upstream_task_id!, executionToken: task.execution_token,
  }, result);
  task.upstream_result_document = receipt;
  return [await downloadVideoResult(receipt.url)];
}

async function executeWorkflow(
  task: WorkRow,
  credentials: Record<string, string>,
  providerPrompt: string,
) {
  const context = task.upstream_workflow_context
    ? assertWorkflowTaskContext(task, task.upstream_workflow_context) : workflowTaskContext(task);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (credentials.apiKey) {
    headers.authorization = `Bearer ${credentials.apiKey}`;
    headers["x-api-key"] = credentials.apiKey;
  }
  if (credentials.walletApiKey) headers["wallet-api-key"] = credentials.walletApiKey;
  if (task.upstream_task_id) {
    if (!task.upstream_workflow_context || !task.status_path)
      throw new Error("原工作流协议记录或状态地址缺失，不能重新提交生成");
    if (!task.poll_deadline_at) {
      const deadline = await db.query<{ poll_deadline_at: string }>(
        "UPDATE tasks SET poll_deadline_at=COALESCE(poll_deadline_at,now()+($3::int * interval '1 second')),updated_at=now() WHERE id=$1 AND execution_token=$2 AND status='processing' RETURNING poll_deadline_at",
        [task.id, task.execution_token, context.timeoutSeconds],
      );
      if (!deadline.rows[0]) throw new TaskExecutionLost("工作流查询执行权已改变");
      task.poll_deadline_at = deadline.rows[0].poll_deadline_at;
    }
    if (new Date(task.poll_deadline_at).getTime() <= Date.now()) throw new Error("工作流查询已超时");
    const response = await fetch(joinUrl(task.base_url!, task.status_path.replace("{taskId}", encodeURIComponent(task.upstream_task_id))), {
      headers, signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`工作流状态查询失败 ${response.status}`);
    }
    const payload = await response.json();
    const outputs = normalizeWorkflowOutputs(readPath(payload, task.output_path!));
    if (outputs.length) return Promise.all(outputs.map(url => fetchProviderResult(url)));
    const state = String(task.status_value_path ? readPath(payload, task.status_value_path) : "").toLowerCase();
    if ((task.failure_values ?? []).some(value => value.toLowerCase() === state)) throw new Error(`工作流执行失败：${state}`);
    if ((task.success_values ?? []).some(value => value.toLowerCase() === state)) throw new Error("工作流已完成但没有返回结果地址");
    throw new WorkflowTaskPending(context.pollIntervalMs);
  }
  if (task.upstream_submission_started_at) throw new Error("原工作流提交状态待核实，不会重新生成");
  const sourceAssets = await loadSourceAssets(task.source_urls, task.user_id);
  if (
    (task.model_id === "gpt-image-2" || task.model_id === "gpt-image-2-ext") &&
    sourceAssets.length > 16
  ) {
    throw new Error("GPT-Image-2 supports at most 16 reference images");
  }
  const sourceImagesBase64 = sourceAssets.map((asset) =>
    Buffer.from(asset.bytes).toString("base64"),
  );
  const sourceDataUrls = sourceAssets.map(
    (asset, index) =>
      `data:${asset.mimeType || "image/png"};base64,${sourceImagesBase64[index]}`,
  );
  const requestedCount = Number(
    task.parameters.count ?? task.parameters.quantity ?? 1,
  );
  const requestedResolution = String(
    task.parameters.resolution ?? "1k",
  ).toLowerCase();
  const { inputArchive: _inputArchive, promptExclusions: _promptExclusions, ...providerParameters } = task.parameters;
  const variables: Record<string, unknown> = {
    taskId: task.id,
    prompt: providerPrompt,
    ...providerParameters,
    ...parsePromptVariables(providerPrompt),
    count:
      Number.isInteger(requestedCount) &&
      requestedCount >= 1 &&
      requestedCount <= 10
        ? requestedCount
        : 1,
    size:
      typeof task.parameters.size === "string" && task.parameters.size
        ? task.parameters.size
        : "1:1",
    resolution: ["1k", "2k", "4k"].includes(requestedResolution)
      ? requestedResolution
      : "1k",
    sourceUrls: task.source_urls,
    sourceBase64: sourceImagesBase64[0] ?? "",
    sourceImagesBase64,
    sourceDataUrls,
    workflowId: task.workflow_id,
    modelId: task.model_id,
    ...credentials,
    // User JSON prompts and credential/template variables cannot override image cardinality.
    ...(isImageWorkflowTask(task) ? { n: 1, count: 1, quantity: 1 } : {}),
  };
  const body = singleImageWorkflowRequestBody(task, renderTemplate(task.request_template ?? {}, variables));
  const requestBody = JSON.stringify(body);
  await claimProviderSubmission(task, context);
  const submit = await fetch(joinUrl(task.base_url!, task.submit_path!), {
    method: "POST",
    headers,
    body: requestBody,
    signal: AbortSignal.timeout(180_000),
  });
  await assertProviderSubmissionResponse(submit, "工作流");
  const payload = (await submit.json()) as unknown;
  const outputs = normalizeWorkflowOutputs(readPath(payload, task.output_path!));
  if (outputs.length) {
    await recordSyncResult(db, task, { outputs }, config.PROVIDER_ENCRYPTION_KEY!);
    return Promise.all(outputs.map(url => fetchProviderResult(url)));
  }
  const externalId = task.external_task_path
    ? readPath(payload, task.external_task_path)
    : null;
  if ((typeof externalId !== "string" && typeof externalId !== "number") || !String(externalId).trim() || !task.status_path)
    throw new Error("工作流响应中没有任务 ID 或直接结果");
  task.upstream_task_id = String(externalId);
  // Even after losing a lease, recording the ID from our single accepted POST
  // is safe and essential. Never replace another ID or protocol snapshot.
  const persisted = await db.query<{ poll_deadline_at: string }>(
    "UPDATE tasks SET upstream_task_id=$1,poll_deadline_at=COALESCE(poll_deadline_at,now()+($3::int * interval '1 second')),updated_at=now() WHERE id=$2 AND upstream_workflow_context=$4::jsonb AND (upstream_task_id IS NULL OR upstream_task_id=$1) RETURNING poll_deadline_at",
    [task.upstream_task_id, task.id, context.timeoutSeconds, JSON.stringify(context)],
  );
  if (!persisted.rows[0]) throw new VideoSubmissionClaimLost("原工作流任务身份已改变");
  task.poll_deadline_at = persisted.rows[0].poll_deadline_at;
  throw new WorkflowTaskPending(context.pollIntervalMs);
}

function isImageWorkflowTask(task: Pick<WorkRow, "operation_type">) {
  return ["image_generation", "inpaint", "upscale", "batch_image", "seamless_stitch"].includes(task.operation_type);
}

function isBuiltinSingleImageWorkflow(task: WorkRow) {
  // This company protocol processes one input_image and has no output-count parameter.
  // Match the complete shipped template, not just a spoofable model name.
  const expected: Record<string, unknown> = {
    model_code: "sflxjj", task_id: "$taskId", app_key: "$appKey", input_image: "$sourceBase64",
    cut_width: "$cutWidth", redraw_width: "$redrawWidth", blur_amount: "$blurAmount",
    redraw_strength: "$redrawStrength", steps: "$steps",
  };
  const template = task.request_template;
  return task.operation_type === "seamless_stitch" && task.model_id === "sflxjj" && task.protocol === "custom"
    && task.output_path === "data.data.list" && template !== null && typeof template === "object" && !Array.isArray(template)
    && Object.keys(template).length === Object.keys(expected).length
    && Object.entries(expected).every(([key, value]) => (template as Record<string, unknown>)[key] === value);
}

function singleImageWorkflowRequestBody(task: WorkRow, rendered: unknown): unknown {
  if (!isImageWorkflowTask(task)) return rendered;
  const unsafe = () => new Error("图片工作流未满足单张输出契约，尚未提交生成；请管理员将模板设为明确的 n/count/quantity=1，并移除多图、重复或无法确认输出数量的工作流配置");
  if (!rendered || typeof rendered !== "object" || Array.isArray(rendered)) throw unsafe();
  if (isBuiltinSingleImageWorkflow(task)) return rendered;
  if (task.model_id === "sflxjj") throw unsafe();
  const body = { ...rendered } as Record<string, unknown>;
  const counters = ["n", "count", "quantity"];
  const positiveInteger = (value: unknown) => typeof value === "number" ? Number.isSafeInteger(value) && value >= 1
    : typeof value === "string" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
  if (!counters.some(key => Object.hasOwn(body, key))) throw unsafe();
  for (const key of counters) {
    if (!Object.hasOwn(body, key)) continue;
    if (!positiveInteger(body[key])) throw unsafe();
    body[key] = typeof body[key] === "string" ? "1" : 1;
  }
  // Opaque graphs can branch into several generation nodes even with a root n=1.
  // They need a verified single-image adapter, not a guessed count rewrite.
  for (const key of ["workflowId", "workflow_id", "workflow", "graph", "nodes", "nodeInfoList", "node_info_list"]) {
    if (body[key] !== undefined && body[key] !== null && body[key] !== "") throw unsafe();
  }
  const outputCounters = new Set(["n", "count", "quantity", "numimages", "numoutputs", "outputcount", "imagecount", "batchsize", "batchcount"]);
  const check = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) check(item); return; }
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      const normalized = key.replace(/[_-]/g, "").toLowerCase();
      // These are descriptive/algorithm settings, not output cardinality.
      if (["metadata", "seed", "seeds", "steps"].includes(normalized)) continue;
      if (outputCounters.has(normalized) && (!positiveInteger(item) || Number(item) !== 1)) throw unsafe();
      if (normalized === "repeat" && item !== 1 && item !== "1") throw unsafe();
      if (["requests", "tasks", "jobs", "batch"].includes(normalized) && Array.isArray(item) && item.length > 1) throw unsafe();
      if (["prompt", "extra"].includes(normalized)) {
        if (typeof item !== "string" || /--(?:repeat|r)(?=$|[\s=:\d])/i.test(item)) throw unsafe();
      }
      check(item);
    }
  };
  check(body);
  return body;
}

function joinUrl(base: string, path: string) {
  return `${base.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
}

type SourceAsset = ProviderVideoSource & {
  publicCacheOwner?:string;
  assetId?: string;
  etag?: string;
  objectKey: string;
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
};

async function loadSourceAssets(urls: string[], userId: string, concurrency = 4, maxBytes?: number,presetId?:string,fabric=false): Promise<SourceAsset[]> {
  const assets: SourceAsset[] = [];
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < urls.length) {
      const index = nextIndex++;
      assets[index] = await loadSourceAsset(urls[index]!, userId, maxBytes,index===(fabric?1:0)?presetId:undefined,fabric);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), urls.length) }, worker));
  return assets;
}

async function loadSourceAsset(url: string, userId: string, maxBytes?: number,presetId?:string,fabric=false): Promise<SourceAsset> {
  const match = url.match(/^\/api\/assets\/([0-9a-f-]{36})\/content$/i);
  if (!match) throw new Error("参考图不是公司素材地址");
  const result = await db.query<{
    owner_user_id?:string;
    object_key: string;
    mime_type: string;
    filename: string;
    byte_size: number;
    metadata?: Record<string, unknown>;
  }>(
    presetId?`SELECT a.owner_user_id,a.object_key,a.mime_type,a.filename,a.byte_size::int,a.metadata FROM assets a WHERE a.id=$1 AND ${fabric?publishedFabric("$2"):allowedPreset("$2")}`:"SELECT object_key,mime_type,filename,byte_size::int,metadata FROM assets WHERE id=$1 AND owner_user_id=$2 AND status='ready' AND deleted_at IS NULL",
    [match[1], presetId??userId],
  );
  const asset = result.rows[0];
  if (!asset) throw new Error("参考图不存在或无权访问");
  if (maxBytes && asset.byte_size > maxBytes) throw new Error("参考图超过 30 MiB");
  const object = await readSourceAssetObject(storage, asset.object_key);
  return {
    assetId: match[1]!,
    ...(presetId&&asset.owner_user_id?{publicCacheOwner:asset.owner_user_id}:{}),
    etag: object.ETag,
    objectKey: asset.object_key,
    bytes: maxBytes ? await readBoundedImage(object.Body!.transformToWebStream(), maxBytes, asset.byte_size) : await object.Body!.transformToByteArray(),
    mimeType: asset.mime_type,
    filename: asset.filename,
    ...videoSourceMetadata(asset.metadata),
  };
}

async function loadVideoSourceAssets(urls: string[], userId: string, task: Pick<WorkRow, "id" | "execution_token" | "model_id" | "parameters">): Promise<ProviderVideoSource[]> {
  const sources: ProviderVideoSource[] = [];
  if (urls.length && !config.PROVIDER_IMAGE_PUBLIC_ORIGIN) throw new Error("服务端未配置参考素材访问域名，尚未提交视频生成");
  const access = urls.length ? new ProviderImageAccess(db, cache, storage, config.PROVIDER_IMAGE_PUBLIC_ORIGIN!) : null;
  for (const url of urls) {
    const id = url.match(/^\/api\/assets\/([0-9a-f-]{36})\/content$/i)?.[1];
    if (!id) throw new Error("参考素材不是公司素材地址");
    const stored = await db.query<{ object_key: string; mime_type: string; filename: string; byte_size: number }>(
      "SELECT object_key,mime_type,filename,byte_size FROM assets WHERE id=$1 AND owner_user_id=$2 AND status='ready' AND deleted_at IS NULL", [id, userId],
    );
    const asset = stored.rows[0];
    if (!asset) throw new Error("参考素材不存在或无权访问");
    const byteSize = Number(asset.byte_size);
    const isImage = asset.mime_type.startsWith("image/");
    if (isImage && byteSize > 10 * 1024 * 1024) throw new Error("视频参考图片不能超过 10MB");
    const object = await readSourceAssetObject(storage, asset.object_key);
    if (!object.Body) throw new Error("参考素材内容为空或无法读取");
    // Images keep one validated original buffer; video/audio are probed as streams.
    const bytes = isImage ? await object.Body.transformToByteArray() : new Uint8Array();
    if (isImage && bytes.byteLength !== byteSize) throw new Error("参考素材实际大小与存储记录不一致，请重新上传");
    const metadata = isImage ? await probeMediaBytes(bytes, asset.mime_type)
      : await probeMediaStream(object.Body.transformToWebStream(), asset.mime_type, byteSize, task.model_id === "kling-v4-flash" && task.parameters.videoMode !== "extend");
    if (!object.ETag || object.ContentLength !== byteSize) throw new Error("参考素材原件标识或大小已改变，尚未提交生成");
    const identity = { taskId: task.id, userId, executionToken: task.execution_token };
    const publicUrl = isImage
      ? await access!.issue({ ...identity, source: { assetId: id, objectKey: asset.object_key, bytes, mimeType: asset.mime_type, filename: asset.filename, etag: object.ETag } })
      : await access!.issueMedia({ ...identity, source: { assetId: id, objectKey: asset.object_key, byteSize, mimeType: asset.mime_type, etag: object.ETag } });
    sources.push({ bytes, byteSize, mimeType: asset.mime_type, ...metadata, publicUrl });
  }
  return sources;
}

async function storeResults(
  task: WorkRow,
  results: ProviderResult[],
) {
  if (!storage.configured)
    throw new Error("公司对象存储尚未配置，不能保存生成结果");
  if (task.original_size_source_id && (results.length !== 1 || !results[0] || !("bytes" in results[0]) || !["image/png","image/jpeg","image/webp"].includes(results[0].mimeType))) throw new ImageResultProcessingError("INVALID_IMAGE_RESULT_INPUT","未返回已确认的一张静态图片，无法验证原尺寸");
  const urls: string[] = [];
  for (const [index, result] of results.entries()) {
    if(task.parameters.tryoutFabricRegion!==undefined&&(!("bytes" in result)||!["image/png","image/jpeg","image/webp"].includes(result.mimeType)))throw new ImageResultProcessingError("INVALID_IMAGE_RESULT_INPUT","局部换料未返回可处理的单帧图片，不会展示为成功结果");
    if ("bytes" in result && ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(result.mimeType)) {
      const primary = await storeImageResult({
        expectedOriginalSize: task.original_size_source_id ? String(task.parameters.size) : undefined,
        result, parameters: task.parameters, resultIndex: index,
        providerNativeTransparency: task.protocol === "apimart" && task.model_id === NANO_BANANA_3_MODEL,
        prepareEditInput: async () => {
          if(task.parameters.tryoutFabricRegion!==undefined)return {references:await loadSourceAssets(task.source_urls.slice(0,1),task.user_id)};
          const archive = task.parameters.inputArchive as Record<string, unknown> | undefined;
          if (archive?.maskReferenceIndex === undefined && !task.parameters.quickImageAction) return { references: [] };
          return prepareImageEditInput(await loadSourceAssets(task.source_urls, task.user_id), task.parameters,
            { protocol: task.protocol!, modelId: task.model_id!, operationType: task.operation_type });
        },
        save: async (role, image, metadata) => saveResultAsset(task, index, image, role, metadata),
        updateMetadata: async (asset, metadata) => {
            await assertTaskExecution(task);
          await db.query("UPDATE assets SET metadata=COALESCE(metadata,'{}'::jsonb) || $1::jsonb,updated_at=now() WHERE id=$2 AND owner_user_id=$3", [JSON.stringify(metadata), asset.assetId, task.user_id]);
        },
      });
      await recordAssetEvent(db, {
        assetId: primary.assetId, actor: null, eventType: "asset.generated",
        idempotencyKey: `task:${task.id}:asset:${primary.assetId}:generated`,
        metadata: { resultIndex: index, operationType: task.operation_type },
      });
        scheduleAssetThumbnails(db, storage, primary.assetId);
      urls.push(`/api/assets/${primary.assetId}/content`);
      continue;
    }
    const asset = await saveResultAsset(task, index, result, "primary", {});
    await recordAssetEvent(db, {
      assetId: asset.assetId, actor: null, eventType: "asset.generated",
      idempotencyKey: `task:${task.id}:asset:${asset.assetId}:generated`,
      metadata: { resultIndex: index, operationType: task.operation_type },
    });
    urls.push(`/api/assets/${asset.assetId}/content`);
  }
  return urls;
}

async function saveResultAsset(task: WorkRow, index: number, result: ProviderResult, role: string, metadata: Record<string, unknown>) {
      await assertTaskExecution(task);
    const id = randomUUID();
    const extension =
      result.mimeType.startsWith("image/")
        ? imageResultExtension(result.mimeType)
          : result.mimeType.includes("webm")
            ? "webm"
            : result.mimeType.startsWith("video/")
              ? videoFileExtension(result.mimeType)
              : result.mimeType.includes("wav")
                ? "wav"
                : result.mimeType.includes("aac")
                  ? "aac"
                  : result.mimeType.includes("ogg")
                    ? "ogg"
                    : result.mimeType.startsWith("audio/")
                      ? "mp3"
                      : "png";
    const filename = `task-${task.id}-${index + 1}${role === "primary" ? "" : `-${role}`}.${extension}`;
    const key = `users/${task.user_id}/generated/${task.id}/${filename}`;
    if ("filePath" in result) await storage.putFile(key, result.filePath, result.byteSize, result.mimeType);
    else await storage.put(key, result.bytes, result.mimeType);
    const kind = result.mimeType.startsWith("video/")
      ? "video"
      : result.mimeType.startsWith("audio/")
        ? "other"
        : "image";
    const direction = classifyDesignDirection({
      operationType: task.operation_type,
      prompt: task.prompt,
      tool: task.parameters.tool,
    });
    const asset = await db.query<{ id: string }>(
      `INSERT INTO assets(id,owner_user_id,department_id,project_external_id,task_id,object_key,filename,mime_type,byte_size,kind,source,operation_type,prompt,model_config_id,status,primary_direction,secondary_directions,direction_rule_version,direction_evidence,metadata)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'ready',$15,$16,$17,$18,$19)
            ON CONFLICT(object_key) DO UPDATE SET status='ready',byte_size=EXCLUDED.byte_size,mime_type=EXCLUDED.mime_type,
              primary_direction=EXCLUDED.primary_direction,secondary_directions=EXCLUDED.secondary_directions,
              direction_rule_version=EXCLUDED.direction_rule_version,direction_evidence=EXCLUDED.direction_evidence,metadata=EXCLUDED.metadata,updated_at=now()
            RETURNING id`,
      [
        id,
        task.user_id,
        task.department_id,
        task.project_id,
        task.id,
        key,
        filename,
        result.mimeType,
        "filePath" in result ? result.byteSize : result.bytes.byteLength,
        kind,
        task.operation_type === "image_generation" ||
        task.operation_type === "video_generation" ||
        task.operation_type === "audio_generation"
          ? "generation"
          : "edit",
        task.operation_type,
        task.prompt,
        task.model_config_id,
        direction.primaryDirection,
        JSON.stringify(direction.secondaryDirections),
        direction.ruleVersion,
        JSON.stringify(direction.evidence),
        JSON.stringify(task.request_id?.startsWith("preset-gen:")?{...metadata,source:"model-preset-library"}:metadata),
      ],
    );
    return { assetId: asset.rows[0]!.id, mimeType: result.mimeType, filename };
}

function mockSvg(id: string) {
  const hue = [...id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="hsl(${hue} 65% 46%)"/><circle cx="512" cy="440" r="260" fill="white" opacity=".7"/><text x="512" y="900" text-anchor="middle" font-family="sans-serif" font-size="40" fill="white">Wireless Canvas QA ${id.slice(0, 8)}</text></svg>`;
}

async function workerLoop() {
  let claimFailures = 0;
  while (!stopping) {
    let taskId: string | null;
    try {
      taskId = await nextTask();
      claimFailures = 0;
    } catch {
      const retryMs = Math.min(30_000, 500 * 2 ** Math.min(claimFailures++, 6));
      console.error(JSON.stringify({ event: "worker.queue_claim_failed", retryMs }));
      if (!stopping) await Bun.sleep(retryMs);
      continue;
    }
    // A signal may arrive while Redis is returning. PostgreSQL retains popped
    // but unclaimed tasks for reconciliation on the next healthy worker.
    if (stopping) break;
    if (!taskId) {
      await Bun.sleep(500);
      continue;
    }
    activeTaskIds.add(taskId);
    try {
      await runTask(taskId);
    } catch {
      console.error(JSON.stringify({ event: "worker.task_execution_error", taskId }));
    } finally {
      activeTaskIds.delete(taskId);
    }
  }
}

async function reconcileTaskQueue() {
  if (stopping || queueReconciliation) return;
  queueReconciliation = (async () => {
    try {
      const recovered = await restoreWaitingTasksToQueue(db, cache);
      if (recovered) console.log(JSON.stringify({ event: "worker.queue_reconciled", recovered }));
      await pruneTryoutReferences(db).catch(()=>console.warn(JSON.stringify({event:"tryout.reference_prune_failed"})));
    } catch {
      console.error(JSON.stringify({ event: "worker.queue_reconciliation_failed" }));
    }
  })();
  try { await queueReconciliation; } finally { queueReconciliation = null; }
}

function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  clearInterval(queueReconciliationTimer);
  repairWork = repairScheduler?.stop();
  clearInterval(usageRollupTimer);
  clearInterval(portraitTimer);
  void workerHealth?.stop();
  console.log(JSON.stringify({ event: "worker.draining", signal, activeTasks: activeTaskIds.size, graceSeconds: config.WORKER_SHUTDOWN_GRACE_SECONDS }));
  // Do not clear leases, refund, or abort submitted work. Active tasks retain
  // their heartbeat until normal completion; after the limit recovery uses the
  // durable submission marker/ID, never a replayed paid POST.
  shutdownTimer = setTimeout(() => {
    console.error(JSON.stringify({ event: "worker.drain_timeout", activeTasks: activeTaskIds.size }));
    process.exit(1);
  }, config.WORKER_SHUTDOWN_GRACE_SECONDS * 1000);
  shutdownTimer.unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
let workerHealth: ReturnType<typeof startWorkerHealth> | undefined;
// Container restarts can reuse PID 1 and /tmp. A previous process heartbeat
// must not make this instance healthy before dependency initialization.
await resetWorkerHealth();
cache = await createCache(config.REDIS_URL);
writeTryoutPreview=createTryoutPreviewWriter(db,cache);
await reconcileTaskQueue();
console.log(JSON.stringify({ event: "worker.started", concurrency: config.WORKER_CONCURRENCY }));
if (!stopping) workerHealth = startWorkerHealth({
  probe: () => Promise.all([db.query("SELECT 1"), cache.ping()]),
  isRunning: () => !stopping,
});
if (!stopping) queueReconciliationTimer = setInterval(() => void reconcileTaskQueue(), 60_000);
if (!stopping && config.RESULT_REPAIR_ENABLED === "true")
  repairScheduler = startTaskRepairScheduler(db, cache, config.RESULT_REPAIR_MAX_ATTEMPTS, config.RESULT_REPAIR_INTERVAL_SECONDS);
async function runUsageRollups() {
  if (stopping || usageRollupWork) return;
  usageRollupWork = (async () => {
    try {
      await scheduleUsageRollupMaintenance(db);
      // At most three independent daily transactions; no model calls, billing
      // changes or raw business data are involved in this maintenance task.
      for (let day = 0; day < 3 && !stopping; day++) {
        const results = await processUsageRollups(db, 1);
        const result = results[0];
        if (result?.status === "failed") console.error(JSON.stringify({ event: "worker.usage_rollup_failed", failureCode: result.failureCode, jobId: result.jobId }));
        if (!result || result.status === "idle" || result.status === "deferred") break;
      }
    } catch { console.error(JSON.stringify({ event: "worker.usage_rollup_unavailable" })); }
  })();
  try { await usageRollupWork; } finally { usageRollupWork = null; }
}
if (!stopping) {
  const warm=createTryoutPrewarm(db,storage,config);
  const refresh=()=>{if(!portraitWork&&!stopping)portraitWork=warm.maintain(()=>stopping).catch(()=>console.warn(JSON.stringify({event:"tryout.preset_prewarm_unavailable"}))).finally(()=>{portraitWork=undefined;});};
  portraitTimer=setTimeout(()=>{if(!stopping){refresh();portraitTimer=setInterval(refresh,48*3600_000);}},5*60_000);
  void runUsageRollups();
  usageRollupTimer = setInterval(() => void runUsageRollups(), 60_000);
}
const workers = Array.from({ length: config.WORKER_CONCURRENCY }, () =>
  workerLoop(),
);
await Promise.all(workers);
await closeSubmissionPool();
await queueReconciliation;
await repairWork;
await usageRollupWork;
await portraitWork;
await workerHealth?.stop();
await Promise.allSettled([db.end(), cache.quit()]);
clearTimeout(shutdownTimer);
console.log(JSON.stringify({ event: "worker.stopped" }));
