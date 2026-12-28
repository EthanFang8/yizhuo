// 手机界面截图：用编的数据在无头浏览器里逐页打开，顺带找出挤出屏幕或太小点不到的按钮。
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 换个 PORT 就能几份同时跑，用 ONLY 分开
const PORT = Number(process.env.PORT) || 4178;
mkdirSync("shots", { recursive: true });
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
createServer((q, r) => {
  let u = new URL(q.url, "http://x").pathname;
  if (u === "/") u = "/index.html";
  const f = u === "/mock.js" ? "scripts/mobile-mock.js" : join("dist", u);
  if (!existsSync(f)) { r.statusCode = 404; return r.end(); }
  r.setHeader("content-type", mime[extname(f)] ?? "application/octet-stream");
  let b = readFileSync(f);
  if (u === "/index.html") b = String(b).replace("<head>", '<head><script src="/mock.js"></script>');
  r.end(b);
}).listen(PORT);

const chrome = spawn(process.env.CHROME || "google-chrome", ["--headless=new", "--no-sandbox", "--overscroll-history-navigation=0", "--disable-features=OverscrollHistoryNavigation", `--remote-debugging-port=${PORT + 5000}`, `--user-data-dir=/tmp/ch${PORT}`, "about:blank"], { stdio: "ignore" });
let page;
for (let i = 0; i < 40 && !page; i++) {
  await sleep(500);
  page = await fetch(`http://127.0.0.1:${PORT + 5000}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === "page")).catch(() => null);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const waiting = new Map();
let bad = 0;
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.method === "Runtime.exceptionThrown") {
    bad++;
    console.log("EXC", String(d.params.exceptionDetails.exception?.description ?? "").slice(0, 300));
  }
  waiting.get(d.id)?.(d);
  waiting.delete(d.id);
};
const send = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const js = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send("Runtime.enable");
await send("Page.enable");
const phone = () => send("Emulation.setDeviceMetricsOverride", { width: 393, height: 852, deviceScaleFactor: 2, mobile: true });
await phone();
await send("Emulation.setTouchEmulationEnabled", { enabled: true });

const CHECK = `(()=>{const o=[];const vis=e=>e.offsetParent!==null||getComputedStyle(e).position==='fixed';
for(const e of document.querySelectorAll('button,[role=button],input,select,textarea')){if(!vis(e))continue;const r=e.getBoundingClientRect();if(!r.width)continue;
const n=(e.id||e.className)+' | '+(e.textContent||e.ariaLabel||'').trim().slice(0,24);
if(r.left<-1||r.right>innerWidth+1)o.push('OUT '+n+' '+Math.round(r.left)+'-'+Math.round(r.right));
if((r.height<32||r.width<28)&&!/checkbox|radio|range|file/.test(e.type))o.push('SMALL '+n+' '+Math.round(r.width)+'x'+Math.round(r.height))}
if(document.documentElement.scrollWidth>innerWidth)o.push('PAGE '+document.documentElement.scrollWidth);return o})()`;
const seen = new Set();
const grab = async (name) => {
  await sleep(350);
  for (const x of (await js(CHECK)) ?? []) if (!seen.has(x)) { seen.add(x); console.log(name, x); }
  const s = await send("Page.captureScreenshot", { format: "jpeg", quality: 60 });
  writeFileSync(`shots/${name}.jpg`, Buffer.from(s.result.data, "base64"));
};
const open = async (hash = "", theme = "light", ready = ".lite-mobile") => {
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await send("Page.navigate", { url: "about:blank" });
  await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/${hash}` });
  for (let i = 0; i < 40; i++) { await sleep(150); if (await js(`Boolean(document.querySelector('${ready}'))`)) break; }
  await sleep(400);
};
const go = async (name, ...sel) => {
  for (const s of sel) {
    const ok = await js(`(()=>{const e=document.querySelector(${JSON.stringify(s)});if(!e)return false;e.scrollIntoView({block:'nearest'});e.click();return true})()`);
    if (!ok) { bad++; console.log(name, "没有", s); }
    await sleep(350);
  }
  await grab(name);
};

// 真的按住不放
const hold = async (sel) => {
  const [x, y] = await js(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();return [r.left+60,r.top+Math.min(30,r.height/2)]})()`);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await sleep(900);
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(300);
};

const only = process.env.ONLY ? process.env.ONLY.split(",") : null;
const step = async (name, fn) => { if (!only || only.includes(name)) await fn(); };
await step("empty", async () => { await open("#empty"); await grab("01-empty"); });
await step("few", async () => { await open("#few"); await grab("02-members-only"); });
await step("home", async () => { await open("#home"); await grab("03-home"); await go("04-plus", "#mobile-quick-menu-btn"); await open("#home", "dark"); await grab("05-home-dark"); });
await step("group", async () => {
  await open("#home"); await go("06-group", '[data-select-group-id="g1"]');
  await go("07-pick", "#wx-group-target-popover-btn"); await go("08-group-settings", "#wx-target-popover-close", ".lite-dots", '[data-lite-do="members"]');
  await open("#home", "dark"); await go("09-group-dark", '[data-select-group-id="g1"]');
  await open("#home"); await go("10-group-empty", '[data-select-group-id="g2"]');
});
await step("newgroup", async () => { await open("#home"); await go("11-newgroup", "#mobile-quick-menu-btn", '[data-quick-action="create-group"]'); });
await step("add", async () => { for (const p of ["muse", "dot", "xiaodou"]) { await open("#empty"); await go(`12-add-${p}`, `[data-quick-add-provider="${p}"]`); } });
await step("account", async () => {
  for (const u of ["m1", "d1", "d2", "x1"]) { await open("#home"); await go(`13-open-${u}`, `[data-switch-uuid="${u}"]`); }
  await open("#home"); await go("14-members", '[data-lite-tab="members"]'); await go("14-account-settings", '[data-switch-uuid="d1"]', ".lite-dots", '[data-rename-uuid="d1"]');
});
await step("settings", async () => {
  for (const t of ["general", "appearance", "notifications", "network"]) { await open("#home"); await go(`15-settings-${t}`, "#settings-btn", `[data-settings-tab="${t}"]`); }
  await go("16-update", "#about-check-update-btn", "#about-open-update-btn");
  for (const t of ["general", "appearance", "notifications"]) {
    await open("#home");
    await go(`15-settings-${t}-more`, "#settings-btn", `[data-settings-tab="${t}"]`, ...(t === "general" ? [] : [".lite-more > summary"]));
  }
});
// 总结、常用话、谁收不到文件。手机一遍，电脑一遍
const FILE = `(()=>{const e=document.querySelector("#group-file-input"),d=new DataTransfer();
for(const [n,m,mb] of [["旅行.mp4","video/mp4",3],["长片.mp4","video/mp4",210]])d.items.add(new File([new Uint8Array(mb*1048576)],n,{type:m}));
e.files=d.files;e.dispatchEvent(new Event("change",{bubbles:true}))})()`;
const DRAFT = `(()=>{const e=document.querySelector("#group-chat-input");e.value="@全体成员 看看这个";e.dispatchEvent(new Event("input",{bubbles:true}))})()`;
const useful = async (n, enter) => {
  await enter(); await go(`${n}-1-round`, ".group-chat-title");
  await go(`${n}-2-who`, '[data-lite-panel="who"]');
  await go(`${n}-3-phrases`, '[data-lite-panel="phrases"]');
  await go(`${n}-4-summary`, '[data-lite-panel="phrases"]', "[data-lite-summarize]");
  await js(DRAFT); await js(FILE); await sleep(1500); await grab(`${n}-5-files`);
  console.log(n, "提醒：", await js(`document.querySelector("#lite-file-notes")?.innerText`), "|", await js(`document.querySelector("#wx-top-toast,.wx-top-toast,.notice-bar")?.innerText`));
};
await step("useful", async () => {
  await useful("17-phone", async () => { await open("#team"); await js(`document.querySelector('[data-select-group-id="g1"]').click()`); await sleep(500); });
  // 私聊里也要提醒
  await open("#home"); await go("17-phone-6-direct", '[data-switch-uuid="d1"]');
  await js(FILE.replace("#group-file-input", "#direct-file-input")); await sleep(1500); await grab("17-phone-6-direct");
  const note = await js(`document.querySelector(".lite-file-note")?.innerText`);
  console.log("私聊提醒：", note);
  if (!note?.includes("收不到「旅行.mp4」")) bad++;
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 760, deviceScaleFactor: 1.5, mobile: false });
  await useful("18-pc", () => open("?windows=1#team", "light", ".group-chat-stage"));
  await open("?windows=1#team", "dark", ".group-chat-stage"); await go("19-pc-dark", '[data-lite-panel="phrases"]');
});
// 群里的图片和文件转给别人；Grok 登录卡住时的办法。手机一遍，电脑一遍
const same = (what, got, want) => { console.log(what, "：", got); if (got !== want) { bad++; console.log("不对，应该是", want); } };
const media = async (n) => {
  await grab(`${n}-1-media`);
  await go(`${n}-2-forward`, '[data-lite-forward="cache:plan.docx"]', '[data-lite-forward="cache:pic.png"]', '[data-lite-forward="cache:pic.png"]');
  same("输入框里的附件", await js(`document.querySelectorAll("[data-remove-group-attach-idx]").length`), 2);
  await go(`${n}-3-quote`, '[data-quote-group-msg-id="b2"]');
  same("引用只有图的消息", await js(`document.querySelector(".group-quote-bar-text")?.innerText`), "引用 小豆：[图片] 宜兰海报.png");
};
await step("media", async () => {
  await open("#media"); await js(`document.querySelector('[data-select-group-id="g1"]').click()`); await sleep(500); await media("27-phone");
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 760, deviceScaleFactor: 1.5, mobile: false });
  await open("?windows=1#media", "light", ".group-chat-stage"); await media("28-pc");
  await open("?windows=1#media", "dark", ".group-chat-stage"); await grab("28-pc-4-dark");
  await open("?windows=1#media", "light", ".group-chat-stage");
  await go("29-grok-1-login", "#desktop-quick-plus-btn", ".wx-plus-item[data-lite-open-grok]", "#lite-grok-login-btn");
  await go("29-grok-2-other-way", '[data-lite-grok-login="direct"]');
  same("换一种方式后不再写代码", await js(`document.querySelectorAll(".lite-claude-card .lite-cmd code").length`), 0);
});
// 「···」、怎么聊、群公告、图片文件、搜索、笔记、解散群
await step("rich", async () => {
  await phone(); await send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const group = '[data-select-group-id="g1"]', panel = (a) => [".lite-dots", `[data-lite-do="${a}"]`];
  await open("#rich"); await hold(".lm-group"); await grab("30-phone-1-row-menu");
  same("长按一行出菜单", await js(`Boolean(document.querySelector(".lite-menu"))`), true);
  await open("#rich"); await go("30-phone-1-members", '[data-lite-tab="members"]');
  await open("#rich"); await go("30-phone-1-chat", group); await hold(".group-msg.assistant .group-bubble"); await grab("30-phone-1-msg-menu");
  same("长按回答出菜单", await js(`[...document.querySelectorAll(".lite-msg-menu .lite-menu-item")].map(e=>e.textContent.trim()).join()`), "复制,选文字,存笔记,转发…,引用");
  await go("30-phone-1-forward", '[data-lite-msg="forward"]', '[data-lite-do="forward-to"]');
  same("转发只放进输入框", await js(`Boolean(document.querySelector("#group-chat-input, #cue-direct-input")?.value) && !window.__calls.some((c) => c.startsWith("send_"))`), true);
  await open("#rich"); await go("30-phone-2-panel", group, ".lite-dots");
  for (const a of ["notice", "roles", "files", "disband"]) { await open("#rich"); await go(`30-phone-3-${a}`, group, ...panel(a)); }
  await open("#rich"); await go("30-phone-4-mode", group, '[data-lite-panel="mode"]');
  await open("#rich"); await go("30-phone-5-direct", '[data-switch-uuid="d1"]', ".lite-dots");
  await open("#rich"); await js(`(()=>{const e=document.querySelector("#mobile-messages-search");e.value="封面";e.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  await sleep(700); await grab("30-phone-6-search");
  same("搜得到以前的话", await js(`document.querySelectorAll("[data-lite-hit]").length>0`), true);
});
// 私聊的旧话题：能翻、能搜、删要点两下；断网说人话；登录粘贴网址
await step("topics", async () => {
  const same = (what, got, want) => { if (got !== want) { bad++; console.log(what, "不对：", got, "应是", want); } };
  const count = () => js(`document.querySelectorAll("#direct-topic-list .direct-topic-item").length`);
  await open("#rich"); await go("40-topics-1", '[data-switch-uuid="d1"]', "#direct-topics-toggle-btn");
  same("先列二十段", await count(), 20);
  await go("40-topics-2-more", "[data-more-topics]");
  same("全翻出来", await count(), 34);
  await js(`(()=>{const e=document.querySelector("#direct-topic-search");e.value="种花";e.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  await sleep(700); await grab("40-topics-3-search");
  same("搜得到聊过的话", await count(), 1);
  await go("40-topics-4-ask", "#direct-topic-list [data-delete-topic-id]");
  same("先问再删", await js(`!window.__calls.includes("delete_direct_chat_topic")`), true);
  await open("#rich", "dark"); await go("40-topics-5-dark", '[data-switch-uuid="d1"]', "#direct-topics-toggle-btn");
  // 电脑：平常大小，和能缩到的最小
  for (const [theme, width, height] of [["light", 1180, 760], ["dark", 760, 520]]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1.5, mobile: false });
    await open("?windows=1#rich", theme, ".wx-stage"); await go(`40-topics-pc-${theme}`, '[data-switch-uuid="d1"]', "#direct-topics-toggle-btn");
    same("单子没跑出去", await js(`(()=>{const a=document.querySelector(".direct-topics-popover").getBoundingClientRect(),b=document.querySelector(".wx-stage").getBoundingClientRect();return a.left>=b.left&&a.right<=b.right&&a.bottom<=innerHeight})()`), true);
  }
  await phone();
  await open("#rich"); await go("40-topics-6-offline", '[data-switch-uuid="x1"]');
  same("断网说人话", await js(`document.querySelector(".group-error-box span")?.textContent.trim()`), "连不上，看看网络通不通，再试一次。");
  await open("#home"); await go("40-topics-7-paste", '[data-switch-uuid="d2"]', "#dot-toggle-paste-btn");
});
// 成员页的额度进度条；左右滑切页，不和滚动、长按、输入框、系统返回手势打架
await step("swipe", async () => {
  await phone(); await send("Emulation.setTouchEmulationEnabled", { enabled: true });
  for (const theme of ["light", "dark"]) { await open("#quota", theme); await go(`31-phone-quota-${theme}`, '[data-lite-tab="members"]'); }
  same("有额度的才画进度条，长短和文字一样", await js(`[...document.querySelectorAll(".lm-member")].map(r=>{const i=r.querySelector(".lm-quota-bar i");return i?parseInt(i.style.width):"-"}).join()`), "42,91,18,100,100,64,-,-,5,-,20");
  same("电脑传来的，过了一小时才写是多久前的", await js(`[1,2,6,9].map(n=>document.querySelector('.lm-member[data-switch-uuid="q'+n+'"] .lm-quota-note').textContent.match(/3 小时前更新|1 天前更新|早先的数据/)?.[0]??"-").join()`), "-,3 小时前更新,1 天前更新,早先的数据");
  same("每行还是一样高", await js(`new Set([...document.querySelectorAll(".lm-member")].map(r=>Math.round(r.getBoundingClientRect().height))).size`), 1);
  const swipe = async (x, y, dx, dy, { wait = 0, slow = 15 } = {}) => {
    const touch = (type, touchPoints) => send("Input.dispatchTouchEvent", { type, touchPoints });
    await touch("touchStart", [{ x, y }]); await sleep(wait);
    for (let i = 1; i <= 6; i++) { await touch("touchMove", [{ x: x + (dx * i) / 6, y: y + (dy * i) / 6 }]); await sleep(slow); }
    await touch("touchEnd", []); await sleep(500);
  };
  const at = (what, want) => js(`document.querySelector(".settings-modal-card")?"设置":document.querySelector(".lite-tabbar")?document.querySelector(".lm-title").textContent:"别的"`).then((v) => same(what, v, want));
  await open("#rich");
  await swipe(300, 400, -150, 10); await at("左滑", "成员");
  await swipe(300, 400, -150, 10); await at("再左滑", "设置");
  await swipe(150, 500, 150, 10); await at("设置里右滑", "成员");
  await swipe(8, 400, 200, 0); await at("左边缘留给系统", "成员");
  await swipe(150, 400, 150, 10); await at("右滑", "聊天");
  await swipe(300, 500, -60, -260); await at("上下滚", "聊天");
  await swipe(300, 400, -150, 10, { slow: 160 }); await at("慢慢拖", "聊天");
  const [sx, sy] = await js(`(()=>{const r=document.querySelector("#mobile-messages-search").getBoundingClientRect();return [r.left+200,r.top+r.height/2]})()`);
  await swipe(sx, sy, -150, 0); await at("在搜索框里划", "聊天");
  const [rx, ry] = await js(`(()=>{const r=document.querySelector("[data-lite-sort]").getBoundingClientRect();return [r.left+200,r.top+30]})()`);
  await swipe(rx, ry, -150, 4, { wait: 600 }); await at("长按再拖", "聊天");
  await open("#rich"); await go("31-phone-settings", "#settings-btn");
  await js(`document.querySelector(".settings-modal-card input, .settings-modal-card select").dispatchEvent(new Event("change",{bubbles:true}))`);
  await swipe(150, 500, 150, 10); await at("设置改了没保存", "设置");
});
// 电脑版：正在答的群、新话题的确认、四页设置、账号设置
await step("pc", async () => {
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 760, deviceScaleFactor: 1.5, mobile: false });
  for (const theme of ["light", "dark"]) {
    const pc = (hash) => open(`?windows=1${hash}`, theme, ".wx-stage");
    await pc(""); await grab(`20-pc-${theme}-busy`);
    await pc("#team"); await grab(`20-pc-${theme}-done`); await go(`21-pc-${theme}-new-topic`, ".lite-dots", '.lite-info [data-lite-do="new-topic"]');
    await pc("#team"); await go(`21-pc-${theme}-members`, '[data-lite-tab="members"]');
    for (const t of ["general", "appearance", "notifications", "network"]) {
      await pc(""); await go(`22-pc-${theme}-${t}`, "#settings-btn", `[data-settings-tab="${t}"]`);
      if (t !== "network") await go(`23-pc-${theme}-${t}-more`, ".lite-more > summary");
    }
  }
  await open("?windows=1", "light", ".wx-stage"); await go("24-pc-direct", '[data-switch-uuid="x1"]');
  await open("?windows=1", "light", ".wx-stage"); await go("25-pc-login", '[data-switch-uuid="d2"]');
  await open("?windows=1", "light", ".wx-stage"); await go("26-pc-account", '[data-switch-uuid="d1"]', ".lite-dots", '[data-rename-uuid="d1"]');
});
// 群发：勾号、排队、停下、关了窗口找得回来、只补没发成的。还有长按头像 @
const blast = async (pc) => {
  const want = async (what, expr) => { if (!(await js(expr))) { bad++; console.log("群发不对：", what, await js("document.querySelector('.lite-blast-card,.lite-blast-bar')?.innerText")); } };
  const until = async (what, expr) => { for (let i = 0; i < 240; i++) { if (await js(expr)) return; await sleep(250); } bad++; console.log("群发等不到：", what); };
  const click = (s) => js(`(()=>{const e=document.querySelector(${JSON.stringify(s)});e?.click();return Boolean(e)})()`);
  const type = (v) => js(`(()=>{const e=document.querySelector("#lite-blast-text");e.value=${JSON.stringify(v)};e.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  const title = "(document.querySelector('.lite-blast-top strong')?.textContent??'')";
  {
    const n = pc ? "41-pc-blast" : "40-phone-blast";
    await send("Emulation.setTouchEmulationEnabled", { enabled: !pc });
    if (pc) await send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 760, deviceScaleFactor: 1.5, mobile: false }); else await phone();
    await open(pc ? "?windows=1#blast" : "#blast", "light", pc ? ".wx-stage" : ".lite-mobile");
    await go(`${n}-1-menu`, pc ? "#desktop-quick-plus-btn" : "#mobile-quick-menu-btn");
    await go(`${n}-2-open`, '[data-lite-do="blast-open"]');
    await want("一开始没勾、不能发", "document.querySelector('#lite-blast-go').disabled&&!document.querySelector('.lite-blast-box.on')");
    await want("额度用完、没登录的勾不了", "document.querySelectorAll('.lite-blast-row.off').length===2&&document.querySelectorAll('[data-lite-do=\"blast-pick\"]').length===6");
    await click('[data-kind="muse"]'); await want("Muse 全选是 4 个", "document.querySelectorAll('.lite-blast-box.on').length===4&&document.querySelector('#lite-blast-go').disabled");
    await click('[data-kind=""]'); await type("今天有什么热点适合拍成视频？给我三个标题。");
    await want("发给 6 个号", "document.querySelector('#lite-blast-go').textContent.includes('6')&&!document.querySelector('#lite-blast-go').disabled");
    await grab(`${n}-3-picked`);
    await click("#lite-blast-go"); await until("发到第 2 个", `${title}.includes("第 2 个")`); await grab(`${n}-4-running`);
    await click("#modal-cancel-btn"); await sleep(400);
    await want("关了窗口，列表上面有进度", "document.querySelector('.lite-blast-bar')?.innerText.includes('共 6 个')"); await grab(`${n}-5-bar`);
    await click('.lite-blast-bar [data-lite-do="blast-open"]'); await sleep(300);
    await until("被说太频繁就歇一会儿", `${title}.includes("太频繁")`); await grab(`${n}-6-cooling`);
    await click('[data-lite-do="blast-stop"]'); await until("停下来", `${title}.includes("还差")`);
    await want("停在第 3 个", `window.__sent.length===3&&${title}.includes("发成了 2 个，还差 4 个")`); await grab(`${n}-7-stopped`);
    await click('[data-lite-do="blast-retry"]'); await until("补完", `${title}.includes("6 个都发出去了")`); await sleep(2600);
    await js("document.querySelector('[data-lite-do=\"blast-over\"]')&&1");
    const sent = JSON.parse(await js("JSON.stringify(window.__sent)"));
    const muse = sent.filter((x) => /^s/.test(x[1])).map((x) => x[3]);
    if (sent.map((x) => x[1]).join() !== "s1,s2,s3,s3,s4,d1,x1" || sent[3][0] !== "retry_direct_message") { bad++; console.log("补发的不对", sent); }
    if (muse.some((x, i) => i && i !== 3 && x - muse[i - 1] < 3000)) { bad++; console.log("Muse 之间隔得太近", muse); }
    await click('[data-lite-do="blast-over"]'); await sleep(400);
    await go(`${n}-8-direct`, '[data-switch-uuid="s1"]');
    await want("私聊顶栏有头像", "document.querySelector('.lite-direct-face img')?.naturalWidth>0");
    // 长按头像（电脑上右键）@ 它，再来一次不重复
    await open(pc ? "?windows=1#blast" : "#blast", "light", pc ? ".wx-stage" : ".lite-mobile");
    if (!pc) { await click('[data-select-group-id="g1"]'); await sleep(500); }
    const face = ".group-msg.assistant .group-msg-avatar-btn";
    const at = async () => {
      if (pc) return js(`document.querySelector(${JSON.stringify(face)}).dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:300,clientY:140}))`);
      const [x, y] = await js(`(()=>{const r=document.querySelector(${JSON.stringify(face)}).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
      await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); await sleep(700);
      await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await sleep(400);
    };
    await at(); await at();
    await want("头像 @ 一次", "document.querySelector('#group-chat-input')?.value==='@工作号 '&&!window.__calls.includes('switch_account')"); await grab(`${n}-9-mention`);
    // 深色看一眼；「去登录」真的打开那个号的登录页
    await open(pc ? "?windows=1#blast" : "#blast", "dark", pc ? ".wx-stage" : ".lite-mobile");
    await click(pc ? "#desktop-quick-plus-btn" : "#mobile-quick-menu-btn"); await sleep(250); await click('[data-lite-do="blast-open"]'); await sleep(300);
    await click('[data-kind="muse"]'); await grab(`${n}-a-dark`);
    await click('[data-lite-do="blast-login"]'); await sleep(900);
    await want("去登录打开那个号", "!document.querySelector('.lite-blast-card')&&window.__calls.some(c=>/switch_account|open_account/.test(c))"); await grab(`${n}-b-login`);
  }
};
await step("blast", () => blast(false));
await step("blast-pc", () => blast(true));
console.log("problems", bad);
chrome.kill();
process.exit(bad ? 1 : 0);
