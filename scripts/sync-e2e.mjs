// 在装好的软件里真试电脑和手机同步：真的一桌连本机起的中转，另一头是按同样办法收发的「手机」。
// 不登录任何账号，不耗额度，也不碰谁的 Cloudflare。用法：node scripts/sync-e2e.mjs <yizhuo.exe>
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { check, closePolicy, has, open, q, stopApp, type, until } from "./app-e2e.mjs";
import { LanPeer, scan } from "./lan-peer.mjs";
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

  // 1. 同一个 WiFi：一打开就有二维码，手机扫了、电脑上点了才给
  await ui.click('.lite-rail [data-lite-do="sync-open"]');
  await until(() => has(ui, ".lite-sync-qr-img svg"), "同一个 WiFi 的二维码");
  await ui.shot("lan-1-qr");
  const offer = async () => {
    const got = await ui.invoke("chat_pair_open", { withLogins: true });
    await until(async () => (await state()).chatSync.pair?.state === "waiting", "等手机扫码");
    return got.code;
  };
  let wifi = await offer();
  check(/a=(10|172|192)\./.test(wifi), "二维码里是家里网络的地址");
  let iphone = await scan(wifi, "Ethan 的 iPhone");
  await until(() => has(ui, ".lite-pair-ask"), "电脑上问要不要连");
  check((await ui.text(".lite-pair-ask")).includes("Ethan 的 iPhone"), "看得到是哪台设备");
  check((await ui.text(".lite-pair-digits")).trim() === iphone.digits, "两边四位数一样");
  await ui.shot("lan-2-ask");
  check(await scan(wifi, "第二个人").then(() => false, () => true), "同一张二维码不能扫第二次");
  await ui.click('[data-lite-do="sync-no"]');
  let gift = await iphone.gift;
  check(!gift.ok && !gift.link && !gift.logins.length, "点「不是我的」，什么都没给出去");
  await until(() => has(ui, '[data-lite-do="sync-offer"]'), "可以换一张二维码");
  await ui.shot("lan-3-refused");

  // 一个假的 Muse 号，登录也是假的：只看它是不是原样带到手机上
  await ui.invoke("add_account", { providerId: "muse", alias: "测试用的缪", rawCookies: "yizhuo_e2e=FAKE-LOGIN" });
  wifi = await offer();
  iphone = await scan(wifi, "Ethan 的 iPhone");
  await until(() => has(ui, '[data-lite-do="sync-yes"]'), "再问一次");
  await ui.click('[data-lite-do="sync-yes"]');
  gift = await iphone.gift;
  check(gift.ok && gift.link.startsWith("yizhuo://link?"), "点了「连接」才给");
  console.log("带过去的号", q(gift.logins.map((l) => ({ p: l.p, name: l.name, cookies: l.cookies.map((c) => `${c.domain} ${c.name}`) }))), "没带的", q(gift.left));
  check(gift.logins.some((l) => l.name === "测试用的缪" && l.cookies.some((c) => c.value === "FAKE-LOGIN")), "Muse 的登录带过去了");
  check(gift.left.some((l) => l.name === "小助手" && l.computerOnly), "只能在电脑上用的号写明白了");
  check(!JSON.stringify(gift).includes("sk-do-not-leak"), "接口密钥没有带出去");
  iphone.thank(gift.logins.map((l) => ({ key: { providerId: l.p, uuid: l.u }, name: l.name, had: false })));
  await until(async () => (await ui.text(".lite-sync-card")).includes("连好了"), "电脑显示连好了");
  await ui.shot("lan-4-done");
  const lan = LanPeer.from(gift.link, { name: "Ethan 的 iPhone", platform: "ios" });
  await lan.hello();
  await lan.device([]);
  await until(async () => (await lan.messages(groupId)).length >= 2, "同一个 WiFi 里，手机上有以前的聊天");
  await lan.say(groupId, { text: "同一个 WiFi 里手机上说的" });
  await until(async () => (await local()).messages.some((m) => m.content.includes("同一个 WiFi 里手机上说的")), "手机说的，电脑上有");
  await until(async () => (await state()).chatSync.devices.length === 2, "电脑上看得到这台手机");
  // 头像：另一台抓到了，这台没有，就用它的；旧版手机收不了，不给它发
  const muse = gift.logins.find((l) => l.name === "测试用的缪");
  const img = `data:image/png;base64,${readFileSync("src-tauri/icons/32x32.png").toString("base64")}`;
  await lan.face("muse", muse.u, img);
  await until(async () => (await state()).accounts.find((a) => a.uuid === muse.u)?.avatarUrl === img, "手机上的头像，电脑上也有了");
  check(!(await lan.pull()).some((x) => x.t === "fc" && x.dev !== lan.dev), "收到的头像不会又发回去");
  await ui.click("#modal-cancel-btn");
  await ui.click('.lite-rail [data-lite-do="sync-open"]');
  await until(() => has(ui, '[data-lite-more="sync-relay"]'), "平时的样子");
  await ui.shot("lan-5-linked");

  // 官网给的头像常常只是一个网址，电脑显示得出来，手机却收不到：要先取成图片再发
  await ui.invoke("add_account", { providerId: "muse", alias: "只有网址的缪", rawCookies: "yizhuo_e2e=FAKE-LOGIN" });
  const byUrl = (await state()).accounts.find((a) => a.alias === "只有网址的缪").uuid;

  // 软件关掉重开，手机不用重新扫
  ui.close();
  await stopApp();
  const accounts = new DatabaseSync(join(process.env.APPDATA ?? "", "com.ethanfang.yizhuo", "accounts.db"));
  const face = "https://avatars.githubusercontent.com/u/9919?s=200&v=4";
  accounts.prepare("UPDATE accounts SET payload=json_set(payload,'$.avatarUrl',?) WHERE id=?").run(face, `muse:${byUrl}`);
  // 额度也由电脑告诉手机。假的登录官网不认，已经变成「要登录」了，先改回来
  const used = { planLabel: "Muse Pro", planValue: "已用 36%", planSubtext: "将在 1月2日重置", planUsedPercent: 36 };
  accounts.prepare("UPDATE accounts SET payload=json_set(payload,'$.authState','authenticated','$.quotaDetail',json(?),'$.quotaAtMs',json(?)) WHERE id=?").run(JSON.stringify(used), String(Date.now()), `muse:${byUrl}`);
  check(accounts.prepare("SELECT payload FROM accounts WHERE id=?").get(`muse:${byUrl}`).payload.includes("githubusercontent"), "电脑上存的是一个网址");
  accounts.close();
  ui = await open(appExe);
  await until(async () => (await lan.hello().then(() => true, () => false)), "电脑重开后，手机自己连得上", 60);
  await lan.device([], { faces: true, quotas: true });
  await until(async () => (await lan.pull()).some((x) => x.t === "fc" && x.acct.uuid === byUrl && x.img.startsWith("data:image/")), "只有网址的头像，取成图片发给了手机", 60);
  check((await state()).accounts.find((a) => a.uuid === byUrl).avatarUrl.startsWith("data:image/"), "电脑上也换成了图片");
  await until(async () => (await lan.pull()).some((x) => x.t === "qa" && x.acct.uuid === byUrl && x.detail?.planUsedPercent === 36 && x.at > 0), "这个号用了多少，也告诉了手机", 30);
  const bundle = readFileSync((await ui.invoke("export_diagnostic_bundle", { summary: null })).savedLocalPath, "utf8");
  console.log("日志里的头像", bundle.slice(bundle.indexOf('"avatars"'), bundle.indexOf('"avatars"') + 1400).replace(/\s+/g, " "));
  check(/"fetched": "ok/.test(bundle) && /"sent": "yes"/.test(bundle) && !bundle.includes("?s=200") && !bundle.includes("FAKE-LOGIN"), "导出的日志里看得出头像走到哪一步，不带完整网址和登录");
  const appDir = join(process.env.APPDATA ?? "", "com.ethanfang.yizhuo");
  const saved = ["chat_room.db", "chat_room.db-wal"].map((f) => { try { return readFileSync(join(appDir, f)).toString("latin1"); } catch { return ""; } }).join("");
  console.log("电脑上替手机存的", saved.length, "字节");
  check(!saved.includes("FAKE-LOGIN") && !saved.includes(Buffer.from("明天出门").toString("latin1")), "替手机存的都是密文，更没有登录");

  const logs = () => readdirSync(appDir, { recursive: true }).map(String).filter((f) => /\.log(\.\d+)?$/.test(f) && !/leveldb|Local Storage|IndexedDB|EBWebView/i.test(f));
  const inLogs = (what) => logs().filter((f) => { try { return readFileSync(join(appDir, f)).includes(what); } catch { return false; } });
  console.log("日志", q(logs()));
  check(logs().some((f) => f.includes("diagnostics.log")), "找得到日志");
  check(inLogs("FAKE-LOGIN").length === 0, "带过去的登录没写进日志");

  // 换成自己的中转：原来的手机知道断开了
  await ui.click('.lite-rail [data-lite-do="sync-open"]');
  await until(() => has(ui, '[data-lite-more="sync-relay"]'), "换成中转的入口");
  await ui.click('[data-lite-more="sync-relay"] > summary');
  await until(() => has(ui, "#lite-sync-url"), "填中转地址");
  await ui.shot("sync-1-start");
  await type(ui, "#lite-sync-url", `http://127.0.0.1:${RELAY}`);
  await ui.click('[data-lite-do="sync-start"]');
  await until(() => has(ui, ".lite-sync-qr-img svg"), "二维码");
  await until(async () => !(await state()).chatSync.lan, "换成了中转");
  check(await lan.hello().then(() => false, () => true), "原来那条直连停了");
  await until(async () => (await state()).chatSync.pair?.state === "waiting", "换成中转后，还是同一张窗口出码");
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
  check(sent.length > 100 && !sent.includes("FAKE-LOGIN") && !sent.includes("yizhuo_e2e"), "解开中转上的东西看，里面没有登录");
  const stored = readFileSync(db).toString("latin1") + readFileSync(`${db}-wal`, { flag: "a+" }).toString("latin1");
  check(!["出门清单", "明天出门", "小助手"].some((x) => stored.includes(Buffer.from(x).toString("latin1"))), "中转存的都是密文，搜不到群名和聊天");
  const stranger = new SyncPeer(`http://127.0.0.1:${RELAY}`);
  check(await stranger.hello(true).then(() => false, (e) => e.message.includes("403")), "别人拿到地址也用不了");
  await ui.click("#modal-cancel-btn");

  // 3. 手机上聊的，电脑马上有，而且电脑不会拿去再问一遍
  await ui.click(`[data-select-group-id="${groupId}"]`);
  await until(() => has(ui, INPUT), "回到群里");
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
  await ui.click('.lite-rail [data-lite-do="sync-open"]');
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
