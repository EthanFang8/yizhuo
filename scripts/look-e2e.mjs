// 在装好的软件里真点一遍 0.1.13 的新界面：窄栏、成员页、右键菜单、引用、转发、免打扰、几条新消息、多图合成一张卡、右边栏。
// 群里的成员是本机冒充的 API 成员，不登录任何账号，不耗额度。
// 用法：node scripts/look-e2e.mjs <yizhuo.exe>
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { check, closePolicy, has, open, q, stopApp, type, until } from "./app-e2e.mjs";

const [appExe] = process.argv.slice(2);
const API_PORT = 8936;
const INPUT = "#group-chat-input";
const ANSWERS = {
  gong: "建议讲**语音转文字**：\n\n1. 新手一学就会\n2. 搜的人也多\n\n开头先放一段乱糟糟的录音。",
  bei: "我也选语音转文字。开头先放录音，再放整理好的稿子，对比很明显。",
  zhu: "可以顺便做一张前后对比的封面图。",
};
const asked = [];
const api = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    const body = JSON.parse(raw || "{}");
    asked.push({ model: body.model, text: JSON.stringify(body.messages ?? []) });
    await sleep(300);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: ANSWERS[body.model] } }] }));
  });
});
await new Promise((ok, fail) => api.once("error", fail).listen(API_PORT, "127.0.0.1", ok));

let failed = null;
let ui;
try {
  ui = await open(appExe);
  const state = () => ui.invoke("get_manager_state");
  // 前一项测试没过时会留下群和成员，先清掉
  for (const g of (await state()).groupChats) await ui.invoke("delete_group_chat", { groupId: g.id });
  for (const a of (await state()).externalAgents) await ui.invoke("delete_external_agent", { id: a.id });
  for (const [name, model] of [["工作号", "gong"], ["备用号", "bei"], ["小助手", "zhu"]]) {
    await ui.invoke("upsert_external_agent", {
      id: null, kind: "openai_api", name, baseUrl: `http://127.0.0.1:${API_PORT}/v1`, apiKey: "test", model,
      command: "", args: [], workdir: null, providerPreset: null, supportsVision: false, enableComputerUse: false,
    });
  }
  // 两个没登录的号，只为了成员页有东西看
  await ui.invoke("add_account", { providerId: "xiaodou", alias: "小豆一号" });
  await ui.invoke("add_account", { providerId: "xiaodou", alias: "画图用" });
  const agents = (await state()).externalAgents;
  const key = (name) => ({ providerId: "api", uuid: agents.find((x) => x.name === name).id });
  const all = ["工作号", "备用号", "小助手"].map(key);
  await ui.invoke("create_group_chat", { name: "周末去哪玩", members: all.slice(0, 2) });
  await ui.invoke("create_group_chat", { name: "选题会", members: all });
  const id = async (name) => (await state()).groupChats.find((g) => g.name === name).id;
  const main = await id("选题会"), other = await id("周末去哪玩");
  const group = async (g = main) => (await state()).groupChats.find((x) => x.id === g);
  const send = (groupId, content, x = {}) => ui.invoke("send_group_message", { groupId, content, targetMembers: null, autoChannels: null, replyToId: null, templateId: null, attachments: [], ...x });
  const settle = (g, n) => until(async () => { const m = (await group(g)).messages; return m.length >= n && m.every((x) => !["queued", "sending", "streaming"].includes(x.status)); }, "都答完", 60);
  const row = (g) => `.wx-chat-row[data-chat-entry-id="group:${g}"]`;
  await ui.invoke("update_group_knowledge", { groupId: main, sharedContext: "账号讲 AI 工具怎么用，观众是新手。每条不超过 60 秒。", sharedSkills: [], memberRoles: [] }).catch((e) => console.log("公告", String(e)));
  await ui.invoke("select_group_chat", { groupId: main });
  await ui.js("location.reload()").catch(() => {});
  await sleep(3000);
  await until(() => has(ui, INPUT), "群聊界面");
  // 窗口窄时，右边栏盖在聊天上面
  await ui.click(".wx-group-header .lite-dots");
  await until(() => has(ui, ".lite-info-modal"), "窄窗口的右边栏");
  await ui.shot("look-0-narrow-info");
  await ui.click("#modal-cancel-btn");
  await send(main, "这周的视频讲哪个工具好？");
  await settle(main, 4);
  // 菜单要出在鼠标旁边
  const where = () => ui.js(`(() => { const r = document.querySelector(".lite-menu").getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; })()`);
  await ui.js(`document.addEventListener("contextmenu", (e) => (window.__ctx = [e.clientX, e.clientY, e.target.className, e.isTrusted]), true)`);
  const p = await ui.rightClick(".group-msg.assistant .group-bubble");
  await until(() => has(ui, ".lite-msg-menu"), "右键菜单");
  const m = await where();
  console.log("鼠标在", p, "菜单在", m, "收到的位置", await ui.js("JSON.stringify(window.__ctx)"));
  await ui.shot("look-2-menu-real");
  check(Math.abs(m[0] - p[0]) < 40 && Math.abs(m[1] - p[1]) < 300, "右键菜单出在鼠标旁边");
  await ui.click(".lite-menu-back");
  await ui.size(1280, 800);
  await sleep(500);

  // 1. 列表：最后一句话去掉了符号
  await until(async () => (await ui.text(`${row(main)} .lite-row-preview`)).length > 4, "列表上的最后一句");
  const last = await ui.text(`${row(main)} .lite-row-preview`);
  check(!/[*#`]/.test(last) && /^(工作号|备用号|小助手)[：:]/.test(last), `列表写着谁说的最后一句：${last}`);
  await ui.shot("look-1-chat");

  // 2. 右键菜单、引用、跳回原话
  const answer = (await group()).messages.find((m) => m.senderName === "工作号");
  await ui.rightClick(`.group-msg[data-msg-id="${answer.id}"] .group-bubble`);
  await until(() => has(ui, ".lite-msg-menu"), "右键菜单");
  const items = await ui.js(`[...document.querySelectorAll(".lite-msg-menu .lite-menu-item")].map((e) => e.textContent.trim()).join()`);
  check(items === "复制,存笔记,转发…,引用", `右键菜单：${items}`);
  await ui.shot("look-2-menu");
  await ui.click('.lite-msg-menu [data-lite-msg="quote"]');
  await until(async () => (await ui.text(".group-quote-bar-text")).includes("语音转文字"), "引用显示在输入框里");
  await ui.shot("look-3-quote");
  asked.length = 0;
  await type(ui, INPUT, "@小助手 照这个写个标题");
  await ui.click("#group-send-btn");
  await until(() => asked.length === 1, "引用的话发出去");
  check(asked[0].model === "zhu" && asked[0].text.includes("语音转文字"), "引用的原话带给它了");
  await settle(main, 6);
  check((await ui.js(`document.querySelectorAll("[data-lite-jump]").length`)) === 1, "引用的小字跟在消息下面");

  // 3. 长一点，翻上去，来了新消息
  for (let i = 0; i < 6; i++) { await send(main, `@小助手 第 ${i + 1} 个想法`); await settle(main, 8 + i * 2); }
  await ui.click(`[data-lite-jump="${answer.id}"]`);
  const visible = (msg) => ui.js(`(() => { const e = document.querySelector('.group-msg[data-msg-id="${msg}"]'); if (!e) return false; const r = e.getBoundingClientRect(), b = e.closest(".group-messages").getBoundingClientRect(); return r.bottom > b.top && r.top < b.bottom; })()`);
  await until(() => visible(answer.id), "点引用跳回原话");
  check(true, "点引用的小字，跳回原话");
  await sleep(800);
  await send(main, "@工作号 翻上去时来的");
  await until(() => ui.js(`[...document.querySelectorAll("[data-lite-fresh]")].some((e) => !e.hidden && e.textContent.includes("1 条新消息"))`), "写着「1 条新消息」", 30);
  check(await visible(answer.id), "正在看上面时，不会被新消息拉到底");
  await ui.shot("look-4-fresh");
  await ui.js(`[...document.querySelectorAll("[data-lite-fresh]")].find((e) => !e.hidden).click()`);
  const newest = (await group()).messages.at(-1);
  await until(() => visible(newest.id), "点一下跳到新消息");
  await until(() => ui.js(`[...document.querySelectorAll("[data-lite-fresh]")].every((e) => e.hidden)`), "看过就收起");
  check(true, "点「1 条新消息」跳过去，看过就收起");

  // 4. 免打扰：只留红点，不计数；别的群照旧计数
  await ui.rightClick(row(other));
  await until(() => has(ui, ".lite-menu"), "群的右键菜单");
  await ui.click('.lite-menu [data-lite-do="mute"]');
  await until(async () => (await state()).settings.mutedChats.includes(`group:${other}`), "免打扰存下来");
  await send(other, "@工作号 周末去哪");
  await settle(other, 2);
  await until(() => has(ui, `${row(other)} .lite-unread-dot`), "免打扰的群留个红点");
  check(!(await has(ui, ".lite-rail .wx-unread-badge")) , "免打扰的群不算进左边的数字");
  await ui.shot("look-5-muted");
  await ui.click(row(other));
  await until(async () => !(await has(ui, `${row(other)} .lite-unread-dot`)), "点开就没了");
  await send(main, "@备用号 不在这个群时说的");
  await until(async () => (await ui.text(".lite-rail .wx-unread-badge")) === "1", "没免打扰的群照样写数字", 30);
  check(true, "没免打扰的群，左边写着 1");

  // 5. 转发给另一个群：只放进输入框
  await ui.click(row(main));
  // 在「创作」里看不到聊天：开着的那个群有新回答，也要在「聊天」上写数字，回来就没了
  await until(async () => !(await has(ui, ".lite-rail .wx-unread-badge")), "点开群，数字没了");
  await ui.click('[data-lite-tab="studio"]');
  await until(() => has(ui, ".studio-stage"), "到创作");
  await send(main, "@小助手 在创作里时说的");
  await until(async () => (await ui.text(".lite-rail .wx-unread-badge")) === "1", "在创作里也看得到有新回答", 30);
  await ui.click('[data-lite-tab="chats"]');
  await until(async () => !(await has(ui, ".lite-rail .wx-unread-badge")) && !(await has(ui, ".studio-stage")), "回到聊天，数字没了");
  const tail = (await group()).messages.at(-1);
  await until(() => visible(tail.id), "回到选题会");
  await ui.rightClick(`.group-msg[data-msg-id="${tail.id}"] .group-bubble`);
  await ui.click('.lite-msg-menu [data-lite-msg="forward"]');
  await until(() => has(ui, ".lite-forward-list"), "选转发给谁");
  await ui.shot("look-6-forward");
  const n = (await group(other)).messages.length;
  await ui.click(`[data-lite-do="forward-to"][data-lite-id="group:${other}"]`);
  await until(() => ui.js(`/^(工作号|备用号|小助手) 说：/.test(document.querySelector(${q(INPUT)})?.value ?? "")`), "放进那个群的输入框");
  await sleep(1000);
  check((await group(other)).messages.length === n, "转发先放进输入框，没有直接发出去");
  await type(ui, INPUT, "");

  // 6. 四张图合成一张卡
  await ui.click(row(main));
  await until(() => has(ui, ".lite-info, .wx-group-header .lite-dots"), "群聊");
  await ui.js(`document.querySelector(${q(INPUT)}).focus()`);
  const pics = await ui.js(`[["#ff9a5a","#ff4d7d"],["#5aa9ff","#7a5cff"],["#44d7a8","#2f8bff"],["#ffd34d","#ff7a59"]].map(([a, b]) => { const c = document.createElement("canvas"); c.width = 480; c.height = 320; const g = c.getContext("2d"), l = g.createLinearGradient(0, 0, 480, 320); l.addColorStop(0, a); l.addColorStop(1, b); g.fillStyle = l; g.fillRect(0, 0, 480, 320); return c.toDataURL("image/png").split(",")[1]; })`);
  await send(main, "@工作号 四张封面，挑一张", { attachments: pics.map((b, i) => ({ name: `封面${i + 1}.png`, mimeType: "image/png", dataBase64: b, size: Math.floor((b.length * 3) / 4) })) });
  await until(() => ui.js(`document.querySelectorAll(".lite-bundle-cell").length === 4`), "合成一张卡");
  check((await ui.text(".lite-bundle-ops")).includes("共 4 张图"), "四张图合成一张卡");
  await until(async () => (await group()).messages.at(-1).status === "done", "答完");
  await sleep(1500);
  check(await ui.js(`document.activeElement?.id === "group-chat-input"`), "光标在输入框里");
  await until(() => ui.js(`[...document.querySelectorAll(".lite-bundle-cell img")].filter((i) => i.naturalWidth).length === 4`), "四张图都显示出来", 15);
  await ui.shot("look-7-bundle");
  await ui.click(".lite-bundle-ops [data-lite-bundle]");
  await until(() => ui.js(`!document.querySelector(".lite-bundle-grid") && document.querySelectorAll(".group-msg.user [data-lite-forward]").length === 4`), "展开");
  await ui.click(".lite-bundle-close");
  await until(() => has(ui, ".lite-bundle-grid"), "收起");
  check(true, "能展开看全部，也能收起");

  // 7. 右边栏，深色也看一眼
  const info = async () => {
    if (!(await has(ui, ".lite-info"))) await ui.click(".wx-group-header .lite-dots");
    await until(() => has(ui, ".lite-info"), "右边栏");
  };
  const closeInfo = async () => { if (await has(ui, ".lite-info-modal")) await ui.click("#modal-cancel-btn"); };
  await info();
  await ui.shot("look-8-info");
  await ui.click('.lite-info [data-lite-do="mute"]');
  await until(async () => (await state()).settings.mutedChats.includes(`group:${main}`), "右边栏里开免打扰");
  await info();
  await ui.click('.lite-info [data-lite-do="mute"]');
  await until(async () => !(await state()).settings.mutedChats.includes(`group:${main}`), "再点一下关掉");
  check(true, "右边栏的免打扰开得了、关得掉");
  const dark = async (on) => {
    await ui.js(`localStorage.setItem("maam_theme_mode", ${q(on ? "dark" : "light")}); location.reload()`).catch(() => {});
    await sleep(3000);
    await until(() => has(ui, ".lite-rail"), "重新载入");
    if (!(await has(ui, INPUT))) await ui.click(row(main));
    await until(() => has(ui, INPUT), "群聊");
  };
  await dark(true);
  await ui.shot("look-9-dark");
  await info();
  await ui.shot("look-10-dark-info");
  await closeInfo();
  await ui.click('[data-lite-tab="members"]');
  await ui.shot("look-11-dark-members");
  await dark(false);

  // 8. 成员页：分类、搜索、收起
  await ui.click('[data-lite-tab="members"]');
  const members = () => ui.js(`document.querySelectorAll(".lite-members .wx-chat-row").length`);
  await until(async () => (await members()) === 2, "成员页列出两个号");
  await ui.shot("look-12-members");
  await type(ui, "#desktop-search-input", "画图");
  await until(async () => (await members()) === 1, "成员页能搜");
  await type(ui, "#desktop-search-input", "");
  await until(async () => (await members()) === 2, "清空搜索");
  await ui.click(".lite-members-head");
  await until(async () => (await members()) === 0, "分类能收起");
  await ui.click(".lite-members-head");
  check(true, "成员页：分类、搜索、收起都行");
  await ui.click('[data-lite-tab="chats"]');
  await until(() => has(ui, row(main)), "回到聊天");

  // 9. 重开还在
  ui.close();
  await stopApp();
  ui = await open(appExe);
  await until(() => has(ui, row(other)), "重开后的列表");
  check((await ui.invoke("get_manager_state")).settings.mutedChats.join() === `group:${other}`, "重开软件，免打扰还在");

  for (const g of [main, other]) await ui.invoke("delete_group_chat", { groupId: g });
  for (const a of agents) await ui.invoke("delete_external_agent", { id: a.id });
  for (const a of (await ui.invoke("get_manager_state")).accounts.filter((x) => ["小豆一号", "画图用"].includes(x.alias))) await ui.invoke("remove_account", { providerId: a.providerId, uuid: a.uuid });
} catch (err) {
  failed = err;
  console.log(`::error title=look test::${err.message}`);
  await ui?.shot("look-failed").catch(() => {});
  console.log(await ui?.text(".wx-desktop").catch(String));
}
// 没过也收拾干净，别影响后面的测试
if (failed) {
  const s = await ui?.invoke("get_manager_state").catch(() => null);
  for (const g of s?.groupChats ?? []) await ui.invoke("delete_group_chat", { groupId: g.id }).catch(() => {});
  for (const a of s?.externalAgents ?? []) await ui.invoke("delete_external_agent", { id: a.id }).catch(() => {});
}
await stopApp();
closePolicy();
api.closeAllConnections();
api.close();
process.exit(failed ? 1 : 0);
