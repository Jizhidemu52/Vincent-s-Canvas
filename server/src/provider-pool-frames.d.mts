import type { Readable, Writable } from "node:stream";
export function frames(stream: Readable): AsyncGenerator<Record<string, any>>;
export function writer(stream: Writable): (message: object) => Promise<void>;
