// 在打包机上把「旧版 → 提示 → 点更新 → 装好重开」真走一遍。
// 用的是要发布的那个安装包；只把 github.com 临时指到本机，由这里冒充发布页。
// 用法：node scripts/update-e2e.mjs <yizhuo.exe> <新版安装包> <新版 latest.json> <证书.pem> <私钥.pem>
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [appExe, installer, manifestPath, certPath, keyPath] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const goodSha = manifest.platforms.windows.sha256;
const installerBytes = readFileSync(installer);
const updatesDir = join(process.env.LOCALAPPDATA, "com.ethanfang.yizhuo", "updates");
const shotDir = process.env.SHOT_DIR;
const PORT = 9333;

let mode = "down"; // down：连得上但查不到；bad：校验值不对；good：正常
const hits = [];
const server = createServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, (req, res) => {
  hits.push(`${mode} ${req.url}`);
  if (mode !== "down" && /\/(latest\/download|download\/self-use-latest)\/latest\.json$/.test(req.url)) {
    const body = structuredClone(manifest);
    body.platforms.windows.sha256 = mode === "bad" ? "0".repeat(64) : goodSha;
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify(body));
  }
  if (mode !== "down" && req.url.endsWith("-setup.exe")) {
    res.setHeader("content-length", installerBytes.length);
    return res.end(installerBytes);
  }
  res.statusCode = 503;
  res.end();
});
await new Promise((ok, fail) => server.once("error", fail).listen(443, "127.0.0.1", ok));

const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8" }).trim();
const pids = () => ps("(Get-Process yizhuo -ErrorAction SilentlyContinue).Id -join ','").split(",").filter(Boolean);
const check = (ok, what) => {
  if (!ok) throw new Error(`没通过：${what}`);
  console.log(`::notice title=update test::OK ${what}`);
};
async function until(fn, what, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error(`等不到：${what}`);
    await sleep(500);
  }
}

// 管理员身份运行时环境变量不生效，用系统策略打开调试口，好让脚本去点界面
const POLICY = "HKLM:/SOFTWARE/Policies/Microsoft/Edge/WebView2/AdditionalBrowserArguments";
ps(`New-Item -Path '${POLICY}' -Force | Out-Null; Set-ItemProperty -Path '${POLICY}' -Name 'yizhuo.exe' -Value '--remote-debugging-port=${PORT} --remote-allow-origins=*'`);

function start() {
  spawn(appExe, [], { detached: true, stdio: "ignore" }).unref();
}

async function connect() {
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
  return {
    js,
    text: (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.textContent?.trim() ?? ""`),
    click: (sel) => until(() => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.disabled) return false; e.click(); return true; })()`), `按钮 ${sel}`),
    invoke: (cmd, args = {}) => js(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`),
    shot: async (name) => {
      if (!shotDir) return;
      const r = await send("Page.captureScreenshot", { format: "png" }).catch(() => null);
      if (r?.result?.data) writeFileSync(join(shotDir, `${name}.png`), Buffer.from(r.result.data, "base64"));
    },
    close: () => ws.close(),
  };
}

let failed = null;
try {
  // 1. 查不到更新时不打扰
  start();
  let ui = await connect();
  await until(() => ui.js(`Boolean(document.querySelector("#settings-btn"))`), "主界面");
  await until(() => hits.length > 0, "开机自动检查");
  await sleep(4000);
  check(!(await ui.text(".lite-update-pill")) && !(await ui.js(`Boolean(document.querySelector(".inline-modal"))`)), "查不到更新时没有提示也没有弹窗");

  // 放一个号、一个群和一句话进去，更新后要还在（没登录的号建不了群，群里放 Claude，答不答得出来不要紧）
  await ui.invoke("add_account", { providerId: "xiaodou", alias: "更新测试号" });
  let snap = await ui.invoke("get_manager_state");
  const findClaude = (s) => s.externalAgents.find((a) => a.providerPreset === "claude_code");
  if (!findClaude(snap)) {
    await ui.invoke("upsert_external_agent", {
      id: null, kind: "local_cli", name: "Claude", baseUrl: "", apiKey: "", model: "", command: "claude",
      args: [], workdir: null, providerPreset: "claude_code", supportsVision: true, enableComputerUse: false,
    });
    snap = await ui.invoke("get_manager_state");
  }
  snap = await ui.invoke("create_group_chat", { name: "更新测试群", members: [{ providerId: "cli", uuid: findClaude(snap).id }] });
  const groupId = snap.groupChats.find((g) => g.name === "更新测试群").id;
  await ui.invoke("select_group_chat", { groupId });
  await ui.invoke("send_group_message", { groupId, content: "@Claude 更新前说的话", targetMembers: null, autoChannels: null, attachments: null, replyToId: null, templateId: null });
  snap = await until(async () => {
    const s = await ui.invoke("get_manager_state");
    const last = s.groupChats.find((g) => g.id === groupId).messages.at(-1);
    return last?.role === "assistant" && ["done", "error"].includes(last.status) ? s : null;
  }, "群里那句话处理完", 90);
  const summary = (s) => JSON.stringify([
    s.accounts.map((a) => [a.uuid, a.alias]),
    s.groupChats.map((g) => [g.id, g.name, g.messages.map((m) => [m.role, m.content])]),
  ]);
  const before = summary(snap);

  // 2. 手动检查，校验值不对的不装
  mode = "bad";
  await ui.click("#settings-btn");
  await ui.click('[data-settings-tab="network"]');
  await ui.shot("1-settings");
  await ui.click("#about-check-update-btn");
  await until(async () => (await ui.text(".lite-update-pill")).includes(manifest.version), "右上角的新版提示");
  await ui.shot("2-found");
  await ui.click("#about-open-update-btn");
  check((await ui.text(".update-notes")).length > 5, "窗口里写了改了什么");
  await ui.shot("3-dialog");
  const pidBefore = pids().join();
  await ui.click("#update-install-btn");
  await until(async () => /没有安装|not installed/.test(await ui.text(".update-error-box")), "校验不对的提示", 90);
  await ui.shot("4-bad-checksum");
  await sleep(3000);
  check(pids().join() === pidBefore, "校验不对时没有安装，一桌照常开着");
  check(!existsSync(updatesDir) || readdirSync(updatesDir).length === 0, "校验不对的文件已经删掉");

  // 3. 正常更新
  mode = "good";
  const installedAt = Date.now();
  await ui.click("#update-install-btn");
  ui.close();
  const pidAfter = await until(() => {
    const now = pids().join();
    return now && now !== pidBefore ? now : null;
  }, "装好后自己重开", 150);
  await sleep(8000);
  check(pids().join() === pidAfter, `装好后自己重开（用了 ${Math.round((Date.now() - installedAt - 8000) / 1000)} 秒）`);
  const version = ps("(Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/*','HKLM:/Software/Microsoft/Windows/CurrentVersion/Uninstall/*' -ErrorAction SilentlyContinue | Where-Object { $_.UninstallString -like '*Diehao*' -or $_.MainBinaryName -eq 'yizhuo.exe' }).DisplayVersion -join ','");
  check(version === manifest.version, `系统里登记的版本是 ${version}`);

  // 4. 数据还在
  ps(`Stop-Process -Id ${pidAfter} -Force`);
  await sleep(3000);
  start();
  ui = await connect();
  await until(() => ui.js(`Boolean(document.querySelector("#settings-btn"))`), "更新后的主界面");
  snap = await ui.invoke("get_manager_state");
  check(summary(snap) === before && before.includes("更新前说的话"), `更新前加的号、群和聊天都还在（${snap.accounts.length} 个号，${snap.groupChats.length} 个群）`);

  // 5. 自用版更新后还是自用版
  if (process.env.YIZHUO_CHANNEL === "self-use") {
    await ui.click("#desktop-quick-plus-btn");
    const has = (sel) => ui.js(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
    await until(() => has('.wx-plus-item[data-desktop-quick-action="sync"]'), "从叠号搬账号的入口");
    check(await has(".wx-plus-item[data-lite-open-grokbot]"), "更新后有搬账号和加 Grokbot 的入口");
    await ui.shot("5-menu");
    await ui.click("#settings-btn");
    await ui.click('[data-settings-tab="network"]');
    await until(async () => /自用版|personal build/.test(await ui.js("document.body.innerText")), "关于里写着自用版");
    const res = await ui.invoke("check_for_updates");
    // 99.0.0 只是把同一个程序换了安装包的版本号，程序里写的还是原来的
    const latest = manifest.version === "99.0.0" || (!res.hasUpdate && res.currentVersion === manifest.version);
    check(res.channel === "self-use" && latest, `更新后查的还是自用版那一页（程序 ${res.currentVersion}，页上 ${res.latestVersion}）`);
    await ui.shot("6-about");
  }
  ui.close();
} catch (err) {
  failed = err;
  console.log(`::error title=update test::${err.message}`);
  console.log(hits.slice(-20).join("\n"));
  console.log(await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.text()).catch(String));
  console.log(ps("(Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\").CommandLine | Select-Object -First 3"));
}
ps("Get-Process yizhuo -ErrorAction SilentlyContinue | Stop-Process -Force");
ps(`Remove-Item -Path '${POLICY}' -Recurse -Force`);
server.closeAllConnections();
server.close();
process.exit(failed ? 1 : 0);
