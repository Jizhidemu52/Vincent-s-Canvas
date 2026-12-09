import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { imageSubmissionPause, imageInvestigationMessage, findPendingImageTask, updateImageResultForRecord, type PendingImage } from "../src/pages/image/image-pending";
import { classifyTaskRecovery, submissionInvestigationMessage } from "../src/services/api/task-result-reconciliation";
import { generationErrorDiagnostic } from "../src/lib/generation-feedback";
import { completedTaskDurationMs } from "../src/lib/completed-task-duration";
import { defaultConfig } from "../src/stores/use-config-store";
import { QueuedTaskFailedError, QueuedTaskPausedError, type QueuedTask } from "../src/services/api/generation-tasks";
import { DEFAULT_WORKBENCH_TASK } from "../src/lib/workbench-task-state";

// Execute the actual page callbacks, not a duplicate implementation of them.
const source = readFileSync(new URL("../src/pages/image/index.tsx", import.meta.url), "utf8");
const ast = ts.createSourceFile("image.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ["finishImages", "reconcilePendingImage", "stopPendingQueries", "resumePendingImages"];
const functions = new Map<string, string>();
const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && names.includes(node.name.text) && node.initializer) functions.set(node.name.text, node.initializer.getText(ast));
    ts.forEachChild(node, visit);
};
visit(ast);
if (functions.size !== names.length) throw new Error("The image reconciliation callbacks were not found");
const code = ts.transpileModule(`${names.map(name => `const ${name} = ${functions.get(name)};`).join("\n")} exports.reconcile = reconcilePendingImage; exports.stop = stopPendingQueries; exports.resume = resumePendingImages;`, { compilerOptions: { target: ts.ScriptTarget.ESNext } }).outputText;

const pending: PendingImage = { id: "record-a", ownerId: "employee-a", tool: "image-edit", createdAt: 1, requestId: "request-a", taskId: "task-a", snapshot: { text: "original", config: { ...defaultConfig, model: "disabled-old-provider-model" }, references: [] } };
const task: QueuedTask = { id: "task-a", requestId: "request-a:0", status: "success", resultUrls: ["/api/assets/result-a/content"], failureReason: null };

function harness(options: { task?: QueuedTask | null; results?: any[]; records?: PendingImage[]; commits?: Map<string, { stopped: boolean; promise?: Promise<unknown> }>; upload?: (url: string) => Promise<void>; readMeta?: (url: string) => Promise<void>; save?: () => Promise<void>; afterRemove?: (record: PendingImage) => void } = {}) {
    let currentTask = options.task === undefined ? task : options.task;
    let owner = pending.ownerId;
    let results = options.results || [{ id: pending.id, status: "paused", recovery: pending }];
    const records = new Map((options.records || [pending]).map(record => [record.id, { ...record }]));
    const calls: string[] = [], logs: any[] = [], uploads: string[] = [], origins: Array<{ tool: string; workspaceId: string }> = [];
    const bindings = {
        removedPendingIds: { current: new Set<string>() }, manuallyStoppedIds: { current: new Set<string>() },
        observationStopRequested: { current: false }, observationControllers: { current: new Set<AbortController>() },
        mountedRef: { current: true }, activeSubmissionRef: { current: false }, finishingImages: { current: options.commits || new Map() },
        confirmedImageResults: { current: new Map() },
        latestPendingImages: { current: [...records.values()] },
        user: { id: owner }, inputDraftScope: "image-edit", pendingRestoreRevision: { current: 0 }, resultViewPinnedRef: { current: false },
        workbenchSubmissions: { acquire: () => () => {} }, setRunning() {}, setStartedAt() {}, setActiveTaskId() {},
        returnToCurrentTask() {},
        useUserStore: { getState: () => ({ user: { id: owner } }) },
        imageSubmissionPause, imageInvestigationMessage, findPendingImageTask, updateImageResultForRecord, classifyTaskRecovery, submissionInvestigationMessage, generationErrorDiagnostic, completedTaskDurationMs,
        QueuedTaskFailedError, QueuedTaskPausedError, DEFAULT_WORKBENCH_TASK,
        async getQueuedTask(id: string, signal: AbortSignal) { signal.throwIfAborted(); calls.push(`GET ${id}`); return currentTask; },
        async getQueuedTaskByRequestId(id: string, signal: AbortSignal) { signal.throwIfAborted(); calls.push(`GET request:${id}`); return currentTask; },
        async recoverQueuedTask(id: string) { calls.push(`POST recover:${id}`); return task; },
        async waitForTasks(ids: string[]) { calls.push(`WAIT ${ids.join(",")}`); return [currentTask]; },
        async uploadImage(url: string) { uploads.push(url); await options.upload?.(url); return { url, storageKey: `stored:${url}`, width: 100, height: 100, bytes: 123, mimeType: "image/png" }; },
        async readImageMeta(url: string) { await options.readMeta?.(url); return { width: 100, height: 100, mimeType: "image/png" }; },
        getDataUrlByteSize: () => 0,
        uiText: (value: string, fields: Record<string, unknown> = {}) => value.replace(/\{([^}]+)\}/g, (_, key) => String(fields[key] ?? "")),
        canvasImageReferenceIdentity: () => ({}), buildLog: (value: unknown) => value,
        async saveLog(log: unknown, preserveView: boolean, assertCurrent: () => void, origin: { tool: string; workspaceId: string }) {
            assertCurrent(); expect(preserveView).toBe(true); await options.save?.(); logs.push(log); origins.push(origin);
        },
        async persistPending(record: PendingImage) { records.set(record.id, record); bindings.latestPendingImages.current = [...records.values()]; },
        async removePending(record: PendingImage) { records.delete(record.id); bindings.removedPendingIds.current.add(record.id); bindings.latestPendingImages.current = [...records.values()]; options.afterRemove?.(record); },
        setResults(update: ((value: any[]) => any[]) | any[]) { results = typeof update === "function" ? update(results) : update; },
        setPendingImages(value: PendingImage[]) { bindings.latestPendingImages.current = value; },
        message: { warning() {} },
    };
    const exports = {} as { reconcile: (record: PendingImage, signal: AbortSignal) => Promise<void>; stop: () => void; resume: (records: PendingImage[], resumePaused?: boolean) => Promise<void> };
    new Function(...Object.keys(bindings), "exports", code)(...Object.values(bindings), exports);
    return { ...exports, bindings, records, calls, logs, uploads, origins, results: () => results, show: (value: any[]) => { results = value; }, server: (value: QueuedTask | null) => { currentTask = value; }, owner: (value: string) => { owner = value; } };
}

test("an already successful original task is imported once without using current model configuration", async () => {
    const h = harness(); const controller = new AbortController();
    await h.reconcile(pending, controller.signal);
    await h.reconcile(pending, controller.signal);
    expect(h.calls).toEqual(["GET task-a"]);
    expect(h.logs).toHaveLength(1); expect(h.uploads).toHaveLength(1);
    expect(h.logs[0]).toMatchObject({ id: pending.id, model: "disabled-old-provider-model" });
    expect(h.results()[0]).toMatchObject({ id: pending.id, status: "success", image: { sourceTaskId: task.id } });
    expect(h.records.size).toBe(0);
    expect(h.logs[0].durationMs).toBeNull();
    expect(h.origins).toEqual([{ tool: pending.tool, workspaceId: DEFAULT_WORKBENCH_TASK }]);
});

test("a recovered original keeps its submitted tool and non-default workspace", async () => {
    const original = { ...pending, tool: "image-generation", workspaceId: "original-workspace" };
    const h = harness({ records: [original] });
    await h.reconcile(original, new AbortController().signal);
    expect(h.calls).toEqual(["GET task-a"]);
    expect(h.logs).toHaveLength(1);
    expect(h.origins).toEqual([{ tool: original.tool, workspaceId: original.workspaceId }]);
    expect(h.records.size).toBe(0);
});

test("a confirmed image stays visible when history fails and retries only the saved original locally", async () => {
    let unavailable = true;
    const h = harness({ save: async () => { if (unavailable) throw new Error("isolated history failure"); } });
    await h.reconcile(pending, new AbortController().signal);
    expect(h.results()[0]).toMatchObject({ status: "success", image: { dataUrl: task.resultUrls[0], sourceTaskId: task.id } });
    expect(h.results()[0].storageWarning).toContain("本地记录保存失败");
    expect(h.records.get(pending.id)).toMatchObject({ id: pending.id, taskId: pending.taskId, requestId: pending.requestId });
    expect(h.logs).toHaveLength(0);
    await h.reconcile(pending, new AbortController().signal);
    expect(h.results()[0].status).toBe("success");
    expect(h.calls).toEqual(["GET task-a"]);
    expect(h.uploads).toHaveLength(1);
    unavailable = false;
    await h.reconcile(pending, new AbortController().signal);
    expect(h.results()[0].storageWarning).toBeUndefined();
    expect(h.records.size).toBe(0);
    expect(h.logs).toHaveLength(1);
    expect(h.calls).toEqual(["GET task-a"]);
    expect(h.uploads).toHaveLength(1);
});

test("a decodable original remains visible and archived when only the local image cache fails", async () => {
    const h = harness({ upload: async () => { throw new Error("isolated cache failure"); } });
    await h.reconcile(pending, new AbortController().signal);
    expect(h.results()[0]).toMatchObject({ status: "success", image: { dataUrl: task.resultUrls[0], sourceTaskId: task.id, width: 100, height: 100 } });
    expect(h.results()[0].image.storageKey).toBeUndefined();
    expect(h.results()[0].storageWarning).toContain("本地图片缓存保存失败");
    expect(h.records.size).toBe(0);
    expect(h.logs[0].images[0].dataUrl).toBe(task.resultUrls[0]);
    expect(h.calls).toEqual(["GET task-a"]);
});

test("a result that cannot be decoded never becomes a success merely because its server task succeeded", async () => {
    const h = harness({ upload: async () => { throw new Error("decode failed"); }, readMeta: async () => { throw new Error("original remains unreadable"); } });
    await h.reconcile(pending, new AbortController().signal);
    expect(h.results()[0].status).toBe("paused");
    expect(h.results()[0].image).toBeUndefined();
    expect(h.records.has(pending.id)).toBe(true);
    expect(h.logs).toEqual([]);
    expect(h.calls).toEqual(["GET task-a"]);
});

test("late image reconciliation uses backend completion time, not the age of the browser record", async () => {
    const h = harness({ task: { ...task, queuedAt: "2026-11-10T07:50:48.073Z", completedAt: "2026-11-10T07:59:32.825Z" } });
    await h.reconcile(pending, new AbortController().signal);
    expect(h.logs[0].durationMs).toBe(524752);
    expect(h.results()[0].image.durationMs).toBe(524752);
});

test.each([
    { status: "processing", recovery: "observe" },
    { status: "paused", upstreamTaskId: "upstream-original", recovery: "resume" },
    { status: "paused", upstreamTaskId: null, recovery: "investigate" },
])("%j is checked read-only and a later success fills its original record", async state => {
    const h = harness({ task: { ...task, ...state, resultUrls: [] } });
    const signal = new AbortController().signal;
    await h.reconcile(pending, signal);
    expect(h.records.get(pending.id)?.recovery).toBe(state.recovery);
    expect(h.uploads).toEqual([]);
    if (state.recovery === "investigate") expect(h.results()[0].error).toContain("暂时无法获取生成结果");
    h.server(task);
    await h.reconcile(h.records.get(pending.id)!, signal);
    expect(h.calls).toEqual(["GET task-a", "GET task-a"]);
    expect(h.logs).toHaveLength(1); expect(h.records.size).toBe(0);
});

test.each([
    { status: "paused", errorCode: "IMAGE_RESULT_PROCESSING_FAILED" },
    { status: "paused", lastFailure: { phase: "postprocess", code: "IMAGE_RESULT_PROCESSING_FAILED" } },
    { status: "paused", failureReason: "渠道原件已保存到素材库，但图片后处理未完成：decoder failed" },
    { status: "failed", errorCode: "IMAGE_RESULT_PROCESSING_FAILED" },
])("a local processing failure ends automatic reconciliation without importing the saved upstream original: %j", async failure => {
    const h = harness({ task: { ...task, ...failure, upstreamTaskId: "paid-original", resultUrls: ["/api/assets/upstream-original/content"] } });
    const signal = new AbortController().signal;
    await h.reconcile(pending, signal);
    await h.reconcile(pending, signal);
    expect(h.calls).toEqual(["GET task-a"]);
    expect(h.records.size).toBe(0);
    expect(h.uploads).toEqual([]);
    expect(h.logs).toEqual([]);
    expect(h.results()[0]).toMatchObject({ status: "failed", recovery: undefined, taskId: "task-a", requestId: "request-a:0" });
    expect(h.results()[0].error).toContain("渠道原件已保存到素材库，但图片后处理未完成");
    expect(h.results()[0].error).not.toMatch(/上游查询|仍在处理中|刷新状态/);
    expect(h.results()[0].diagnostic).toContain("code: IMAGE_RESULT_PROCESSING_FAILED");
});

test.each(["resume", "investigate"] as const)("a stale %s action rechecks the task and never recovers a local processing failure", async recovery => {
    const record = { ...pending, recovery };
    const h = harness({ records: [record], task: { ...task, status: "paused", errorCode: "IMAGE_RESULT_PROCESSING_FAILED", upstreamTaskId: "paid-original" } });
    await h.resume([record], true);
    expect(h.calls).toEqual(["GET task-a"]);
    expect(h.records.size).toBe(0);
    expect(h.uploads).toEqual([]);
    expect(h.logs).toEqual([]);
    expect(h.results()[0]).toMatchObject({ status: "failed", recovery: undefined });
    expect(h.results()[0].error).toContain("图片后处理未完成");
    expect(h.results()[0].error).not.toMatch(/上游查询|刷新进度/);
});

test("a genuine paused upstream task still allows explicit recovery of the original task", async () => {
    const record = { ...pending, recovery: "resume" as const };
    const h = harness({ records: [record], task: { ...task, status: "paused", upstreamTaskId: "paid-original", resultUrls: [] } });
    await h.resume([record], true);
    expect(h.calls).toEqual(["GET task-a", "POST recover:task-a"]);
    expect(h.logs).toHaveLength(1);
    expect(h.records.size).toBe(0);
});

test.each(["history", "new-task"])("a late result is saved but does not replace the current %s view", async kind => {
    const view = [{ id: kind, status: kind === "history" ? "success" : "pending", image: { id: "do-not-replace" } }];
    const h = harness({ results: view });
    await h.reconcile(pending, new AbortController().signal);
    expect(h.logs).toHaveLength(1); expect(h.results()).toEqual(view);
});

test.each(["account-change", "manual-stop"])("%s during image import prevents a late record write", async reason => {
    const started = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const h = harness({ upload: async () => { started.resolve(); await gate.promise; } });
    const promise = h.reconcile(pending, new AbortController().signal);
    await started.promise;
    if (reason === "account-change") h.owner("employee-b");
    else h.stop();
    gate.resolve(); await promise;
    expect(h.logs).toEqual([]); expect(h.records.has(pending.id)).toBe(true);
    expect(h.results()[0].status).toBe("paused");
    if (reason === "manual-stop") expect(h.records.get(pending.id)?.stopped).toBe(true);
});

test("leaving during confirmed image import still archives the original result without updating the disposed view", async () => {
    const started = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const h = harness({ upload: async () => { started.resolve(); await gate.promise; } });
    const controller = new AbortController();
    const promise = h.reconcile(pending, controller.signal);
    await started.promise;
    h.bindings.mountedRef.current = false;
    controller.abort();
    gate.resolve(); await promise;
    expect(h.logs).toHaveLength(1); expect(h.records.has(pending.id)).toBe(false);
    expect(h.results()[0].status).toBe("paused");
});

test.each([false, true])("a remounted workspace shares the original import and respects its explicit stop: %s", async stop => {
    const started = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const commits = new Map<string, { stopped: boolean; promise?: Promise<unknown> }>();
    const original = harness({ commits, upload: async () => { started.resolve(); await gate.promise; } });
    const first = original.reconcile(pending, new AbortController().signal);
    await started.promise;
    original.bindings.mountedRef.current = false;
    const remounted = harness({ commits });
    const second = remounted.reconcile(pending, new AbortController().signal);
    await Promise.resolve(); await Promise.resolve();
    if (stop) remounted.stop();
    gate.resolve(); await Promise.all([first, second]);
    expect(original.uploads).toHaveLength(1); expect(remounted.uploads).toEqual([]);
    expect(original.logs).toHaveLength(stop ? 0 : 1); expect(remounted.logs).toEqual([]);
    if (stop) expect(remounted.records.get(pending.id)?.stopped).toBe(true);
    expect(commits.size).toBe(0);
});

test("parallel completion uses independent import lifetimes when one record rebuilds the shared watch", async () => {
    const watch = new AbortController(), slow = Promise.withResolvers<void>(), slowStarted = Promise.withResolvers<void>();
    const other = { ...pending, id: "record-b", requestId: "request-b", taskId: "task-b" };
    const h = harness({ records: [pending, other], results: [{ id: pending.id, status: "paused" }, { id: other.id, status: "paused" }],
        upload: async url => { if (url.includes("result-b")) { slowStarted.resolve(); await slow.promise; } else await slowStarted.promise; },
        afterRemove: record => { if (record.id === pending.id) watch.abort(); },
    });
    // Each async GET captures its server snapshot before the second read starts.
    const first = h.reconcile(pending, watch.signal);
    h.server({ ...task, id: other.taskId, requestId: `${other.requestId}:0`, resultUrls: ["/api/assets/result-b/content"] });
    const second = h.reconcile(other, watch.signal);
    await slowStarted.promise;
    await first; expect(watch.signal.aborted).toBe(true);
    slow.resolve(); await second;
    expect(h.logs).toHaveLength(2); expect(h.uploads).toHaveLength(2); expect(h.records.size).toBe(0);
    expect(h.results().map(item => item.status)).toEqual(["success", "success"]);
});

test("duplicate notifications during import share the same result commit", async () => {
    const gate = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
    const h = harness({ upload: async () => { started.resolve(); await gate.promise; } });
    const first = h.reconcile(pending, new AbortController().signal);
    await started.promise;
    const second = h.reconcile(pending, new AbortController().signal);
    await Promise.resolve(); gate.resolve(); await Promise.all([first, second]);
    expect(h.uploads).toHaveLength(1); expect(h.logs).toHaveLength(1);
});

test("wrong task identity never imports a result or deletes the pending record", async () => {
    const h = harness({ task: { ...task, requestId: "another-request:0" } });
    await h.reconcile(pending, new AbortController().signal);
    expect(h.uploads).toEqual([]); expect(h.records.has(pending.id)).toBe(true);
    expect(h.results()[0].error).toContain("标识不匹配");
});
