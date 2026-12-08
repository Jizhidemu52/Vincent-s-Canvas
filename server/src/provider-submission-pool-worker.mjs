import https from "node:https";
import { constants } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createGunzip, createInflate, createBrotliDecompress } from "node:zlib";
import { frames, writer } from "./provider-pool-frames.mjs";
import { retryableConnect, backoff } from "./provider-pool-retry.mjs";

const [major, minor] = process.versions.node.split(".").map(Number);
if (!(major >= 25 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21)))
    throw Error("Native Node with proxy support required");
const send = writer(process.stdout);
const groups = new Map(),
    jobs = new Map();
const idleSince = new WeakMap();
const log = (event, data) => console.error(JSON.stringify({ event: "provider.pool." + event, ...data }));
const minutes = new Map();
const lastAlerts = new Map();
function bucket() {
    const now = Math.floor(Date.now() / 60000);
    for (const key of minutes.keys()) if (key <= now - 60) minutes.delete(key);
    if (!minutes.has(now))
        minutes.set(now, { finished: 0, handshakeFailures: 0, opened: 0, unknown: 0, connected: 0, reused: 0 });
    return minutes.get(now);
}
function reportAlerts() {
    bucket();
    const now = Math.floor(Date.now() / 60000);
    const sum = (key, window) =>
        [...minutes].reduce((total, [minute, value]) => (minute > now - window ? total + value[key] : total), 0);
    const alert = (key, active, value) => {
        if (!active) {
            lastAlerts.delete(key);
            return;
        }
        if (now - (lastAlerts.get(key) ?? -Infinity) < 10) return;
        lastAlerts.set(key, now);
        log("alert", { code: key, value });
    };
    const finished = sum("finished", 10),
        failed = sum("handshakeFailures", 10);
    alert("INITIAL_TLS_FAILURE_RATE", finished > 0 && failed / finished > 0.05, { failed, finished });
    const opened = sum("opened", 10);
    alert("BREAKER_OPEN_COUNT", opened >= 3, opened);
    const unknown = sum("unknown", 60);
    alert("SUBMISSION_OUTCOME_UNCERTAIN", unknown > 5, unknown);
    const lowReuse = Array.from({ length: 30 }, (_, i) => minutes.get(now - 1 - i)).every(
        (m) => m?.connected > 0 && m.reused / m.connected < 0.2,
    );
    alert("LOW_REUSE", lowReuse, { connected: sum("connected", 30), reused: sum("reused", 30) });
}
let lastActive = Date.now(),
    total = 0,
    reused = 0,
    ipcBytes = 0;

function sweep(group) {
    for (const sockets of Object.values(group.agent.freeSockets))
        for (const socket of sockets.slice()) {
            if (
                !socket.readable ||
                !socket.writable ||
                !socket.authorized ||
                !socket.encrypted ||
                socket.destroyed ||
                Date.now() - (idleSince.get(socket) ?? 0) >= group.config.idle
            )
                socket.destroy();
        }
}
function groupFor(origin, config) {
    // Proxy environment is immutable for this child. Each origin gets a dedicated agent.
    if (!groups.has(origin)) {
        const agent = new https.Agent({
            proxyEnv: process.env,
            keepAlive: true,
            maxSockets: config.sockets,
            maxFreeSockets: Math.max(1, config.free),
            keepAliveMsecs: 15000,
            scheduling: "lifo",
            maxCachedSessions: 100,
        });
        agent.on("free", (socket) => {
            idleSince.set(socket, Date.now());
            if (!config.free) socket.destroy();
        });
        groups.set(origin, {
            agent,
            origin,
            config,
            failures: new Map(),
            until: 0,
            probe: false,
            cooling: config.cooldown,
            active: 0,
        });
    }
    return groups.get(origin);
}
const fault = (code, phase) => Object.assign(Error(code), { code, phase });
async function acquire(group, job) {
    for (;;) {
        job.signal.throwIfAborted();
        const now = Date.now();
        if (now >= job.deadlineAt)
            throw fault(group.until ? "PROVIDER_CIRCUIT_OPEN" : "PROVIDER_CONNECT_TIMEOUT", "initial_tls");
        if (group.active < group.config.sockets && (!group.until || (group.until <= now && !group.probe))) {
            group.active++;
            const probe = Boolean(group.until);
            if (probe) group.probe = true;
            return probe;
        }
        if (group.until && job.deadlineAt - Math.max(now, group.until) < 500)
            throw fault("PROVIDER_CIRCUIT_OPEN", "initial_tls");
        await sleep(Math.min(100, job.deadlineAt - now), undefined, { signal: job.signal });
    }
}
function breaker(group, id, probe, error) {
    const now = Date.now();
    for (const [key, time] of group.failures) if (now - time > 30000) group.failures.delete(key);
    if (!error && probe) {
        group.until = 0;
        group.cooling = group.config.cooldown;
        group.probe = false;
        group.failures.clear();
        log("breaker", { origin: group.origin, state: "closed" });
    } else if (error && retryableConnect.has(error.code) && error.phase === "initial_tls") {
        group.failures.set(id, now);
        if (probe || (!group.until && group.failures.size >= group.config.threshold)) {
            if (probe) group.cooling = Math.min(60000, group.cooling * 2);
            group.until = now + group.cooling;
            group.probe = false;
            bucket().opened++;
            log("breaker", {
                origin: group.origin,
                state: "open",
                cooldownMs: group.cooling,
                failures: group.failures.size,
            });
        }
    } else if (probe) group.probe = false;
}
function request(job, group, body, attempt) {
    const started = Date.now();
    let sent = false,
        connectMs,
        wasReused = false;
    return new Promise((resolve, reject) => {
        sweep(group);
        const req = https.request(job.url, {
            method: "POST",
            agent: group.agent,
            signal: job.signal,
            headers: { ...job.headers, "content-length": String(body.length), connection: "keep-alive" },
            rejectUnauthorized: true,
            secureOptions: constants.SSL_OP_NO_RENEGOTIATION,
        });
        const timer = setTimeout(
            () => req.destroy(fault("PROVIDER_CONNECT_TIMEOUT", "initial_tls")),
            Math.min(10000, Math.max(1, job.deadlineAt - Date.now())),
        );
        const record = (phase, code) =>
            job.history.push({
                attempt,
                phase,
                elapsedMs: Date.now() - started,
                connectMs,
                reused: wasReused,
                ...(code ? { code } : {}),
            });
        req.once("error", (e) => {
            clearTimeout(timer);
            const phase = sent ? "http_started" : "initial_tls";
            const code = /^[A-Z][A-Z0-9_]{0,63}$/.test(e.code) ? e.code : "PROVIDER_TRANSPORT_ERROR";
            record(phase, code);
            reject(fault(code, phase));
        });
        req.once("socket", (socket) => {
            const ready = async () => {
                if (sent || req.destroyed || job.signal.aborted) return;
                if (!socket.encrypted || !socket.authorized || !socket.readable || !socket.writable) {
                    req.destroy(fault("PROVIDER_TLS_UNAUTHORIZED", "initial_tls"));
                    return;
                }
                clearTimeout(timer);
                wasReused = req.reusedSocket;
                connectMs = Date.now() - started;
                await send({ type: "sending", id: job.id, attempt, reused: wasReused });
                if (req.destroyed || job.signal.aborted) return;
                sent = true;
                job.phase = "http_started";
                total++;
                bucket().connected++;
                if (wasReused) {
                    reused++;
                    bucket().reused++;
                }
                req.end(body);
            };
            if (socket.authorized && socket.encrypted) void ready().catch((e) => req.destroy(e));
            else socket.once("secureConnect", () => void ready().catch((e) => req.destroy(e)));
        });
        req.once("response", (response) => {
            clearTimeout(timer);
            job.phase = "response";
            record("http_started");
            resolve(response);
        });
    });
}
async function run(job) {
    const { id, config } = job;
    const group = groupFor(new URL(job.url).origin, config);
    const body = Buffer.from(job.body, "base64");
    delete job.body;
    ipcBytes += body.length;
    const started = Date.now();
    try {
        for (let attempt = 1; attempt <= config.attempts; attempt++) {
            const waiting = Date.now();
            const probe = await acquire(group, job);
            const queueMs = Date.now() - waiting;
            try {
                if (attempt === 1) {
                    await send({ type: "dialing", id });
                    await job.permission;
                    job.signal.throwIfAborted();
                }
                const response = await request(job, group, body, attempt);
                const responseHeadersMs = Date.now() - started;
                log("request", { requestId: id, taskId: job.taskId, ...job.history.at(-1), queueMs });
                breaker(group, id, probe);
                if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
                    response.destroy();
                    throw fault("PROVIDER_REDIRECT", "response");
                }
                const encoding = response.headers["content-encoding"];
                const decoder =
                    encoding === "gzip"
                        ? createGunzip()
                        : encoding === "br"
                          ? createBrotliDecompress()
                          : encoding === "deflate"
                            ? createInflate()
                            : null;
                const headers = Object.entries(response.headers)
                    .filter(([k]) => !decoder || !["content-encoding", "content-length"].includes(k))
                    .flatMap(([k, v]) =>
                        (Array.isArray(v) ? v : [v]).filter((x) => x !== undefined).map((x) => [k, x]),
                    );
                await send({ type: "head", id, status: response.statusCode, headers });
                const source = decoder ? response.pipe(decoder) : response;
                if (decoder) response.once("error", (err) => decoder.destroy(err));
                let received = 0;
                try {
                    for await (const chunk of source) {
                        received += chunk.length;
                        if (received > 32 * 1024 * 1024) throw fault("PROVIDER_RESPONSE_TOO_LARGE", "response");
                        for (let i = 0; i < chunk.length; i += 65536)
                            await send({ type: "chunk", id, data: chunk.subarray(i, i + 65536).toString("base64") });
                    }
                } finally {
                    if (!response.complete) response.destroy();
                    decoder?.destroy();
                }
                log("result", {
                    requestId: id,
                    taskId: job.taskId,
                    operation: job.operation,
                    status: response.statusCode,
                    totalMs: Date.now() - started,
                    responseHeadersMs,
                    attempts: attempt,
                    reused: job.history.at(-1)?.reused,
                    queueMs,
                });
                await send({ type: "end", id });
                return;
            } catch (e) {
                breaker(group, id, probe, e);
                const lastAttempt = job.history.at(-1);
                log("request", {
                    requestId: id,
                    taskId: job.taskId,
                    ...(lastAttempt?.attempt === attempt ? lastAttempt : {}),
                    attempt,
                    queueMs,
                    phase: e.phase ?? job.phase,
                    code: e.code,
                    totalMs: Date.now() - started,
                });
                if (
                    e.phase !== "initial_tls" ||
                    !retryableConnect.has(e.code) ||
                    attempt === config.attempts ||
                    job.signal.aborted
                )
                    throw e;
            } finally {
                group.active--;
            }
            if (!(await backoff(config, attempt, job.deadlineAt, job.signal)))
                throw fault("PROVIDER_CONNECT_TIMEOUT", "initial_tls");
        }
    } catch (e) {
        if (job.phase === "http_started" || job.phase === "response") bucket().unknown++;
        else if (e.phase === "initial_tls" && retryableConnect.has(e.code)) bucket().handshakeFailures++;
        const code = typeof e.code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(e.code)
            ? e.code : "PROVIDER_TRANSPORT_ERROR";
        const phase = job.phase === "response" || job.phase === "http_started"
            ? job.phase : (e.phase ?? "initial_tls");
        log("result", {
            requestId: id, taskId: job.taskId, operation: job.operation, code, phase,
            attempts: job.history.length, totalMs: Date.now() - started,
        });
        await send({
            type: "error",
            id,
            code,
            phase,
            attempts: job.history.length,
            connectionAttempts: job.history,
        });
    } finally {
        bucket().finished++;
        clearTimeout(job.timer);
        jobs.delete(id);
        lastActive = Date.now();
    }
}
const sweepTimer = setInterval(() => {
    for (const group of groups.values()) sweep(group);
    if (!jobs.size && Date.now() - lastActive >= 600000) process.exit(0);
}, 5000);
const statsTimer = setInterval(() => {
    reportAlerts();
    log("stats", {
        inflight: jobs.size,
        total,
        reused,
        reuseRatio: total ? reused / total : 0,
        ipcBytes,
        queued: Math.max(0, jobs.size - [...groups.values()].reduce((n, g) => n + g.active, 0)),
        freeSockets: [...groups.values()].flatMap((g) => Object.values(g.agent.freeSockets).flat()).length,
    });
}, 60000);
try {
    for await (const msg of frames(process.stdin)) {
        if (msg.type === "shutdown") break;
        if (msg.type === "submit") {
            const controller = new AbortController();
            const job = { ...msg, controller, signal: controller.signal, history: [], phase: "initial_tls" };
            jobs.set(msg.id, job);
            await send({ type: "queued", id: msg.id });
            job.permission = new Promise((resolve) => {
                job.start = resolve;
            });
            job.signal.addEventListener("abort", job.start, { once: true });
            job.timer = setTimeout(() => job.controller.abort(), Math.max(1, job.deadlineAt - Date.now()));
            void run(job).catch(() => process.exit(1));
        } else if (msg.type === "start") {
            jobs.get(msg.id)?.start();
        } else if (msg.type === "cancel") jobs.get(msg.id)?.controller.abort();
    }
} finally {
    clearInterval(sweepTimer);
    clearInterval(statsTimer);
    for (const job of jobs.values()) job.controller.abort();
    for (const g of groups.values()) g.agent.destroy();
}
