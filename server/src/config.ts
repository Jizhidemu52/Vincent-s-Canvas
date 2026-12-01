import { z } from "zod";
import { normalizeProviderImageOrigin } from "./provider-image-access";
import { fixedFlareQualitySchema, flareResolutionSchema } from "../../shared/image-conversation-schemas";

const conversationOutputLimits = z.string().transform((value, context) => {
    try { return JSON.parse(value || "{}"); }
    catch { context.addIssue({ code: "custom", message: "IMAGE_CONVERSATION_OUTPUT_LIMITS must contain valid JSON" }); return z.NEVER; }
}).pipe(z.strictObject({
    allowedQualities: z.array(fixedFlareQualitySchema).min(1).optional(),
    allowedResolutions: z.array(flareResolutionSchema).min(1).optional(),
    maxInternalCredits: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
})).optional();

const schema = z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3100),
    HOST: z.string().min(1).optional(),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    SESSION_COOKIE_NAME: z.string().min(1).default("wireless_canvas_session"),
    SESSION_TTL_SECONDS: z.coerce.number().int().min(900).max(604800).default(28800),
    TRUST_PROXY: z.enum(["true", "false"]).default("false"),
    AUTH_ENABLED: z.enum(["true", "false"]).default("false"),
    OA_LOGIN_ENABLED: z.enum(["true", "false"]).default("false"),
    OA_USERINFO_URL: z.string().url().default("https://oa.in-choice.com.cn:82/api/api/organization/user/info_login"),
    CREDITS_ENABLED: z.enum(["true", "false"]).default("false"),
    ROLE_PORTALS_ENABLED: z.enum(["true", "false"]).default("false"),
    IMAGE_CONVERSATIONS_ENABLED: z.enum(["true", "false"]).default("false"),
    IMAGE_CONVERSATION_OUTPUT_LIMITS: conversationOutputLimits,
    BOOTSTRAP_ADMIN_USERNAME: z.string().min(1).optional(),
    BOOTSTRAP_ADMIN_DISPLAY_NAME: z.string().min(1).default("超级管理员"),
    BOOTSTRAP_ADMIN_PASSWORD: z.string().min(12).optional(),
    WECOM_CORP_ID: z.string().optional(),
    WECOM_AGENT_ID: z.string().optional(),
    WECOM_SECRET: z.string().optional(),
    WECOM_CALLBACK_URL: z.string().url().optional().or(z.literal("")),
    PROVIDER_ENCRYPTION_KEY: z.string().optional(),
    RECRAFT_ALLOW_HTTP_INPUT_URL: z.enum(["true", "false"]).optional(),
    PROVIDER_IMAGE_PUBLIC_ORIGIN: z.string().optional(),
    APIMART_IMAGE_WEBHOOK_ORIGIN: z.string().optional(),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
    USER_MAX_INFLIGHT_TASKS: z.coerce.number().int().min(1).max(1000).default(100),
    PAUSED_TASK_LIMIT_PER_USER: z.coerce.number().int().min(1).max(1000).default(20),
    PROMPT_OPTIMIZATION_TIMEOUT_MS: z.coerce.number().int().min(5000).max(180000).default(45000),
    PROMPT_OPTIMIZATION_FALLBACK: z.enum(["off", "original"]).default("off"),
    APIMART_IMAGE_DEFAULTS_ENABLED: z.enum(["true", "false"]).default("false"),
    APIMART_UPLOAD_CACHE_ENABLED: z.enum(["true","false"]).default("true"),
    APIMART_CREATIVE_REFERENCE_TRANSPORT: z.enum(["signed-origin","provider-upload"]).default("signed-origin"),
    APIMART_UPLOAD_RETENTION_DAYS: z.coerce.number().pipe(z.literal(3)).default(3),
    TRYOUT_REFERENCE_MAX_EDGE: z.coerce.number().int().min(512).max(2048).default(1536),
    TRYOUT_DISPLAY_BEFORE_SAVE:z.enum(["true","false"]).default("true"),
    PRODUCT_CARD_ENABLED:z.enum(["true","false"]).default("true"),
    PRODUCT_CARD_MODEL_CONFIG_ID:z.string().uuid().optional(),
    APIMART_DEFAULT_QUALITY: z.enum(["low", "medium", "high"]).default("medium"),
    APIMART_DEFAULT_COMPLEXITY: z.enum(["low", "medium", "high"]).default("low"),
    PROMPT_FALLBACK_TOOL_KEYS: z.string().default(""),
    RESULT_REPAIR_ENABLED: z.enum(["true", "false"]).default("true"),
    RESULT_REPAIR_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
    RESULT_REPAIR_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
    WORKER_SHUTDOWN_GRACE_SECONDS: z.coerce.number().int().min(1).max(3600).default(1200),
    TASK_MOCK_MODE: z.enum(["true", "false"]).default("false"),
    S3_ENDPOINT: z.string().url().optional(),
    S3_PUBLIC_ENDPOINT: z.string().url().optional().or(z.literal("")),
    S3_REGION: z.string().default("us-east-1"),
    S3_BUCKET: z.string().default("wireless-canvas"),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("true"),
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
    const config = schema.parse(env);
    if (config.IMAGE_CONVERSATIONS_ENABLED === "true" && (!config.PROVIDER_ENCRYPTION_KEY || Buffer.from(config.PROVIDER_ENCRYPTION_KEY, "base64").length !== 32)) {
        throw new Error("IMAGE_CONVERSATIONS_ENABLED requires a base64-encoded 32-byte PROVIDER_ENCRYPTION_KEY");
    }
    if (config.PROVIDER_IMAGE_PUBLIC_ORIGIN !== undefined) {
        config.PROVIDER_IMAGE_PUBLIC_ORIGIN = normalizeProviderImageOrigin(config.PROVIDER_IMAGE_PUBLIC_ORIGIN);
    }
    if(config.APIMART_IMAGE_WEBHOOK_ORIGIN){
        config.APIMART_IMAGE_WEBHOOK_ORIGIN=normalizeProviderImageOrigin(config.APIMART_IMAGE_WEBHOOK_ORIGIN);
        if(!config.APIMART_IMAGE_WEBHOOK_ORIGIN.startsWith("https://")||Buffer.from(config.PROVIDER_ENCRYPTION_KEY??"","base64").length!==32)throw Error("APIMART_IMAGE_WEBHOOK_ORIGIN 需要公开 HTTPS 域名及有效的服务端加密密钥");
    }
    if (config.OA_LOGIN_ENABLED === "true") {
        const endpoint = new URL(config.OA_USERINFO_URL);
        if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) {
            throw new Error("OA_USERINFO_URL must use HTTPS without embedded credentials");
        }
    }
    if (config.NODE_ENV === "production" && (!config.PROVIDER_ENCRYPTION_KEY || Buffer.from(config.PROVIDER_ENCRYPTION_KEY, "base64").length !== 32)) {
        throw new Error("PROVIDER_ENCRYPTION_KEY must be a base64-encoded 32-byte key in production");
    }
    if (config.NODE_ENV === "production" && (!config.S3_ENDPOINT || !config.S3_ACCESS_KEY_ID || !config.S3_SECRET_ACCESS_KEY)) {
        throw new Error("S3_ENDPOINT, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required in production");
    }
    return config;
}
