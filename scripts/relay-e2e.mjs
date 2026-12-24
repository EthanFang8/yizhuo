// 在装好的软件里真点一遍 0.1.11 的新东西：分段接力、额度用完换人、断线标出来、恢复后自动补答、关掉重开接着做。
// 群里的成员是本机冒充的 API 成员，不登录任何账号，不耗额度。断网用关掉再打开本机服务来模拟。
// 用法：node scripts/relay-e2e.mjs <yizhuo.exe>
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { check, closePolicy, has, open, q, stopApp, type, until } from "./app-e2e.mjs";

const [appExe] = process.argv.slice(2);
const PORT = 8934;
const NAMES = { a: "一号", b: "二号", c: "三号" };
const INPUT = "#group-chat-input";

const asked = []; // 每次真正答出来的：谁、第几段
const refused = []; // 额度用完被退回来的
const left = { a: 2, b: 99, c: 99 };
let slow = 500;
let cutNext = false;
let tooOften = 0; // 接下来几次回「太频繁」
let knocks = 0;
const noVideo = new Set(); // 做视频到上限的，聊天照样能聊
let api;
const partOf = (text) => Number(text.match(/这次只做第 (\d+) 段/)?.[1] ?? 0);
const startApi = () =>
  new Promise((ok, fail) => {
    api = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", async () => {
        if (!raw) return res.end("ok");
        const body = JSON.parse(raw);
        const text = JSON.stringify(body.messages ?? []);
        const part = partOf(text);
        knocks++;
        if (tooOften > 0) {
          tooOften--;
          res.writeHead(429, { "content-type": "application/json" });
          return res.end(JSON.stringify({ error: { message: "Too Many Requests, please slow down", code: "rate_limit_exceeded" } }));
        }
        if (left[body.model] <= 0) {
          refused.push(body.model);
          res.writeHead(429, { "content-type": "application/json" });
          return res.end(JSON.stringify({ error: { message: "You exceeded your current quota, please check your plan", code: "insufficient_quota" } }));
        }
        left[body.model]--;
        asked.push({ model: body.model, part, text });
        if (cutNext) {
          cutNext = false;
          return req.socket.destroy(); // 已经收到问题，还没回就断了
        }
        await sleep(slow);
        if (part && noVideo.has(body.model)) {
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ choices: [{ message: { content: "你已达到每周视频生成数量上限。立即升级即可创建更多视频。" } }] }));
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: part ? `第${part}段成品，${NAMES[body.model]}做的` : `${NAMES[body.model]}答：好的` } }] }));
      });
    });
    api.once("error", fail).listen(PORT, "127.0.0.1", ok);
  });
const stopApi = () => new Promise((ok) => { api.closeAllConnections(); api.close(ok); });
await startApi();

let failed = null;
let ui;
try {
  ui = await open(appExe);
  const state = () => ui.invoke("get_manager_state");
  for (const [model, name] of Object.entries(NAMES)) {
    await ui.invoke("upsert_external_agent", {
      id: null, kind: "openai_api", name, baseUrl: `http://127.0.0.1:${PORT}/v1`, apiKey: "test", model,
      command: "", args: [], workdir: null, providerPreset: null, supportsVision: false, enableComputerUse: false,
    });
  }
  const agents = (await state()).externalAgents;
  const key = (name) => ({ providerId: "api", uuid: agents.find((x) => x.name === name).id });
  const snap = await ui.invoke("create_group_chat", { name: "剧本接力", members: Object.values(NAMES).map(key) });
  const groupId = snap.groupChats.find((g) => g.name === "剧本接力").id;
  await ui.invoke("select_group_chat", { groupId });
  await ui.js("location.reload()").catch(() => {});
  await sleep(3000);
  await until(() => has(ui, INPUT), "群聊界面");
  const group = async () => (await state()).groupChats.find((g) => g.id === groupId);
  const run = async () => (await group()).relayRun;
  const parts = () => asked.filter((x) => x.part).map((x) => `${x.part}${x.model}`).join();
  const start = async (script, brief = "", kind = "text") => {
    asked.length = 0;
    refused.length = 0;
    await ui.click('[data-lite-panel="mode"]');
    await ui.click('[data-lite-do="relay-open"]');
    await until(() => has(ui, "#lite-relay-script"), "接力面板");
    await ui.click(`[data-lite-do="relay-output"][data-kind="${kind}"]`);
    await type(ui, "#lite-relay-script", script);
    if (brief) await type(ui, "#lite-relay-brief", brief);
  };

  // 1. 接力：一号做两段就没额度了，二号从第 3 段接着做
  await start("总要求在前面\n镜头1：海边\n镜头2：山上\n镜头3：城里\n镜头4：地铁\n镜头5：回家", "主角短头发");
  check((await ui.text("#lite-relay-count")).includes("5 段"), `贴进来就认出 5 段：${await ui.text("#lite-relay-count")}`);
  await ui.shot("relay-1-form");
  await ui.click("#lite-relay-start");
  await until(() => has(ui, ".lite-live-bar.relay"), "进度条");
  await ui.click('[data-lite-do="relay-toggle"]');
  await until(async () => (await run()).steps.filter((s) => s.state === "done").length >= 3, "换人后接着做", 90);
  await ui.shot("relay-2-live");
  await until(async () => (await run()).state === "done", "全部做完", 90);
  check(parts() === "1a,2a,3b,4b,5b", `一号做 1、2，二号从第 3 段接，没有一段重做（${parts()}）`);
  const third = asked.find((x) => x.part === 3).text;
  check(third.includes("第 1 段（一号）") && third.includes("总要求在前面") && third.includes("主角短头发") && third.includes("地铁"), "接手的号拿到了要求、整份清单和做到哪了");
  check(await ui.js(`document.querySelector(".lite-relay-track i").offsetWidth > 100`), "进度条画出来了");
  check((await ui.text(".lite-relay-head")).includes("5 段都做好了"), `做完了写清楚：${await ui.text(".lite-relay-head")}`);
  check((await ui.js(`[...document.querySelectorAll(".lite-relay-step .lite-relay-by")].map((e) => e.textContent).join()`)) === "一号,一号,二号,二号,二号", "列表里看得到每段谁做的");
  await ui.shot("relay-3-done");
  await ui.click('[data-lite-do="relay-close"]');
  await until(async () => !(await run()), "收起来");

  // 2. 全用完就停，恢复后接着做，不从头来
  Object.assign(left, { a: 1, b: 1, c: 0 });
  await start("一\n二\n三\n四");
  await ui.click("#lite-relay-start");
  await until(async () => (await run())?.state === "paused", "都用完就停", 90);
  check((await run()).pause === "quota_out" && parts() === "1a,2b", `三个号都用完，停在第 3 段（${parts()}）`);
  check((await ui.text(".lite-relay-head")).includes("停在第 3 段"), await ui.text(".lite-relay-head"));
  await sleep(6000);
  check(asked.length === 2, "停下来以后没有再去试");
  await ui.shot("relay-4-quota-out");
  Object.assign(left, { a: 0, b: 0, c: 99 });
  await ui.click('[data-lite-do="relay-resume"]');
  await until(async () => (await run()).state === "done", "接着做完", 90);
  check(parts() === "1a,2b,3c,4c", `从第 3 段接着做（${parts()}）`);
  await ui.click('[data-lite-do="relay-close"]');
  await until(async () => !(await run()), "收起来");

  // 3. 做到一半关掉软件，重开后停在那一段，点一下接着做
  Object.assign(left, { a: 99, b: 99, c: 99 });
  slow = 4000;
  await start("一\n二\n三");
  await ui.click("#lite-relay-start");
  await until(() => asked.length === 2, "第 2 段做到一半");
  ui.close();
  await stopApp();
  slow = 500;
  ui = await open(appExe);
  await until(() => has(ui, `[data-chat-entry-id="group:${groupId}"]`), "重开后的列表");
  await ui.click(`[data-chat-entry-id="group:${groupId}"]`);
  await until(() => has(ui, ".lite-live-bar.relay.paused"), "重开后还在");
  check((await run()).pause === "app_closed" && (await run()).steps[0].state === "done", `重开后停在断的那段：${await ui.text(".lite-relay-head")}`);
  await ui.shot("relay-5-reopen");
  await ui.click('[data-lite-do="relay-resume"]');
  await until(async () => (await run()).state === "done", "重开后做完", 90);
  check(parts() === "1a,2a,2a,3a", `第 1 段没有重做（${parts()}）`);
  await ui.click('[data-lite-do="relay-close"]');

  // 4. 断线：标出来，恢复后自动补上，只问一遍
  await stopApi();
  asked.length = 0;
  await type(ui, INPUT, "@一号 在吗");
  await ui.click("#group-send-btn");
  await until(() => has(ui, ".lite-live-bar.offline"), "群里标出连不上", 90);
  await until(async () => (await group()).messages.at(-1).task?.waitingLinkMs, "在等网络", 90);
  await until(async () => (await ui.text(`[data-chat-entry-id="group:${groupId}"]`)).includes("连不上"), "聊天列表也标出来", 10);
  check((await ui.text(`[data-chat-entry-id="group:${groupId}"]`)).includes("连不上"), `聊天列表也标出来：${await ui.text(`[data-chat-entry-id="group:${groupId}"]`)}`);
  check((await group()).messages.at(-1).status === "queued", "没有报错，在等网络");
  await ui.shot("relay-6-offline");
  await sleep(4000);
  await startApi();
  await until(async () => (await group()).messages.at(-1).status === "done", "恢复后自动补答", 120);
  check(asked.length === 1, `恢复后自动补答，只问了一遍（${asked.length}）`);
  await until(async () => !(await has(ui, ".lite-live-bar.offline")), "提示自己消失");
  await ui.shot("relay-7-back");

  // 5. 问题已经送到、回答没收到：不能自动再问一遍
  asked.length = 0;
  cutNext = true;
  await type(ui, INPUT, "@二号 在吗");
  await ui.click("#group-send-btn");
  await until(async () => (await group()).messages.at(-1).status === "error", "停下来等用户定", 60);
  await sleep(8000);
  check(asked.length === 1, `已经问出去的不自动再问，免得多耗额度（${asked.length}）`);
  console.log("提示：", (await group()).messages.at(-1).error);
  await ui.shot("relay-8-unsure");

  // 6. 对方说太频繁：不报错、不换人，等一会儿自动再问
  asked.length = 0;
  knocks = 0;
  tooOften = 1;
  await type(ui, INPUT, "@一号 在吗");
  await ui.click("#group-send-btn");
  await until(async () => (await group()).messages.at(-1).task?.failKind === "throttled" && (await group()).messages.at(-1).task?.waitingLinkMs, "在等一会儿", 60);
  await until(async () => (await ui.text(".wx-desktop")).includes("一号 说太频繁了，过一会儿自动再问"), "消息上写清楚在等什么", 15);
  check(!((await state()).linkIssues ?? []).length, "没有当成被平台限制");
  await ui.shot("relay-9-too-often");
  await sleep(6000);
  check(knocks === 1, `等的时候没有接着去问（${knocks}）`);
  await until(async () => (await group()).messages.at(-1).status === "done", "过一会儿自动答上", 60);
  check(asked.length === 1 && asked[0].model === "a", "还是原来那个答的，只答了一遍");

  // 7. 接力碰上太频繁：等一等，还是同一个号接着做
  tooOften = 1;
  await start("一\n二");
  await ui.click("#lite-relay-start");
  await until(async () => (await run())?.state === "done", "等过以后做完", 90);
  check(parts() === "1a,2a", `没有因为太频繁换号（${parts()}）`);
  await ui.click('[data-lite-do="relay-close"]');
  await until(async () => !(await run()), "收起来");

  // 8. 做视频到上限：一个个换，都到了就停住说清楚；重开软件也记得，不再去撞；聊天不受影响
  Object.keys(NAMES).forEach((m) => noVideo.add(m));
  await start("一\n二", "", "video");
  await ui.click("#lite-relay-start");
  await until(async () => (await run())?.state === "paused", "都到上限就停", 90);
  check((await run()).pause === "video_out" && parts() === "1a,1b,1c", `每个号只试一次，停在第 1 段（${(await run()).pause} ${parts()}）`);
  check((await ui.text(".lite-relay-head")).includes("做不了视频"), await ui.text(".lite-relay-head"));
  await ui.shot("relay-10-video-limit");
  await ui.click('[data-lite-do="relay-close"]');
  await ui.click('[data-lite-do="confirm"]'); // 还有没做的，会先问一句
  await until(async () => !(await run()), "收起来");
  ui.close();
  await stopApp();
  ui = await open(appExe);
  await until(() => has(ui, `[data-chat-entry-id="group:${groupId}"]`), "重开后的列表");
  await ui.click(`[data-chat-entry-id="group:${groupId}"]`);
  await until(() => has(ui, INPUT), "群聊界面");
  check((await state()).settings.videoOut?.length === 3, "重开后还记得谁到了上限");
  await start("一\n二", "", "video");
  check((await ui.text(".lite-relay-card")).includes("视频到上限"), "选人时看得到谁到了上限");
  await ui.shot("relay-11-video-limit-form");
  await ui.click("#lite-relay-start");
  await until(async () => (await run())?.state === "paused", "直接停住", 60);
  check((await run()).pause === "video_out" && asked.length === 0, `没有再去撞（${asked.length}）`);
  await ui.click('[data-lite-do="relay-close"]');
  await ui.click('[data-lite-do="confirm"]'); // 还有没做的，会先问一句
  await until(async () => !(await run()), "收起来");
  await type(ui, INPUT, "@一号 在吗");
  await ui.click("#group-send-btn");
  await until(async () => (await group()).messages.at(-1).status === "done" && asked.length === 1, "照样能聊天", 60);
  check(asked[0].model === "a", "到了视频上限的号照样自己答");
  noVideo.clear();

  // 9. 开关
  check((await state()).settings.quotaStandIn === true, "额度顶替默认开着");
  await ui.invoke("set_quota_stand_in", { enabled: false });
  check((await state()).settings.quotaStandIn === false, "可以关掉");
  await ui.invoke("set_quota_stand_in", { enabled: true });

  await ui.invoke("delete_group_chat", { groupId });
  for (const a of agents) await ui.invoke("delete_external_agent", { id: a.id });
} catch (err) {
  failed = err;
  console.log(`::error title=relay test::${err.message}`);
  await ui?.shot("relay-failed").catch(() => {});
  console.log(await ui?.text(".wx-desktop").catch(String));
  console.log(await ui?.invoke("get_manager_state").then((s) => JSON.stringify({ notice: s.notice, links: s.linkIssues, left, refused, asked: asked.map((r) => [r.model, r.part]), last: s.groupChats.map((g) => [g.name, g.relayRun, g.messages.slice(-3)]) })).catch(String));
}
await stopApp();
closePolicy();
api.closeAllConnections();
api.close();
process.exit(failed ? 1 : 0);
