import { useEffect, useRef, useState } from "react";
import { App, Button } from "antd";
import { Sparkles } from "lucide-react";
import { createClientId } from "@/lib/client-id";
import { uiText, useUiLocale } from "@/lib/i18n";
import { createPromptCompilation, observePromptCompilation, PromptCompilationUncertainError } from "@/services/api/prompt-compilations";
import { useUserStore } from "@/stores/use-user-store";

export function PromptOptimizeButton({ prompt, scopeKey, disabled, onApply, onBusyChange }: {
    prompt: string; scopeKey: string; disabled?: boolean; onApply: (text: string) => void; onBusyChange?: (busy: boolean) => void;
}) {
    useUiLocale();
    const { message } = App.useApp();
    const owner = useUserStore(state => state.user?.id);
    const [busy, setBusy] = useState(false);
    const [pending, setPending] = useState<{ id: string; revision: number }>();
    const active = useRef<AbortController | null>(null);
    const context = useRef({ prompt, scopeKey, owner, revision: 0 });
    if (prompt !== context.current.prompt || scopeKey !== context.current.scopeKey || owner !== context.current.owner)
        context.current = { prompt, scopeKey, owner, revision: context.current.revision + 1 };
    const busyChange = useRef(onBusyChange);
    busyChange.current = onBusyChange;
    useEffect(() => {
        const unsubscribe = useUserStore.subscribe((next, previous) => {
            if (next.user?.id !== previous.user?.id && active.current) {
                active.current.abort();
                setPending(undefined);
                setBusy(false);
                busyChange.current?.(false);
            }
        });
        return () => { unsubscribe(); if (active.current) { active.current.abort(); busyChange.current?.(false); } };
    }, []);
    const run = async () => {
        if (disabled || active.current || !owner || !prompt.trim()) return;
        const revision = context.current.revision;
        const resume = pending?.revision === revision;
        const id = resume ? pending.id : createClientId();
        const controller = new AbortController();
        active.current = controller;
        setBusy(true);
        busyChange.current?.(true);
        try {
            const result = resume ? await observePromptCompilation(id, { signal: controller.signal })
                : await createPromptCompilation({ requestId: id, text: prompt }, controller.signal);
            if (!controller.signal.aborted && context.current.revision === revision && owner === useUserStore.getState().user?.id) {
                onApply(result.prompt);
                setPending(undefined);
                message.success(uiText(result.prompt.trim() === prompt.trim() ? "润色完成，返回文字与原文相同。" : "润色完成，已更新输入框。"));
            }
        } catch (error) {
            if (!controller.signal.aborted && context.current.revision === revision) {
                if (error instanceof PromptCompilationUncertainError) setPending({ id, revision });
                else setPending(undefined);
                message.warning(uiText("暂未收到润色结果，已保留原文。"));
            }
        } finally {
            active.current = null;
            if (!controller.signal.aborted) { setBusy(false); busyChange.current?.(false); }
        }
    };
    return <Button size="small" type="text" icon={<Sparkles size={14} />} loading={busy} disabled={disabled || !owner || !prompt.trim()} onClick={() => void run()}>
        {uiText(busy ? "正在优化提示词…" : pending?.revision === context.current.revision ? "查询润色结果" : "一键优化提示词")}
    </Button>;
}
