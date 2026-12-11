type BackupImageConfiguration = {
    configured: boolean;
    models: Array<{ id: string; modelId: string; name: string; enabled: boolean }>;
};

export async function backupImageConfiguration(input?: { apiKey?: string; enabledModelIds: string[] }) {
    const response = await fetch("/api/admin/model-configuration/backup-images", {
        credentials: "include", cache: "no-store",
        ...(input ? { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(input) } : {}),
    });
    if (!response.ok) {
        const detail = await response.json().catch(() => null);
        const message = response.status === 403 ? "仅超级管理员可配置备用生图模型"
            : detail?.error === "BACKUP_IMAGE_MODELS_UNAVAILABLE" ? "无法验证此 Key 的模型权限，请核对 88API 分组和服务连通性"
                : detail?.error === "BACKUP_IMAGE_KEY_REQUIRED" ? "请先填写这组模型对应的 88API Key"
                    : "备用生图配置读取或保存失败";
        throw new Error(message);
    }
    return await response.json() as BackupImageConfiguration;
}
