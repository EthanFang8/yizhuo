// 在装好的软件里从头做一个作品：拆镜头、带着人物图出图、挑图改图、图变视频、失败重做、额度用完换号、挪删镜头、存下来、关了再开还在。
// 成员由本机冒充，照剧本回答，不登录、不耗额度。
// 用法：node scripts/studio-e2e.mjs <yizhuo.exe>
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deflateSync } from "node:zlib";
const { check, closePolicy, has, open, stopApp, type, until } = await import(process.env.E2E_DRIVER ?? "./app-e2e.mjs");

const [appExe] = process.argv.slice(2);
const PORT = 8971;
const MP4 = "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";

// 每次画一张不一样的小图。E2E_PICS 指一个文件夹就用里面的图（拍说明图用）
const crcTable = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (name, data) => { const b = Buffer.concat([Buffer.from(name), data]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(data.length); c.writeUInt32BE(crc(b)); return Buffer.concat([n, b, c]); };
const png = (seed) => {
  const [w, h] = [320, 180], raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const at = y * (w * 3 + 1) + 1 + x * 3, sun = (x - 90 - (seed * 47) % 150) ** 2 + (y - 60) ** 2 < 900;
    raw.set(sun ? [255, 240, 200] : [120 + (seed * 53 + x / 4) % 130, 130 + (seed * 31 + y / 2) % 110, 200 + (seed * 17) % 50], at);
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
};
const PICS = process.env.E2E_PICS ? readdirSync(process.env.E2E_PICS).sort().map((f) => readFileSync(join(process.env.E2E_PICS, f))) : [];
let drawn = 0;
const picture = () => { drawn += 1; return (PICS.length ? PICS[(drawn - 1) % PICS.length] : png(drawn)).toString("base64"); };
const image = () => `做好了\n![图](data:image/png;base64,${picture()})`;
const video = () => `做好了\n[视频](data:video/mp4;base64,${MP4})`;
const SPLIT = "片名：保洁阿姨\n人物和画风：阿姨 55 岁，短卷发，蓝色保洁服；小林 25 岁，白衬衫。暖色插画。\n镜头1：清早的写字楼大堂，阿姨在拖地，阳光照进来\n镜头2：电梯里，小林低头看手机，没看见阿姨\n镜头3：会议室，阿姨坐到了主位上，大家都愣住了";

// 每个成员一个地址：a 小一、b 小二。asked 记下谁收到了什么
const asked = [];
const script = { a: [], b: [] };
let hold = 0;
await new Promise((ok) => createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    const who = req.url.startsWith("/a") ? "a" : "b";
    const parts = (JSON.parse(raw || "{}").messages ?? []).flatMap((m) => (typeof m.content === "string" ? [{ text: m.content }] : m.content));
    const text = parts.map((p) => p.text ?? "").join("\n");
    const pics = parts.filter((p) => p.image_url).map((p) => p.image_url.url.split(",")[1]);
    asked.push({ who, text, pics });
    const next = script[who].shift();
    const wait = hold;
    if (wait) await sleep(wait);
    if (next === 429) {
      res.writeHead(429, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "Too Many Requests" } }));
    }
    const content = next ?? (text.includes("拆成一个个镜头") ? SPLIT : text.startsWith("做 1 段视频") ? video() : image());
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
}).listen(PORT, "127.0.0.1", ok));

const REF = PICS.length ? PICS.at(-1).toString("base64") : png(99).toString("base64");
let ui;
let failed;
try {
  ui = await open(appExe);
  await ui.size?.(1280, 860);
  const q = JSON.stringify;
  const works = async () => (await ui.invoke("studio_works")).works;
  const work = async () => (await works())[0];
  const press = (what, more = "") => ui.click(`[data-studio-do="${what}"]${more}`);
  const quiet = (what, s = 60) => until(async () => { const w = await work(); return w && !w.split && w.shots.every((x) => (!x.imageJob || x.imageJob.state === "failed") && (!x.videoJob || x.videoJob.state === "failed")) && w; }, what, s);
  const text = (s) => ui.js(`document.querySelector(${q(s)})?.innerText ?? ""`);
  const before = await ui.invoke("get_manager_state");
  for (const a of before.externalAgents) await ui.invoke("delete_external_agent", { id: a.id });
  for (const w of await works()) await ui.invoke("studio_do", { id: w.id, action: { do: "delete" } });
  for (const [name, at] of [["小一", "a"], ["小二", "b"]])
    await ui.invoke("upsert_external_agent", { id: null, kind: "openai_api", name, baseUrl: `http://127.0.0.1:${PORT}/${at}/v1`, apiKey: "k", model: "m", command: "", args: [], workdir: null, providerPreset: null, supportsVision: true, enableComputerUse: false });

  // 成员是绕过界面加的，重新载入界面才看得到
  await ui.js("location.reload()").catch(() => {});
  await sleep(2500);

  // 开始页
  await ui.click('[data-lite-tab="studio"]');
  await until(() => has(ui, "#studio-idea"), "开始页");
  check(await ui.js(`document.querySelector("#studio-split").disabled`), "没写字不能点「拆成镜头」");
  await until(async () => (await text(".studio-paste")).includes("小二"), "两个成员都列出来");
  const chosen = () => ui.js(`[...document.querySelectorAll(".studio-paste .group-target-chip.active")].map((e) => e.textContent.trim()).join()`);
  check((await chosen()) === "小一,小二", "默认都来做");
  // 软件里可能还有别的测试留下的号，按名字找
  const one = `[data-studio-do="draft-who"][data-key="api:${(await ui.invoke("get_manager_state")).externalAgents.find((a) => a.name === "小一").id}"]`;
  await ui.click(one);
  check((await chosen()) === "小二", "能去掉一个");
  await ui.click(one);
  await ui.shot("studio-1-start");
  await type(ui, "#studio-idea", "保洁阿姨其实是公司老板，3 个镜头");
  check((await text("#studio-split")).includes("耗 1 次额度"), "拆镜头写明耗几次额度");
  hold = 1500;
  await press("split");
  await until(() => has(ui, ".studio-middle .studio-bar"), "正在拆镜头");
  hold = 0;
  let w = await until(async () => { const x = await work(); return x?.shots.length === 3 && x; }, "拆成 3 个镜头");
  check(w.name === "保洁阿姨" && w.look.includes("蓝色保洁服"), "片名、人物和画风都收下了");
  check(asked.length === 1, "拆镜头只问了一次");
  await until(async () => (await ui.js(`document.querySelectorAll(".studio-row").length`)) === 3, "三行镜头");

  // 人物参考图固定在上面，每个镜头都带着
  await ui.invoke("studio_do", { id: w.id, action: { do: "add_refs", pictures: [{ mimeType: "image/png", dataBase64: REF }] } });
  await until(() => has(ui, ".studio-look .studio-ref img"), "上面看得到人物参考图");
  await press("ref-open");
  await until(() => has(ui, ".studio-sheet .studio-big img"), "参考图能放大看");
  await press("sheet-close", ".studio-close");
  check((await text(".studio-foot")).includes("耗 3 次额度"), "做图前写明耗 3 次");
  asked.length = 0;
  hold = 1800;
  await press("rest", '[data-kind="image"]');
  await until(() => has(ui, ".studio-cell.doing .studio-bar"), "正在做图");
  await ui.shot("studio-2-making");
  hold = 0;
  w = await quiet("三张图都做好");
  check(w.shots.every((s) => s.images.length === 1), "每个镜头一张图");
  check(asked.length === 3 && asked.every((a) => a.pics.length === 1 && a.pics[0] === REF), "三次都带着人物参考图");
  check(asked.every((a) => a.text.includes("蓝色保洁服")), "三次都带着人物和画风");
  check(new Set(asked.map((a) => a.who)).size === 2, "两个成员分着做");

  // 没做成：写原因、能重做
  script.a.push("这张画不了，换个说法试试"); script.b.push("这张画不了，换个说法试试");
  const [s1, s2, s3] = w.shots.map((s) => s.id);
  const cell = (id, kind) => `[data-shot="${id}"][data-kind="${kind}"]`;
  await press("make", cell(s1, "video"));
  await until(() => has(ui, `[data-studio-do="redo"]${cell(s1, "video")}`), "没做成给「重做」");
  const why = await text(`[data-row="${s1}"] .studio-cell.failed`);
  check(why.includes("这张画不了") && why.includes("耗 1 次额度") && why.includes("只用文字做"), "写了原因、耗几次、也能只用文字做");
  await ui.shot("studio-3-failed");
  script.a.length = 0; script.b.length = 0;
  asked.length = 0;
  await press("redo", cell(s1, "video"));
  w = await quiet("重做成了视频");
  const s1pic = w.shots[0].images[0];
  check(w.shots[0].videos.length === 1, "镜头 1 有视频了");
  check(asked[0].pics.length >= 1 && asked[0].text.includes("用附件里的图做开头"), "做视频时把图发过去了");
  asked.length = 0;
  await ui.invoke("studio_do", { id: w.id, action: { do: "make", shot: s2, kind: "video", note: "", from: "" } });
  w = await quiet("只用文字也能做视频");
  check(w.shots[1].videos.length === 1 && !asked[0].text.includes("用附件里的图做开头"), "只用文字时不带那张图");

  // 放大看、再来一张、改一句
  await press("sheet", cell(s1, "image"));
  await until(() => has(ui, ".studio-sheet .studio-big img"), "放大看图");
  check((await text(".studio-sheet")).match(/耗 1 次额度/g)?.length === 3, "再来一张、照这句改、做视频都写明耗额度");
  await press("more");
  w = await quiet("再来一张");
  check(w.shots[0].images.length === 2 && w.shots[0].image !== s1pic.id, "多了一张，用新的那张");
  await press("pick", `[data-take="${s1pic.id}"]`);
  await until(async () => (await work()).shots[0].image === s1pic.id, "能挑回第一张");
  await type(ui, "#studio-note", "水桶换成红色");
  asked.length = 0;
  await press("change");
  w = await quiet("照这句改");
  check(asked[0].text.includes("水桶换成红色") && asked[0].text.includes("只改下面说的") && asked[0].pics.length === 2, "改图时带着原图和人物图");
  await until(async () => (await ui.js(`document.querySelectorAll(".studio-sheet .studio-thumb img").length`)) === 3, "三张都看得到");
  await ui.shot("studio-4-pick");
  await press("ref-from");
  await until(async () => (await work()).refs.length === 2, "能当成人物参考图");
  await press("sheet-close", ".studio-close");

  // 额度用完，自动换下一个号
  const agents = (await ui.invoke("get_manager_state")).externalAgents;
  const first = w.shots[2].images[0].byName;
  script.a = Array(3).fill("今日图片生成额度已用完，请明天再来"); script.b = [];
  asked.length = 0;
  await ui.invoke("studio_do", { id: w.id, action: { do: "make", shot: s3, kind: "image", note: "", from: "" } });
  await ui.invoke("studio_do", { id: w.id, action: { do: "make", shot: s2, kind: "image", note: "", from: "" } });
  w = await quiet("额度用完换号");
  const did = asked.map((a) => a.who).join("");
  console.log("  换号经过", did, first, agents.length);
  check(w.shots[1].images.length === 2 && w.shots[2].images.length === 2 && did.includes("a"), "小一说额度用完，小二接着做完了");
  check(w.shots[1].images[1].byName === "小二" && w.shots[2].images[1].byName === "小二", "写着是小二做的");
  script.a = [];

  // 说太频繁：不算没做成，写明在等、没耗额度，等够了自动再来，还是那个号
  script.a = [429]; script.b = [429];
  asked.length = 0;
  await ui.invoke("studio_do", { id: w.id, action: { do: "make", shot: s2, kind: "video", note: "", from: "" } });
  const line = `[data-row="${s2}"]`;
  await until(async () => (await text(line)).includes("在排队"), "说太频繁就排队等", 15);
  const waiting = await text(line);
  check(waiting.includes("分钟") && waiting.includes("自动再试") && waiting.includes("没耗额度") && waiting.includes("停"), `写明多久后再试、没耗额度、能停（${waiting.replace(/\s+/g, " ")}）`);
  check((await text(".studio-foot")).includes("1 个在排队") && !(await text(".studio-foot")).includes("没做成"), "下面也写着在排队，不算没做成");
  await ui.shot("studio-5-in-line");
  w = await quiet("等够了自动做好", 90);
  check(w.shots[1].videos.length === 2 && asked.length === 2 && asked[0].who === asked[1].who, "没换号，同一个号接着做完了");
  script.a = []; script.b = [];

  // 正在打字时别的镜头做好了，字和光标都还在
  hold = 1200;
  await ui.invoke("studio_do", { id: w.id, action: { do: "make", shot: s1, kind: "image", note: "", from: "" } });
  await ui.js(`(() => { const e = document.querySelector("#studio-t-${s2}"); e.focus(); e.value += "，电梯灯是暖黄色"; e.setSelectionRange(3, 3); e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  w = await quiet("打字时做好一张");
  hold = 0;
  await sleep(1000);
  const typed = await ui.js(`(() => { const e = document.querySelector("#studio-t-${s2}"); return [document.activeElement === e, e.selectionStart, e.value]; })()`);
  check(typed[0] && typed[1] === 3 && typed[2].endsWith("电梯灯是暖黄色"), "画面更新了，字和光标没丢");
  check((await work()).shots[1].text.endsWith("电梯灯是暖黄色"), "打的字自己存了");

  // 按下还没松开时有新消息，按钮不会被换掉，这一下不会白点
  const held = await ui.js(`(async () => {
    const e = document.querySelector('[data-studio-do="who"]');
    e.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await window.__TAURI_INTERNALS__.invoke("studio_do", { id: ${q(w.id)}, action: { do: "rename", name: "保洁阿姨" } });
    await new Promise((ok) => setTimeout(ok, 400));
    const still = e.isConnected;
    e.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    e.click();
    await new Promise((ok) => setTimeout(ok, 200));
    return [still, e.isConnected, Boolean(document.querySelector(".studio-who-row"))];
  })()`);
  check(held.join() === "true,false,true", "点到一半有新消息，这一下照样算数");
  await press("who");

  // 挪、加、删
  await press("shot-up", `[data-shot="${s3}"]`);
  await until(async () => (await work()).shots[1].id === s3, "镜头能往上挪");
  await press("shot-add");
  await until(async () => (await work()).shots.length === 4, "加一个镜头");
  await press("shot-del", `[data-shot="${s2}"]`);
  await until(async () => (await text(`[data-row="${s2}"] .studio-x`)).includes("删掉？"), "删之前再问一下");
  check((await work()).shots.length === 4, "点一下还没删");
  await press("shot-del", `[data-shot="${s2}"]`);
  await until(async () => (await work()).shots.length === 3, "第二下才删");

  // 做到一半停
  hold = 3000;
  await press("make", cell(s3, "video"));
  await press("stop", cell(s3, "video"));
  await until(async () => !(await work()).shots.find((s) => s.id === s3).videoJob, "能停");
  await sleep(3500);
  hold = 0;
  check((await work()).shots.find((s) => s.id === s3).videos.length === 0, "停了以后不会再冒出来");

  // 视频放得出来、全部存下来
  await press("sheet", cell(s1, "video"));
  await until(() => ui.js(`Boolean(document.querySelector(".studio-big video")?.src.startsWith("blob:"))`), "视频拿到了");
  if (process.platform !== "linux") await until(() => ui.js(`document.querySelector(".studio-big video").readyState >= 2`), "视频放得出来", 20);
  await press("sheet-close", ".studio-close");
  const dir = mkdtempSync(join(tmpdir(), "yizhuo-studio-"));
  await ui.invoke("studio_export", { id: w.id, shot: null, kind: null, dir });
  const saved = readdirSync(join(dir, "保洁阿姨")).sort();
  check(saved.join() === "镜头01.mp4,镜头01.png,镜头02.png", `按镜头存下来：${saved.join()}`);
  await ui.shot("studio-6-board");
  await ui.js(`document.documentElement.dataset.theme = "dark"`);
  await ui.shot("studio-7-dark");

  // 关了再开
  hold = 6000;
  asked.length = 0;
  await ui.invoke("studio_do", { id: w.id, action: { do: "make", shot: s1, kind: "image", note: "", from: "" } });
  await until(() => asked.length > 0, "又派了一张");
  await stopApp();
  hold = 0;
  ui = await open(appExe);
  await ui.size?.(1280, 860);
  await ui.click('[data-lite-tab="studio"]');
  await until(async () => (await ui.js(`document.querySelectorAll(".studio-row").length`)) === 3, "关了再开，作品还在");
  await until(async () => (await text(`[data-row="${s1}"]`)).includes("一桌关了"), "做到一半的写明了原因");
  await until(() => has(ui, `[data-row="${s1}"] .studio-open img`), "原来的图也在");
  await press("stop", cell(s1, "image"));
  await until(async () => !(await work()).shots[0].imageJob, "点「算了」就清掉");

  // 自己分好的脚本不耗额度
  asked.length = 0;
  await press("new");
  await type(ui, "#studio-idea", "镜头1：小猫在窗台\n镜头2：小猫跳下来");
  await press("lines");
  await until(async () => (await works()).some((x) => x.shots.length === 2), "直接用分好的两段");
  check(asked.length === 0, "没问任何成员");
  await ui.click('[data-lite-tab="chats"]');
  await until(async () => !(await has(ui, ".studio-stage")), "切回聊天，工作台让开");
  for (const x of await works()) await ui.invoke("studio_do", { id: x.id, action: { do: "delete" } });
  check((await works()).length === 0, "作品能删掉");
  for (const a of (await ui.invoke("get_manager_state")).externalAgents) await ui.invoke("delete_external_agent", { id: a.id });
  check(existsSync(join(dir, "保洁阿姨", "镜头01.png")), "删了作品，存出来的还在");
  console.log("创作工作台：都过了");
} catch (err) {
  failed = err;
  console.error("work", JSON.stringify((await ui?.invoke("studio_works").catch(() => null))?.works[0]?.shots.map((s) => [s.imageJob, s.videoJob]) ?? null).slice(0, 1500));
  console.error("asked", JSON.stringify(asked.map((a) => ({ who: a.who, text: a.text.slice(0, 90), pics: a.pics.length }))));
  await ui?.shot("studio-failed").catch(() => {});
} finally {
  await stopApp();
  closePolicy?.();
}
if (failed) { console.error(failed); process.exit(1); }
process.exit(0);
