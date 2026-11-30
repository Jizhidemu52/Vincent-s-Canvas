import { flushCanvasPersistence, useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { createWorkspaceStorage } from "@/lib/workspace-storage";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { TryoutSubmissionInput } from "../../../../shared/tryout-submission";

const storage = createWorkspaceStorage("tryout_batch_journal");
type Entry = { owner: string; projectId: string; placeholders: CanvasNodeData[] };

export async function stageTryoutBatch(owner: string, items: TryoutSubmissionInput[], nodes: CanvasNodeData[]) {
    const projectId = items[0].canvasId;
    const byId = new Map(nodes.map(node=>[node.id,node]));
    const placeholders = items.map(item => {
        const node = byId.get(item.nodeId), binding = node?.metadata?.imageTask;
        if (!node || !binding || binding.projectId !== projectId || item.canvasId !== projectId ||
            binding.ownerId !== owner || binding.requestId !== "tryout:"+owner+":"+item.requestId) throw new Error("试款占位已变化，本组尚未提交");
        return node;
    });
    if (useUserStore.getState().user?.id !== owner) throw new Error("账号已切换");
    const key = JSON.stringify([owner,projectId,items[0].requestId]);
    await storage.setItem<Entry>(key, { owner, projectId, placeholders });
    return { projectId, clear: () => storage.removeItem(key) };
}

export async function readTryoutBatches(projectId: string) {
    const owner = useUserStore.getState().user?.id, keys: string[] = [], placeholders: CanvasNodeData[] = [];
    if (owner && storage.isCurrent()) await storage.iterate<Entry,void>((entry,key) => {
        if (entry.owner !== owner || entry.projectId !== projectId) return;
        keys.push(key);
        for (const node of entry.placeholders) {
            const binding = node.metadata?.imageTask;
            if (binding?.ownerId === owner && binding.projectId === projectId) placeholders.push(node);
        }
    });
    return { placeholders, clear: () => Promise.all(keys.map(key => storage.removeItem(key))) };
}

export async function restoreTryoutBatch(project: CanvasProject, waitForWriteAccess: () => Promise<boolean>, current: () => boolean) {
    const journal = await readTryoutBatches(project.id);
    if (!journal.placeholders.length || !current() || !await waitForWriteAccess() || !current()) return project;
    const ids = new Set(project.nodes.map(node => node.id));
    const pending = journal.placeholders.filter(node => !ids.has(node.id));
    const restored = pending.length ? { ...project, nodes: [...project.nodes, ...pending] } : project;
    if (pending.length) useCanvasStore.getState().updateProject(project.id, { nodes: restored.nodes });
    await flushCanvasPersistence();
    if (current()) await journal.clear();
    return restored;
}
