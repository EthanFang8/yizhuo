// 临时：从没有更新按钮的旧版，直接把新安装包装上去，看账号和登录文件有没有动
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const [appExe, installer] = process.argv.slice(2);
const shotDir = null, PORT = 9333;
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


const dirs = [process.env.APPDATA, process.env.LOCALAPPDATA].map((d) => join(d, "com.ethanfang.yizhuo"));
const hashes = () => {
  const out = {};
  for (const d of dirs) if (existsSync(d)) for (const e of readdirSync(d, { recursive: true, withFileTypes: true }))
    if (e.isFile()) { const p = join(e.parentPath, e.name); out[p] = createHash("sha256").update(readFileSync(p)).digest("hex"); }
  return out;
};
const stop = async () => { ps("Get-Process yizhuo -ErrorAction SilentlyContinue | Stop-Process -Force"); await sleep(5000); };
let code = 0;
try {
  start();
  let ui = await connect();
  await until(() => ui.js(`Boolean(document.querySelector("#settings-btn"))`), "旧版主界面");
  for (const n of ["一号", "二号", "三号"]) await ui.invoke("add_account", { providerId: n === "三号" ? "xiaodou" : "muse", alias: n });
  const list = (s) => JSON.stringify(s.accounts.map((a) => [a.providerId, a.uuid, a.alias]));
  const before = list(await ui.invoke("get_manager_state"));
  await sleep(8000);
  ui.close();
  await stop();
  const h1 = hashes();
  execFileSync(installer, ["/S"]);
  await sleep(3000);
  const h2 = hashes();
  const changed = Object.keys(h1).filter((k) => h1[k] !== h2[k]);
  check(Object.keys(h1).length > 5 && changed.length === 0, `安装时没有碰数据文件（${Object.keys(h1).length} 个，变了 ${changed.length} 个）`);
  start();
  ui = await connect();
  await until(() => ui.js(`Boolean(document.querySelector("#settings-btn"))`), "新版主界面");
  const after = list(await ui.invoke("get_manager_state"));
  check(after === before && before.includes("三号"), "三个号都还在");
  const res = await ui.invoke("check_for_updates");
  check(res.channel === "self-use" && res.currentVersion === "0.1.7" && !res.hasUpdate, `装好后是自用版 ${res.currentVersion}，连得上 GitHub 的更新页（${res.latestVersion}）`);
  ui.close();
} catch (e) { console.log(`::error::${e.message}`); code = 1; }
await stop();
process.exit(code);
