import type { EncodedCanvasProject } from "./canvas-project-codec";

self.onmessage = ({ data }: MessageEvent<{ id: number; documents: EncodedCanvasProject[] }>) => {
    self.postMessage({ id: data.id, documents: data.documents.map(document => JSON.stringify(document)) });
};
