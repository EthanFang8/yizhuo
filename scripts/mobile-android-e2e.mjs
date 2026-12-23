// 在安卓模拟器里真装真开：先开给人装的包，再用带调试口的包把主要页面点一遍。不登录任何账号。
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";

const PKG = "com.ethanfang.yizhuo";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync("adb", a, { maxBuffer: 1 << 28 });
const sh = (c) => String(spawnSync("adb", ["shell", c], { maxBuffer: 1 << 28 }).stdout ?? "").trim();
mkdirSync("shots", { recursive: true });
let bad = 0;
const fail = (m) => { bad++; console.log(`::error title=android::${m}`); };
const shot = (name) => {
  spawnSync("sleep", ["1.2"]);
  writeFileSync("/tmp/s.png", adb("exec-out", "screencap", "-p"));
  spawnSync("convert", ["/tmp/s.png", "-resize", "50%", "-quality", "62", `shots/${name}.jpg`]);
};
const pid = () => sh(`pidof ${PKG}`);
const crashes = (when) => {
  const log = sh(`logcat -d -v brief 2>/dev/null | grep -E "FATAL EXCEPTION|Fatal signal|RustPanic|panicked at|ANR in ${PKG}" | head -20`);
  if (log.includes(PKG) || /panicked at|FATAL EXCEPTION|Fatal signal/.test(log)) {
    fail(`${when}: ${log.replace(/\n/g, " / ").slice(0, 600)}`);
    console.log(sh(`logcat -d -v brief | grep -A30 -E "FATAL EXCEPTION|Fatal signal|panicked at" | head -80`));
  }
};
const start = () => sh(`am start -n ${PKG}/.MainActivity`);
const apk = (debug) => `apk/${readdirSync("apk").find((f) => f.includes("x86_64") === debug)}`;

sh("settings put secure show_ime_with_hard_keyboard 1; settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0");
console.log("abis", sh("getprop ro.product.cpu.abilist"), "webview", sh("dumpsys webviewupdate | grep -m1 'Current WebView'"));

// 1. 给人装的包
sh("logcat -c");
adb("install", "-r", apk(false));
start();
await sleep(45000);
// 模拟器里的谷歌服务偶尔会自己重启，正在用它字体的软件都会被系统一起关掉。只有这一种才再开一次
if (!pid() && sh(`dumpsys activity exit-info ${PKG}`).match(/process=com\.ethanfang\.yizhuo reason=.*/)?.[0].includes("DEPENDENCY DIED")) {
  console.log("::notice title=android::谷歌服务重启，把一桌一起关了，再开一次");
  start();
  await sleep(45000);
}
if (!pid()) {
  fail("给人装的包打不开");
  console.log(sh(`logcat -d -v brief | grep -iE "yizhuo|ndk_translation|AndroidRuntime|DEBUG|libc |tombstone|SIG" | grep -v "^[VD]/" | cut -c1-240 | tail -90`));
}
shot("a1-phone-build");
crashes("给人装的包");
console.log("focus", sh("dumpsys window | grep -m1 mCurrentFocus"));
adb("uninstall", PKG);

// 2. 带调试口的包
sh("logcat -c");
adb("install", "-r", apk(true));
start();
await sleep(20000);
if (!pid()) fail("调试包打不开");
let ws, id = 0;
const waiting = new Map();
const connect = async (match) => {
  spawnSync("adb", ["forward", "--remove-all"]);
  adb("forward", "tcp:9444", `localabstract:webview_devtools_remote_${pid()}`);
  let t;
  for (let i = 0; i < 30 && !t; i++) {
    const l = await fetch("http://127.0.0.1:9444/json").then((r) => r.json()).catch(() => []);
    if (i === 0 || i === 29) console.log("pages", l.map((x) => { try { const u = new URL(x.url); return u.host + u.pathname.slice(0, 40); } catch { return x.url; } }));
    t = l.find((x) => match(x.url));
    if (!t) await sleep(1000);
  }
  if (!t) throw new Error("连不上页面");
  ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error("调试口拒绝连接")); });
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
};
const isApp = (u) => /tauri\.localhost/.test(u);
const js = (expression) => Promise.race([
  new Promise((r) => { const n = ++id; waiting.set(n, (d) => r(d.result?.result?.value)); ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })); }),
  sleep(15000),
]);
const click = async (s) => {
  for (let i = 0; i < 20; i++) {
    if (await js(`(()=>{const e=document.querySelector(${JSON.stringify(s)});if(!e||e.disabled)return false;e.scrollIntoView({block:'nearest'});e.click();return true})()`)) { await sleep(900); return true; }
    await sleep(500);
  }
  fail(`没有 ${s}`);
  return false;
};
const text = () => js("document.body.innerText.replace(/\\s+/g,' ').slice(0,400)");
const back = async () => { sh("input keyevent 4"); await sleep(2500); };
try {
  await connect(isApp);
  await js('localStorage.setItem("maam_language","zh-CN");localStorage.setItem("e2e_mark","1");setTimeout(()=>location.reload(),100);1');
  await sleep(6000);
  await connect(isApp);
  console.log("ua", await js("navigator.userAgent"), "platform", await js("document.documentElement.dataset.platform"));
  if (!(await js("Boolean(document.querySelector('.lm-header'))"))) fail("首页没出来");
  console.log("首页", await text(), "状态栏", await js("getComputedStyle(document.documentElement).getPropertyValue('--lm-top')"));
  shot("b01-home-empty");
  await click("#mobile-quick-menu-btn"); shot("b02-plus");
  await click("#mobile-quick-backdrop");
  await click("#settings-btn"); shot("b03-settings");
  await click('[data-settings-tab="network"]'); await click("#about-check-update-btn"); await sleep(6000);
  console.log("更新", await js("document.querySelector('#about-update-hint')?.textContent"));
  shot("b04-about");
  await back();
  if (await js("Boolean(document.querySelector('.modal-card'))")) fail("按手机返回键，设置没关掉");

  for (const p of ["muse", "dot", "xiaodou"]) {
    await connect(isApp);
    await click("#mobile-quick-menu-btn"); await click(`[data-quick-add-provider="${p}"]`);
    shot(`c-${p}-1-add`);
    if (p === "muse") {
      const at = await js(`(()=>{const r=document.querySelector('#modal-alias-input').getBoundingClientRect();return [(r.left+r.width/2)*devicePixelRatio,(r.top+r.height/2)*devicePixelRatio].map(Math.round).join(' ')})()`);
      const before = await js("innerHeight");
      sh(`input tap ${at}`);
      await sleep(3000);
      shot("c-muse-1b-keyboard");
      const room = await js("(()=>{const r=document.querySelector('#modal-confirm-btn').getBoundingClientRect();const v=visualViewport;return [Math.round(r.bottom),Math.round(v.offsetTop+v.height),innerHeight,document.documentElement.className].join(' ')})()");
      console.log("键盘", sh("dumpsys input_method | grep -m1 -o 'mInputShown=[a-z]*'"), "按钮底部、可见高度", room);
      if ((await js("innerHeight")) > before - 150 || Number(room.split(" ")[0]) > Number(room.split(" ")[1])) fail("键盘挡住了「创建并打开」");
    }
    if (await js("Boolean(document.querySelector('#modal-confirm-btn'))")) await click("#modal-confirm-btn");
    await sleep(3000); shot(`c-${p}-2-soon`);
    await sleep(25000); shot(`c-${p}-3-login`);
    console.log(p, "窗口", sh("dumpsys activity activities | grep -m1 topResumedActivity"));
    const l = await fetch("http://127.0.0.1:9444/json").then((r) => r.json()).catch(() => []);
    console.log(p, "页面", l.map((x) => { try { return new URL(x.url).host; } catch { return "?"; } }).join(", "));
    console.log(p, "主界面", await text());
    if (p !== "muse" && !(await js("Boolean(document.querySelector('.modal-card'))"))) fail(`${p} 的登录窗口没自己打开`);
    if (p === "dot" && (await js("Boolean(document.querySelector('#dot-browser-login-btn'))"))) {
      await click("#dot-browser-login-btn");
      await sleep(15000);
      shot(`c-${p}-4-browser`);
      console.log(p, "点登录后", sh("dumpsys activity activities | grep -m1 topResumedActivity"));
      if (/MainActivity/.test(sh("dumpsys activity activities | grep -m1 topResumedActivity"))) fail("ChatGPT 的登录网页没打开");
      sh(`am start -n ${PKG}/.MainActivity`);
      await sleep(3000);
      if (await js("Boolean(document.querySelector('#dot-cancel-waiting-btn'))")) await click("#dot-cancel-waiting-btn");
    }
    for (let i = 0; i < 4 && !(await js("Boolean(document.querySelector('.lm-header')) && !document.querySelector('.modal-card')") && /MainActivity/.test(sh("dumpsys activity activities | grep -m1 topResumedActivity"))); i++) await back();
    if (!pid()) { fail(`${p} 之后软件退出了`); start(); await sleep(15000); }
    crashes(p);
  }
  await connect(isApp);
  shot("d1-home-members");
  console.log("首页", await text());
  await click("#mobile-quick-menu-btn"); await click('[data-quick-action="create-group"]'); shot("d2-newgroup");
  await back();
  sh("cmd uimode night yes"); await sleep(3000); shot("d3-dark"); sh("cmd uimode night no");
  // 杀掉重开，数据还在
  sh(`am force-stop ${PKG}`); start(); await sleep(15000); await connect(isApp);
  const n = await js("document.querySelectorAll('.lm-member').length");
  console.log("重开后成员", n);
  if (!n) fail("重开后成员没了");
  // 中间开过登录网页、换过账号，一桌自己记的设置也要还在
  const lang = await js("document.documentElement.lang"), order = await js('localStorage.getItem("e2e_mark")');
  console.log("重开后语言", lang, "记号", order);
  if (lang !== "zh-CN" || order !== "1") fail("重开后，语言和排序这些设置没了");
  shot("d4-restart");
  // 开着一桌时改系统字体、显示大小和语言，再按返回：以前会闪退
  sh("logcat -c");
  const was = pid();
  const dpi = Number(sh("wm density").match(/\d+/)?.[0] ?? 420);
  sh("settings put system font_scale 1.3"); await sleep(4000);
  sh(`wm density ${Math.round(dpi * 1.15)}`); await sleep(4000);
  shot("e1-big-font");
  await js("document.querySelector('#settings-btn').click()"); await sleep(1500);
  await back();
  if (await js("Boolean(document.querySelector('.modal-card'))")) fail("改完字体大小，按返回没关掉设置");
  if (!(await js("document.querySelectorAll('.lm-member').length"))) fail("改完字体大小，成员没了");
  await back(); await sleep(3000);
  sh(`am start -n ${PKG}/.MainActivity`); await sleep(6000);
  if (!pid()) fail("改完字体大小再按返回，软件退出了");
  console.log(`::notice title=android font::改字体前后是不是同一个进程：${was === pid()}`);
  crashes("改字体大小");
  sh("settings put system font_scale 1.0; wm density reset"); await sleep(3000);
  shot("e2-font-back");
} catch (e) {
  fail(String(e?.message ?? e));
  shot("z-error");
}
crashes("最后");
console.log(sh(`logcat -d -v brief --pid=${pid() || 0} | grep -iE "error|exception|denied" | grep -viE "chromium.*(cookie|token)|authorization" | cut -c1-200 | tail -40`));
console.log(`::notice title=android::问题 ${bad} 个`);
process.exit(bad ? 1 : 0);
