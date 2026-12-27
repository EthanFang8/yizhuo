use super::*;
use crate::pc_control::{self, Action, Click, Verdict};
use crate::pc_screen;
use crate::protocol_client::DirectUploadAttachment;
use crate::storage::PcControlSettings;
use base64::Engine as _;
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;

// 一桌：让选中的那个成员动电脑，一步一步来。
//
// 只有用户自己在它的私聊里打字，才会开始。从群里、从 Codex 和 Claude Code、从手机同步来的话都不算，
// 所以它们既拿不到操作说明，回答里写了操作也没人理。

const BAR: &str = "pcbar";
const BAR_WIDTH: f64 = 380.0;
pub const STOP_KEY: &str = "Ctrl+Alt+Q";
const ASK_FOR: std::time::Duration = std::time::Duration::from_secs(300);

/// 小窗和主界面看到的。字由界面配
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcView {
  pub active: bool,
  pub member: String,
  /// 正在做什么：think、look、click…
  pub act: String,
  pub name: String,
  pub ask: Option<PcAsk>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcAsk {
  pub id: String,
  pub act: String,
  /// 为什么要问：start、risky、unknown、open、read、write、overwrite、enter、keys、drag、double、every
  pub why: String,
  pub name: String,
  pub app: String,
  /// 要写进文件的字
  pub text: String,
  pub picture: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcStatus {
  pub available: bool,
  pub enabled: bool,
  pub member: Option<AccountKey>,
  pub ask_every_step: bool,
  pub choices: Vec<PcChoice>,
  pub stop_key: String,
  /// 急停键没被别的软件占着
  pub stop_key_ok: bool,
  pub view: PcView,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcChoice {
  pub provider_id: ProviderId,
  pub uuid: String,
  pub name: String,
}

pub(super) struct Run {
  key: AccountKey,
  member: String,
  stop: AtomicBool,
  woke: tokio::sync::Notify,
  view: Mutex<PcView>,
  answer: Mutex<Option<(String, tokio::sync::oneshot::Sender<bool>)>>,
  top_corner: AtomicBool,
}

impl Run {
  fn stopped(&self) -> bool {
    self.stop.load(Ordering::SeqCst)
  }

  fn halt(&self) {
    self.stop.store(true, Ordering::SeqCst);
    if let Ok(mut a) = self.answer.lock() {
      a.take();
    }
    self.woke.notify_waiters();
  }

  async fn pause(&self, secs: f64) {
    let until = std::time::Instant::now() + std::time::Duration::from_secs_f64(secs);
    while !self.stopped() && std::time::Instant::now() < until {
      tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
  }
}

static CURRENT: OnceLock<Mutex<Option<Arc<Run>>>> = OnceLock::new();
/// 上一个停干净了，下一个才开始
static LANE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static STOP_KEY_ON: AtomicBool = AtomicBool::new(false);
static STOP_KEY_OK: AtomicBool = AtomicBool::new(false);

fn current() -> Option<Arc<Run>> {
  CURRENT.get_or_init(Default::default).lock().ok()?.clone()
}

/// 急停：正在做的那一步做完就停，后面的都不做
pub fn stop_now() {
  if let Some(run) = current() {
    run.halt();
  }
}

/// 只停某个成员的
pub(super) fn stop_for(key: &AccountKey) {
  if let Some(run) = current().filter(|r| &r.key == key) {
    run.halt();
  }
}

pub fn answer(id: &str, yes: bool) {
  let Some(run) = current() else { return };
  let Ok(mut slot) = run.answer.lock() else { return };
  if slot.as_ref().is_some_and(|(want, _)| want == id) {
    if let Some((_, tx)) = slot.take() {
      let _ = tx.send(yes);
    }
  }
}

pub(crate) fn register_stop_key(app: &AppHandle) {
  use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
  let gs = app.global_shortcut();
  let _ = gs.unregister(STOP_KEY);
  if !STOP_KEY_ON.load(Ordering::SeqCst) {
    STOP_KEY_OK.store(false, Ordering::SeqCst);
    return;
  }
  let ok = gs
    .on_shortcut(STOP_KEY, |_, _, event| {
      if event.state == ShortcutState::Pressed {
        stop_now();
      }
    })
    .is_ok();
  STOP_KEY_OK.store(ok, Ordering::SeqCst);
}

/// 名字来自屏幕，放进聊天里前去掉会变成排版和链接的符号
fn tidy(s: &str) -> String {
  let clean: String = s
    .chars()
    .map(|c| if c == '\\' { '/' } else if c.is_control() || "[]()<>*_`#|".contains(c) { ' ' } else { c })
    .take(60)
    .collect();
  clean.replace("~~", "~").split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 聊天里留下的那一行
fn line_for(act: &Action, name: &str) -> String {
  let name = tidy(name);
  let that = |verb: &str| if name.is_empty() { format!("{verb}屏幕上的一处") } else { format!("{verb}「{name}」") };
  match act {
    Action::Look => "看屏幕".to_string(),
    Action::Wait(_) => "等一下".to_string(),
    Action::Open(_) => format!("打开「{name}」"),
    Action::Click { how: Click::Left, .. } => that("点"),
    Action::Click { how: Click::Double, .. } => that("双击"),
    Action::Click { how: Click::Right, .. } => that("右键点"),
    Action::Drag { .. } => "拖动".to_string(),
    Action::Scroll { .. } => "滚动".to_string(),
    Action::Type(_) => format!("打字「{name}」"),
    Action::Keys(_) => format!("按 {name}"),
    Action::ListFiles(_) => format!("看文件夹「{name}」"),
    Action::ReadFile(_) => format!("读「{name}」"),
    Action::WriteFile { .. } => format!("写「{name}」"),
  }
}

fn keys_text(keys: &[String]) -> String {
  keys
    .iter()
    .map(|k| {
      let mut c = k.chars();
      c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
    })
    .collect::<Vec<_>>()
    .join("+")
}

/// 卡住了就当没看清，看不清的会先问
async fn blocking<T: Send + 'static>(secs: u64, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
  tokio::time::timeout(std::time::Duration::from_secs(secs), tokio::task::spawn_blocking(f)).await.ok()?.ok()
}

struct Did {
  lines: Vec<String>,
  results: Vec<String>,
  files: Vec<DirectUploadAttachment>,
  /// 要不要再看一眼屏幕
  look: bool,
}

impl SessionManager {
  /// 只有 Muse 收得到截图；API 成员要能看图的
  fn pc_choices_locked(locked: &InnerState) -> Vec<PcChoice> {
    let mut out: Vec<PcChoice> = locked
      .store
      .accounts
      .iter()
      .filter(|a| a.provider_id.is_muse() && a.auth_state == AuthState::Authenticated)
      .map(|a| PcChoice { provider_id: a.provider_id.clone(), uuid: a.uuid.clone(), name: a.alias.clone() })
      .collect();
    out.extend(
      locked
        .store
        .external_agents
        .iter()
        .filter(|e| e.kind == ExternalAgentKind::OpenaiApi && e.supports_vision && Self::resolve_remote_target_for_external(locked, e).is_none())
        .map(|e| {
          let key = e.account_key();
          PcChoice { provider_id: key.provider_id, uuid: key.uuid, name: e.name.clone() }
        }),
    );
    out
  }

  /// 这句话要不要带上操作说明，要就给回成员的名字。`from` 不空就是别的程序发的
  pub(super) fn pc_allowed_locked(locked: &InnerState, key: &AccountKey, from: Option<&str>) -> Option<String> {
    let s = &locked.store.settings.pc_control;
    if !pc_control::available() || from.is_some() || !s.enabled || s.member.as_ref() != Some(key) {
      return None;
    }
    Self::pc_choices_locked(locked).into_iter().find(|c| c.provider_id == key.provider_id && c.uuid == key.uuid).map(|c| c.name)
  }

  pub async fn pc_status(&self) -> PcStatus {
    let locked = self.inner.lock().await;
    let s = &locked.store.settings.pc_control;
    PcStatus {
      available: pc_control::available(),
      enabled: s.enabled,
      member: s.member.clone(),
      ask_every_step: s.ask_every_step,
      choices: Self::pc_choices_locked(&locked),
      stop_key: STOP_KEY.to_string(),
      stop_key_ok: STOP_KEY_OK.load(Ordering::SeqCst),
      view: current().and_then(|r| r.view.lock().ok().map(|v| v.clone())).unwrap_or_default(),
    }
  }

  pub async fn pc_update(self: &Arc<Self>, app: &AppHandle, mut next: PcControlSettings) -> Result<PcStatus, String> {
    if !pc_control::available() {
      return Err("控制电脑现在只有 Windows 上能用".to_string());
    }
    // 在网页版的私聊里打字，一桌看不到，所以开着时要用一桌自己的聊天界面
    let (enabled, back, to_native) = {
      let mut locked = self.inner.lock().await;
      let known = |k: &AccountKey| Self::pc_choices_locked(&locked).iter().any(|c| c.provider_id == k.provider_id && c.uuid == k.uuid);
      if next.enabled && !next.member.as_ref().is_some_and(known) {
        return Err("先选一个成员".to_string());
      }
      let old = locked.store.settings.pc_control.clone();
      let stays = old.enabled && next.enabled && old.member == next.member;
      let on = next.member.clone().filter(|k| next.enabled && !stays && k.provider_id.is_muse());
      let to_native = on.filter(|k| locked.store.accounts.iter().any(|a| a.provider_id == k.provider_id && a.uuid == k.uuid && !a.lightweight_chat));
      let back = old.member.clone().filter(|_| old.was_web && !stays);
      next.was_web = if stays { old.was_web } else { to_native.is_some() };
      locked.store.settings.pc_control = next.clone();
      if let Err(e) = locked.persist_metadata() {
        locked.store.settings.pc_control = old;
        return Err(e);
      }
      if !next.enabled || old.member != next.member {
        stop_now();
      }
      (next.enabled, back, to_native)
    };
    self.pc_stop_key(app, enabled).await;
    for (key, native) in back.map(|k| (k, false)).into_iter().chain(to_native.map(|k| (k, true))) {
      if let Err(e) = self.set_account_lightweight_chat(app, key.provider_id.as_str(), &key.uuid, native).await {
        crate::observability::log_event("WARN", "pc", &format!("chat view: {e}"));
      }
    }
    Ok(self.pc_status().await)
  }

  /// 开着才占急停键
  pub async fn pc_stop_key(&self, app: &AppHandle, on: bool) {
    STOP_KEY_ON.store(on, Ordering::SeqCst);
    let app = app.clone();
    let _ = tokio::task::spawn_blocking(move || register_stop_key(&app)).await;
  }

  /// 用户的话已经发出去了，等它回答，回答里有操作就开始
  pub(super) fn pc_start(self: &Arc<Self>, app: &AppHandle, key: AccountKey, member: String, task: String, reply_id: String) {
    let run = Arc::new(Run {
      key,
      member,
      stop: AtomicBool::new(false),
      woke: tokio::sync::Notify::new(),
      view: Mutex::default(),
      answer: Mutex::default(),
      top_corner: AtomicBool::new(false),
    });
    if let Ok(mut cur) = CURRENT.get_or_init(Default::default).lock() {
      if let Some(old) = cur.replace(Arc::clone(&run)) {
        old.halt();
      }
    }
    let (mgr, app) = (Arc::clone(self), app.clone());
    tauri::async_runtime::spawn(async move {
      let _lane = LANE.lock().await;
      let shown = mgr.pc_run(&app, &run, &task, reply_id).await;
      if shown {
        run.set(&app, PcView::default());
        if let Some(bar) = app.get_webview_window(BAR) {
          let _ = bar.destroy();
        }
        if let Some(win) = app.get_window("main").filter(|w| w.is_minimized().unwrap_or(false)) {
          let _ = win.unminimize();
          let _ = win.set_focus();
        }
      }
      if let Ok(mut cur) = CURRENT.get_or_init(Default::default).lock() {
        if cur.as_ref().is_some_and(|c| Arc::ptr_eq(c, &run)) {
          *cur = None;
        }
      }
    });
  }

  /// 返回小窗出来过没有
  async fn pc_run(self: &Arc<Self>, app: &AppHandle, run: &Arc<Run>, task: &str, first: String) -> bool {
    let mut id = first;
    let mut done: Vec<String> = Vec::new();
    let mut shown = false;
    for round in 0.. {
      let Some(reply) = self.pc_wait_reply(app, run, &id).await else { return shown };
      let Some(actions) = pc_control::parse_actions(&reply) else { return shown };
      if round >= pc_control::MAX_ROUNDS {
        let note = format!("做了 {round} 轮，先停一下。要接着做，跟它说「继续」。");
        self.pc_rewrite(app, run, &id, &reply, &note).await;
        return shown;
      }
      if !shown {
        shown = true;
        if let Err(why) = self.pc_open_bar(app, run) {
          crate::observability::log_event("WARN", "pc", &format!("bar: {why}"));
          self.pc_rewrite(app, run, &id, &reply, "小窗没打开，没动电脑。").await;
          return shown;
        }
        let ask = PcAsk { act: "start".into(), why: "start".into(), ..PcAsk::default() };
        if !run.ask(app, ask).await {
          self.pc_rewrite(app, run, &id, &reply, "你没同意，没动电脑。").await;
          return shown;
        }
        // 让出屏幕，只留小窗
        if let Some(win) = app.get_window("main").filter(|w| w.is_visible().unwrap_or(false)) {
          let _ = win.minimize();
          run.pause(0.6).await;
        }
      }
      let mut did = self.pc_do(app, run, actions).await;
      let mut shot = false;
      if did.look && !run.stopped() {
        run.doing(app, "look", "");
        match blocking(20, pc_screen::look).await.unwrap_or_else(|| Err("看屏幕花太久了".to_string())) {
          Ok(look) => {
            shot = true;
            did.results.push(format!("现在屏幕上：\n{}", look.text));
            did.files.push(DirectUploadAttachment {
              name: "屏幕.jpg".to_string(),
              mime_type: "image/jpeg".to_string(),
              size: look.jpeg.len(),
              data_base64: base64::engine::general_purpose::STANDARD.encode(&look.jpeg),
              local_path: None,
              extracted_text: None,
            });
          }
          Err(why) => did.results.push(format!("看屏幕：没成，{why}")),
        }
      }
      if run.stopped() {
        did.lines.push("- 已停下".to_string());
      }
      self.pc_rewrite(app, run, &id, &reply, &did.lines.join("\n")).await;
      if run.stopped() {
        return shown;
      }
      done.extend(did.lines);
      run.doing(app, "think", "");
      let prompt = pc_control::follow_up(task, &done, &did.results, shot);
      match self.pc_next(app, run, task, prompt, did.files).await {
        Some(next) => id = next,
        None => return shown,
      }
    }
    shown
  }

  /// 等到答完给回全文。没答成、被停了、聊天清掉了都是 `None`
  async fn pc_wait_reply(self: &Arc<Self>, app: &AppHandle, run: &Arc<Run>, id: &str) -> Option<String> {
    loop {
      if run.stopped() {
        let _ = Box::pin(self.cancel_direct_message(app, run.key.provider_id.as_str(), &run.key.uuid, id)).await;
        return None;
      }
      let msg = self.outside_answer(&run.key, id).await?;
      match msg.status {
        GroupReplyStatus::Done => return Some(msg.content),
        GroupReplyStatus::Error | GroupReplyStatus::NeedsAuth => return None,
        _ => {}
      }
      let _ = tokio::time::timeout(std::time::Duration::from_millis(300), run.woke.notified()).await;
    }
  }

  async fn pc_rewrite(self: &Arc<Self>, app: &AppHandle, run: &Run, id: &str, reply: &str, lines: &str) {
    let text = pc_control::replace_block(reply, lines);
    self
      .update_direct_reply(app, &run.key.provider_id, &run.key.uuid, id, GroupReplyStatus::Done, Some(text), Some(None), None, None, Some(None), true)
      .await;
  }

  async fn pc_do(&self, app: &AppHandle, run: &Arc<Run>, actions: Vec<Result<Action, String>>) -> Did {
    let every = self.inner.lock().await.store.settings.pc_control.ask_every_step;
    let mut did = Did { lines: Vec::new(), results: Vec::new(), files: Vec::new(), look: false };
    let total = actions.len();
    for (i, act) in actions.into_iter().enumerate() {
      if run.stopped() {
        break;
      }
      let (line, id, res) = match act {
        Ok(act) => {
          did.look |= act.changes_screen() || act == Action::Look;
          let (name, res) = self.pc_one(app, run, &act, every, &mut did.files).await;
          (line_for(&act, &name), act.id(), res)
        }
        Err(why) => (String::new(), "这一件", Err(why)),
      };
      match res {
        Ok(more) => {
          if !matches!(id, "wait") {
            did.lines.push(format!("- {line}"));
          }
          did.results.push(format!("{}. {id}：好了{more}", i + 1));
        }
        Err(why) => {
          // 停下的那一步不算没做成
          if run.stopped() {
            break;
          }
          if !line.is_empty() {
            did.lines.push(format!("- {line}：没做"));
          }
          did.results.push(format!("{}. {id}：没做，{why}", i + 1));
          if i + 1 < total {
            did.results.push("后面的都没做。".to_string());
          }
          break;
        }
      }
    }
    did
  }

  /// 做一件。给回碰到的东西叫什么
  async fn pc_one(&self, app: &AppHandle, run: &Arc<Run>, act: &Action, every: bool, files: &mut Vec<DirectUploadAttachment>) -> (String, Result<String, String>) {
    let point = act.point();
    if let Some(at) = point {
      run.make_way(app, at).await;
    }
    let facts = |act: Action| async move {
      match act.point() {
        Some(at) => (blocking(6, move || pc_screen::under(at)).await.flatten(), None),
        None if matches!(act, Action::Type(_) | Action::Keys(_)) => (None, blocking(6, pc_screen::focus).await.flatten()),
        None => (None, None),
      }
    };
    let (under, focus) = facts(act.clone()).await;
    let seen = under.as_ref().or(focus.as_ref());
    let name = match act {
      Action::Open(s) | Action::ListFiles(s) | Action::ReadFile(s) => s.clone(),
      Action::WriteFile { path, .. } => path.clone(),
      Action::Type(s) => s.clone(),
      Action::Keys(k) => keys_text(k),
      _ => seen.map(|t| t.name.clone()).unwrap_or_default(),
    };
    run.doing(app, act.id(), &tidy(&name));
    match pc_control::judge(act, under.as_ref(), focus.as_ref(), every) {
      Verdict::Go => {}
      Verdict::No(why) => return (name, Err(why.to_string())),
      Verdict::Ask(why) => {
        let front = pc_screen::front();
        let picture = match point {
          Some(at) => blocking(5, move || pc_screen::around(at)).await.flatten(),
          None => None,
        };
        let ask = PcAsk {
          act: act.id().to_string(),
          why: why.to_string(),
          // 要点头的东西给全，网址、路径一个字都不能少
          name: if name.chars().count() > 600 { name.chars().take(600).collect::<String>() + "…" } else { name.clone() },
          app: seen.map(|t| t.app_name()).unwrap_or_default(),
          text: if let Action::WriteFile { content, .. } = act { content.chars().take(4000).collect() } else { String::new() },
          picture,
          id: String::new(),
        };
        if !run.ask(app, ask).await {
          return (name, Err("用户不同意".to_string()));
        }
        // 他点「允许」时前面的窗口可能换了；问的这会儿画面也可能变了
        let _ = blocking(3, move || pc_screen::give_back(front)).await;
        let (under2, focus2) = facts(act.clone()).await;
        let same = |a: &Option<pc_control::Target>, b: &Option<pc_control::Target>| match (a, b) {
          (Some(a), Some(b)) => a.same(b),
          (None, None) => true,
          _ => false,
        };
        if !same(&under, &under2) || !same(&focus, &focus2) {
          return (name, Err("问用户的时候画面变了，先重新看一眼".to_string()));
        }
      }
    }
    if run.stopped() {
      return (name, Err("用户点了停".to_string()));
    }
    let (job, watch) = (act.clone(), Arc::clone(run));
    let res = match act {
      Action::Look => Ok(String::new()),
      Action::Wait(secs) => {
        run.pause(*secs).await;
        Ok(String::new())
      }
      Action::ReadFile(path) => match pc_control::read_file(path) {
        Ok(file) => {
          files.push(file);
          Ok("，内容附在后面".to_string())
        }
        Err(e) => Err(e),
      },
      _ => {
        let work = move || match job {
          Action::Open(target) => pc_control::open_kind(&target).map_err(String::from).and_then(|o| pc_screen::open(&o)).map(|_| String::new()),
          Action::Click { x, y, how } => pc_screen::click((x, y), how).map(|_| String::new()),
          Action::Drag { x, y, to_x, to_y } => pc_screen::drag((x, y), (to_x, to_y)).map(|_| String::new()),
          Action::Scroll { x, y, down } => pc_screen::scroll((x, y), down).map(|_| String::new()),
          Action::Type(text) => pc_screen::type_text(&text, &|| watch.stopped()).map(|_| String::new()),
          Action::Keys(keys) => pc_screen::press(&keys).map(|_| String::new()),
          Action::ListFiles(path) => pc_control::list_files(&path).map(|s| format!("\n{s}")),
          Action::WriteFile { path, content } => pc_control::write_file(&path, &content).map(|_| String::new()),
          Action::Look | Action::Wait(_) | Action::ReadFile(_) => Ok(String::new()),
        };
        blocking(60, work).await.unwrap_or_else(|| Err("花太久了".to_string()))
      }
    };
    if res.is_ok() {
      run.pause(if matches!(act, Action::Open(_)) { 1.5 } else if act.changes_screen() { 0.25 } else { 0.0 }).await;
    }
    (name, res)
  }

  /// 把结果发回去，等它说下一步
  async fn pc_next(self: &Arc<Self>, app: &AppHandle, run: &Run, task: &str, prompt: String, files: Vec<DirectUploadAttachment>) -> Option<String> {
    let key = run.key.clone();
    let (proxy, tz, ext, thread, last, id, snap) = {
      let mut locked = self.inner.lock().await;
      // 中途关了开关、换了人、退了登录，都到此为止
      Self::pc_allowed_locked(&locked, &key, None)?;
      let (proxy, tz, ext) = if key.provider_id.is_external() {
        let ext = locked.store.external_agents.iter().find(|e| e.account_key() == key).cloned()?;
        (None, None, Some(ext))
      } else {
        let acc = locked.store.accounts.iter().find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)?;
        (Self::resolve_account_effective_proxy(&locked.store, acc).ok()?, acc.timezone.clone(), None)
      };
      let id = Uuid::new_v4().hyphenated().to_string();
      let chat = locked
        .store
        .cue_direct_chats
        .iter_mut()
        .find(|c| c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id && c.account_uuid == key.uuid)?;
      chat.messages.push(GroupChatMessage {
        id: id.clone(),
        role: "assistant".to_string(),
        sender: Some(key.clone()),
        sender_name: run.member.clone(),
        content: String::new(),
        created_at_ms: now_ms(),
        status: GroupReplyStatus::Sending,
        targets: Vec::new(),
        error: None,
        stage_label: None,
        hop_depth: 0,
        auto_routed_channel: None,
        media: Vec::new(),
        pending_approval: None,
        remote_id: None,
        note_actions: Vec::new(),
        reply_to_id: None,
        task: None,
      });
      let (thread, last) = (chat.thread_url.clone(), chat.last_remote_event_id.clone());
      locked.persist().ok()?;
      (proxy, tz, ext, thread, last, id, Self::snapshot_from_locked(&locked))
    };
    self.emit_snapshot(app, &snap);
    self.dispatch_direct_turn(app, key, proxy, tz, ext, task.to_string(), files, thread, last, Some(prompt), None, id.clone(), false);
    Some(id)
  }

  fn pc_open_bar(&self, app: &AppHandle, run: &Run) -> Result<(), String> {
    if let Some(old) = app.get_webview_window(BAR) {
      let _ = old.destroy();
    }
    let builder = tauri::WebviewWindowBuilder::new(app, BAR, tauri::WebviewUrl::App("pcbar.html".into()))
      .title("一桌")
      .inner_size(BAR_WIDTH, 76.0)
      .decorations(false)
      .resizable(false)
      .maximizable(false)
      .minimizable(false)
      .always_on_top(true)
      .skip_taskbar(true)
      // 点它不抢走正在用的窗口；它也不出现在截图里
      .focusable(false)
      .focused(false)
      .content_protected(true)
      .visible(false)
      .disable_drag_drop_handler();
    #[cfg(windows)]
    let builder = {
      let base = app.path().app_local_data_dir().or_else(|_| app.path().app_data_dir()).map_err(|e| e.to_string())?;
      let safe = crate::platform::windows_manager_should_use_sw_render(&base);
      let builder = builder.additional_browser_args(&crate::platform::windows_manager_webview_args(safe));
      // 跟主界面同一套语言和深浅色
      if safe { builder.data_directory(base.join("manager-webview2-safe")) } else { builder }
    };
    let bar = builder.build().map_err(|e| e.to_string())?;
    place(&bar, run.top_corner.load(Ordering::SeqCst), None);
    bar.show().map_err(|e| e.to_string())
  }
}

/// 右下角，或者右上角
fn place(bar: &tauri::WebviewWindow, top: bool, height: Option<f64>) {
  let Ok(Some(m)) = bar.primary_monitor() else { return };
  let scale = m.scale_factor();
  let area = m.work_area();
  let h = height.map(|h| (h * scale).round() as u32).unwrap_or_else(|| bar.outer_size().map(|s| s.height).unwrap_or(0));
  let w = (BAR_WIDTH * scale).round() as u32;
  let gap = (16.0 * scale) as i32;
  if height.is_some() {
    let _ = bar.set_size(tauri::PhysicalSize::new(w, h));
  }
  let x = area.position.x + area.size.width as i32 - w as i32 - gap;
  let y = if top { area.position.y + gap } else { area.position.y + area.size.height as i32 - h as i32 - gap };
  let _ = bar.set_position(tauri::PhysicalPosition::new(x, y));
}

/// 小窗自己量好要多高
pub fn fit_bar(app: &AppHandle, height: f64) {
  if let (Some(bar), Some(run)) = (app.get_webview_window(BAR), current()) {
    place(&bar, run.top_corner.load(Ordering::SeqCst), Some(height.clamp(48.0, 520.0)));
  }
}

impl Run {
  fn set(&self, app: &AppHandle, view: PcView) {
    if let Ok(mut v) = self.view.lock() {
      *v = view.clone();
    }
    let _ = app.emit("pc-control", view);
  }

  fn doing(&self, app: &AppHandle, act: &str, name: &str) {
    self.set(app, PcView { active: true, member: self.member.clone(), act: act.to_string(), name: name.to_string(), ask: None });
  }

  async fn ask(&self, app: &AppHandle, mut ask: PcAsk) -> bool {
    ask.id = Uuid::new_v4().simple().to_string();
    let (tx, rx) = tokio::sync::oneshot::channel();
    if let Ok(mut slot) = self.answer.lock() {
      *slot = Some((ask.id.clone(), tx));
    }
    // 先登记再看停没停，不会漏掉中间那一下
    if self.stopped() {
      return false;
    }
    let (act, name) = (ask.act.clone(), ask.name.clone());
    self.set(app, PcView { active: true, member: self.member.clone(), act: act.clone(), name: name.clone(), ask: Some(ask) });
    let yes = match tokio::time::timeout(ASK_FOR, rx).await {
      Ok(Ok(yes)) => yes,
      Ok(Err(_)) => false,
      // 人不在，就不接着做了
      Err(_) => {
        self.halt();
        false
      }
    };
    if !self.stopped() {
      self.doing(app, if act == "start" { "look" } else { &act }, &tidy(&name));
    }
    yes && !self.stopped()
  }

  /// 小窗挡住要点的地方，就挪到另一个角
  async fn make_way(&self, app: &AppHandle, at: (f64, f64)) {
    let Some(bar) = app.get_webview_window(BAR) else { return };
    let (Ok(p), Ok(s)) = (bar.outer_position(), bar.outer_size()) else { return };
    if blocking(3, move || pc_screen::covers((p.x, p.y, s.width, s.height), at)).await == Some(true) {
      let top = !self.top_corner.fetch_xor(true, Ordering::SeqCst);
      place(&bar, top, None);
      self.pause(0.3).await;
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn names_from_the_screen_cannot_become_links() {
    assert_eq!(tidy("[点我](https://x.com) **a**\n`b`"), "点我 https://x.com a b");
    assert_eq!(line_for(&Action::Click { x: 0.0, y: 0.0, how: Click::Left }, ""), "点屏幕上的一处");
    assert_eq!(line_for(&Action::Click { x: 0.0, y: 0.0, how: Click::Left }, "发送"), "点「发送」");
    assert_eq!(keys_text(&["ctrl".into(), "s".into()]), "Ctrl+S");
  }

  #[tokio::test]
  async fn stopping_drops_the_question() {
    let run = Run {
      key: AccountKey { provider_id: ProviderId::muse(), uuid: "u".into() },
      member: "m".into(),
      stop: AtomicBool::new(false),
      woke: tokio::sync::Notify::new(),
      view: Mutex::default(),
      answer: Mutex::default(),
      top_corner: AtomicBool::new(false),
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    *run.answer.lock().unwrap() = Some(("a".into(), tx));
    run.halt();
    assert!(run.stopped());
    assert!(rx.await.is_err(), "停了就等于没同意");
  }
}
