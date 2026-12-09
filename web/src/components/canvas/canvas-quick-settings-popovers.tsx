import { Tooltip } from "antd";
import { useUiText, uiText } from "@/lib/i18n";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { Dialog, Popover } from "radix-ui";
import { ChevronDown, SlidersHorizontal, X } from "lucide-react";
import { ImageSettingsPanel, imageSizeLabel } from "@/components/image-settings-panel";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { imageOptionFields, normalizeImageOptions, readImageOptions } from "@/lib/image-advanced-settings";
import { automaticReferenceSizeNotice, gifSizeNotice, imageOutputIsGif, imageReferenceSizeIsAutomatic, normalizeImageModelSettings, type imageModelProfile } from "@/lib/image-model-settings";
import type { AiConfig } from "@/stores/use-config-store";
import "./canvas-quick-settings-popovers.css";

type Profile = ReturnType<typeof imageModelProfile>;
type SettingChange = (key: "quality" | "size" | "count" | "imageOptions", value: string) => void;
type Props = { config: AiConfig; profile: Profile; theme: CanvasTheme; referenceCount: number; outputsPerTask?: number; uploadContextKey?: string; disabled: boolean; disabledReason?: string; onConfigChange: SettingChange; onConfigNormalize?: SettingChange };
const ignoreConfigNormalization: SettingChange = () => undefined;
type Parameter = "size" | "quality" | "advanced";

function qualityLabel(value: string) {
    return uiText(({ auto: "自动", high: "高", xhigh: "超高", max: "最高", medium: "中", low: "低", relax: "休闲", fast: "快速", turbo: "极速" } as Record<string, string>)[value] || value.toUpperCase());
}

function sizeLabel(value: string) {
    return value === "auto" ? uiText("自动") : uiText(imageSizeLabel(value));
}

function RatioOutline({ value }: { value: string }) {
    const t = useUiText();
    const [width, height] = value.split(/[:x]/).map(Number);
    const ratio = width! > 0 && height! > 0 ? width! / height! : 1;
    const style = { width: Math.max(3, ratio >= 1 ? 23 : 23 * ratio), height: Math.max(3, ratio >= 1 ? 23 / ratio : 23) };
    return <span className={`cw-ratio-outline${value === "auto" ? " is-auto" : ""}`} style={style} aria-hidden />;
}

export function CanvasQuickRatioOptions({ profile, value, onChange, onAdvanced }: { profile: Profile; value: string; onChange: (value: string) => void; onAdvanced?: () => void }) {
    const t = useUiText();
    return <>
        <div className="cw-ratio-grid" role="group" aria-label={t("宽高比")}>
            {profile.sizes.filter(size => size !== "auto").map(size => <Tooltip title={size.includes("x") ? size.replace("x", " × ") : size} key={size}><button type="button" className="cw-ratio-choice" aria-pressed={value === size}
                data-usage-control="size" data-usage-value={size}
                onClick={() => onChange(size)}><span className="cw-ratio-preview"><RatioOutline value={size} /></span><span>{sizeLabel(size)}</span></button></Tooltip>)}
        </div>
        <div className="cw-ratio-footer">
            <Tooltip title={value}><span>{profile.sizes.includes(value) ? sizeLabel(value) : value.replace("x", " × ")}</span></Tooltip>
            {profile.sizes.includes("auto") ? <button type="button" aria-pressed={value === "auto"} data-usage-control="size" data-usage-value="auto" onClick={() => onChange("auto")}>{t("自动")}</button> : null}
            {onAdvanced ? <button type="button" onClick={onAdvanced}>{profile.customSize ? t("自定义像素") : t("自由比例")}</button> : null}
        </div>
    </>;
}

export function CanvasQuickQualityOptions({ config, profile, referenceCount, onConfigChange }: Pick<Props, "config" | "profile" | "referenceCount" | "onConfigChange">) {
    const t = useUiText();
    const settings = normalizeImageModelSettings(config, profile);
    const options = readImageOptions(normalizeImageOptions(config.imageOptions, profile));
    const gif = imageOutputIsGif(config.imageOptions, profile);
    const resolution = profile.resolutions.includes(options.resolution || "") ? options.resolution! : "1k";
    const exactPixels = profile.resolutions.length > 0 && /^[1-9]\d*x[1-9]\d*$/.test(settings.size);
    const referenceQualityDisabled = profile.kind === "grok-image" && referenceCount > 0;
    if (imageReferenceSizeIsAutomatic(profile, referenceCount)) return <p role="status">{t(automaticReferenceSizeNotice(profile))}</p>;
    return <div className="cw-quality-options">
        {profile.resolutions.length > 0 && !gif ? <section>
            <h4>{t("清晰度 / 分辨率")}</h4>
            <div className="cw-parameter-choices" role="group" aria-label={t("清晰度 / 分辨率")}>
                {profile.resolutions.map(value => <Tooltip key={value} title={exactPixels ? t("精确像素 {size} 优先于分辨率档位；改选宽高比或自动后启用。", { size: settings.size.replace("x", " × ") }) : undefined}><span className="flex"><button className="w-full" type="button" aria-pressed={resolution === value} disabled={exactPixels} style={exactPixels ? { pointerEvents: "none" } : undefined}
                    data-usage-control="resolution" data-usage-value={value}
                    onClick={() => onConfigChange("imageOptions", JSON.stringify({ ...options, resolution: value }))}>{value.toUpperCase()}</button></span></Tooltip>)}
            </div>
            {exactPixels ? <p role="status">{t("精确像素 {size} 优先于分辨率档位；改选宽高比或自动后启用。", { size: settings.size.replace("x", " × ") })}</p> : null}
        </section> : null}
        {profile.kind === "mai-image" || profile.kind === "seedream55" || profile.kind === "qwen-image" ? null : referenceQualityDisabled ? <p role="status">{t("参考图模式不提交图片质量；移除全部参考图后恢复设置。")}</p> : <section>
            <h4>{t(profile.qualityLabel)}</h4>
            <div className="cw-parameter-choices" role="group" aria-label={t(profile.qualityLabel)}>
                {profile.qualities.map(value => <button key={value} type="button" aria-pressed={settings.quality === value}
                    data-usage-control={profile.kind === "gemini" || profile.kind === "resolution-1k" || profile.kind === "resolution-8k" || profile.kind === "resolution-4k" || profile.kind === "gpt" ? "resolution" : "quality"} data-usage-value={value}
                    onClick={() => onConfigChange("quality", value)}>{qualityLabel(value)}</button>)}
            </div>
        </section>}
        <p>{t("仅用于下次生成。更高画质或分辨率可能需要更长时间。")}</p>
    </div>;
}

function ParameterPopover({ id, label, summary, icon, disabled, disabledReason, active, onActiveChange, style, anchor, children }: {
    id: Parameter; label: string; summary: string; icon?: ReactNode; disabled: boolean; disabledReason?: string; active: Parameter | null;
    onActiveChange: (value: Parameter | null) => void; style: CSSProperties; anchor: RefObject<HTMLDivElement>; children: ReactNode;
}) {
    const t = useUiText();
    return <Popover.Root open={!disabled && active === id} onOpenChange={open => onActiveChange(open ? id : null)}>
        <Tooltip title={disabled && disabledReason ? disabledReason : `${label}：${summary}`}><span className={`cw-parameter-anchor cw-parameter-anchor-${id}`}><Popover.Trigger asChild><button type="button" className={`cw-parameter-trigger cw-parameter-trigger-${id}`} style={disabled ? { pointerEvents: "none" } : undefined} disabled={disabled} aria-label={label} aria-description={disabled ? disabledReason : undefined}>
            {icon}<span>{summary}</span>{id !== "advanced" ? <ChevronDown size={11} aria-hidden /> : null}
        </button></Popover.Trigger></span></Tooltip>
        <Popover.Anchor virtualRef={anchor} />
        <Popover.Portal><Popover.Content className={`cw-parameter-popover cw-parameter-popover-${id}`} data-canvas-no-zoom
            aria-label={label} side="bottom" align="center" sideOffset={12} collisionPadding={12} avoidCollisions={false} style={style}
            onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
            onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
            <header className="cw-parameter-header">
                <Popover.Close asChild><button type="button" className="cw-parameter-back" aria-label={t("返回创建面板")}>{t("← 返回")}</button></Popover.Close>
                <h3 className="cw-parameter-title">{label}</h3>
            </header>
            <div className="cw-parameter-body">{children}</div>
        </Popover.Content></Popover.Portal>
    </Popover.Root>;
}

function AdvancedSettingsDialog({ active, onActiveChange, disabled, disabledReason, style, config, profile, theme, referenceCount, outputsPerTask = 1, uploadContextKey, onConfigChange, onConfigNormalize }: Props & {
    id: "advanced"; active: Parameter | null; onActiveChange: (value: Parameter | null) => void; style: CSSProperties;
}) {
    const t = useUiText();
    const summary = profile.kind === "seedream55" ? readImageOptions(normalizeImageOptions(config.imageOptions, profile)).resolution?.toUpperCase() : profile.kind === "mai-image" ? "PNG" : qualityLabel(config.quality);
    return <Dialog.Root open={!disabled && active === "advanced"} onOpenChange={open => onActiveChange(open ? "advanced" : null)}>
        <Tooltip title={disabled ? disabledReason : undefined}><span className="cw-parameter-anchor cw-parameter-anchor-advanced"><Dialog.Trigger asChild><button type="button" className="cw-parameter-trigger cw-parameter-trigger-advanced" aria-label={t("更多设置")} aria-description={disabled ? disabledReason : undefined} style={disabled ? { pointerEvents: "none" } : undefined} disabled={disabled}><SlidersHorizontal size={18} /><span>{t("更多设置")}</span></button></Dialog.Trigger></span></Tooltip>
        <Dialog.Portal>
            <Dialog.Overlay className="cw-settings-overlay" />
            <Dialog.Content className="cw-settings-dialog" style={style} data-canvas-no-zoom
                onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
                <header className="cw-settings-dialog-header">
                    <div><Dialog.Title>{t("图像高级设置")}</Dialog.Title><Dialog.Description>{t("选择输出尺寸、格式和模型支持的额外参数。")}</Dialog.Description></div>
                    <Dialog.Close asChild><button type="button" className="cw-settings-close" aria-label={t("返回创建面板")}><X size={22} /></button></Dialog.Close>
                </header>
                <div className="cw-settings-dialog-body">
                    <div className="cw-settings-overview"><span>{t("当前输出")}</span><strong>{imageReferenceSizeIsAutomatic(profile, referenceCount) ? t("模型决定尺寸") : sizeLabel(config.size)}</strong><span>{summary}</span><span>{outputsPerTask > 1 ? t("本次生成 {count} 张", { count: outputsPerTask }) : t("每个任务 1 张")}</span></div>
                    <fieldset disabled={disabled} className="cw-advanced-fields"><ImageSettingsPanel spacious compact showTitle={false} config={config} profile={profile} referenceCount={referenceCount} uploadContextKey={uploadContextKey}
                        theme={theme} onConfigChange={onConfigChange} onConfigNormalize={onConfigNormalize} /></fieldset>
                </div>
                <footer className="cw-settings-dialog-footer"><span>{t("设置自动应用于下一次生成，不改变已有图片。")}</span><Dialog.Close asChild><button type="button" className="cw-settings-done">{t("完成设置")}</button></Dialog.Close></footer>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>;
}

export function CanvasQuickSettingsPopovers({ config, profile, theme, referenceCount, outputsPerTask, uploadContextKey, disabled, disabledReason, onConfigChange, onConfigNormalize = ignoreConfigNormalization }: Props) {
    const t = useUiText();
    const [active, setActive] = useState<Parameter | null>(null);
    const parameterRow = useRef<HTMLDivElement>(null!);
    const settings = normalizeImageModelSettings(config, profile);
    const normalizedOptions = normalizeImageOptions(config.imageOptions, profile);
    const options = readImageOptions(normalizedOptions);
    const gif = imageOutputIsGif(config.imageOptions, profile);
    const ratioProfile = gif ? { ...profile, sizes: ["auto", "512x512", "768x768"] } : profile;
    const resolution = profile.resolutions.includes(options.resolution || "") ? options.resolution! : "1k";
    const referenceQualityDisabled = profile.kind === "grok-image" && referenceCount > 0;
    const automaticReferenceSize = imageReferenceSizeIsAutomatic(profile, referenceCount);
    const exactPixels = profile.resolutions.length > 0 && /^[1-9]\d*x[1-9]\d*$/.test(settings.size);
    const qualitySummary = gif ? qualityLabel(settings.quality) : automaticReferenceSize ? profile.mai27 ? "PNG" : t("约 100 万像素") : !profile.verified ? t("默认") : profile.resolutions.length
        ? `${exactPixels ? t("像素") : resolution.toUpperCase()}${referenceQualityDisabled || profile.kind === "mai-image" || profile.kind === "seedream55" || profile.kind === "qwen-image" ? "" : ` · ${qualityLabel(settings.quality)}`}` : qualityLabel(settings.quality);
    const hasAdvanced = profile.customSize || profile.customAspect || imageOptionFields(profile).some(field => field.key !== "resolution");
    const style = { "--cw-parameter-text": theme.node.text, "--cw-parameter-muted": theme.node.muted, "--cw-parameter-border": theme.node.stroke,
        "--cw-parameter-soft": theme.toolbar.itemHover, "--cw-parameter-panel": theme.node.panel } as CSSProperties;
    useEffect(() => { setActive(null); }, [config.model, disabled]);
    useEffect(() => {
        if (!disabled && (config.imageOptions || "{}") !== normalizedOptions) onConfigNormalize("imageOptions", normalizedOptions);
    }, [config.imageOptions, disabled, normalizedOptions, onConfigNormalize]);
    const common = { active, onActiveChange: setActive, style };
    const parameterDisabledReason = disabled ? disabledReason : automaticReferenceSize ? t(automaticReferenceSizeNotice(profile)) : !profile.verified ? t("当前模型暂未提供可调整的参数。") : undefined;
    return <div ref={parameterRow} className="cw-parameter-row" data-open={active || undefined} aria-label={t("生成参数")} style={style}>
        <ParameterPopover {...common} anchor={parameterRow} id="size" label={t("宽高比")} summary={automaticReferenceSize ? t("模型决定尺寸") : sizeLabel(settings.size)} icon={<RatioOutline value={settings.size} />} disabled={disabled || !profile.verified || automaticReferenceSize} disabledReason={parameterDisabledReason}>
            <CanvasQuickRatioOptions profile={ratioProfile} value={settings.size} onChange={value => { onConfigChange("size", value); setActive(null); }}
                onAdvanced={profile.customSize || profile.customAspect ? () => setActive("advanced") : undefined} />
            {gif ? <p role="status">{t(gifSizeNotice)}</p> : null}
        </ParameterPopover>
        <ParameterPopover {...common} anchor={parameterRow} id="quality" label={profile.kind === "mai-image" || profile.kind === "seedream55" || profile.kind === "qwen-image" ? t("清晰度 / 分辨率") : !gif && profile.resolutions.length ? t("分辨率与质量") : t(profile.qualityLabel)} summary={qualitySummary} disabled={disabled || !profile.verified || automaticReferenceSize} disabledReason={parameterDisabledReason}>
            <CanvasQuickQualityOptions config={config} profile={profile} referenceCount={referenceCount} onConfigChange={onConfigChange} />
        </ParameterPopover>
        <AdvancedSettingsDialog {...common} id="advanced" config={config} profile={profile} theme={theme} referenceCount={referenceCount} outputsPerTask={outputsPerTask} uploadContextKey={uploadContextKey} onConfigChange={onConfigChange} onConfigNormalize={onConfigNormalize} disabled={disabled || !hasAdvanced} disabledReason={disabled ? disabledReason : t("当前模型没有可调整的高级设置。")} />
        {automaticReferenceSize ? <span className="sr-only" role="status">{t(automaticReferenceSizeNotice(profile))}</span> : null}
    </div>;
}
