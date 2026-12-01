import { displayNotice, useDisplayUiValue, useDisplayConfig  } from "@/hooks/use-display-text";
import { staticUiText } from "@/lib/static-ui-copy";
import { useUiLocale } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Form, Input, Select, Switch, Tag } from "antd";
import { activateAdminPromptVersion, createAdminPromptVersion, requirePromptAdmin, updateAdminPromptRecipe, type PromptAdminModel, type PromptRecipeDetail } from "@/services/api/admin-prompt-recipes";
import type { PromptRecipeSettings } from "../../../../../../shared/prompt-contracts";
import { assertFallback, editVersion, emptyVersion, messageOf, parseVersion, type VersionEditorValue } from "../model";

const fields: Array<{ key: keyof VersionEditorValue; label: string; rows?: number }> = [
    { key: "systemPrompt", label: "系统提示词", rows: 14 },
    { key: "fieldTemplate", label: "场景字段模板", rows: 7 },
    { key: "overridesJson", label: "模型覆盖规则（JSON 对象，值为文本）", rows: 7 },
    { key: "fallbackPrompt", label: "回退提示词", rows: 6 },
    { key: "changeNote", label: "版本说明", rows: 2 },
];
export function RecipeEditor({ detail, models, refresh, onDirty }: { detail: PromptRecipeDetail; models: PromptAdminModel[]; refresh: () => Promise<PromptRecipeDetail>; onDirty: (dirty: boolean) => void }) {
    const displayUi = useDisplayUiValue();
    const displayConfig = useDisplayConfig();
    useUiLocale();
    const { message, modal } = App.useApp();
    const owner = useRef(requirePromptAdmin()).current;
    const lifetime = useRef(new AbortController());
    useEffect(() => {
        lifetime.current = new AbortController();
        return () => lifetime.current.abort();
    }, []);
    const [settings, setSettings] = useState<PromptRecipeSettings>(detail.recipe);
    const savedInstruction = detail.recipe.polishInstruction ?? "";
    const [instruction, setInstruction] = useState(savedInstruction);
    useEffect(() => setInstruction(savedInstruction), [savedInstruction]);
    const instructionDirty = instruction.trim() !== savedInstruction;
    const [selectedId, setSelectedId] = useState(detail.recipe.currentVersionId || detail.versions[0]?.id || "");
    const selected = detail.versions.find((version) => version.id === selectedId);
    const isVideo = detail.recipe.key === "video-motion";
    const blank = emptyVersion(isVideo ? "zh" : "en");
    const [editor, setEditor] = useState<VersionEditorValue>(selected ? editVersion(selected) : blank);
    const [compareId, setCompareId] = useState("");
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    useEffect(() => {
        setSettings(detail.recipe);
    }, [detail.recipe.name, detail.recipe.enabled, detail.recipe.modelConfigId, detail.recipe.failurePolicy]);
    useEffect(() => {
        if (selected) setEditor(editVersion(selected));
    }, [selected?.id]);
    const settingsDirty = ["name", "enabled", "modelConfigId", "failurePolicy"].some((key) => settings[key as keyof PromptRecipeSettings] !== detail.recipe[key as keyof PromptRecipeSettings]);
    const versionDirty = JSON.stringify(editor) !== JSON.stringify(selected ? editVersion(selected) : blank);
    useEffect(() => {
        onDirty(settingsDirty || versionDirty || instructionDirty);
    }, [settingsDirty, versionDirty, instructionDirty, onDirty]);
    const options = () => ({ expectedOwnerId: owner, signal: lifetime.current.signal });
    const run = async (name: string, action: () => Promise<void>) => {
        if (busy) return;
        setBusy(name);
        setError("");
        try {
            await action();
        } catch (reason) {
            if (!lifetime.current.signal.aborted) setError(messageOf(reason));
        } finally {
            if (!lifetime.current.signal.aborted) setBusy("");
        }
    };
    const changeVersion = (id: string) => {
        if (versionDirty) modal.confirm({ title: staticUiText("放弃当前未保存的版本修改？"), okText: staticUiText("放弃并切换"), cancelText: staticUiText("继续编辑"), onOk: () => setSelectedId(id) });
        else setSelectedId(id);
    };
    const compare = detail.versions.find((version) => version.id === compareId);
    const base = compare ? editVersion(compare) : null;
    return (
        <div className="flex min-w-0 flex-col gap-5">
            {error && <Alert type="error" title={displayUi(error)} showIcon />}
            {detail.recipe.key === "free-optimize" && (
                <section className="wb-surface p-4 sm:p-5">
                    <label className="mb-2 block font-semibold" htmlFor="manual-polish-instruction">{staticUiText("一键优化润色指令")}</label>
                    <p className="mb-3 text-sm text-muted-foreground">{staticUiText("保存后，员工下次点击「一键优化提示词」时使用这段指令。")}</p>
                    <Input.TextArea id="manual-polish-instruction" rows={7} maxLength={20000} value={instruction}
                        disabled={Boolean(busy)} onChange={event => setInstruction(event.target.value)} />
                    <Button className="mt-3" type="primary" loading={busy === "polish"} disabled={!instructionDirty || !instruction.trim() || Boolean(busy)}
                        onClick={() => void run("polish", async () => {
                            await updateAdminPromptRecipe(detail.recipe.key, { polishInstruction: instruction.trim() }, options());
                            await refresh();
                            message.success(staticUiText("润色指令已保存"));
                        })}>{staticUiText("保存润色指令")}</Button>
                </section>
            )}
            <section className="wb-surface p-4 sm:p-5">
                <h3 className="mb-4 font-semibold">{staticUiText("运行设置")}</h3>
                <Form layout="vertical" disabled={Boolean(busy)}>
                    <div className="grid gap-x-4 sm:grid-cols-2">
                        <Form.Item label={staticUiText("配方名称")}>
                            <Input aria-label={staticUiText("配方名称")} value={settings.name} maxLength={120} onChange={(event) => setSettings({ ...settings, name: event.target.value })} />
                        </Form.Item>
                        <Form.Item label={staticUiText("独立优化模型")} extra={staticUiText("仅使用此配方的绑定，不借用聊天模块的全局模型。")}>
                            <Select
                                aria-label={staticUiText("独立优化模型")}
                                allowClear
                                placeholder={staticUiText("尚未绑定")}
                                value={settings.modelConfigId ?? undefined}
                                onChange={(value) => setSettings({ ...settings, modelConfigId: value ?? null })}
                                options={displayConfig(models.filter((model) => model.capabilities.includes("chat")).map((model) => ({ value: model.id, label: `${model.name} · ${model.modelId}` })), "options")}
                            />
                        </Form.Item>
                        <Form.Item label={staticUiText("失败策略")}>
                            <Select
                                aria-label={staticUiText("失败策略")}
                                value={settings.failurePolicy}
                                onChange={(failurePolicy) => setSettings({ ...settings, failurePolicy })}
                                options={displayConfig([
                                    { value: "stop", label: staticUiText("停止并提示错误（默认）") },
                                    { value: "fallback", label: staticUiText("使用该版本的回退提示词") },
                                ], "options")}
                            />
                        </Form.Item>
                        <Form.Item label={staticUiText("是否启用")}>
                            <Switch aria-label={staticUiText("启用配方")} checked={settings.enabled} onChange={(enabled) => setSettings({ ...settings, enabled })} />
                        </Form.Item>
                    </div>
                    <Button
                        type="primary"
                        disabled={!settingsDirty || Boolean(busy)}
                        loading={busy === "settings"}
                        onClick={() =>
                            void run("settings", async () => {
                                assertFallback(
                                    settings.failurePolicy,
                                    detail.versions.find((version) => version.id === detail.recipe.currentVersionId),
                                );
                                await updateAdminPromptRecipe(detail.recipe.key, settings, options());
                                await refresh();
                                message.success(staticUiText("运行设置已保存"));
                            })
                        }
                    >{staticUiText("保存运行设置")}</Button>
                </Form>
            </section>
            <section className="wb-surface min-w-0 p-4 sm:p-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <h3 className="font-semibold">{staticUiText("版本内容")}</h3>
                    <div className="flex flex-wrap items-center gap-2">
                        <Select
                            aria-label={staticUiText("编辑版本")}
                            className="min-w-48"
                            value={selectedId || undefined}
                            disabled={Boolean(busy)}
                            onChange={changeVersion}
                            options={displayConfig(detail.versions.map((version) => ({ value: version.id, label: `v${version.version}${version.id === detail.recipe.currentVersionId ? staticUiText(" · 线上") : staticUiText(" · 未激活")}` })), "options")}
                        />
                        <Select
                            aria-label={staticUiText("对比版本")}
                            className="min-w-44"
                            placeholder={staticUiText("选择对比版本")}
                            allowClear
                            value={compareId || undefined}
                            onChange={(value) => setCompareId(value || "")}
                            options={displayConfig(detail.versions.filter((version) => version.id !== selectedId).map((version) => ({ value: version.id, label: staticUiText("与 v{p0} 对比", { p0: `${version.version}` }) })), "options")}
                        />
                    </div>
                </div>
                <Alert type="info" showIcon className="!mb-4" title={staticUiText("保存只创建新草稿，不会改变线上版本。")} description={staticUiText("激活旧版本即回滚。测试也只使用已保存的版本；未保存编辑不会发送给模型。")} />
                <Form layout="vertical" disabled={Boolean(busy)}>
                    {!selected && <Alert className="!mb-4" type="info" showIcon title={staticUiText("尚无版本，请填写规则并保存首个草稿。")} description={staticUiText("规则正文仅由管理员保存到服务端；保存不会自动激活，也不会调用模型。")} />}
                    <Form.Item label={staticUiText("执行策略")} extra={staticUiText("旧版本保持原策略。模板优先在明确任务中不调用改写模型；智能选色、创作或无法确定处理的字段使用精简改写。模板正文由服务端维护，下面的规则仅用于模型改写，不会暗中拼入固定模板。")}>
                        <Select aria-label={staticUiText("执行策略")} className="max-w-96" value={editor.executionStrategy ?? "llm"} disabled={isVideo || detail.recipe.key === "reverse-prompt" || Boolean(busy)}
                            onChange={(executionStrategy) => setEditor({ ...editor, executionStrategy })}
                            options={displayConfig([{ value: "llm", label: staticUiText("原有 LLM 配方") }, { value: "minimal", label: staticUiText("最小改写 + 中文摘要") }, { value: "template-first", label: staticUiText("固定模板优先，必要时精简改写") }], "options")} />
                        {base && base.executionStrategy !== editor.executionStrategy && <Tag color="orange" className="ml-2">{staticUiText("执行策略有差异")}</Tag>}
                    </Form.Item>
                    {base && (
                        <div className="mb-3 grid grid-cols-2 gap-3 text-xs text-muted-foreground">
                            <span>{staticUiText("对照 v")}{compare?.version}{staticUiText("（只读）")}</span>
                            <span>{staticUiText("当前编辑 ")}{selected ? `v${selected.version}` : staticUiText("首个草稿")} {versionDirty ? staticUiText("· 未保存") : ""}
                            </span>
                        </div>
                    )}
                    {fields.map(({ key, label, rows }) => (
                        <Form.Item
                            key={key}
                            label={
                                <span>
                                    {displayUi(label)} {base && base[key] !== editor[key] && <Tag color="orange">{staticUiText("有差异")}</Tag>}
                                </span>
                            }
                        >
                            <div className={base ? "grid min-w-0 gap-3 xl:grid-cols-2" : "min-w-0"}>
                                {base && <pre className="max-h-[420px] min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-3 text-xs">{base[key] || staticUiText("（空）")}</pre>}
                                <Input.TextArea aria-label={displayUi(label)} className="!font-mono !text-xs" rows={rows} value={editor[key]} onChange={(event) => setEditor({ ...editor, [key]: event.target.value })} />
                            </div>
                        </Form.Item>
                    ))}
                    <Form.Item label={staticUiText("输出语言")} extra={isVideo ? staticUiText("视频动效规划固定使用中文提示词与中文摘要。") : undefined}>
                        <Select
                            aria-label={staticUiText("输出语言")}
                            className="max-w-64"
                            value={isVideo ? "zh" : editor.outputLanguage}
                            disabled={isVideo || Boolean(busy)}
                            onChange={(outputLanguage) => setEditor({ ...editor, outputLanguage })}
                            options={displayConfig([
                                { value: "en", label: staticUiText("英文") },
                                { value: "zh", label: staticUiText("中文") },
                            ], "options")}
                        />
                        {base && base.outputLanguage !== editor.outputLanguage && (
                            <Tag color="orange" className="ml-2">{staticUiText("对照版本：")}{base.outputLanguage}
                            </Tag>
                        )}
                    </Form.Item>
                    <div className="flex flex-wrap gap-3">
                        <Button
                            type="primary"
                            loading={busy === "version"}
                            disabled={!versionDirty || Boolean(busy)}
                            onClick={() =>
                                void run("version", async () => {
                                    const content = parseVersion(isVideo ? { ...editor, outputLanguage: "zh" } : editor);
                                    const { version } = await createAdminPromptVersion(detail.recipe.key, content, options());
                                    await refresh();
                                    setSelectedId(version.id);
                                    message.success(displayNotice(staticUiText("v{p0} 草稿已保存，尚未激活", { p0: `${version.version}` })));
                                })
                            }
                        >{staticUiText("保存为新版本草稿")}</Button>
                        <Button
                            disabled={!selected || Boolean(busy) || versionDirty || settingsDirty || selected.id === detail.recipe.currentVersionId}
                            loading={busy === "activate"}
                            onClick={() => {
                                if (!selected) return;
                                try {
                                    assertFallback(detail.recipe.failurePolicy, selected);
                                } catch (reason) {
                                    setError(messageOf(reason));
                                    return;
                                }
                                modal.confirm({
                                    title: staticUiText("激活 v{p0}？", { p0: `${selected.version}` }),
                                    content: staticUiText("此操作将切换线上配方；选择旧版本可完成回滚。已提交任务不变。"),
                                    okText: staticUiText("确认激活"),
                                    cancelText: staticUiText("取消"),
                                    onOk: () =>
                                        run("activate", async () => {
                                            await activateAdminPromptVersion(detail.recipe.key, selected.id, options());
                                            await refresh();
                                            message.success(displayNotice(staticUiText("已激活 v{p0}", { p0: `${selected.version}` })));
                                        }),
                                });
                            }}
                        >
                            {selected && selected.id === detail.recipe.currentVersionId ? staticUiText("当前线上版本") : staticUiText("激活此版本 / 回滚")}
                        </Button>
                    </div>
                    {selected && (
                        <p className="mt-4 break-all text-xs text-muted-foreground">{staticUiText("保存时间：")}{new Date(selected.createdAt).toLocaleString()}{staticUiText(" · 内容指纹：")}{selected.contentHash}
                        </p>
                    )}
                </Form>
            </section>
        </div>
    );
}
