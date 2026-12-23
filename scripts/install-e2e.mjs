// 在打包机上把一桌和叠号按不同先后真装一遍，再升级到这次打的包。
// 用法：node scripts/install-e2e.mjs <这次的安装包> <叠号安装包> <旧的一桌安装包>...
// ONLY=先后顺序、HOW=升级办法 只跑一部分，SKIP_BASICS=1 跳过第 1、3 步
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const [NEW, DIEHAO, ...OLDS] = process.argv.slice(2);
const { LOCALAPPDATA, APPDATA, USERPROFILE } = process.env;
const shared = join(LOCALAPPDATA, "Diehao");
const own = join(LOCALAPPDATA, "Yizhuo");
const data = join(APPDATA, "com.ethanfang.yizhuo");
const pins = join(APPDATA, "Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar");
const startup = join(APPDATA, "Microsoft/Windows/Start Menu/Programs/Startup");
const RUN = "HKCU:/Software/Microsoft/Windows/CurrentVersion/Run";
const UNINST = "HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall";
const PORT = 9334;
const OURS = ["yizhuo.exe", "notice.txt", "license.txt", "sing-box-license.txt", "sing-box-gpl-3.0.txt"];

const ps = (cmd) => execFileSync("powershell", ["-NoProfile", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${cmd}; exit 0`], { encoding: "utf8" }).trim();
const run = (exe, ...args) => execFileSync(exe, args, { stdio: "ignore", timeout: 180000 });
const ls = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);
const hash = (f) => createHash("sha256").update(readFileSync(f)).digest("hex").slice(0, 12);
const snap = (dir, skip = []) => JSON.stringify(ls(dir).filter((f) => !skip.includes(f.toLowerCase())).map((f) => [f, hash(join(dir, f))]));
const product = (f) => ps(`(Get-Item '${f}').VersionInfo.ProductName`);
const reg = (name, value) => ps(`(Get-ItemProperty '${UNINST}/${name}' -ErrorAction SilentlyContinue).${value}`);
const regAll = (name) => ps(`Get-ItemProperty '${UNINST}/${name}' -ErrorAction SilentlyContinue | Out-String`);
const linkTarget = (f) => ps(`$l = (New-Object -ComObject Shell.Application).Namespace('${dirname(f)}').ParseName('${basename(f)}').GetLink; $l.Path + '|' + $l.WorkingDirectory`);
const appPaths = (name) => ps(`(Get-Process '${name}' -ErrorAction SilentlyContinue).Path -join ','`);
const kill = (name) => ps(`Get-Process '${name}' -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2`);

let where = "";
let failures = 0;
const say = (t) => console.log(`${where}${t}`);
const check = (ok, what) => {
  console.log(ok ? `::notice title=install test::OK ${where}${what}` : `::error title=install test::没通过 ${where}${what}`);
  if (!ok) failures++;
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

const POLICY = "HKLM:/SOFTWARE/Policies/Microsoft/Edge/WebView2/AdditionalBrowserArguments";
ps(`New-Item -Path '${POLICY}' -Force | Out-Null; Set-ItemProperty -Path '${POLICY}' -Name 'yizhuo.exe' -Value '--remote-debugging-port=${PORT} --remote-allow-origins=*'`);
const start = (exe) => spawn(exe, [], { detached: true, stdio: "ignore", cwd: dirname(exe) }).unref();
async function invoke(cmd, args = {}) {
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json())
    .find((t) => t.type === "page" && t.url.includes("tauri.localhost")), "一桌的窗口");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  const expression = `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`;
  // 一桌正好在这时重开，这条连接就永远等不到回话，断开或 30 秒没回就重来
  const got = await new Promise((ok, fail) => {
    ws.onmessage = (m) => ok(JSON.parse(m.data));
    ws.onclose = () => fail(new Error("连接断了"));
    setTimeout(() => fail(new Error("30 秒没回话")), 30000).unref();
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  ws.close();
  if (got.result?.exceptionDetails) throw new Error(JSON.stringify(got.result.exceptionDetails).slice(0, 300));
  return got.result?.result?.value;
}
const state = () => until(() => invoke("get_manager_state"), "一桌的数据");
const summary = (s) => JSON.stringify([
  s.accounts.map((a) => [a.uuid, a.alias]),
  s.groupChats.map((g) => [g.id, g.name, g.members, g.messages.map((m) => [m.role, m.content])]),
]);
// 放一个号、一个群和一句话进去；群里放 Claude，答不答得出来不要紧
async function seed() {
  await until(() => invoke("add_account", { providerId: "xiaodou", alias: "安装测试号" }).then(() => true), "旧版里加号");
  await invoke("upsert_external_agent", {
    id: null, kind: "local_cli", name: "Claude", baseUrl: "", apiKey: "", model: "", command: "claude",
    args: [], workdir: null, providerPreset: "claude_code", supportsVision: true, enableComputerUse: false,
  });
  const claude = (await state()).externalAgents[0].id;
  const groupId = (await invoke("create_group_chat", { name: "安装测试群", members: [{ providerId: "cli", uuid: claude }] })).groupChats[0].id;
  await invoke("send_group_message", { groupId, content: "@Claude 升级前说的话", targetMembers: null, autoChannels: null, attachments: null, replyToId: null, templateId: null });
  await until(async () => ["done", "error"].includes((await state()).groupChats[0].messages.at(-1)?.status), "群里那句话处理完", 90);
}

let diehaoExe = "";
const installDiehao = () => {
  run(DIEHAO, "/S");
  diehaoExe ||= ls(shared).find((f) => f.endsWith(".exe") && !["yizhuo.exe", "sing-box.exe", "uninstall.exe"].includes(f) && !f.includes("bridge"));
};
async function diehaoOpens() {
  const exe = join(shared, diehaoExe);
  if (!existsSync(exe)) return false;
  start(exe);
  await sleep(10000);
  const name = diehaoExe.replace(/\.exe$/, "");
  const ok = appPaths(name).toLowerCase().includes(exe.toLowerCase());
  kill(name);
  return ok;
}

function wipe() {
  kill("yizhuo");
  if (diehaoExe) kill(diehaoExe.replace(/\.exe$/, ""));
  for (const d of [shared, own]) rmSync(d, { recursive: true, force: true });
  ps(`Remove-Item 'HKCU:/Software/ethanfang','HKCU:/Software/ldjx','${UNINST}/一桌','${UNINST}/叠号' -Recurse -Force -ErrorAction SilentlyContinue; Remove-ItemProperty '${RUN}' -Name '一桌' -ErrorAction SilentlyContinue`);
  for (const f of [join(startup, "一桌.lnk"), join(pins, "我的一桌.lnk"), join(USERPROFILE, "Desktop/一桌.lnk"), join(startup, "../一桌.lnk")]) rmSync(f, { force: true });
}

// 先后顺序：D 叠号，O 旧一桌
const SETUPS = {
  "先叠号后一桌": "DO",
  "先一桌后叠号": "OD",
  "只有一桌": "O",
  "卸载程序不见了": "DOx",
};

async function scenario(setup, steps, old, how) {
  where = `【${setup}，${basename(old)}，${how}】`;
  wipe();
  for (const s of steps) {
    if (s === "D") installDiehao();
    if (s === "O") run(old, "/S");
    if (s === "x") rmSync(join(shared, "uninstall.exe"));
  }
  const withDiehao = steps.includes("D");
  const oldExe = join(shared, "yizhuo.exe");
  const oldUninstaller = existsSync(join(shared, "uninstall.exe")) ? product(join(shared, "uninstall.exe")) : "";
  say(`升级前 ${ls(shared).join(", ")}；uninstall.exe 是「${oldUninstaller}」的`);

  // 开机自启、启动文件夹、任务栏里都放一个指着旧位置的
  mkdirSync(pins, { recursive: true });
  mkdirSync(startup, { recursive: true });
  const links = [join(USERPROFILE, "Desktop/一桌.lnk"), join(startup, "../一桌.lnk"), join(startup, "一桌.lnk"), join(pins, "我的一桌.lnk")];
  if (!existsSync(links[0])) throw new Error("旧版没有桌面图标");
  for (const l of links.slice(1)) copyFileSync(links[0], l);
  for (const l of links) if (linkTarget(l) !== `${oldExe}|${shared}`) throw new Error(`升级前 ${l} 指着 ${linkTarget(l)}`);
  ps(`if (-not (Test-Path '${RUN}')) { New-Item '${RUN}' | Out-Null }; Set-ItemProperty '${RUN}' -Name '一桌' -Value '"${oldExe}" --hidden'`);

  const skip = [...OURS, ...(oldUninstaller === "一桌" ? ["uninstall.exe"] : [])];
  const diehaoFiles = snap(shared, skip);
  const diehaoReg = regAll("叠号");

  const selfUse = basename(old).includes("self-use");
  if (!existsSync(join(data, "install-test.txt"))) {
    start(oldExe);
    await seed();
    ps(`Set-Content '${join(data, "install-test.txt")}' keep`);
    await sleep(2000);
    kill("yizhuo");
    if (selfUse) {
      // 自用版里加过 Grokbot 的样子；公开版不认识它，但不能因此读不出别的
      const db = new DatabaseSync(join(data, "accounts.db"));
      const group = db.prepare("SELECT id FROM groups").get().id;
      db.prepare("INSERT INTO external_agents(owner,id,position,payload) VALUES('','gb',9,?)").run(JSON.stringify({ id: "gb", kind: "grok_bot", name: "Grokbot" }));
      db.prepare("INSERT INTO group_members(owner,id,position,payload) VALUES(?,'grokbot:gb',9,?)").run(group, JSON.stringify({ providerId: "grokbot", uuid: "gb" }));
      db.close();
    }
  }
  start(oldExe);
  const loaded = await state();
  if (selfUse) check(loaded.externalAgents.some((a) => a.name === "Grokbot"), "自用版里有 Grokbot");
  for (const g of loaded.groupChats) g.members = g.members.filter((m) => m.providerId !== "grokbot");
  const before = summary(loaded);

  if (how === "软件里更新") {
    // 跟软件里点更新时给安装包的参数一样；一桌还开着，由安装包关掉
    run(NEW, "/P", "/UPDATE", "/R");
    await until(() => appPaths("yizhuo"), "更新后自己重开");
  } else {
    kill("yizhuo");
    const out = execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("click-installer.ps1", import.meta.url)), "-Exe", NEW, "-Shot", join(process.env.SHOT_DIR ?? ".", `installer-${steps}`)], { encoding: "utf8", timeout: 180000 });
    say(out.trim());
    check(!/Already Installed|uninstall/i.test(out) && /EXIT 0/.test(out), "一路点下一步就装好，没有问要不要卸载");
    if (!appPaths("yizhuo")) start(join(own, "yizhuo.exe"));
  }

  check(appPaths("yizhuo").toLowerCase().startsWith(own.toLowerCase()), `开着的是新文件夹里的一桌：${appPaths("yizhuo")}`);
  const now = await state();
  check(before.includes("安装测试号") && before.includes("升级前说的话") && summary(now) === before && !now.externalAgents.some((a) => a.name === "Grokbot"), `账号、群和聊天都还在（${now.accounts.length} 个号，${now.groupChats.length} 个群）${summary(now) === before ? "" : `\n${before}\n${summary(now)}`}`);
  const feed = await until(() => invoke("check_for_updates"), "查更新");
  check(feed.channel === "public" && /^\d/.test(feed.latestVersion) && !feed.hasUpdate, `查的是公开版的更新：现在 ${feed.currentVersion}，页上 ${feed.latestVersion}`);
  say(`升级后 旧文件夹 ${ls(shared).join(", ") || "没了"}；新文件夹 ${ls(own).join(", ")}`);
  check(!existsSync(oldExe) && !ls(shared).some((f) => OURS.includes(f.toLowerCase())), "旧文件夹里一桌的文件清掉了");
  if (withDiehao) {
    check(snap(shared) === diehaoFiles && regAll("叠号") === diehaoReg, "叠号的文件和登记一个没动");
    check(await diehaoOpens(), "叠号还能打开");
  } else {
    check(!existsSync(shared), "没有叠号时旧文件夹整个清掉");
  }
  check(reg("一桌", "InstallLocation").replaceAll('"', "") === own && reg("一桌", "UninstallString").replaceAll('"', "") === join(own, "uninstall.exe"), "系统里登记的位置和卸载程序都是新的");
  check(product(join(own, "uninstall.exe")) === "一桌", "新文件夹里的卸载程序是一桌的");
  for (const l of links) check(linkTarget(l) === `${join(own, "yizhuo.exe")}|${own}`, `快捷方式指到新位置：${l.replace(USERPROFILE, "")} → ${linkTarget(l)}`);
  const auto = ps(`(Get-ItemProperty '${RUN}').'一桌'`);
  check(auto === `"${join(own, "yizhuo.exe")}" --hidden`, `开机自启指到新位置：${auto}`);

  // 再装一次、卸掉，都不该碰叠号
  kill("yizhuo");
  run(NEW, "/S");
  check(ls(own).includes("yizhuo.exe") && (!withDiehao || snap(shared) === diehaoFiles), "同一版再装一次没问题");
  run(join(own, "uninstall.exe"), "/S", `_?=${own}`);
  check(!existsSync(join(own, "yizhuo.exe")) && existsSync(join(data, "install-test.txt")) && (!withDiehao || (snap(shared) === diehaoFiles && regAll("叠号") === diehaoReg)), "卸掉一桌，叠号没动，一桌的账号数据留着");
}

async function guard(fn) {
  try { await fn(); } catch (err) {
    check(false, `${err.message}；旧文件夹 ${ls(shared).join(", ")}；新文件夹 ${ls(own).join(", ")}`);
  }
}

// 1. 先照碰到的毛病走一遍，确认原因，也确认重装叠号能补救
if (!process.env.SKIP_BASICS) await guard(async () => {
  where = "【重现】";
  wipe();
  run(OLDS[0], "/S");
  installDiehao();
  say(`叠号装了 ${diehaoExe}；文件夹里有 ${ls(shared).join(", ")}`);
  ps(`Get-ChildItem 'HKCU:/Software/ldjx' -ErrorAction SilentlyContinue | Out-String`).split("\n").forEach(say);
  start(join(shared, diehaoExe));
  await sleep(12000);
  kill(diehaoExe.replace(/\.exe$/, ""));
  const diehaoData = join(APPDATA, "com.ldjx.accountmanager");
  check(existsSync(diehaoData), `叠号的数据文件夹在：${ls(diehaoData).join(", ")}`);
  const cmd = reg("一桌", "UninstallString").replaceAll('"', "");
  check(product(cmd) === "叠号", `一桌登记的卸载程序 ${cmd} 其实是「${product(cmd)}」的`);
  run(cmd, "/S", `_?=${shared}`);
  check(!existsSync(join(shared, diehaoExe)) && existsSync(join(shared, "yizhuo.exe")), "运行它，叠号没了，一桌还在，跟他碰到的一样");
  check(existsSync(diehaoData) && ls(diehaoData).length > 0, "叠号被卸掉后，它的账号数据还在");
  installDiehao();
  check(await diehaoOpens() && ls(diehaoData).length > 0, "重装叠号后能打开，数据还在");
});

// 2. 各种先后 × 两种升级办法
const { ONLY: only, HOW } = process.env;
for (const old of OLDS) {
  for (const [name, steps] of Object.entries(SETUPS)) {
    for (const how of ["手动装", "软件里更新"]) {
      if ((only && name !== only) || (HOW && how !== HOW)) continue;
      await guard(() => scenario(name, steps, old, how));
    }
  }
}

// 3. 新装：电脑上只有叠号；以及卸掉叠号、再装回来
if (!process.env.SKIP_BASICS) await guard(async () => {
  where = "【只有叠号，新装一桌】";
  wipe();
  installDiehao();
  const files = snap(shared);
  run(NEW, "/S");
  check(snap(shared) === files && existsSync(join(own, "yizhuo.exe")), "一桌装进自己的文件夹，叠号没动");
  const mine = snap(own);
  run(join(shared, "uninstall.exe"), "/S", `_?=${shared}`);
  check(!existsSync(join(shared, diehaoExe)) && snap(own) === mine && reg("一桌", "DisplayName") === "一桌", "卸掉叠号，一桌没动");
  installDiehao();
  check(snap(own) === mine && await diehaoOpens(), "再装叠号，两个都在");
  start(join(own, "yizhuo.exe"));
  check(Array.isArray((await state()).accounts), "一桌能打开");
});

wipe();
ps(`Remove-Item -Path '${POLICY}' -Recurse -Force`);
console.log(`::notice title=install test::${failures ? `${failures} 处没通过` : "全部通过"}`);
process.exit(failures ? 1 : 0);
