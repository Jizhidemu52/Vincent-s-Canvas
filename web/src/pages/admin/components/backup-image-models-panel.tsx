import { Alert, App, Button, Card, Input, Spin, Switch } from "antd";
import { useEffect, useState } from "react";
import { backupImageConfiguration } from "@/services/api/backup-image-configuration";
import { useBusinessConfigStore } from "@/stores/use-business-config-store";

export function BackupImageModelsPanel() {
    const { message } = App.useApp();
    const refreshBusinessConfig = useBusinessConfigStore(state => state.refresh);
    const [config, setConfig] = useState<Awaited<ReturnType<typeof backupImageConfiguration>>>();
    const [key, setKey] = useState("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        let current = true;
        backupImageConfiguration().then(data => { if (current) setConfig(data); })
            .catch(cause => { if (current) setError(cause instanceof Error ? cause.message : "读取配置失败"); });
        return () => { current = false; };
    }, []);

    const save = async () => {
        if (!config || saving) return;
        setSaving(true);
        setError("");
        try {
            setConfig(await backupImageConfiguration({
                apiKey: key.trim() || undefined,
                enabledModelIds: config.models.filter(model => model.enabled).map(model => model.modelId),
            }));
            setKey("");
            void refreshBusinessConfig().catch(() => undefined);
            void message.success("备用生图设置已保存");
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "保存设置失败");
        } finally { setSaving(false); }
    };

    return <section className="space-y-4" aria-label="备用生图模型">
        <p>开启并保存后，设计师可在「备用入口」中手动选择。已提交的任务继续走原通道。</p>
        {error ? <Alert type="error" showIcon title={error} /> : null}
        {!config ? !error && <Spin /> : <Card title="88API · GPT-Adobe 生图" size="small">
            <div className="space-y-3">
                <Input.Password aria-label="GPT-Adobe 生图 API Key" value={key} autoComplete="off"
                    placeholder={config.configured ? "已配置 · 留空保留原 Key" : "填写 GPT-Adobe 分组的 88API Key"}
                    disabled={saving} onChange={event => setKey(event.target.value)} />
                {config.models.map(model => <div key={model.id} className="flex items-center justify-between gap-3 py-1">
                    <span>{model.name}</span>
                    <Switch aria-label={`启用${model.name}`} checked={model.enabled} disabled={saving || (!config.configured && !key.trim())}
                        onChange={enabled => setConfig(previous => previous && ({ ...previous, models: previous.models.map(row => row.id === model.id ? { ...row, enabled } : row) }))} />
                </div>)}
                <Button type="primary" loading={saving} disabled={saving || (!config.configured && !key.trim())}
                    onClick={() => void save()}>保存备用设置</Button>
            </div>
        </Card>}
    </section>;
}
