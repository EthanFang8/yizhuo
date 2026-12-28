// 创作工作台：一个作品一行一个镜头，文字 → 图片 → 视频。
// 自己管自己的界面：主界面重画时，这里的输入框、滚动位置和正在放的视频都不动。
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { escapeHtml, t, tBackend, tHtml } from "./i18n";
import { splitRelayScript } from "./relay";
import type { AccountKey, DirectApprovalRequest } from "./types";

type Kind = "image" | "video" | "split";
type Take = { id: string; file: string; mime: string; byName: string; from?: string };
type Job = {
  id: string;
  state: "waiting" | "making" | "approval" | "failed";
  byName: string;
  note: string;
  from: string;
  why: "said" | "quota" | "video_quota" | "login" | "offline" | "throttled" | "blocked" | "late" | "not_yet" | "closed" | "nobody";
  said: string;
  /** 交出去过：可以去原来的对话里取，不耗额度 */
  sent: unknown;
  /** 有号接了，还在排队没交出去 */
  inLine?: boolean;
  /** 只是去取，不重新做 */
  fetching?: boolean;
  /** 被说太频繁，大约什么时候自动再试 */
  againAtMs?: number;
  approval: DirectApprovalRequest | null;
};
type Shot = { id: string; text: string; images: Take[]; image: string; videos: Take[]; video: string; imageJob: Job | null; videoJob: Job | null };
type Work = { id: string; name: string; look: string; ratio: string; refs: Take[]; members: AccountKey[]; shots: Shot[]; split: Job | null };
type View = { rev: number; works: Work[] };
type Picture = { mimeType: string; dataBase64: string };
/** 能来做的号。`why` 有字就是现在做不了 */
export type StudioMember = { key: AccountKey; name: string; face: string; why: string };

const MAX_REFS = 3;
const ONCE = () => t("耗 1 次额度");
const svg = (body: string, width = 1.8) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const STUDIO_ICON = svg('<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.2v5.6l4.8-2.8z"/>');
const I = {
  plus: svg('<path d="M12 5v14M5 12h14"/>', 2),
  arrow: svg('<path d="M5 12h13M13 7l5 5-5 5"/>', 2),
  save: svg('<path d="M12 4v11M7.5 11l4.5 4.5L16.5 11M5 19.5h14"/>', 2),
  image: svg('<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="10" r="1.7"/><path d="M4 17l5-4.5 3.5 3 3-2.5 4.5 4"/>'),
  text: svg('<path d="M5 6.5h14M5 11.5h14M5 16.5h8"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>', 2),
  up: svg('<path d="M6 14.5l6-6 6 6"/>', 2),
  down: svg('<path d="M6 9.5l6 6 6-6"/>', 2),
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.5 6v12l10-6z"/></svg>',
};

let works: Work[] = [];
let openId = "";
let loaded = false;
let members: () => StudioMember[] = () => [];
const list = document.createElement("div");
const stage = document.createElement("div");
list.className = "studio-list";
stage.className = "studio-stage";

const draft = { idea: "", ratio: "16:9", picked: null as string[] | null, pictures: [] as (Picture & { url: string })[] };
let sheet: { shot: string; kind: "image" | "video" } | null = null;
/** 正在放大看的人物参考图 */
let refOpen = "";
let whoOpen = false;
let sure = "";
let busy = false;
let toast = "";
let toastBad = false;
let toastTimer = 0;
/** 正在打、还没存的字：`look:作品`、`name:作品`、`text:镜头`、`note` */
const typing = new Map<string, string>();
const saveTimers = new Map<string, number>();
const urls = new Map<string, string>();
let composing = false;
let pressing = false;
let paintLater = false;

const keyOf = (k: AccountKey) => `${k.providerId}:${k.uuid}`;
const current = () => works.find((w) => w.id === openId);
const esc = escapeHtml;

function say(text: string, bad = false): void {
  toast = text;
  toastBad = bad;
  window.clearTimeout(toastTimer);
  if (text) toastTimer = window.setTimeout(() => say(""), bad ? 9000 : 6000);
  paint();
}

let rev = 0;
/** 回话和通知可能前后脚到，旧的那份不要盖掉新的 */
function accept(next: View): void {
  if (next.rev < rev) return;
  rev = next.rev;
  works = next.works;
  loaded = true;
  if (openId && !current()) {
    openId = "";
    sheet = null;
  }
  paint();
}

async function act(id: string, action: Record<string, unknown>): Promise<boolean> {
  try {
    accept(await invoke<View>("studio_do", { id, action }));
    return true;
  } catch (err) {
    say(tBackend(String(err)), true);
    return false;
  }
}

export function initStudio(getMembers: () => StudioMember[]): void {
  members = getMembers;
  void listen<View>("studio", (ev) => accept(ev.payload)).catch(() => {});
  // 只改「约几分钟后」这几个字，不重画
  window.setInterval(() => {
    for (const el of stage.querySelectorAll<HTMLElement>("[data-again]")) el.textContent = about(Number(el.dataset.again));
  }, 5_000);
}

/** 切到「创作」时叫一次 */
export function openStudio(): void {
  if (loaded) return;
  void invoke<View>("studio_works")
    .then((next) => {
      if (!openId && !draft.idea && next.works.length > 0) openId = next.works[0].id;
      accept(next);
    })
    .catch((err) => say(tBackend(String(err)), true));
}

export function studioListHtml(): string {
  return `<div data-studio="list"></div>`;
}

export function studioStageHtml(): string {
  return `<div data-studio="stage"></div>`;
}

type Kept = { id: string; start: number | null; end: number | null; tops: [string, number][] };

function keep(): Kept {
  const el = document.activeElement;
  const mine = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? stage.contains(el) : false;
  const field = mine ? (el as HTMLInputElement) : null;
  const tops = [".studio-rows", ".studio-sheet", ".studio-works"].map((s): [string, number] => [s, (stage.querySelector(s) ?? list.querySelector(s))?.scrollTop ?? 0]);
  return { id: field?.id ?? "", start: field?.selectionStart ?? null, end: field?.selectionEnd ?? null, tops };
}

function putBack(k: Kept): void {
  for (const [s, top] of k.tops) {
    const el = stage.querySelector(s) ?? list.querySelector(s);
    if (el) el.scrollTop = top;
  }
  const el = k.id ? stage.querySelector<HTMLInputElement>(`#${CSS.escape(k.id)}`) : null;
  if (el && document.activeElement !== el) {
    el.focus({ preventScroll: true });
    if (k.start !== null) el.setSelectionRange(k.start, k.end);
  }
}

let before: Kept | null = null;
/** 主界面重画之前叫 */
export function studioWillRender(): void {
  before = stage.isConnected ? keep() : null;
}

/** 主界面重画之后叫 */
export function mountStudio(): void {
  const at = document.querySelector('[data-studio="list"]');
  const main = document.querySelector('[data-studio="stage"]');
  if (!main) return;
  const playing = stage.querySelector("video");
  const wasPlaying = Boolean(playing && !playing.paused);
  at?.replaceWith(list);
  main.replaceWith(stage);
  paint(before ?? undefined);
  if (wasPlaying) void stage.querySelector("video")?.play().catch(() => {});
}

function paint(kept?: Kept): void {
  if (!stage.isConnected) return;
  if (composing || pressing) {
    paintLater = true;
    return;
  }
  const k = kept ?? keep();
  const old = stage.querySelector<HTMLVideoElement>("video[data-take]");
  const playing = Boolean(old && !old.paused);
  list.innerHTML = listHtml();
  stage.innerHTML = stageHtml();
  const fresh = stage.querySelector<HTMLVideoElement>("video[data-take]");
  if (old && fresh && old.dataset.take === fresh.dataset.take && old.src === fresh.src) {
    fresh.replaceWith(old);
    if (playing) void old.play().catch(() => {});
  }
  putBack(k);
}

function srcOf(work: string, take: Take | undefined): string {
  if (!take) return "";
  const known = urls.get(take.id);
  if (known !== undefined) return known;
  urls.set(take.id, "");
  void invoke<ArrayBuffer>("studio_file", { id: work, file: take.file })
    .then((raw) => {
      urls.set(take.id, URL.createObjectURL(new Blob([raw], { type: take.mime })));
      paint();
    })
    .catch(() => {});
  return "";
}

const pic = (work: string, take: Take | undefined, alt: string) => {
  const src = srcOf(work, take);
  return src ? `<img src="${esc(src)}" alt="${esc(alt)}" draggable="false" />` : `<i class="studio-blank"></i>`;
};
const pickedOf = (takes: Take[], id: string) => takes.find((x) => x.id === id) ?? takes[takes.length - 1];
const active = (j: Job | null) => Boolean(j && j.state !== "failed");
const canFetch = (j: Job | null) => Boolean(j && j.state === "failed" && j.sent);
const queued = (j: Job | null) => Boolean(j && (j.state === "waiting" || (j.state === "making" && j.inLine)));
const needImage = (w: Work) => w.shots.filter((s) => s.text.trim() && s.images.length === 0 && !active(s.imageJob));
const needVideo = (w: Work) => w.shots.filter((s) => s.text.trim() && s.images.length > 0 && s.videos.length === 0 && !active(s.videoJob));
const about = (ms: number) => {
  const left = Math.ceil((ms - Date.now()) / 60_000);
  return left > 1 ? t("约 {0} 分钟后自动再试", left) : t("1 分钟内自动再试");
};

function progressOf(w: Work): string {
  if (active(w.split)) return t("正在拆镜头");
  const n = w.shots.length;
  if (n === 0) return t("还没有镜头");
  const images = w.shots.filter((s) => s.images.length > 0).length;
  const videos = w.shots.filter((s) => s.videos.length > 0).length;
  return videos === n ? t("做好了") : t("图 {0}/{1} · 视频 {2}/{1}", images, n, videos);
}

function listHtml(): string {
  const rows = works
    .map((w) => {
      const s = w.shots.find((x) => x.images.length > 0);
      const cover = s ? pic(w.id, pickedOf(s.images, s.image), "") : `<i class="studio-blank">${STUDIO_ICON}</i>`;
      return `<button class="studio-work ${w.id === openId ? "on" : ""}" data-studio-do="open" data-id="${esc(w.id)}" type="button">
        <span class="studio-cover">${cover}</span>
        <span class="studio-work-text"><strong>${esc(w.name || t("没起名字"))}</strong><small>${esc(progressOf(w))}</small></span>
      </button>`;
    })
    .join("");
  return `<button class="btn primary studio-new ${openId ? "" : "on"}" data-studio-do="new" type="button">${I.plus}${tHtml("新作品")}</button>
    <div class="studio-works">${rows || `<div class="studio-hint">${tHtml("做过的作品会列在这里")}</div>`}</div>`;
}

function stageHtml(): string {
  const work = current();
  const note = toast ? `<div class="studio-toast ${toastBad ? "bad" : ""}" role="status">${esc(toast)}<button data-studio-do="toast" type="button" aria-label="${tHtml("关闭")}">${I.close}</button></div>` : "";
  if (!loaded && works.length === 0) return note;
  return (work ? workHtml(work) : newHtml()) + (work && refOpen ? refHtml(work) : work && sheet ? sheetHtml(work) : "") + note;
}

// ---------- 新作品 ----------

function draftMembers(): StudioMember[] {
  const all = members();
  const usable = all.filter((m) => !m.why);
  return draft.picked ? all.filter((m) => draft.picked?.includes(keyOf(m.key))) : usable;
}

function whoHtml(all: StudioMember[], on: (m: StudioMember) => boolean, what: string): string {
  return all
    .map(
      (m) =>
        `<button class="group-target-chip ${on(m) ? "active" : ""}" data-studio-do="${what}" data-key="${esc(keyOf(m.key))}" type="button" aria-pressed="${on(m)}">${esc(m.name)}${m.why ? `<small>${esc(m.why)}</small>` : ""}</button>`
    )
    .join("");
}

const RATIOS: [string, () => string][] = [
  ["16:9", () => t("横屏")],
  ["9:16", () => t("竖屏")],
  ["1:1", () => t("方形")],
];

function newHtml(): string {
  const all = members();
  const who = draftMembers();
  const off = busy || !draft.idea.trim() || who.length === 0;
  const lines = splitRelayScript(draft.idea).steps;
  const pictures = draft.pictures
    .map((p, i) => `<span class="studio-ref"><img src="${esc(p.url)}" alt="" /><button data-studio-do="draft-drop" data-at="${i}" type="button" aria-label="${tHtml("去掉这张图")}">${I.close}</button></span>`)
    .join("");
  return `<header class="studio-head" data-wx-drag="1"><h1>${tHtml("新作品")}</h1></header>
  <div class="studio-start">
    <h2>${tHtml("想做什么？")}</h2>
    <div class="studio-paste">
      <textarea id="studio-idea" placeholder="${tHtml("写一句想法，或者把整份脚本贴进来。\n比如：保洁阿姨其实是公司老板，5 个镜头，暖色。")}" aria-label="${tHtml("想做什么？")}">${esc(draft.idea)}</textarea>
      <div class="studio-paste-row">
        ${pictures}
        ${draft.pictures.length < MAX_REFS ? `<button class="mini-btn studio-pick" data-studio-do="draft-pick" type="button">${I.image}${tHtml("加人物参考图")}</button>` : ""}
        <span class="studio-seg">${RATIOS.map(([r, name]) => `<button class="${draft.ratio === r ? "on" : ""}" data-studio-do="ratio" data-ratio="${r}" type="button" aria-pressed="${draft.ratio === r}">${esc(name())}</button>`).join("")}</span>
      </div>
      <div class="studio-paste-row">
        <span class="studio-label">${tHtml("谁来做")}</span>
        ${all.length ? whoHtml(all, (m) => who.some((x) => keyOf(x.key) === keyOf(m.key)), "draft-who") : `<span class="studio-hint">${tHtml("先在「聊天」里加一个 Muse 并登录")}</span>`}
      </div>
      <div class="studio-paste-row end">
        ${lines.length > 1 ? `<button class="mini-btn" data-studio-do="lines" type="button" ${off ? "disabled" : ""}>${tHtml("直接用这 {0} 段 · 不耗额度", lines.length)}</button>` : ""}
        <button class="btn primary" id="studio-split" data-studio-do="split" type="button" ${off ? "disabled" : ""}>${busy ? tHtml("稍等…") : `${tHtml("拆成镜头")} · ${esc(ONCE())}`}</button>
      </div>
    </div>
    <div class="studio-three">
      <div><strong>${tHtml("1 拆成镜头")}</strong>${tHtml("一段脚本变成一行行，字都能改。")}</div>
      <div><strong>${tHtml("2 先出图")}</strong>${tHtml("几个号分着画，不满意就换一张。")}</div>
      <div><strong>${tHtml("3 图变视频")}</strong>${tHtml("挑好的图点一下，接着做成视频。")}</div>
    </div>
  </div>`;
}

// ---------- 一个作品 ----------

function workHtml(w: Work): string {
  const all = members();
  const inWork = (m: StudioMember) => w.members.some((k) => keyOf(k) === keyOf(m.key));
  const faces = all.filter(inWork).slice(0, 5).map((m) => m.face).join("") || `<span class="studio-hint">${tHtml("选一下")}</span>`;
  const refs = w.refs
    .map((r) => `<span class="studio-ref"><button class="studio-ref-open" data-studio-do="ref-open" data-take="${esc(r.id)}" type="button" aria-label="${tHtml("放大看")}">${pic(w.id, r, t("人物参考图"))}</button><button data-studio-do="ref-drop" data-take="${esc(r.id)}" type="button" aria-label="${tHtml("去掉这张图")}">${I.close}</button></span>`)
    .join("");
  // 交出去过的先去取，不算额度
  const images = needImage(w).filter((s) => !canFetch(s.imageJob)).length;
  const videos = needVideo(w).filter((s) => !canFetch(s.videoJob)).length;
  const jobs = w.shots.flatMap((s) => [s.imageJob, s.videoJob]);
  const waiting = jobs.filter(queued).length;
  const doing = jobs.filter(active).length - waiting;
  const failed = jobs.filter((j) => j?.state === "failed").length;
  const any = w.shots.some((s) => s.images.length || s.videos.length);
  const rest = images
    ? `<button class="btn primary" data-studio-do="rest" data-kind="image" type="button">${tHtml("把图做齐 · 耗 {0} 次额度", images)}</button>`
    : videos
      ? `<button class="btn primary" data-studio-do="rest" data-kind="video" type="button">${tHtml("把图都做成视频 · 耗 {0} 次额度", videos)}</button>`
      : "";
  const sum = [doing ? t("正在做 {0} 个", doing) : "", waiting ? t("{0} 个在排队", waiting) : "", failed ? t("{0} 个没做成", failed) : ""].filter(Boolean).join(" · ");
  const body = w.shots.length
    ? `<div class="studio-cols"><span></span><span>${I.text}${tHtml("写什么")}</span><span></span><span>${I.image}${tHtml("图片")}</span><span></span><span>${STUDIO_ICON}${tHtml("视频")}</span></div>
       <div class="studio-rows">${w.shots.map((s, i) => rowHtml(w, s, i)).join("")}</div>`
    : splitHtml(w);
  return `<header class="studio-head" data-wx-drag="1">
      <input id="studio-name" class="studio-name" data-field="name:${esc(w.id)}" value="${esc(typing.get(`name:${w.id}`) ?? w.name)}" maxlength="40" aria-label="${tHtml("作品名字")}" />
      <span class="studio-head-right">
        <button class="studio-who" data-studio-do="who" type="button" aria-expanded="${whoOpen}"><span>${tHtml("谁来做")}</span>${faces}</button>
        ${any ? `<button class="mini-btn" data-studio-do="export" type="button">${I.save}${tHtml("全部存下来")}</button>` : ""}
        <button class="mini-btn studio-del" data-studio-do="delete" type="button">${sure === `work:${w.id}` ? tHtml("真的删掉？") : tHtml("删除")}</button>
      </span>
    </header>
    ${whoOpen ? `<div class="studio-who-row">${whoHtml(all, inWork, "member")}<span class="studio-hint">${tHtml("额度用完会自动换下一个号")}</span></div>` : ""}
    <div class="studio-look">
      <span class="studio-label">${tHtml("人物")}</span>
      ${refs}
      ${w.refs.length < MAX_REFS ? `<button class="studio-ref add" data-studio-do="ref-pick" type="button" title="${tHtml("放一张人物图，每个镜头都照着它画")}">${I.plus}<small>${tHtml("参考图")}</small></button>` : ""}
      <textarea id="studio-look" data-field="look:${esc(w.id)}" rows="2" placeholder="${tHtml("人物长什么样、穿什么、什么画风。每个镜头都会照着这里画")}" aria-label="${tHtml("人物和画风")}">${esc(typing.get(`look:${w.id}`) ?? w.look)}</textarea>
    </div>
    ${body}
    <footer class="studio-foot">
      <button class="mini-btn" data-studio-do="shot-add" type="button">${I.plus}${tHtml("加一个镜头")}</button>
      <span class="studio-foot-right"><span class="studio-hint">${esc(sum)}</span>${rest}</span>
    </footer>`;
}

function splitHtml(w: Work): string {
  const j = w.split;
  if (active(j)) {
    const who = j?.byName;
    return `<div class="studio-middle"><span class="studio-bar"></span><strong>${who ? tHtml("{0} 正在拆镜头…", esc(who)) : tHtml("正在拆镜头…")}</strong>${j?.inLine ? againHtml(j) : ""}${j?.state === "approval" ? askHtml(j, "", "split") : `<button class="mini-btn" data-studio-do="stop" data-kind="split" type="button">${tHtml("停")}</button>`}</div>`;
  }
  return `<div class="studio-middle"><strong>${tHtml("还没有镜头")}</strong>
    ${j ? `<p>${esc(whyText(j, "split"))}</p>` : ""}
    ${canFetch(j) ? `<button class="btn primary" data-studio-do="fetch" data-kind="split" type="button">${tHtml("去取回来")}</button>` : ""}
    <button class="${canFetch(j) ? "mini-btn" : "btn primary"}" data-studio-do="split-again" type="button">${tHtml("拆成镜头")} · ${esc(ONCE())}</button>
    <span class="studio-hint">${tHtml("也可以在下面自己加")}</span></div>`;
}

function rowHtml(w: Work, s: Shot, i: number): string {
  const id = esc(s.id);
  const tool = (what: string, icon: string, label: string, off = false) =>
    `<button data-studio-do="${what}" data-shot="${id}" type="button" title="${label}" aria-label="${label}" ${off ? "disabled" : ""}>${icon}</button>`;
  const del = sure === `shot:${s.id}`;
  return `<div class="studio-row" data-row="${id}">
    <div class="studio-no">${tool("shot-up", I.up, tHtml("往上挪"), i === 0)}<b>${i + 1}</b>${tool("shot-down", I.down, tHtml("往下挪"), i === w.shots.length - 1)}</div>
    <div class="studio-text"><textarea id="studio-t-${id}" data-field="text:${id}" placeholder="${tHtml("这个镜头里有谁、在哪、在做什么")}" aria-label="${tHtml("镜头 {0}", i + 1)}">${esc(typing.get(`text:${s.id}`) ?? s.text)}</textarea>
      <button class="studio-x ${del ? "sure" : ""}" data-studio-do="shot-del" data-shot="${id}" type="button" aria-label="${tHtml("删掉这个镜头")}" title="${tHtml("删掉这个镜头")}">${del ? tHtml("删掉？") : I.close}</button></div>
    <span class="studio-go">${I.arrow}</span>${cellHtml(w, s, "image", i)}
    <span class="studio-go">${I.arrow}</span>${cellHtml(w, s, "video", i)}
  </div>`;
}

function whyText(j: Job, kind: Kind): string {
  const who = j.byName || t("它");
  switch (j.why) {
    case "quota": return t("选的号额度都用完了，恢复后再做");
    case "video_quota": return t("选的号做视频都到上限了，过几天再做，或者加一个号");
    case "login": return t("选的号要重新登录，去「聊天」里点开它");
    case "offline": return t("连不上，网络好了再试");
    case "throttled": return j.sent ? t("{0} 一直说太频繁，过一会儿再去取", who) : t("{0} 一直说太频繁，先停下了。没交出去，没耗额度", who);
    case "blocked": return t("{0} 被平台限制了，去它的主聊天看看", who);
    case "late": return kind === "video" ? t("等了很久没等到视频") : t("等了很久没等到");
    case "not_yet": return kind === "video" ? t("{0} 那边还没有做好的视频", who) : t("{0} 那边还没有做好的", who);
    case "closed": return t("做到一半，一桌关了");
    case "nobody": return t("没有能做的号，点「谁来做」选一个");
    default: return j.said ? t("{0} 说：{1}", who, tBackend(j.said)) : t("没做成");
  }
}

function askHtml(j: Job, shot: string, kind: Kind): string {
  const a = j.approval;
  if (!a) return "";
  return `<span class="studio-ask" title="${esc(a.summary)}">${esc(a.summary)}</span><span class="studio-btns">${a.options
    .slice(0, 3)
    .map((o) => `<button class="mini-btn ${o.destructive ? "" : "ok"}" data-studio-do="answer" data-shot="${esc(shot)}" data-kind="${kind}" data-decision="${esc(o.decision)}" type="button">${esc(tBackend(o.label))}</button>`)
    .join("")}</span>`;
}

/** 在排队：写明还没交出去；被说太频繁就写大约什么时候再试 */
function againHtml(j: Job): string {
  const cost = j.fetching ? "" : t("还没交出去，没耗额度");
  if (!j.againAtMs) return cost ? `<small class="studio-again">${esc(cost)}</small>` : "";
  return `<small class="studio-again">${tHtml("刚才说太频繁，")}<span data-again="${j.againAtMs}">${esc(about(j.againAtMs))}</span>${cost ? `<br>${esc(cost)}` : ""}</small>`;
}

function cellHtml(w: Work, s: Shot, kind: "image" | "video", at: number): string {
  const video = kind === "video";
  const takes = video ? s.videos : s.images;
  const take = pickedOf(takes, video ? s.video : s.image);
  const job = video ? s.videoJob : s.imageJob;
  const btn = (what: string, label: string, title = "", cls = "") =>
    `<button class="mini-btn ${cls}" data-studio-do="${what}" data-shot="${esc(s.id)}" data-kind="${kind}" type="button" ${title ? `title="${esc(title)}"` : ""}>${esc(label)}</button>`;
  let status = "";
  if (job) {
    const who = job.byName;
    if (job.state === "waiting") status = `<strong>${tHtml("排队中")}</strong>${btn("stop", t("不做了"))}`;
    else if (job.state === "making" && job.inLine)
      status = `<strong>${tHtml("{0} 在排队", esc(who))}</strong>${againHtml(job)}${btn("stop", t("停"))}`;
    else if (job.state === "making" && job.fetching)
      status = `<strong>${tHtml("去 {0} 那边取", esc(who))}</strong><span class="studio-bar"></span>${btn("stop", t("停"), t("只是去取，停掉也不耗额度"))}`;
    else if (job.state === "making")
      status = `<strong>${who ? (video ? tHtml("{0} 正在做视频", esc(who)) : tHtml("{0} 正在做图", esc(who))) : tHtml("正在做…")}</strong><span class="studio-bar"></span>${btn("stop", t("停"), t("它可能已经在做了，停掉也会耗这次额度"))}`;
    else if (job.state === "approval") status = `<strong>${tHtml("{0} 要你点头", esc(who))}</strong>${askHtml(job, s.id, kind)}`;
    else {
      const back = canFetch(job);
      const again = btn("redo", `${t("重做")} · ${ONCE()}`, "", back ? "" : "ok");
      const plain = video && job.from ? btn("text-only", t("只用文字做"), t("不带图，只照着文字做视频，耗 1 次额度")) : "";
      status = `<span class="studio-why" title="${esc(whyText(job, kind))}">${esc(whyText(job, kind))}</span><span class="studio-btns">${
        back ? btn("fetch", t("去取回来"), t("去原来的对话里看做好了没有，不耗额度"), "ok") : ""
      }${again}${plain}${take ? btn("stop", t("算了")) : ""}</span>`;
    }
  }
  if (take) {
    const face = video ? s.images.find((x) => x.id === take.from) : take;
    return `<div class="studio-cell has">
      <button class="studio-open" data-studio-do="sheet" data-shot="${esc(s.id)}" data-kind="${kind}" type="button" aria-label="${video ? tHtml("看镜头 {0} 的视频", at + 1) : tHtml("看镜头 {0} 的图", at + 1)}">
        ${face ? pic(w.id, face, "") : `<i class="studio-blank">${STUDIO_ICON}</i>`}
        ${video ? `<span class="studio-play">${I.play}</span>` : ""}
      </button>
      ${takes.length > 1 ? `<span class="studio-tag top">${video ? tHtml("{0} 段挑 1", takes.length) : tHtml("{0} 张挑 1", takes.length)}</span>` : ""}
      ${status ? `<div class="studio-over ${job?.state}">${status}</div>` : take.byName ? `<span class="studio-tag">${esc(take.byName)}</span>` : ""}
    </div>`;
  }
  if (status) return `<div class="studio-cell doing ${job?.state}">${status}</div>`;
  if (video && s.images.length === 0) return `<div class="studio-cell todo off">${active(s.imageJob) ? tHtml("等图做好") : tHtml("先做图")}</div>`;
  const empty = !(typing.get(`text:${s.id}`) ?? s.text).trim();
  return `<button class="studio-cell todo" data-studio-do="make" data-shot="${esc(s.id)}" data-kind="${kind}" type="button" ${empty ? "disabled" : ""}><strong>${video ? tHtml("用这张图做视频") : tHtml("做图")}</strong><small>${esc(ONCE())}</small></button>`;
}

// ---------- 放大看 ----------

function refHtml(w: Work): string {
  const r = w.refs.find((x) => x.id === refOpen);
  if (!r) return "";
  return `<div class="studio-veil" data-studio-do="sheet-close"></div>
  <div class="studio-sheet" role="dialog" aria-modal="true" aria-label="${tHtml("人物参考图")}">
    <div class="studio-sheet-head"><strong>${tHtml("人物参考图")}</strong><span class="studio-hint">${tHtml("每个镜头都照着它画")}</span>
      <button class="studio-close" data-studio-do="sheet-close" type="button" aria-label="${tHtml("关闭")}">${I.close}</button></div>
    <div class="studio-big">${pic(w.id, r, t("人物参考图"))}</div>
    <div class="studio-sheet-row end"><button class="mini-btn" data-studio-do="ref-swap" type="button">${tHtml("换一张图")}</button></div>
  </div>`;
}

function sheetHtml(w: Work): string {
  const at = w.shots.findIndex((s) => s.id === sheet?.shot);
  const s = w.shots[at];
  if (!s || !sheet) return "";
  const kind = sheet.kind;
  const video = kind === "video";
  const takes = video ? s.videos : s.images;
  const take = pickedOf(takes, video ? s.video : s.image);
  if (!take) return "";
  const src = srcOf(w.id, take);
  const making = active(video ? s.videoJob : s.imageJob);
  const big = video
    ? `<video data-take="${esc(take.id)}" ${src ? `src="${esc(src)}"` : ""} controls playsinline></video>`
    : pic(w.id, take, t("镜头 {0} 的图", at + 1));
  const thumbs = takes
    .map(
      (x, i) =>
        `<button class="studio-thumb ${x.id === take.id ? "on" : ""}" data-studio-do="pick" data-take="${esc(x.id)}" type="button" aria-pressed="${x.id === take.id}" aria-label="${tHtml("第 {0} 个", i + 1)}">${video ? `<i class="studio-blank">${I.play}</i>` : pic(w.id, x, "")}${x.byName ? `<span class="studio-tag">${esc(x.byName)}</span>` : ""}</button>`
    )
    .join("");
  const note = typing.get("note") ?? "";
  const full = w.refs.length >= MAX_REFS;
  return `<div class="studio-veil" data-studio-do="sheet-close"></div>
  <div class="studio-sheet" role="dialog" aria-modal="true" aria-label="${video ? tHtml("镜头 {0} 的视频", at + 1) : tHtml("镜头 {0} 的图", at + 1)}">
    <div class="studio-sheet-head"><strong>${video ? tHtml("镜头 {0} 的视频", at + 1) : tHtml("镜头 {0} 的图", at + 1)}</strong>
      <span class="studio-hint">${takes.length > 1 ? (video ? tHtml("{0} 段挑 1", takes.length) : tHtml("{0} 张挑 1", takes.length)) : ""}</span>
      <button class="studio-close" data-studio-do="sheet-close" type="button" aria-label="${tHtml("关闭")}">${I.close}</button></div>
    <div class="studio-big">${big}</div>
    <div class="studio-thumbs">${thumbs}
      ${making ? `<span class="studio-thumb todo off">${tHtml("正在做…")}</span>` : `<button class="studio-thumb todo" data-studio-do="more" type="button"><strong>${video ? tHtml("再来一段") : tHtml("再来一张")}</strong><small>${esc(ONCE())}</small></button>`}
    </div>
    <div class="studio-sheet-row">
      <input id="studio-note" data-field="note" value="${esc(note)}" maxlength="500" placeholder="${video ? tHtml("改一句再做，比如：镜头慢慢推近") : tHtml("改一句再做，比如：窗户再大一点，水桶换成红色")}" aria-label="${tHtml("改一句再做")}" />
      <button class="mini-btn" id="studio-change" data-studio-do="change" type="button" ${!note.trim() || making ? "disabled" : ""}>${tHtml("照这句改")} · ${esc(ONCE())}</button>
    </div>
    <div class="studio-sheet-row end">
      ${video ? "" : `<button class="mini-btn" data-studio-do="ref-from" type="button" ${full ? "disabled" : ""} title="${full ? tHtml("人物参考图最多 3 张，先去掉一张") : tHtml("后面每个镜头都照着这张图里的人画")}">${tHtml("当成人物参考图")}</button>`}
      <button class="mini-btn" data-studio-do="save-one" type="button">${I.save}${tHtml("存下来")}</button>
      ${video ? "" : `<button class="btn primary" data-studio-do="to-video" type="button" ${active(s.videoJob) ? "disabled" : ""}>${tHtml("用这张做视频")} · ${esc(ONCE())}</button>`}
    </div>
  </div>`;
}

// ---------- 点和打字 ----------

async function pickPictures(room: number): Promise<(Picture & { url: string })[]> {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/webp";
  input.multiple = true;
  const files = await new Promise<File[]>((ok) => {
    input.onchange = () => ok([...(input.files ?? [])]);
    input.addEventListener("cancel", () => ok([]));
    input.click();
  });
  return readPictures(files, room);
}

async function readPictures(files: File[], room: number): Promise<(Picture & { url: string })[]> {
  const good = files.filter((f) => /^image\/(png|jpeg|webp)$/.test(f.type));
  if (good.length < files.length) say(t("参考图要用 PNG、JPG 或 WebP"), true);
  if (good.length > room) say(t("人物参考图最多 3 张"), true);
  return Promise.all(
    good.slice(0, Math.max(0, room)).map(async (f) => {
      const url = await new Promise<string>((ok, no) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.onerror = () => no(r.error);
        r.readAsDataURL(f);
      });
      return { mimeType: f.type, dataBase64: url.slice(url.indexOf(",") + 1), url };
    })
  );
}

const plain = (list: (Picture & { url: string })[]): Picture[] => list.map(({ mimeType, dataBase64 }) => ({ mimeType, dataBase64 }));

/** 把打了还没存的字存掉 */
async function flush(field?: string): Promise<void> {
  for (const f of field ? [field] : [...saveTimers.keys()]) {
    const timer = saveTimers.get(f);
    if (timer === undefined) continue;
    window.clearTimeout(timer);
    saveTimers.delete(f);
    const value = typing.get(f);
    if (value === undefined) continue;
    const [what, id] = f.split(":");
    const work = what === "text" ? works.find((w) => w.shots.some((s) => s.id === id)) : works.find((w) => w.id === id);
    if (work) await act(work.id, what === "text" ? { do: "text", shot: id, text: value } : what === "look" ? { do: "look", look: value } : { do: "rename", name: value });
    // 存的时候又打了新的字，就留着
    if (typing.get(f) === value && !saveTimers.has(f)) typing.delete(f);
  }
}

async function start(lines: string[], intro: string): Promise<void> {
  if (busy) return;
  busy = true;
  paint();
  const id = crypto.randomUUID().replace(/-/g, "");
  const ok = await act(id, {
    do: "new",
    idea: draft.idea,
    look: intro,
    ratio: draft.ratio,
    members: draftMembers().map((m) => m.key),
    pictures: plain(draft.pictures),
    lines,
  });
  busy = false;
  if (ok) {
    openId = id;
    draft.idea = "";
    draft.pictures = [];
  }
  paint();
}

async function saveTo(id: string, shot: string | null, kind: Kind | null): Promise<void> {
  const dir = await invoke<string | null>("pick_download_directory", { currentDirectory: null }).catch(() => null);
  if (!dir) return;
  try {
    say(t("存好了：{0}", await invoke<string>("studio_export", { id, shot, kind, dir })));
  } catch (err) {
    say(tBackend(String(err)), true);
  }
}

async function press(el: HTMLElement): Promise<void> {
  const what = el.dataset.studioDo ?? "";
  const work = current();
  const shotId = el.dataset.shot ?? sheet?.shot ?? "";
  const shot = work?.shots.find((s) => s.id === shotId);
  const kind = (el.dataset.kind as Kind | undefined) ?? sheet?.kind ?? "image";
  // 「真的删掉？」只等下一下
  const wasSure = sure;
  sure = "";
  if (what === "toast") return say("");
  if (what === "open" || what === "new") {
    await flush();
    openId = el.dataset.id ?? "";
    sheet = null;
    refOpen = "";
    whoOpen = false;
    return paint();
  }
  if (what === "ratio") {
    draft.ratio = el.dataset.ratio ?? "16:9";
    return paint();
  }
  if (what === "draft-who") {
    const now = draftMembers().map((m) => keyOf(m.key));
    const k = el.dataset.key ?? "";
    draft.picked = now.includes(k) ? now.filter((x) => x !== k) : [...now, k];
    return paint();
  }
  if (what === "draft-drop") {
    draft.pictures.splice(Number(el.dataset.at), 1);
    return paint();
  }
  if (what === "draft-pick") {
    draft.pictures.push(...(await pickPictures(MAX_REFS - draft.pictures.length)));
    return paint();
  }
  if (what === "split") return start([], "");
  if (what === "lines") {
    const { intro, steps } = splitRelayScript(draft.idea);
    return start(steps, intro);
  }
  if (!work) return paint();
  // 先把打的字存好，再叫它做
  await flush();
  const picked = shot ? pickedOf(shot.images, shot.image)?.id ?? "" : "";
  const make = (k: Kind, note: string, from: string) => act(work.id, { do: "make", shot: shotId, kind: k, note, from });
  switch (what) {
    case "who":
      whoOpen = !whoOpen;
      return paint();
    case "member": {
      const k = el.dataset.key ?? "";
      const known = members().find((m) => keyOf(m.key) === k);
      const has = work.members.some((m) => keyOf(m) === k);
      await act(work.id, { do: "members", members: has ? work.members.filter((m) => keyOf(m) !== k) : [...work.members, known?.key].filter(Boolean) });
      return;
    }
    case "delete":
      if (wasSure !== `work:${work.id}`) {
        sure = `work:${work.id}`;
        return paint();
      }
      for (const x of [...work.refs, ...work.shots.flatMap((s) => [...s.images, ...s.videos])]) {
        URL.revokeObjectURL(urls.get(x.id) ?? "");
        urls.delete(x.id);
      }
      await act(work.id, { do: "delete" });
      return;
    case "export":
      return saveTo(work.id, null, null);
    case "ref-pick": {
      const got = await pickPictures(MAX_REFS - work.refs.length);
      if (got.length) await act(work.id, { do: "add_refs", pictures: plain(got) });
      return;
    }
    case "ref-drop":
      await act(work.id, { do: "drop_ref", take: el.dataset.take });
      return;
    case "ref-from":
      if (await act(work.id, { do: "ref_from", shot: shotId, take: picked })) say(t("好了，后面做的镜头都照着它画"));
      return;
    case "shot-add": {
      if (await act(work.id, { do: "add_shot" })) {
        const last = current()?.shots.at(-1);
        const box = last && stage.querySelector<HTMLTextAreaElement>(`#studio-t-${CSS.escape(last.id)}`);
        box?.scrollIntoView({ block: "nearest" });
        box?.focus();
      }
      return;
    }
    case "shot-up":
    case "shot-down":
      await act(work.id, { do: "move_shot", shot: shotId, up: what === "shot-up" });
      return;
    case "shot-del": {
      const blank = shot && !shot.text.trim() && !shot.images.length && !shot.videos.length;
      if (!blank && wasSure !== `shot:${shotId}`) {
        sure = `shot:${shotId}`;
        return paint();
      }
      await act(work.id, { do: "drop_shot", shot: shotId });
      return;
    }
    case "make":
      await make(kind, "", kind === "video" ? picked : "");
      return;
    case "to-video":
      if (await make("video", "", picked)) {
        sheet = null;
        paint();
      }
      return;
    case "text-only":
      await make("video", shot?.videoJob?.note ?? "", "");
      return;
    case "redo": {
      const old = kind === "video" ? shot?.videoJob : shot?.imageJob;
      if (old) await make(kind, old.note, old.from);
      return;
    }
    case "more":
      await make(kind, "", kind === "video" ? picked : "");
      return;
    case "change": {
      const note = (typing.get("note") ?? "").trim();
      if (note && (await make(kind, note, picked))) {
        typing.delete("note");
        paint();
      }
      return;
    }
    case "fetch":
      await act(work.id, { do: "fetch", shot: shotId, kind });
      return;
    case "rest":
      await act(work.id, { do: "make_rest", kind });
      return;
    case "stop":
      await act(work.id, { do: "stop", shot: shotId, kind });
      return;
    case "split-again":
      await act(work.id, { do: "split" });
      return;
    case "answer":
      await act(work.id, { do: "answer", shot: shotId, kind, decision: el.dataset.decision });
      return;
    case "pick":
      await act(work.id, { do: "pick", shot: shotId, kind, take: el.dataset.take });
      return;
    case "sheet":
      sheet = { shot: shotId, kind: kind === "video" ? "video" : "image" };
      typing.delete("note");
      return paint();
    case "ref-open":
      refOpen = el.dataset.take ?? "";
      return paint();
    case "ref-swap": {
      const [got] = await pickPictures(1);
      if (!got) return;
      if (await act(work.id, { do: "drop_ref", take: refOpen })) await act(work.id, { do: "add_refs", pictures: plain([got]) });
      refOpen = "";
      return paint();
    }
    case "sheet-close":
      sheet = null;
      refOpen = "";
      return paint();
    case "save-one":
      return saveTo(work.id, shotId, kind);
  }
}

for (const root of [list, stage]) {
  root.addEventListener("click", (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-studio-do]");
    if (el && !(el as HTMLButtonElement).disabled) void press(el);
    else if (sure) {
      sure = "";
      paint();
    }
  });
}
stage.addEventListener("input", (ev) => {
  const el = ev.target as HTMLTextAreaElement;
  if (el.id === "studio-idea") {
    const lines = () => splitRelayScript(draft.idea).steps.length;
    const [was, blank] = [lines(), !draft.idea.trim()];
    draft.idea = el.value;
    if (lines() !== was || blank !== !el.value.trim()) paint();
    return;
  }
  const field = el.dataset.field;
  if (!field) return;
  const had = Boolean((typing.get(field) ?? "").trim());
  typing.set(field, el.value);
  if (field === "note") {
    if (had !== Boolean(el.value.trim())) paint();
    return;
  }
  window.clearTimeout(saveTimers.get(field));
  saveTimers.set(field, window.setTimeout(() => void flush(field), 700));
});
stage.addEventListener("focusout", (ev) => {
  const field = (ev.target as HTMLElement).dataset?.field;
  if (field && field !== "note" && !composing) void flush(field);
});
const settle = (): void => {
  if (!paintLater) return;
  paintLater = false;
  window.setTimeout(() => paint(), 0);
};
stage.addEventListener("compositionstart", () => (composing = true));
stage.addEventListener("compositionend", () => {
  composing = false;
  settle();
});
// 按下到松开之间换掉按钮，这一下就白点了，所以等松开再画
for (const root of [list, stage]) root.addEventListener("pointerdown", () => (pressing = true));
for (const up of ["pointerup", "pointercancel", "dragend", "blur"])
  window.addEventListener(up, () => {
    if (!pressing) return;
    pressing = false;
    settle();
  });
stage.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.isComposing && (ev.target as HTMLElement).id === "studio-note") stage.querySelector<HTMLButtonElement>("#studio-change")?.click();
});
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape" || !stage.isConnected || ev.isComposing || !(sheet || refOpen)) return;
  sheet = null;
  refOpen = "";
  paint();
});
