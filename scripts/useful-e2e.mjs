// 在打包机上把「总结、常用话、谁收不到文件」在装好的软件里真点一遍。
// 群里的成员是本机冒充的 API 成员，不登录任何账号，不耗额度。
// 用法：node scripts/useful-e2e.mjs <yizhuo.exe>
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [appExe] = process.argv.slice(2);
const shotDir = process.env.SHOT_DIR;
const PORT = 9333;
const API_PORT = 8932;

const ANSWERS = {
  gong: "我建议去**宜兰**：周六早上坐火车，下午逛传艺中心，周日去礁溪泡脚。两天一夜大概 6,000 元。",
  bei: "我觉得**北投**更省事，坐捷运就到，周日上午还能去阳明山。两个人 3,000 元够了。要不要过夜，得你来定。",
  zhu: "查了天气，周日下午宜兰有雨。去宜兰的话把户外的放在周六。",
};
const SUMMARY = "**结论**：周末去近的地方，户外排在周六。\n\n**说法不一样**：\n- 工作号说去宜兰，约 6,000 元\n- 备用号说去北投，约 3,000 元\n\n**要你拍板**：去宜兰过一夜，还是北投当天来回？\n\n**接着做**：你定了以后，工作号排行程。";
let mode = "ok"; // hang：先不回，看是不是同时问的；fail：报错
let release = () => {};
const requests = [];
const api = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    const body = JSON.parse(raw || "{}");
    const text = JSON.stringify(body.messages ?? []);
    requests.push({ model: body.model, text });
    if (mode === "hang") await new Promise((ok) => { const prev = release; release = () => { prev(); ok(); }; });
    if (mode === "fail") {
      res.writeHead(500, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "测试故意报错" } }));
    }
    const content = text.includes("[用户的问题]") ? SUMMARY : ANSWERS[body.model];
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
});
await new Promise((ok, fail) => api.once("error", fail).listen(API_PORT, "127.0.0.1", ok));

const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8" }).trim();
const check = (ok, what) => {
  if (!ok) throw new Error(`没通过：${what}`);
  console.log(`::notice title=useful test::OK ${what}`);
};
async function until(fn, what, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error(`等不到：${what}`);
    await sleep(400);
  }
}

const POLICY = "HKLM:/SOFTWARE/Policies/Microsoft/Edge/WebView2/AdditionalBrowserArguments";
ps(`New-Item -Path '${POLICY}' -Force | Out-Null; Set-ItemProperty -Path '${POLICY}' -Name 'yizhuo.exe' -Value '--remote-debugging-port=${PORT} --remote-allow-origins=*'`);
const stopApp = async () => {
  ps("Get-Process yizhuo -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0");
  await sleep(3000);
};

async function open(env = {}) {
  spawn(appExe, [], { detached: true, stdio: "ignore", env: { ...process.env, ...env } }).unref();
  const target = await until(async () => {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    return list.find((t) => t.type === "page" && t.url.includes("tauri.localhost"));
  }, "主窗口");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  };
  const send = (method, params = {}) => new Promise((ok, fail) => {
    const n = ++id;
    const timer = setTimeout(() => fail(new Error(`${method} 没有回应`)), 40000);
    waiting.set(n, (msg) => { clearTimeout(timer); ok(msg); });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const js = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 600));
    return r.result?.result?.value;
  };
  const ui = {
    js,
    text: (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.textContent?.trim() ?? ""`),
    click: (sel) => until(() => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`), `按钮 ${sel}`),
    invoke: (cmd, args = {}) => js(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`),
    shot: async (name) => {
      if (!shotDir) return;
      await sleep(600);
      const r = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
      if (r?.result?.data) writeFileSync(join(shotDir, `${name}.png`), Buffer.from(r.result.data, "base64"));
      if (process.env.SHOT_LOG) {
        const j = await send("Page.captureScreenshot", { format: "jpeg", quality: 55 }).catch(() => null);
        for (const part of j?.result?.data?.match(/.{1,3000}/g) ?? []) console.log(`@@${name}@@${part}`);
      }
    },
    close: () => ws.close(),
  };
  await until(() => js(`Boolean(document.querySelector("#settings-btn"))`), "主界面");
  await js(`localStorage.setItem("maam_language", "zh-CN")`);
  if ((await js("document.documentElement.lang")) !== "zh-CN") {
    await js("location.reload()").catch(() => {});
    await sleep(3000);
    await until(() => js(`Boolean(document.querySelector("#settings-btn")) && document.documentElement.lang === "zh-CN"`), "中文界面");
  }
  return ui;
}
const q = JSON.stringify;
const has = (ui, sel) => ui.js(`Boolean(document.querySelector(${q(sel)}))`);
const type = (ui, sel, value) => until(() => ui.js(`(() => { const e = document.querySelector(${q(sel)}); if (!e) return false; e.focus(); e.value = ${q(value)}; e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`), `输入框 ${sel}`);
const INPUT = "#group-chat-input";
const pickFile = (ui, name, mime, mb) => ui.js(`(() => {
  const e = document.querySelector("#group-file-input"), d = new DataTransfer();
  d.items.add(new File([new Uint8Array(${mb} * 1024 * 1024)], ${q(name)}, { type: ${q(mime)} }));
  e.files = d.files; e.dispatchEvent(new Event("change", { bubbles: true }));
})()`);

let failed = null;
let ui;
try {
  ui = await open();
  const addAgent = (name, model) => ui.invoke("upsert_external_agent", {
    id: null, kind: "openai_api", name, baseUrl: `http://127.0.0.1:${API_PORT}/v1`, apiKey: "test", model,
    command: "", args: [], workdir: null, providerPreset: null, supportsVision: false, enableComputerUse: false,
  });
  await addAgent("工作号", "gong");
  await addAgent("备用号", "bei");
  await addAgent("小助手", "zhu");
  await ui.invoke("upsert_external_agent", {
    id: null, kind: "local_cli", name: "Claude", baseUrl: "", apiKey: "", model: "",
    command: "claude", args: [], workdir: null, providerPreset: "claude_code", supportsVision: false, enableComputerUse: false,
  });
  const agents = (await ui.invoke("get_manager_state")).externalAgents;
  const key = (name) => { const a = agents.find((x) => x.name === name); return { providerId: a.kind === "local_cli" ? "cli" : "api", uuid: a.id }; };
  const snap = await ui.invoke("create_group_chat", { name: "周末去哪玩", members: ["工作号", "备用号", "小助手", "Claude"].map(key) });
  const groupId = snap.groupChats[0].id;
  await ui.invoke("select_group_chat", { groupId });
  await ui.js("location.reload()").catch(() => {});
  await sleep(3000);
  await until(() => has(ui, INPUT), "群聊界面");
  const group = async () => (await ui.invoke("get_manager_state")).groupChats[0];

  // 1. 同时 @ 三个，是一起问还是排队
  check(!(await has(ui, "[data-lite-summarize]")), "没人回答时没有「总结」");
  mode = "hang";
  await type(ui, INPUT, "@工作号 @备用号 @小助手 周末想出去玩两天，去哪好？");
  await ui.click("#group-send-btn");
  await until(() => requests.length === 3, "三个成员都开始想", 30);
  check(true, "同时 @ 三个人，三个一起开始，没有排队");
  check(!(await has(ui, "[data-lite-summarize]")), "还没答完时没有「总结」");
  mode = "ok";
  await ui.js(`document.querySelector(${q(INPUT)}).focus()`);
  release();

  // 2. 总结
  await until(() => has(ui, "[data-lite-summarize]"), "答完后出现「总结」", 30);
  check(true, "三个都答完，出现「总结」");
  await ui.shot("useful-1-round-done");
  await ui.click('[data-lite-panel="who"]');
  await ui.shot("useful-2-who");
  await ui.click(`[data-lite-summary-by="api:${key("小助手").uuid}"]`);
  check((await ui.text(".lite-summary-who")).includes("小助手"), "能换人来总结");
  requests.length = 0;
  mode = "fail";
  await ui.click("[data-lite-summarize]");
  await until(async () => (await group()).messages.at(-1).status === "error", "总结失败");
  await until(() => has(ui, "[data-lite-summarize]"), "失败后还能再点「总结」");
  check(true, "总结失败时，还能换人再来");
  await ui.click('[data-lite-panel="who"]');
  await ui.click(`[data-lite-summary-by="api:${key("备用号").uuid}"]`);
  requests.length = 0;
  mode = "ok";
  await ui.click("[data-lite-summarize]");
  const done = await until(async () => { const m = (await group()).messages.at(-1); return m.status === "done" ? m : null; }, "总结写好", 60);
  await sleep(1500);
  check(requests.length === 1 && requests[0].model === "bei", "只问了一个成员，就是选中的那个");
  check(["去**宜兰**", "**北投**更省事", "周日下午宜兰有雨"].every((s) => requests[0].text.includes(s)), "三个人的回答都带给它了");
  check(!requests[0].text.includes("接力标记说明"), "总结时不会再叫别人");
  check(done.content.includes("要你拍板") && done.senderName === "备用号", "总结发在群里，写着是谁总结的");
  await until(async () => (await ui.text(".lite-summary-pill")) === "总结", "消息上有「总结」标记");
  check(!(await has(ui, "[data-lite-summarize]")), "总结过就不再出现「总结」");
  await ui.shot("useful-3-summary");
  requests.length = 0;
  await type(ui, INPUT, "@工作号 那就去宜兰，排一下行程");
  await ui.click("#group-send-btn");
  await until(() => requests.length === 1, "下一轮的问题");
  check(requests[0].text.includes("户外排在周六") && requests[0].text.includes("你定了以后，工作号排行程"), "下一轮的成员看得到整段总结");
  await until(async () => (await group()).messages.at(-1).status === "done", "下一轮答完");

  // 3. 常用话
  await ui.click('[data-lite-panel="phrases"]');
  await type(ui, "#lite-phrase-input", "每人一句话，先说结论。");
  await ui.click("[data-lite-phrase-save]");
  await until(() => has(ui, "[data-lite-phrase-use]"), "存好的常用话");
  // 存好以后输入框会清空，等它清完再打下一句
  await until(() => ui.js(`document.querySelector("#lite-phrase-input")?.value === "" && !document.querySelector("[data-lite-phrase-save]").textContent.includes("中")`), "第一句存完");
  await sleep(500);
  await type(ui, "#lite-phrase-input", "别重复别人说过的，只说不一样的地方。");
  await ui.click("[data-lite-phrase-save]");
  await until(() => ui.js(`document.querySelectorAll("[data-lite-phrase-use]").length === 2`), "第二句");
  await ui.shot("useful-4-phrases");
  const before = (await group()).messages.length;
  await ui.click("[data-lite-phrase-use]");
  check((await ui.js(`document.querySelector(${q(INPUT)}).value`)) === "每人一句话，先说结论。", "点一下填进输入框");
  await sleep(1000);
  check((await group()).messages.length === before, "只是填进去，没有发出去");
  await ui.click('[data-lite-panel="phrases"]');
  check((await ui.js(`document.querySelector("#lite-phrase-input").value`)) === "", "已经存过的话不会再帮你填一遍");
  await ui.click('[data-lite-phrase-edit]:not([data-lite-phrase-edit=""])');
  await type(ui, "#lite-phrase-input", "每人两句话，先说结论。");
  await ui.click("[data-lite-phrase-save]");
  await until(async () => (await ui.text("[data-lite-phrase-use]")) === "每人两句话，先说结论。", "改好的话");
  check(true, "能改");
  await ui.click('.lite-phrase-row:last-child [data-lite-phrase-ask-delete]');
  await ui.click("[data-lite-phrase-delete]");
  await until(() => ui.js(`document.querySelectorAll("[data-lite-phrase-use]").length === 1`), "删掉一句");
  check(true, "能删，删之前会再问一次");
  await ui.click('.wx-drawer-close[data-lite-panel=""]');

  // 4. 谁收不到文件
  await type(ui, INPUT, "@全体成员 看看这个");
  await pickFile(ui, "旅行.mp4", "video/mp4", 2);
  await until(async () => (await ui.text(".lite-file-note")).includes("Claude 收不到「旅行.mp4」"), "写明 Claude 收不到");
  check(!(await ui.text("#lite-file-notes")).includes("工作号"), `选文件时写明谁收不到：${await ui.text("#lite-file-notes")}`);
  await ui.shot("useful-5-file-note");
  await type(ui, INPUT, "@工作号 看看这个");
  await until(async () => (await ui.text("#lite-file-notes")) === "", "换成收得到的人，提醒就没了");
  check(true, "改成只 @ 收得到的人，提醒马上消失");
  await pickFile(ui, "大片.mp4", "video/mp4", 60);
  await until(() => ui.js(`document.body.textContent.includes("最大 50MB")`), "太大的提示");
  check((await ui.js(`document.querySelectorAll("[data-remove-group-attach-idx]").length`)) === 1, "谁都收不到的大文件加不进来，并写明上限");
  await ui.shot("useful-6-too-big");
  await ui.click("[data-remove-group-attach-idx]");

  // 5. 图片和文件转给别人
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const plan = `${"行程".repeat(1500)}暗号乙`;
  await ui.invoke("send_group_message", {
    groupId, content: "@工作号", targetMembers: null, autoChannels: null, replyToId: null, templateId: null,
    attachments: [
      { name: "海报.png", mimeType: "image/png", dataBase64: PNG, size: 70 },
      { name: "行程.md", mimeType: "text/markdown", dataBase64: Buffer.from(plan).toString("base64"), size: plan.length },
    ],
  });
  await until(async () => (await group()).messages.at(-1).status === "done", "带图片和文件的那条答完");
  const sent = async () => (await group()).messages.findLast((m) => m.media?.length);
  const files = (await sent()).media.map((m) => m.localPath);
  await until(() => has(ui, `[data-lite-forward="cache:${files[0]}"]`), "图片下面的「转发」");
  requests.length = 0;
  for (const f of files) await ui.click(`[data-lite-forward="cache:${f}"]`);
  await until(() => ui.js(`document.querySelectorAll("[data-remove-group-attach-idx]").length === 2`), "放进输入框");
  await ui.shot("useful-8-forward");
  await type(ui, INPUT, "@备用号 看看这两个");
  await ui.click("#group-send-btn");
  await until(() => requests.length === 1, "转发的消息发出去");
  check(requests[0].model === "bei" && requests[0].text.includes(PNG) && requests[0].text.includes("暗号乙"), "转发的图片和长文档，对方都完整收到了");
  await until(async () => (await group()).messages.at(-1).status === "done", "转发那条答完");
  check((await sent()).media.map((m) => m.localPath).join() === files.join(), "转发不会再存一份");
  const picture = (await group()).messages.find((m) => m.media?.length);
  requests.length = 0;
  await ui.click(`[data-quote-group-msg-id="${picture.id}"]`);
  await type(ui, INPUT, "@小助手 照这个写一句");
  await ui.click("#group-send-btn");
  await until(() => requests.length === 1, "引用的消息发出去");
  check(requests[0].model === "zhu" && requests[0].text.includes(PNG), "引用带图的消息，图跟着过去");
  await until(async () => (await group()).messages.at(-1).status === "done", "引用那条答完");
  requests.length = 0;
  await type(ui, INPUT, "@备用号 明天几号");
  await ui.click("#group-send-btn");
  await until(() => requests.length === 1, "普通消息发出去");
  check(!requests[0].text.includes(PNG), "没引用也没转发时，不会乱带图片");
  await until(async () => (await group()).messages.at(-1).status === "done", "普通消息答完");
  await ui.shot("useful-9-quote");

  // 6. 重开还在，英文繁体也有字
  ui.close();
  await stopApp();
  ui = await open();
  // 重开后停在首页，要先点一下群
  const enterGroup = async () => {
    await until(() => has(ui, `[data-select-group-id="${groupId}"]`), "重开后的群列表");
    if (!(await has(ui, '[data-lite-panel="phrases"]'))) await ui.click(`[data-select-group-id="${groupId}"]`);
    await until(() => has(ui, '[data-lite-panel="phrases"]'), "重开后的群聊");
  };
  await enterGroup();
  await ui.click('[data-lite-panel="phrases"]');
  check((await ui.text("[data-lite-phrase-use]")) === "每人两句话，先说结论。", "重开软件，常用话还在");
  check((await ui.text(".lite-summary-pill")) === "总结", "重开软件，总结的标记还在");
  for (const [lang, word] of [["zh-TW", "常用話"], ["en", "Saved lines"]]) {
    await ui.js(`localStorage.setItem("maam_language", ${q(lang)}); location.reload()`).catch(() => {});
    await sleep(3000);
    await enterGroup();
    await until(async () => (await ui.text('[data-lite-panel="phrases"]')) === word, `${lang} 的常用话`);
    await ui.click('[data-lite-panel="phrases"]');
    await ui.shot(`useful-7-${lang}`);
    check(true, `${lang} 有字`);
  }
  await ui.js(`localStorage.setItem("maam_language", "zh-CN")`);
  await ui.invoke("delete_group_chat", { groupId });
  for (const a of agents) await ui.invoke("delete_external_agent", { id: a.id });
} catch (err) {
  failed = err;
  console.log(`::error title=useful test::${err.message}`);
  await ui?.shot("useful-failed").catch(() => {});
  console.log(await ui?.text(".group-chat-stage").catch(String));
  console.log(await ui?.invoke("get_manager_state").then((s) => JSON.stringify({ notice: s.notice, ext: s.externalAgents.length, last: s.groupChats[0]?.messages.slice(-3) })).catch(String));
}
await stopApp();
ps(`Remove-Item -Path '${POLICY}' -Recurse -Force`);
api.closeAllConnections();
api.close();
process.exit(failed ? 1 : 0);
