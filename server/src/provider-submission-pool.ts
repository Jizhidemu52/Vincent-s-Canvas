import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { writer, frames } from "./provider-pool-frames.mjs";
import type { providerPoolConfig } from "./provider-pool-config";

type Config = ReturnType<typeof providerPoolConfig>;
type Job = {
    phase: string;
    readonly taskId?: string;
    readonly startedAt: number;
    readonly operation: "reference_upload" | "image_submission";
    status?: number;
    headers?: [string, string][];
    chunks: Buffer[];
    bytes: number;
    resolve: (response: Response) => void;
    reject: (reason: Error) => void;
    cleanup: () => void;
};
const jobs = new Map<string, Job>();
let failures: number[] = [],
    restartAt = 0,
    stoppedUntil = 0;
const log = (event: string, data: object) =>
    console.info(JSON.stringify({ event: "provider.pool.lifecycle", action: event, ...data }));
function logInterruptedResult(id: string, job: Job, code: string) {
    console.info(JSON.stringify({
        event: "provider.pool.result",
        requestId: id,
        taskId: job.taskId,
        operation: job.operation,
        phase: job.phase,
        code,
        totalMs: Date.now() - job.startedAt,
    }));
}
function failure(code: string, phase: string) {
    const message =
        phase === "initial_tls" || phase === "preflight"
            ? "模型服务连接失败，业务请求尚未发送"
            : "模型提交结果待核查，不会自动重发";
    return Object.assign(new Error(message), { code, phase });
}
function start(node: string) {
    const child = spawn(node, [fileURLToPath(new URL("./provider-submission-pool-worker.mjs", import.meta.url))], {
        stdio: ["pipe", "pipe", "inherit"],
        windowsHide: true,
    });
    const send = writer(child.stdin);
    child.stdin.on("error", () => child.kill());
    log("spawn", { pid: child.pid });
    let finished = false;
    const exited = new Promise<boolean>((resolve) => {
        child.once("exit", (code, signal) => resolve(code !== 0 || signal !== null));
        child.once("error", () => resolve(true));
    });
    const finish = (crashed: boolean) => {
        if (finished) return;
        finished = true;
        if (pool?.child === child) pool = undefined;
        const now = Date.now();
        if (crashed) {
            failures = failures.filter((t) => t >= now - 300000);
            failures.push(now);
            restartAt = now + [1000, 2000, 5000, 10000][Math.min(3, failures.length - 1)]!;
            if (failures.length >= 5) {
                stoppedUntil = now + 300000;
                log("fallback", { durationMs: 300000 });
                console.warn(JSON.stringify({
                    event: "provider.pool.alert",
                    code: "POOL_RESTART_THRESHOLD",
                    count: failures.length,
                    windowMs: 300000,
                    durationMs: 300000,
                }));
            }
        }
        for (const [id, job] of jobs) {
            jobs.delete(id);
            job.cleanup();
            logInterruptedResult(id, job, "PROVIDER_POOL_EXITED");
            job.reject(failure("PROVIDER_POOL_EXITED", job.phase));
        }
        log("exit", { pid: child.pid, crashed });
    };
    child.on("error", () => finish(true));
    void (async () => {
        try {
            for await (const m of frames(child.stdout)) {
                const job = jobs.get(m.id);
                if (!job) continue;
                if (m.type === "dialing") {
                    job.phase = "unknown";
                    await send({ type: "start", id: m.id });
                } else if (m.type === "sending") job.phase = "http_started";
                else if (m.type === "head") {
                    job.phase = "response";
                    job.status = m.status;
                    job.headers = m.headers;
                } else if (m.type === "chunk") {
                    const data = Buffer.from(m.data, "base64");
                    job.bytes += data.length;
                    if (job.bytes > 32 << 20) throw Error("Provider response limit");
                    job.chunks.push(data);
                } else if (m.type === "error" || m.type === "end") {
                    jobs.delete(m.id);
                    job.cleanup();
                    if (m.type === "error") {
                        const error = failure(m.code, m.phase);
                        if (m.code === "PROVIDER_CONNECT_TIMEOUT" && m.phase === "initial_tls")
                            error.message = `连接模型服务超时，${m.attempts || 1} 次连接均未完成 TLS 握手（模型业务HTTP请求尚未发送）`;
                        job.reject(
                            Object.assign(error, { attempts: m.attempts, connectionAttempts: m.connectionAttempts }),
                        );
                    } else if (job.status) {
                        const empty = [204, 205, 304].includes(job.status);
                        job.resolve(
                            new Response(empty ? null : Buffer.concat(job.chunks), {
                                status: job.status,
                                headers: job.headers,
                            }),
                        );
                    } else job.reject(failure("PROVIDER_RESPONSE_STREAM_ERROR", "response"));
                }
            }
        } catch {
            child.kill();
        } finally {
            if (jobs.size) child.kill();
            finish(await exited);
        }
    })();
    return { child, send };
}
let pool: ReturnType<typeof start> | undefined;
export function canPool() {
    return Date.now() >= Math.max(stoppedUntil, restartAt);
}
export function submitPooled(
    node: string,
    url: string,
    headers: Headers,
    bytes: ArrayBuffer,
    signal: AbortSignal | null | undefined,
    config: Config,
    deadlineAt: number,
    taskId?: string,
) {
    signal?.throwIfAborted();
    const current = (pool ??= start(node));
    const id = randomUUID();
    const operation = new URL(url).pathname.endsWith("/uploads/images") ? "reference_upload" : "image_submission";
    const safeTaskId = taskId && /^[0-9a-f-]{36}$/i.test(taskId) ? taskId : undefined;
    return new Promise<Response>((resolve, reject) => {
        const cancel = () => {
            void current.send({ type: "cancel", id }).catch(() => current.child.kill());
        };
        const timer = setTimeout(
            () => {
                cancel();
                const job = jobs.get(id);
                if (!job) return;
                jobs.delete(id);
                job.cleanup();
                logInterruptedResult(id, job, "PROVIDER_POOL_DEADLINE");
                reject(failure("PROVIDER_POOL_DEADLINE", job.phase));
            },
            Math.max(1, deadlineAt - Date.now()) + 1000,
        );
        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", cancel);
        };
        jobs.set(id, {
            resolve, reject, phase: "preflight", taskId: safeTaskId, startedAt: Date.now(), operation, chunks: [], bytes: 0, cleanup,
        });
        void current
            .send({
                type: "submit",
                id,
                taskId: safeTaskId,
                operation,
                url,
                headers: Object.fromEntries(headers),
                body: Buffer.from(bytes).toString("base64"),
                deadlineAt,
                config,
            })
            .catch(() => current.child.kill());
        signal?.addEventListener("abort", cancel, { once: true });
        if (signal?.aborted) cancel();
    });
}
export async function closeSubmissionPool() {
    const current = pool;
    if (!current) return;
    const kill = setTimeout(() => current.child.kill(), 5000);
    try {
        await current.send({ type: "shutdown" });
        current.child.stdin.end();
        if (current.child.exitCode === null)
            await new Promise<void>((resolve) => current.child.once("close", () => resolve()));
    } finally {
        clearTimeout(kill);
    }
}
