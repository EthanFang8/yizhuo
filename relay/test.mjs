// node relay/test.mjs [地址]：不给地址就在本机起一个。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

let base = process.argv[2];
let child;
const dir = mkdtempSync(join(tmpdir(), "relay-"));
if (!base) {
  const port = 20000 + (process.pid % 20000);
  child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "server.mjs"), String(port), join(dir, "a.db")]);
  await new Promise((ok) => child.stdout.once("data", ok));
  base = `http://127.0.0.1:${port}`;
}
const A = "a".repeat(43), B = "b".repeat(43);
const phone = "phone-0123456789ab", pc = "computer-0123456789";
const call = async (method, path, { token = A, body, raw } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}` },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: type.includes("json") ? await res.json() : new Uint8Array(await res.arrayBuffer()) };
};
const id = (n) => `item-${String(n).padStart(16, "0")}`;
try {
  assert.deepEqual((await call("GET", "/")).body, { yizhuoRelay: 1, taken: false });
  assert.equal((await call("GET", `/v1/pull?dev=${pc}`)).status, 404, "没人占时什么都取不到");
  assert.equal((await call("POST", "/v1/hello", { body: {} })).status, 404, "扫码的那台不能占");
  assert.equal((await call("POST", "/v1/hello", { body: { claim: true } })).body.seq, 0);
  assert.equal((await call("POST", "/v1/hello", { token: B, body: { claim: true } })).status, 403, "别人进不来");
  assert.equal((await call("GET", `/v1/pull?dev=${pc}`, { token: B })).status, 403);
  assert.equal((await call("POST", "/v1/hello", { body: {} })).status, 200);

  const push = (dev, items) => call("POST", "/v1/push", { body: { dev, items } });
  let r = await push(pc, [{ id: id(1), body: "一" }, { id: id(2), body: "二" }]);
  assert.deepEqual(r.body.done.map((d) => d.seq), [1, 2]);
  r = (await call("GET", `/v1/pull?dev=${phone}&since=0`)).body;
  assert.deepEqual(r.items.map((i) => i.body), ["一", "二"]);
  assert.equal(r.seq, 2);
  assert.equal((await call("GET", `/v1/pull?dev=${pc}&since=0`)).body.items.length, 0, "自己发的不用再取");
  assert.equal((await call("GET", `/v1/pull?dev=${pc}&since=0&all=1`)).body.items.length, 2);

  // 手机没看到电脑改过，不能盖掉
  await push(pc, [{ id: id(1), body: "一改", base: 1 }]);
  r = (await push(phone, [{ id: id(1), body: "手机改", base: 1 }])).body;
  assert.deepEqual(r.stale, [{ id: id(1), seq: 3, body: "一改" }]);
  r = (await push(phone, [{ id: id(1), body: "合并后", base: 3 }])).body;
  assert.equal(r.stale.length, 0);

  // 有新的马上回，没有就等着
  const live = (await call("GET", `/v1/pull?dev=${phone}&since=4`)).body.liveVersion;
  let began = Date.now();
  const waiting = call("GET", `/v1/pull?dev=${phone}&since=4&live=${live}&wait=20`);
  await new Promise((ok) => setTimeout(ok, 400));
  await push(pc, [{ id: id(3), body: "三" }]);
  assert.equal((await waiting).body.items[0].body, "三");
  assert.ok(Date.now() - began < 3000, "不用等满");
  began = Date.now();
  assert.equal((await call("GET", `/v1/pull?dev=${phone}&since=5&live=${live}&wait=1`)).body.items.length, 0);
  assert.ok(Date.now() - began >= 900);

  await call("POST", "/v1/live", { body: { dev: pc, body: "忙" } });
  r = (await call("GET", `/v1/pull?dev=${phone}&since=5&live=${live}&wait=5`)).body;
  assert.equal(r.live[0].body, "忙");

  // 多了要分页，不能漏
  for (let k = 0; k < 5; k += 1) {
    await push(pc, Array.from({ length: 100 }, (_, i) => ({ id: id(1000 + k * 100 + i), body: `m${k * 100 + i}` })));
  }
  const got = [];
  let since = 5;
  for (;;) {
    const page = (await call("GET", `/v1/pull?dev=${phone}&since=${since}`)).body;
    got.push(...page.items.map((i) => i.body));
    since = page.seq;
    if (!page.more) break;
  }
  assert.equal(got.length, 500);
  assert.equal(new Set(got).size, 500);
  assert.equal(got[499], "m499");
  assert.equal((await push(pc, [{ id: id(9), body: "x".repeat(1_900_000) }])).status, 413);

  await push(pc, [{ id: id(3), del: true }]);
  assert.ok(!(await call("GET", `/v1/pull?dev=${phone}&since=0`)).body.items.some((i) => i.id === id(3)));

  const file = new Uint8Array(1_000_000).map((_, i) => i % 251);
  const blob = "blob-0123456789abcdef";
  assert.equal((await call("PUT", `/v1/blob/${blob}/0/2`, { raw: file })).status, 200);
  assert.deepEqual((await call("GET", `/v1/blob/${blob}`)).body, { have: [0], total: 2 });
  assert.deepEqual((await call("GET", `/v1/blob/${blob}/0`)).body, file);
  assert.equal((await call("GET", `/v1/blob/${blob}/1`)).status, 404);

  // 没有口令的、太大的，不会一直收下去；正常的照样能用
  if (child) {
    const flood = (path, token, headers = {}) => new Promise((done) => {
      const url = new URL(base + path);
      let sent = 0, status = 0;
      const req = request({ host: url.hostname, port: url.port, path, method: path.includes("blob") ? "PUT" : "POST", headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
      const piece = Buffer.alloc(1_000_000);
      const end = () => done({ status, sent });
      req.on("response", (res) => { status = res.statusCode; res.resume(); });
      req.on("error", () => {});
      req.on("close", end);
      const more = () => {
        if (req.destroyed || sent >= 400) return req.end();
        sent += 1;
        req.write(piece, () => setImmediate(more));
      };
      more();
    });
    for (const [path, token, headers, want] of [
      ["/v1/push", "", {}, 401],
      ["/v1/push", B, {}, 403],
      ["/v1/push", A, {}, 413],
      ["/v1/hello", A, {}, 200],
      [`/v1/blob/${blob}/1/2`, A, {}, 413],
      ["/v1/push", A, { "content-length": 400_000_000 }, 413],
    ]) {
      const got = await flood(path, token, headers);
      assert.ok(got.sent < 200, `${path} 收了 ${got.sent}MB 还没停`);
      assert.ok(got.status === want || got.status === 0, `${path} 回了 ${got.status}，应该是 ${want}`);
    }
    const small = await call("POST", "/v1/push", { token: B, body: { dev: pc, items: [] } });
    assert.equal(small.status, 403, "口令不对的照样说清楚");
    const wide = Array.from({ length: 6 }, (_, k) => ({ id: id(9000 + k), body: "字".repeat(500_000) }));
    assert.equal((await push(pc, wide)).body.done.length, 6, "9MB 的一批照样收");
    assert.deepEqual((await call("GET", `/v1/blob/${blob}/0`)).body, file, "原来的文件还在");
  }

  assert.equal((await call("POST", "/v1/reset", { token: B })).status, 403);
  assert.equal((await call("POST", "/v1/reset")).status, 200);
  assert.deepEqual((await call("GET", "/")).body, { yizhuoRelay: 1, taken: false });
  console.log("中转测试都过了");
} finally {
  if (child) {
    child.kill();
    await new Promise((ok) => child.once("exit", ok));
  }
  // Windows 上文件要等一下才放手
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(0);
