// 在装好的软件里真点一遍：群里几个 Muse 一起问，被说太频繁时排成一队，不报红、不一起冲，随时能停。
// Muse 的服务器由本机冒充，只会说「太频繁」；登录是假的，不碰真的 muse.ai，不耗额度。
// 只在一次性的打包机上跑：要临时信任一张自己签的证书，跑完就删。
// 用法：node scripts/queue-e2e.mjs <yizhuo.exe>
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTls } from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { check, closePolicy, has, open, stopApp, type, until } from "./app-e2e.mjs";

if (!process.env.CI) throw new Error("只在打包机上跑");
const [appExe] = process.argv.slice(2);
const [PROXY, MUSE] = [8951, 8952];
const NAMES = ["缪一", "缪二", "缪三", "缪四"];
const INPUT = "#group-chat-input";
const RETRY = 20;

const ps = (script) => execFileSync("pwsh", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim();
const dir = mkdtempSync(join(tmpdir(), "yizhuo-queue-"));
const pfx = join(dir, "muse.pfx");
const prints = ps(`
  $ErrorActionPreference = "Stop"
  $ca = New-SelfSignedCertificate -Subject "CN=yizhuo test root" -CertStoreLocation Cert:/LocalMachine/My -KeyUsage CertSign,DigitalSignature -TextExtension "2.5.29.19={text}CA=true"
  $leaf = New-SelfSignedCertificate -DnsName "muse.ai","*.muse.ai" -Signer $ca -CertStoreLocation Cert:/LocalMachine/My
  Export-Certificate -Cert $ca -FilePath "${dir}/ca.cer" | Out-Null
  Import-Certificate "${dir}/ca.cer" -CertStoreLocation Cert:/LocalMachine/Root | Out-Null
  Export-PfxCertificate -Cert $leaf -FilePath "${pfx}" -Password (ConvertTo-SecureString "test" -AsPlainText -Force) | Out-Null
  "$($ca.Thumbprint) $($leaf.Thumbprint)"`).split(/\s+/);

const knocks = []; // 真去问的：什么时候、哪个号
const others = {};
const muse = createTls({ pfx: readFileSync(pfx), passphrase: "test" }, (req, res) => {
  req.resume();
  const who = req.headers.cookie?.match(/yizhuo_e2e=(\w+)/)?.[1];
  if (req.url === "/api/hatch/lease-vm") knocks.push({ who, at: Date.now() });
  else others[req.url] = (others[req.url] ?? 0) + 1;
  if (req.url === "/api/auth/check") return res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
  if (req.method === "GET") return res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>muse</title>");
  res.writeHead(429, { "retry-after": String(RETRY), "content-type": "application/json" });
  res.end("{}");
}).listen(MUSE, "127.0.0.1");
// 只放行 muse.ai，而且只到本机冒充的那个
const proxy = createServer().listen(PROXY, "127.0.0.1");
proxy.on("connect", (req, client) => {
  client.on("error", () => {});
  if (!/^([\w-]+\.)?muse\.ai:443$/.test(req.url)) return client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  const up = net.connect(MUSE, "127.0.0.1", () => { client.write("HTTP/1.1 200 OK\r\n\r\n"); up.pipe(client); client.pipe(up); });
  up.on("error", () => client.destroy());
  client.on("close", () => up.destroy());
});

let failed = null;
let ui;
try {
  ui = await open(appExe);
  const state = () => ui.invoke("get_manager_state");
  for (const [i, alias] of NAMES.entries()) {
    await ui.invoke("add_account", { providerId: "muse", alias, proxyUrl: `http://127.0.0.1:${PROXY}`, rawCookies: `yizhuo_e2e=m${i}` });
  }
  // 假登录没有真网页可认，直接把这几个号记成登录好的
  ui.close();
  await stopApp();
  const db = new DatabaseSync(join(process.env.APPDATA, "com.ethanfang.yizhuo", "accounts.db"));
  for (const { rowkey, payload } of db.prepare("SELECT id AS rowkey, payload FROM accounts").all()) {
    const acc = JSON.parse(payload);
    if (NAMES.includes(acc.alias)) db.prepare("UPDATE accounts SET payload = ? WHERE id = ?").run(JSON.stringify({ ...acc, authState: "authenticated", authUpdatedAtMs: Date.now(), cookieExpiresAtMs: null }), rowkey);
  }
  db.close();
  ui = await open(appExe);
  const members = (await state()).accounts.filter((a) => NAMES.includes(a.alias)).map((a) => ({ providerId: a.providerId, uuid: a.uuid }));
  check(members.length === 4, "加了四个假的 Muse");
  const groupId = (await ui.invoke("create_group_chat", { name: "排队群", members })).groupChats.find((g) => g.name === "排队群").id;
  await ui.invoke("select_group_chat", { groupId });
  await ui.js("location.reload()").catch(() => {});
  await sleep(3000);
  await until(() => has(ui, INPUT), "群聊界面");
  // 加号时软件自己会看一眼登录和额度，等那几下过去
  await sleep(RETRY * 1300);
  const round = async () => {
    const all = (await state()).groupChats.find((g) => g.id === groupId).messages;
    const last = all.findLast((m) => m.role === "user")?.id;
    return all.filter((m) => m.role === "assistant" && m.task?.userMsgId === last);
  };

  // 1. 四个一起问：只有第一个去敲了门，四个都写着在排队、几点再试，没有一个报红
  knocks.length = 0;
  await type(ui, INPUT, `${NAMES.map((n) => `@${n}`).join(" ")} 在吗`);
  await ui.click("#group-send-btn");
  await until(async () => { const r = await round(); return r.length === 4 && r.every((m) => m.status === "queued" && m.task.retryAtMs); }, "四个都在排队，写着几点再试", 90);
  console.log("敲门", knocks.map((k) => k.who).join(","), "别的", JSON.stringify(others));
  check(knocks.length <= 2, `没有一起冲（${knocks.length}）`);
  await until(async () => /说太频繁了，在排队，大约 \d+:\d\d 再试/.test(await ui.text(".wx-desktop")), "看得到大约几点再试", 15);
  check(await has(ui, "#group-stop-relay-btn, [data-stop-group-relay]"), "排队时也有「停止」");
  await ui.shot("queue-1-waiting");

  // 2. 到点了一次只放一个去试；试了几轮也不算没答成（以前每个号扣五次就放弃）
  const before = knocks.length;
  await until(async () => knocks.length > before, "到点自己再试", RETRY * 3);
  await sleep(4000);
  check(knocks.length === before + 1, `到点只放一个去试（${knocks.length - before}）`);
  check((await round()).every((m) => m.status === "queued" && !m.error), "都还在排队，没有报红");

  // 3. 点停止：马上都停，到点也不再去问
  await ui.click("#group-stop-relay-btn, [data-stop-group-relay]");
  await until(async () => (await round()).every((m) => m.status === "error" && m.error.includes("停止")), "马上都停了", 10);
  const stopped = knocks.length;
  await sleep(RETRY * 1300);
  check(knocks.length === stopped, `停了就不再问（${knocks.length - stopped}）`);
  await ui.shot("queue-2-stopped");
  // 后面几项要干净的样子
  await ui.invoke("delete_group_chat", { groupId });
  for (const m of members) await ui.invoke("remove_account", m);
} catch (err) {
  failed = err;
  console.log(`::error title=queue test::${err.message}`);
  await ui?.shot("queue-failed").catch(() => {});
  console.log(await ui?.text(".wx-desktop").catch(String));
  console.log(JSON.stringify({ knocks, others }));
  console.log(await ui?.invoke("get_manager_state").then((s) => JSON.stringify({ notice: s.notice, links: s.linkIssues, last: s.groupChats.map((g) => [g.name, g.messages.slice(-5)]) })).catch(String));
}
await stopApp();
closePolicy();
proxy.closeAllConnections();
proxy.close();
muse.closeAllConnections();
muse.close();
rmSync(dir, { recursive: true, force: true });
ps(prints.map((p) => `Get-ChildItem Cert:/LocalMachine/My,Cert:/LocalMachine/Root | Where-Object Thumbprint -eq "${p}" | Remove-Item`).join("\n"));
process.exit(failed ? 1 : 0);
