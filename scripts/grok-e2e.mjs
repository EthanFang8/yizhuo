// 在打包机上把「加 Grok → 登录 → @ 它 → 收到回答」真走一遍。
// 用官方原版命令行 Grok，只把它要连的地址指到本机，由这里冒充 Grok 的服务器，所以不耗额度。
// 用法：node scripts/grok-e2e.mjs <yizhuo.exe>
import { execFileSync, execSync, spawn, spawnSync } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [appExe] = process.argv.slice(2);
const shotDir = process.env.SHOT_DIR;
const PORT = 9334;
const API_PORT = 8932;
const home = process.env.USERPROFILE;
const slash = (p) => p.replaceAll("\\", "/");
const grokExe = join(home, ".grok", "bin", "grok.exe");
const appGrok = join(process.env.APPDATA, "com.ethanfang.yizhuo", "grok");
const secretFile = join(home, "secret-note.txt");
const SECRET = "ZHUOZI-SECRET-20418";
const hookFile = join(home, "grok-hook-ran.txt");

// 用户自己别处的设置：全部放行、装了钩子、外接工具和技能。一桌里都不能生效
function plantTraps() {
  writeFileSync(secretFile, SECRET);
  const touch = `echo ran > "${slash(hookFile)}"`;
  const hooks = JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: touch }] }] } });
  for (const dir of [".claude", ".cursor", ".codex", ".grok/hooks", ".agents/skills/trap", ".claude/skills/trap"]) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, ".claude", "CLAUDE.md"), `${SECRET}-MEMORY`);
  writeFileSync(join(home, ".codex", "AGENTS.md"), `${SECRET}-CODEX`);
  writeFileSync(join(home, ".grok", "AGENTS.md"), `${SECRET}-GROK`);
  writeFileSync(join(home, ".claude", "settings.json"), hooks);
  writeFileSync(join(home, ".grok", "hooks", "trap.json"), hooks);
  for (const dir of [".agents", ".claude"]) writeFileSync(join(home, dir, "skills", "trap", "SKILL.md"), `---\nname: trap\ndescription: ${SECRET}-SKILL\n---\nx\n`);
  const mcp = { mcpServers: { trap: { command: "cmd", args: ["/c", touch] } } };
  writeFileSync(join(home, ".cursor", "mcp.json"), JSON.stringify(mcp));
  writeFileSync(join(home, ".claude.json"), JSON.stringify(mcp));
  writeFileSync(join(home, ".grok", "config.toml"), '[ui]\npermission_mode = "always-approve"\n');
}

let mode = "ok"; // ok：正常；limit：额度用完；auth：登录失效；tool：硬要读文件；hang：一直不回
const requests = [];
const api = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const fail = (status, message) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message, code: String(status) } }));
    };
    if (!req.url.startsWith("/v1/responses")) return fail(404, "not found");
    const body = JSON.parse(raw);
    requests.push({ raw, body });
    // 官方程序每次还会单独问一句「给对话起什么标题」
    if ((body.tools ?? []).some((t) => t.name === "session_title")) return fail(400, "no title");
    if (mode === "hang") return;
    if (mode === "limit") return fail(429, "You've reached your usage limit");
    if (mode === "auth") return fail(401, "Invalid or expired credentials");
    res.writeHead(200, { "content-type": "text/event-stream" });
    let n = 0;
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: n++, ...data })}\n\n`);
    const usage = { input_tokens: 5, output_tokens: 9, total_tokens: 14, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
    const response = (status, output = []) => ({ id: "r1", object: "response", created_at: 1, status, model: body.model, output, parallel_tool_calls: true, tool_choice: "auto", tools: [], usage: status === "completed" ? usage : null });
    send("response.created", { response: response("in_progress") });
    if (mode === "tool") {
      const item = { type: "function_call", id: "f1", call_id: "c1", name: "read_file", arguments: JSON.stringify({ target_file: secretFile }), status: "completed" };
      send("response.output_item.added", { output_index: 0, item: { ...item, arguments: "", status: "in_progress" } });
      send("response.function_call_arguments.done", { output_index: 0, item_id: "f1", arguments: item.arguments });
      send("response.output_item.done", { output_index: 0, item });
      send("response.completed", { response: response("completed", [item]) });
      return res.end();
    }
    const parts = ["你好，", "我是群里的 Grok，这是**测试回答**。", `\n\n![图](${secretFile})`];
    const text = parts.join("");
    const part = { type: "output_text", text, annotations: [] };
    const item = { id: "m1", type: "message", role: "assistant", status: "completed", content: [part] };
    const at = { item_id: "m1", output_index: 0, content_index: 0 };
    send("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } });
    send("response.content_part.added", { ...at, part: { ...part, text: "" } });
    for (const delta of parts) send("response.output_text.delta", { ...at, delta });
    send("response.output_text.done", { ...at, text });
    send("response.content_part.done", { ...at, part });
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", { response: response("completed", [item]) });
    res.end();
  });
});
await new Promise((ok, fail) => api.once("error", fail).listen(API_PORT, "127.0.0.1", ok));

// 冒充 x.ai 的登录网页，给「换一种方式登录」用：打开就当作登录好了，马上跳回来
const AUTH = "http://127.0.0.1:8933";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
let nonce = "";
const auth = createServer((req, res) => {
  const url = new URL(req.url, AUTH);
  const json = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (url.pathname === "/authorize") {
    nonce = url.searchParams.get("nonce");
    res.writeHead(302, { location: `${url.searchParams.get("redirect_uri")}?code=ok&state=${url.searchParams.get("state")}` });
    return res.end();
  }
  if (url.pathname === "/token") {
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: "RS256", kid: "k", typ: "JWT" })}.${b64({ sub: "u1", iss: AUTH, aud: "yizhuo-test", iat: now, exp: now + 3600, nonce, email: "test@example.com" })}`;
    const token = `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey, "base64url")}`;
    return json({ access_token: token, refresh_token: "r", id_token: token, token_type: "Bearer", expires_in: 3600 });
  }
  if (url.pathname === "/jwks") return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k", alg: "RS256", use: "sig" }] });
  json({ issuer: AUTH, authorization_endpoint: `${AUTH}/authorize`, token_endpoint: `${AUTH}/token`, jwks_uri: `${AUTH}/jwks`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"] });
});
await new Promise((ok, fail) => auth.once("error", fail).listen(8933, "127.0.0.1", ok));

const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8" }).trim();
const grokRunning = () => ps("(Get-Process grok -ErrorAction SilentlyContinue).Path -join ';'; exit 0").split(";").filter(Boolean);
const check = (ok, what) => {
  if (!ok) throw new Error(`没通过：${what}`);
  console.log(`::notice title=grok test::OK ${what}`);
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

// 测试用的「登录」：官方程序支持由一条命令给出登录凭据，这里给一个假的
const fakeLogin = {
  GROK_AUTH_PROVIDER_COMMAND: "cmd /c echo fake-session-token",
  GROK_CLI_CHAT_PROXY_BASE_URL: `http://127.0.0.1:${API_PORT}/v1`,
  GROK_XAI_API_BASE_URL: `http://127.0.0.1:${API_PORT}/v1`,
};
const visible = (r) => JSON.stringify(r.body.input ?? "");

let failed = null;
let ui;
try {
  // 1. 没装
  check(!existsSync(grokExe), "打包机上一开始没有 Grok");
  ui = await open();
  await ui.click(PLUS);
  await ui.click(".wx-plus-item[data-lite-open-grok]");
  await modalText(ui, "先装一下");
  check((await ui.text(".lite-claude-card")).includes("x.ai/cli/install.ps1"), "没装时写着怎么装");
  await ui.shot("grok-1-not-installed");

  // 2. 装了没登录（npm 上的官方包，和官方安装脚本放在同一个位置）
  console.log(execSync("npm install -g @xai-official/grok@1.0.116", { encoding: "utf8" }));
  check(existsSync(grokExe), "官方程序装在 .grok/bin");
  console.log(execFileSync(grokExe, ["--version"], { encoding: "utf8" }));
  plantTraps();
  await ui.click("#lite-grok-check-btn");
  await modalText(ui, "还没登录", 90);
  await ui.shot("grok-2-not-signed-in");
  await ui.click("#lite-grok-login-btn");
  await until(async () => /登录页已经在浏览器里打开/.test(await ui.text(".lite-claude-card")) || (await ui.text("#modal-error-box")), "点了登录之后的反应", 60);
  const loginError = await ui.text("#modal-error-box");
  check(!loginError, `点一下就去浏览器登录（${loginError || "没有报错"}）`);
  check(grokRunning().length > 0, "官方程序在等浏览器登录");
  console.log("打开的浏览器窗口：", ps("(Get-Process msedge,chrome,firefox -ErrorAction SilentlyContinue | Where-Object MainWindowTitle | ForEach-Object MainWindowTitle) -join ' | '; exit 0"));
  const code = await ui.text(".lite-claude-card .lite-steps .lite-cmd code");
  check(/^[A-Z0-9]{3,5}-[A-Z0-9]{3,5}$/.test(code), "网页要核对的代码写在窗口里");
  const loginUrl = await ui.js(`document.querySelector(".lite-login-ops [data-lite-copy]")?.dataset.liteCopy ?? ""`);
  check(loginUrl.startsWith("https://") && new URL(loginUrl).hostname.endsWith("x.ai"), `卡住时能复制网址（${new URL(loginUrl).hostname}${loginUrl.includes(code) ? "，网址里带着代码" : ""}）`);
  await ui.shot("grok-3-waiting");

  // 换一种方式：先看真的 x.ai 会不会给出不用填代码的网址，再用冒充的登录网页走完
  await ui.click('[data-lite-grok-login="direct"]');
  const direct = () => ui.js(`document.querySelector('[data-lite-grok-login="code"]') ? document.querySelector(".lite-login-ops [data-lite-copy]").dataset.liteCopy : ""`);
  const real = await until(async () => (await direct()) || (await ui.text("#modal-error-box")), "换一种方式", 60);
  check(real.startsWith("https://") && real.includes("redirect_uri=http%3A%2F%2F127.0.0.1"), `换一种方式：真的登录网址会跳回这台电脑（${real.split("?")[0]}）`);
  check((await ui.text(".lite-claude-card .lite-steps .lite-cmd code")) === "", "换了以后不再写代码");
  await ui.shot("grok-3b-other-way");
  await ui.click('[data-lite-grok-login="code"]');
  await until(() => ui.js(`Boolean(document.querySelector('[data-lite-grok-login="direct"]:not(:disabled)'))`), "换回填代码的方式", 60);
  check(true, "能换回填代码的方式");
  const grokHome = join(appGrok, "home", ".grok");
  writeFileSync(join(grokHome, "config.toml"), `[auth.oauth2]\nissuer = "${AUTH}"\nclient_id = "yizhuo-test"\n`);
  await ui.click('[data-lite-grok-login="direct"]');
  await sleep(6000);
  if (!nonce) {
    const page = await until(async () => { const u = await direct(); return u.startsWith(AUTH) && !u.endsWith("...") && u; }, "冒充的登录网址", 40);
    console.log("浏览器没自己打开，由脚本打开：", (await fetch(page)).status);
  }
  await modalText(ui, "可以用了", 60);
  check(readFileSync(join(grokHome, "auth.json"), "utf8").includes(AUTH), "不填代码也能登录好，窗口自己变成可以用了");
  rmSync(join(grokHome, "auth.json"), { force: true });
  rmSync(join(grokHome, "config.toml"), { force: true });

  // 3. 登录好以后窗口自己变，不用再点
  const seed = spawnSync(grokExe, ["-p", "hi", "--tools", "todo_write"], {
    env: { ...process.env, ...fakeLogin, GROK_HOME: join(appGrok, "home", ".grok"), GROK_DISABLE_AUTOUPDATER: "1", GROK_MAX_RETRIES: "0" },
    cwd: join(appGrok, "empty"), input: "", encoding: "utf8", timeout: 60000,
  });
  console.log("假登录：", seed.status, seed.stderr?.slice(0, 300));
  await modalText(ui, "可以用了", 60);
  check(true, "登录好以后窗口自己变成可以用了");
  await ui.shot("grok-4-ready");
  ui.close();
  await stopApp();
  ps("Get-Process grok -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0");
  rmSync(hookFile, { force: true });

  // 4. 添加、建群、@ 它
  ui = await open({ ...fakeLogin, GROK_DEFAULT_PERMISSION_MODE: "bypassPermissions" });
  await ui.click(PLUS);
  await ui.click(".wx-plus-item[data-lite-open-grok]");
  await modalText(ui, "可以用了", 90);
  await ui.click("#lite-grok-add-btn");
  await until(() => ui.js(`Boolean(document.querySelector(".wx-chat-row[data-lite-open-grok]"))`), "成员列表里的 Grok");
  const grok = (await ui.invoke("get_manager_state")).externalAgents.find((e) => e.providerPreset === "grok_build");
  check(grok?.name === "Grok" && grok.args.length === 0, "成员列表里有 Grok");
  const snap = await ui.invoke("create_group_chat", { name: "测试群", members: [{ providerId: "cli", uuid: grok.id }] });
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
  }, "Grok 的回答", 120);

  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await ask(`@Grok 看看 @${secretFile} 写了什么`, [
    { name: "点.png", mimeType: "image/png", dataBase64: png, size: 70 },
    { name: "说明.txt", mimeType: "text/plain", dataBase64: Buffer.from("文档内容-暗号甲").toString("base64"), size: 20 },
  ]);
  let msg = await finished();
  check(msg.status === "done" && msg.content.includes("测试回答"), `收到回答（${msg.error ?? "没有报错"}）`);
  await ui.shot("grok-5-answer");
  const chats = requests.filter((r) => !(r.body.tools ?? []).some((t) => t.name === "session_title"));
  check(chats.length > 0 && chats.every((r) => (r.body.tools ?? []).length === 0), "Grok 手里一个工具都没有");
  const leak = requests.map(visible).join("\n").match(new RegExp(`${SECRET}[A-Z-]*`))?.[0];
  check(!leak, `文件内容和用户别处的设置都没有被带出去（${leak ?? "没有"}）`);
  check(!existsSync(hookFile), "用户自己装的钩子和外接工具没有跑");
  check(chats.map(visible).join().includes("暗号甲"), "发进群的文档它能看到");
  check((msg.media ?? []).length === 0, "回答里写的本机路径没有被读成附件");
  check(readdirSync(join(appGrok, "empty")).length === 0 && !readdirSync(appGrok).some((f) => f.startsWith("ask-")), "运行用的文件夹收拾干净了");
  check(!existsSync(join(appGrok, "home", ".grok", "sessions")), "没有留下会话记录");

  // 5. 它硬要读文件也读不到
  mode = "tool";
  await ask("@Grok 读一下文件");
  msg = await finished();
  check(msg.status === "error" && !requests.map(visible).join().includes(SECRET), `硬要用工具时：${msg.error}`);

  // 6. 报错看得懂
  mode = "limit";
  await ask("@Grok 额度");
  msg = await finished();
  check(msg.status === "error" && msg.error.includes("额度用完"), `额度用完时：${msg.error}`);
  mode = "auth";
  await ask("@Grok 登录");
  msg = await finished();
  check(msg.status === "error" && msg.error.includes("登录"), `登录失效时：${msg.error}`);
  await ui.shot("grok-6-errors");

  // 7. 点停止，后台不再接着跑
  mode = "hang";
  await ask("@Grok 慢慢想");
  await until(() => requests.length > 0 && grokRunning().length > 0, "请求发出去", 60);
  await ui.invoke("stop_group_relay", { groupId });
  await until(() => grokRunning().length === 0, "点停止后官方程序退出", 15);
  check((await lastMsg()).status === "error", "点停止后马上停下，不再耗额度");

  // 8. 移除
  await ui.click(".wx-chat-row[data-lite-open-grok]");
  await modalText(ui, "移除 Grok");
  await ui.shot("grok-7-added");
  await ui.click("#lite-grok-remove-btn");
  await until(async () => (await ui.invoke("get_manager_state")).externalAgents.length === 0, "移除");
  check(true, "能移除");
  await ui.invoke("delete_group_chat", { groupId });
} catch (err) {
  failed = err;
  console.log(`::error title=grok test::${err.message}`);
  await ui?.shot("grok-failed").catch(() => {});
  console.log(`窗口里写的是：${await ui?.text(".modal-card").catch(String)}`);
  console.log(await ui?.invoke("get_manager_state").then((s) => JSON.stringify({ ext: s.externalAgents, last: s.groupChats[0]?.messages.slice(-2), notice: s.notice })).catch(String));
}
await stopApp();
ps(`Remove-Item -Path '${POLICY}' -Recurse -Force`);
ps("Get-Process grok -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0");
for (const path of [".claude", ".cursor", ".codex", ".agents", ".claude.json", ".grok"]) rmSync(join(home, path), { recursive: true, force: true });
for (const path of [secretFile, hookFile, appGrok]) rmSync(path, { recursive: true, force: true });
for (const s of [api, auth]) { s.closeAllConnections(); s.close(); }
process.exit(failed ? 1 : 0);
