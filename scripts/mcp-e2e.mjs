// 在装好的软件里真接一遍 Codex 和 Claude Code：打开开关、点「接上」、让两个官方命令行真的来问一句。
// 一桌里的成员、Claude 和 OpenAI 的服务器都由本机冒充，不登录、不耗额度。
// 用法：node scripts/mcp-e2e.mjs <yizhuo.exe>（先装好 @openai/codex 和 @anthropic-ai/claude-code）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const { check, closePolicy, has, open, stopApp, until } = await import(process.env.E2E_DRIVER ?? "./app-e2e.mjs");

const [appExe] = process.argv.slice(2);
const home = process.env.USERPROFILE || homedir();
const work = mkdtempSync(join(tmpdir(), "yizhuo-mcp-"));
const MINE = '# 我自己的设置\nmodel = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "docs-server"\nenabled = false\n';
const codexFile = join(home, ".codex", "config.toml");
mkdirSync(join(home, ".codex"), { recursive: true });
writeFileSync(codexFile, MINE);
if (!existsSync(join(home, ".claude.json"))) writeFileSync(join(home, ".claude.json"), '{"hasCompletedOnboarding":true}');

const listen = (port, handle) => new Promise((ok, fail) => {
  const s = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => handle(req, res, raw ? JSON.parse(raw) : {}));
  });
  s.once("error", fail).listen(port, "127.0.0.1", () => ok(s));
});

// 一桌里的两个成员
const asked = [];
await listen(8941, async (_req, res, body) => {
  const text = JSON.stringify(body.messages ?? []);
  const one = { model: body.model, text, from: Date.now() };
  asked.push(one);
  await sleep(text.includes("慢慢答") ? 1500 : 200);
  one.to = Date.now();
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { content: `${body.model}答好了第${asked.length}句` } }] }));
});

// 冒充 Claude：第一次叫它用一桌，拿到结果就说完
const claudeSaw = { tools: [], result: "" };
await listen(8942, (req, res, body) => {
  if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) return res.writeHead(404).end("{}");
  const tools = (body.tools ?? []).map((t) => t.name).filter((n) => n.includes("yizhuo"));
  if (tools.length) claudeSaw.tools = tools;
  const last = body.messages.at(-1);
  const got = Array.isArray(last?.content) && last.content.find((c) => c.type === "tool_result");
  if (got) claudeSaw.result = JSON.stringify(got.content);
  const call = tools.length && !got;
  const sse = (d) => res.write(`event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`);
  const usage = { input_tokens: 5, output_tokens: 9 };
  res.writeHead(200, { "content-type": "text/event-stream" });
  sse({ type: "message_start", message: { id: `m${Date.now()}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage } });
  sse({ type: "content_block_start", index: 0, content_block: call ? { type: "tool_use", id: "tu1", name: "mcp__yizhuo__ask_account", input: {} } : { type: "text", text: "" } });
  sse({ type: "content_block_delta", index: 0, delta: call ? { type: "input_json_delta", partial_json: JSON.stringify({ account: "小快", message: "Claude Code 来问一句" }) } : { type: "text_delta", text: "问好了" } });
  sse({ type: "content_block_stop", index: 0 });
  sse({ type: "message_delta", delta: { stop_reason: call ? "tool_use" : "end_turn" }, usage });
  sse({ type: "message_stop" });
  res.end();
});

// 冒充 OpenAI，同样
const codexSaw = { tools: "", result: "" };
await listen(8943, (req, res, body) => {
  if (!req.url.includes("/responses")) return res.writeHead(200, { "content-type": "application/json" }).end('{"models":[],"data":[]}');
  const tools = JSON.stringify(body.tools ?? []);
  if (tools.includes("ask_account")) codexSaw.tools = tools;
  const got = (body.input ?? []).find((i) => i.type === "function_call_output");
  if (got) codexSaw.result = JSON.stringify(got.output);
  const space = (body.tools ?? []).find((t) => t.type === "namespace" && t.name.includes("yizhuo"));
  const flat = (body.tools ?? []).find((t) => t.name?.endsWith("ask_account"));
  const item = got || !(space || flat)
    ? { type: "message", id: "msg1", role: "assistant", content: [{ type: "output_text", text: "问好了" }] }
    : { type: "function_call", id: "fc1", call_id: "call1", name: space ? "ask_account" : flat.name, ...(space ? { namespace: space.name } : {}), arguments: JSON.stringify({ account: "小快", message: "Codex 来问一句" }) };
  const sse = (d) => res.write(`event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  sse({ type: "response.created", response: { id: "r1" } });
  sse({ type: "response.output_item.done", output_index: 0, item });
  sse({ type: "response.completed", response: { id: "r1", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
  res.end();
});

const run = (cmd, args, env) => new Promise((ok) => {
  const p = spawn(cmd, args, { cwd: work, env: { ...process.env, ...env }, shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (c) => (out += c));
  const timer = setTimeout(() => p.kill(), 100_000);
  p.on("close", () => { clearTimeout(timer); ok(out); });
});

let ui;
let failed;
try {
  ui = await open(appExe);
  const state = () => ui.invoke("get_manager_state");
  const status = () => ui.invoke("get_local_mcp_status");
  // 前面的测试留下的号和群先清掉，这里只看自己的
  const before = await state();
  for (const g of before.groupChats) await ui.invoke("delete_group_chat", { groupId: g.id });
  for (const a of before.externalAgents) await ui.invoke("delete_external_agent", { id: a.id });
  for (const name of ["小快", "someone.long@gmail.com"]) {
    await ui.invoke("upsert_external_agent", {
      id: null, kind: "openai_api", name, baseUrl: "http://127.0.0.1:8941/v1", apiKey: "SECRET-KEY-1", model: name === "小快" ? "kuai" : "you",
      command: "", args: [], workdir: null, providerPreset: null, supportsVision: false, enableComputerUse: false,
    });
  }
  const agents = (await state()).externalAgents;
  const members = agents.map((a) => ({ providerId: "api", uuid: a.id }));
  const fast = agents.find((a) => a.name === "小快").id;
  await ui.invoke("create_group_chat", { name: "选题会", members });

  // 1. 默认关着，什么都连不上
  await ui.click("#settings-btn");
  await ui.click('[data-settings-tab="mcp"]');
  await until(async () => (await status()).clients.length === 2 && !(await ui.js(`document.querySelector("#lite-mcp-on").disabled`)), "设置页读好了");
  const first = await status();
  check(!first.enabled && !first.running && !(await ui.js(`document.querySelector("#lite-mcp-on").checked`)), "默认是关的");
  check(await fetch(first.endpoint).then(() => false, () => true), "关着时端口没开");
  await ui.shot("mcp-1-off");

  // 2. 打开，两个都接上
  await ui.click("#lite-mcp-on");
  await until(async () => (await status()).running, "开起来");
  await until(() => has(ui, '[data-lite-mcp="on:codex"]'), "可以接 Codex");
  await ui.shot("mcp-2-on");
  await ui.click('[data-lite-mcp="on:codex"]');
  await until(() => has(ui, '[data-lite-mcp="off:codex"]'), "Codex 接上了", 60);
  await ui.click('[data-lite-mcp="on:claude"]');
  await until(() => has(ui, '[data-lite-mcp="off:claude"]'), "Claude Code 接上了", 90);
  const toml = readFileSync(codexFile, "utf8");
  check(MINE.split("\n").every((l) => toml.includes(l)) && toml.includes("[mcp_servers.yizhuo]"), "Codex 原来的设置一行没少");
  check(readFileSync(`${codexFile}.yizhuo-backup`, "utf8") === MINE, "改之前留了一份原样的");
  await ui.shot("mcp-3-linked");

  // 3. 门关得严不严
  const { endpoint } = await status();
  const token = toml.match(/Bearer (\w+)/)[1];
  const post = (body, headers = {}) => fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) });
  const rpc = async (method, params = {}) => (await post({ jsonrpc: "2.0", id: 1, method, params }, { "mcp-session-id": "Codex.x" })).json();
  const tool = async (name, args = {}) => {
    const r = (await rpc("tools/call", { name, arguments: args })).result;
    return r.isError ? { refused: r.content[0].text } : JSON.parse(r.content[0].text);
  };
  check((await post({}, { authorization: "Bearer wrong" })).status === 401, "密钥不对进不来");
  check((await post({}, { origin: "https://evil.example" })).status === 403, "网页发来的进不来");
  const names = (await rpc("tools/list")).result.tools.map((t) => t.name);
  check(names.join() === "list_accounts,ask_account,list_groups,send_to_group,get_result", `只有这五个工具：${names.join("、")}`);
  for (const name of ["desktop_shell", "desktop_screenshot", "desktop_browser", "diehao_studio_list_projects"]) {
    check((await tool(name)).refused?.includes("没有这个工具"), `${name} 用不了`);
  }
  const accounts = await tool("list_accounts");
  check(agents.every((a) => accounts.accounts.some((x) => x.id === a.id && x.ready)), "两个号都列得出来");
  check(accounts.accounts.every((a) => a.ready || a.why_not), "用不了的写明为什么");
  const seen = JSON.stringify([accounts, await tool("list_groups")]);
  check(seen.includes("小快") && seen.includes("so…ng@gmail.com") && !seen.includes("someone.long") && !seen.includes("SECRET"), "看得到有哪些号，看不到邮箱全名和密钥");

  // 4. 真的 Claude Code、真的 Codex 各问一句
  const claudeOut = await run("claude", ["-p", "hi", "--model", "sonnet", "--allowedTools", "mcp__yizhuo"], { ANTHROPIC_BASE_URL: "http://127.0.0.1:8942", ANTHROPIC_API_KEY: "test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_TOOL_SEARCH: "false" });
  if (!claudeSaw.result.includes("kuai答好了")) console.log(claudeOut, JSON.stringify(claudeSaw));
  check(claudeSaw.tools.length === 5 && claudeSaw.result.includes("kuai答好了"), "真的 Claude Code 问到了回答");
  const provider = ["model_provider=fake", "model_providers.fake.name=fake", "model_providers.fake.base_url=http://127.0.0.1:8943/v1", "model_providers.fake.wire_api=responses", "mcp_servers.yizhuo.default_tools_approval_mode=approve"];
  const codexOut = await run("codex", ["exec", "--skip-git-repo-check", ...provider.flatMap((c) => ["-c", c]), "hi"], {});
  if (!codexSaw.result.includes("kuai答好了")) console.log(codexOut, JSON.stringify(codexSaw).slice(0, 3000));
  check(codexSaw.result.includes("kuai答好了"), "真的 Codex 问到了回答");
  await until(async () => (await status()).clients.every((c) => c.lastSeenMs > 0), "两个都记下来过");
  await until(async () => (await ui.js(`document.querySelectorAll(".lite-mcp-note.ok").length`)) === 2, "设置里写着能用了", 10);
  await ui.shot("mcp-4-used");
  const direct = (await state()).cueDirectChats.find((c) => c.accountUuid === fast).messages;
  check(direct.filter((m) => m.role === "user").map((m) => m.senderName).join() === "Claude Code,Codex", "聊天里写着是谁发的");

  // 5. 一起派，同一个号一句一句来；没答完先给编号
  asked.length = 0;
  const three = await Promise.all([1, 2, 3].map((n) => tool("ask_account", { account: "小快", message: `慢慢答 ${n}`, wait_seconds: 0 })));
  check(three.every((r) => r.task_id && !r.finished), "不等就先给编号");
  const results = await Promise.all(three.map((r) => tool("get_result", { task_id: r.task_id })));
  check(results.every((r) => r.finished && r.state === "done" && r.answer.includes("kuai答好了")), "用编号都取到了回答");
  check(asked.length === 3 && asked.every((a, i) => !i || a.from >= asked[i - 1].to), "同一个号一句答完才发下一句");
  const group = await tool("send_to_group", { group: "选题会", message: "@so…ng@gmail.com 来一句" });
  check(group.finished && group.answers.length === 1 && group.answers[0].from === "so…ng@gmail.com", "群里只有被 @ 的答");

  // 6. 文件
  const ok = join(work, "发");
  mkdirSync(ok);
  writeFileSync(join(ok, "a.txt"), "文件里的字");
  writeFileSync(join(work, "secret.txt"), "不该发");
  const send = (file) => tool("ask_account", { account: "小快", message: "看文件", files: [file] });
  check((await send(join(ok, "a.txt"))).refused?.includes("还没选"), "没选文件夹时发不了文件");
  check(await ui.invoke("update_local_mcp_server", { filesDir: home }).then(() => false, () => true), "整个用户文件夹不让选");
  await ui.invoke("update_local_mcp_server", { filesDir: ok });
  check((await send(join(ok, "a.txt"))).state === "done" && asked.at(-1).text.includes("文件里的字"), "选好的文件夹里的能发");
  check((await send(join(work, "secret.txt"))).refused && (await send(join(ok, "..", "secret.txt"))).refused, "外面的发不了");
  await until(async () => (await ui.text(".settings-tab-body")).includes("只能发这个文件夹里的"), "设置里写着哪个文件夹", 10);
  await ui.shot("mcp-5-folder");

  // 7. 在聊天里看得出是谁发的
  await ui.click("#settings-close-x-btn");
  await ui.click(`[data-switch-uuid="${fast}"], [data-ext-uuid="${fast}"], [data-lite-open-ext="${fast}"]`).catch(() => {});
  await sleep(800);
  await ui.shot("mcp-6-direct");
  const gid = (await state()).groupChats[0].id;
  await ui.click(`[data-select-group-id="${gid}"]`);
  await until(async () => (await ui.text(".lite-sent-by")) === "Codex 发的", "群里写着 Codex 发的", 15);
  await ui.shot("mcp-7-group");

  // 8. 重开还在；换密钥跟着换；关掉就进不来；断开还原
  await stopApp();
  ui = await open(appExe);
  await until(async () => (await status()).running, "重开后自己开着");
  check((await tool("list_groups")).groups?.length === 1, "重开后原来的密钥还能用");
  await ui.invoke("update_local_mcp_server", { newToken: true });
  check((await post({})).status === 401, "换了密钥，旧的进不来");
  check((await status()).clients.every((c) => c.connected), "接好的两个跟着换了");
  await ui.invoke("update_local_mcp_server", { enabled: false });
  check(await fetch(endpoint).then(() => false, () => true), "关掉就连不上了");
  for (const client of ["codex", "claude"]) await ui.invoke("link_local_mcp_client", { client, on: false });
  check(readFileSync(codexFile, "utf8") === MINE, "断开后 Codex 的设置跟原来一模一样");
  check(!JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).mcpServers?.yizhuo, "Claude Code 也断开了");
} catch (e) {
  failed = e;
  console.log(`::error title=mcp test::${String(e.message ?? e).slice(0, 600)}`);
  await ui?.shot("mcp-failed").catch(() => {});
}
ui?.close();
await stopApp().catch(() => {});
closePolicy();
process.exit(failed ? 1 : 0);
