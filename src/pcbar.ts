// 控制电脑时右下角的小窗
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t, tHtml } from "./i18n";
import { pcBarHtml } from "./pc-view";
import type { PcStatus, PcView } from "./types";
import "./pcbar.css";

const box = document.querySelector<HTMLElement>("#bar")!;
const dark = window.matchMedia("(prefers-color-scheme: dark)");
let stopKey = "";
let shownAsk = "";
let shownAt = 0;

function theme(): void {
  let mode = "system";
  try {
    mode = localStorage.getItem("maam_theme_mode") ?? "system";
  } catch {
  }
  document.documentElement.dataset.theme = mode === "dark" || (mode !== "light" && dark.matches) ? "dark" : "light";
}

function show(v: PcView): void {
  if (!v.active) return;
  const id = v.ask?.id ?? "";
  if (id !== shownAsk) shownAt = Date.now();
  shownAsk = id;
  box.innerHTML = pcBarHtml(v) + (stopKey && !v.ask ? `<div class="pc-key">${tHtml("按 {0} 也能停", stopKey)}</div>` : "");
  fit();
  box.querySelector("img")?.addEventListener("load", fit);
}

function fit(): void {
  requestAnimationFrame(() => void invoke("fit_pc_bar", { height: Math.ceil(box.getBoundingClientRect().height) }).catch(() => {}));
}

document.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLElement>("[data-pc-answer]");
  if (!btn) return;
  const what = btn.dataset.pcAnswer;
  // 刚弹出来时手正好点下去的不算
  if (what === "yes" && Date.now() - shownAt < 500) return;
  void invoke("answer_pc_control", what === "stop" ? { id: null, yes: false } : { id: shownAsk, yes: what === "yes" }).catch(() => {});
});
document.addEventListener("contextmenu", (ev) => ev.preventDefault());

theme();
dark.addEventListener("change", theme);
document.title = t("一桌");
void listen<PcView>("pc-control", (ev) => show(ev.payload)).then(async () => {
  const st = await invoke<PcStatus>("get_pc_control");
  if (st.stopKeyOk) stopKey = st.stopKey;
  show(st.view);
});
