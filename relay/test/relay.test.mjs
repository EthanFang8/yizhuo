// 本机跑：npm install -g wrangler@4 && node relay/test/relay.test.mjs
// 不连 Cloudflare，在本机按 wrangler.jsonc 模拟出同一个中转来测。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const relayDir = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function startRelay(port, code) {
  const url = `http://127.0.0.1:${port}`;
  if (await fetch(url).then(() => true, () => false)) throw new Error(`${port} 端口上还有别的程序`);
  // 每次用新的临时文件夹，不沾上次的计数
  const state = mkdtempSync(join(tmpdir(), "yizhuo-relay-"));
  const child = spawn("wrangler", ["dev", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", state, "--var", `RELAY_CODE:${code}`], {
    cwd: relayDir,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
    detached: process.platform !== "win32",
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const base = url;
  for (let i = 0; ; i++) {
    const ok = await fetch(base).then((r) => r.ok).catch(() => false);
    if (ok) break;
    if (i > 120 || child.exitCode !== null) throw new Error(`中转没启动：${log.slice(-1500)}`);
    await sleep(500);
  }
  return {
    base,
    stop: () => {
      try {
        if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
        else process.kill(-child.pid);
      } catch {}
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const CODE = "test-code-1234567";
  const relay = await startRelay(8799, CODE);
  const base = relay.base;
  const hex = (n) => randomBytes(n).toString("hex");
  const box = (id, method, key, extra = {}, query = "") =>
    fetch(`${base}/box/${id}${query}`, { method, headers: { authorization: `Bearer ${key}`, ...extra } });
  const drop = (id, body) => fetch(`${base}/r/${id}`, { method: "POST", body });
  const open = (id, key, code = CODE) => box(id, "PUT", key, { "x-relay-code": code });

  const id = hex(16), key = hex(32);
  assert.equal((await drop(id, "假的")).status, 404, "没开的信箱不收");
  assert.equal((await open(id, key, "wrong")).status, 403, "口令不对不给开");
  assert.equal((await open(id, key, "")).status, 403, "没口令不给开");
  assert.equal((await open(id, key)).status, 201);
  assert.equal((await open(id, hex(32))).status, 409, "别人不能抢开同一个信箱");
  assert.equal((await box(id, "GET", key)).status, 204, "还没答");
  assert.equal((await box(id, "GET", hex(32))).status, 404, "没有取件密钥取不到");
  assert.equal((await drop(id, "x".repeat(70_000))).status, 413, "太长不收");
  assert.equal((await drop(id, "  ")).status, 400);

  const t0 = Date.now();
  const waiting = box(id, "GET", key, {}, "?wait=20");
  setTimeout(() => drop(id, "第一行\n你好 👋"), 1500);
  const got = await waiting;
  assert.equal(got.status, 200);
  assert.equal(await got.text(), "第一行\n你好 👋");
  assert.ok(Date.now() - t0 < 5000, "答完马上送到，不用等满 20 秒");
  assert.equal((await drop(id, "想改掉")).status, 409, "只收第一份，不能改");
  assert.equal((await box(id, "DELETE", hex(32))).status, 404, "别人删不掉");
  assert.equal((await box(id, "DELETE", key)).status, 200);
  assert.equal((await box(id, "GET", key)).status, 404, "取走后就没了");
  assert.equal((await drop(id, "迟到的")).status, 404, "删掉后不再收");

  assert.equal((await fetch(`${base}/box/not-an-id`, { method: "PUT" })).status, 404);
  // 每分钟 30 个，按整分钟算；多开一些，正好跨过整分钟也会碰到上限
  let blocked = false;
  for (let i = 0; i < 65 && !blocked; i++) blocked = (await open(hex(16), hex(32))).status === 429;
  assert.ok(blocked, "刷量会被拦");
  relay.stop();
  console.log("中转：全部通过");
  process.exit(0);
}
