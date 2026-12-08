import { setTimeout as sleep } from "node:timers/promises";

export const retryableConnect = new Set([
    "PROVIDER_CONNECT_TIMEOUT",
    "ECONNRESET",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "EAI_AGAIN",
    "ENETUNREACH",
    "EHOSTUNREACH",
]);
export async function backoff(config, attempt, deadline, signal) {
    const delay = Math.round(config.backoff[attempt - 1] * (1 + config.jitter * (2 * Math.random() - 1)));
    if (Date.now() + delay >= deadline) return false;
    await sleep(delay, undefined, { signal });
    return true;
}
