use super::*;
use crate::turn_failure::{classify, surely_not_sent, FailKind};

/// 一桌：哪个号连不上、什么时候恢复，恢复后把没答完的那句补上。
///
/// 只在有人连不上时才去探：探的是各平台的网址，不带登录信息，不碰账号，也不耗额度。
const PROBE_WAITS: &[u64] = &[3, 5, 10, 20, 30, 60];
/// 断线多久以内自动补。再久就不补了，免得隔了一夜突然冒出一堆回答
pub(super) const AUTO_FILL_WINDOW_MS: u64 = 30 * 60_000;
/// 带队的在等大家交活，不能干等半小时
const WORKER_WINDOW_MS: u64 = 5 * 60_000;
/// 网络时好时坏时，同一句最多自动重发几次，两次之间隔多久
const RESEND_WAITS_SECS: &[u64] = &[0, 10, 30];
/// 对方说太频繁：一次比一次等得久，等过这几次还不行就停
const BUSY_WAITS_SECS: &[u64] = &[15, 30, 60, 120, 240];
const BUSY_WINDOW_MS: u64 = 10 * 60_000;

pub(super) const ERR_TOO_LONG: &str = "断线太久，没有自动补答。还要的话点重试";
pub(super) const ERR_UNSTABLE: &str = "网络一直不稳，补了几次都没成。网络好了再点重试";
pub(super) const ERR_STILL_BUSY: &str = "对方一直说太频繁，等了几次都没成。过几分钟再点重试";
pub(super) const ERR_HALF: &str = "答到一半断线了，上面是断线前的部分。点重试会重新问一遍，再耗一次额度";
pub(super) const ERR_UNKNOWN: &str = "断线前可能已经问出去了。点重试会再问一遍，再耗一次额度";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkIssue {
  pub provider_id: ProviderId,
  pub uuid: String,
  pub kind: FailKind,
  pub since_ms: u64,
}

/// 去原来的对话里找回答的结果
pub(super) enum Recovered {
  Done(String),
  /// 原对话里没有这句话，说明没问出去，可以放心再问
  NotArrived,
  /// 问到了，还没答完，或者这次没读到
  NotYet,
  /// 停在等审批，等用户处理
  Approval,
  /// 分不清
  Unknown,
}

/// 这一句已经自动重发过几次，断网和太频繁分开数
#[derive(Default)]
struct Resends {
  offline: usize,
  busy: usize,
}

enum AfterFail {
  GiveUp,
  AskAgain,
  Recovered(String),
}

impl SessionManager {
  pub(super) fn link_issues_locked(locked: &InnerState) -> Vec<LinkIssue> {
    let mut out: Vec<LinkIssue> = locked
      .link_issues
      .iter()
      .map(|(key, (kind, since_ms))| LinkIssue {
        provider_id: key.provider_id.clone(),
        uuid: key.uuid.clone(),
        kind: *kind,
        since_ms: *since_ms,
      })
      .collect();
    out.sort_by(|a, b| (a.provider_id.as_str(), &a.uuid).cmp(&(b.provider_id.as_str(), &b.uuid)));
    out
  }

  /// 记下这个号现在是连不上还是被限制；答成了就清掉。返回有没有变化
  pub(super) fn note_link_locked(locked: &mut InnerState, key: &AccountKey, kind: Option<FailKind>) -> bool {
    let key = base_account_key(key);
    match kind {
      // 说太频繁只是临时的，不挂在号上。能回这句话，说明连得上
      Some(FailKind::Throttled) if locked.link_issues.get(&key).is_some_and(|(old, _)| *old == FailKind::Blocked) => false,
      Some(kind @ (FailKind::Offline | FailKind::Blocked)) => {
        if locked.link_issues.get(&key).is_some_and(|(old, _)| *old == kind) {
          return false;
        }
        locked.link_issues.insert(key, (kind, now_ms()));
        true
      }
      // 登录和额度在账号自己的状态里看得到，这里不重复记
      _ => locked.link_issues.remove(&key).is_some(),
    }
  }

  /// 私聊、群聊每次有结果都来这里记一笔
  pub(super) async fn note_turn_result(
    self: &Arc<Self>,
    app: &AppHandle,
    key: &AccountKey,
    kind: Option<FailKind>,
  ) {
    let snap = {
      let mut locked = self.inner.lock().await;
      Self::note_link_locked(&mut locked, key, kind).then(|| Self::snapshot_from_locked(&locked))
    };
    if let Some(snap) = snap {
      self.emit_snapshot(app, &snap);
    }
    if kind == Some(FailKind::Offline) {
      self.watch_links(app);
    }
  }

  fn probe_url(locked: &InnerState, key: &AccountKey) -> Option<String> {
    if key.provider_id.is_external() {
      let agent = locked.store.external_agents.iter().find(|e| &e.account_key() == key)?;
      return match agent.provider_preset.as_str() {
        "claude_code" => Some("https://api.anthropic.com/".to_string()),
        "grok_build" => Some("https://accounts.x.ai/".to_string()),
        _ if agent.kind == ExternalAgentKind::OpenaiApi => {
          Url::parse(&agent.base_url).ok().and_then(|u| u.join("/").ok()).map(|u| u.to_string())
        }
        _ => None,
      };
    }
    let entry = resolve_provider(&key.provider_id)?.info.entry_url;
    Url::parse(&entry).ok().and_then(|u| u.join("/").ok()).map(|u| u.to_string())
  }

  /// 同一个网址、同一条线路只探一次
  fn probe_targets_locked(locked: &InnerState) -> Vec<(String, Option<Url>, Vec<AccountKey>)> {
    let mut out: Vec<(String, Option<Url>, Vec<AccountKey>)> = Vec::new();
    let accounts = locked
      .store
      .accounts
      .iter()
      .filter(|a| a.auth_state == AuthState::Authenticated)
      .map(|a| AccountKey { provider_id: a.provider_id.clone(), uuid: a.uuid.clone() });
    let agents = locked.store.external_agents.iter().map(|e| e.account_key());
    for key in accounts.chain(agents) {
      let Some(url) = Self::probe_url(locked, &key) else { continue };
      let proxy = Self::find_group_member_account_locked(locked, &key)
        .and_then(|acc| Self::resolve_account_effective_proxy(&locked.store, acc).ok())
        .flatten();
      match out.iter_mut().find(|(u, p, _)| *u == url && *p == proxy) {
        Some((_, _, keys)) => keys.push(key),
        None => out.push((url, proxy, vec![key])),
      }
    }
    out
  }

  /// 有回应就算连得上，回什么都行
  async fn probe(url: &str, proxy: Option<&Url>) -> bool {
    let Ok(client) = crate::protocol_client::build_fresh_protocol_http_client(proxy, 8) else {
      return false;
    };
    match client.get(url).send().await {
      Ok(resp) => !matches!(resp.status().as_u16(), 502..=504),
      Err(_) => false,
    }
  }

  async fn probe_links_once(self: &Arc<Self>, app: &AppHandle) -> bool {
    let targets = Self::probe_targets_locked(&*self.inner.lock().await);
    let results = futures_util::future::join_all(targets.into_iter().map(|(url, proxy, keys)| async move {
      let ok = Self::probe(&url, proxy.as_ref()).await;
      if ok {
        crate::protocol_client::evict_protocol_http_client(proxy.as_ref());
      }
      (keys, ok)
    }))
    .await;
    let (snap, any_down) = {
      let mut locked = self.inner.lock().await;
      let mut changed = false;
      for (keys, ok) in results {
        for key in keys {
          let blocked = locked.link_issues.get(&key).is_some_and(|(kind, _)| *kind == FailKind::Blocked);
          if !blocked {
            changed |= Self::note_link_locked(&mut locked, &key, (!ok).then_some(FailKind::Offline));
          }
        }
      }
      // 删掉的号、探不了的号不能一直占着「连不上」
      let probed: HashSet<AccountKey> = Self::probe_targets_locked(&locked).into_iter().flat_map(|(_, _, k)| k).collect();
      let before = locked.link_issues.len();
      locked.link_issues.retain(|key, (kind, _)| *kind != FailKind::Offline || probed.contains(key));
      changed |= before != locked.link_issues.len();
      let any_down = locked.link_issues.values().any(|(kind, _)| *kind == FailKind::Offline);
      (changed.then(|| Self::snapshot_from_locked(&locked)), any_down)
    };
    if let Some(snap) = snap {
      self.emit_snapshot(app, &snap);
    }
    any_down
  }

  /// 有人连不上时开始盯，全都连上了就停
  pub(super) fn watch_links(self: &Arc<Self>, app: &AppHandle) {
    if self.link_watching.swap(true, Ordering::SeqCst) {
      return;
    }
    let mgr = Arc::clone(self);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      let mut round = 0;
      loop {
        let wait = PROBE_WAITS[round.min(PROBE_WAITS.len() - 1)];
        let _ = tokio::time::timeout(std::time::Duration::from_secs(wait), mgr.link_kick.notified()).await;
        round += 1;
        if !mgr.probe_links_once(&app).await {
          mgr.link_watching.store(false, Ordering::SeqCst);
          // 刚停下的那一下又有人断线，就接着盯
          let down = mgr.inner.lock().await.link_issues.values().any(|(kind, _)| *kind == FailKind::Offline);
          if !down || mgr.link_watching.swap(true, Ordering::SeqCst) {
            return;
          }
          round = 0;
        }
      }
    });
  }

  /// 系统说网络断了或恢复了：马上看一眼，不等下一次
  pub async fn check_links_now(self: &Arc<Self>, app: &AppHandle) {
    if self.link_watching.load(Ordering::SeqCst) {
      self.link_kick.notify_one();
      return;
    }
    if self.probe_links_once(app).await {
      self.watch_links(app);
    }
  }

  fn message_locked<'a>(locked: &'a InnerState, group_id: &str, msg_id: &str) -> Option<&'a GroupChatMessage> {
    locked.store.group_chats.iter().find(|g| g.id == group_id)?.messages.iter().find(|m| m.id == msg_id)
  }

  /// 改这条消息的状态和「在等网络」的标记。用户按过停止就不改，返回 false
  pub(super) async fn set_waiting_link(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    since_ms: Option<u64>,
    status: GroupReplyStatus,
    error: Option<&str>,
  ) -> bool {
    let snap = {
      let mut locked = self.inner.lock().await;
      let Some(message) = locked
        .store
        .group_chats
        .iter_mut()
        .find(|g| g.id == group_id)
        .and_then(|g| g.messages.iter_mut().find(|m| m.id == msg_id))
      else {
        return false;
      };
      if message.status == GroupReplyStatus::Error && message.error.as_deref() == Some("已手动停止接力") {
        return false;
      }
      message.status = status;
      message.error = error.map(str::to_owned);
      if let Some(task) = message.task.as_mut() {
        task.waiting_link_ms = since_ms;
      }
      locked.persist_or_notify(MessageWrites::Only(msg_id));
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    true
  }

  /// 群里的一个人答一次。断网了、对方说太频繁，都在这里等，好了接着答，外面的几种聊法都不用管。
  #[allow(clippy::too_many_arguments)]
  pub(super) async fn run_group_member_turn(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    member_key: &AccountKey,
    msg_id: &str,
    user_msg_id: &str,
    raw_user_content: &str,
    stage_instruction: Option<&str>,
    fallback_stage_instruction: Option<&str>,
    attachment: Option<&GroupAttachment>,
    hop_depth: u8,
  ) -> Option<String> {
    let mut resends = Resends::default();
    loop {
      let reply = Box::pin(self.run_group_member_turn_inner(
        app,
        group_id,
        member_key,
        msg_id,
        user_msg_id,
        raw_user_content,
        stage_instruction,
        fallback_stage_instruction,
        attachment,
        hop_depth,
        true,
      ))
      .await;
      if let Some(reply) = reply {
        self.note_turn_result(app, member_key, None).await;
        return Some(reply);
      }
      match self.after_failed_turn(app, group_id, member_key, msg_id, &mut resends).await {
        AfterFail::GiveUp => return None,
        AfterFail::AskAgain => continue,
        AfterFail::Recovered(reply) => return Some(reply),
      }
    }
  }

  async fn after_failed_turn(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    member_key: &AccountKey,
    msg_id: &str,
    resends: &mut Resends,
  ) -> AfterFail {
    let (kind, submitted, half, task_kind) = {
      let mut locked = self.inner.lock().await;
      let Some(message) = locked
        .store
        .group_chats
        .iter_mut()
        .find(|g| g.id == group_id)
        .and_then(|g| g.messages.iter_mut().find(|m| m.id == msg_id))
      else {
        return AfterFail::GiveUp;
      };
      let kind = match message.status {
        GroupReplyStatus::NeedsAuth => Some(FailKind::Login),
        GroupReplyStatus::Error if message.error.as_deref() == Some("已手动停止接力") => return AfterFail::GiveUp,
        GroupReplyStatus::Error => message.error.as_deref().and_then(classify),
        _ => return AfterFail::GiveUp,
      };
      let half = !message.content.trim().is_empty() || !message.media.is_empty();
      // API、Claude、Grok 没有「问出去了没有」的记录，只有根本没连上才算没问出去
      let unsure = member_key.provider_id.is_external() && !message.error.as_deref().is_some_and(surely_not_sent);
      let Some(task) = message.task.as_mut() else { return AfterFail::GiveUp };
      task.fail_kind = kind;
      let out = (kind, task.submission_unconfirmed || unsure, half, task.kind);
      locked.persist_or_notify(MessageWrites::Only(msg_id));
      out
    };
    // 记不准的错误不动原来的标记
    if kind.is_some() {
      self.note_turn_result(app, member_key, kind).await;
    }
    let busy = kind == Some(FailKind::Throttled);
    if kind != Some(FailKind::Offline) && !busy {
      return AfterFail::GiveUp;
    }
    let can_look_back = member_key.provider_id.is_muse()
      || member_key.provider_id.is_xiaodou()
      || member_key.provider_id.is_dot();
    if (submitted || half) && !can_look_back {
      if busy {
        return AfterFail::GiveUp;
      }
      let text = if half { ERR_HALF } else { ERR_UNKNOWN };
      self.set_waiting_link(app, group_id, msg_id, None, GroupReplyStatus::Error, Some(text)).await;
      return AfterFail::GiveUp;
    }
    let (waits, tried, give_up, window) = if busy {
      (BUSY_WAITS_SECS, &mut resends.busy, ERR_STILL_BUSY, BUSY_WINDOW_MS)
    } else {
      (RESEND_WAITS_SECS, &mut resends.offline, ERR_UNSTABLE, AUTO_FILL_WINDOW_MS)
    };
    let Some(&pause) = waits.get(*tried) else {
      self.set_waiting_link(app, group_id, msg_id, None, GroupReplyStatus::Error, Some(give_up)).await;
      return AfterFail::GiveUp;
    };
    *tried += 1;

    let since = now_ms();
    let window = if task_kind == GroupTaskKind::CommanderWorker { window.min(WORKER_WINDOW_MS) } else { window };
    if busy && member_key.provider_id.is_muse() {
      let proxy = Self::member_proxy_locked(&*self.inner.lock().await, member_key);
      if crate::muse_pace::cooling(proxy.as_ref()).is_zero() {
        // 连上了、说话时才被说太频繁的，也记下来，大家一起缓一缓
        crate::muse_pace::busy(proxy.as_ref(), None);
      }
      let cooling = crate::muse_pace::cooling(proxy.as_ref()).as_secs();
      if cooling * 1000 > window {
        let text = format!("Muse 说太频繁，要等 {} 分钟。到时候再点重试", cooling.div_ceil(60));
        self.set_waiting_link(app, group_id, msg_id, None, GroupReplyStatus::Error, Some(&text)).await;
        return AfterFail::GiveUp;
      }
    }
    if !self.set_waiting_link(app, group_id, msg_id, Some(since), GroupReplyStatus::Queued, None).await {
      return AfterFail::GiveUp;
    }
    if !self.wait_for_link(group_id, msg_id, member_key, since, window, pause, busy).await {
      let text = if busy { ERR_STILL_BUSY } else { ERR_TOO_LONG };
      self.set_waiting_link(app, group_id, msg_id, None, GroupReplyStatus::Error, Some(text)).await;
      return AfterFail::GiveUp;
    }
    if submitted || half {
      match self.look_back(app, group_id, msg_id, since + window).await {
        Recovered::Done(text) => return AfterFail::Recovered(text),
        Recovered::NotArrived => {}
        Recovered::Approval => return AfterFail::GiveUp,
        Recovered::NotYet | Recovered::Unknown => {
          let text = if half { ERR_HALF } else { ERR_UNKNOWN };
          self.set_waiting_link(app, group_id, msg_id, None, GroupReplyStatus::Error, Some(text)).await;
          return AfterFail::GiveUp;
        }
      }
    }
    let ready = {
      let mut locked = self.inner.lock().await;
      Self::reset_for_retry_locked(&mut locked, group_id, msg_id)
    };
    if ready && self.set_waiting_link(app, group_id, msg_id, None, GroupReplyStatus::Queued, None).await {
      AfterFail::AskAgain
    } else {
      AfterFail::GiveUp
    }
  }

  /// 没问出去，或者要换人接手：把上一次留下的东西清掉
  pub(super) fn reset_for_retry_locked(locked: &mut InnerState, group_id: &str, msg_id: &str) -> bool {
    let Some(message) = locked
      .store
      .group_chats
      .iter_mut()
      .find(|g| g.id == group_id)
      .and_then(|g| g.messages.iter_mut().find(|m| m.id == msg_id))
    else {
      return false;
    };
    if message.error.as_deref() == Some("已手动停止接力") {
      return false;
    }
    message.content.clear();
    message.media.clear();
    if let Some(task) = message.task.as_mut() {
      task.submission_unconfirmed = false;
      task.dot_receipt = None;
      task.submitted_prompt = None;
      task.fail_kind = None;
    }
    true
  }

  fn member_proxy_locked(locked: &InnerState, key: &AccountKey) -> Option<Url> {
    Self::find_group_member_account_locked(locked, key)
      .and_then(|acc| Self::resolve_account_effective_proxy(&locked.store, acc).ok())
      .flatten()
  }

  /// 等到这个号连得上，或者对方说的「太频繁」过去了。用户按了停止、消息没了、等太久都返回 false
  #[allow(clippy::too_many_arguments)]
  async fn wait_for_link(
    &self,
    group_id: &str,
    msg_id: &str,
    member_key: &AccountKey,
    since: u64,
    window_ms: u64,
    pause_secs: u64,
    busy: bool,
  ) -> bool {
    let key = base_account_key(member_key);
    loop {
      tokio::time::sleep(std::time::Duration::from_secs(1)).await;
      let waited = now_ms().saturating_sub(since);
      if waited > window_ms {
        return false;
      }
      let locked = self.inner.lock().await;
      if !Self::message_locked(&locked, group_id, msg_id).is_some_and(|m| m.status == GroupReplyStatus::Queued) {
        return false;
      }
      let ready = if busy && key.provider_id.is_muse() {
        // Muse 有自己的节奏，对方说等多久就等多久
        crate::muse_pace::cooling(Self::member_proxy_locked(&locked, &key).as_ref()).is_zero()
      } else {
        waited >= pause_secs * 1000 && (busy || !locked.link_issues.contains_key(&key))
      };
      if ready {
        return true;
      }
    }
  }

  /// 已经问出去的，去原来的对话里把答案拿回来，不再问一遍
  pub(super) async fn look_back(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    until_ms: u64,
  ) -> Recovered {
    let mut last = Recovered::NotYet;
    // 对方可能还在写，隔一会儿看一次，最多看十次
    for turn in 0..10u64 {
      if turn > 0 {
        tokio::time::sleep(std::time::Duration::from_secs((turn * 5).min(30))).await;
      }
      if now_ms() > until_ms {
        break;
      }
      match self.look_back_once(app, group_id, msg_id).await {
        Recovered::NotYet => last = Recovered::NotYet,
        found => return found,
      }
      let locked = self.inner.lock().await;
      if !Self::message_locked(&locked, group_id, msg_id).is_some_and(|m| m.error.as_deref() != Some("已手动停止接力")) {
        return Recovered::Unknown;
      }
    }
    last
  }

  /// 连着两次读到一样的，又不比断线前的短，才算写完了
  pub(super) async fn is_settled_reply(&self, group_id: &str, msg_id: &str, text: &str) -> bool {
    let had = {
      let locked = self.inner.lock().await;
      Self::message_locked(&locked, group_id, msg_id).map_or(0, |m| m.content.trim().chars().count())
    };
    let mut seen = self.look_back_seen.lock().unwrap_or_else(|e| e.into_inner());
    if text.chars().count() >= had && seen.get(msg_id).is_some_and(|last| last == text) {
      seen.remove(msg_id);
      return true;
    }
    seen.insert(msg_id.to_string(), text.to_string());
    false
  }

  // 返回装好箱的，编译器才不会绕着「答题 → 取答案 → 接着答」转圈推类型
  pub(super) fn look_back_once<'a>(
    self: &'a Arc<Self>,
    app: &'a AppHandle,
    group_id: &'a str,
    msg_id: &'a str,
  ) -> futures_util::future::BoxFuture<'a, Recovered> {
    Box::pin(self.look_back_once_inner(app, group_id, msg_id))
  }

  async fn look_back_once_inner(self: &Arc<Self>, app: &AppHandle, group_id: &str, msg_id: &str) -> Recovered {
    match self.sync_group_message_reply_inner(app, group_id.to_string(), msg_id.to_string(), true).await {
      Ok(_) => {
        let locked = self.inner.lock().await;
        match Self::message_locked(&locked, group_id, msg_id) {
          Some(m) if m.status == GroupReplyStatus::Done => Recovered::Done(m.content.clone()),
          Some(m) if m.status == GroupReplyStatus::WaitingApproval => Recovered::Approval,
          _ => Recovered::NotYet,
        }
      }
      Err(err) if err == crate::protocol_client::ERR_PROMPT_NOT_ARRIVED => Recovered::NotArrived,
      Err(err) if err == crate::protocol_client::ERR_PROMPT_UNSURE => Recovered::Unknown,
      Err(_) => Recovered::NotYet,
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[tokio::test]
  async fn marks_come_and_go_and_a_retry_starts_clean() {
    let dir = std::env::temp_dir().join(format!("yizhuo-link-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let mgr = SessionManager::new(dir.clone());
    let key = AccountKey { provider_id: ProviderId::muse(), uuid: "00000000-0000-4000-8000-000000000001".to_string() };
    {
      let mut locked = mgr.inner.lock().await;
      assert!(SessionManager::note_link_locked(&mut locked, &key, Some(FailKind::Offline)));
      assert!(!SessionManager::note_link_locked(&mut locked, &key, Some(FailKind::Offline)), "没变化就不重画");
      assert_eq!(SessionManager::link_issues_locked(&locked).len(), 1);
      assert!(SessionManager::note_link_locked(&mut locked, &key, None), "答成了就清掉");
      assert!(!SessionManager::note_link_locked(&mut locked, &key, Some(FailKind::Login)), "登录过期另外有标记");
      assert!(!SessionManager::note_link_locked(&mut locked, &key, Some(FailKind::Throttled)), "说太频繁不算被限制");
      assert!(SessionManager::link_issues_locked(&locked).is_empty());
      SessionManager::note_link_locked(&mut locked, &key, Some(FailKind::Blocked));
      assert!(!SessionManager::note_link_locked(&mut locked, &key, Some(FailKind::Throttled)));
      assert_eq!(SessionManager::link_issues_locked(&locked).len(), 1, "真被限制的，标记还在");
      SessionManager::note_link_locked(&mut locked, &key, None);

      let group = serde_json::json!({
        "id": "g", "name": "群", "members": [key], "createdAtMs": 1,
        "messages": [{
          "id": "a", "role": "assistant", "sender": key, "status": "queued", "content": "一半",
          "task": { "userMsgId": "u", "prompt": "问题", "submissionUnconfirmed": true, "submittedPrompt": "问题" }
        }]
      });
      locked.store.group_chats.push(serde_json::from_value(group).unwrap());
      assert!(SessionManager::reset_for_retry_locked(&mut locked, "g", "a"));
      let message = locked.store.group_chats[0].messages[0].clone();
      let task = message.task.as_deref().unwrap();
      assert!(message.content.is_empty() && !task.submission_unconfirmed && task.submitted_prompt.is_none());
      locked.store.group_chats[0].messages[0].error = Some("已手动停止接力".to_string());
      assert!(!SessionManager::reset_for_retry_locked(&mut locked, "g", "a"), "停了就不再问");
    }
    let _ = std::fs::remove_dir_all(dir);
  }
}
