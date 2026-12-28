// 在安卓模拟器里真装真开：先开给人装的包，再用带调试口的包把主要页面点一遍。不登录任何账号。
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { hostLan } from "./lan-peer.mjs";
import { SyncPeer } from "./sync-peer.mjs";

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
// 读界面用的 uiautomator 自己偶尔会崩，跟一桌无关，不算
const crashes = (when) => {
  const log = sh(`logcat -d -v brief 2>/dev/null | grep -E "FATAL EXCEPTION|Fatal signal|RustPanic|panicked at|ANR in ${PKG}" | grep -v "FATAL EXCEPTION: UiAutomation" | head -20`);
  if (log.includes(PKG) || /panicked at|FATAL EXCEPTION|Fatal signal/.test(log)) {
    fail(`${when}: ${log.replace(/\n/g, " / ").slice(0, 600)}`);
    console.log(sh(`logcat -d -v brief | grep -A30 -E "FATAL EXCEPTION|Fatal signal|panicked at" | head -80`));
  }
};
const start = () => sh(`am start -n ${PKG}/.MainActivity`);
const lastExit = () => sh(`dumpsys activity exit-info ${PKG}`).match(/process=com\.ethanfang\.yizhuo reason=.*/)?.[0] ?? "";
const launch = async (what, ms) => {
  start();
  await sleep(ms);
  // 模拟器里的谷歌服务偶尔会自己重启，正在用它字体的软件都会被系统一起关掉。只有这一种才再开一次
  if (!pid() && lastExit().includes("DEPENDENCY DIED")) {
    console.log(`::notice title=android::谷歌服务重启，把一桌一起关了，再开一次（${what}）`);
    start();
    await sleep(ms);
  }
  if (pid()) return;
  fail(`${what}打不开`);
  console.log("上次怎么退出的", lastExit());
  console.log(sh(`logcat -d -v brief | grep -iE "yizhuo|ndk_translation|AndroidRuntime|DEBUG|libc |tombstone|SIG" | grep -v "^[VD]/" | cut -c1-240 | tail -90`));
};
const apk = (debug) => `apk/${readdirSync("apk").find((f) => f.includes("x86_64") === debug)}`;

sh("settings put secure show_ime_with_hard_keyboard 1; settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0");
console.log("abis", sh("getprop ro.product.cpu.abilist"), "webview", sh("dumpsys webviewupdate | grep -m1 'Current WebView'"));

// 1. 给人装的包
sh("logcat -c");
adb("install", "-r", apk(false));
await launch("给人装的包", 45000);
shot("a1-phone-build");
crashes("给人装的包");
console.log("focus", sh("dumpsys window | grep -m1 mCurrentFocus"));
adb("uninstall", PKG);

// 2. 带调试口的包
sh("logcat -c");
adb("install", "-r", apk(true));
// 系统问要不要允许通知的弹窗会盖住后面的截图，先允许
sh(`pm grant ${PKG} android.permission.POST_NOTIFICATIONS`);
await launch("调试包", 20000);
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
// 给 Muse 连别的软件：授权页在一桌里开，主页面不离开 Muse，走完自己关掉；别的网站照旧不放
const connector = async () => {
  const list = async () => (await fetch("http://127.0.0.1:9444/json").then((r) => r.json()).catch(() => [])).map((x) => x.url).filter((u) => !isApp(u));
  const on = async (host) => (await list()).filter((u) => { try { return new URL(u).host === host; } catch { return false; } }).length;
  const isMuse = (u) => /^https:\/\/([\w-]+\.)?muse\.ai\//.test(u);
  const until = async (what, test) => { for (let i = 0; i < 40; i++) { if (await test()) return true; await sleep(750); } fail(`授权页：等不到${what}`); console.log("现在开着", await list()); return false; };
  const go = (url) => js(`setTimeout(()=>{location.href=${JSON.stringify(url)}},50);1`);
  const signIn = "https://github.com/login/oauth/authorize?client_id=Iv1.e2e&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb&state=1";
  if (!(await list()).some(isMuse)) { console.log("::notice title=android::打包机打不开 Muse，授权页这次没测"); return; }
  await connect(isMuse);
  await go("https://example.com/"); await sleep(5000);
  if (await on("example.com")) fail("授权页：不相干的网站也放进来了");
  await connect(isMuse); await go(signIn);
  if (!(await until("授权页打开", async () => (await on("github.com")) === 1))) return connect(isApp);
  await sleep(4000); shot("c-muse-5-connector");
  if (!(await list()).some(isMuse)) fail("授权页：主页面离开了 Muse");
  sh("uiautomator dump /sdcard/u.xml"); const ui = sh("cat /sdcard/u.xml");
  if (!ui.includes("github.com")) fail("授权页：顶上没写真实的网站");
  await connect((u) => u.startsWith("https://github.com/"));
  if ((await js("typeof window.__diehaoDesktop")) !== "undefined") fail("授权页：摸得到一桌的接口");
  await go("https://muse.ai/");
  await until("走完自己关掉", async () => (await on("github.com")) === 0 && (await list()).some(isMuse));
  await sleep(3000); shot("c-muse-6-back");
  console.log("授权页走完", await list());
  crashes("授权页");
  await connect(isApp);
};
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
    if (p === "muse") await connector();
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
  await click('[data-lite-tab="members"]'); shot("d1b-members");
  if (!(await js("document.querySelectorAll('.lite-members .lm-member').length"))) fail("成员页是空的");
  // 用手指左右滑：成员 → 设置 → 成员 → 聊天
  const [w, h] = sh("wm size").match(/(\d+)x(\d+)/).slice(1).map(Number);
  const page = () => js("document.querySelector('.settings-modal-card')?'设置':document.querySelector('.lm-title')?.textContent");
  for (const [dir, want] of [[-1, "设置"], [1, "成员"], [1, "聊天"], [-1, "成员"]]) {
    const y = Math.round(h * 0.6);
    sh(`input swipe ${Math.round(w * (dir < 0 ? 0.75 : 0.25))} ${y} ${Math.round(w * (dir < 0 ? 0.3 : 0.7))} ${y + 8} 180`);
    await sleep(1500);
    const now = await page();
    console.log("滑一下", dir < 0 ? "向左" : "向右", now);
    if (now !== want) fail(`左右滑应该到${want}，现在是${now}`);
    // 接 Codex、控制电脑只有电脑上有
    if (now === "设置" && (await js("/Codex|控制电脑/.test(document.querySelector('.settings-modal-card').textContent)"))) fail("手机的设置里不该有电脑才有的功能");
  }
  await click('[data-lite-tab="chats"]');
  await click("#mobile-quick-menu-btn"); await click('[data-quick-action="create-group"]'); shot("d2-newgroup");
  await back();
  sh("cmd uimode night yes"); await sleep(3000); shot("d3-dark"); sh("cmd uimode night no");
  // 连电脑：中转起在打包机上，「电脑」是按同样办法收发的脚本
  await click("#mobile-quick-menu-btn"); await click('.mobile-quick-menu [data-lite-do="sync-open"]'); shot("s1-scan");
  const fill = (sel, value) => js(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  const wait = async (what, test) => { for (let i = 0; i < 40; i++) { if (await Promise.resolve().then(test).catch(() => false)) return true; await sleep(750); } fail(`等不到：${what}`); return false; };
  // 1. 同一个 WiFi：脚本装成电脑，手机贴它的码。登录是假的，只看有没有放进手机、掉了怎么说
  const muse = "00000000-0000-4000-8000-0000000000a1";
  let agree;
  const agreed = new Promise((ok) => { agree = ok; });
  const cookie = (domain, name) => ({ name, value: "FAKE-LOGIN", domain, path: "/", secure: true, httpOnly: true, sameSite: "none", maxAgeSecs: 86400 });
  const gift = {
    logins: [{ p: "muse", u: muse, name: "带过来的缪", at: Date.now(), born: Date.now(), cookies: [cookie(".meta.ai", "yizhuo_e2e"), cookie(".evil.example", "bad")] }],
    left: [{ name: "Claude", computerOnly: true }],
  };
  const home = hostLan(8938, { gift, onScan: (who) => { console.log("扫码的设备", JSON.stringify(who)); return agreed; } });
  await home.pc.hello(true);
  await home.pc.device([{ p: "muse", u: muse, name: "带过来的缪" }]);
  await home.pc.group("g-lan", "家里的群", [{ providerId: "muse", uuid: muse }]);
  await home.pc.say("g-lan", { text: "同一个 WiFi 里电脑上说的" });
  const pair = () => js("(async()=>(await window.__TAURI_INTERNALS__.invoke('get_manager_state')).chatSync.pair)()");
  await click(".lite-sync-card .lite-more summary");
  await fill("#lite-sync-code", home.code("10.0.2.2"));
  await click('[data-lite-do="sync-join"]');
  await wait("手机显示四位数", async () => (await js("document.querySelector('.lite-pair-digits')?.textContent"))?.trim() === home.seen.digits);
  shot("l1-digits");
  if (JSON.stringify(await js("(async()=>(await window.__TAURI_INTERNALS__.invoke('get_manager_state')).accounts.map(a=>a.uuid))()")).includes(muse)) fail("电脑没点之前，登录就过来了");
  agree();
  await wait("手机显示连好了", async () => (await pair())?.state === "done" && (await js("document.querySelector('.lite-sync-card')?.innerText")).includes("带过来的缪"));
  shot("l2-done");
  await sleep(20000);
  shot("l3-checked");
  console.log("带过来以后", await js("document.querySelector('.lite-sync-card')?.innerText"));
  if (!(await js("document.querySelector('.lite-sync-card')?.innerText")).includes("去登录")) fail("假登录应该被认出来，提示去登录");
  if (home.seen.thanks?.accounts?.length !== 1) fail("电脑不知道带过去了几个号");
  if (Buffer.concat(home.seen.wire).includes("FAKE-LOGIN")) fail("路上看得到登录");
  if (sh("logcat -d | grep -c FAKE-LOGIN") !== "0") fail("手机的系统日志里有登录");
  await click("#modal-cancel-btn");
  await wait("家里的群到了手机", async () => (await text()).includes("家里的群"));
  // 头像：手机早就连好了，电脑后来才发，不用重新扫码也要看得到
  const drawn = () => js("[...document.querySelectorAll('img.avatar-photo, img.wx-avatar-img, .wx-chat-avatar img')].filter(i=>i.src.startsWith('data:image/')&&i.naturalWidth>0&&i.getBoundingClientRect().width>0).length");
  console.log("头像没来之前", await drawn());
  if (!(await home.pc.pull()).some((x) => x.t === "dev" && x.id !== home.pc.dev && x.faces === true)) fail("手机没说自己收得了头像");
  await home.pc.face("muse", muse, `data:image/png;base64,${readFileSync("src-tauri/icons/32x32.png").toString("base64")}`);
  await wait("手机上画出了头像", async () => (await drawn()) > 0);
  console.log("头像来了以后", await drawn());
  shot("l3-face");
  await click("#mobile-quick-menu-btn"); await click('.mobile-quick-menu [data-lite-do="sync-open"]');
  await wait("平时的样子", async () => (await js("document.querySelector('.lite-sync-status')?.textContent"))?.includes("两边都有了"));
  shot("l4-linked");
  await click('[data-lite-do="sync-leave"]'); await click('[data-lite-do="confirm"]');
  await wait("断开了", async () => !(await js("(async()=>(await window.__TAURI_INTERNALS__.invoke('get_manager_state')).chatSync.linked)()")));
  home.close();
  await js(`window.__TAURI_INTERNALS__.invoke('remove_account',{providerId:'muse',uuid:'${muse}'}).then(()=>1)`);
  crashes("同一个 WiFi");
  for (let i = 0; i < 3 && (await js("Boolean(document.querySelector('.modal-card'))")); i++) await back();
  // 1b. 头像：聊天列表、群的拼图、成员页、群里的回答都要有
  const uid = (n) => `00000000-0000-4000-8000-0000000000b${n}`;
  const crew = [["muse", uid(1), "工作号", "#5b8cff-#7ad1ff"], ["muse", uid(2), "文案号", "#ff9a5a-#ffcf6b"], ["xiaodou", uid(3), "小豆", "#31c9a5-#8be36a"]];
  const drawFace = (colors) => {
    execFileSync("convert", ["-size", "160x160", `gradient:${colors}`, "-fill", "white", "-draw", "circle 56,72 56,82", "-draw", "circle 104,72 104,82", "-stroke", "white", "-strokewidth", "8", "-fill", "none", "-draw", "path 'M 54,104 Q 80,126 106,104'", "png24:/tmp/face.png"]);
    return `data:image/png;base64,${readFileSync("/tmp/face.png").toString("base64")}`;
  };
  const den = hostLan(8939, {
    gift: { logins: crew.map(([p, u, name]) => ({ p, u, name, at: Date.now(), born: Date.now(), light: p !== "muse", cookies: [p === "muse" ? cookie(".muse.ai", "yizhuo_e2e") : cookie(".doubao.com", "sessionid")] })), left: [] },
    onScan: () => Promise.resolve(),
  });
  await den.pc.hello(true);
  await den.pc.device(crew.map(([p, u, name]) => ({ p, u, name })));
  for (const [p, u, , colors] of crew) await den.pc.face(p, u, drawFace(colors));
  // 额度是电脑告诉手机的：一个刚问的，一个三小时前的
  await den.pc.quota("muse", uid(1), 36);
  await den.pc.quota("muse", uid(2), 88, Date.now() - 3 * 3600000 - 60000);
  await den.pc.group("g-face", "选题会", crew.map(([p, u]) => ({ providerId: p, uuid: u })));
  const asked = await den.pc.say("g-face", { text: "下周讲哪个工具好？", at: Date.now() - 90000 });
  for (const [i, line] of ["讲**语音转文字**，新手一学就会。", "同意。开头先放一段乱糟糟的录音，对比很明显。", "可以顺便做一张前后对比的封面图。"].entries()) {
    await den.pc.say("g-face", { role: "assistant", by: { providerId: crew[i][0], uuid: crew[i][1] }, name: crew[i][2], text: line, at: Date.now() - 80000 + i * 5000, task: { q: asked.id } });
  }
  await click("#mobile-quick-menu-btn"); await click('.mobile-quick-menu [data-lite-do="sync-open"]');
  await click(".lite-sync-card .lite-more summary");
  await fill("#lite-sync-code", den.code("10.0.2.2"));
  await click('[data-lite-do="sync-join"]');
  await wait("第二次连好了", async () => (await pair())?.state === "done");
  await click("#modal-cancel-btn");
  // 真的画出来了才算：是图片数据、有尺寸、看得见
  const pics = (sel) => js(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(i=>i.src.startsWith('data:image/')&&i.naturalWidth>0&&i.getBoundingClientRect().width>0)`);
  const all = async (what, sel, n) => { await wait(what, async () => { const p = await pics(sel); return p.length === n && p.every(Boolean); }); console.log("头像", what, await pics(sel)); };
  await all("聊天列表里三个号", crew.map(([p, u]) => `[data-chat-entry-id="acc:${p}:${u}"] img`).join(), 3);
  await all("群的拼图里三个号", '[data-chat-entry-id="group:g-face"] .wx-gg-cell img', 3);
  await sleep(1500); shot("f1-list");
  await click('[data-lite-tab="members"]'); await sleep(1000); shot("f2-members");
  await all("成员页三个号", crew.map(([, u]) => `.lite-members [data-switch-uuid="${u}"] img`).join(), 3);
  // 额度跟着过来了。假号的登录官网不认，是「要登录」，没有额度可看：关掉软件，在存的数据里改成登录好的再开
  sh(`am force-stop ${PKG}`); await sleep(1500);
  adb("root"); await sleep(4000); adb("wait-for-device");
  const own = (c) => sh(`cd /data/data/${PKG} && ${c}`);
  const boxes = own("find . -name \"accounts.db*\"").split("\n").map((x) => x.trim()).filter(Boolean);
  console.log("存数据的文件", boxes.join(" "));
  const box = boxes.find((x) => x.endsWith("accounts.db"));
  for (const x of ["", "-wal"]) {
    rmSync(`/tmp/a.db${x}`, { force: true });
    if (boxes.includes(box + x)) writeFileSync(`/tmp/a.db${x}`, adb("exec-out", `cat /data/data/${PKG}/${box}${x}`));
  }
  console.log("取出来", readFileSync("/tmp/a.db").length, readFileSync("/tmp/a.db").subarray(0, 15).toString("latin1"));
  const kept = new DatabaseSync("/tmp/a.db");
  const fixed = kept.prepare("UPDATE accounts SET payload=json_set(payload,'$.authState','authenticated') WHERE id IN (?,?)").run(`muse:${uid(1)}`, `muse:${uid(2)}`);
  kept.exec("PRAGMA wal_checkpoint(TRUNCATE)"); kept.close();
  adb("push", "/tmp/a.db", "/data/local/tmp/a.db"); sh("chmod 644 /data/local/tmp/a.db"); own(`cat /data/local/tmp/a.db > ${box}; rm -f ${box}-wal ${box}-shm`);
  console.log("改成登录好的", box, Number(fixed.changes));
  start(); await sleep(15000); await connect(isApp);
  await click('[data-lite-tab="members"]');
  const QUOTA_OK = /36%.*｜36%；.*88%.*3 小时前更新｜88%/;
  // 号没登录时额度不收，重开后要等它再连上电脑才来，慢的时候要半分钟
  const quotaBars = () => js(`[1,2].map(n=>document.querySelector('.lite-members [data-switch-uuid="00000000-0000-4000-8000-0000000000b'+n+'"]')?.innerText.replace(/\\s+/g,' ')+'｜'+(document.querySelector('.lite-members [data-switch-uuid="00000000-0000-4000-8000-0000000000b'+n+'"] .lm-quota-bar i')?.style.width??'没有进度条')).join('；')`);
  let bars = "";
  for (let i = 0; i < 45 && !QUOTA_OK.test(bars); i++) { await sleep(1000); bars = await quotaBars(); }
  shot("f2-quota");
  console.log("成员页的额度", bars);
  if (!QUOTA_OK.test(bars)) fail(`成员页的额度不对：${bars}`);
  await click('[data-lite-tab="chats"]');
  await click('[data-select-group-id="g-face"]');
  await all("群里三条回答", ".group-msg.assistant .group-msg-avatar img, .group-msg.assistant .avatar img", 3);
  await sleep(1000); shot("f3-group");
  // 真的按住头像：输入框里多一个 @，不会跑进私聊
  const face = await js("(()=>{const r=document.querySelector('.group-msg.assistant .group-msg-avatar-btn').getBoundingClientRect();return [(r.left+r.width/2)*devicePixelRatio,(r.top+r.height/2)*devicePixelRatio].map(Math.round).join(' ')})()");
  sh(`input swipe ${face} ${face} 900`); await sleep(1500); shot("f4-mention");
  if (!(await js("document.querySelector('#group-chat-input')?.value.startsWith('@工作号')"))) fail("按住头像没有 @ 它");
  await fill("#group-chat-input", "");
  await back();
  if (!(await js("Boolean(document.querySelector('.lm-header'))"))) await back(); // 先收键盘
  // 群发：登录是假的，三个都不能勾，「去登录」真的打开那个号
  await click("#mobile-quick-menu-btn"); await click('.mobile-quick-menu [data-lite-do="blast-open"]');
  await sleep(600); shot("f5-blast");
  const rows = await js("[...document.querySelectorAll('.lite-blast-row')].map(r=>r.innerText.replace(/\\s+/g,' ')+(r.classList.contains('off')?'｜不能勾':'｜能勾')).join('；')");
  console.log("群发里的号", rows);
  if (!rows.includes("工作号") || !rows.includes("小豆")) fail("群发里少了号");
  if (await js("Boolean(document.querySelector('[data-lite-do=\"blast-login\"]'))")) {
    await click('[data-lite-do="blast-login"]'); await sleep(6000); shot("f6-login");
    if (await js("Boolean(document.querySelector('.lite-blast-card'))").catch(() => false)) fail("点「去登录」没反应");
    await back(); await sleep(1500);
  } else await click("#modal-cancel-btn");
  // 收尾：直接叫后台删的，界面不会自己跟着变，重新载入一次
  await js(`(async()=>{const call=window.__TAURI_INTERNALS__.invoke;await call('chat_sync_leave',{everywhere:true});for(const [p,u] of ${JSON.stringify(crew)})await call('remove_account',{providerId:p,uuid:u});await call('delete_group_chat',{groupId:'g-face'});document.dispatchEvent(new Event('yizhuo-web-data-wiped'));setTimeout(()=>location.reload(),2500);return 1})()`);
  await sleep(8000); await connect(isApp);
  // 重新载入会回到上次开着的群，先退到列表
  if (!(await js("Boolean(document.querySelector('.lm-header'))"))) await back();
  if (!(await js("Boolean(document.querySelector('[data-chat-entry-id=\"group:g-lan\"]'))"))) fail("没回到聊天列表");
  if (await js("Boolean(document.querySelector('[data-chat-entry-id=\"group:g-face\"]'))")) fail("头像那一段没收拾干净");
  den.close();
  crashes("头像");
  // 2. 走自己的中转
  await click("#mobile-quick-menu-btn"); await click('.mobile-quick-menu [data-lite-do="sync-open"]');
  const relay = spawn(process.execPath, ["relay/server.mjs", "8937", "/tmp/relay.db"], { stdio: ["ignore", "pipe", "inherit"] });
  process.on("exit", () => relay.kill());
  await new Promise((ok) => relay.stdout.once("data", ok));
  const pc = new SyncPeer("http://127.0.0.1:8937", { name: "书房的电脑" });
  const helper = { providerId: "muse", uuid: "00000000-0000-4000-8000-000000000001" };
  await pc.hello(true);
  await pc.device([{ p: "muse", u: helper.uuid, name: "工作号" }]);
  await pc.group("g-pc", "出门清单", [helper], { notice: "回答要短" });
  const ask = await pc.say("g-pc", { text: "明天出门带什么", at: Date.now() - 60000 });
  await pc.say("g-pc", { role: "assistant", by: helper, name: "工作号", text: "带伞，下午有雨。", at: Date.now() - 50000, task: { q: ask.id } });
  await click(".lite-sync-card .lite-more summary");
  await fill("#lite-sync-code", pc.code("http://10.0.2.2:8937"));
  await click('[data-lite-do="sync-join"]');
  await wait("手机显示连好了", async () => (await js("document.querySelector('.lite-sync-status')?.textContent"))?.includes("两边都有了"));
  shot("s2-linked");
  await click("#modal-cancel-btn");
  await wait("电脑的群到了手机", async () => (await text()).includes("出门清单"));
  shot("s3-home");
  await click('[data-select-group-id="g-pc"]');
  const chat = () => js("document.querySelector('.group-messages')?.innerText ?? ''");
  await wait("电脑上聊的，手机上有", async () => { const c = await chat(); return c.includes("下午有雨") && c.includes("工作号"); });
  await pc.live([{ groupId: "g-pc", name: "工作号" }]);
  await wait("看到电脑那边正在答", () => js("Boolean(document.querySelector('.lite-live-bar'))"));
  shot("s4-group");
  await pc.live([]);
  // 长按一条回答出菜单，引用放进输入框；「···」里开免打扰
  const at = await js("(()=>{const r=[...document.querySelectorAll('.group-msg.assistant .group-bubble')].at(-1).getBoundingClientRect();return [(r.left+40)*devicePixelRatio,(r.top+r.height/2)*devicePixelRatio].map(Math.round).join(' ')})()");
  sh(`input swipe ${at} ${at} 900`); await sleep(1200); shot("s6-msg-menu");
  if (await js("Boolean(document.querySelector('.lite-msg-menu'))")) {
    await click('.lite-msg-menu [data-lite-msg="quote"]');
    await wait("引用显示在输入框里", () => js("document.querySelector('.group-quote-bar-text')?.textContent.includes('带伞')"));
    shot("s7-quote");
  } else fail("长按回答没出菜单");
  await click(".wx-mob-group-header .lite-dots"); shot("s8-info");
  await click('.lite-info [data-lite-do="mute"]');
  await wait("免打扰存下来了", () => js("(async()=>(await window.__TAURI_INTERNALS__.invoke('get_manager_state')).settings.mutedChats?.includes('group:g-pc'))()"));
  await back();
  // 切到后台再回来，补上中间的
  sh("input keyevent 3"); await sleep(8000);
  await pc.say("g-pc", { text: "手机锁屏时电脑上说的" });
  sh(`am start -n ${PKG}/.MainActivity`); await sleep(3000); await connect(isApp);
  await wait("回到前台补齐", async () => (await chat()).includes("手机锁屏时"));
  shot("s5-back");
  const sent = JSON.stringify(await pc.pull());
  if (!sent.includes('"platform":"android"')) fail("电脑上看不到这台手机");
  // 只有聊天和名字出得去
  const keys = new Set((await pc.pull()).filter((x) => x.t === "dev").flatMap((d) => d.accounts.flatMap(Object.keys)));
  console.log("手机传出来的账号信息只有", [...keys].join());
  if ([...keys].some((k) => !["p", "u", "name", "who", "same"].includes(k))) fail("传了多余的账号信息");
  crashes("同步");
  await back();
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
  await pc.say("g-pc", { text: "手机关着时电脑上说的" });
  await wait("重开后接着同步", () => js(`(async()=>JSON.stringify((await window.__TAURI_INTERNALS__.invoke('get_manager_state')).groupChats).includes('手机关着时'))()`));
  relay.kill();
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
  // 系统把窗口拆掉重建以后（换壁纸颜色、网页进程没了），返回键还要管用。以前第一次按返回就闪退
  sh("logcat -c");
  const raw = (method) => ws.send(JSON.stringify({ id: ++id, method, params: {} }));
  for (const [what, rebuild] of [
    ["换壁纸颜色", () => sh(`settings put secure theme_customization_overlay_packages '{"android.theme.customization.system_palette":"FF5722","android.theme.customization.accent_color":"FF5722","android.theme.customization.color_source":"preset","_applied_timestamp":${Date.now()}}'`)],
    ["网页进程没了", () => raw("Page.crash")],
    ["网页进程又没了", () => raw("Page.crash")],
  ]) {
    await connect(isApp);
    const before = pid();
    await js("window.__sameWindow = 1");
    rebuild();
    await sleep(12000);
    if (!pid()) { fail(`${what}以后，软件退出了`); start(); await sleep(15000); continue; }
    const open = await fetch("http://127.0.0.1:9444/json").then((r) => r.json()).then((l) => l.filter((x) => isApp(x.url)).length).catch(() => 0);
    await connect(isApp);
    const rebuilt = !(await js("window.__sameWindow"));
    console.log(`::notice title=android window::${what}：窗口重建了 ${rebuilt}，页面 ${open} 个`);
    if (what !== "换壁纸颜色" && !rebuilt) fail(`${what}，窗口没重建，这一条没测到`);
    if (open !== 1) fail(`${what}以后有 ${open} 个页面，应该只有一个`);
    await click("#settings-btn");
    await back();
    if (await js("Boolean(document.querySelector('.modal-card'))")) fail(`${what}以后，按返回没关掉设置`);
    await back();
    if (pid() !== before) fail(`${what}以后按返回，软件退出了`);
    if (!/MainActivity/.test(sh("dumpsys activity activities | grep -m1 topResumedActivity"))) fail(`${what}以后按一次返回就离开了一桌`);
    crashes(what);
  }
  shot("e3-rebuilt");
  // 开发者选项里「不保留活动」：离开时窗口被收走，不能算闪退，回来还能用
  sh("settings put global always_finish_activities 1; logcat -c");
  sh("input keyevent 3"); await sleep(6000);
  crashes("窗口被系统收走");
  start(); await sleep(15000); await connect(isApp);
  if (!(await js("document.querySelectorAll('.lm-member').length"))) fail("窗口被系统收走再回来，成员没了");
  sh("settings put global always_finish_activities 0");
} catch (e) {
  fail(String(e?.message ?? e));
  shot("z-error");
}
crashes("最后");
console.log(sh(`logcat -d -v brief --pid=${pid() || 0} | grep -iE "error|exception|denied" | grep -viE "chromium.*(cookie|token)|authorization" | cut -c1-200 | tail -40`));
console.log(`::notice title=android::问题 ${bad} 个`);
process.exit(bad ? 1 : 0);
