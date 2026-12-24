// 在自己的电脑、NAS 或服务器上跑中转：node relay/server.mjs [端口] [数据文件]
// 需要 Node 22.13 以上，不用装别的。
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { RelayRoom } from "./worker.mjs";

const port = Number(process.argv[2] ?? process.env.PORT ?? 8790);
const db = new DatabaseSync(process.argv[3] ?? process.env.RELAY_DB ?? "yizhuo-relay.db");
const ready = new Map();
const room = new RelayRoom((sql, ...params) => {
  // 建表的语句不能提前准备好再复用，其余的都记住
  if (/^CREATE/.test(sql)) return db.exec(sql), [];
  if (!ready.has(sql)) ready.set(sql, db.prepare(sql));
  return ready.get(sql).all(...params);
});

const server = createServer(async (req, res) => {
  const stop = new AbortController();
  res.on("close", () => stop.abort());
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const answer = await room.fetch(
      new Request(`http://relay${req.url}`, {
        method: req.method,
        headers: Object.entries(req.headers).filter(([, v]) => typeof v === "string"),
        body: hasBody ? Buffer.concat(chunks) : undefined,
        signal: stop.signal,
      }),
    );
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    res.end(Buffer.from(await answer.arrayBuffer()));
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
server.listen(port, process.env.HOST ?? "0.0.0.0", () => console.log(`一桌中转在 ${server.address().port} 端口`));
