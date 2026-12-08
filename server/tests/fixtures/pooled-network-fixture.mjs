import https from "node:https";
import net from "node:net";
import { dirname, join } from "node:path";
import { writeFileSync, readFileSync } from "node:fs";
const [cert, key, drops] = process.argv.slice(2);
let conns = 0,
    posts = 0;
const app = https.createServer({ cert: readFileSync(cert), key: readFileSync(key) }, async (req, res) => {
    const parts = [];
    for await (const c of req) parts.push(c);
    const body = Buffer.concat(parts).toString(),
        socket = req.socket;
    posts++;
    if (req.url.includes("/uploads/images")) {
        res.end(JSON.stringify({ url: "https://cdn.example.com/ref.png" }));
        return;
    }
    if (body === "hold") {
        writeFileSync(join(dirname(key), "hold-seen"), "1");
        await new Promise((r) => setTimeout(r, 2000));
    }
    if (body === "disconnect") {
        socket.destroy();
        return;
    }
    if (body === "reject") res.statusCode = 429;
    if (body === "slow") await new Promise((r) => setTimeout(r, 250));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ body, port: socket.remotePort, conns, posts }));
});
const entry = net.createServer((socket) => {
    if (++conns <= Number(drops)) socket.destroy();
    else app.emit("connection", socket);
});
entry.listen(0, "127.0.0.1", () => process.stdout.write(String(entry.address().port) + "\n"));
