import { recordSyncResult, readSyncResult } from "../src/sync-result-receipt";
import { RecraftOutputInvalid } from "../src/recraft-image";
import { recraftProviderId } from "../../shared/recraft-tools";
import { classifyResultFailure, pauseOwnedTask } from "../src/task-repair";
import { expect, test } from "bun:test";
import { disposeProviderResults } from "../src/media-result-file";
import ts from "typescript";
import { queueScore } from "../src/tasks";
import { readProviderSubmissionDiagnostics } from "../src/provider-submission-transport";
import { renewTaskLease, TaskExecutionLost } from "../src/model-concurrency";
import { ProviderSubmissionRejected, isDefinitiveSubmissionRejection, submissionWasNotSent } from "../src/provider-submission-policy";
import { VideoProviderFailure, VideoSubmissionClaimLost, VideoTaskPending } from "../src/media-runtime";
import { ApiMartImageProviderFailure, ApiMartImageTaskPending } from "../src/apimart-image";
import { buildOpenAiAudioRequest } from "../src/media-runtime";
import { normalizeWorkflowOutputs, readPath } from "../src/workflow-runtime";
import { assertWorkflowTaskContext, workflowTaskContext, WorkflowTaskPending } from "../src/workflow-task-context";
import { imageAgentProviderPrompt } from "../src/image-agent-profile";
import { createIsolatedPostgres } from "./helpers/isolated-postgres";
import { withTransaction } from "../src/db-transaction";
import { settleReservation } from "../src/billing";
import { randomUUID } from "node:crypto";

const text = await Bun.file(new URL("../src/worker.ts", import.meta.url)).text();
const source = ts.createSourceFile("worker.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
function productionFunctions(names: string[], dependencies: Record<string, unknown>, extra = "") {
  const code = names.map(name => {
    const node = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    if (!node) throw new Error(`Missing production function ${name}`);
    return node.getText(source);
  }).join("\n");
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function("RecraftOutputInvalid", "recraftProviderId", "classifyResultFailure", "pauseOwnedTask", ...Object.keys(dependencies), `${js}; return { ${names.join(",")}${extra} };`)(RecraftOutputInvalid, recraftProviderId, classifyResultFailure, pauseOwnedTask, ...Object.values(dependencies));
}

test("queue read failures back off and recover without ending the worker or losing a later task", async () => {
  const sleeps: number[] = [], processed: string[] = [], errors: string[] = [];
  let claims = 0;
  const activeTaskIds = new Set<string>();
  const worker = productionFunctions(["workerLoop"], {
    stopping: false, activeTaskIds,
    nextTask: async () => { if (++claims <= 3) throw new Error("Redis unavailable"); return "task-recovered"; },
    runTask: async (id: string) => { processed.push(id); expect(activeTaskIds.has(id)).toBe(true); worker.stop(); },
    Bun: { sleep: async (ms: number) => { sleeps.push(ms); } },
    console: { error: (message: string) => errors.push(message) },
  }, ", stop() { stopping = true; }");
  await worker.workerLoop();
  expect(processed).toEqual(["task-recovered"]);
  expect(sleeps).toEqual([500, 1000, 2000]);
  expect(errors).toHaveLength(3);
  expect(activeTaskIds.size).toBe(0);
});

test("stop waits for active task completion and prevents a second task claim", async () => {
  let complete!: () => void, started!: () => void, finished = false, claims = 0;
  const running = new Promise<void>(resolve => { started = resolve; });
  const activeTask = new Promise<void>(resolve => { complete = resolve; });
  const activeTaskIds = new Set<string>();
  const worker = productionFunctions(["workerLoop"], {
    stopping: false, activeTaskIds,
    nextTask: async () => { claims++; return "paid-task"; },
    runTask: async () => { started(); await activeTask; },
    Bun: { sleep: async () => {} }, console,
  }, ", stop() { stopping = true; }");
  const completion = worker.workerLoop().then(() => { finished = true; });
  await running;
  worker.stop();
  await Promise.resolve();
  expect(finished).toBe(false);
  expect(activeTaskIds.size).toBe(1);
  complete();
  await completion;
  expect(finished).toBe(true);
  expect(claims).toBe(1);
  expect(activeTaskIds.size).toBe(0);
});

test("stop arriving during a queue pop does not start the popped task", async () => {
  let processed = false;
  const worker = productionFunctions(["workerLoop"], {
    stopping: false, activeTaskIds: new Set<string>(),
    nextTask: async () => { worker.stop(); return "durably-waiting"; },
    runTask: async () => { processed = true; }, Bun: { sleep: async () => {} }, console,
  }, ", stop() { stopping = true; }");
  await worker.workerLoop();
  expect(processed).toBe(false);
});

test("graceful shutdown is idempotent, stops reconciliation and enforces a bounded drain", () => {
  const scheduled: Array<{ callback: () => void; milliseconds: number }> = [];
  const cleared: unknown[] = [], exits: number[] = [];
  let healthStops = 0;
  const worker = productionFunctions(["shutdown"], {
    stopping: false, repairWork: undefined, repairScheduler: { stop: () => cleared.push("repair-timer") }, queueReconciliationTimer: "reconcile-timer", usageRollupTimer: "usage-rollup-timer", shutdownTimer: undefined,
    portraitTimer: "portrait-timer", workerHealth: { stop: async () => { healthStops++; } },
    activeTaskIds: new Set(["active"]), config: { WORKER_SHUTDOWN_GRACE_SECONDS: 1200 },
    console: { log() {}, error() {} }, process: { exit: (code: number) => exits.push(code) },
    clearInterval: (timer: unknown) => cleared.push(timer),
    setTimeout: (callback: () => void, milliseconds: number) => { scheduled.push({ callback, milliseconds }); return { unref() {} }; },
  });
  worker.shutdown("SIGTERM"); worker.shutdown("SIGINT");
  expect(healthStops).toBe(1);
  expect(cleared).toEqual(["reconcile-timer", "repair-timer", "usage-rollup-timer", "portrait-timer"]);
  expect(scheduled).toHaveLength(1);
  expect(scheduled[0]!.milliseconds).toBe(1_200_000);
  expect(exits).toEqual([]);
  scheduled[0]!.callback();
  expect(exits).toEqual([1]);
});

test("startup reconciliation errors stay recoverable and do not prevent the next reconciliation", async () => {
  let calls = 0;
  const worker = productionFunctions(["reconcileTaskQueue"], {
    stopping: false, queueReconciliation: null, db: {}, cache: {}, console: { log() {}, error() {} },
    restoreWaitingTasksToQueue: async () => { if (++calls === 1) throw new Error("Redis unavailable"); return 2; },
  });
  await worker.reconcileTaskQueue();
  await worker.reconcileTaskQueue();
  expect(calls).toBe(2);
});

test("daily usage maintenance does not overlap ticks and stops taking new days during shutdown", async () => {
  let schedules = 0, processed = 0, release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const worker = productionFunctions(["runUsageRollups"], {
    stopping: false, usageRollupWork: null, db: {}, console: { error() {} },
    scheduleUsageRollupMaintenance: async () => { schedules++; },
    processUsageRollups: async () => { processed++; await pending; return [{ status: "processed" }]; },
  }, ", stop() { stopping = true; }");
  const first = worker.runUsageRollups();
  await Promise.resolve();
  await worker.runUsageRollups();
  expect(schedules).toBe(1);
  expect(processed).toBe(1);
  worker.stop(); release(); await first;
  expect(processed).toBe(1);
});

test("deferred tasks retain original queued_at priority while available_at controls eligibility", async () => {
  const calls: unknown[][] = [];
  const queuedAt = "2026-10-20T00:00:00.000Z", availableAt = "2026-10-24T00:00:00.000Z";
  const worker = productionFunctions(["deferTask"], {
    db: { query: async () => ({ rows: [{ available_at: availableAt }] }) }, cache: {}, queueScore, TaskExecutionLost,
    scheduleQueuedTask: async (...args: unknown[]) => { calls.push(args); },
  });
  await worker.deferTask({ id: "old-task", priority: "normal", queued_at: queuedAt, execution_token: "token" }, 2000, "polling");
  expect(calls[0]!.slice(1)).toEqual(["old-task", queueScore("normal", Date.parse(queuedAt)), Date.parse(availableAt)]);
});

test("Redis renewal failure does not invalidate a successfully fenced Postgres lease", async () => {
  let updated = false;
  const db = { query: async () => { updated = true; return { rows: [{ expires_ms: Date.now() + 180_000 }] }; } };
  const cache = { eval: async () => { throw new Error("Redis unavailable"); } };
  await renewTaskLease(db as any, cache as any, { taskId: "task", executionToken: "owner", modelConfigId: "model", slotToken: "slot" }, 180);
  expect(updated).toBe(true);
  await expect(renewTaskLease({ query: async () => ({ rows: [] }) } as any, cache as any,
    { taskId: "task", executionToken: "stale-owner", modelConfigId: "model", slotToken: "slot" }, 180)).rejects.toBeInstanceOf(TaskExecutionLost);
});

test("synchronous submission intent is durably fenced before POST and cannot be reclaimed", async () => {
  const statements: string[] = [];
  const worker = productionFunctions(["claimProviderSubmission"], {
    db: { query: async (sql: string) => { statements.push(sql); return { rows: [{ id: "task" }] }; } }, VideoSubmissionClaimLost,
  });
  const task = { id: "task", execution_token: "token", upstream_submission_started_at: null, upstream_task_id: null };
  await worker.claimProviderSubmission(task);
  expect(task.upstream_submission_started_at).not.toBeNull();
  expect(statements[0]).toContain("execution_token=$2");
  expect(statements[0]).toContain("lease_expires_at>now()");
  await expect(worker.claimProviderSubmission(task)).rejects.toThrow("不能重复提交");
  expect(statements).toHaveLength(1);
});

test.each(["image", "audio", "workflow"])("%s POST waits for the durable submission claim and cannot run after a lost claim", async kind => {
  for (const owned of [true, false]) {
    const events: string[] = [];
    const request = async () => {
      events.push("POST");
      expect(events).toEqual(["claim", "POST"]);
      return kind === "audio" ? new Response(new Uint8Array([1]), { headers: { "content-type": "audio/mpeg" } })
        : Response.json({ data: [{ url: "https://result.invalid/image.png" }], outputs: ["https://result.invalid/image.png"] });
    };
    const worker = productionFunctions(["executeProvider", "executeOpenAiAudio", "executeWorkflow", "claimProviderSubmission", "assertProviderSubmissionResponse"], {
      recordSyncResult, readSyncResult, assertWorkflowTaskContext, workflowTaskContext, imageAgentProviderPrompt,
      db: { query: async (sql: string) => { events.push(sql.includes("SET upstream_result_document") ? "receipt" : "claim"); return { rows: owned ? [{ id: "task" }] : [] }; } },
      config: { PROVIDER_ENCRYPTION_KEY: Buffer.alloc(32,1).toString("base64") }, decryptSecret: () => '{"apiKey":"test-only"}',
      assertImageEditMaskSupport: () => {}, openAiImageParameters: () => ({}), VideoSubmissionClaimLost,
      ProviderSubmissionRejected, isDefinitiveSubmissionRejection,
      fetchProviderSubmission: request, fetch: request, fetchProviderResult: async () => ({ bytes: new Uint8Array([1]), mimeType: "image/png" }),
      buildOpenAiAudioRequest, loadSourceAssets: async () => [], parsePromptVariables: () => ({}),
      renderTemplate: () => ({ n: 1 }), singleImageWorkflowRequestBody: (_task: unknown, body: unknown) => body,
      isImageWorkflowTask: () => true, normalizeWorkflowOutputs, readPath,
      joinUrl: (base: string, path: string) => base + path,
    });
    const task = { id: "task", model_config_id: "model", provider_id: "provider", execution_token: "owner", protocol: "openai", base_url: "https://provider.invalid/v1", model_id: "gpt-image-2",
      operation_type: kind === "audio" ? "audio_generation" : "image_generation", prompt: "test", parameters: {}, source_urls: [], encrypted_credentials: "test-only",
      ...(kind === "workflow" ? { workflow_config_id: "workflow", submit_path: "/workflow", output_path: "outputs" } : {}),
    };
    const result = worker.executeProvider(task, { measure: async (_label: string, action: () => unknown) => action() });
    if (owned) { await result; expect(events).toEqual(["claim", "POST", "receipt"]); }
    else { await expect(result).rejects.toBeInstanceOf(VideoSubmissionClaimLost); expect(events).toEqual(["claim"]); }
  }
});

test.each(["network", "http_started", "initial_tls", "rejected"])("paid submission outcome %s preserves or settles the original reservation correctly", async phase => {
  const task = { id: "task", request_id: "request", operation_type: "image_generation", attempts: 1, model_config_id: "model", parameters: {},
    upstream_submission_started_at: "started", upstream_task_id: null, execution_token: "token", batch_id: null };
  let releasedSlots = 0;
  const settlements: string[] = [], statements: string[] = [], outcomes: string[] = [];
  const error = phase === "rejected" ? new ProviderSubmissionRejected("Provider rejected")
    : phase === "network" ? new Error("connection interrupted")
    : Object.assign(new Error("transport failure"), { code: "PROVIDER_CONNECTION_ERROR", phase });
  const db = { query: async (sql: string) => { statements.push(sql); return { rows: [task] }; } };
  const worker = productionFunctions(["runTask"], {
    disposeProviderResults,
    db, cache: {}, randomUUID: () => "token", TASK_LEASE_SECONDS: 180, config: { TASK_MOCK_MODE: "false" },
    acquireModelLease: async () => ({}), releaseModelLease: async () => { releasedSlots++; },
    startTaskLeaseHeartbeat: () => ({ assertOwned() {}, stop: async () => {} }),
    createGenerationTiming: () => ({ measure: async (_name: string, run: () => unknown) => run(), finish: (outcome: string) => outcomes.push(outcome) }),
    executeProvider: async () => { throw error; }, VideoTaskPending, ApiMartImageTaskPending, WorkflowTaskPending, VideoSubmissionClaimLost, TaskExecutionLost,
    VideoProviderFailure, ApiMartImageProviderFailure, ProviderSubmissionRejected, submissionWasNotSent,
    readProviderSubmissionDiagnostics: () => undefined, canAutomaticallyRetryTask: () => false,
    withTransaction: async (_db: unknown, action: (client: unknown) => Promise<unknown>) => action(db),
    settleReservation: async (_db: unknown, _request: string, action: string) => { settlements.push(action); },
  });
  await worker.runTask("task");
  const unknown = phase === "network" || phase === "http_started";
  expect(settlements).toEqual(unknown ? [] : ["release"]);
  expect(releasedSlots).toBe(unknown ? 0 : 1);
  expect(outcomes).toEqual([unknown ? "paused" : "failed"]);
  expect(statements.some(sql => sql.includes("status='paused'"))).toBe(unknown);
});

test("only explicit HTTP rejections settle failed submissions, never timeouts, conflicts or server errors", async () => {
  const worker = productionFunctions(["assertProviderSubmissionResponse"], { ProviderSubmissionRejected, isDefinitiveSubmissionRejection });
  for (const status of [400, 401, 403, 422, 429]) {
    await expect(worker.assertProviderSubmissionResponse(new Response("secret", { status }), "Provider")).rejects.toBeInstanceOf(ProviderSubmissionRejected);
  }
  for (const status of [408, 409, 500, 502, 503]) {
    const error = await worker.assertProviderSubmissionResponse(new Response("secret", { status }), "Provider").catch((error: Error) => error);
    expect(error).not.toBeInstanceOf(ProviderSubmissionRejected);
    expect(error.message).not.toContain("secret");
  }
});

test("only a submission 429 can request bounded backoff and Retry-After is a minimum", () => {
  const delay = (header: string, attempts = 1, status = 429) => new ProviderSubmissionRejected("fixture",
    new Response(null, { status, headers: { "Retry-After": header } })).retryDelay(attempts);
  expect(delay("0")).toBe(15_000);
  expect(delay("invalid", 2)).toBe(30_000);
  expect(delay("65")).toBe(65_000);
  const deadline = Math.floor(Date.now() / 1000) * 1000 + 120_000;
  const dateDelay = delay(new Date(deadline).toUTCString());
  expect(dateDelay).toBeGreaterThan(118_000);
  expect(dateDelay).toBeLessThanOrEqual(120_000);
  expect(delay("901")).toBeNull();
  expect(delay("5", 3)).toBeNull();
  for (const status of [401, 408, 409, 503]) expect(delay("5", 1, status)).toBeNull();
});

test.skipIf(!process.env.PGLITE_RUNTIME_PATH)("worker rejected or safely unsent backoff keeps one reservation through overlapping claims, eventual success or exhaustion", async () => {
  const fixture = await createIsolatedPostgres();
  const { db } = fixture;
  try {
    const user = randomUUID();
    await db.query("INSERT INTO users(id,username,display_name) VALUES($1,$2,'429 fixture')", [user, user]);
    const cases = [
      { mode: "rateLimit", succeeds: true },
      { mode: "rateLimit", succeeds: false },
      { mode: "PROVIDER_CIRCUIT_OPEN", succeeds: true },
      { mode: "PROVIDER_CONNECT_TIMEOUT", succeeds: false },
      { mode: "PROVIDER_CONNECT_TIMEOUT", succeeds: true, failsBeforeClaim: true },
      { mode: "PROVIDER_CIRCUIT_OPEN", succeeds: false, failsBeforeClaim: true },
      { mode: "ambiguous", succeeds: false },
    ];
    const provider = randomUUID(), model = randomUUID();
    await db.query("INSERT INTO providers(id,name,protocol,base_url) VALUES($1,'Retry fixture','apimart','https://provider.invalid/v1')", [provider]);
    await db.query("INSERT INTO model_configs(id,provider_id,name,model_id) VALUES($1,$2,'Retry model','gemini-nano-banana-3')", [model, provider]);
    for (const { mode, succeeds, failsBeforeClaim } of cases) {
      const limitRejection = mode === "rateLimit";
      const breakerOpen = mode === "PROVIDER_CIRCUIT_OPEN";
      const id = randomUUID();
      const operation = failsBeforeClaim ? "inpaint" : "image_generation";
      await db.query("INSERT INTO tasks(id,request_id,user_id,project_id,operation_type,prompt,model_config_id) VALUES($1,$2,$3,'fixture',$4,'fixture',$5)", [id,id,user,operation,model]);
      await db.query(`INSERT INTO credit_reservations(request_id,user_id,operation_type,quantity,credits,rmb_cost,price_snapshot,status)
        VALUES($1,$2,$3,1,0,0,'{"billingDisabled":true}','held')`, [id,user,operation]);
      let attempts = 0;
      let submissions = 0;
      const worker = productionFunctions(["runTask","deferTask","claimProviderSubmission","assertProviderSubmissionResponse","assertTaskExecution"], {
        randomUUID, db, cache: {}, config: { TASK_MOCK_MODE: "false" }, TASK_LEASE_SECONDS: 180, withTransaction, settleReservation,
        acquireModelLease: async () => ({}), releaseModelLease: async () => {}, startTaskLeaseHeartbeat: () => ({ assertOwned() {}, stop() {} }),
        createGenerationTiming: () => ({ measure: (_stage: string, run: () => unknown) => run(), finish() {} }),
        queueScore, scheduleQueuedTask: async () => {}, canAutomaticallyRetryTask: () => false, disposeProviderResults,
        ProviderSubmissionRejected, isDefinitiveSubmissionRejection, submissionWasNotSent, readProviderSubmissionDiagnostics,
        VideoSubmissionClaimLost, TaskExecutionLost, VideoTaskPending, ApiMartImageTaskPending, WorkflowTaskPending, VideoProviderFailure, ApiMartImageProviderFailure, pauseOwnedTask,
        executeProvider: async (task: unknown) => {
          const fails = ++attempts < 3 || !succeeds;
          if (!failsBeforeClaim || !fails) {
            await worker.claimProviderSubmission(task);
            submissions++;
          }
          if (fails) {
            if (limitRejection) await worker.assertProviderSubmissionResponse(new Response(null, { status: 429, headers: { "Retry-After": "60" } }), "fixture");
            else throw Object.assign(new Error("transport fixture"), {
              code: mode === "ambiguous" ? "ABORT_ERR" : mode, phase: mode === "ambiguous" ? "http_started" : "initial_tls",
            });
          }
          return [{ bytes: Buffer.from("fixture"), mimeType: "image/png" }];
        },
        storeResults: async () => ["/fixture.png"],
      });
      const state = async () => (await db.query(`SELECT t.status,t.attempts,t.upstream_submission_started_at,
        t.available_at>now()+($2::int * interval '1 second') AS delayed,r.status AS reservation
        FROM tasks t JOIN credit_reservations r USING(request_id) WHERE t.id=$1`, [id, limitRejection ? 55 : breakerOpen ? 62 : 23])).rows[0];
      if (mode === "ambiguous") {
        await worker.runTask(id);
        await worker.runTask(id);
        expect(submissions).toBe(1);
        expect(await state()).toMatchObject({ status: "paused", attempts: 1, reservation: "held" });
        continue;
      }
      for (const attempt of [1, 2]) {
        await Promise.all([worker.runTask(id), worker.runTask(id)]);
        expect(attempts).toBe(attempt);
        expect(await state()).toMatchObject({ status: "waiting", attempts: breakerOpen ? 0 : attempt, reservation: "held", delayed: true, upstream_submission_started_at: null });
        await worker.runTask(id);
        expect(attempts).toBe(attempt);
        await db.query("UPDATE tasks SET available_at=now() WHERE id=$1", [id]);
      }
      if (breakerOpen && !succeeds) await db.query("UPDATE tasks SET started_at=now()-interval '11 minutes' WHERE id=$1", [id]);
      await Promise.all([worker.runTask(id), worker.runTask(id)]);
      expect(await state()).toMatchObject({ status: succeeds ? "success" : "failed", reservation: succeeds ? "captured" : "released", attempts: breakerOpen ? 1 : 3 });
      expect(attempts).toBe(3);
      expect(submissions).toBe(failsBeforeClaim ? Number(succeeds) : 3);
      expect((await db.query("SELECT count(*)::int AS n FROM generation_history WHERE task_id=$1", [id])).rows[0].n).toBe(1);
    }
  } finally { await fixture.close(); }
}, 30_000);
