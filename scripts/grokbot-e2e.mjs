// 在打包机上把「加 Grokbot → @ 它 → 收到回答」真走一遍。
// 中转是 relay/ 里要部署的那一份，在本机按 wrangler.jsonc 模拟；Grokbot 由测试冒充，不耗额度。
// 用法：npm install -g wrangler@4 && node scripts/grokbot-e2e.mjs <yizhuo.exe>
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockGrokbot } from "../relay/test/mock-grokbot.mjs";
import { startRelay } from "../relay/test/relay.test.mjs";

const [appExe] = process.argv.slice(2);
const shotDir = process.env.SHOT_DIR;
const PORT = 9333;
const CODE = "test-code-1234567";

const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8" }).trim();
const check = (ok, what) => {
  if (!ok) throw new Error(`没通过：${what}`);
  console.log(`::notice title=grokbot test::OK ${what}`);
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

const relay = await startRelay(8799, CODE);
const bot = await startMockGrokbot(8798, relay.base);
const relayAddress = `${relay.base}/#${CODE}`;

const POLICY = "HKLM:/SOFTWARE/Policies/Microsoft/Edge/WebView2/AdditionalBrowserArguments";
ps(`New-Item -Path '${POLICY}' -Force | Out-Null; Set-ItemProperty -Path '${POLICY}' -Name 'yizhuo.exe' -Value '--remote-debugging-port=${PORT} --remote-allow-origins=*'`);
const stopApp = async () => {
  ps("Get-Process yizhuo -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0");
  await sleep(3000);
};

async function open() {
  spawn(appExe, [], { detached: true, stdio: "ignore" }).unref();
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
  const q = JSON.stringify;
  const ui = {
    js,
    text: (sel) => js(`document.querySelector(${q(sel)})?.textContent?.trim() ?? ""`),
    click: (sel) => until(() => js(`(() => { const e = document.querySelector(${q(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`), `按钮 ${sel}`),
    fill: (sel, value) => js(`(() => { const e = document.querySelector(${q(sel)}); e.value = ${q(value)}; e.dispatchEvent(new Event("input", { bubbles: true })); })()`),
    invoke: (cmd, args = {}) => js(`window.__TAURI_INTERNALS__.invoke(${q(cmd)}, ${q(args)})`),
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

const PLUS = "#desktop-quick-plus-btn";
const ROW = ".wx-chat-row[data-lite-open-grokbot]";
let failed = null;
let ui;
try {
  // 1. 打开窗口，填错的先拦住
  ui = await open();
  await ui.click(PLUS);
  await ui.shot("grokbot-0-menu");
  await ui.click(".wx-plus-item[data-lite-open-grokbot]");
  await until(() => ui.text("#lite-grokbot-copy"), "添加窗口");
  check(await ui.js(`document.querySelector("#lite-grokbot-copy").disabled`), "没填中转地址时不能复制那段话");
  await ui.shot("grokbot-1-empty");
  await ui.fill("#lite-grokbot-relay", relayAddress);
  check(!(await ui.js(`document.querySelector("#lite-grokbot-copy").disabled`)), "填了中转地址就能复制");
  await ui.js(`navigator.clipboard.writeText = async (x) => { window.__copied = x; }`);
  await ui.click("#lite-grokbot-copy");
  const recipe = await until(() => ui.js("window.__copied"), "复制出来的话");
  check(recipe.includes(`"${relay.base}/r/REPLY_ID"`) && !recipe.includes(CODE), "那段话里有交回的网址，没有带出口令");
  await ui.fill("#lite-grokbot-url", `${bot.base}/ok`);
  await ui.fill("#lite-grokbot-key", "Authorization: Bearer bad-key");
  await ui.click("#lite-grokbot-add-btn");
  await until(async () => (await ui.text("#modal-error-box")).includes("不认这个密钥"), "密钥不对的提示");
  check((await ui.invoke("get_manager_state")).externalAgents.length === 0, "密钥不对时没有加进去");
  await ui.shot("grokbot-2-wrong-key");

  // 2. 填对，试一下，加进来
  await ui.fill("#lite-grokbot-key", "Authorization: Bearer good-key");
  await ui.click("#lite-grokbot-add-btn");
  await until(() => ui.js(`Boolean(document.querySelector(${JSON.stringify(ROW)}))`), "成员列表里的 Grokbot");
  let snap = await ui.invoke("get_manager_state");
  const member = snap.externalAgents[0];
  check(member.kind === "grok_bot" && member.apiKey === "good-key", "试通后加进了成员列表");

  // 3. 建群，@ 它
  snap = await ui.invoke("create_group_chat", { name: "测试群", members: [{ providerId: "grokbot", uuid: member.id }] });
  const groupId = snap.groupChats[0].id;
  await ui.invoke("select_group_chat", { groupId });
  const messages = async () => (await ui.invoke("get_manager_state")).groupChats[0].messages;
  const ask = (content, attachments = null) =>
    ui.invoke("send_group_message", { groupId, content, targetMembers: null, autoChannels: null, attachments, replyToId: null, templateId: null });
  const finished = () => until(async () => {
    const m = (await messages()).at(-1);
    return m.role === "assistant" && ["done", "error"].includes(m.status) ? m : null;
  }, "Grokbot 的回答", 60);
  bot.seen.length = 0;
  await ask("@Grokbot 帮我看看这句话通不通", [
    { name: "说明.txt", mimeType: "text/plain", dataBase64: Buffer.from("附件里的暗号甲").toString("base64"), size: 20 },
  ]);
  let msg = await finished();
  check(msg.status === "done" && msg.content.includes("第二行 👋"), `回答回到群里（${msg.error ?? "没有报错"}）`);
  const sent = bot.seen.find((s) => s.body)?.body;
  check(sent.message.includes("这句话通不通") && /^[0-9a-f]{32}$/.test(sent.reply_id), "问题和编号发过去了");
  check(sent.message.includes("说明.txt") && !sent.message.includes("暗号甲"), "附件只提到名字，内容没有发出去");
  check(Object.keys(sent).sort().join() === "message,reply_id", "没有多发别的");
  await sleep(1500);
  const again = await fetch(`${relay.base}/r/${sent.reply_id}`, { method: "POST", body: "冒充的" });
  check(again.status === 404, "取走后中转上已经删掉，也不能再塞假回答");
  await ui.click("[data-select-group-id]").catch(() => {});
  await ui.shot("grokbot-3-answer");

  // 4. 报错看得懂，点停止马上停
  const edit = (path) => ui.invoke("upsert_external_agent", {
    id: member.id, kind: "grok_bot", name: "Grokbot", baseUrl: `${bot.base}/${path}`, apiKey: "good-key", model: "", command: relayAddress,
    args: [], workdir: null, providerPreset: null, supportsVision: false, enableComputerUse: false,
  });
  await edit("busy");
  await ask("@Grokbot 忙吗");
  msg = await finished();
  check(msg.status === "error" && msg.error.includes("太多"), `叫得太多时：${msg.error}`);
  await edit("silent");
  await ask("@Grokbot 慢慢想");
  await until(() => bot.seen.some((s) => s.path === "silent"), "请求发出去");
  await ui.shot("grokbot-4-waiting");
  await ui.invoke("stop_group_relay", { groupId });
  await until(async () => (await messages()).at(-1).status === "error", "停止", 10);
  await edit("ok");
  await ask("@Grokbot 再来");
  msg = await finished();
  check(msg.status === "done", "停止后马上能再问");

  // 5. 重开还在，点成员能改，能移除
  ui.close();
  await stopApp();
  ui = await open();
  await ui.click(ROW);
  await until(async () => (await ui.text(".lite-claude-card")).includes("已经加好了"), "再打开窗口");
  check((await ui.js(`document.querySelector("#lite-grokbot-relay").value`)) === relayAddress, "重开后设置还在");
  await ui.shot("grokbot-5-added");
  await ui.click("#lite-grokbot-remove-btn");
  await until(async () => (await ui.invoke("get_manager_state")).externalAgents.length === 0, "移除");
  check(true, "能移除");
} catch (err) {
  failed = err;
  console.log(`::error title=grokbot test::${err.message}`);
  await ui?.shot("grokbot-failed").catch(() => {});
  console.log(`窗口里写的是：${await ui?.text(".modal-card").catch(String)}`);
  console.log(await ui?.invoke("get_manager_state").then((s) => JSON.stringify({ last: s.groupChats[0]?.messages.slice(-2), notice: s.notice })).catch(String));
  console.log(JSON.stringify(bot.seen.slice(-5)));
}
await stopApp();
ps(`Remove-Item -Path '${POLICY}' -Recurse -Force`);
bot.stop();
relay.stop();
await sleep(1000);
process.exit(failed ? 1 : 0);
