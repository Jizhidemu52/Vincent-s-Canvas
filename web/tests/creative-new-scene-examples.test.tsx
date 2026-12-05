import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { creativeCatalogPresets, creativePresets } from "@/lib/creative-presets";
import { designExampleForScene, designExamplesForScene } from "@/lib/design-examples";
import { DesignExampleArticle } from "@/components/design-examples";
import { i18nHarness } from "./helpers/i18n-harness";

function renderCreativeHome() {
    const sourcePath = new URL("../src/pages/creative/index.tsx", import.meta.url);
    const requireModule = createRequire(sourcePath);
    const compiled = ts.transpileModule(readFileSync(sourcePath, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const dependencies: Record<string, unknown> = {
        "@/lib/i18n": i18nHarness,
        "react-router-dom": { Link: ({ to, children, ...props }: { to: string; children: React.ReactNode }) => <a href={to} {...props}>{children}</a> },
        "@/stores/use-module-store": { isModuleAvailable: () => true, useModuleStore: (select: (state: { flags: object }) => unknown) => select({ flags: {} }) },
        "@/stores/use-business-config-store": { useBusinessConfigStore: (select: (state: { tools: unknown[] }) => unknown) => select({ tools: [] }) },
        "@/hooks/use-navigation-preferences": { useNavigationPreferences: () => ({ pinned: [], togglePin() { throw new Error("Rendering must not pin anything"); } }) },
    };
    const module = { exports: {} as { default: () => ReactElement } };
    new Function("require", "module", "exports", compiled)((name: string) => name.endsWith(".css") ? {} : dependencies[name] || requireModule(name), module, module.exports);
    return renderToStaticMarkup(React.createElement(module.exports.default));
}

describe("new creative scene covers and operation examples", () => {
    test("each creative entry displays the real output of its own example", () => {
        const html = renderCreativeHome();
        expect(creativeCatalogPresets).toHaveLength(8);
        for (const preset of creativeCatalogPresets) {
            const example = designExampleForScene(preset.id)!;
            const result = example.media.at(-1)!;
            expect(html).toContain(result.src);
            expect(result.src).toBe(`/design-examples/real/creative-${preset.id}.webp`);
            const input = example.media.find(item => item.label.startsWith("输入"));
            if (input) expect(html).toContain(input.src);
        }
        expect(html).not.toContain(".preview.webp");
    });

    test.each(["virtual-try-on", "sketch-to-photo"])("%s has two verified input and output examples with real assets and exact action labels", sceneId => {
        const examples = designExamplesForScene(sceneId);
        expect(examples).toHaveLength(2);
        expect(examples[0]).toBe(designExampleForScene(sceneId));
        const action = sceneId === "virtual-try-on" ? "生成试穿效果" : "生成实拍效果";
        for (const example of examples) {
            expect(example.steps.map(step => step.title)).toEqual(["输入", "操作", "结果"]);
            expect(example.steps[1]!.detail).toContain(action);
            expect(example.media.filter(media => media.label.startsWith("结果"))).toHaveLength(1);
            expect(example.media.at(-1)?.src).toBe(`/design-examples/real/${example.id}.webp`);
            expect(example.prompt).toBeTruthy();
            expect(example.prompt).not.toMatch(/保留绞花|保持绞花|保留六列绞花/);
            for (const media of example.media) {
                expect(media.label).toMatch(/输入|结果/);
                expect(existsSync(resolve(import.meta.dirname, "../public", media.src.slice(1)))).toBe(true);
            }
            const html = renderToStaticMarkup(<DesignExampleArticle example={example} />);
            expect(html).toContain("复制示例要求");
            expect(html).toContain(action);
        }
    });

    test("other scenes still contain only their existing practice record", () => {
        for (const preset of creativePresets.filter(preset => !["virtual-try-on", "sketch-to-photo"].includes(preset.id))) {
            expect(designExamplesForScene(preset.id)).toEqual([designExampleForScene(preset.id)!]);
        }
        expect(designExamplesForScene("unknown")).toEqual([]);
    });
});
