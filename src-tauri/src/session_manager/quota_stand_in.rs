use super::*;
use crate::turn_failure::{classify, reply_says_quota_out, FailKind};

/// 一桌：群里某个号额度用完，换群里同类、还有额度、这一轮没在答的号接着答。
///
/// 只从这个群里挑，不会把没拉进群的号扯进来；一个人答不了才换一个人答，回答的总数不变。
/// 被平台限制的号不在这里换：那是平台的决定，只标出来。
const QUOTA_OUT_MS: u64 = 30 * 60_000;
const HANDOVER_CHARS: usize = 6_000;

impl SessionManager {
  pub(super) fn quota_out_locked(locked: &InnerState, key: &AccountKey) -> bool {
    let base = base_account_key(key);
    let said_so = locked.quota_out_until_ms.get(&base).is_some_and(|&until| until > now_ms());
    said_so || Self::find_group_member_account_locked(locked, key).is_some_and(|acc| evaluate_account_quota(acc).depleted)
  }

  /// 查一次最新用量再下结论，查用量不耗额度。查不到就按手上的算
  pub(super) async fn check_quota_out(self: &Arc<Self>, app: &AppHandle, key: &AccountKey) -> bool {
    if key.provider_id.is_external() {
      return self.inner.lock().await.quota_out_until_ms.get(key).is_some_and(|&until| until > now_ms());
    }
    let _ = tokio::time::timeout(
      std::time::Duration::from_secs(15),
      self.refresh_account_quota_only_inner(app, base_account_key(key), true, true),
    )
    .await;
    Self::quota_out_locked(&*self.inner.lock().await, key)
  }

  pub(super) async fn mark_quota_out(&self, key: &AccountKey) {
    self.inner.lock().await.quota_out_until_ms.insert(base_account_key(key), now_ms() + QUOTA_OUT_MS);
  }

  /// 能接手的号，剩得最多的排前面
  pub(super) fn pick_stand_in_locked(
    locked: &InnerState,
    group_id: &str,
    key: &AccountKey,
    msg_id: &str,
    user_msg_id: &str,
  ) -> Option<(AccountKey, String)> {
    if key.provider_id.is_external() {
      return None;
    }
    let g_idx = locked.store.group_chats.iter().position(|g| g.id == group_id)?;
    let messages = &locked.store.group_chats[g_idx].messages;
    // 这一轮已经在答的，再答一遍没有意义
    let answering: HashSet<AccountKey> = messages
      .iter()
      .filter(|m| {
        m.id != msg_id && m.role == "assistant" && m.task.as_deref().is_some_and(|t| t.user_msg_id == user_msg_id)
      })
      .filter_map(|m| m.sender.as_ref().map(base_account_key))
      .collect();
    let mut usable: Vec<(bool, u8, u8, AccountKey, String)> = Self::collect_group_eligible_members_locked(locked, g_idx)
      .into_iter()
      .filter(|(k, _)| {
        let base = base_account_key(k);
        k.provider_id == key.provider_id
          && base != base_account_key(key)
          && !answering.contains(&base)
          && !locked.link_issues.contains_key(&base)
          && !Self::quota_out_locked(locked, k)
      })
      .filter_map(|(k, alias)| {
        let acc = Self::find_group_member_account_locked(locked, &k)?;
        if acc.auth_state != AuthState::Authenticated {
          return None;
        }
        let quota = evaluate_account_quota(acc);
        let busy = messages.iter().any(|m| {
          m.sender.as_ref() == Some(&k)
            && matches!(m.status, GroupReplyStatus::Queued | GroupReplyStatus::Sending | GroupReplyStatus::Streaming)
        });
        Some((busy, quota.tier, quota.effective_used_pct, k, alias))
      })
      .collect();
    usable.sort_by_key(|(busy, tier, used, _, _)| (*busy, *tier, *used));
    usable.into_iter().next().map(|(_, _, _, k, alias)| (k, alias))
  }

  /// 把这条交给另一个号。前一个号已经写了一半的，单独留成一条，不丢。
  pub(super) fn hand_over_locked(
    locked: &mut InnerState,
    group_id: &str,
    msg_id: &str,
    user_msg_id: &str,
    to: (&AccountKey, &str),
  ) -> bool {
    let Some(group) = locked.store.group_chats.iter_mut().find(|g| g.id == group_id) else { return false };
    let Some(at) = group.messages.iter().position(|m| m.id == msg_id) else { return false };
    if group.messages[at].error.as_deref() == Some("已手动停止接力") {
      return false;
    }
    let old = group.messages[at].clone();
    let has_half = !old.content.trim().is_empty() && !reply_says_quota_out(&old.content) || !old.media.is_empty();
    let from_name = old.sender_name.clone();
    let mut handover = None;
    if has_half {
      let mut note = format!(
        "（接手说明）这件事前面是「{from_name}」在做，做到一半额度用完了，现在由你接着做。\n\
         从断的地方往后做，不要从头再来，前面已经做好的不用重做，也不用重复一遍。"
      );
      let done: String = old.content.trim().chars().take(HANDOVER_CHARS).collect();
      if !done.is_empty() {
        note.push_str(&format!("\n\n[它已经写到这里]\n{done}"));
      }
      let files: Vec<&str> = old.media.iter().filter_map(|m| m.name.as_deref()).collect();
      if !old.media.is_empty() {
        note.push_str(&format!("\n\n[它已经交了 {} 个文件] {}", old.media.len(), files.join("、")));
      }
      handover = Some(note);
    }
    let message = &mut group.messages[at];
    message.sender = Some(to.0.clone());
    message.sender_name = to.1.to_string();
    message.status = GroupReplyStatus::Queued;
    message.error = None;
    message.remote_id = None;
    message.pending_approval = None;
    message.content.clear();
    message.media.clear();
    if let Some(task) = message.task.as_mut() {
      task.submission_unconfirmed = false;
      task.dot_receipt = None;
      task.submitted_prompt = None;
      task.fail_kind = None;
      task.waiting_link_ms = None;
      task.stand_in_for = Some(from_name);
      task.handover = handover.or(task.handover.take());
    }
    if has_half {
      let kept = GroupChatMessage {
        id: Uuid::new_v4().hyphenated().to_string(),
        status: GroupReplyStatus::Done,
        error: None,
        pending_approval: None,
        task: None,
        ..old.clone()
      };
      group.messages.insert(at, kept);
    }
    if let Some(slot) = group
      .messages
      .iter_mut()
      .find(|m| m.id == user_msg_id && m.role == "user")
      .and_then(|m| m.targets.iter_mut().find(|t| Some(&**t) == old.sender.as_ref()))
    {
      *slot = to.0.clone();
    }
    true
  }

  async fn try_hand_over(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    from: &AccountKey,
    msg_id: &str,
    user_msg_id: &str,
  ) -> Option<AccountKey> {
    // 先看准了接手的号真有额度，别把活交给另一个也用完的
    for _ in 0..MAX_GROUP_MEMBERS {
      let (next, alias) = {
        let locked = self.inner.lock().await;
        if !locked.store.settings.quota_stand_in {
          return None;
        }
        Self::pick_stand_in_locked(&locked, group_id, from, msg_id, user_msg_id)?
      };
      if self.check_quota_out(app, &next).await {
        // 用量接口说用完了，pick 下次就不会再挑它
        continue;
      }
      let snap = {
        let mut locked = self.inner.lock().await;
        if !Self::hand_over_locked(&mut locked, group_id, msg_id, user_msg_id, (&next, &alias)) {
          return None;
        }
        locked.persist_or_notify(MessageWrites::All);
        Self::snapshot_from_locked(&locked)
      };
      self.emit_snapshot(app, &snap);
      return Some(next);
    }
    None
  }

  /// 这一次没答成（或只回了一句「额度用完了」），是不是因为额度
  pub(super) async fn failed_for_quota(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    key: &AccountKey,
    msg_id: &str,
  ) -> bool {
    let (status, error, content, no_media, unconfirmed) = {
      let locked = self.inner.lock().await;
      let Some(m) = locked
        .store
        .group_chats
        .iter()
        .find(|g| g.id == group_id)
        .and_then(|g| g.messages.iter().find(|m| m.id == msg_id))
      else {
        return false;
      };
      (
        m.status,
        m.error.clone().unwrap_or_default(),
        m.content.clone(),
        m.media.is_empty(),
        m.task.as_deref().is_some_and(|t| t.submission_unconfirmed),
      )
    };
    let says_so = match status {
      GroupReplyStatus::Error if error == "已手动停止接力" => return false,
      GroupReplyStatus::Error => match classify(&error) {
        Some(FailKind::Quota) => true,
        Some(_) => return false,
        None => false,
      },
      GroupReplyStatus::Done if no_media && reply_says_quota_out(&content) => true,
      _ => return false,
    };
    let out = self.check_quota_out(app, key).await;
    if says_so && !out {
      self.mark_quota_out(key).await;
    }
    // 没明说、又可能已经问出去的，不能只凭用量就让别人再答一遍
    let quota = says_so || (out && !unconfirmed);
    if quota {
      let mut locked = self.inner.lock().await;
      if let Some(task) = locked
        .store
        .group_chats
        .iter_mut()
        .find(|g| g.id == group_id)
        .and_then(|g| g.messages.iter_mut().find(|m| m.id == msg_id))
        .and_then(|m| m.task.as_mut())
      {
        task.fail_kind = Some(FailKind::Quota);
      }
      locked.persist_or_notify(MessageWrites::Only(msg_id));
    }
    quota
  }

  /// 群里的一个人答一次；额度用完了就换同类的号接着答。返回真正答的人
  #[allow(clippy::too_many_arguments)]
  pub(super) async fn run_group_member_turn_or_stand_in(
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
  ) -> Result<(AccountKey, String), AccountKey> {
    let mut key = member_key.clone();
    // 已经知道用完了的，不白发一次
    let known_out = {
      let locked = self.inner.lock().await;
      locked.store.settings.quota_stand_in && !key.provider_id.is_external() && Self::quota_out_locked(&locked, &key)
    };
    if known_out && self.check_quota_out(app, &key).await {
      if let Some(next) = self.try_hand_over(app, group_id, &key, msg_id, user_msg_id).await {
        key = next;
      }
    }
    for _ in 0..MAX_GROUP_MEMBERS {
      let reply = Box::pin(self.run_group_member_turn(
        app,
        group_id,
        &key,
        msg_id,
        user_msg_id,
        raw_user_content,
        stage_instruction,
        fallback_stage_instruction,
        attachment,
        hop_depth,
      ))
      .await;
      if let Some(text) = &reply {
        if !reply_says_quota_out(text) {
          return Ok((key, reply.unwrap_or_default()));
        }
      }
      if !self.failed_for_quota(app, group_id, &key, msg_id).await {
        return reply.map(|text| (key.clone(), text)).ok_or(key);
      }
      match self.try_hand_over(app, group_id, &key, msg_id, user_msg_id).await {
        Some(next) => key = next,
        None => return reply.map(|text| (key.clone(), text)).ok_or(key),
      }
    }
    Err(key)
  }

  pub async fn set_quota_stand_in(&self, app: &AppHandle, enabled: bool) -> Result<ManagerSnapshot, String> {
    let snap = {
      let mut locked = self.inner.lock().await;
      if locked.store.settings.quota_stand_in != enabled {
        locked.store.settings.quota_stand_in = enabled;
        locked.persist_metadata()?;
        self.mark_store_dirty();
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }
}
