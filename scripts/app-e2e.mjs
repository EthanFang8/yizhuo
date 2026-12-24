// 打包机上开真的一桌：连上它的窗口，点按钮、打字、拖动、截图。给 useful-e2e、groups-e2e、upgrade-e2e 用。
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const shotDir = process.env.SHOT_DIR;
const PORT = 9333;
export const q = JSON.stringify;
const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8" }).trim();
export const check = (ok, what) => {
  if (!ok) throw new Error(`没通过：${what}`);
  console.log(`::notice title=app test::OK ${what}`);
};
export async function until(fn, what, seconds = 60) {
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
export const stopApp = async () => {
  ps("Get-Process yizhuo -ErrorAction SilentlyContinue | Stop-Process -Force; exit 0");
  await sleep(3000);
};

export const closePolicy = () => ps(`Remove-Item -Path '${POLICY}' -Recurse -Force`);

export async function open(appExe, env = {}) {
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
        const j = await send("Page.captureScreenshot", { format: "jpeg", quality: 72 }).catch(() => null);
        for (const part of j?.result?.data?.match(/.{1,3000}/g) ?? []) console.log(`@@${name}@@${part}`);
      }
    },
    // 真的用鼠标按住拖过去
    drag: async (from, to) => {
      const at = (sel) => js(`(() => { const e = document.querySelector(${q(sel)}); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return [r.left + 90, r.top + r.height / 2]; })()`);
      const [x, y] = await at(from);
      const mouse = (type, my, buttons) => send("Input.dispatchMouseEvent", { type, x, y: my, button: "left", buttons, clickCount: 1 });
      await mouse("mouseMoved", y, 0);
      await mouse("mousePressed", y, 1);
      const end = await js(`(() => { const r = document.querySelector(${q(to)}).getBoundingClientRect(); return r.top + r.height / 4; })()`);
      for (let i = 1; i <= 10; i++) await mouse("mouseMoved", y + ((end - y) * i) / 10, 1);
      await sleep(300);
      await mouse("mouseReleased", end, 0);
      await sleep(600);
    },
    rightClick: async (sel) => {
      await js(`document.querySelector(${q(sel)}).scrollIntoView({ block: "center" })`);
      await sleep(500);
      const [x, y] = await js(`(() => { const e = document.querySelector(${q(sel)}); const r = e.getBoundingClientRect(); return [r.left + 60, r.top + r.height / 2]; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "right", clickCount: 1 });
      await sleep(400);
      return [x, y];
    },
    // 打包机的屏幕只有 1024 宽，按平常窗口的大小来排版和截图
    size: (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1.5, mobile: false }),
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
export const has = (ui, sel) => ui.js(`Boolean(document.querySelector(${q(sel)}))`);
export const type = (ui, sel, value) => until(() => ui.js(`(() => { const e = document.querySelector(${q(sel)}); if (!e) return false; e.focus(); e.value = ${q(value)}; e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`), `输入框 ${sel}`);
