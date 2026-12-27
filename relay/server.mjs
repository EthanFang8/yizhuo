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

// 一桌一次最多发两三 MB，留足余量
const MAX_BODY = 16_000_000;

const server = createServer(async (req, res) => {
  const stop = new AbortController();
  res.on("close", () => stop.abort());
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  let size = 0;
  let tooBig = hasBody && Number(req.headers["content-length"]) > MAX_BODY;
  // 用到了才收，边收边数
  const incoming = async function* () {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > MAX_BODY) {
        tooBig = true;
        throw new Error("too_big");
      }
      yield chunk;
    }
  };
  // 不用收的不留着：剩一点就收掉，好让对方看到回答；太多就断开
  const drop = () => {
    if (req.complete) return;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) req.destroy();
    });
    req.resume();
  };
  const refuse = () => {
    res.on("finish", () => req.destroy());
    res.writeHead(413, { "content-type": "application/json; charset=utf-8", connection: "close" });
    res.end('{"error":"too_big"}');
  };
  try {
    if (tooBig) return refuse();
    const answer = await room.fetch(
      new Request(`http://relay${req.url}`, {
        method: req.method,
        headers: Object.entries(req.headers).filter(([, v]) => typeof v === "string"),
        body: hasBody ? ReadableStream.from(incoming()) : undefined,
        duplex: "half",
        signal: stop.signal,
      }),
    );
    if (tooBig) return refuse();
    drop();
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    res.end(Buffer.from(await answer.arrayBuffer()));
  } catch (error) {
    if (tooBig && !res.headersSent) return refuse();
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
server.listen(port, process.env.HOST ?? "0.0.0.0", () => console.log(`一桌中转在 ${server.address().port} 端口`));
