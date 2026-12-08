function setting(key: string, fallback: number, min: number, max: number) {
    const raw = process.env["PROVIDER_SUBMISSION_" + key];
    const value = Number(raw);
    return raw && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

export function providerPoolConfig() {
    const delays = process.env.PROVIDER_SUBMISSION_BACKOFF_MS?.split(",").map(Number);
    return {
        enabled: process.env.PROVIDER_SUBMISSION_POOL_ENABLED !== "false",
        attempts: Math.floor(setting("ATTEMPTS", 4, 1, 4)),
        backoff:
            delays?.length === 3 && delays.every((ms) => Number.isSafeInteger(ms) && ms > 0)
                ? delays
                : [1000, 2000, 4000],
        jitter: setting("BACKOFF_JITTER", 0.4, 0, 0.5),
        idle: setting("POOL_IDLE_MS", 20000, 5000, 60000),
        sockets: Math.floor(setting("POOL_MAX_SOCKETS", 32, 1, 128)),
        free: Math.floor(setting("POOL_MAX_FREE_SOCKETS", 8, 0, 32)),
        bodyMax: setting("POOL_BODY_MAX_BYTES", 32 << 20, 1 << 20, 64 << 20),
        threshold: setting("BREAKER_THRESHOLD", 5, 3, 20),
        cooldown: setting("BREAKER_COOLDOWN_MS", 10000, 1000, 60000),
        budget: setting("TOTAL_BUDGET_MS", 60000, 20000, 120000),
    };
}
