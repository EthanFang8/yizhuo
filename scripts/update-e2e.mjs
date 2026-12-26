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

const fromOld = Boolean(process.env.FROM_OLD); // 现在装的是上一个公开版，界面不一样，只走正常更新
let mode = fromOld ? "good" : "down"; // down：连得上但查不到；bad：校验值不对；good：正常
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

// 更新后可能换了文件夹，以系统里登记的为准
const INSTALLED = "Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/*','HKLM:/Software/Microsoft/Windows/CurrentVersion/Uninstall/*' -ErrorAction SilentlyContinue | Where-Object { $_.MainBinaryName -eq 'yizhuo.exe' }";
let exe = appExe;
function start() {
  spawn(exe, [], { detached: true, stdio: "ignore" }).unref();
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
async function finish() {
  ps("Get-Process yizhuo -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0");
  ps(`Remove-Item -Path '${POLICY}' -Recurse -Force`);
  server.closeAllConnections();
  server.close();
  process.exit(failed ? 1 : 0);
}
try {
  if (fromOld) {
    start();
    let ui = await connect();
    await until(async () => (await ui.js(`(()=>{const e=document.querySelector(".lite-update-pill");return (e?.textContent??"")+(e?.title??"")})()`)).includes(manifest.version), "上一版里的新版提示");
    await ui.click(".lite-update-pill");
    check((await until(() => ui.text(".update-notes"), "更新窗口")).length > 5, "上一版的更新窗口里写了改了什么");
    await ui.shot("0-old-dialog");
    const pidBefore = pids().join();
    await ui.click("#update-install-btn");
    ui.close();
    await until(() => { const now = pids().join(); return now && now !== pidBefore; }, "装好后自己重开", 150);
    ui = await connect();
    await until(() => ui.js(`Boolean(document.querySelector(".lite-rail #settings-btn"))`), "自己重开后是新界面");
    await sleep(3000);
    check(ps(`(${INSTALLED}).DisplayVersion -join ','`) === manifest.version, `从上一版点更新，装上了 ${manifest.version}，自己重开，新界面正常`);
    await ui.shot("0-old-updated");
    ui.close();
    await finish();
  }
  // 1. 查不到更新时不打扰
  start();
  let ui = await connect();
  await until(() => ui.js(`Boolean(document.querySelector("#settings-btn"))`), "主界面");
  await until(() => hits.length > 0, "开机自动检查");
  await sleep(4000);
  check(!(await ui.text(".lite-update-pill")) && !(await ui.js(`Boolean(document.querySelector(".inline-modal"))`)), "查不到更新时没有提示也没有弹窗");

  // 放一个号进去，更新后要还在
  await ui.invoke("add_account", { providerId: "xiaodou", alias: "更新测试号" });
  let snap = await ui.invoke("get_manager_state");
  // 再放一个群和一句话进去。成员连不上，一直在等网络，正好看看等着的时候更新会不会丢话
  await ui.invoke("upsert_external_agent", {
    id: null, kind: "openai_api", name: "更新测试成员", baseUrl: "http://127.0.0.1:9/v1", apiKey: "test", model: "x",
    command: "", args: [], workdir: null, providerPreset: null, supportsVision: false, enableComputerUse: false,
  });
  const agent = (await ui.invoke("get_manager_state")).externalAgents.find((a) => a.name === "更新测试成员");
  await ui.invoke("create_group_chat", { name: "更新测试群", members: [{ providerId: "api", uuid: agent.id }] });
  const made = (await ui.invoke("get_manager_state")).groupChats.find((g) => g.name === "更新测试群");
  await ui.invoke("send_group_message", { groupId: made.id, content: "更新前说的话", targetMembers: null, autoChannels: null, attachments: null, replyToId: null, templateId: null });
  await until(async () => (await ui.invoke("get_manager_state")).groupChats.find((g) => g.id === made.id)?.messages.at(-1)?.task?.waitingLinkMs, "群里那句话存好", 90);
  snap = await ui.invoke("get_manager_state");
  const summary = (s) => JSON.stringify([
    s.accounts.map((a) => [a.uuid, a.alias]), s.externalAgents.map((a) => [a.id, a.name]),
    s.groupChats.map((g) => [g.id, g.name, g.messages.map((m) => [m.id, m.content])]),
  ]);
  const before = summary(snap);

  // 2. 手动检查，校验值不对的不装
  mode = "bad";
  await ui.click("#settings-btn");
  await ui.click('[data-settings-tab="network"]');
  await ui.shot("1-settings");
  await ui.click("#about-check-update-btn");
  await until(() => ui.js(`document.querySelector(".lite-rail .lite-update-pill")?.title.includes(${JSON.stringify(manifest.version)})`), "左边窄栏的新版提示");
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
  // 上一次更新用过的安装包会留到下次更新，不算
  const left = existsSync(updatesDir) ? readdirSync(updatesDir) : [];
  check(!left.some((name) => name.includes(`_${manifest.version}_`)), `校验不对的文件已经删掉（文件夹里：${left.join() || "空"}）`);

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
  const version = ps(`(${INSTALLED}).DisplayVersion -join ','`);
  check(version === manifest.version, `系统里登记的版本是 ${version}`);

  // 4. 数据还在
  ps(`Stop-Process -Id ${pidAfter} -Force`);
  await sleep(3000);
  exe = join(ps(`(${INSTALLED}).InstallLocation`).replaceAll('"', ""), "yizhuo.exe");
  check(existsSync(exe), `更新后装在 ${exe}`);
  start();
  ui = await connect();
  await until(() => ui.js(`Boolean(document.querySelector("#settings-btn"))`), "更新后的主界面");
  snap = await ui.invoke("get_manager_state");
  check(summary(snap) === before && snap.accounts.length > 0, `更新前加的号、群和聊天都还在（${snap.accounts.length} 个号，${snap.groupChats.length} 个群）`);
  ui.close();
} catch (err) {
  failed = err;
  console.log(`::error title=update test::${err.message}`);
  console.log(hits.slice(-20).join("\n"));
  console.log(await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.text()).catch(String));
  console.log(ps("(Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\").CommandLine | Select-Object -First 3"));
}
await finish();
