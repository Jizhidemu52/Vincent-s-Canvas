import { expect, test } from "bun:test";
import { i18nHarness } from "./helpers/i18n-harness";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import React, { type ReactElement } from "react";
import ts from "typescript";
import { completedPromptCompilation, PromptCompilationUncertainError } from "../src/services/api/prompt-compilations";

const requireModule = createRequire(new URL("../src/components/prompt-optimize-button.tsx", import.meta.url));
const code = ts.transpileModule(readFileSync(new URL("../src/components/prompt-optimize-button.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const compilation = { id: "compilation-id", requestId: "compile-request", status: "success", prompt: "Final optimized prompt", optimized: true, summaryZh: "已优化" };

function harness(compile: (...args: any[]) => Promise<unknown>, query: (id: string, signal?: AbortSignal) => Promise<unknown> = async () => compilation) {
    const state: any[] = [];
    const applied: unknown[] = [], notices: string[] = [];
    const errors: string[] = [];
    const subscribers = new Set<(state: any, previous: any) => void>();
    const cleanups: Array<() => void> = [];
    let cursor = 0, ownerId = "employee-a";
    let rendered: ReactElement<any>;
    const userStore = Object.assign((select: (state: any) => unknown) => select({ user: { id: ownerId } }), {
        getState: () => ({ user: { id: ownerId } }),
        subscribe: (listener: (state: any, previous: any) => void) => { subscribers.add(listener); return () => subscribers.delete(listener); },
    });
    const dependencies: Record<string, unknown> = {
        "@/lib/i18n": i18nHarness,
        react: { ...React,
            useRef: (initial: unknown) => { const index = cursor++; return state[index] ||= { current: initial }; },
            useState: (initial: unknown) => { const index = cursor++; if (!(index in state)) state[index] = initial; return [state[index], (value: unknown) => { state[index] = value; }]; },
            useEffect: (callback: () => void | (() => void)) => { const index = cursor++; if (!(index in state)) { state[index] = true; const cleanup = callback(); if (cleanup) cleanups.push(cleanup); } },
        },
        antd: { App: { useApp: () => ({ message: { success: (text: string) => notices.push(text), warning: (text: string) => notices.push(text), error: (text: string) => { errors.push(text); notices.push(text); } } }) }, Button: () => null, Modal: () => null, Tooltip: () => null },

        "@/services/api/prompt-compilations": {
            createPromptCompilation: compile, PromptCompilationUncertainError,
            observePromptCompilation: async (id: string, options: { signal?: AbortSignal }) => completedPromptCompilation(await query(id, options.signal).catch(error => { throw new PromptCompilationUncertainError(id, undefined, error); }), id),
        },
        "@/lib/client-id": { createClientId: () => "compile-request" },
        "@/stores/use-user-store": { useUserStore: userStore },
    };
    const module = { exports: {} as { PromptOptimizeButton: (props: any) => ReactElement<any> } };
    new Function("require", "module", "exports", code)((name: string) => dependencies[name] || requireModule(name), module, module.exports);
    return {
        render: (prompt = "Change blue", references: any[] = [], scopeKey = "", overrides: Record<string, unknown> = {}) => {
            cursor = 0;
            rendered = module.exports.PromptOptimizeButton({ config: { model: "image-model" }, operationType: "image_generation", prompt, references, scopeKey, onApply: (...args: unknown[]) => applied.push(args), ...overrides });
            return rendered;
        },
        applied, notices, errors,
        changeOwner: (next = "employee-b") => { const previous = ownerId; ownerId = next; subscribers.forEach(listener => listener({ user: { id: next } }, { user: { id: previous } })); },
        unmount: () => { cleanups.forEach(cleanup => cleanup()); },
    };
}

test("one click sends only the entered text and writes the LLM response to the editor", async () => {
    const calls: unknown[] = [];
    const view = harness(async body => { calls.push(body); return compilation; });
    const button = view.render("两个帽子，360°", [{ id: "private-image" }]);
    expect(calls).toHaveLength(0);
    button.props.onClick();
    button.props.onClick();
    await tick();
    expect(calls).toEqual([{ text: "两个帽子，360°", requestId: "compile-request" }]);
    expect(view.applied).toEqual([[compilation.prompt]]);
    expect(view.notices).toEqual(["润色完成，已更新输入框。"]);
});

test("an unchanged rewrite visibly confirms completion", async () => {
    const view = harness(async () => compilation);
    view.render(compilation.prompt).props.onClick();
    await tick();
    expect(view.notices).toEqual(["润色完成，返回文字与原文相同。"]);
});

test.each(["edit", "scope", "owner", "unmount"])("late replies respect %s changes", async change => {
    let resolve!: (value: unknown) => void;
    const view = harness(() => new Promise(done => { resolve = done; }));
    view.render().props.onClick();
    if (change === "edit") view.render("新要求");
    if (change === "scope") view.render("Change blue", [], "another node");
    if (change === "owner") view.changeOwner();
    if (change === "unmount") view.unmount();
    resolve(compilation);
    await tick();
    expect(view.applied).toEqual([]);
});

test("a lost response queries the same request without a second submission", async () => {
    let calls = 0;
    const view = harness(async () => { calls++; throw new PromptCompilationUncertainError("compile-request"); });
    view.render().props.onClick();
    await tick();
    view.render().props.onClick();
    await tick();
    expect(calls).toBe(1);
    expect(view.applied).toEqual([[compilation.prompt]]);
});

test("provider failure preserves the editor", async () => {
    const view = harness(async () => { throw new Error("unavailable"); });
    view.render().props.onClick();
    await tick();
    expect(view.applied).toEqual([]);
    expect(view.notices).toContain("暂未收到润色结果，已保留原文。");
});
