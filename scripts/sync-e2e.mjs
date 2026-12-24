// 在装好的软件里真试电脑和手机同步：真的一桌连本机起的中转，另一头是按同样办法收发的「手机」。
// 不登录任何账号，不耗额度，也不碰谁的 Cloudflare。用法：node scripts/sync-e2e.mjs <yizhuo.exe>
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { check, closePolicy, has, open, q, stopApp, type, until } from "./app-e2e.mjs";
import { SyncPeer } from "./sync-peer.mjs";

const [appExe] = process.argv.slice(2);
const API = 8936, RELAY = 8937;
const dir = mkdtempSync(join(tmpdir(), "yizhuo-sync-"));
const db = join(dir, "relay.db");
const startRelay = async () => {
  const child = spawn(process.execPath, ["relay/server.mjs", String(RELAY), db], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok) => child.stdout.once("data", ok));
  return child;
};
let relay = await startRelay();

let asked = 0;
const api = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    if (!raw) return res.end("ok");
    asked++;
    await sleep(3000);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: `第 ${asked} 次回答：带伞，下午有雨` } }] }));
  });
}).listen(API, "127.0.0.1");

const INPUT = "#group-chat-input";
let failed = null;
let ui;
try {
  ui = await open(appExe);
  const state = () => ui.invoke("get_manager_state");
  await ui.invoke("upsert_external_agent", {
    id: null, kind: "openai_api", name: "小助手", baseUrl: `http://127.0.0.1:${API}/v1`, apiKey: "sk-do-not-leak", model: "a",
    command: "", args: [], workdir: null, providerPreset: null, supportsVision: false, enableComputerUse: false,
  });
  const helper = { providerId: "api", uuid: (await state()).externalAgents.find((x) => x.name === "小助手").id };
  const groupId = (await ui.invoke("create_group_chat", { name: "出门清单", members: [helper] })).groupChats.find((g) => g.name === "出门清单").id;
  await ui.invoke("select_group_chat", { groupId });
  await ui.js("location.reload()").catch(() => {});
  await sleep(3000);
  await until(() => has(ui, INPUT), "群聊界面");
  const say = async (text) => {
    await type(ui, INPUT, text);
    await ui.click("#group-send-btn");
  };
  const local = async () => (await state()).groupChats.find((g) => g.id === groupId);
  await say("@小助手 明天出门带什么");
  await until(async () => (await local()).messages.at(-1).status === "done", "连之前先聊一轮");

  // 1. 开始同步，出二维码
  await ui.click('.glass-topbar [data-lite-do="sync-open"]');
  await until(() => has(ui, "#lite-sync-url"), "连手机窗口");
  await ui.shot("sync-1-start");
  await type(ui, "#lite-sync-url", `http://127.0.0.1:${RELAY}`);
  await ui.click('[data-lite-do="sync-start"]');
  await until(() => has(ui, ".lite-sync-qr-img svg"), "二维码");
  await ui.shot("sync-2-qr");
  const [code] = await ui.invoke("chat_sync_code");

  // 2. 手机扫码：以前聊的都有
  const phone = SyncPeer.from(code, { name: "我的手机", platform: "android" });
  await phone.hello();
  await phone.device([]);
  const old = await until(async () => { const m = await phone.messages(groupId); return m.length >= 2 && m; }, "手机上有以前的聊天");
  check(old[0].text.includes("明天出门带什么") && old[1].text.includes("第 1 次回答"), `连上之前聊的，手机上也有（${old.length} 条）`);
  await until(async () => (await ui.text(".lite-sync-status")).includes("两边都有了"), "电脑上显示连好了");
  await ui.shot("sync-3-linked");
  const sent = JSON.stringify(await phone.pull());
  check(!sent.includes("sk-do-not-leak") && !sent.includes(`127.0.0.1:${API}`), "密钥和接口地址没有传出去");
  const stored = readFileSync(db).toString("latin1") + readFileSync(`${db}-wal`, { flag: "a+" }).toString("latin1");
  check(!["出门清单", "明天出门", "小助手"].some((x) => stored.includes(Buffer.from(x).toString("latin1"))), "中转存的都是密文，搜不到群名和聊天");
  const stranger = new SyncPeer(`http://127.0.0.1:${RELAY}`);
  check(await stranger.hello(true).then(() => false, (e) => e.message.includes("403")), "别人拿到地址也用不了");
  await ui.click("#modal-cancel-btn");

  // 3. 手机上聊的，电脑马上有，而且电脑不会拿去再问一遍
  const before = asked;
  await phone.live([{ groupId, name: "手机上的号" }]);
  await until(() => has(ui, ".lite-live-bar"), "电脑上看到手机那边正在答");
  await ui.shot("sync-4-busy");
  const question = await phone.say(groupId, { text: "@小助手 充电宝能带上飞机吗", to: [helper] });
  await phone.say(groupId, { role: "assistant", by: { providerId: "muse", uuid: "00000000-0000-4000-8000-000000000001" }, name: "手机上的号", text: "能，但不能托运。", at: Date.now() + 1, task: { q: question.id } });
  await phone.live([]);
  await until(async () => (await ui.text(".group-messages")).includes("不能托运"), "电脑上显示手机聊的");
  check((await ui.text(".group-messages")).includes("手机上的号"), "是谁说的没有认错");
  await sleep(5000);
  check(asked === before, "手机上问过的，电脑没有再问一遍");
  await ui.shot("sync-5-from-phone");

  // 4. 电脑上聊的，手机马上有，只有答完的才传
  await say("@小助手 那雨伞呢");
  await until(async () => (await phone.pull(), phone.busy.some((b) => b.name === "小助手")), "手机上看到电脑这边正在答", 20);
  await until(async () => (await phone.messages(groupId)).at(-1).text.includes(`第 ${before + 1} 次回答`), "手机上有电脑的回答");
  check(asked === before + 1, "一句只问一遍");

  // 5. 中转断了照样聊；中转回来、软件关掉重开，两边都补齐
  relay.kill();
  await say("@小助手 断网时说的");
  await until(async () => (await local()).messages.at(-1).content.includes(`第 ${before + 2} 次`), "断开时电脑照样能聊");
  ui.close();
  await stopApp();
  relay = await startRelay();
  await phone.say(groupId, { text: "电脑关着时，手机上说的" });
  ui = await open(appExe);
  await until(async () => (await local()).messages.some((m) => m.content.includes("电脑关着时")), "电脑打开后补齐", 90);
  await until(async () => (await phone.messages(groupId)).some((m) => m.text.includes(`第 ${before + 2} 次`)), "手机补齐断网时的");
  check(asked === before + 2, "补齐时没有重复问");

  // 6. 手机解散别的群、建新群
  await phone.group("g-phone", "手机建的群", [helper]);
  await phone.say("g-phone", { text: "从手机开始聊" });
  await until(async () => (await state()).groupChats.some((g) => g.name === "手机建的群" && g.messages.length), "手机建的群");
  await phone.put("g:g-phone", { t: "gx", g: "g-phone", at: Date.now() + 1000 });
  await until(async () => !(await state()).groupChats.some((g) => g.name === "手机建的群"), "手机解散，电脑跟着没了");
  check((await local()).messages.length > 5, "别的群不受影响");

  // 7. 全部断开并清空
  await ui.click('.glass-topbar [data-lite-do="sync-open"]');
  await ui.click('[data-lite-do="sync-leave-all"]');
  await ui.click('[data-lite-do="confirm"]');
  await until(async () => !(await state()).chatSync.linked, "断开了");
  check((await (await fetch(`http://127.0.0.1:${RELAY}/`)).json()).taken === false, "中转清空了");
  check((await local()).messages.length > 5, "电脑上的聊天都还在");
} catch (err) {
  failed = err;
  console.log(`::error title=sync test::${String(err?.message ?? err).slice(0, 900)}`);
  await ui?.shot("sync-z-error").catch(() => {});
  console.log(q(await ui?.invoke("get_manager_state").then((s) => ({ sync: s.chatSync, groups: s.groupChats })).catch(String)).slice(0, 4000));
}
ui?.close();
await stopApp();
closePolicy();
relay.kill();
api.closeAllConnections();
api.close();
process.exit(failed ? 1 : 0);
