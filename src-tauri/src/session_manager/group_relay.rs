use super::*;
use crate::turn_failure::{classify, reply_says_quota_out, FailKind};

/// 一桌：分段接力。
///
/// 一批活（比如 20 段视频）一段一段做。手上的号额度用完了，下一个号从断的那段接着做，
/// 已经交的不重做，正在生成的先等它出来。全都用完就停下来告诉用户。
///
/// 额度有没有用完，看的是平台自己的用量接口（Muse 会给出 DEPLETED 和已用百分比）。
/// 平台在对话里直接说「额度用完」时也认，但各家具体怎么说没有文档，那几句是按常见说法猜的。
const MAX_STEPS: usize = 60;
const MAX_STEP_CHARS: usize = 4_000;
const MAX_BRIEF_CHARS: usize = 6_000;
/// 整份清单给刚接手的号看，太长就截断
const SCRIPT_CHARS: usize = 8_000;
/// 等片子最久等多久
const VIDEO_WAIT_MS: u64 = 14 * 60_000;
const IMAGE_WAIT_MS: u64 = 6 * 60_000;
/// 它明说做不了，就不用干等
const REFUSED_WAIT_MS: u64 = 60_000;
/// 连着几段没做成就停，免得白白耗额度
const MAX_FAILS_IN_A_ROW: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelayAction {
  /// 做完手上这段再停
  Pause,
  Resume,
  /// 换下一个号接着做
  NextMember,
  Redo,
  Skip,
  /// 收起来，不再显示
  Close,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Verdict {
  Made,
  QuotaOut,
  VideoOut,
  NeedsLogin,
  Offline,
  Throttled,
  Blocked,
  Stopped,
  /// 这段没做出来，可以放心重做
  Again,
  Failed(String),
}

struct RelayRunner<'a> {
  runners: &'a std::sync::Mutex<HashSet<String>>,
  group_id: String,
}

impl Drop for RelayRunner<'_> {
  fn drop(&mut self) {
    self.runners.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.group_id);
  }
}

/// 先收断在半路的那段，再做还没开始的
fn next_step(run: &RelayRun) -> Option<usize> {
  let find = |state| run.steps.iter().position(|s| s.state == state);
  find(RelayStepState::Making).or_else(|| find(RelayStepState::Todo))
}

fn has_output(output: RelayOutput, content: &str, media: &[GroupMediaAttachment]) -> bool {
  match output {
    RelayOutput::Video => media.iter().any(|m| m.kind.eq_ignore_ascii_case("video")),
    RelayOutput::Image => media.iter().any(|m| m.kind.eq_ignore_ascii_case("image")),
    RelayOutput::Text => !content.trim().is_empty() || !media.is_empty(),
  }
}

fn output_name(output: RelayOutput) -> &'static str {
  match output {
    RelayOutput::Video => "视频",
    RelayOutput::Image => "图片",
    RelayOutput::Text => "文字",
  }
}

/// 每一段的提示词都以这句收尾，回头去原对话里认它也靠这句
pub(super) fn step_closing_line(run: &RelayRun, step: usize) -> String {
  let how = match run.output {
    RelayOutput::Text => "写完直接发出来，不用先问我。",
    _ => "直接生成，成品发到这个对话里，不用先问我。",
  };
  let id: String = run.id.chars().take(8).collect();
  format!("这次只做第 {} 段，共 {} 段，做完就停，别的段不要做。{how}（接力编号 {id}-{}）", step + 1, run.steps.len(), step + 1)
}

impl SessionManager {
  pub(super) fn build_relay_step_prompt(run: &RelayRun, step: usize, member: &AccountKey) -> Option<String> {
    let cur = run.steps.get(step)?;
    let total = run.steps.len();
    let what = output_name(run.output);
    let first_time = !run
      .steps
      .iter()
      .enumerate()
      .any(|(i, s)| i != step && s.by.as_ref() == Some(member) && s.state == RelayStepState::Done);
    let mut out = format!("我们在接力做一批{what}，一共 {total} 段，一段一段做，画风和人物要前后一致。");
    if !run.brief.trim().is_empty() {
      out.push_str(&format!("\n\n[每一段都要照着的要求]\n{}", run.brief.trim()));
    }
    if !run.media.is_empty() {
      out.push_str("\n\n参考图在附件里，人物和画风照着它来。");
    }
    if first_time {
      let done: Vec<String> = run
        .steps
        .iter()
        .enumerate()
        .filter(|(_, s)| s.state == RelayStepState::Done)
        .map(|(i, s)| format!("第 {} 段（{}）", i + 1, s.by_name))
        .collect();
      if !done.is_empty() {
        out.push_str(&format!("\n\n[前面已经做好的，不用重做]\n{}", done.join("、")));
      }
      if total > 1 {
        let mut script = String::new();
        for (i, s) in run.steps.iter().enumerate() {
          script.push_str(&format!("第 {} 段：{}\n", i + 1, s.text.trim()));
        }
        let cut: String = script.trim_end().chars().take(SCRIPT_CHARS).collect();
        out.push_str(&format!("\n\n[整份清单，给你看前后文]\n{cut}"));
      }
    } else {
      let near = |i: usize| run.steps.get(i).map(|s| format!("第 {} 段：{}", i + 1, s.text.trim()));
      let around: Vec<String> = [step.checked_sub(1).and_then(near), near(step + 1)].into_iter().flatten().collect();
      if !around.is_empty() {
        out.push_str(&format!("\n\n[前后两段，给你看怎么接，不用做]\n{}", around.join("\n")));
      }
    }
    out.push_str(&format!("\n\n[现在做第 {} 段]\n{}", step + 1, cur.text.trim()));
    out.push_str(&format!("\n\n{}", step_closing_line(run, step)));
    Some(out)
  }

  fn relay_mut<'a>(locked: &'a mut InnerState, group_id: &str) -> Option<&'a mut RelayRun> {
    locked.store.group_chats.iter_mut().find(|g| g.id == group_id)?.relay_run.as_deref_mut()
  }

  /// 改接力的进度，存下来，并让界面跟着变
  async fn edit_relay<T>(
    &self,
    app: &AppHandle,
    group_id: &str,
    edit: impl FnOnce(&mut RelayRun) -> T,
  ) -> Option<T> {
    let (out, snap) = {
      let mut locked = self.inner.lock().await;
      let out = edit(Self::relay_mut(&mut locked, group_id)?);
      locked.persist_or_notify(MessageWrites::Unchanged);
      (out, Self::snapshot_from_locked(&locked))
    };
    self.emit_snapshot(app, &snap);
    Some(out)
  }

  #[allow(clippy::too_many_arguments)]
  pub async fn start_group_relay(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    brief: String,
    steps: Vec<String>,
    members: Vec<AccountKey>,
    output: RelayOutput,
    attachments: Option<Vec<crate::protocol_client::DirectUploadAttachment>>,
    content: String,
  ) -> Result<ManagerSnapshot, String> {
    let steps: Vec<String> = steps.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    if steps.is_empty() {
      return Err("还没写要做哪几段".to_string());
    }
    if steps.len() > MAX_STEPS {
      return Err("一次最多 60 段，多的分两批做".to_string());
    }
    if steps.iter().any(|s| s.chars().count() > MAX_STEP_CHARS) || brief.chars().count() > MAX_BRIEF_CHARS {
      return Err("写得太长了，每段最多 4000 字".to_string());
    }
    let atts = attachments.unwrap_or_default();
    if atts.len() > 6 {
      return Err("单次最多附加 6 个文件".to_string());
    }
    let snap = {
      let mut locked = self.inner.lock().await;
      if !locked.conflicts.is_empty() {
        return Err("存在 UUID 归属冲突，请先处理冲突后再发消息".to_string());
      }
      let g_idx = locked
        .store
        .group_chats
        .iter()
        .position(|g| g.id == group_id)
        .ok_or_else(|| "未找到对应的群聊".to_string())?;
      let group = &locked.store.group_chats[g_idx];
      if group.relay_run.as_deref().is_some_and(|r| r.state != RelayState::Done) {
        return Err("这个群还有一批没做完，先做完或收起来".to_string());
      }
      let mut lineup: Vec<AccountKey> = Vec::new();
      for key in members {
        if group.members.contains(&key) && !lineup.contains(&key) {
          lineup.push(key);
        }
      }
      if lineup.is_empty() {
        return Err("选一下谁来做".to_string());
      }
      let media = if atts.is_empty() {
        Vec::new()
      } else {
        Self::cache_user_upload_attachments(&locked.app_data_dir, &atts)?
      };
      // 新开的一批，每个号都重新看一遍还有没有额度
      for key in &lineup {
        locked.quota_out_until_ms.remove(&base_account_key(key));
      }
      let ts = now_ms();
      let user_msg_id = Uuid::new_v4().hyphenated().to_string();
      let message = GroupChatMessage {
        id: user_msg_id.clone(),
        role: "user".to_string(),
        sender: None,
        sender_name: "我".to_string(),
        content: content.trim().chars().take(60_000).collect(),
        created_at_ms: ts,
        status: GroupReplyStatus::Done,
        targets: lineup.clone(),
        error: None,
        stage_label: None,
        hop_depth: 0,
        auto_routed_channel: None,
        media: media.clone(),
        pending_approval: None,
        remote_id: None,
        note_actions: Vec::new(),
        reply_to_id: None,
        task: None,
      };
      let run = RelayRun {
        id: Uuid::new_v4().simple().to_string(),
        user_msg_id,
        brief: brief.trim().to_string(),
        media,
        output,
        members: lineup,
        current: 0,
        steps: steps
          .into_iter()
          .map(|text| RelayStep {
            text,
            state: RelayStepState::Todo,
            msg_id: None,
            by: None,
            by_name: String::new(),
            error: None,
          })
          .collect(),
        state: RelayState::Running,
        pause: None,
        created_at_ms: ts,
      };
      let group = &mut locked.store.group_chats[g_idx];
      let old = group.relay_run.replace(Box::new(run));
      group.messages.push(message);
      if let Err(error) = locked.persist_metadata() {
        let group = &mut locked.store.group_chats[g_idx];
        group.relay_run = old;
        group.messages.pop();
        return Err(error);
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    self.spawn_relay(app, group_id);
    Ok(snap)
  }

  pub async fn control_group_relay(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    action: RelayAction,
    step: Option<usize>,
  ) -> Result<ManagerSnapshot, String> {
    let (snap, go) = {
      let mut locked = self.inner.lock().await;
      let group = locked
        .store
        .group_chats
        .iter_mut()
        .find(|g| g.id == group_id)
        .ok_or_else(|| "未找到对应的群聊".to_string())?;
      let run = group.relay_run.as_deref_mut().ok_or_else(|| "这批活已经收起来了".to_string())?;
      let live = matches!(run.state, RelayState::Running | RelayState::Stopping);
      let mut unblock = None;
      let mut retry: Vec<AccountKey> = Vec::new();
      let go = match action {
        RelayAction::Pause => {
          if live {
            run.state = RelayState::Stopping;
          }
          false
        }
        RelayAction::Resume | RelayAction::NextMember => {
          if action == RelayAction::NextMember && !live {
            run.current = (run.current + 1) % run.members.len().max(1);
          }
          run.state = RelayState::Running;
          run.pause = None;
          unblock = run.members.get(run.current).map(base_account_key);
          if action == RelayAction::Resume {
            retry = run.members.iter().map(base_account_key).collect();
          }
          true
        }
        RelayAction::Redo | RelayAction::Skip => {
          let target = step.and_then(|i| run.steps.get_mut(i)).ok_or_else(|| "没有这一段".to_string())?;
          if target.state != RelayStepState::Failed && target.state != RelayStepState::Skipped {
            return Err("只有没做成的那段才能重做或跳过".to_string());
          }
          let redo = action == RelayAction::Redo;
          target.state = if redo { RelayStepState::Todo } else { RelayStepState::Skipped };
          target.msg_id = None;
          target.error = None;
          if redo {
            run.state = RelayState::Running;
            run.pause = None;
          } else if !live && next_step(run).is_none() {
            run.state = RelayState::Done;
            run.pause = None;
          }
          redo
        }
        RelayAction::Close => {
          if live {
            return Err("还在做，先停下来再收".to_string());
          }
          group.relay_run = None;
          false
        }
      };
      if let Some(key) = unblock {
        locked.link_issues.remove(&key);
        locked.quota_out_until_ms.remove(&key);
        Self::set_video_out_locked(&mut locked, &key, false);
      }
      // 用户点了接着做，多半是额度回来了：之前记的「用完了」不算数，重新看一遍
      for key in &retry {
        locked.quota_out_until_ms.remove(key);
        Self::set_video_out_locked(&mut locked, key, false);
      }
      locked.persist_metadata()?;
      (Self::snapshot_from_locked(&locked), go)
    };
    self.emit_snapshot(app, &snap);
    if go {
      self.spawn_relay(app, group_id);
    }
    Ok(snap)
  }

  fn spawn_relay(self: &Arc<Self>, app: &AppHandle, group_id: String) {
    // 已经有一个在做这批，就让它继续
    if !self.relay_runners.lock().unwrap_or_else(|e| e.into_inner()).insert(group_id.clone()) {
      return;
    }
    let mgr = Arc::clone(self);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      let _runner = RelayRunner { runners: &mgr.relay_runners, group_id: group_id.clone() };
      mgr.run_relay(&app, &group_id).await;
    });
  }

  async fn finish_relay(&self, app: &AppHandle, group_id: &str, pause: Option<RelayPause>) {
    let Some((left, failed, total)) = self
      .edit_relay(app, group_id, |run| {
        run.state = if pause.is_some() { RelayState::Paused } else { RelayState::Done };
        run.pause = pause;
        let count = |state| run.steps.iter().filter(|s| s.state == state).count();
        (
          count(RelayStepState::Todo) + count(RelayStepState::Making),
          count(RelayStepState::Failed),
          run.steps.len(),
        )
      })
      .await
    else {
      return;
    };
    if pause == Some(RelayPause::ByUser) {
      return;
    }
    let group_name = {
      let locked = self.inner.lock().await;
      locked.store.group_chats.iter().find(|g| g.id == group_id).map(|g| g.name.clone()).unwrap_or_default()
    };
    let body = match pause {
      None if failed == 0 => self.notification_text("接力做完了，来看看", "The relay is finished"),
      None => self.notification_text("接力做完了，有几段没做成，来看看", "The relay is finished, but some parts failed"),
      Some(RelayPause::QuotaOut) => self.notification_text(
        "接力停了：选的号额度都用完了",
        "The relay stopped: every chosen account is out of quota",
      ),
      Some(RelayPause::VideoOut) => self.notification_text(
        "接力停了：选的号做视频都到上限了",
        "The relay stopped: every chosen account has reached its video limit",
      ),
      Some(_) => self.notification_text("接力停下来了，要你看一眼", "The relay stopped and needs you"),
    };
    let progress = format!("{}/{total}", total - left - failed);
    self
      .notify_ai_reply(app, "group", format!("{group_name} · {progress}"), body.to_string(), None, None, Some(group_id.to_string()))
      .await;
  }

  async fn run_relay(self: &Arc<Self>, app: &AppHandle, group_id: &str) {
    let mut fails = 0;
    // 这一趟里要重新登录的号，先跳过
    let mut skip: HashSet<AccountKey> = HashSet::new();
    loop {
      let run = {
        let locked = self.inner.lock().await;
        locked.store.group_chats.iter().find(|g| g.id == group_id).and_then(|g| g.relay_run.clone())
      };
      let Some(run) = run else { return };
      match run.state {
        RelayState::Running => {}
        RelayState::Stopping => return self.finish_relay(app, group_id, Some(RelayPause::ByUser)).await,
        _ => return,
      }
      let Some(idx) = next_step(&run) else {
        return self.finish_relay(app, group_id, None).await;
      };
      let step = &run.steps[idx];
      let unfinished = step.msg_id.clone().zip(step.by.clone()).filter(|_| step.state == RelayStepState::Making);
      let (key, msg_id, verdict) = if let Some((msg_id, key)) = unfinished {
        // 上次交出去、还没收到的：先去要，别急着重做
        let verdict = self.collect_step(app, group_id, &run, idx, &key, &msg_id).await;
        (key, msg_id, verdict)
      } else {
        let (at, key) = match self.next_relay_member(app, group_id, &run, &skip).await {
          Ok(found) => found,
          Err(pause) => return self.finish_relay(app, group_id, Some(pause)).await,
        };
        let Some(msg_id) = self.open_relay_step(app, group_id, idx, at, &key).await else { return };
        let _ = self
          .run_group_member_turn(app, group_id, &key, &msg_id, &run.user_msg_id, &step.text, None, None, None, 0)
          .await;
        let verdict = self.judge_step(app, group_id, &run, idx, &key, &msg_id).await;
        (key, msg_id, verdict)
      };

      let mut pause = None;
      let (state, error) = match &verdict {
        Verdict::Made => {
          fails = 0;
          if run.output == RelayOutput::Video {
            self.note_video_out(app, &key, false).await;
          }
          (RelayStepState::Done, None)
        }
        Verdict::QuotaOut => {
          self.mark_quota_out(&key).await;
          (RelayStepState::Todo, None)
        }
        // 已经记在这个号上了，下一轮自然轮到别人
        Verdict::VideoOut => {
          self.cancel_group_muse_watcher(&key.uuid, group_id);
          (RelayStepState::Todo, None)
        }
        Verdict::NeedsLogin => {
          skip.insert(key.clone());
          (RelayStepState::Todo, None)
        }
        // 说太频繁的已经等过几次了：停在这一段，不换号
        Verdict::Offline | Verdict::Throttled => {
          pause = Some(if verdict == Verdict::Offline { RelayPause::Offline } else { RelayPause::Throttled });
          // 问出去过的，回来先把成品要回来；根本没问出去的，直接重新做
          let sent = self.step_message(group_id, &msg_id).await.is_some_and(|m| {
            !m.content.trim().is_empty() || !m.media.is_empty() || m.task.is_some_and(|t| t.submission_unconfirmed)
          });
          (if sent { RelayStepState::Making } else { RelayStepState::Todo }, None)
        }
        Verdict::Blocked => {
          pause = Some(RelayPause::Blocked);
          (RelayStepState::Todo, None)
        }
        Verdict::Stopped => {
          pause = Some(RelayPause::ByUser);
          (RelayStepState::Todo, None)
        }
        Verdict::Again => (RelayStepState::Todo, None),
        Verdict::Failed(why) => {
          fails += 1;
          if fails >= MAX_FAILS_IN_A_ROW {
            pause = Some(RelayPause::KeepsFailing);
          }
          (RelayStepState::Failed, Some(why.clone()))
        }
      };
      let run_id = run.id.clone();
      self
        .edit_relay(app, group_id, |run| {
          if run.id != run_id {
            return;
          }
          let step = &mut run.steps[idx];
          step.state = state;
          step.error = error;
          if state == RelayStepState::Todo {
            step.msg_id = None;
            step.by = None;
            step.by_name.clear();
          }
        })
        .await;
      if verdict == Verdict::Made {
        self.name_step_files(app, group_id, &msg_id, idx).await;
      }
      if pause.is_some() {
        return self.finish_relay(app, group_id, pause).await;
      }
    }
  }

  /// 从手上的号开始，按顺序找第一个还能做的
  async fn next_relay_member(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    run: &RelayRun,
    skip: &HashSet<AccountKey>,
  ) -> Result<(usize, AccountKey), RelayPause> {
    let mut quota_out = false;
    let mut video_out = false;
    for offset in 0..run.members.len() {
      let at = (run.current + offset) % run.members.len();
      let key = &run.members[at];
      let base = base_account_key(key);
      let (usable, blocked, no_video) = {
        let locked = self.inner.lock().await;
        let usable = locked
          .store
          .group_chats
          .iter()
          .position(|g| g.id == group_id)
          .is_some_and(|g| Self::collect_group_eligible_members_locked(&locked, g).iter().any(|(k, _)| k == key));
        let blocked = locked.link_issues.get(&base).is_some_and(|(kind, _)| *kind == FailKind::Blocked);
        (usable, blocked, run.output == RelayOutput::Video && Self::video_out_locked(&locked, key))
      };
      if blocked {
        // 手上的号被平台限制：停下来让用户决定，不自动换号绕过去
        if offset == 0 {
          return Err(RelayPause::Blocked);
        }
        continue;
      }
      if !usable || skip.contains(key) {
        continue;
      }
      if no_video {
        video_out = true;
        continue;
      }
      if self.check_quota_out(app, key).await {
        quota_out = true;
        continue;
      }
      return Ok((at, key.clone()));
    }
    Err(match (video_out, quota_out) {
      (true, _) => RelayPause::VideoOut,
      (_, true) => RelayPause::QuotaOut,
      _ => RelayPause::NobodyLeft,
    })
  }

  /// 把这一段交给某个号：群里多一条它的消息
  async fn open_relay_step(
    &self,
    app: &AppHandle,
    group_id: &str,
    idx: usize,
    at: usize,
    key: &AccountKey,
  ) -> Option<String> {
    let snap_and_id = {
      let mut locked = self.inner.lock().await;
      let alias = Self::resolve_member_alias_locked(&locked, key).unwrap_or_default();
      let group = locked.store.group_chats.iter_mut().find(|g| g.id == group_id)?;
      let run = group.relay_run.as_deref_mut()?;
      let msg_id = Uuid::new_v4().hyphenated().to_string();
      let total = run.steps.len();
      let step = run.steps.get_mut(idx)?;
      step.state = RelayStepState::Making;
      step.msg_id = Some(msg_id.clone());
      step.by = Some(key.clone());
      step.by_name = alias.clone();
      step.error = None;
      let text = step.text.clone();
      run.current = at;
      let mut task = GroupReplyTask::new(&run.user_msg_id, &text, GroupTaskKind::Reply);
      task.relay_step = Some(idx);
      group.messages.push(GroupChatMessage {
        id: msg_id.clone(),
        role: "assistant".to_string(),
        sender: Some(key.clone()),
        sender_name: alias,
        content: String::new(),
        created_at_ms: now_ms(),
        status: GroupReplyStatus::Queued,
        targets: Vec::new(),
        error: None,
        stage_label: Some(format!("第 {}/{total} 段", idx + 1)),
        hop_depth: 0,
        auto_routed_channel: None,
        media: Vec::new(),
        pending_approval: None,
        remote_id: None,
        note_actions: Vec::new(),
        reply_to_id: None,
        task: Some(Box::new(task)),
      });
      locked.persist_or_notify(MessageWrites::Unchanged);
      (Self::snapshot_from_locked(&locked), msg_id)
    };
    self.emit_snapshot(app, &snap_and_id.0);
    Some(snap_and_id.1)
  }

  async fn step_message(&self, group_id: &str, msg_id: &str) -> Option<GroupChatMessage> {
    let locked = self.inner.lock().await;
    let group = locked.store.group_chats.iter().find(|g| g.id == group_id)?;
    group.messages.iter().find(|m| m.id == msg_id).cloned()
  }

  /// 这一段到底做成了没有
  async fn judge_step(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    run: &RelayRun,
    idx: usize,
    key: &AccountKey,
    msg_id: &str,
  ) -> Verdict {
    let wait_ms = if run.output == RelayOutput::Video { VIDEO_WAIT_MS } else { IMAGE_WAIT_MS };
    let mut answered_at: Option<u64> = None;
    let mut looked_at = now_ms();
    loop {
      let Some(message) = self.step_message(group_id, msg_id).await else { return Verdict::Stopped };
      match message.status {
        // 在等审批，或者批完接着做：等它，不算时间
        GroupReplyStatus::WaitingApproval
        | GroupReplyStatus::Queued
        | GroupReplyStatus::Sending
        | GroupReplyStatus::Streaming => answered_at = None,
        GroupReplyStatus::NeedsAuth => return Verdict::NeedsLogin,
        GroupReplyStatus::Error => {
          let error = message.error.unwrap_or_default();
          if error == "已手动停止接力" {
            return Verdict::Stopped;
          }
          match self.failed_for_quota(app, group_id, key, msg_id).await {
            Some(FailKind::VideoQuota) if run.output == RelayOutput::Video => return Verdict::VideoOut,
            Some(FailKind::Quota) => return Verdict::QuotaOut,
            _ => {}
          }
          return match classify(&error) {
            Some(FailKind::Offline) => Verdict::Offline,
            Some(FailKind::Throttled) => Verdict::Throttled,
            Some(FailKind::Blocked) => Verdict::Blocked,
            _ if [link_health::ERR_TOO_LONG, link_health::ERR_UNSTABLE].contains(&error.as_str()) => Verdict::Offline,
            _ => Verdict::Failed(error),
          };
        }
        GroupReplyStatus::Done => {
          if has_output(run.output, &message.content, &message.media)
            && !(run.output == RelayOutput::Text && reply_says_quota_out(&message.content))
          {
            return Verdict::Made;
          }
          match self.failed_for_quota(app, group_id, key, msg_id).await {
            Some(FailKind::VideoQuota) if run.output == RelayOutput::Video => return Verdict::VideoOut,
            Some(FailKind::Quota) => return Verdict::QuotaOut,
            _ => {}
          }
          if run.output == RelayOutput::Text {
            return Verdict::Failed("没写出内容".to_string());
          }
          let since = *answered_at.get_or_insert_with(now_ms);
          let waited = now_ms().saturating_sub(since);
          let refused = crate::protocol_muse::muse_text_looks_like_refusal_or_error(&message.content)
            && !crate::protocol_muse::muse_text_promises_async_media(&message.content);
          let late = waited > if refused { REFUSED_WAIT_MS } else { wait_ms };
          // 盯着的那条线可能断了，隔一会儿自己去原对话里看一眼
          if late || now_ms().saturating_sub(looked_at) > 90_000 {
            looked_at = now_ms();
            self.look_back_once(app, group_id, msg_id).await;
            if late {
              let made = self
                .step_message(group_id, msg_id)
                .await
                .is_some_and(|m| has_output(run.output, &m.content, &m.media));
              if made {
                return Verdict::Made;
              }
              if self.check_quota_out(app, key).await {
                return Verdict::QuotaOut;
              }
              let said: String = message.content.trim().chars().take(120).collect();
              return Verdict::Failed(if refused && !said.is_empty() {
                said
              } else {
                format!("等了很久没等到第 {} 段的成品", idx + 1)
              });
            }
          }
        }
      }
      tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
  }

  /// 软件关过或断过线，这一段早就交出去了：去原对话里把成品要回来
  async fn collect_step(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    run: &RelayRun,
    idx: usize,
    key: &AccountKey,
    msg_id: &str,
  ) -> Verdict {
    let Some(message) = self.step_message(group_id, msg_id).await else { return Verdict::Again };
    if message.status == GroupReplyStatus::WaitingApproval {
      return self.judge_step(app, group_id, run, idx, key, msg_id).await;
    }
    if message.status == GroupReplyStatus::Done && has_output(run.output, &message.content, &message.media) {
      return Verdict::Made;
    }
    if message.error.as_deref() == Some("已手动停止接力") || !(key.provider_id.is_muse() || key.provider_id.is_xiaodou()) {
      return Verdict::Again;
    }
    let started = now_ms();
    loop {
      let stopping = {
        let mut locked = self.inner.lock().await;
        Self::relay_mut(&mut locked, group_id).is_none_or(|r| r.state != RelayState::Running)
      };
      if stopping {
        return Verdict::Offline;
      }
      match self.look_back_once(app, group_id, msg_id).await {
        link_health::Recovered::NotArrived => return Verdict::Again,
        link_health::Recovered::Approval => return self.judge_step(app, group_id, run, idx, key, msg_id).await,
        link_health::Recovered::Unknown => return Verdict::Failed(link_health::ERR_UNKNOWN.to_string()),
        link_health::Recovered::Done(text) => {
          let made = self
            .step_message(group_id, msg_id)
            .await
            .is_some_and(|m| has_output(run.output, &text, &m.media));
          if made {
            return Verdict::Made;
          }
        }
        link_health::Recovered::NotYet => {}
      }
      if now_ms().saturating_sub(started) > if run.output == RelayOutput::Video { VIDEO_WAIT_MS } else { IMAGE_WAIT_MS } {
        return Verdict::Failed(format!("等了很久没等到第 {} 段的成品", idx + 1));
      }
      tokio::time::sleep(std::time::Duration::from_secs(15)).await;
    }
  }

  /// 成品按段编号，存到电脑上就是排好的
  async fn name_step_files(&self, app: &AppHandle, group_id: &str, msg_id: &str, idx: usize) {
    let snap = {
      let mut locked = self.inner.lock().await;
      let Some(message) = locked
        .store
        .group_chats
        .iter_mut()
        .find(|g| g.id == group_id)
        .and_then(|g| g.messages.iter_mut().find(|m| m.id == msg_id))
      else {
        return;
      };
      if message.media.is_empty() {
        return;
      }
      let many = message.media.len() > 1;
      for (i, item) in message.media.iter_mut().enumerate() {
        item.name = Some(step_file_name(idx, many.then_some(i), item));
      }
      locked.persist_or_notify(MessageWrites::Only(msg_id));
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
  }
}

fn step_file_name(idx: usize, part: Option<usize>, item: &GroupMediaAttachment) -> String {
  let ext = [item.name.as_deref(), item.local_path.as_deref()]
    .into_iter()
    .flatten()
    .filter_map(|n| n.rsplit_once('.').map(|(_, ext)| ext))
    .find(|ext| (1..=5).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric()))
    .unwrap_or(match item.kind.as_str() {
      "video" => "mp4",
      "image" => "png",
      _ => "bin",
    });
  match part {
    Some(i) => format!("第{:02}段-{}.{ext}", idx + 1, i + 1),
    None => format!("第{:02}段.{ext}", idx + 1),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  pub(super) fn key(id: &str) -> AccountKey {
    AccountKey { provider_id: ProviderId::muse(), uuid: id.to_string() }
  }

  fn run(states: &[(RelayStepState, Option<&str>)]) -> RelayRun {
    RelayRun {
      id: "0123456789abcdef".to_string(),
      user_msg_id: "u".to_string(),
      brief: "主角是短头发的保洁阿姨".to_string(),
      media: vec![media("image", "人物.png")],
      output: RelayOutput::Video,
      members: vec![key("a"), key("b")],
      current: 0,
      steps: states
        .iter()
        .enumerate()
        .map(|(i, (state, by))| RelayStep {
          text: format!("镜头{}", i + 1),
          state: *state,
          msg_id: by.map(|_| format!("m{i}")),
          by: by.map(key),
          by_name: by.unwrap_or_default().to_string(),
          error: None,
        })
        .collect(),
      state: RelayState::Running,
      pause: None,
      created_at_ms: 0,
    }
  }

  fn media(kind: &str, name: &str) -> GroupMediaAttachment {
    GroupMediaAttachment {
      kind: kind.to_string(),
      url: String::new(),
      mime_type: None,
      name: Some(name.to_string()),
      local_path: None,
      text_preview: None,
      size_bytes: None,
      sync_blob_sha256: None,
    }
  }

  #[test]
  fn picks_up_where_it_broke_off() {
    use RelayStepState::*;
    // 断在半路的先收，已经交的、没做成的都不碰
    assert_eq!(next_step(&run(&[(Done, Some("a")), (Todo, None), (Making, Some("a"))])), Some(2));
    assert_eq!(next_step(&run(&[(Done, Some("a")), (Failed, Some("a")), (Todo, None)])), Some(2));
    assert_eq!(next_step(&run(&[(Done, Some("a")), (Skipped, None)])), None);
  }

  #[test]
  fn the_next_account_gets_the_script_and_the_progress() {
    use RelayStepState::*;
    let run = run(&[(Done, Some("a")), (Done, Some("a")), (Making, Some("b")), (Todo, None)]);
    let new_hand = SessionManager::build_relay_step_prompt(&run, 2, &key("b")).unwrap();
    assert!(new_hand.contains("第 1 段（a）、第 2 段（a）"), "{new_hand}");
    assert!(new_hand.contains("第 4 段：镜头4"), "整份清单都给它");
    assert!(new_hand.contains("短头发的保洁阿姨") && new_hand.contains("参考图在附件里"));
    assert!(new_hand.contains("[现在做第 3 段]\n镜头3"));
    let same_hand = SessionManager::build_relay_step_prompt(&run, 2, &key("a")).unwrap();
    assert!(!same_hand.contains("整份清单") && same_hand.contains("第 2 段：镜头2"), "做过的号只看前后两段");
    // 回头认的时候，每一段都认得出来，不会认错
    use crate::protocol_client::{match_sent_prompt, PromptMatch};
    let third = step_closing_line(&run, 2);
    assert_eq!(match_sent_prompt(&third, &new_hand), PromptMatch::Same);
    let second = SessionManager::build_relay_step_prompt(&run, 1, &key("a")).unwrap();
    assert_eq!(match_sent_prompt(&third, &second), PromptMatch::Other);
  }

  #[test]
  fn a_promise_is_not_a_clip() {
    let clip = [media("video", "x.mp4")];
    let still = [media("image", "x.png")];
    assert!(has_output(RelayOutput::Video, "", &clip));
    assert!(!has_output(RelayOutput::Video, "正在生成，好了发给你", &still));
    assert!(!has_output(RelayOutput::Text, "  ", &[]));
    assert_eq!(step_file_name(6, None, &clip[0]), "第07段.mp4");
    assert_eq!(step_file_name(0, Some(1), &still[0]), "第01段-2.png");
  }
}
