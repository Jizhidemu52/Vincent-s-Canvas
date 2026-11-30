import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { encodeCanvasProject, type EncodedCanvasProject } from "./canvas-project-codec";

let serializer: Worker | undefined;
let sequence = 0;
const requests = new Map<number, { resolve: (value: string[]) => void; reject: (error: Error) => void }>();

async function stringifyDocuments(documents: EncodedCanvasProject[]): Promise<string[]> {
    if (typeof Worker !== "undefined") {
        try {
            if (!serializer) {
                const worker = new Worker(new URL("./canvas-storage-serializer.worker.ts", import.meta.url), { type: "module" });
                serializer = worker;
                worker.onmessage = ({ data }: MessageEvent<{ id: number; documents: string[] }>) => {
                    requests.get(data.id)?.resolve(data.documents);
                    requests.delete(data.id);
                };
                worker.onmessageerror = worker.onerror = () => {
                    worker.terminate();
                    serializer = undefined;
                    for (const request of requests.values()) request.reject(new Error("画布后台序列化失败"));
                    requests.clear();
                };
            }
            const id = ++sequence;
            try {
                return await new Promise<string[]>((resolve, reject) => {
                    requests.set(id, { resolve, reject });
                    serializer!.postMessage({ id, documents });
                });
            } finally {
                requests.delete(id);
            }
        } catch {
            // Serialization has no storage side effects. Browsers blocking workers can still save.
        }
    }
    return documents.map(document => JSON.stringify(document));
}

export async function serializeCanvasStorageBatch(projects: CanvasProject[]) {
    if (!projects.length) return new Map<CanvasProject, string>();
    const documents = await stringifyDocuments(projects.map(encodeCanvasProject));
    return new Map(projects.map((project, index) => [project, documents[index]]));
}
