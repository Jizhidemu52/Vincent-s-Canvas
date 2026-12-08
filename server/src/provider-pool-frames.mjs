import { once } from "node:events";

export async function* frames(stream) {
    let header = Buffer.alloc(4),
        payload,
        offset = 0;
    for await (const chunk of stream) {
        let start = 0;
        while (start < chunk.length) {
            const target = payload || header;
            const length = Math.min(chunk.length - start, target.length - offset);
            chunk.copy(target, offset, start, start + length);
            start += length;
            offset += length;
            if (offset !== target.length) continue;
            offset = 0;
            if (!payload) {
                const size = header.readUInt32BE();
                if (!size || size > 92 * 1024 * 1024) throw Error("Invalid provider frame length");
                payload = Buffer.allocUnsafe(size);
            } else {
                const message = JSON.parse(payload.toString("utf8"));
                payload = undefined;
                yield message;
            }
        }
    }
    if (payload || offset) throw Error("Incomplete provider frame");
}

export function writer(stream) {
    let pending = Promise.resolve();
    return (message) => {
        const send = async () => {
            const data = Buffer.from(JSON.stringify(message));
            const header = Buffer.alloc(4);
            header.writeUInt32BE(data.length);
            stream.write(header);
            if (!stream.write(data)) await once(stream, "drain");
        };
        pending = pending.then(send);
        return pending;
    };
}
