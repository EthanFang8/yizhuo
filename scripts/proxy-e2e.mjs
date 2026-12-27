// 在装好的软件里给一个号填代理：测通不通、说清哪里不对、存下来以后这个号真的走它，断了也不偷偷直连。
// 代理是本机现开的（一个 http 带密码，一个 socks5 带密码），把连接原样转给要去的网站。不登录、不耗额度。
// 用法：node scripts/proxy-e2e.mjs <yizhuo.exe>
// 本机没有外网时加 E2E_NO_NET=1，只看走没走代理，不看通没通。
import { createServer } from "node:http";
import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
const { check, closePolicy, has, open, stopApp, type, until } = await import(process.env.E2E_DRIVER ?? "./app-e2e.mjs");

const [appExe] = process.argv.slice(2);
const online = !process.env.E2E_NO_NET;
const HTTP = 8961, SOCKS = 8962, DEAD = 8963;
const PASS = Buffer.from("yi:zhuo").toString("base64");
const seen = { http: [], socks: [], denied: 0 };

const tunnel = (host, port, client, ok, bad) => {
  if (!online) return bad();
  const up = net.connect(port, host, () => { ok(); up.pipe(client); client.pipe(up); });
  up.on("error", () => client.destroy());
  client.on("error", () => up.destroy());
};
const proxy = createServer();
const live = new Set();
proxy.on("connection", (s) => { live.add(s); s.on("close", () => live.delete(s)); });
proxy.on("connect", (req, client) => {
  client.on("error", () => {});
  if (req.headers["proxy-authorization"] !== `Basic ${PASS}`) {
    seen.denied += 1;
    return client.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\n\r\n");
  }
  seen.http.push(req.url);
  const [host, port] = req.url.split(":");
  tunnel(host, Number(port), client, () => client.write("HTTP/1.1 200 OK\r\n\r\n"), () => client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
});
await new Promise((ok) => proxy.listen(HTTP, "127.0.0.1", ok));

const read = async (it, n, box) => {
  while (box.b.length < n) { const r = await it.next(); if (r.done) throw new Error("断了"); box.b = Buffer.concat([box.b, r.value]); }
  const out = box.b.subarray(0, n); box.b = box.b.subarray(n); return out;
};
await new Promise((ok) => net.createServer(async (c) => {
  c.on("error", () => {});
  try {
    const it = c.iterator({ destroyOnReturn: false }), box = { b: Buffer.alloc(0) };
    const [, n] = await read(it, 2, box);
    await read(it, n, box);
    c.write(Buffer.from([5, 2]));
    const [, ul] = await read(it, 2, box);
    const user = (await read(it, ul, box)).toString();
    const [pl] = await read(it, 1, box);
    const good = `${user}:${await read(it, pl, box)}` === "yi:zhuo";
    c.write(Buffer.from([1, good ? 0 : 1]));
    if (!good) return c.end();
    const [, , , kind] = await read(it, 4, box);
    const host = kind === 3 ? (await read(it, (await read(it, 1, box))[0], box)).toString() : [...(await read(it, 4, box))].join(".");
    const port = (await read(it, 2, box)).readUInt16BE();
    seen.socks.push(`${host}:${port}`);
    await it.return?.();
    const say = (code) => c.write(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));
    tunnel(host, port, c, () => say(0), () => { say(5); c.end(); });
  } catch { c.destroy(); }
}).listen(SOCKS, "127.0.0.1", ok));

let ui;
let failed;
try {
  ui = await open(appExe);
  const accounts = async () => (await ui.invoke("get_manager_state")).accounts;
  const test = async (addr) => {
    await type(ui, "#modal-proxy-input", addr);
    check(!(await has(ui, "#proxy-test-result")), "改了地址，上次的结果就收掉");
    await ui.click("#proxy-test-btn");
    await until(() => ui.js(`Boolean(document.querySelector("#proxy-test-result") || document.querySelector("#modal-error-box"))`), "有结果", 50);
    return (await ui.text("#proxy-test-result")) || (await ui.text("#modal-error-box"));
  };
  const edit = async (uuid) => {
    await until(() => ui.js(`(() => {
      const row = [...document.querySelectorAll("[data-chat-entry-id]")].find((e) => e.dataset.chatEntryId.includes(${JSON.stringify(uuid)}));
      if (!row) return false;
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 10 }));
      return Boolean(document.querySelector(${JSON.stringify(`[data-rename-uuid="${uuid}"]`)}));
    })()`), "右键菜单里有「名字和设置」", 20);
    await ui.click(`[data-rename-uuid="${uuid}"]`);
    await until(() => has(ui, "#modal-proxy-input"), "账号设置里有代理");
  };
  const openFold = () => ui.js(`(() => { const d = document.querySelector('[data-lite-more="proxy"]'); if (!d.open) d.querySelector("summary").click(); return true; })()`);
  const shown = () => ui.js(`document.querySelector('[data-lite-more="proxy"]').open`);
  const save = async () => { await ui.click("#modal-confirm-btn"); await until(async () => !(await has(ui, "#modal-proxy-input")), "存好了", 60); };

  for (const a of await accounts()) if (a.providerId === "muse" && a.alias === "代理测试") await ui.invoke("remove_account", { providerId: "muse", uuid: a.uuid });
  await ui.invoke("add_account", { providerId: "muse", alias: "代理测试", rawCookies: "yizhuo_e2e=FAKE-LOGIN" });
  const uuid = (await accounts()).find((a) => a.alias === "代理测试").uuid;
  await sleep(6000);
  check(seen.http.length + seen.socks.length + seen.denied === 0, "没填代理的号不走代理");

  // 1. 说清哪里不对
  await edit(uuid);
  check(!(await shown()), "没填过就收着");
  check(!/测速|出口 IP|中转|Resin|sing-box|封/.test(await ui.text(".modal-card")), "没有听不懂的词");
  await openFold();
  await ui.shot("proxy-1-empty");
  check((await test("abc")).includes("代理地址不对"), "地址不对会说");
  check((await test(`http://127.0.0.1:${DEAD}`)) === "没通：代理没开，或者端口写错了。", "没开的代理");
  await ui.shot("proxy-2-off");
  check((await test(`http://yi:wrong@127.0.0.1:${HTTP}`)) === "没通：代理的用户名或密码不对。", "http 密码不对");
  check((await test(`socks5://yi:wrong@127.0.0.1:${SOCKS}`)) === "没通：代理的用户名或密码不对。", "socks5 密码不对");
  check((await test(`socks5://127.0.0.1:${HTTP}`)).startsWith("没通："), "开头写错");

  // 2. 真的通
  seen.http.length = 0;
  for (const [addr, log] of [[`socks5://yi:zhuo@127.0.0.1:${SOCKS}`, seen.socks], [`http://yi:zhuo@127.0.0.1:${HTTP}`, seen.http]]) {
    const said = await test(addr);
    console.log(`${addr.split(":")[0]}：${said.replace(/\d+\.\d+\.\d+\.\d+/, "x.x.x.x")}`);
    check(log.some((u) => u.startsWith("muse.ai:")), `${addr.split(":")[0]} 从代理连的 Muse`);
    if (online) check(/^(通了，能连上 Muse，[\d.]+ 秒。|代理是通的，但 Muse 没让进)/.test(said), `${addr.split(":")[0]} 通了`);
  }
  await ui.shot("proxy-3-ok");

  // 3. 存下来，这个号的网页和聊天都走它
  seen.http.length = 0;
  await save();
  check((await accounts()).find((a) => a.uuid === uuid).proxyUrl === `http://yi:zhuo@127.0.0.1:${HTTP}`, "代理存下来了");
  await ui.invoke("switch_account", { providerId: "muse", uuid }).catch(() => {});
  await until(() => seen.http.some((u) => u.startsWith("muse.ai:")), "存好以后走代理", 25).catch(async (e) => {
    const s = await ui.invoke("get_manager_state");
    console.log(JSON.stringify({ notice: s.notice, active: s.activeAccount, acc: { ...s.accounts.find((a) => a.uuid === uuid), proxyUrl: "" }, seen }).slice(0, 1500));
    throw e;
  });
  check(seen.denied >= 1 && seen.socks.every((u) => /^(muse\.ai|1\.1\.1\.1):/.test(u)), "用户名和密码都带对了");

  // 4. 代理断了：连不上就是连不上，不改走电脑的网络
  proxy.close();
  for (const s of live) s.destroy();
  await sleep(500);
  seen.http.length = 0;
  await ui.invoke("send_direct_message", { providerId: "muse", uuid, content: "在吗", attachments: null }).catch((e) => console.log(`发不出去：${String(e).slice(0, 160)}`));
  await sleep(8000);
  const chat = (await ui.invoke("get_manager_state")).cueDirectChats.find((c) => c.accountUuid === uuid)?.messages ?? [];
  console.log(`代理断了以后：${JSON.stringify(chat.slice(-1).map((m) => [m.status, m.error ?? m.content?.slice(0, 80), m.task?.failKind]))}`);
  check(!chat.some((m) => m.sender && m.status === "done"), "代理断了就答不出来");
  await ui.shot("proxy-4-down");

  // 5. 清空就回到电脑的网络
  await edit(uuid);
  check(await shown(), "填过的打开就看得到");
  await type(ui, "#modal-proxy-input", "");
  await save();
  check(!(await accounts()).find((a) => a.uuid === uuid).proxyUrl, "清空了");
  await ui.invoke("remove_account", { providerId: "muse", uuid });
} catch (e) {
  failed = e;
  await ui?.shot("proxy-failed").catch(() => {});
} finally {
  await stopApp();
  closePolicy();
}
if (failed) { console.error(failed); process.exit(1); }
console.log("代理：都对");
process.exit(0);
