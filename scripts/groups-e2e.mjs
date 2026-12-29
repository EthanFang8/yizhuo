// 在装好的软件里真点一遍 0.1.10 的新东西：几种聊法、群公告、搜索、图片文件、导出、笔记、排序、解散群。
// 群里的成员是本机冒充的 API 成员，不登录任何账号，不耗额度。
// 用法：node scripts/groups-e2e.mjs <yizhuo.exe>
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { check, closePolicy, has, open, q, stopApp, type, until } from "./app-e2e.mjs";

const [appExe] = process.argv.slice(2);
const API_PORT = 8933;
const NAMES = { gong: "工作号", bei: "备用号", zhu: "小助手" };
const INPUT = "#group-chat-input";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const requests = [];
// 带队的（备用号）按顺序照念的话，念完了就随便答
let lines = [];
let running = 0;
let most = 0;
const api = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    const body = JSON.parse(raw || "{}");
    const text = JSON.stringify(body.messages ?? []);
    requests.push({ model: body.model, text });
    most = Math.max(most, ++running);
    await sleep(body.model && text.includes("快问") ? 0 : body.model !== "bei" && text.includes("慢慢做") ? 4000 : 700);
    running--;
    const content = (body.model === "bei" && lines.shift()) || `${NAMES[body.model]}第${requests.length}答`;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
});
await new Promise((ok, fail) => api.once("error", fail).listen(API_PORT, "127.0.0.1", ok));

let failed = null;
let ui;
try {
  ui = await open(appExe);
  const state = () => ui.invoke("get_manager_state");
  for (const [model, name] of Object.entries(NAMES)) {
    await ui.invoke("upsert_external_agent", {
      id: null, kind: "openai_api", name, baseUrl: `http://127.0.0.1:${API_PORT}/v1`, apiKey: "test", model,
      command: "", args: [], workdir: null, providerPreset: null, supportsVision: false, enableComputerUse: false,
    });
  }
  for (const [name, preset] of [["Claude", "claude_code"], ["Grok", "grok_build"]]) {
    await ui.invoke("upsert_external_agent", {
      id: null, kind: "local_cli", name, baseUrl: "", apiKey: "", model: "",
      command: "x", args: [], workdir: null, providerPreset: preset, supportsVision: false, enableComputerUse: false,
    });
  }
  const agents = (await state()).externalAgents;
  const key = (name) => { const a = agents.find((x) => x.name === name); return { providerId: a.kind === "local_cli" ? "cli" : "api", uuid: a.id }; };
  await ui.invoke("create_group_chat", { name: "备用群", members: [key("工作号")] });
  const snap = await ui.invoke("create_group_chat", { name: "选题会", members: ["工作号", "备用号", "小助手", "Claude"].map(key) });
  const groupId = snap.groupChats.find((g) => g.name === "选题会").id;
  const otherId = snap.groupChats.find((g) => g.name === "备用群").id;
  await ui.invoke("select_group_chat", { groupId });
  await ui.js("location.reload()").catch(() => {});
  await sleep(3000);
  await until(() => has(ui, INPUT), "群聊界面");
  const group = async () => (await state()).groupChats.find((g) => g.id === groupId);
  const idle = () => until(async () => {
    const m = (await group()).messages;
    return m.length && !m.some((x) => ["queued", "sending", "streaming"].includes(x.status)) ? m : null;
  }, "都答完", 60);
  const ask = async (text) => {
    requests.length = 0;
    most = 0;
    const before = (await group()).messages.length;
    await type(ui, INPUT, text);
    await ui.click("#group-send-btn");
    await until(async () => (await group()).messages.length > before && requests.length > 0, "发出去");
    await sleep(1200);
    await idle();
    await sleep(1500);
    await idle();
    return requests.map((r) => r.model).join();
  };
  // 窗口窄时右边栏是盖上去的，点完一项会收起来，要用再点开
  const info = async (what) => {
    if (!(await has(ui, ".lite-info"))) await ui.click(".wx-group-header .lite-dots");
    await until(() => has(ui, ".lite-info"), "右边栏");
    await ui.click(`.lite-info [data-lite-do="${what}"]`);
  };
  const pick = async (mode) => {
    if (!(await has(ui, `[data-lite-mode="${mode}"]`))) await ui.click('[data-lite-panel="mode"]');
    await ui.click(`[data-lite-mode="${mode}"]`);
    await until(async () => (await group()).workflowMode === mode, `换成 ${mode}`);
  };

  // 1. 四种聊法
  check((await group()).workflowMode === "parallel" && (await ui.text(".lite-mode-chip")).startsWith("一起答"), "新建的群默认「一起答」");
  check((await ui.text("#group-target-hint")).includes("3 个一起答"), `写明没 @ 时谁答：${await ui.text("#group-target-hint")}`);
  let who = await ask("大家好");
  check(who.split(",").sort().join() === "bei,gong,zhu" && most === 3, "一起答：三个同时答，没 @ 的 Claude 不答");
  await pick("review");
  await ui.shot("groups-1-modes");
  who = await ask("轮流来");
  check(who === "gong,bei,zhu" && most === 1, `轮流点评：一个答完下一个才开始（${who}）`);
  check(requests[1].text.includes("工作号第1答") && requests[2].text.includes("备用号第2答"), "后面的看得到前面写的");
  check((await ui.js(`[...document.querySelectorAll(".lite-stage-pill")].map((e) => e.textContent).join()`)) === "初稿,点评,定稿", "消息上标着初稿、点评、定稿");
  await ui.shot("groups-2-review");
  await pick("a2a_relay");
  who = await ask("谁先来");
  check(who === "gong", "一个接一个：只有第一个先答，最省额度");
  await pick("commander");
  await until(() => has(ui, "#lite-leader-select"), "选谁带队");
  await ui.js(`(() => { const e = document.querySelector("#lite-leader-select"); e.value = ${q(`api::${key("备用号").uuid}`)}; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await until(async () => (await group()).commander?.uuid === key("备用号").uuid, "换人带队");
  const rounds = async () => (await group()).leadRounds;
  const pills = () => ui.js(`[...document.querySelectorAll(".lite-stage-pill")].map((e) => e.textContent).join()`);
  await until(async () => (await rounds()) === 5, "刚换成带队给 5 轮");
  check((await group()).maxRelayHops === 2, "一个接一个那边的次数没被改掉");
  await ui.shot("groups-3-leader");
  const PLAN = "@工作号: 写开头\n@小助手: 查资料";
  lines = [PLAN, "@工作号: 开头太长，缩到十个字", "成品：开头加资料"];
  who = await ask("做个视频");
  check(/^bei,(gong,zhu|zhu,gong),bei,gong,bei$/.test(who), `一人带队：派活，看结果，只把不合格的退回去，合格了收尾（${who}）`);
  check(requests[3].text.includes("工作号第") && requests[3].text.includes("小助手第"), "验收时看得到两个人做的");
  check(requests[4].text.includes("缩到十个字") && /工作号第\d答/.test(requests[4].text), "退回时写清怎么改，也带上它自己的上一版");
  check(/小助手第\d答/.test(requests[5].text), "第二轮验收还看得到第一轮合格的那份");
  check((await pills()).endsWith("派活,分到的活,分到的活,验收,第 2 轮分到的活,汇总"), `每一步都标着：${await pills()}`);
  await ui.shot("groups-4-leader-done");

  lines = ["要你定：横版还是竖版？"];
  who = await ask("再做一支猫的视频");
  check(who === "bei" && (await pills()).endsWith("等你拿主意"), "要用户拿主意时停下来问，不派活");
  await ui.shot("groups-4-leader-asks");
  lines = ["@工作号: 照竖版做", "竖版做好了"];
  who = await ask("竖版");
  check(who === "bei,gong,bei" && requests[1].text.includes("猫的视频") && requests[1].text.includes("竖版"), `回答以后接着做，干活的也知道原来要做什么（${who}）`);

  await ui.click('[data-lite-hops="3"]');
  await until(async () => (await rounds()) === 3, "改成 3 轮");
  lines = Array(9).fill("@工作号: 还不行，重做");
  who = await ask("怎么都不满意");
  check(who === "bei,gong,bei,gong,bei,gong,bei" && requests.at(-1).text.includes("最后一轮"), `到上限一定停（${who}）`);

  const say = (content) => ui.invoke("send_group_message", { groupId, content, targetMembers: null, autoChannels: null, replyToId: null, templateId: null, attachments: [] });
  const busy = (model) => until(() => requests.some((r) => r.model === model), `${model} 开始做`);
  requests.length = 0;
  lines = ["@工作号: 慢慢做", "@小助手: 做横版", "横版做好了", "旧的不该再问"];
  await say("做一支狗的视频");
  await busy("gong");
  await say("改成横版");
  await busy("zhu");
  await sleep(6000);
  await idle();
  who = requests.map((r) => r.model).join();
  check(who === "bei,gong,bei,zhu,bei" && requests[2].text.includes("狗的视频") && requests[2].text.includes("改成横版"), `中途插话：带队的照新的接着安排，旧的那趟不再往下派（${who}）`);

  requests.length = 0;
  lines = ["@工作号: 慢慢做", "停了就不该再问"];
  await say("随时能停");
  await busy("gong");
  await ui.click("#group-stop-relay-btn");
  await sleep(6000);
  check(requests.length === 2, "点「停止」以后不再往下派");
  lines = [];
  await pick("parallel");
  await ui.click('.wx-drawer-close[data-lite-panel=""]');

  // 2. 群公告
  await ui.click(".wx-group-header .lite-dots");
  await until(() => has(ui, ".lite-info"), "群信息");
  await info("notice");
  await type(ui, "#lite-notice-input", "暗号是蓝色海豚");
  await ui.click('[data-lite-do="notice-save"]');
  await until(async () => (await ui.text(".lite-notice-bar")).includes("蓝色海豚"), "标题下面显示公告");
  await ask("@小助手 你好");
  check(requests.length === 1 && requests[0].text.includes("蓝色海豚"), "群公告：标题下面看得到，回答时也带给成员了");
  await ui.shot("groups-5-info");

  // 3. 图片和文件
  await ui.invoke("send_group_message", {
    groupId, content: "@工作号", targetMembers: null, autoChannels: null, replyToId: null, templateId: null,
    attachments: [{ name: "海报.png", mimeType: "image/png", dataBase64: PNG, size: 70 }],
  });
  await sleep(1000);
  await idle();

  // 4. 聊到一百多条，早的不在界面里了，还搜得到、看得到
  const FAST = 62;
  for (let i = 0; i < FAST; i++) {
    await ui.invoke("send_group_message", { groupId, content: `快问 ${i}`, targetMembers: [key("工作号")], autoChannels: null, replyToId: null, templateId: null, attachments: [] });
    await until(async () => (await group()).messages.at(-1).status === "done", `第 ${i} 条`, 30);
  }
  const start = (await state()).historyStarts[`group:${groupId}`];
  check(start > 8, `早的 ${start} 条已经不在界面里`);
  await info("files");
  await until(() => ui.js(`document.querySelectorAll(".lite-file.pic").length === 1`), "列出那张图");
  check((await ui.text(".lite-files")).includes("保存") && (await has(ui, ".lite-files [data-lite-forward]")), "图片和文件：很早的图也列得出来，能存能转发");
  await ui.shot("groups-6-files");
  await ui.click(".lite-files [data-lite-forward]");
  await until(() => ui.js(`document.querySelectorAll("[data-remove-group-attach-idx]").length === 1`), "转发放进输入框");
  await ui.click("[data-remove-group-attach-idx]");
  await type(ui, "#desktop-search-input", "轮流来");
  await until(() => has(ui, ".lite-hit"), "搜到很早的那句");
  await ui.shot("groups-7-search");
  await ui.click(".lite-hit");
  const seen = `(() => { const e = [...document.querySelectorAll(".group-msg")].find((x) => x.textContent.includes("轮流来")); if (!e) return false; const r = e.getBoundingClientRect(), b = e.closest(".group-messages").getBoundingClientRect(); return r.top >= b.top - 2 && r.top < b.bottom; })()`;
  await until(() => ui.js(seen), "跳到那一条");
  check(true, "搜索：很早的话也搜得到，点一下就跳过去");
  await ui.shot("groups-8-jump");

  // 5. 导出
  await info("export");
  const saved = await until(() => ui.js(`document.body.innerText.match(/已导出至[：:]\\s*(.+\\.md)/)?.[1] ?? ""`), "导出好了");
  const md = readFileSync(saved.trim(), "utf8");
  check(md.includes("大家好") && md.includes(`快问 ${FAST - 1}`), "导出：从第一句到最后一句都在文件里");

  // 6. 存笔记
  await ui.click(".group-msg.assistant [data-lite-note]");
  await ui.click('.lite-rail [data-lite-do="notes"]');
  await until(() => has(ui, "[data-open-note-id]"), "笔记列表");
  check((await state()).notes.length === 1, "存成笔记，左边窄栏里找得到");
  await ui.shot("groups-9-notes");
  await ui.click("#modal-cancel-btn");

  // 7. 拖着排序、置顶，重开还在
  const row = (name) => `[data-chat-entry-id="ext:${agents.find((a) => a.name === name).id}"]`;
  const order = () => ui.js(`[...document.querySelectorAll("[data-lite-sort]")].map((e) => e.dataset.chatEntryId).join()`);
  const first = await order();
  await ui.drag(row("Grok"), `[data-chat-entry-id="${first.split(",")[0]}"]`);
  const sorted = await order();
  console.log("拖之前", first, "拖之后", sorted);
  check(sorted !== first && sorted.startsWith(`ext:${agents.find((a) => a.name === "Grok").id}`), "Grok 也能拖，拖到了最上面");
  await ui.rightClick(`[data-chat-entry-id="group:${otherId}"]`);
  await until(() => has(ui, ".lite-menu"), "右键菜单");
  await ui.shot("groups-10-menu");
  await ui.click('.lite-menu [data-lite-do="pin"]');
  await until(async () => (await order()).startsWith(`group:${otherId}`), "置顶的排最前");
  const pinned = await order();
  ui.close();
  await stopApp();
  ui = await open(appExe);
  await until(() => has(ui, `[data-chat-entry-id="group:${groupId}"]`), "重开后的列表");
  check((await order()) === pinned, "重开软件，顺序和置顶都还在");

  // 8. 清空、解散群
  await ui.click(`[data-chat-entry-id="group:${groupId}"]`);
  await until(() => has(ui, ".wx-group-header .lite-dots"), "群聊");
  await ui.click(".wx-group-header .lite-dots");
  await info("disband");
  await until(async () => (await ui.text(".modal-title")) === "解散「选题会」？", "解散前再问一次");
  await ui.shot("groups-11-disband");
  await ui.click("#modal-cancel-btn");
  await sleep(800);
  check((await state()).groupChats.length === 2, "点取消就不解散");
  await info("clear");
  await ui.click('[data-lite-do="confirm"]');
  await until(async () => (await group()).messages.length === 0, "清空聊天记录");
  check((await group()).sharedContext.includes("蓝色海豚"), "清空后群和群公告还在");
  await ask("临走前说一句");
  await info("disband");
  await ui.click("#modal-confirm-btn");
  await until(async () => (await state()).groupChats.length === 1, "解散");
  check(!(await has(ui, `[data-chat-entry-id="group:${groupId}"]`)) && (await state()).externalAgents.length === 5, "解散群：群没了，成员都还在");
  check((await ui.invoke("search_chat_history", { query: "临走前", limit: 60 })).length === 0, "解散的群，聊天记录搜不到了");
  await ui.shot("groups-12-done");

  await ui.invoke("delete_group_chat", { groupId: otherId });
  for (const a of agents) await ui.invoke("delete_external_agent", { id: a.id });
  for (const n of (await state()).notes) await ui.invoke("delete_note", { noteId: n.id });
} catch (err) {
  failed = err;
  console.log(`::error title=groups test::${err.message}`);
  await ui?.shot("groups-failed").catch(() => {});
  console.log(await ui?.text(".wx-desktop").catch(String));
  console.log(await ui?.invoke("get_manager_state").then((s) => JSON.stringify({ notice: s.notice, asked: requests.map((r) => r.model), last: s.groupChats.map((g) => [g.name, g.workflowMode, g.messages.slice(-4)]) })).catch(String));
}
await stopApp();
closePolicy();
api.closeAllConnections();
api.close();
process.exit(failed ? 1 : 0);
