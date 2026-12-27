// 在装好的软件里真让一个成员动一次电脑：先问、不同意就不做、同意才做、急停、谁的话不算数。
// 成员由本机冒充，照剧本回答，不登录、不耗额度。Windows 上会真的打开记事本打字。
// 用法：node scripts/pc-e2e.mjs <yizhuo.exe>
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const { check, closePolicy, has, open, stopApp, until } = await import(process.env.E2E_DRIVER ?? "./app-e2e.mjs");

const [appExe] = process.argv.slice(2);
const win = process.platform === "win32";
const home = process.env.USERPROFILE || homedir();
const desk = join(home, "Desktop");
mkdirSync(desk, { recursive: true });
const FILES = ["一桌测试-1.txt", "一桌测试-2.txt", "一桌测试-3.txt", "一桌测试-4.txt"].map((n) => join(desk, n));
for (const f of FILES) rmSync(f, { force: true });
const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8" }).trim();

const block = (...acts) => "我来做。\n```yizhuo-pc\n" + JSON.stringify(acts) + "\n```";
const write = (n, content = "你好") => ({ do: "write_file", path: `~/Desktop/一桌测试-${n}.txt`, content });
let script = [];
const asked = [];
await new Promise((ok) => createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    const text = JSON.stringify(JSON.parse(raw || "{}").messages ?? []);
    asked.push(text);
    const next = script.shift() ?? "没有剧本了";
    const content = typeof next === "function" ? await next(text) : next;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
}).listen(8951, "127.0.0.1", ok));
const last = () => asked.at(-1) ?? "";
const RULES = "你可以操作用户的电脑";

let ui;
let failed;
try {
  ui = await open(appExe);
  const state = () => ui.invoke("get_manager_state");
  const pc = () => ui.invoke("get_pc_control");
  const set = (settings) => ui.invoke("update_pc_control", { settings });
  const before = await state();
  for (const g of before.groupChats) await ui.invoke("delete_group_chat", { groupId: g.id });
  for (const a of before.externalAgents) await ui.invoke("delete_external_agent", { id: a.id });
  for (const [name, supportsVision] of [["小手", true], ["小嘴", false]]) {
    await ui.invoke("upsert_external_agent", {
      id: null, kind: "openai_api", name, baseUrl: "http://127.0.0.1:8951/v1", apiKey: "k", model: "m",
      command: "", args: [], workdir: null, providerPreset: null, supportsVision, enableComputerUse: false,
    });
  }
  const id = (await state()).externalAgents.find((a) => a.name === "小手").id;
  const me = { providerId: "api", uuid: id };
  const chat = async () => (await state()).cueDirectChats.find((c) => c.accountUuid === id)?.messages ?? [];
  const say = (content) => ui.invoke("send_direct_message", { ...me, content, attachments: null });
  const done = (what) => until(async () => !(await pc()).view.active && !(await chat()).some((m) => ["sending", "streaming", "queued"].includes(m.status)), what, 40);
  const ask = async (what) => (await until(async () => (await pc()).view.ask, what, 40));
  const press = (b) => ui.click(`#desktop-control-bar [data-pc-answer="${b}"]`);
  const answered = (a) => until(async () => (await pc()).view.ask?.id !== a.id, "点了有反应", 20);
  const go = async (b, what) => { const a = await ask(what); await until(() => ui.js(`document.querySelector("#desktop-control-bar .pc-ask")?.dataset.pcAsk === ${JSON.stringify(a.id)}`), "主界面也看得到"); await press(b); await answered(a); return a; };

  // 1. 默认关着：不告诉它能动电脑，它写了也不理
  check(!(await pc()).enabled, "默认是关的");
  script = [block(write(1))];
  await say("写个文件");
  await done("答完");
  await sleep(1500);
  check(!last().includes(RULES) && !(await pc()).view.active && !existsSync(FILES[0]), "关着时它写了也不做");
  await ui.click("#settings-btn");
  await ui.click('[data-settings-tab="computer"]');
  await until(() => has(ui, "#lite-pc-member"), "有控制电脑这一页");
  check((await ui.js(`[...document.querySelectorAll("#lite-pc-member option")].map((o) => o.textContent).join("|")`)) === "选一个|小手", "只能选看得到图的成员");
  check(await ui.js(`document.querySelector("#lite-pc-on").disabled`), "没选人打不开");
  await ui.shot("pc-1-off");
  await ui.js(`(() => { const s = document.querySelector("#lite-pc-member"); s.value = ${JSON.stringify(`api:${id}`)}; s.dispatchEvent(new Event("change")); })()`);
  await until(() => ui.js(`!document.querySelector("#lite-pc-on").disabled`), "选好了");
  await ui.click("#lite-pc-on");
  await until(async () => (await pc()).enabled && (await has(ui, "#lite-pc-go")), "打开了");
  if (win) check((await pc()).stopKeyOk, "急停键占上了");
  await ui.shot("pc-2-on");
  await ui.click("#lite-pc-go");
  await until(() => has(ui, ".lite-pc-strip"), "它的私聊里写着能动电脑");

  // 2. 开始前先问；不同意就什么都不做。「Muse 要权限时自动同意」开着也照样问
  await ui.invoke("update_app_settings", { minimizeToTray: false, globalShortcut: "", autoApprove: true });
  script = [block({ do: "look" }, write(1))];
  await say("帮我看看屏幕");
  let a = await ask("开始前问一声");
  check(last().includes(RULES), "开着时告诉了它怎么做");
  check(a.why === "start", "先问能不能开始");
  await sleep(700);
  await ui.shot("pc-3-start");
  const n = asked.length;
  await go("no", "开始前问一声");
  await done("停下了");
  check((await chat()).at(-1).content.includes("你没同意") && asked.length === n && !existsSync(FILES[0]), "不同意就没动");

  // 3. 同意了：看屏幕不再问，写文件单独问；做完它看得到结果和截图
  script = [block({ do: "look" }), block(write(1)), "写好了，在桌面上。"];
  await say("写个文件到桌面");
  await go("yes", "开始前问一声");
  a = await ask("写文件前问一声");
  check(last().includes("data:image/jpeg;base64,") && last().includes("现在屏幕上"), "截图发给它了");
  check(a.act === "write_file" && a.name.includes("一桌测试-1.txt") && a.text === "你好" && !existsSync(FILES[0]), "写文件前先给看写什么");
  await go("yes", "写文件前问一声");
  await done("做完了");
  check(readFileSync(FILES[0], "utf8") === "你好", "同意了才写");
  check((await chat()).at(-1).content === "写好了，在桌面上。", "最后一句是结果");
  const said = (await chat()).map((m) => m.content).join("\n");
  check(said.includes("- 写「~/Desktop/一桌测试-1.txt」"), "聊天里写着做过什么");
  check(!said.split("写好了")[0].split("帮我看看屏幕")[1].includes("```"), "聊天里没有代码");

  // 4. 中间一步不同意：告诉它，后面的不做
  script = [block({ do: "look" }), block(write(2), write(3)), "好的，不写了。"];
  await say("再写两个");
  await go("yes", "开始前问一声");
  await go("no", "写文件前问一声");
  await done("做完了");
  check(last().includes("用户不同意") && last().includes("后面的都没做") && !existsSync(FILES[1]) && !existsSync(FILES[2]), "不同意的和后面的都没做");

  // 5. 不许碰的，问都不问，直接不做
  for (const [what, act] of [["脚本文件", { do: "write_file", path: "~/Desktop/a.bat", content: "x" }], ["命令行", { do: "open", target: "cmd" }], ["用户文件夹外面", { do: "read_file", path: win ? "C:\\\\Windows\\\\win.ini" : "/etc/passwd" }], ["没有的动作", { do: "shell", command: "dir" }]]) {
    script = [block({ do: "look" }), block(act), "做不了。"];
    await say(`试试${what}`);
    await go("yes", "开始前问一声");
    await done("做完了");
    check(last().includes("没做，"), `${what}不让碰`);
  }

  // 6. 问的时候点停
  script = [block({ do: "look" }), block(write(4)), block(write(4))];
  await say("写第四个");
  await go("yes", "开始前问一声");
  await ask("写文件前问一声");
  const m = asked.length;
  await press("stop");
  await done("停下了");
  await sleep(1500);
  check((await chat()).at(-1).content.includes("已停下") && asked.length === m && !existsSync(FILES[3]), "点停就停，也不再问它");

  // 7. 它还在想的时候停，后来的回答也不做
  let slow;
  script = [block({ do: "look" }), () => new Promise((ok) => { slow = ok; })];
  await say("慢慢想");
  await go("yes", "开始前问一声");
  await until(() => slow, "在想");
  await press("stop");
  slow(block(write(4)));
  await done("停下了");
  await sleep(1500);
  check(!existsSync(FILES[3]) && !(await pc()).view.active, "停了以后才来的回答不做");

  // 8. 群里的话不算
  await ui.invoke("create_group_chat", { name: "试试", members: [me, { providerId: "api", uuid: (await state()).externalAgents.find((x) => x.name === "小嘴").id }] });
  const group = (await state()).groupChats[0].id;
  script = [block(write(4)), block(write(4))];
  let k = asked.length;
  await ui.invoke("send_group_message", { groupId: group, content: "@小手 写第四个", targetMembers: [me] });
  await until(() => asked.length > k, "群里问到了");
  await sleep(2500);
  check(!last().includes(RULES) && !(await pc()).view.active && !existsSync(FILES[3]), "群里的话动不了电脑");

  // 9. 别的程序发来的话不算
  await ui.invoke("update_local_mcp_server", { enabled: true });
  const st = await until(async () => { const s = await ui.invoke("get_local_mcp_status"); return s.running && s; }, "接 Codex 的服务开了");
  const token = (await ui.invoke("local_mcp_how_to")).match(/Bearer ([\w-]+)/)[1];
  const post = (method, params, sid) => fetch(st.endpoint, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const sid = (await post("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex", version: "1" } })).headers.get("mcp-session-id");
  script = [block(write(4))];
  k = asked.length;
  const got = await (await post("tools/call", { name: "ask_account", arguments: { account: "小手", message: "写第四个" } }, sid)).text();
  await sleep(1500);
  check(asked.length > k && !last().includes(RULES) && got.includes("yizhuo-pc") && !(await pc()).view.active && !existsSync(FILES[3]), "Codex 发来的话动不了电脑");
  await ui.invoke("update_local_mcp_server", { enabled: false });

  // 10. 每一步都问
  await set({ enabled: true, member: me, askEveryStep: true });
  script = [block({ do: "list_files", path: "~/Desktop" }), "看完了。"];
  await say("桌面有什么");
  await go("yes", "开始前问一声");
  a = await go("yes", "看文件夹也问");
  await done("做完了");
  check(a.why === "every" && last().includes("一桌测试-1.txt"), "勾了每一步都问，就都问");
  await set({ enabled: true, member: me, askEveryStep: false });

  if (win) await onWindows();

  // 最后：关掉就收回
  await set({ enabled: false, member: me, askEveryStep: false });
  script = [block(write(4))];
  await say("写第四个");
  await done("答完");
  await sleep(1000);
  check(!last().includes(RULES) && !existsSync(FILES[3]), "关掉以后又不行了");

  // ---------- 真的动鼠标键盘 ----------
  async function onWindows() {
    const PORT = 9333;
    const bar = async (name) => {
      const t = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((x) => x.url.includes("pcbar"));
      if (!t || !process.env.SHOT_DIR) return Boolean(t);
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise((ok) => (ws.onopen = ok));
      const r = new Promise((ok) => (ws.onmessage = (e) => ok(JSON.parse(e.data))));
      ws.send(JSON.stringify({ id: 1, method: "Page.captureScreenshot", params: { format: "png" } }));
      const png = (await r).result.data;
      writeFileSync(join(process.env.SHOT_DIR, `${name}.png`), Buffer.from(png, "base64"));
      if (process.env.SHOT_LOG) for (const part of png.match(/.{1,3000}/g)) console.log(`@@${name}@@${part}`);
      ws.close();
      return true;
    };
    ps("Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0");
    ps("Set-Clipboard -Value 'none'");
    const editor = /- (Document|Edit)「[^」]*」 (\d+),(\d+)/;
    const spot = (text) => { const hit = text.match(editor); if (!hit) throw new Error(`清单里没有写字的地方：${text.slice(-1500)}`); return { x: +hit[2], y: +hit[3] }; };
    script = [
      block({ do: "open", target: "Notepad" }, { do: "wait", seconds: 2 }),
      (text) => block({ do: "click", ...spot(text) }, { do: "type", text: "一桌你好\n第二行" }, { do: "keys", keys: ["ctrl", "a"] }, { do: "keys", keys: ["ctrl", "c"] }),
      "写好了。",
    ];
    await say("打开记事本写一句");
    await ask("开始前问一声");
    await sleep(900);
    check(await bar("pc-4-bar-start"), "右下角的小窗出来了");
    await go("yes", "开始前问一声");
    a = await ask("打开软件前问一声");
    check(a.act === "open" && a.name === "Notepad", "打开软件前先问");
    await bar("pc-5-bar-open");
    await go("yes", "打开软件前问一声");
    await done("写完了");
    check(ps("Get-Clipboard -Raw").replace(/\r/g, "").trim() === "一桌你好\n第二行", "真的在记事本里打了字");
    check(/最前面的窗口：「[^」]*(Notepad|记事本)/.test(last()), "它知道最前面是记事本");

    // 保存要问，点停就不按
    script = [block({ do: "look" }), block({ do: "keys", keys: ["ctrl", "s"] })];
    ps("$w=New-Object -ComObject WScript.Shell; $w.AppActivate((Get-Process notepad | Select-Object -First 1).Id)");
    await say("保存");
    await go("yes", "开始前问一声");
    a = await ask("保存前问一声");
    check(a.act === "keys" && a.name === "Ctrl+S", "保存前先问");
    await bar("pc-6-bar-keys");
    // 用键盘急停
    ps(`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class K{[DllImport("user32.dll")]public static extern void keybd_event(byte k,byte s,uint f,UIntPtr e);}'; $z=[UIntPtr]::Zero; foreach($k in 0x11,0x12,0x51){[K]::keybd_event($k,0,0,$z)}; Start-Sleep -Milliseconds 60; foreach($k in 0x51,0x12,0x11){[K]::keybd_event($k,0,2,$z)}`);
    await done("按急停键停下");
    check((await chat()).at(-1).content.includes("已停下"), "按 Ctrl+Alt+Q 也能停");
    ps("Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0");

    // 命令行窗口就在最前面，它也打不进去
    const sh = spawn("cmd", ["/c", "start", "conhost", "cmd", "/k", "title black"], { stdio: "ignore" });
    await sleep(2500);
    script = [block({ do: "look" }), async () => { ps("$w=New-Object -ComObject WScript.Shell; $w.AppActivate('black')"); return block({ do: "type", text: "echo hi" }); }, "打不了。"];
    await say("在黑窗口里打字");
    await go("yes", "开始前问一声");
    await done("做完了");
    check(last().includes("命令行、注册表这类窗口不让你碰"), "命令行窗口打不进去");
    ps("Get-Process conhost,cmd -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*black*' } | Stop-Process -Force; exit 0");
    sh.unref();

    // 一桌自己的窗口（包括「允许」）它点不了
    script = [block({ do: "look" }), async () => {
      ps(`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class W{[DllImport("user32.dll")]public static extern bool ShowWindow(IntPtr h,int c);[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr h);}'; Get-Process yizhuo | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [void][W]::ShowWindow($_.MainWindowHandle, 3) }`);
      await sleep(800);
      return block({ do: "click", x: 500, y: 400 });
    }, "点不了。"];
    await say("点一下一桌");
    await go("yes", "开始前问一声");
    await done("做完了");
    check(last().includes("这是一桌自己的窗口"), "一桌自己的窗口它点不了");
  }
} catch (e) {
  failed = e;
  console.log(`::error title=pc test::${e.message}`);
  console.log((await ui?.invoke("get_pc_control").then(JSON.stringify).catch(() => ""))?.slice(0, 1500));
  console.log(last().slice(-2500));
  await ui?.shot("pc-failed").catch(() => {});
} finally {
  ui?.close();
  await stopApp();
  closePolicy();
  for (const f of FILES) rmSync(f, { force: true });
}
process.exit(failed ? 1 : 0);
