import { expect, test } from "bun:test";
import { createCanvasCloudSync, type CanvasCloudBaseline } from "@/lib/canvas/canvas-cloud-sync";
import { CanvasRevisionConflict, type CloudCanvasDocument } from "@/services/api/canvas-documents";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { canvasProjectSummary } from "@/lib/canvas/canvas-project-summary";
import { decodeCanvasProject, encodeCanvasProject, serializeCanvasProject } from "@/lib/canvas/canvas-project-codec";
import { portableCanvasMedia } from "@/lib/canvas/canvas-portable-media";

const clone = <T>(value: T): T => structuredClone(value);
const encoded = (project: CanvasProject | null) => project === null ? null : serializeCanvasProject(project);
function project(id = "original", title = "完整画布"): CanvasProject {
    return {
        id, title, createdAt: "2026-09-17T00:00:00Z", updatedAt: "2026-09-17T00:00:00Z",
        nodes: [{ id: "image-a", type: "image", title: "原图", position: { x: -500, y: 280 }, width: 400, height: 220, metadata: { content: "/api/assets/11111111-2222-4333-8444-555555555555/content", prompt: "保留修改记录", naturalWidth: 2400, naturalHeight: 1320 } }],
        connections: [], chatSessions: [{ id: "chat", title: "历史", createdAt: "2026-09-17T00:00:00Z", updatedAt: "2026-09-17T00:00:00Z", messages: [{ id: "m1", role: "user", text: "保留完整讨论" }] }],
        activeChatId: "chat", backgroundMode: "dots", showImageInfo: true, viewport: { x: 0, y: 0, k: 1 },
    } as CanvasProject;
}
const envelope = (document: CanvasProject | null, revision = 1, id = document?.id || "original"): CloudCanvasDocument => ({ id, revision, deleted: document === null, document: clone(document), updatedAt: "2026-09-17T01:00:00Z" });

function harness(initial: CanvasProject[] = [], cloud: CloudCanvasDocument[] = [], baseline: CanvasCloudBaseline = {}) {
    const remote = new Map(cloud.map(item => [item.id, clone(item)]));
    const state = {
        local: clone(initial), persisted: clone(baseline), putCalls: [] as Array<{ id: string; revision: number; document: CanvasProject | null }>, getCalls: [] as string[], copies: [] as string[], nextId: 1,
        beforePut: undefined as undefined | ((id: string, revision: number, document: CanvasProject | null) => void),
        afterCommit: undefined as undefined | ((id: string, document: CanvasProject | null) => void),
        afterCopy: undefined as undefined | ((document: CanvasProject) => void),
        persistFailure: false,
    };
    const dependencies = {
        list: async () => clone([...remote.values()].map(({ document, ...item }) => ({ ...item, summary: document ? canvasProjectSummary(document) : null }))),
        get: async (id: string) => { state.getCalls.push(id); return clone(remote.get(id) || envelope(null, 0, id)); },
        put: async (id: string, revision: number, document: CanvasProject | null) => {
            state.putCalls.push({ id, revision, document: clone(document) });
            state.beforePut?.(id, revision, document);
            const current = remote.get(id);
            if (current ? current.revision !== revision || (current.deleted && document !== null) : revision !== 0) throw new CanvasRevisionConflict(clone(current || envelope(null, 0, id)));
            const saved = envelope(document, (current?.revision || 0) + 1, id);
            remote.set(id, saved);
            state.afterCommit?.(id, document);
            const { document: _document, ...acknowledgement } = saved;
            return clone(acknowledgement);
        },
        portable: async (input: CanvasProject) => {
            const result = clone(input);
            for (const node of result.nodes) if (node.metadata?.storageKey) { delete node.metadata.storageKey; node.metadata.content = "/api/assets/11111111-2222-4333-8444-555555555555/content"; }
            return result;
        },
        saveBaseline: async (value: CanvasCloudBaseline) => { if (state.persistFailure) throw new Error("disk unavailable"); state.persisted = clone(value); },
        newId: () => `recovery-${state.nextId++}`,
        onCopy: async (copy: CanvasProject) => {
            state.copies.push(copy.id);
            state.local = [...state.local.filter(item => item.id !== copy.id), clone(copy)];
            state.afterCopy?.(copy);
        },
    };
    const restart = () => createCanvasCloudSync(clone(state.persisted), dependencies);
    return { state, remote, dependencies, restart, engine: restart() };
}
const known = (value: CanvasProject, revision = 1): CanvasCloudBaseline => ({ [value.id]: { revision, local: encoded(value) } });

test("parallel generation authorizes only the saved task binding even while a sibling changes", async () => {
    const local = project();
    const binding = { ownerId: "employee", projectId: local.id, requestId: "branch:0", resultIndex: 0 };
    local.nodes[0]!.metadata!.imageTask = binding;
    const h = harness();
    const saved = (owner = binding.ownerId, request = binding.requestId, node = "image-a") =>
        h.engine.hasSavedImageTask(local.id, node, request, owner);
    expect(saved()).toBe(false);
    await h.engine.save([local]);
    local.nodes.push({ ...clone(local.nodes[0]!), id: "sibling" });
    expect(h.engine.synchronizedProjectIds([local])).toEqual([]);
    expect(saved()).toBe(true);
    expect(saved("other")).toBe(false);
    expect(saved(binding.ownerId, "next:0")).toBe(false);
    expect(saved(binding.ownerId, binding.requestId, "sibling")).toBe(false);
    for (const excluded of [{ pendingDelete: true }, { redirect: "copy" }, { revision: 0 }]) {
        const baseline = known(local);
        Object.assign(baseline[local.id]!, excluded);
        expect(harness([], [], baseline).engine.hasSavedImageTask(local.id, "image-a", binding.requestId, binding.ownerId)).toBe(false);
    }
});

test("fresh library uses summaries without loading or deleting unopened cloud documents", async () => {
    const documents = Array.from({ length: 60 }, (_, index) => envelope(project(`cloud-${index}`), 3));
    const h = harness([], documents);
    expect(await h.engine.hydrate([], { deferUncached: true })).toEqual([]);
    expect(h.state.getCalls).toEqual([]);
    expect(h.engine.deferredProjects()).toHaveLength(60);
    await h.engine.confirmHydrated([]);
    await h.engine.save([]);
    expect(h.state.putCalls).toEqual([]);
    expect(h.remote.size).toBe(60);
    const opened = await h.engine.load("cloud-12");
    expect(h.state.getCalls).toEqual(["cloud-12"]);
    await h.engine.confirmHydrated([opened!]);
    expect(h.engine.deferredProjects()).toHaveLength(59);
    await h.engine.save([{ ...opened!, title: "只改打开的画布" }]);
    expect(h.state.putCalls).toHaveLength(1);
    expect(h.state.putCalls[0].revision).toBe(3);
    expect([...h.remote.values()].filter(item => !item.deleted)).toHaveLength(60);
});

test("unchanged revisions do not fetch details and failed on-demand storage never creates a tombstone", async () => {
    const local = project(); const h = harness([local], [envelope(local, 5)], known(local, 5));
    expect(await h.engine.hydrate([local], { deferUncached: true })).toEqual([local]);
    expect(h.state.getCalls).toEqual([]);
    const fresh = harness([], [envelope(local, 5)]);
    await fresh.engine.hydrate([], { deferUncached: true });
    await fresh.engine.load(local.id);
    // Simulate failure before the caller can durably store the downloaded bytes.
    await fresh.engine.confirmHydrated([]);
    await fresh.engine.save([]);
    expect(fresh.state.putCalls).toEqual([]);
    expect(fresh.engine.deferredProjects()).toHaveLength(1);
    expect(fresh.remote.get(local.id)?.deleted).toBe(false);
});

test("style groups and their undo state persist through cloud save, fresh-device restore and conflict copies", async () => {
    const original = project();
    original.groups = [{ id: "style-a", title: "款式 A", nodeIds: ["image-a"], collapsed: false }];
    original.history = { past: [{ ...original, groups: [] }], future: [] };
    const remote = clone(original), local = clone(original);
    remote.groups![0].title = "另一设备名称";
    local.groups![0].collapsed = true;
    const h = harness([local], [envelope(remote, 2)], known(original));
    await h.engine.save(h.state.local);
    const restored = await createCanvasCloudSync({}, h.dependencies).hydrate([]);
    expect(restored).toHaveLength(2);
    const main = restored.find(item => item.id === original.id)!;
    const copy = restored.find(item => item.id !== original.id)!;
    expect(main.groups).toEqual([{ id: "style-a", title: "款式 A", nodeIds: ["image-a"], collapsed: true }]);
    expect(main.history).toBeUndefined();
    expect(copy.groups).toEqual([{ id: "style-a", title: "另一设备名称", nodeIds: ["image-a"], collapsed: false }]);
    for (const item of restored) expect(item.nodes).toEqual(original.nodes);
});

test("new device restores the full project while clean local media cache survives an unchanged cloud revision", async () => {
    const document = project();
    const fresh = harness([], [envelope(document), envelope(null, 3, "deleted")]);
    expect(await fresh.engine.hydrate([])).toEqual([document]);
    const cached = clone(document); cached.nodes[0]!.metadata!.content = "blob:local-cache"; cached.nodes[0]!.metadata!.storageKey = "image:cached";
    const same = harness([cached], [envelope(document)], known(cached));
    expect(await same.engine.hydrate(same.state.local)).toEqual([cached]);
    const updated = { ...document, title: "另一设备新名字" };
    same.remote.set(document.id, envelope(updated, 2));
    expect(await same.engine.hydrate(same.state.local)).toEqual([updated]);
});

test.each([false, true])("cached hydration ignores missing undo-only media without hiding current-content differences (%s)", async divergent => {
    const original = project();
    const cached = clone(original);
    if (divergent) cached.title = "本地尚未同步的编辑";
    cached.nodes[0]!.metadata = { ...cached.nodes[0]!.metadata, content: "blob:current-cache", storageKey: "image:current-cache" };
    const undo = clone(original);
    undo.nodes[0]!.metadata = { ...undo.nodes[0]!.metadata, content: "blob:expired-undo", storageKey: "image:missing-undo" };
    cached.history = { past: [undo], future: [] };
    const h = harness([cached], [envelope(original, 7)]);
    const reads: string[] = [];
    h.dependencies.portable = async input => decodeCanvasProject(await portableCanvasMedia(encodeCanvasProject(input), async media => {
        reads.push(media.storageKey || media.url);
        if (media.storageKey === "image:missing-undo") throw new Error("撤销历史媒体已不在本机缓存");
        return original.nodes[0]!.metadata!.content as string;
    }));

    const restored = await h.engine.hydrate(h.state.local, { deferUncached: true });
    expect(restored).toEqual([cached]);
    expect(reads).toEqual(["image:current-cache"]);
    expect(restored[0]!.history).toEqual(cached.history);
    await h.engine.confirmHydrated(restored);
    expect(h.engine.synchronizedProjectIds(restored)).toEqual(divergent ? [] : [cached.id]);
    await h.engine.save(restored);
    if (divergent) {
        expect(h.remote.get(cached.id)!.document!.title).toBe(cached.title);
        const copy = [...h.remote.values()].find(item => item.id !== cached.id)!;
        expect(copy.document!.title).toContain(original.title);
        expect(copy.document!.nodes).toEqual(original.nodes);
    } else expect(h.state.putCalls).toEqual([]);
    expect(reads).not.toContain("image:missing-undo");
});

test("live hydration only adds unseen remote documents and never changes an already open local editor", async () => {
    const original = project();
    const other = project("another", "另一个画布");
    const h = harness([original], [envelope({ ...original, title: "远端编辑" }, 2), envelope(other)], known(original));
    const projects = await h.engine.hydrate(h.state.local, { live: true });
    expect(projects.find(item => item.id === original.id)).toEqual(original);
    expect(projects.find(item => item.id === other.id)).toEqual(other);
});

test("offline dirty edits survive hydration and a failed request until a successful retry", async () => {
    const original = project(); const edited = { ...original, title: "离线修改" };
    const h = harness([edited], [envelope(original)], known(original));
    expect(await h.engine.hydrate(h.state.local)).toEqual([edited]);
    h.state.beforePut = () => { throw new Error("offline"); };
    await expect(h.engine.save(h.state.local)).rejects.toThrow("offline");
    expect(h.state.persisted.original).toEqual(known(original).original);
    h.state.beforePut = undefined;
    await h.engine.save(h.state.local);
    expect(h.remote.get(original.id)?.document).toEqual(edited);
    expect(h.state.persisted.original.local).toBe(encoded(edited));
});

test("lost primary PUT response remains idempotent after process restart", async () => {
    const original = project(); const edited = { ...original, title: "新版本" };
    const h = harness([edited], [envelope(original)], known(original));
    h.state.afterCommit = () => { throw new Error("response lost"); };
    await expect(h.engine.save(h.state.local)).rejects.toThrow("response lost");
    h.state.afterCommit = undefined;
    const restarted = h.restart();
    h.state.local = await restarted.hydrate(h.state.local);
    await restarted.save(h.state.local);
    expect(h.remote.size).toBe(1);
    expect(h.remote.get("original")?.revision).toBe(2);
    expect(h.remote.get("original")?.document).toEqual(edited);
});

test("lost backup response reuses one durable copy across restart before overwriting a competing remote version", async () => {
    const original = project(); const local = { ...original, title: "本地编辑" }; const competing = { ...original, title: "远端编辑" };
    const h = harness([local], [envelope(competing, 2)], known(original));
    h.state.afterCommit = id => { if (id !== "original") throw new Error("backup response lost"); };
    await expect(h.engine.save(h.state.local)).rejects.toThrow("backup response lost");
    expect(h.remote.get("original")?.document).toEqual(competing);
    h.state.afterCommit = undefined;
    await h.restart().save(h.state.local);
    const copies = [...h.remote.values()].filter(item => item.id !== "original");
    expect(copies).toHaveLength(1);
    expect(copies[0]!.document?.nodes).toEqual(competing.nodes);
    expect(copies[0]!.document?.title).toContain(competing.title);
    expect(h.remote.get("original")?.document).toEqual(local);
});

test("failed main write after a completed backup does not create repeated backup copies", async () => {
    const original = project(); const local = { ...original, title: "本地编辑" }; const competing = { ...original, title: "远端编辑" };
    const h = harness([local], [envelope(competing, 2)], known(original));
    h.state.beforePut = (id, revision) => { if (id === "original" && revision === 2) throw new Error("main unavailable"); };
    await expect(h.engine.save(h.state.local)).rejects.toThrow("main unavailable");
    h.state.beforePut = undefined;
    await h.restart().save(h.state.local);
    expect([...h.remote.values()].filter(item => item.id !== "original")).toHaveLength(1);
    expect(h.remote.get("original")?.document).toEqual(local);
});

test("redirected edits are not reverted by the clean stale copy also present in the same save batch", async () => {
    const original = project(); const local = { ...original, title: "删除后仍打开的编辑器" };
    const h = harness([local], [envelope(null, 2)], known(original));
    await h.engine.save(h.state.local);
    const copy = h.state.local.find(item => item.id !== "original")!;
    const latest = { ...local, title: "继续编辑的新版本" };
    h.state.local = [latest, copy];
    await h.engine.save(h.state.local);
    expect(h.remote.get(copy.id)?.document?.title).toContain(latest.title);
    expect(h.remote.get(copy.id)?.revision).toBe(2);
    expect(h.remote.get("original")?.deleted).toBe(true);
});

test("recovery redirection survives restart and handles a new conflict at the recovery target", async () => {
    const original = project(); const local = { ...original, title: "恢复内容" };
    const h = harness([local], [envelope(null, 2)], known(original));
    await h.engine.save(h.state.local);
    const copy = h.state.local.find(item => item.id !== "original")!;
    const competing = { ...copy, title: "恢复副本的远端修改" };
    h.remote.set(copy.id, envelope(competing, 2));
    const latest = { ...local, title: "原编辑器离线新修改" };
    h.state.local = [latest, copy];
    await h.restart().save(h.state.local);
    expect(h.remote.get(copy.id)?.document?.title).toContain(latest.title);
    expect([...h.remote.values()].filter(item => item.document?.title.includes(competing.title))).toHaveLength(1);
    expect(h.remote.get("original")?.deleted).toBe(true);
});

test("a local delete first preserves a competing remote edit and then writes a tombstone", async () => {
    const original = project(); const competing = { ...original, title: "远端删除前修改" };
    const h = harness([], [envelope(competing, 2)], known(original));
    await h.engine.save([], [original.id]);
    expect(h.remote.get("original")?.deleted).toBe(true);
    expect([...h.remote.values()].find(item => item.id !== "original")?.document?.title).toContain(competing.title);
});

test("reopening a clean cached browser follows newer account revisions but keeps unsynchronized edits", async () => {
    const original = project();
    const newer = { ...original, title: "另一浏览器的新版本" };
    const h = harness([original], [envelope(newer, 2)], known(original));
    const edited = { ...original, title: "本机离线编辑" };
    expect(await h.engine.refreshCached(edited)).toEqual(edited);
    const refreshed = await h.engine.refreshCached(original);
    expect(refreshed.title).toBe(newer.title);
    expect(h.state.persisted[original.id].revision).toBe(1);
    await h.engine.confirmHydrated([refreshed]);
    expect(h.state.persisted[original.id].revision).toBe(2);
    expect(h.state.putCalls).toEqual([]);
});

test("an empty browser cache with an intact baseline restores the account canvas and never sends a delete", async () => {
    const saved = project();
    const h = harness([], [envelope(saved)], known(saved));
    await h.engine.save([]);
    expect(h.remote.get(saved.id)?.document).toEqual(saved);
    await h.engine.hydrate([], { deferUncached: true });
    expect(h.engine.deferredProjects().map(item => item.id)).toEqual([saved.id]);
    expect(await h.engine.load(saved.id)).toEqual(saved);
});

test("a partial save cannot replay another canvas deletion and restoring its content cancels the pending delete", async () => {
    const original = project();
    const h = harness([], [envelope(original)], known(original));
    h.state.beforePut = () => { throw new Error("disconnected"); };
    await expect(h.engine.save([], [original.id])).rejects.toThrow("disconnected");
    h.state.beforePut = undefined;
    const sync = h.restart();
    const another = project("another");
    await sync.save([another], [another.id]);
    expect(h.remote.get(original.id)?.document).toEqual(original);
    await sync.save([original], [original.id]);
    expect(sync.pendingDeleteIds()).toEqual([]);
    await h.restart().save([]);
    expect(h.remote.get(original.id)?.document).toEqual(original);
});

test("onCopy mutations cannot corrupt the durable backup or expand the in-flight input traversal", async () => {
    const original = project(); const local = { ...original, title: "本地编辑" }; const competing = { ...original, title: "远端编辑" };
    const h = harness([local], [envelope(competing, 2)], known(original));
    const input = h.state.local;
    h.state.afterCopy = copy => { copy.nodes[0]!.metadata!.prompt = "callback mutated"; input.push(project("injected")); };
    await h.engine.save(input);
    const cloudCopy = [...h.remote.values()].find(item => item.id !== "original")!;
    expect(h.state.persisted[cloudCopy.id].local).toBe(encoded(cloudCopy.document));
    expect(h.remote.has("injected")).toBe(false);
});

test("reloading after recovery removes the deleted original and retains only its recovery copy", async () => {
    const original = project(); const local = { ...original, title: "恢复内容" };
    const h = harness([local], [envelope(null, 2)], known(original));
    await h.engine.save(h.state.local);
    const restored = await h.restart().hydrate(h.state.local);
    expect(restored.map(item => item.id)).toEqual(["recovery-1"]);
    expect(restored[0]?.title).toContain(local.title);
});

test("independent edits to both an original editor and its recovery copy survive the whole save batch and its next retry", async () => {
    const original = project(); const local = { ...original, title: "恢复内容" };
    const h = harness([local], [envelope(null, 2)], known(original));
    await h.engine.save(h.state.local);
    const copy = h.state.local.find(item => item.id !== "original")!;
    const sourceEdit = { ...local, title: "原编辑器本轮修改" };
    const copyEdit = { ...copy, title: "副本本轮独立修改" };
    h.state.local = [sourceEdit, copyEdit];
    await h.engine.save(h.state.local);
    expect(h.state.local.find(item => item.id === copy.id)).toEqual(copyEdit);
    expect(h.remote.get(copy.id)?.document).toEqual(copyEdit);
    await h.engine.save(h.state.local);
    expect(h.remote.get(copy.id)?.document).toEqual(copyEdit);
    expect([...h.remote.values()].some(item => item.document?.title.includes(sourceEdit.title))).toBe(true);
});

test("deleting a recovery copy during an original edit does not recreate the deleted copy locally", async () => {
    const original = project(); const h = harness([{ ...original, title: "恢复内容" }], [envelope(null, 2)], known(original));
    await h.engine.save(h.state.local);
    const copy = h.state.local.find(item => item.id !== "original")!;
    h.state.local = [{ ...h.state.local[0]!, title: "原编辑器再次修改" }];
    await h.engine.save(h.state.local, ["original", copy.id]);
    expect(h.remote.get(copy.id)?.deleted).toBe(true);
    expect(h.state.local.some(item => item.id === copy.id)).toBe(false);
    const cloudCount = h.remote.size;
    await h.engine.save(h.state.local);
    expect(h.remote.size).toBe(cloudCount);
});

test("a recovery target deleted elsewhere redirects again without mismatched local and cloud snapshots", async () => {
    const original = project(); const h = harness([{ ...original, title: "恢复内容" }], [envelope(null, 2)], known(original));
    await h.engine.save(h.state.local);
    const firstCopy = h.state.local.find(item => item.id !== "original")!;
    h.remote.set(firstCopy.id, envelope(null, 2, firstCopy.id));
    h.state.local[0] = { ...h.state.local[0]!, title: "恢复目标删除后继续修改" };
    await h.engine.save(h.state.local);
    const newCopy = h.state.local.find(item => item.id !== "original" && item.id !== firstCopy.id)!;
    expect(h.remote.get(newCopy.id)?.document).toEqual(newCopy);
    const revision = h.remote.get(newCopy.id)!.revision;
    await h.engine.save(h.state.local);
    expect(h.remote.get(newCopy.id)!.revision).toBe(revision);
});

test("reordered PostgreSQL JSON keys do not turn a lost success response into a duplicate backup", async () => {
    const original = project(); const edited = { ...original, title: "新版本" };
    const h = harness([edited], [envelope(original)], known(original));
    h.state.afterCommit = id => {
        const saved = h.remote.get(id)!;
        saved.document = JSON.parse(JSON.stringify(saved.document, (_key, value) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value));
        throw new Error("response lost");
    };
    await expect(h.engine.save(h.state.local)).rejects.toThrow("response lost");
    h.state.afterCommit = undefined;
    await h.restart().save(h.state.local);
    expect(h.remote.size).toBe(1);
    expect(h.remote.get("original")?.revision).toBe(2);
});

test("failed baseline persistence never causes a committed write to be duplicated after restart", async () => {
    const original = project(); const edited = { ...original, title: "新版本" };
    const h = harness([edited], [envelope(original)], known(original));
    h.state.persistFailure = true;
    await expect(h.engine.save(h.state.local)).rejects.toThrow("disk unavailable");
    h.state.persistFailure = false;
    await h.restart().save(h.state.local);
    expect(h.remote.size).toBe(1);
    expect(h.remote.get("original")?.revision).toBe(2);
    expect(h.state.persisted.original.local).toBe(encoded(edited));
});

test("conflict backup works on an insecure LAN origin without WebCrypto", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
    try {
        const original = project(); const local = { ...original, title: "本地修改" }; const competing = { ...original, title: "远端修改" };
        const h = harness([local], [envelope(competing, 2)], known(original));
        await h.engine.save(h.state.local);
        expect(h.remote.get("original")?.document).toEqual(local);
        expect(h.remote.size).toBe(2);
    } finally {
        if (descriptor) Object.defineProperty(globalThis, "crypto", descriptor);
        else Reflect.deleteProperty(globalThis, "crypto");
    }
});

test("a failed local commit after hydration cannot silently overwrite the newer cloud version", async () => {
    const original = project(); const remote = { ...original, title: "不可丢失的云端新版本" };
    const h = harness([original], [envelope(remote, 2)], known(original));
    const restored = await h.engine.hydrate(h.state.local);
    expect(restored).toEqual([remote]);
    // Caller could not commit restored to IndexedDB; its next read still returns old local data.
    await h.engine.save(h.state.local);
    expect(h.remote.get("original")?.document).toEqual(remote);
    expect(h.remote.get("original")?.revision).toBe(2);
});

test("failed persistence of a newly fetched project is not mistaken for an intentional cloud deletion", async () => {
    const remote = project();
    const h = harness([], [envelope(remote, 2)]);
    expect(await h.engine.hydrate([])).toEqual([remote]);
    await h.engine.save([]);
    expect(h.remote.get("original")?.document).toEqual(remote);
    expect(h.remote.get("original")?.deleted).toBe(false);
    await h.engine.save([remote]);
    expect(h.state.persisted.original).toEqual({ revision: 2, local: encoded(remote) });
    expect(h.state.putCalls).toHaveLength(0);
});

test("confirming durable hydration before immediate editing avoids a false initial revision conflict", async () => {
    const remote = project();
    const h = harness([], [envelope(remote, 7)]);
    h.state.local = await h.engine.hydrate([]);
    await h.engine.confirmHydrated(h.state.local);
    expect(h.state.putCalls).toHaveLength(0);
    expect(h.state.persisted.original).toEqual({ revision: 7, local: encoded(remote) });
    const edited = { ...remote, updatedAt: "2026-09-17T02:00:00Z", title: "打开后立即编辑" };
    h.state.local = [edited];
    await h.engine.save(h.state.local);
    expect(h.state.putCalls).toEqual([{ id: "original", revision: 7, document: edited }]);
    expect(h.remote.size).toBe(1);
    expect(h.remote.get("original")?.revision).toBe(8);
    expect(h.remote.get("original")?.document).toEqual(edited);
});

test("hydration confirmation neither advances unmatched local data nor uploads existing dirty edits", async () => {
    const original = project(); const remote = { ...original, title: "云端新版本" };
    const dirty = project("dirty", "离线未上传");
    const h = harness([original, dirty], [envelope(remote, 2)], known(original));
    await h.engine.hydrate(h.state.local);
    await h.engine.confirmHydrated(h.state.local);
    expect(h.state.persisted.original).toEqual(known(original).original);
    expect(h.state.persisted.dirty).toBeUndefined();
    expect(h.state.putCalls).toHaveLength(0);
});

test("one rejected project cannot block independent canvases and partial saves cannot delete unrelated documents", async () => {
    const first = project("first"), second = project("second"), untouched = project("untouched");
    const h = harness([first, second, untouched], [], {});
    h.state.beforePut = id => { if (id === first.id) throw new Error("fixture oversize"); };
    await expect(h.engine.save([first, second], [first.id, second.id])).rejects.toThrow("fixture oversize");
    expect(h.remote.get(second.id)?.document?.title).toBe(second.title);
    expect(h.state.putCalls.map(call => call.id)).toEqual(["first", "second"]);
    expect(h.state.putCalls.every(call => call.document !== null)).toBe(true);
});

test("view/selection/history-only changes do not upload and cloud payload omits undo cache", async () => {
    const original = project();
    const h = harness([original], [envelope(original)], known(original));
    const current = { ...original, viewport: { x: 800, y: -900, k: 0.2 }, selectedNodeIds: ["image-a"], history: { past: [{ ...original }], future: [] } };
    await h.engine.save([current]);
    expect(h.state.putCalls).toHaveLength(0);
    await h.engine.save([{ ...current, title: "真正编辑" }]);
    expect(h.state.putCalls).toHaveLength(1);
    expect(h.state.putCalls[0].document?.history).toBeUndefined();
    expect(h.state.putCalls[0].document?.selectedNodeIds).toBeUndefined();
    expect(h.state.putCalls[0].document?.viewport).toEqual({ x: 0, y: 0, k: 1 });
    expect(current.history.past).toHaveLength(1);
});

test("selective cloud saves skip other graphs and the local undo stack", async () => {
    const h = harness();
    const active = project("active");
    active.history = { get past(): never { throw new Error("undo history accessed during cloud save"); }, future: [] };
    const unrelated = project("unrelated");
    Object.defineProperty(unrelated, "nodes", { get: () => { throw new Error("unrelated graph accessed"); }, enumerable: true });
    await h.engine.save([active, unrelated], ["active"]);
    expect(h.state.putCalls.map(call => call.id)).toEqual(["active"]);
    expect(h.state.putCalls[0].document?.history).toBeUndefined();
});
