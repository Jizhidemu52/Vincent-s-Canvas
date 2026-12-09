import { NANO_BANANA_3_MODEL } from "../../../shared/nano-banana-image-options";
import { RecraftOutputInvalid } from "../../src/recraft-image";
import { classifyResultFailure, pauseOwnedTask, startTaskRepairScheduler } from "../../src/task-repair";
import { storeImageResult, imageResultExtension, ImageResultPersistenceError } from "../../src/image-result-storage";
import { recordAssetEvent } from "../../src/asset-events";
import { classifyDesignDirection } from "../../src/design-direction";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import { settleReservation } from "../../src/billing";
import { withTransaction } from "../../src/db-transaction";
import { acquireModelLease, releaseModelLease, renewTaskLease, startTaskLeaseHeartbeat, TaskExecutionLost } from "../../src/model-concurrency";
import { popReadyTask, removeQueuedTask, scheduleQueuedTask } from "../../src/task-queue";
import { canAutomaticallyRetryTask, queueScore, recalculateBatch, restoreWaitingTasksToQueue, TASK_LEASE_SECONDS, transitionTask } from "../../src/tasks";
import { stepApiMartVideoTask, VideoProviderFailure, VideoSubmissionClaimLost, VideoTaskPending, type ApiMartVideoInput } from "../../src/media-runtime";
import { ApiMartImageProviderFailure, ApiMartImageQueryRetryable, ApiMartImageTaskPending, stepApiMartImageTask, type ApiMartImageTaskInput } from "../../src/apimart-image";
import { ProviderSubmissionRejected, submissionWasNotSent } from "../../src/provider-submission-policy";
import { createIsolatedPostgres } from "../helpers/isolated-postgres";
import { createIsolatedQueueCache } from "../helpers/isolated-queue-cache";
import { disposeProviderResults, downloadVideoResult } from "../../src/media-result-file";
import { WorkflowTaskPending } from "../../src/workflow-task-context";
import { PromptOptimizationError } from "../../src/prompt-safety";
import { readApiMartVideoReceipt, saveApiMartVideoReceipt } from "../../src/video-provider-receipt";

const integration = process.env.PGLITE_RUNTIME_PATH && process.env.QUEUE_TEST_REDIS_URL ? test : test.skip;
const redisTest = process.env.QUEUE_TEST_REDIS_URL ? test : test.skip;

test("heartbeat survives a transient database error and stops only on a definite ownership mismatch", async () => {
  let calls = 0;
  const db = { query: async () => {
    calls++;
    if (calls === 1) throw new Error("connection reset");
    return { rows: calls < 4 ? [{ expires_ms: Date.now() + 1000 }] : [] };
  } } as unknown as Parameters<typeof startTaskLeaseHeartbeat>[0];
  let renewed!: () => void;
  const completed = new Promise<void>(resolve => { renewed = resolve; });
  const cache = { eval: async () => { renewed(); return 1; } } as unknown as Parameters<typeof startTaskLeaseHeartbeat>[1];
  const heartbeat = startTaskLeaseHeartbeat(db, cache, { taskId: "heartbeat-test", executionToken: "owned", slotToken: "slot", modelConfigId: null }, 0.06);
  try {
    await completed;
    heartbeat.assertOwned();
    while (calls < 4) await Bun.sleep(10);
    expect(() => heartbeat.assertOwned()).toThrow(TaskExecutionLost);
  } finally { await heartbeat.stop(); }
});

redisTest("delayed tasks cannot pop before due time; ready priority and atomic promotion are retained", async () => {
  const fixture = await createIsolatedQueueCache();
  try {
    await scheduleQueuedTask(fixture.cache, "future-urgent", queueScore("urgent", 2_000), 2_000, 1_000);
    await scheduleQueuedTask(fixture.cache, "ready-normal", queueScore("normal", 1_000), 1_000, 1_000);
    await scheduleQueuedTask(fixture.cache, "cancelled", queueScore("urgent", 1_500), 1_500, 1_000);
    await removeQueuedTask(fixture.cache, "cancelled");
    expect(await popReadyTask(fixture.cache, 1_000)).toBe("ready-normal");
    expect(await popReadyTask(fixture.cache, 1_999)).toBeNull();
    expect(await fixture.zCard("tasks:delayed")).toBe(1);
    const claims = await Promise.all(Array.from({ length: 10 }, () => popReadyTask(fixture.cache, 2_000)));
    expect(claims.filter(Boolean)).toEqual(["future-urgent"]);
    expect(await fixture.zCard("tasks:delayed")).toBe(0);
  } finally { await fixture.close(); }
});

async function databaseFixture(kind: "image" | "video" = "video") {
  const sql = await createIsolatedPostgres();
  const redis = await createIsolatedQueueCache();
  const user = randomUUID(), provider = randomUUID(), model = randomUUID();
  await sql.db.query("INSERT INTO users(id,username,display_name,role) VALUES($1,$2,'Queue fixture','designer')", [user, `queue-${user}`]);
  await sql.db.query("INSERT INTO providers(id,name,protocol,base_url) VALUES($1,'Queue fixture','apimart','https://provider.invalid/v1')", [provider]);
  await sql.db.query("INSERT INTO model_configs(id,provider_id,name,model_id,concurrency_limit) VALUES($1,$2,'Queue fixture',$3,3)", [model, provider, kind === "image" ? "gpt-image-2.5-flare" : "wan2.7"]);
  async function task() {
    const id = randomUUID();
    await sql.db.query("INSERT INTO tasks(id,request_id,user_id,project_id,operation_type,model_config_id,prompt) VALUES($1,$2,$3,'queue-fixture',$6,$4,$5)", [id, `request-${id}`, user, model, `task-${id}`, `${kind}_generation`]);
    await sql.db.query("INSERT INTO credit_reservations(request_id,user_id,operation_type,quantity,credits,rmb_cost,price_snapshot,status) VALUES($1,$2,$3,1,0,0,'{\"billingDisabled\":true}','held')", [`request-${id}`, user, `${kind}_generation`]);
    return id;
  }
  return { ...sql, redis, model, task, close: async () => { await redis.close(); await sql.close(); } };
}

async function productionWorker(dependencies: Record<string, unknown>, realResultWriter = false) {
  dependencies = { NANO_BANANA_3_MODEL, RecraftOutputInvalid, disposeProviderResults, WorkflowTaskPending, ApiMartImageQueryRetryable, PromptOptimizationError, readApiMartVideoReceipt, saveApiMartVideoReceipt, ...dependencies };
  // Exercise the real orchestration/provider functions without importing the
  // worker entrypoint (which intentionally starts configured production services).
  const file = await Bun.file(new URL("../../src/worker.ts", import.meta.url)).text();
  const source = ts.createSourceFile("worker.ts", file, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const names = ["runTask", "deferTask", "assertTaskExecution", "executeApiMartVideo", "executeApiMartImage"];
  if (realResultWriter) names.push("storeResults", "saveResultAsset");
  const code = names.map(name => {
    const node = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    if (!node) throw new Error(`Missing production function ${name}`);
    return node.getText(source);
  }).join("\n");
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return new Function("classifyResultFailure", "pauseOwnedTask", ...Object.keys(dependencies), `${js};
    async function executeProvider(task) { return task.operation_type === 'video_generation'
      ? executeApiMartVideo(task,{apiKey:'fixture-only'}) : executeApiMartImage(task,{apiKey:'fixture-only'},task.prompt); }
    return {runTask};`)(classifyResultFailure, pauseOwnedTask, ...Object.values(dependencies)) as { runTask(id: string): Promise<void> };
}

integration("ordinary image recovers from ENOSPC using the production timer, same upstream ID and original PNG", async () => {
  const fixture = await databaseFixture("image"), { db, redis } = fixture;
  let scheduler: ReturnType<typeof startTaskRepairScheduler> | undefined;
  const objects = new Map<string, Buffer>();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAFUlEQVR4nGP8////fwYGBgYWEAHCAD4KBAICIHhuAAAAAElFTkSuQmCC", "base64");
  const methods: string[] = [];
  let writes = 0;
  const worker = await productionWorker({
    db, cache: redis.cache, randomUUID, TASK_LEASE_SECONDS, config: { TASK_MOCK_MODE: "false", RESULT_REPAIR_MAX_ATTEMPTS: 3 },
    acquireModelLease, releaseModelLease, startTaskLeaseHeartbeat, TaskExecutionLost, withTransaction, settleReservation,
    scheduleQueuedTask, queueScore, canAutomaticallyRetryTask, recalculateBatch, VideoTaskPending, ApiMartImageTaskPending,
    VideoSubmissionClaimLost, VideoProviderFailure, ApiMartImageProviderFailure, ProviderSubmissionRejected, submissionWasNotSent,
    readProviderSubmissionDiagnostics: () => undefined, ImageResultPersistenceError, storeImageResult, imageResultExtension,
    recordAssetEvent, classifyDesignDirection, scheduleAssetThumbnails: () => {},
    createGenerationTiming: () => ({ measure: (_stage: string, action: () => unknown) => action(), finish() {} }),
    loadSourceAssets: async () => [],
    stepApiMartImageTask: (input: ApiMartImageTaskInput) => stepApiMartImageTask(input, { fetch: async (url, init) => {
      const method = init?.method ?? "GET";
      methods.push(method);
      if (method === "POST") return Response.json({ data: [{ task_id: "original-remote" }] });
      expect(String(url)).toContain("/tasks/original-remote");
      return Response.json({ data: { status: "completed", result: { images: [{ url: "https://provider.invalid/returned.png" }] } } });
    } }),
    fetchProviderResult: async (url: string) => {
      expect(url).toBe("https://provider.invalid/returned.png");
      return { bytes: png, mimeType: "image/png" };
    },
    storage: { configured: true, put: async (key: string, bytes: Uint8Array) => {
      if (++writes === 1) throw Object.assign(new Error("fixture disk full"), { code: "ENOSPC" });
      objects.set(key, Buffer.from(bytes));
    } },
  }, true);
  try {
    const id = await fixture.task();
    const state = async () => (await db.query("SELECT status,paused_kind,repair_error_code,repair_attempts,attempts,upstream_submission_started_at,upstream_task_id,result_urls FROM tasks WHERE id=$1", [id])).rows[0];
    const next = async (deadline: number) => {
      while (Date.now() < deadline) {
        const ready = await popReadyTask(redis.cache);
        if (ready) { expect(ready).toBe(id); return worker.runTask(ready); }
        await Bun.sleep(250);
      }
      throw new Error("Timed out waiting for scheduled original task");
    };
    await worker.runTask(id);
    await next(Date.now() + 10_000);
    const paused = await state(), start = Date.now();
    expect(paused).toMatchObject({ status: "paused", paused_kind: "result_repair", repair_error_code: "STORAGE_ENOSPC", attempts: 1, repair_attempts: 0 });
    expect((await db.query("SELECT status FROM credit_reservations WHERE request_id=$1", [`request-${id}`])).rows[0].status).toBe("held");
    scheduler = startTaskRepairScheduler(db, redis.cache, 3, 60);
    await next(start + 135_000);
    const result = await state();
    expect(result).toMatchObject({ status: "success", paused_kind: null, repair_attempts: 1, attempts: 1, upstream_task_id: "original-remote", upstream_submission_started_at: paused.upstream_submission_started_at });
    expect(methods).toEqual(["POST", "GET", "GET"]);
    expect(writes).toBe(2);
    const assets = (await db.query("SELECT id,object_key,mime_type FROM assets WHERE task_id=$1", [id])).rows;
    expect(assets).toHaveLength(1);
    expect(assets[0].mime_type).toBe("image/png");
    expect(objects.get(assets[0].object_key)).toEqual(png);
    expect(result.result_urls).toEqual([`/api/assets/${assets[0].id}/content`]);
    expect((await db.query("SELECT status FROM credit_reservations WHERE request_id=$1", [`request-${id}`])).rows[0].status).toBe("captured");
    expect((await db.query("SELECT count(*)::int AS n FROM generation_history WHERE task_id=$1", [id])).rows[0].n).toBe(1);
    const elapsedMs = Date.now() - start;
    expect(elapsedMs).toBeLessThan(300_000);
    console.log(JSON.stringify({ fixture: "ordinary-image-storage-repair", elapsedMs, mediaPosts: 1, polls: 2, savedBytes: png.length }));
  } finally { await scheduler?.stop(); await fixture.close(); }
}, 160_000);

integration("reference download failures recheck the original ID after three seconds and settle only definitive outcomes", async () => {
  const fixture = await databaseFixture("image"), { db, redis } = fixture;
  try {
    const cases = new Map<string, { outcome: string; polls: number[]; posts: number }>();
    for (const outcome of ["success", "failed", "paused"]) cases.set(await fixture.task(), { outcome, polls: [], posts: 0 });
    const failed = { data: { status: "failed", error: { code: "input_image_download", message: "HTTP 410" } } };
    const worker = await productionWorker({
      db, cache: redis.cache, randomUUID, TASK_LEASE_SECONDS, config: { TASK_MOCK_MODE: "false", RESULT_REPAIR_MAX_ATTEMPTS: 3 },
      acquireModelLease, releaseModelLease, startTaskLeaseHeartbeat, TaskExecutionLost, withTransaction, settleReservation,
      scheduleQueuedTask, queueScore, canAutomaticallyRetryTask, recalculateBatch, VideoTaskPending, ApiMartImageTaskPending,
      VideoSubmissionClaimLost, VideoProviderFailure, ApiMartImageProviderFailure, ProviderSubmissionRejected, submissionWasNotSent,
      readProviderSubmissionDiagnostics: () => undefined, loadSourceAssets: async () => [], storage: { configured: true },
      createGenerationTiming: () => ({ measure: (_stage: string, action: () => unknown) => action(), finish() {} }),
      storeResults: async (task: { id: string }) => [`/api/assets/${task.id}/content`],
      fetchProviderResult: async () => ({ bytes: new Uint8Array([1]), mimeType: "image/png" }),
      stepApiMartImageTask: (input: ApiMartImageTaskInput) => stepApiMartImageTask(input, { fetch: async (url, init) => {
        if (init?.method === "POST") {
          const id = JSON.parse(String(init.body)).prompt.slice(5);
          cases.get(id)!.posts++;
          return Response.json({ data: [{ task_id: id }] });
        }
        const c = cases.get(new URL(url).pathname.split("/tasks/")[1]!)!;
        c.polls.push(Date.now());
        if (c.polls.length === 1 || c.outcome === "failed") return Response.json(failed);
        if (c.outcome === "paused") return new Response(null, { status: 410 });
        return Response.json({ data: { status: "completed", result: { images: [{ url: "https://provider.invalid/recovered.png" }] } } });
      } }),
    });
    for (const id of cases.keys()) await worker.runTask(id);
    const stopAt = Date.now() + 18_000;
    while ([...cases.values()].some(c => c.polls.length < 2)) {
      if (Date.now() > stopAt) throw new Error("Original task was not rechecked");
      const ready = await popReadyTask(redis.cache);
      if (ready) await worker.runTask(ready);
      else await Bun.sleep(75);
    }
    for (const [id, c] of cases) {
      const row = (await db.query("SELECT t.status,t.attempts,t.upstream_task_id,t.reference_download_recheck_at,r.status AS reservation,(SELECT count(*)::int FROM generation_history h WHERE h.task_id=t.id) AS history FROM tasks t JOIN credit_reservations r ON r.request_id=t.request_id WHERE t.id=$1", [id])).rows[0];
      expect(row).toMatchObject({ status: c.outcome, attempts: 1, upstream_task_id: id,
        reservation: c.outcome === "success" ? "captured" : c.outcome === "failed" ? "released" : "held", history: c.outcome === "paused" ? 0 : 1 });
      expect(row.reference_download_recheck_at).toBeTruthy();
      expect(c.posts).toBe(1);
      expect(c.polls).toHaveLength(2);
      expect(c.polls[1]! - c.polls[0]!).toBeGreaterThanOrEqual(2990);
    }
  } finally { await fixture.close(); }
}, 40_000);

for (const kind of ["video", "image"] as const) integration(`30 mock ${kind}s release worker slots, preserve model inflight quota and recover without a second POST`, async () => {
  const fixture = await databaseFixture(kind);
  const { db, redis, model } = fixture;
  const submitted = new Map<string, { polls: number; complete: boolean }>();
  let inflight = 0, maxInflight = 0, posts = 0, referenceLoads = 0;
  const fakeFetch = async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const prompt = JSON.parse(String(init.body)).prompt as string;
      expect(submitted.has(prompt)).toBe(false);
      submitted.set(prompt, { polls: 0, complete: false });
      posts++; inflight++; maxInflight = Math.max(maxInflight, inflight);
      return Response.json({ data: [{ task_id: prompt }] });
    }
    if (url.includes("/tasks/")) {
      const id = decodeURIComponent(new URL(url).pathname.split("/tasks/")[1]!);
      const remote = submitted.get(id)!;
      if (++remote.polls < 2) return Response.json({ data: { status: "processing" } });
      if (!remote.complete) { remote.complete = true; inflight--; }
      const result = kind === "image" ? { images: [{ url: `https://provider.invalid/files/${id}.png` }] }
        : { videos: [`https://provider.invalid/files/${id}.mp4`] };
      return Response.json({ data: { status: "completed", result } });
    }
    if (url.includes("/files/")) return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "video/mp4" } });
    throw new Error(`Unexpected offline fixture request ${url}`);
  };
  const worker = await productionWorker({
    db, cache: redis.cache, randomUUID, TASK_LEASE_SECONDS, config: { TASK_MOCK_MODE: "false" },
    acquireModelLease, releaseModelLease, startTaskLeaseHeartbeat, TaskExecutionLost,
    withTransaction, settleReservation, scheduleQueuedTask, queueScore, canAutomaticallyRetryTask, recalculateBatch,
    VideoTaskPending, ApiMartImageTaskPending, VideoSubmissionClaimLost, VideoProviderFailure, ApiMartImageProviderFailure,
    ProviderSubmissionRejected, submissionWasNotSent,
    createGenerationTiming: () => ({ measure: async (_stage: string, action: () => unknown) => action(), finish() {} }),
    readProviderSubmissionDiagnostics: () => undefined,
    storage: { configured: true }, loadSourceAssets: async () => { referenceLoads++; return []; }, loadVideoSourceAssets: async () => { referenceLoads++; return []; },
    downloadVideoResult: (url: string) => downloadVideoResult(url, fakeFetch),
    stepApiMartVideoTask: (input: ApiMartVideoInput) => stepApiMartVideoTask(input, { fetch: fakeFetch }),
    stepApiMartImageTask: (input: ApiMartImageTaskInput) => stepApiMartImageTask(input, { fetch: fakeFetch }),
    fetchProviderResult: async (url: string) => {
      expect(url).toStartWith("https://provider.invalid/files/");
      return { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" };
    },
    fetch: fakeFetch,
    storeResults: async (task: { id: string }) => [`/api/assets/${task.id}/content`],
  });
  async function drainReady() {
    for (let wave = 0; wave < 20; wave++) {
      const ids = await Promise.all(Array.from({ length: 10 }, () => popReadyTask(redis.cache)));
      if (ids.every(id => !id)) return;
      await Promise.all(ids.filter((id): id is string => Boolean(id)).map(id => worker.runTask(id)));
    }
    throw new Error("Queue is spinning rather than deferring blocked tasks");
  }
  try {
    for (let n = 0; n < 30; n++) await fixture.task();
    await restoreWaitingTasksToQueue(db, redis.cache);
    await drainReady();
    expect(posts).toBe(3);
    expect(inflight).toBe(3);
    expect([...submitted.values()].every(remote => remote.polls === 0)).toBe(true);
    expect(await popReadyTask(redis.cache)).toBeNull();
    expect((await db.query("SELECT sum(attempts)::int AS attempts FROM tasks")).rows[0].attempts).toBe(3);
    expect((await db.query("SELECT count(*)::int AS count FROM tasks WHERE status='processing' AND execution_token IS NULL")).rows[0].count).toBe(3);
    expect((await db.query("SELECT count(*)::int AS count FROM tasks WHERE status='processing' AND lease_expires_at IS NULL AND model_slot_token IS NOT NULL AND poll_deadline_at>now()")).rows[0].count).toBe(3);
    const deadlines = (await db.query("SELECT id,poll_deadline_at FROM tasks WHERE status='processing' ORDER BY id")).rows;

    // Simulate process interruption plus total loss of this fixture's Redis keys.
    // Inflight upstream jobs continue; no new job may evade their durable slots.
    await redis.clear();
    await db.query("UPDATE tasks SET execution_token=gen_random_uuid(),lease_expires_at=now()-interval '1 second',model_slot_expires_at=now()-interval '1 second' WHERE status='processing'");
    await restoreWaitingTasksToQueue(db, redis.cache);
    expect((await db.query("SELECT count(*)::int AS count FROM tasks WHERE status='processing' AND execution_token IS NULL")).rows[0].count).toBe(3);
    expect((await db.query("SELECT id,poll_deadline_at FROM tasks WHERE status='processing' ORDER BY id")).rows).toEqual(deadlines);

    for (let round = 0; round < 30; round++) {
      // Advance the durable test deadlines without waiting 2 seconds per poll.
      // The preceding independent Redis test verifies the actual due gate.
      await db.query("UPDATE tasks SET available_at=now()-interval '1 millisecond' WHERE status IN ('waiting','processing') AND execution_token IS NULL");
      await restoreWaitingTasksToQueue(db, redis.cache);
      await drainReady();
      if ((await db.query("SELECT count(*)::int AS count FROM tasks WHERE status='success'")).rows[0].count === 30) break;
    }
    expect(maxInflight).toBe(3);
    expect(posts).toBe(30);
    expect(referenceLoads).toBe(30);
    expect(inflight).toBe(0);
    expect((await db.query("SELECT status,count(*)::int AS count,min(attempts)::int AS minimum,max(attempts)::int AS maximum FROM tasks GROUP BY status")).rows).toEqual([{ status: "success", count: 30, minimum: 1, maximum: 1 }]);
    expect((await db.query("SELECT count(*)::int AS count FROM credit_reservations WHERE status='captured'")).rows[0].count).toBe(30);
    expect((await db.query("SELECT count(*)::int AS count FROM generation_history")).rows[0].count).toBe(30);
    expect((await db.query("SELECT count(*)::int AS count FROM tasks WHERE model_slot_token IS NOT NULL OR execution_token IS NOT NULL")).rows[0].count).toBe(0);
    expect(await redis.zCard(`model:${model}:leases`)).toBe(0);
  } finally { await fixture.close(); }
}, 120_000);

integration("two inconclusive original image queries retain their slots, then settle and unblock six waiting tasks without replay", async () => {
  const fixture = await databaseFixture("image");
  const { db, redis, model } = fixture;
  const requests: Array<{ method: string; id: string }> = [];
  const originalIds: string[] = [];
  const remote = new Map<string, { polls: number; terminal: "completed" | "failed"; complete: boolean }>();
  let inflight = 2, maxInflight = 2;
  const fakeFetch = async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const id = JSON.parse(String(init.body)).prompt as string;
      expect(remote.has(id)).toBe(false);
      requests.push({ method: "POST", id });
      remote.set(id, { polls: 0, terminal: "completed", complete: false });
      inflight++; maxInflight = Math.max(maxInflight, inflight);
      return Response.json({ data: [{ task_id: id }] });
    }
    expect(init?.method).toBe("GET");
    const id = decodeURIComponent(new URL(url).pathname.split("/tasks/")[1]!);
    requests.push({ method: "GET", id });
    const task = remote.get(id)!;
    if (++task.polls === 1 && originalIds.includes(id)) return Response.json({ code: 200, data: { status: "unknown" } });
    if (!task.complete) { task.complete = true; inflight--; }
    return Response.json({ code: 200, data: { status: task.terminal, progress: 100,
      result: { images: [{ url: [`https://provider.invalid/files/${id}.png`] }] }, actual_time: 174, credits_cost: 0.09778, cost: 0.009778,
    } });
  };
  const worker = await productionWorker({
    db, cache: redis.cache, randomUUID, TASK_LEASE_SECONDS, config: { TASK_MOCK_MODE: "false" },
    acquireModelLease, releaseModelLease, startTaskLeaseHeartbeat, TaskExecutionLost,
    withTransaction, settleReservation, scheduleQueuedTask, queueScore, canAutomaticallyRetryTask, recalculateBatch,
    VideoTaskPending, ApiMartImageTaskPending, VideoSubmissionClaimLost, VideoProviderFailure, ApiMartImageProviderFailure,
    ProviderSubmissionRejected, submissionWasNotSent, readProviderSubmissionDiagnostics: () => undefined,
    createGenerationTiming: () => ({ measure: async (_stage: string, action: () => unknown) => action(), finish() {} }),
    loadSourceAssets: async () => [],
    stepApiMartImageTask: (input: ApiMartImageTaskInput) => stepApiMartImageTask(input, { fetch: fakeFetch,
      sleep: async () => { throw new Error("Worker status retries must use the delayed queue"); },
    }),
    fetchProviderResult: async () => ({ bytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" }),
    storeResults: async (task: { id: string }) => [`/api/assets/${task.id}/content`],
  });
  const drainReady = async () => {
    for (let wave = 0; wave < 20; wave++) {
      const ids = (await Promise.all(Array.from({ length: 10 }, () => popReadyTask(redis.cache))))
        .filter((id): id is string => Boolean(id));
      if (!ids.length) return;
      await Promise.all(ids.map(id => worker.runTask(id)));
    }
    throw new Error("Inconclusive queries must not spin in the ready queue");
  };
  try {
    await db.query("UPDATE model_configs SET concurrency_limit=2 WHERE id=$1", [model]);
    for (const terminal of ["completed", "failed"] as const) {
      const id = await fixture.task();
      originalIds.push(id);
      remote.set(id, { polls: 0, terminal, complete: false });
      await db.query(`UPDATE tasks SET status='processing',attempts=1,upstream_task_id=id::text,
        upstream_submission_started_at=now()-interval '3 minutes',poll_deadline_at=now()+interval '12 minutes',
        model_slot_token=gen_random_uuid(),model_slot_expires_at=now()-interval '1 second' WHERE id=$1`, [id]);
    }
    const waiting = await Promise.all(Array.from({ length: 6 }, () => fixture.task()));
    const manuallyPaused = await fixture.task();
    await db.query("UPDATE tasks SET status='paused' WHERE id=$1", [manuallyPaused]);
    await db.query("UPDATE tasks SET operation_type='inpaint'");
    await db.query("UPDATE credit_reservations SET operation_type='inpaint'");
    const identity = () => db.query(`SELECT id,request_id,upstream_task_id,upstream_submission_started_at,attempts,
      model_slot_token,poll_deadline_at,queued_at FROM tasks WHERE id=ANY($1::uuid[]) ORDER BY id`, [originalIds]);
    const original = (await identity()).rows;

    await restoreWaitingTasksToQueue(db, redis.cache);
    await drainReady();
    expect(requests).toHaveLength(2);
    expect(requests.every(request => request.method === "GET")).toBe(true);
    expect((await identity()).rows).toEqual(original);
    expect((await db.query("SELECT count(*)::int AS n FROM tasks WHERE status='processing' AND execution_token IS NULL AND lease_expires_at IS NULL AND model_slot_token IS NOT NULL")).rows[0].n).toBe(2);
    expect((await db.query("SELECT count(*)::int AS n FROM tasks WHERE status='waiting' AND attempts=0 AND model_slot_token IS NULL")).rows[0].n).toBe(6);
    expect((await db.query("SELECT bool_and(available_at>now()+interval '5 seconds') AS deferred FROM tasks WHERE id=ANY($1::uuid[])", [originalIds])).rows[0].deferred).toBe(true);
    expect((await db.query("SELECT count(*)::int AS n FROM credit_reservations WHERE status='held'")).rows[0].n).toBe(9);
    expect(await popReadyTask(redis.cache)).toBeNull();

    // A restart may lose only Redis. It must recover the same polling IDs and
    // deadline, not their paid submission or the user-paused task.
    await redis.clear();
    for (let round = 0; round < 12; round++) {
      await db.query("UPDATE tasks SET available_at=now()-interval '1 millisecond' WHERE status IN ('waiting','processing') AND execution_token IS NULL");
      await restoreWaitingTasksToQueue(db, redis.cache);
      await drainReady();
      if ((await db.query("SELECT count(*)::int AS n FROM tasks WHERE status IN ('success','failed')")).rows[0].n === 8) break;
    }
    expect(requests.filter(request => request.method === "POST").map(request => request.id).sort()).toEqual(waiting.map(id => `task-${id}`).sort());
    expect(originalIds.every(id => remote.get(id)?.polls === 2)).toBe(true);
    expect(maxInflight).toBe(2);
    expect(inflight).toBe(0);
    expect((await db.query("SELECT status,count(*)::int AS n FROM tasks GROUP BY status ORDER BY status")).rows).toEqual([{ status: "failed", n: 1 }, { status: "paused", n: 1 }, { status: "success", n: 7 }]);
    expect((await db.query("SELECT status,attempts,upstream_task_id FROM tasks WHERE id=$1", [manuallyPaused])).rows[0]).toEqual({ status: "paused", attempts: 0, upstream_task_id: null });
    expect((await db.query("SELECT status,count(*)::int AS n FROM credit_reservations GROUP BY status ORDER BY status")).rows).toEqual([{ status: "captured", n: 7 }, { status: "held", n: 1 }, { status: "released", n: 1 }]);
    expect((await db.query("SELECT count(*)::int AS n FROM tasks WHERE model_slot_token IS NOT NULL OR execution_token IS NOT NULL")).rows[0].n).toBe(0);
    expect((await db.query("SELECT count(*)::int AS n FROM generation_history")).rows[0].n).toBe(8);
    expect((await db.query("SELECT count(*)::int AS n FROM credit_ledger")).rows[0].n).toBe(0);
    expect(await redis.zCard(`model:${model}:leases`)).toBe(0);
    expect((await identity()).rows.map(({ model_slot_token: _slot, ...task }) => task)).toEqual(original.map(({ model_slot_token: _slot, ...task }) => task));
  } finally { await fixture.close(); }
}, 60_000);

for (const failure of ["not-found", "deadline"] as const) integration(`known image ID with a missing legacy submission timestamp preserves its hold but frees its slot after ${failure}`, async () => {
  const fixture = await databaseFixture("image");
  const { db, redis } = fixture;
  let queries = 0;
  const worker = await productionWorker({
    db, cache: redis.cache, randomUUID, TASK_LEASE_SECONDS, config: { TASK_MOCK_MODE: "false" },
    acquireModelLease, releaseModelLease, startTaskLeaseHeartbeat, TaskExecutionLost,
    withTransaction, settleReservation, scheduleQueuedTask, queueScore, canAutomaticallyRetryTask, recalculateBatch,
    VideoTaskPending, ApiMartImageTaskPending, VideoSubmissionClaimLost, VideoProviderFailure, ApiMartImageProviderFailure,
    ProviderSubmissionRejected, submissionWasNotSent, readProviderSubmissionDiagnostics: () => undefined,
    createGenerationTiming: () => ({ measure: async (_stage: string, action: () => unknown) => action(), finish() {} }),
    loadSourceAssets: async () => { throw new Error("Cannot reload old references"); },
    stepApiMartImageTask: (input: ApiMartImageTaskInput) => stepApiMartImageTask(input, { fetch: async (_url, init) => {
      expect(init?.method).toBe("GET"); queries++;
      return Response.json({ error: { code: "invalid_request_error", message: "Task not found or has expired." } }, { status: 400 });
    } }),
  });
  try {
    const id = await fixture.task();
    await db.query(`UPDATE tasks SET status='processing',attempts=1,upstream_task_id='legacy-original',
      upstream_submission_started_at=NULL,poll_deadline_at=now()+($2::int * interval '1 second'),
      model_slot_token=gen_random_uuid(),model_slot_expires_at=now()+interval '3 minutes' WHERE id=$1`, [id, failure === "deadline" ? -1 : 900]);
    const original = (await db.query("SELECT request_id,upstream_task_id,upstream_submission_started_at,attempts,model_slot_token,poll_deadline_at FROM tasks WHERE id=$1", [id])).rows[0];
    await restoreWaitingTasksToQueue(db, redis.cache);
    expect(await popReadyTask(redis.cache)).toBe(id);
    await worker.runTask(id);
    expect(queries).toBe(failure === "deadline" ? 0 : 1);
    expect((await db.query("SELECT request_id,upstream_task_id,upstream_submission_started_at,attempts,model_slot_token,poll_deadline_at FROM tasks WHERE id=$1", [id])).rows[0]).toEqual({ ...original, model_slot_token: null });
    expect(await redis.zCard(`model:${fixture.model}:leases`)).toBe(0);
    expect((await db.query("SELECT status,execution_token,lease_expires_at FROM tasks WHERE id=$1", [id])).rows[0]).toEqual({ status: "paused", execution_token: null, lease_expires_at: null });
    expect((await db.query("SELECT status FROM credit_reservations WHERE request_id=$1", [`request-${id}`])).rows[0].status).toBe("held");
    expect((await db.query("SELECT count(*)::int AS n FROM generation_history")).rows[0].n).toBe(0);
    expect((await db.query("SELECT count(*)::int AS n FROM credit_ledger")).rows[0].n).toBe(0);
    await restoreWaitingTasksToQueue(db, redis.cache);
    expect(await popReadyTask(redis.cache)).toBeNull();
  } finally { await fixture.close(); }
}, 60_000);

for (const [kind, minutes] of [["image", 15], ["video", 20]] as const) integration(`resuming an expired ${kind} gives ${minutes} minutes and only requeues the original held task`, async () => {
  const fixture = await databaseFixture(kind);
  const { db, redis } = fixture;
  const requests: Array<{ method: string; url: string }> = [];
  const fakeFetch = async (url: string, init?: RequestInit) => {
    requests.push({ method: init?.method || "GET", url });
    expect(init?.method).toBe("GET");
    expect(url).toBe("https://provider.invalid/v1/tasks/original-upstream" + (kind === "image" ? "?language=zh" : ""));
    return Response.json({ data: { status: "processing" } });
  };
  const worker = await productionWorker({
    db, cache: redis.cache, randomUUID, TASK_LEASE_SECONDS, config: { TASK_MOCK_MODE: "false" },
    acquireModelLease, releaseModelLease, startTaskLeaseHeartbeat, TaskExecutionLost,
    withTransaction, settleReservation, scheduleQueuedTask, queueScore, canAutomaticallyRetryTask, recalculateBatch,
    VideoTaskPending, ApiMartImageTaskPending, VideoSubmissionClaimLost, VideoProviderFailure, ApiMartImageProviderFailure,
    ProviderSubmissionRejected, submissionWasNotSent,
    createGenerationTiming: () => ({ measure: async (_stage: string, action: () => unknown) => action(), finish() {} }),
    readProviderSubmissionDiagnostics: () => undefined,
    storage: { configured: true }, loadSourceAssets: async () => { throw new Error("Recovery cannot reload references"); }, loadVideoSourceAssets: async () => { throw new Error("Recovery cannot reload references"); },
    stepApiMartVideoTask: (input: ApiMartVideoInput) => stepApiMartVideoTask(input, { fetch: fakeFetch }),
    stepApiMartImageTask: (input: ApiMartImageTaskInput) => stepApiMartImageTask(input, { fetch: fakeFetch }),
  });
  try {
    const id = await fixture.task();
    await db.query(`UPDATE tasks SET status='paused',attempts=1,upstream_task_id='original-upstream',
      upstream_submission_started_at=now()-interval '30 minutes',poll_deadline_at=now()-interval '1 minute',
      model_slot_token=gen_random_uuid(),model_slot_expires_at=now()-interval '1 second',
      execution_token=gen_random_uuid(),lease_expires_at=now()-interval '1 second' WHERE id=$1`, [id]);
    const identity = () => db.query("SELECT upstream_task_id,upstream_submission_started_at,attempts,model_slot_token,queued_at FROM tasks WHERE id=$1", [id]);
    const reservation = () => db.query("SELECT * FROM credit_reservations WHERE request_id=$1", [`request-${id}`]);
    const original = (await identity()).rows[0], held = (await reservation()).rows[0];
    expect(held.status).toBe("held");
    const before = (await db.query("SELECT floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS clock_ms")).rows[0].clock_ms;

    expect(await transitionTask(db, redis.cache, id, "resume")).toEqual({ id, batchId: null, previousStatus: "paused", action: "resume" });
    const after = (await db.query("SELECT floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS clock_ms")).rows[0].clock_ms;
    const resumed = (await db.query("SELECT status,execution_token,lease_expires_at,poll_deadline_at,available_at<=now() AS ready FROM tasks WHERE id=$1", [id])).rows[0];
    const deadline = new Date(resumed.poll_deadline_at).getTime();
    expect(deadline).toBeGreaterThanOrEqual(before + minutes * 60_000);
    expect(deadline).toBeLessThanOrEqual(after + minutes * 60_000);
    expect(resumed).toMatchObject({ status: "waiting", execution_token: null, lease_expires_at: null, ready: true });
    expect((await identity()).rows[0]).toEqual(original);
    expect((await reservation()).rows[0]).toEqual(held);
    expect(requests).toEqual([]);
    expect(await redis.zCard("tasks:queue")).toBe(1);
    expect(await redis.zCard("tasks:delayed")).toBe(0);
    expect(await transitionTask(db, redis.cache, id, "resume")).toBeNull();
    expect(await redis.zCard("tasks:queue")).toBe(1);

    // Dispatch the resumed task through the real worker orchestration as well:
    // a fresh execution may only GET the original ID, then yield again.
    expect(await popReadyTask(redis.cache)).toBe(id);
    await worker.runTask(id);
    expect(requests).toEqual([{ method: "GET", url: "https://provider.invalid/v1/tasks/original-upstream" + (kind === "image" ? "?language=zh" : "") }]);
    expect((await identity()).rows[0]).toEqual(original);
    expect((await reservation()).rows[0]).toEqual(held);
    const deferred = (await db.query("SELECT status,execution_token,lease_expires_at,poll_deadline_at FROM tasks WHERE id=$1", [id])).rows[0];
    expect(deferred).toMatchObject({ status: "processing", execution_token: null, lease_expires_at: null });
    expect(new Date(deferred.poll_deadline_at).getTime()).toBe(deadline);
    expect(await redis.zCard("tasks:delayed")).toBe(1);
    expect((await db.query("SELECT count(*)::int AS count FROM credit_ledger")).rows[0].count).toBe(0);
    expect((await db.query("SELECT count(*)::int AS count FROM generation_history")).rows[0].count).toBe(0);
  } finally { await fixture.close(); }
}, 60_000);

integration("renewal is fenced; stale owners cannot clear a successor's model slot and unknown submissions remain paused", async () => {
  const fixture = await databaseFixture();
  const { db, redis, model } = fixture;
  try {
    const id = await fixture.task(), first = randomUUID(), second = randomUUID();
    await db.query("UPDATE tasks SET status='processing',execution_token=$1,lease_expires_at=now()+interval '3 minutes' WHERE id=$2", [first, id]);
    const lease = (await acquireModelLease(db, redis.cache, { taskId: id, executionToken: first, modelConfigId: model, limit: 1 }))!;
    await renewTaskLease(db, redis.cache, lease, 180);
    expect((await db.query("SELECT model_slot_expires_at>now() AS live FROM tasks WHERE id=$1", [id])).rows[0].live).toBe(true);
    await db.query("UPDATE tasks SET execution_token=$1 WHERE id=$2", [second, id]);
    await expect(renewTaskLease(db, redis.cache, lease, 180)).rejects.toBeInstanceOf(TaskExecutionLost);
    await releaseModelLease(db, redis.cache, lease);
    expect((await db.query("SELECT model_slot_token FROM tasks WHERE id=$1", [id])).rows[0].model_slot_token).toBe(lease.slotToken);
    await db.query("UPDATE tasks SET upstream_submission_started_at=now(),lease_expires_at=now()-interval '1 second',attempts=1 WHERE id=$1", [id]);
    await restoreWaitingTasksToQueue(db, redis.cache);
    expect((await db.query("SELECT status,upstream_task_id,model_slot_token FROM tasks WHERE id=$1", [id])).rows[0]).toEqual({ status: "paused", upstream_task_id: null, model_slot_token: lease.slotToken });
    expect(await popReadyTask(redis.cache)).toBeNull();
    await db.query("UPDATE tasks SET upstream_submission_started_at=now()-interval '121 minutes' WHERE id=$1", [id]);
    await restoreWaitingTasksToQueue(db, redis.cache);
    expect((await db.query("SELECT status,paused_kind,model_slot_token FROM tasks WHERE id=$1", [id])).rows[0]).toEqual({status:"paused", paused_kind:"needs_review", model_slot_token:null});
    expect((await db.query("SELECT status FROM credit_reservations WHERE request_id=$1", [`request-${id}`])).rows[0].status).toBe("held");
    expect(await popReadyTask(redis.cache)).toBeNull();
  } finally { await fixture.close(); }
}, 60_000);
