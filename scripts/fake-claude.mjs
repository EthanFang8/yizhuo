// 打包机上冒充 Claude 的服务器，永远回同一句，不耗额度。用法：node scripts/fake-claude.mjs <端口>
import { createServer } from "node:http";

createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    console.log(req.method, req.url);
    if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
      res.statusCode = 404;
      return res.end("{}");
    }
    const body = JSON.parse(raw);
    console.log("模型", body.model, "工具", (body.tools ?? []).length);
    const sse = (d) => res.write(`event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`);
    const usage = { input_tokens: 5, output_tokens: 9 };
    res.writeHead(200, { "content-type": "text/event-stream" });
    sse({ type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage } });
    sse({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "你好，我是群里的 Claude，这是测试回答。" } });
    sse({ type: "content_block_stop", index: 0 });
    sse({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage });
    sse({ type: "message_stop" });
    res.end();
  });
}).listen(Number(process.argv[2]), "127.0.0.1");
