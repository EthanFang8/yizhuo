// 控制电脑时给人看的字：小窗和主界面共用
import { escapeHtml, t, tHtml } from "./i18n";
import type { PcAsk, PcView } from "./types";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function pcDoing(v: PcView): string {
  const name = clip(v.name, 40);
  switch (v.act) {
    case "look": return t("在看屏幕");
    case "wait": return t("在等画面");
    case "open": return t("在打开「{0}」", name);
    case "click": return name ? t("在点「{0}」", name) : t("在点屏幕上的一处");
    case "double_click": return name ? t("在双击「{0}」", name) : t("在双击屏幕上的一处");
    case "right_click": return name ? t("在右键点「{0}」", name) : t("在右键点屏幕上的一处");
    case "drag": return t("在拖动");
    case "scroll": return t("在滚动");
    case "type": return t("在打字「{0}」", name);
    case "keys": return t("在按 {0}", name);
    case "list_files": return t("在看文件夹「{0}」", name);
    case "read_file": return t("在读「{0}」", name);
    case "write_file": return t("在写「{0}」", name);
    default: return t("在想下一步");
  }
}

function askTitle(a: PcAsk, member: string): string {
  const name = a.name.trim();
  if (a.why === "start") return t("让 {0} 开始操作这台电脑？", member);
  switch (a.act) {
    case "open": return t("打开「{0}」？", name);
    case "click": return name ? t("点「{0}」？", clip(name, 80)) : t("点红圈这里？");
    case "double_click": return name ? t("双击「{0}」？", clip(name, 80)) : t("双击红圈这里？");
    case "right_click": return name ? t("右键点「{0}」？", clip(name, 80)) : t("右键点红圈这里？");
    case "drag": return t("从红圈这里拖走？");
    case "type": return t("打下面这些字？");
    case "keys": return t("按 {0}？", name);
    case "list_files": return t("看文件夹「{0}」？", name);
    case "read_file": return t("读「{0}」？", name);
    case "write_file": return a.why === "overwrite" ? t("改写「{0}」？", name) : t("新建「{0}」？", name);
    default: return t("做这一步？");
  }
}

function askNote(a: PcAsk, member: string): string {
  switch (a.why) {
    case "start": return t("它会看到你的屏幕。一桌先缩下去，你随时能点「停」。");
    case "unknown": return a.act === "type" || a.act === "keys" ? t("一桌认不出会打到哪里，看清楚再点允许") : t("一桌认不出这是什么，看清楚再点允许");
    case "read": return t("里面的内容会发给 {0}", member);
    case "overwrite": return t("原来的内容会没了");
    case "enter": return t("里面有回车，可能会直接发出去");
    default: return "";
  }
}

export function pcAskHtml(a: PcAsk, member: string): string {
  const note = askNote(a, member);
  const text = a.act === "type" ? a.name : a.text;
  return `
    <div class="pc-ask" data-pc-ask="${escapeHtml(a.id)}">
      <div class="pc-ask-title">${escapeHtml(askTitle(a, member))}</div>
      ${a.app ? `<div class="pc-ask-note">${tHtml("在「{0}」里", escapeHtml(a.app))}</div>` : ""}
      ${note ? `<div class="pc-ask-note">${escapeHtml(note)}</div>` : ""}
      ${text ? `<pre class="pc-ask-text">${escapeHtml(text)}</pre>` : ""}
      ${a.picture ? `<img class="pc-ask-pic" alt="" src="${escapeHtml(a.picture)}" />` : ""}
      <div class="pc-ask-btns">
        <button type="button" class="pc-btn" data-pc-answer="no">${tHtml("不允许")}</button>
        <button type="button" class="pc-btn primary" data-pc-answer="yes">${tHtml("允许")}</button>
      </div>
    </div>`;
}

export function pcBarHtml(v: PcView): string {
  return `
    <div class="pc-head">
      <span class="pc-dot${v.ask ? " wait" : ""}" aria-hidden="true"></span>
      <span class="pc-text" role="status"><b>${escapeHtml(v.member)}</b> ${escapeHtml(v.ask ? t("在等你") : pcDoing(v))}</span>
      <button type="button" class="pc-btn stop" data-pc-answer="stop">${tHtml("停")}</button>
    </div>
    ${v.ask ? pcAskHtml(v.ask, v.member) : ""}`;
}
