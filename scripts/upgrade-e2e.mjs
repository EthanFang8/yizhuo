// 从上一版更新上来，成员、群、聊天、排序、常用话都要在。先对旧版跑 before，装上新版再跑 after。
// 用法：node scripts/upgrade-e2e.mjs before|after <yizhuo.exe>
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { check, closePolicy, has, open, q, stopApp, until } from "./app-e2e.mjs";

const [when, appExe] = process.argv.slice(2);
const API_PORT = 8934;
// 比界面随时带着正文的十段多，早的那几段要从数据库里读
const OLD_TOPICS = 14;
// 每个号的登录信息都在自己的文件夹里
const loginMark = (uuid) => join(process.env.APPDATA, "com.ethanfang.yizhuo", "profiles", uuid, "upgrade-check.txt");
// 0.1.18 里真有人碰到：Muse 说完「直接拿你这张图动起来做」就被当成没做成，其实那边还在做
const worksFile = join(process.env.APPDATA, "com.ethanfang.yizhuo", "studio", "works.json");
const SAID = "直接拿你这张图动起来做 9:16，不问了。";
let stuck = null;
const accountNames = ["旧版的 Muse", "旧版的小豆"];
const accountsKept = (s) => accountNames.every((name) => {
  const a = s.accounts.find((x) => x.alias === name);
  return a && existsSync(loginMark(a.uuid));
});
const api = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "旧版里的回答" } }] }));
  });
});
await new Promise((ok, fail) => api.once("error", fail).listen(API_PORT, "127.0.0.1", ok));

// 旧版已经占好自己的中转，更新后要还连着，不能变成「已经有人在用了」
const RELAY = "http://127.0.0.1:8935";
const relay = spawn(process.execPath, ["relay/server.mjs", "8935", join(process.env.RUNNER_TEMP ?? ".", "upgrade-relay.db")], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((ok) => relay.stdout.once("data", ok));

let failed = null;
let ui;
try {
  ui = await open(appExe);
  const state = () => ui.invoke("get_manager_state");
  const rows = () => ui.js(`[...document.querySelectorAll('.wx-chat-row[data-chat-entry-id^="group:"]')].map((e) => e.dataset.chatEntryId).join()`);
  if (when === "before") {
    for (const name of ["甲", "乙"]) {
      await ui.invoke("upsert_external_agent", {
        id: null, kind: "openai_api", name, baseUrl: `http://127.0.0.1:${API_PORT}/v1`, apiKey: "test", model: name,
        command: "", args: [], workdir: null, providerPreset: null, supportsVision: false, enableComputerUse: false,
      });
    }
    for (const [i, providerId] of ["muse", "xiaodou"].entries()) await ui.invoke("add_account", { providerId, alias: accountNames[i] });
    for (const a of (await state()).accounts.filter((x) => accountNames.includes(x.alias))) {
      mkdirSync(join(loginMark(a.uuid), ".."), { recursive: true });
      writeFileSync(loginMark(a.uuid), "keep");
    }
    check(accountsKept(await state()), "旧版里加好两个号");
    const members = (await state()).externalAgents.map((a) => ({ providerId: "api", uuid: a.id }));
    const ids = [];
    for (const name of ["群一", "群二", "群三"]) ids.push((await ui.invoke("create_group_chat", { name, members })).groupChats.find((g) => g.name === name).id);
    await ui.invoke("send_group_message", { groupId: ids[1], content: "@甲 旧版里的话", targetMembers: null, autoChannels: null, replyToId: null, templateId: null, attachments: [] });
    await until(async () => (await state()).groupChats.find((g) => g.id === ids[1]).messages.at(-1)?.status === "done", "旧版答完");
    const who = { providerId: "api", uuid: members[0].uuid };
    const direct = async () => (await state()).cueDirectChats.find((c) => c.accountUuid === who.uuid);
    for (let n = 1; n <= OLD_TOPICS; n++) {
      if (n > 1) await ui.invoke("clear_direct_chat", who);
      await ui.invoke("send_direct_message", { ...who, content: `老话题${n}号` });
      await until(async () => { const m = (await direct())?.messages ?? []; return m.length === 2 && m[1].status === "done"; }, "旧版私聊答完");
    }
    check((await direct()).archivedTopics.length === OLD_TOPICS - 1, "旧版里聊好几段私聊");
    // 换成不是默认的聊法，更新后要还是它
    await ui.invoke("update_group_workflow", { groupId: ids[1], workflowMode: "a2a_relay", maxRelayHops: 2, commander: null, allowRelayReturn: true, maxRevisitsPerMember: 3 });
    await ui.invoke("save_prompt_template", { id: null, shortcut: "say-old", title: "旧话", content: "旧版存的话" });
    await ui.js(`localStorage.setItem("maam.desktop.chatOrder", ${q(JSON.stringify([2, 0, 1].map((i) => `group:${ids[i]}`)))})`);
    await ui.js(`localStorage.setItem("maam.desktop.pinnedIds", ${q(JSON.stringify([`group:${ids[1]}`]))})`);
    await ui.js("location.reload()").catch(() => {});
    await sleep(3000);
    const want = [1, 2, 0].map((i) => `group:${ids[i]}`).join();
    await until(async () => (await rows()) === want, "旧版里排好");
    await ui.js(`localStorage.setItem("upgrade-check", ${q(want)})`);
    check(true, "旧版里建好三个群、一段聊天、排序、置顶和常用话");
    if ((await state()).chatSync) {
      await ui.invoke("chat_sync_start", { url: RELAY });
      await until(async () => (await state()).chatSync.state === "ok", "旧版占好中转");
      await ui.js('localStorage.setItem("upgrade-relay", "1")');
      check(true, "旧版里占好自己的中转");
    }
    const muse = (await state()).accounts.find((x) => x.alias === accountNames[0]).uuid;
    await ui.js('localStorage.setItem("upgrade-studio", "1")');
    stuck = [{
      id: "upgrade-work", name: "旧版的片子", members: [{ providerId: "muse", uuid: muse }],
      shots: [{ id: "shot-1", text: "走廊里，阿姨在拖地", videoJob: { id: "job-1", state: "failed", why: "said", said: SAID, by: { providerId: "muse", uuid: muse }, byName: accountNames[0], sent: { session: "old-session", node: "old-node" } } }],
    }];
    await sleep(2000);
  } else if (await ui.js(`Boolean(localStorage.getItem("upgrade-check"))`)) {
    const s = await state();
    check(accountsKept(s), "更新后号还在，每个号存登录信息的文件夹也在");
    const old = s.groupChats.find((g) => g.name === "群二");
    check(s.externalAgents.length === 2 && s.groupChats.length === 3, "更新后成员和群都在");
    check(old.messages.length === 2 && old.messages[1].content === "旧版里的回答", "更新后聊天记录在");
    check(old.workflowMode === "a2a_relay", "以前选的聊法没变，不会突然每个号都耗额度");
    await until(async () => (await rows()) === (await ui.js(`localStorage.getItem("upgrade-check")`)), "更新后的顺序");
    check(true, "更新后排序和置顶都没变");
    check(s.promptTemplates.some((p) => p.content === "旧版存的话"), "更新后常用话在");
    check((await ui.invoke("search_chat_history", { query: "旧版里的话", limit: 10 })).length === 1, "旧版的聊天也搜得到");
    const chat = s.cueDirectChats.find((c) => c.archivedTopics?.length);
    check(chat?.archivedTopics.length === OLD_TOPICS - 1 && chat.messages.length === 2, "更新后私聊的旧话题一段不少");
    const found = await ui.invoke("search_chat_history", { query: "老话题1号", limit: 10, within: `direct:api:${chat.accountUuid}:` });
    check(found.length === 1, "更新前的旧话题搜得到");
    await ui.invoke("switch_direct_chat_topic", { providerId: "api", uuid: chat.accountUuid, topicId: found[0].owner.split(":").pop() });
    check((await state()).cueDirectChats.find((c) => c.accountUuid === chat.accountUuid).messages[0].content === "老话题1号", "最早那段打得开，话还在");
    if (await ui.js(`Boolean(localStorage.getItem("upgrade-relay"))`)) {
      await until(async () => { const c = (await state()).chatSync; return c.linked && !c.lan && c.url === RELAY && c.state === "ok"; }, "更新后还连着自己的中转");
      check(true, "更新后还连着自己的中转，不用重新占");
      await ui.invoke("chat_sync_leave", { everywhere: true });
    }
    if (existsSync(worksFile) && readFileSync(worksFile, "utf8").includes("upgrade-work")) {
      const job = async () => (await ui.invoke("studio_works")).works.find((w) => w.id === "upgrade-work")?.shots[0].videoJob;
      check((await job())?.sent?.session === "old-session", "旧版停住的那段视频还记着交到哪了");
      await ui.click('[data-lite-tab="studio"]');
      await until(() => has(ui, '[data-studio-do="fetch"][data-kind="video"], [data-kind="video"] [data-studio-do="fetch"]'), "停住的那段视频能「去取回来」");
      await ui.shot("upgrade-fetch");
      await sleep(3000);
      check((await job()).state === "failed" && !(await job()).fetching, "没点之前自己不会去做，不花额度");
      await ui.invoke("studio_do", { id: "upgrade-work", action: { do: "delete" } });
      await ui.click('[data-lite-tab="chats"]');
    } else if (await ui.js(`Boolean(localStorage.getItem("upgrade-studio"))`)) throw new Error("更新后创作里的作品没了");
    await ui.click(`[data-chat-entry-id="group:${old.id}"]`);
    await until(() => has(ui, ".lite-mode-chip"), "打开旧群");
    await ui.shot("upgrade-after");
    for (const a of s.accounts) await ui.invoke("remove_account", { providerId: a.providerId, uuid: a.uuid });
    for (const g of s.groupChats) await ui.invoke("delete_group_chat", { groupId: g.id });
    for (const a of s.externalAgents) await ui.invoke("delete_external_agent", { id: a.id });
    for (const p of s.promptTemplates.filter((x) => !x.id.startsWith("builtin-"))) await ui.invoke("delete_prompt_template", { id: p.id });
    await ui.js(`["upgrade-check", "maam.desktop.chatOrder", "maam.desktop.pinnedIds", "upgrade-relay", "upgrade-studio"].forEach((k) => localStorage.removeItem(k))`);
  } else {
    console.log("::notice title=upgrade::没有上一版，跳过");
  }
} catch (err) {
  failed = err;
  console.log(`::error title=upgrade ${when}::${err.message}`);
  await ui?.shot(`upgrade-${when}-failed`).catch(() => {});
  console.log(await ui?.invoke("get_manager_state").then((s) => JSON.stringify(s.groupChats)).catch(String));
}
await stopApp();
if (stuck && !failed) {
  mkdirSync(join(worksFile, ".."), { recursive: true });
  writeFileSync(worksFile, JSON.stringify(stuck));
}
relay.kill();
closePolicy();
api.closeAllConnections();
api.close();
process.exit(failed ? 1 : 0);
