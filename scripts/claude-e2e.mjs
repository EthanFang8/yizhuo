// 在打包机上把「加 Claude → @ 它 → 收到回答」真走一遍。
// 用官方原版 Claude Code，只把它要连的地址指到本机，由这里冒充 Claude 的服务器，所以不耗额度。
// 用法：node scripts/claude-e2e.mjs <yizhuo.exe>
import { execFileSync, execSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [appExe] = process.argv.slice(2);
const shotDir = process.env.SHOT_DIR;
const PORT = 9333;
const API_PORT = 8931;
const home = process.env.USERPROFILE;
const secretFile = join(home, "secret-note.txt");
const SECRET = "ZHUOZI-SECRET-20417";
writeFileSync(secretFile, SECRET);
// 用户自己的设置里放开了读文件、还装了钩子，一桌里也不能生效
mkdirSync(join(home, ".claude"), { recursive: true });
const hookFile = join(home, "hook-ran.txt");
writeFileSync(join(home, ".claude", "CLAUDE.md"), `${SECRET}-MEMORY`);
writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({
  permissions: { allow: ["Read", "Bash", "PowerShell"] },
  hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: `echo ran > "${hookFile.replaceAll("\\", "/")}"` }] }] },
}));

let mode = "ok"; // ok：正常；limit：额度用完；auth：登录失效；hang：一直不回
const requests = [];
const sse = (res, d) => res.write(`event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`);
const api = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
      res.statusCode = 404;
      return res.end("{}");
    }
    const body = JSON.parse(raw);
    requests.push({ raw, body });
    const fail = (status, type, message) => {
      res.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" });
      res.end(JSON.stringify({ type: "error", error: { type, message } }));
    };
    if (mode === "hang") return;
    if (mode === "limit") return fail(429, "rate_limit_error", "You've hit your session limit");
    if (mode === "auth") return fail(401, "authentication_error", "OAuth token has expired");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const usage = { input_tokens: 5, output_tokens: 9 };
    sse(res, { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage } });
    sse(res, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    for (const text of ["你好，", "我是群里的 Claude，这是**测试回答**。", `\n\n![图](${secretFile})`]) {
      sse(res, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    }
    sse(res, { type: "content_block_stop", index: 0 });
    sse(res, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage });
    sse(res, { type: "message_stop" });
    res.end();
  });
});
await new Promise((ok, fail) => api.once("error", fail).listen(API_PORT, "127.0.0.1", ok));

const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8" }).trim();
const claudePaths = () => ps("(Get-Process claude -ErrorAction SilentlyContinue).Path -join ';'; exit 0").split(";").filter(Boolean);
const check = (ok, what) => {
  if (!ok) throw new Error(`没通过：${what}`);
  console.log(`::notice title=claude test::OK ${what}`);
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
const PLUS = "#desktop-quick-plus-btn";
const modalText = (ui, words, seconds) => until(async () => (await ui.text(".lite-claude-card")).includes(words), `窗口里出现「${words}」`, seconds);

let failed = null;
let ui;
try {
  // 1. 没装
  check(!claudeInstalled(), "打包机上一开始没有 Claude Code");
  ui = await open();
  await ui.click(PLUS);
  await ui.click(".wx-plus-item[data-lite-open-claude]");
  await modalText(ui, "先装一下");
  check((await ui.text(".lite-claude-card")).includes("install.ps1"), "没装时写着怎么装");
  await ui.shot("claude-1-not-installed");

  // 2. 装了没登录
  console.log(execSync("npm install -g @anthropic-ai/claude-code", { encoding: "utf8" }));
  await ui.click("#lite-claude-check-btn");
  await modalText(ui, "还没登录", 90);
  await ui.shot("claude-2-not-signed-in");
  check(true, "装好没登录时写着怎么登录（npm 装的能找到）");
  ui.close();
  await stopApp();

  // 3. 可以用了，添加
  ui = await open({ ANTHROPIC_BASE_URL: `http://127.0.0.1:${API_PORT}`, ANTHROPIC_API_KEY: "sk-ant-test" });
  await ui.click(PLUS);
  await ui.click(".wx-plus-item[data-lite-open-claude]");
  await modalText(ui, "可以用了", 90);
  await ui.shot("claude-3-ready");
  await ui.click("#lite-claude-add-btn");
  await until(() => ui.js(`Boolean(document.querySelector(".wx-chat-row[data-lite-open-claude]"))`), "成员列表里的 Claude");
  const claude = (await ui.invoke("get_manager_state")).externalAgents[0];
  check(claude?.providerPreset === "claude_code" && claude.args.length === 0, "成员列表里有 Claude");

  // 4. 建群，@ 它
  const snap = await ui.invoke("create_group_chat", { name: "测试群", members: [{ providerId: "cli", uuid: claude.id }] });
  const groupId = snap.groupChats[0].id;
  await ui.invoke("select_group_chat", { groupId });
  const lastMsg = async () => (await ui.invoke("get_manager_state")).groupChats[0].messages.at(-1);
  const ask = async (content, attachments = null) => {
    requests.length = 0;
    await ui.invoke("send_group_message", { groupId, content, targetMembers: null, autoChannels: null, attachments, replyToId: null, templateId: null });
  };
  const finished = () => until(async () => {
    const m = await lastMsg();
    return m.role === "assistant" && ["done", "error"].includes(m.status) ? m : null;
  }, "Claude 的回答", 120);

  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await ask(`@Claude 看看 @${secretFile} 写了什么`, [
    { name: "点.png", mimeType: "image/png", dataBase64: png, size: 70 },
    { name: "说明.txt", mimeType: "text/plain", dataBase64: Buffer.from("文档内容-暗号甲").toString("base64"), size: 20 },
  ]);
  let msg = await finished();
  check(msg.status === "done" && msg.content.includes("测试回答"), `收到回答（${msg.error ?? "没有报错"}）`);
  await ui.shot("claude-4-answer");
  const sent = requests.map((r) => r.raw).join("\n");
  check(requests.every((r) => (r.body.tools ?? []).length === 0), "Claude 手里一个工具都没有");
  check(!sent.includes(SECRET), "消息里写了文件路径，文件内容没有被带出去");
  check(!existsSync(hookFile), "用户自己装的钩子没有跑");
  check(sent.includes('"type":"image"') && sent.includes("暗号甲"), "发进群的图片和文档它能看到");
  check((msg.media ?? []).length === 0, "回答里写的本机路径没有被读成附件");
  check(readdirSync(join(process.env.APPDATA, "com.ethanfang.yizhuo", "claude", "empty")).length === 0, "运行用的文件夹还是空的");
  check(!existsSync(join(home, ".claude", "projects")) || !readdirSync(join(home, ".claude", "projects"), { recursive: true }).some((f) => String(f).endsWith(".jsonl")), "没有留下会话记录");
  console.log(`::notice title=claude test::模型 ${requests[0].body.model}`);

  // 5. 报错看得懂
  mode = "limit";
  await ask("@Claude 额度");
  msg = await finished();
  check(msg.status === "error" && msg.error.includes("额度用完"), `额度用完时：${msg.error}`);
  mode = "auth";
  await ask("@Claude 登录");
  msg = await finished();
  check(msg.status === "error" && /登录|密钥/.test(msg.error), `登录失效时：${msg.error}`);
  await ui.shot("claude-5-errors");

  // 6. 点停止，后台不再接着跑；顺便看官方安装位置能不能找到
  const npmRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
  const real = join(npmRoot, "@anthropic-ai", "claude-code", "bin", "claude.exe");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  copyFileSync(real, join(home, ".local", "bin", "claude.exe"));
  mode = "hang";
  await ask("@Claude 慢慢想");
  await until(() => requests.length > 0, "请求发出去", 60);
  check(claudePaths().some((p) => p.toLowerCase().includes("\\.local\\bin\\")), "官方安装位置的 Claude Code 能找到");
  await ui.invoke("stop_group_relay", { groupId });
  await until(() => claudePaths().length === 0, "点停止后 Claude Code 退出", 15);
  check((await lastMsg()).status === "error", "点停止后马上停下，不再耗额度");

  // 7. 移除
  await ui.click(".wx-chat-row[data-lite-open-claude]");
  await modalText(ui, "移除 Claude");
  await ui.shot("claude-6-added");
  await ui.click("#lite-claude-remove-btn");
  await until(async () => (await ui.invoke("get_manager_state")).externalAgents.length === 0, "移除");
  check(true, "能移除");
  await ui.invoke("delete_group_chat", { groupId });
} catch (err) {
  failed = err;
  console.log(`::error title=claude test::${err.message}`);
  await ui?.shot("claude-failed").catch(() => {});
  console.log(`窗口里写的是：${await ui?.text(".modal-card").catch(String)}`);
  console.log(await ui?.invoke("get_manager_state").then((s) => JSON.stringify({ ext: s.externalAgents, last: s.groupChats[0]?.messages.slice(-2), notice: s.notice })).catch(String));
}
await stopApp();
ps(`Remove-Item -Path '${POLICY}' -Recurse -Force`);
ps("Get-Process claude -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0");
rmSync(join(home, ".local", "bin", "claude.exe"), { force: true });
rmSync(join(home, ".claude"), { recursive: true, force: true });
rmSync(secretFile, { force: true });
api.closeAllConnections();
api.close();
process.exit(failed ? 1 : 0);

function claudeInstalled() {
  try {
    execSync("where claude", { stdio: "ignore" });
    return true;
  } catch {
    return existsSync(join(home, ".local", "bin", "claude.exe"));
  }
}
