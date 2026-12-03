import { uiText, useUiLocale } from "@/lib/i18n";
import { useEffect, type ReactNode } from "react";
import { Input, Select, Switch, Tooltip } from "antd";

import { ImageSettingsTheme } from "@/components/image-settings-panel";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { getVideoModelParameterSpec, normalizeVideoModelConfig, videoAspectRatioFollowsImage, videoDurationBounds, videoSizeOptions, videoModeLabels, videoModeLocksRatio, type VideoModelParameterKey } from "@/lib/video-model-parameters";
import { type AiConfig } from "@/stores/use-config-store";

const ratioLabels: Record<string, string> = { "16:9": "横屏", "9:16": "竖屏", "1:1": "方形", "4:3": "标准横屏", "3:4": "标准竖屏", "21:9": "宽银幕", adaptive: "自适应", auto: "自适应", source: "跟随素材" };
const settingsPopupContainer = (trigger: HTMLElement) => trigger.parentElement || document.body;

type VideoSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: VideoModelParameterKey, value: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    className?: string;
    referenceCount?: number;
    videoCount?: number;
    imageMode?: string;
};

export function VideoSettingsPanel({ config, onConfigChange, theme, showTitle = true, className = "w-[320px] space-y-4 rounded-2xl px-1 py-0.5", referenceCount, videoCount = 0, imageMode }: VideoSettingsPanelProps) {
    useUiLocale();
    const spec = getVideoModelParameterSpec(config);
    const normalized = normalizeVideoModelConfig(config, undefined, imageMode);
    const mode = normalized.videoMode === "auto" ? imageMode || normalized.videoMode : normalized.videoMode;
    const ratioFollowsImage = videoAspectRatioFollowsImage(config, referenceCount, normalized.videoMode === "auto" ? imageMode : normalized.videoMode);
    const lockRatio = videoModeLocksRatio({ ...config, videoMode: normalized.videoMode });
    const sizes = spec ? videoSizeOptions(spec, mode) : [];
    const editing = mode === "edit";
    const kling = Boolean(spec?.editDurationOptional);
    const fixedEditDuration = editing && !spec?.editDurationOptional;
    const changeMode = (value: string) => {
        onConfigChange("videoMode", value);
        if (kling) {
            onConfigChange("size", value === "reference" ? "auto" : ["edit", "extend", "first-frame"].includes(value) ? "source" : "16:9");
            if (value === "edit") onConfigChange("videoSeconds", "-1");
        }
    };
    const durationBounds = spec ? videoDurationBounds(spec, mode) : undefined;

    useEffect(() => {
        for (const [key, value] of Object.entries(normalizeVideoModelConfig(config, undefined, imageMode))) {
            if (config[key as VideoModelParameterKey] !== value) onConfigChange(key as VideoModelParameterKey, value);
        }
    }, [config, onConfigChange, imageMode]);

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div className="text-lg font-semibold">{uiText("视频设置")}</div> : null}
                {!spec ? <p className="text-sm leading-6" style={{ color: theme.node.muted }}>{uiText("当前模型尚未提供参数规格，请先选择已配置的视频模型。")}</p> : <>
                    <SettingGroup title={uiText("生成方式")} color={theme.node.muted}>
                        <Select getPopupContainer={settingsPopupContainer} aria-label={uiText("视频生成方式")} className="w-full" value={normalized.videoMode} onChange={changeMode} options={spec.modes.map(mode => ({ value: mode, label: uiText(videoModeLabels[mode]) }))} />
                        {normalized.videoMode === "first-last-frame" ? <p className="text-xs leading-4" style={{ color: theme.node.muted }}>{uiText("图片 1 为首帧，图片 2 为尾帧；可在参考素材中调整顺序。")}</p> : null}
                        {mode === "extend" ? <p className="text-xs leading-4" style={{ color: theme.node.muted }}>{uiText(kling ? "请添加 1 段源视频。仅返回新增的 3–20 秒片段，比例跟随源视频。" : spec.extendAddsDuration ? "请添加 1 段不超过 15 秒的源视频。时长控制片尾新增部分，结果包含原片和新增片段。" : "请添加源视频，并在提示词中明确描述延长或续写内容。Wan 可加 1 张图片作为尾帧。")}</p> : null}
                        {editing ? <p className="text-xs leading-4" style={{ color: theme.node.muted }}>{uiText(kling ? "请添加 1 段 3–20 秒源视频，可配最多 10 张参考图。编辑会重新生成声音。" : spec.nativeAudio ? "请添加 1 段不超过 15 秒的源视频，并明确描述编辑、删除或替换内容。" : "请添加至少 1 段 4–30 秒源视频，并明确描述编辑、删除或替换内容。")}</p> : null}
                    </SettingGroup>
                    <SettingGroup title={uiText("分辨率")} color={theme.node.muted}>
                        <div className="grid grid-cols-2 gap-2.5">
                            {spec.resolutions.map((value) => <OptionPill key={value} selected={normalized.vquality === value} theme={theme} onClick={() => onConfigChange("vquality", value)}>{value}</OptionPill>)}
                        </div>
                        {spec.resolutionHint ? <p className="text-xs leading-4" style={{ color: theme.node.muted }}>{uiText(spec.resolutionHint)}</p> : null}
                    </SettingGroup>
                    <SettingGroup title={uiText("画面比例")} color={theme.node.muted}>
                        {kling && sizes.length === 1 && sizes[0] === "source" ? <div>{uiText(mode === "extend" ? "跟随源视频比例" : "跟随首帧图片比例")}</div> : lockRatio ? <div className="rounded-xl border px-3 py-2.5 text-sm" style={{ borderColor: theme.node.stroke }}>{uiText("此模式固定使用自适应比例（adaptive）")}</div> : ratioFollowsImage ? <div className="rounded-xl border px-3 py-2.5 text-sm" style={{ borderColor: theme.node.stroke }}>{uiText("跟随输入图片，无需设置比例")}</div> : <div className="grid gap-1.5" data-testid="video-ratio-options" style={{ gridTemplateColumns: `repeat(${Math.min(sizes.length, 5)}, minmax(0, 1fr))` }}>
                            {sizes.map((value) => (
                                <button key={value} type="button" aria-pressed={normalized.size === value} className="flex h-[72px] min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border px-1 text-sm transition hover:opacity-80 active:scale-[0.97]" style={{ background: normalized.size === value ? theme.node.fill : "transparent", borderColor: normalized.size === value ? theme.node.text : theme.node.stroke, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onClick={() => onConfigChange("size", value)}>
                                    <SizePreview ratio={value} color={theme.node.text} />
                                    <span>{["auto", "adaptive", "source"].includes(value) ? videoSizeLabel(value) : value}</span>
                                    {!["auto", "adaptive", "source"].includes(value) ? <span className="text-xs leading-none opacity-55">{uiText(ratioLabels[value])}</span> : null}
                                </button>
                            ))}
                        </div>}
                        {spec.ratioHint ? <p className="text-xs leading-4" style={{ color: theme.node.muted }}>{uiText(spec.ratioHint)}</p> : null}
                    </SettingGroup>
                    <SettingGroup title={uiText(mode === "extend" && spec.extendAddsDuration ? "新增时长" : "时长")} color={theme.node.muted}>
                        <Tooltip title={fixedEditDuration ? uiText("编辑模式沿用原视频时长") : undefined}><div><Select getPopupContainer={settingsPopupContainer} aria-label={uiText("视频时长")} disabled={fixedEditDuration} className="w-full" value={normalized.videoSeconds} onChange={value => onConfigChange("videoSeconds", value)} options={videoDurationOptions(spec, mode)} /></div></Tooltip>
                        {editing && normalized.videoSeconds === "-1" ? <p role="note" className="text-xs leading-5" style={{ color: theme.node.text }}>{uiText("编辑结果时长跟随源视频。")}</p> : <div className="text-xs leading-4" style={{ color: theme.node.muted }}>{uiText("支持")}{durationBounds?.[0]}–{durationBounds?.[1]} {uiText("秒")}{spec.supportsAutoDuration ? uiText("，或由模型智能决定时长") : ""}。</div>}
                        {normalized.videoSeconds === "-1" && !editing ? <p role="note" className="text-[13px] leading-5" style={{ color: theme.node.text }}>{uiText("实际输出时长由模型决定。")}</p> : null}
                    </SettingGroup>
                    {spec.supportsAudio || spec.supportsWatermark ? <SettingGroup title={uiText("输出")} color={theme.node.muted}>
                        <div className="grid gap-2 rounded-xl border p-2.5" style={{ borderColor: theme.node.stroke }}>
                            {spec.supportsAudio ? <SwitchRow label={uiText("生成声音")} checked={normalized.videoGenerateAudio === "true"} theme={theme} onChange={(checked) => onConfigChange("videoGenerateAudio", String(checked))} /> : null}
                            {spec.supportsWatermark ? <SwitchRow label={uiText("添加水印")} checked={normalized.videoWatermark === "true"} theme={theme} onChange={(checked) => onConfigChange("videoWatermark", String(checked))} /> : null}
                        </div>
                        {spec.outputFormats ? <Select getPopupContainer={settingsPopupContainer} aria-label={uiText("视频输出格式")} className="w-full" value={normalized.videoOutputFormat} onChange={value => onConfigChange("videoOutputFormat", value)} options={spec.outputFormats.map(value => ({ value, label: value.toUpperCase() }))} /> : null}
                    </SettingGroup> : null}
                    {kling ? <SettingGroup title={uiText("提交选项")} color={theme.node.muted}>
                        {mode === "reference" && videoCount > 0 ? <SwitchRow label={uiText("保留第一段参考视频原声")} checked={config.videoAudioSetting === "origin"} theme={theme} onChange={checked => onConfigChange("videoAudioSetting", checked ? "origin" : "auto")} /> : null}
                        <SwitchRow label={uiText("提交前审核提示词与图片")} checked={config.videoNsfwCheck === "true"} theme={theme} onChange={checked => onConfigChange("videoNsfwCheck", String(checked))} />
                    </SettingGroup> : null}
                    {spec.supportsSeed ? <SettingGroup title={uiText("随机种子")} color={theme.node.muted}>
                        <Input aria-label={uiText("视频随机种子")} inputMode="numeric" value={normalized.videoSeed} onChange={event => onConfigChange("videoSeed", event.target.value)} placeholder={uiText("留空则随机")} />
                        {spec.seedMaximum !== undefined ? <p className="text-xs" style={{ color: theme.node.muted }}>0–{spec.seedMaximum}</p> : null}
                    </SettingGroup> : null}
                    <div className="space-y-1 text-xs leading-4" style={{ color: theme.node.muted }}><p>{uiText(spec.imageInputHint)}</p>{spec.mediaHint ? <p>{uiText(spec.mediaHint)}</p> : null}{spec.audioHint ? <p>{uiText(spec.audioHint)}</p> : null}</div>
                </>}
            </div>
        </ImageSettingsTheme>
    );
}

export function videoResolutionLabel(value: string) {
    const normalized = normalizeVideoResolutionValue(value);
    return /k$/i.test(normalized) ? normalized.toUpperCase() : normalized + "p";
}

export function videoDurationOptions(spec: NonNullable<ReturnType<typeof getVideoModelParameterSpec>>, mode?: string) {
    if (mode === "edit" && !spec.editDurationOptional) return [{ value: "-1", label: uiText("跟随源视频") }];
    const [min, max] = videoDurationBounds(spec, mode);
    return [...(mode === "edit" && spec.editDurationOptional ? [{ value: "-1", label: uiText("跟随源视频") }] : []), ...(spec.supportsAutoDuration ? [{ value: "-1", label: uiText("智能时长") }] : []), ...Array.from({ length: max - min + 1 }, (_, index) => ({ value: String(min + index), label: `${min + index} ${uiText("秒")}` }))];
}

export function videoSizeLabel(value: string) {
    if (value === "adaptive" || value === "auto") return uiText("自适应");
    return uiText(ratioLabels[value] || value);
}

export function videoSecondsLabel(value: string, mode?: string, addsDuration = false) {
    if (mode === "edit" && value === "-1") return uiText("跟随源片");
    if (mode === "extend" && addsDuration) return "+" + value + "s";
    return String(value).trim() === "-1" ? uiText("智能") : (value || "5") + "s";
}

export function normalizeVideoSizeValue(value: string) {
    if (value === "auto" || value === "adaptive" || /^\d+x\d+$/.test(value || "") || value in ratioLabels) return value;
    return "16:9";
}

export function normalizeVideoResolutionValue(value: string) {
    if (value === "low") return "480";
    if (value === "auto" || value === "high" || value === "medium") return "720";
    return value.replace(/p$/i, "") || "720";
}

function OptionPill({ selected, theme, onClick, children }: { selected: boolean; theme: CanvasTheme; onClick: () => void; children: ReactNode }) {
    useUiLocale();
    return <button type="button" aria-pressed={selected} className="h-9 cursor-pointer rounded-lg border px-2 text-sm transition hover:opacity-80 active:scale-[0.97]" style={{ background: selected ? theme.node.fill : "transparent", borderColor: selected ? theme.node.text : theme.node.stroke, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onClick={onClick}>{children}</button>;
}

function SettingGroup({ title, color, children }: { title: string; color: string; children: ReactNode }) {
    useUiLocale();
    return <div className="space-y-2.5"><div className="text-sm font-medium" style={{ color }}>{title}</div>{children}</div>;
}

function SizePreview({ ratio, color }: { ratio: string; color: string }) {
    useUiLocale();
    const [width, height] = ratio.split(":").map(Number);
    if (!width || !height) return <span className="text-lg leading-6">↔</span>;
    const longSide = Math.max(width, height);
    return <span className="rounded-[3px] border-2" style={{ width: Math.max(10, Math.round((width / longSide) * 24)), height: Math.max(10, Math.round((height / longSide) * 24)), borderColor: color }} />;
}

function SwitchRow({ label, checked, theme, onChange }: { label: string; checked: boolean; theme: CanvasTheme; onChange: (checked: boolean) => void }) {
    useUiLocale();
    return <div className="flex h-8 items-center justify-between gap-3"><span className="text-sm" style={{ color: theme.node.text }}>{label}</span><span onMouseDown={(event) => event.stopPropagation()}><Switch aria-label={label} size="small" checked={checked} onChange={onChange} /></span></div>;
}
