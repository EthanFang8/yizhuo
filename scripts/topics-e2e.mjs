// 私聊的旧话题：聊过 45 段，一段不丢，翻得到、搜得到、打得开，删要点两下，重开软件还在。
// 用法：node scripts/topics-e2e.mjs <一桌.exe>
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
const { check, has, open, stopApp, until } = await import(process.env.E2E_DRIVER ?? "./app-e2e.mjs");

const [appExe] = process.argv.slice(2);
const PORT = 8979;
const MANY = 45;
let down = false;
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (down) return req.socket.destroy();
    const said = JSON.parse(raw).messages.at(-1).content;
    const text = typeof said === "string" ? said : said.map((p) => p.text ?? "").join("");
    const n = text.match(/第(\d+)段/)?.[1] ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: n === "3" ? "暗号是蓝色大象" : `答${n}` } }] }));
  });
});
await new Promise((ok) => server.listen(PORT, "127.0.0.1", ok));

let ui = await open(appExe);
await ui.invoke("upsert_external_agent", {
  id: null, kind: "openai_api", name: "小旧", baseUrl: `http://127.0.0.1:${PORT}/v1`, apiKey: "k", model: "m", command: "", args: [],
  workdir: null, providerPreset: null, supportsVision: true, enableComputerUse: false,
});
const id = (await ui.invoke("get_manager_state")).externalAgents.find((e) => e.name === "小旧").id;
const who = { providerId: "api", uuid: id };
const chat = async () => (await ui.invoke("get_manager_state")).cueDirectChats.find((c) => c.accountUuid === id);
const idle = () => until(async () => (await chat())?.messages.at(-1)?.role === "assistant" && !/queued|sending|streaming/.test((await chat()).messages.at(-1).status), "答完", 20);

for (let n = 0; n < MANY; n++) {
  if (n) await ui.invoke("clear_direct_chat", who);
  await ui.invoke("send_direct_message", { ...who, content: `第${n}段聊点什么` });
  await idle();
}
check((await chat()).archivedTopics.length === MANY - 1, `聊了 ${MANY} 段，一段没丢`);
check((await chat()).archivedTopics.filter((x) => x.messages.length).length === 10, "只有最近十段带着正文，软件不会越用越重");

const openChat = async () => {
  await ui.js("location.reload()").catch(() => {});
  await sleep(2500);
  await ui.click("#settings-btn");
  await ui.click('[data-settings-tab="computer"]');
  await until(() => has(ui, "#lite-pc-member"), "设置打开了");
  await ui.js(`(() => { const s = document.querySelector("#lite-pc-member"); s.value = ${JSON.stringify(`api:${id}`)}; s.dispatchEvent(new Event("change")); })()`);
  await until(() => ui.js(`!document.querySelector("#lite-pc-on").disabled`), "选好了");
  if (!(await has(ui, "#lite-pc-go"))) await ui.click("#lite-pc-on");
  await until(() => has(ui, "#lite-pc-go"), "能去私聊");
  await ui.click("#lite-pc-go");
  await until(() => has(ui, "#direct-topics-toggle-btn"), "私聊打开了");
};
const rows = () => ui.js(`[...document.querySelectorAll("#direct-topic-list .direct-topic-item")].map((e) => e.innerText.replace(/\\s+/g, " "))`);
const search = (q) => ui.js(`(() => { const i = document.querySelector("#direct-topic-search"); i.focus(); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);

await openChat();
check((await ui.text("#direct-topics-toggle-btn")).includes(String(MANY - 1)), "按钮上写着有几段");
await ui.click("#direct-topics-toggle-btn");
let list = await rows();
check(list.length === 20 && list[0].includes(`第${MANY - 2}段`) && list.every((x) => x.includes("2 条")), "先列二十段，新的在前，都说得出有几条");
await ui.shot("topics-1");
await ui.click("[data-more-topics]");
await ui.click("[data-more-topics]");
list = await rows();
check(list.length === MANY - 1 && list.at(-1).includes("第0段"), "往下翻到最早那段");
await search("第12段");
check((await rows()).length === 1, "搜标题");
await search("蓝色大象");
await until(async () => (await rows()).length === 1 && (await rows())[0].includes("暗号是蓝色大象"), "搜聊过的话，光标还在", 8);
check(await ui.js(`document.activeElement?.id === "direct-topic-search"`), "搜的时候光标没跑");
await ui.shot("topics-2");
await ui.click("#direct-topic-list [data-switch-topic-id]");
await until(async () => (await ui.text("body")).includes("暗号是蓝色大象") && !(await has(ui, ".direct-topics-popover")), "打开了很早那段");
check((await chat()).messages.length === 2 && (await chat()).archivedTopics.length === MANY - 1, "打开旧的，别的还在");

await ui.click("#direct-topics-toggle-btn");
const gone = await ui.js(`document.querySelector("#direct-topic-list [data-delete-topic-id]").dataset.deleteTopicId`);
await ui.click("#direct-topic-list [data-delete-topic-id]");
await sleep(500);
check((await chat()).archivedTopics.length === MANY - 1 && (await rows())[0].includes("确定删"), "点一下只是问");
await ui.click("#direct-topic-list [data-delete-topic-id]");
await until(async () => !(await chat()).archivedTopics.some((x) => x.id === gone), "再点才删");
check((await chat()).archivedTopics.length === MANY - 2, "只删了那一段");

// 断网时说人话
await ui.click("#direct-topics-close-btn");
down = true;
server.closeAllConnections?.();
await new Promise((ok) => server.close(ok));
await ui.invoke("send_direct_message", { ...who, content: "断网了还在吗" });
await until(async () => (await chat()).messages.at(-1).status === "error", "没答成", 60);
await until(() => has(ui, ".group-error-box"), "看得到没答成");
const why = (await ui.text(".group-error-box")).trim();
check(/连不上|没回应|断了/.test(why) && !/[A-Za-z]{3,}/.test(why.replace("API", "")), `断网时说的是：${why.replace(/\s+/g, " ")}`);
await ui.shot("topics-3");

await stopApp();
ui = await open(appExe);
check((await chat()).archivedTopics.length === MANY - 2, "重开软件，旧话题都在");
await stopApp();
console.log("旧话题：都过了");
process.exit(0);
