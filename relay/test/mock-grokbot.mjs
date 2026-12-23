// 模拟 Grokbot：收到 webhook 就回 200，过一会儿像它的云电脑那样用 curl 把回答投回中转。
// 直接运行时会把中转和模拟的 Grokbot 都带起来，再跑后面跟着的命令。
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startRelay } from "./relay.test.mjs";

export function startMockGrokbot(port, relayBase, key = "good-key") {
  const seen = [];
  const dir = mkdtempSync(join(tmpdir(), "grokbot-"));
  const deliver = (id, text) => {
    const file = join(dir, `${id}.txt`);
    writeFileSync(file, text);
    execFile("curl", ["-sS", "--fail", "-X", "POST", "-H", "Content-Type: text/plain; charset=utf-8", "--data-binary", `@${file}`, `${relayBase}/r/${id}`],
      (err, out) => seen.push({ delivered: id, ok: !err, out }));
  };
  const server = createServer(async (req, res) => {
    const path = req.url.slice(1);
    let raw = "";
    for await (const c of req) raw += c;
    if (path === "gone") return res.writeHead(404).end();
    if (path === "busy") return res.writeHead(429).end();
    if (req.headers.authorization !== `Bearer ${key}`) return res.writeHead(401).end();
    const body = JSON.parse(raw);
    seen.push({ path, body });
    res.writeHead(200).end("{}");
    if (path === "ok") setTimeout(() => deliver(body.reply_id, `收到：${body.message.slice(-400)}\n第二行 👋`), 1200);
    if (path === "slow") setTimeout(() => deliver(body.reply_id, `慢回答：${body.message.slice(-400)}`), 27_000);
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok({ seen, base: `http://127.0.0.1:${port}`, stop: () => server.close() })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const relay = await startRelay(8799, "test-code-1234567");
  const bot = await startMockGrokbot(8798, relay.base);
  const [cmd, ...args] = process.argv.slice(2);
  const child = spawn(cmd, args, {
    stdio: "inherit",
    env: { ...process.env, TEST_RELAY: `${relay.base}/#test-code-1234567`, TEST_WEBHOOK: bot.base, NO_PROXY: "127.0.0.1,localhost" },
  });
  child.on("exit", (code) => {
    relay.stop();
    process.exit(code ?? 1);
  });
}
