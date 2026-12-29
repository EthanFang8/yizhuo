use super::*;
use crate::turn_failure::{asks_for_video, classify, reply_says_quota_out, says_video_limit, talks_about_limits, FailKind};

/// 一桌：群里某个号额度用完，换群里同类、还有额度、这一轮没在答的号接着答。
///
/// 只从这个群里挑，不会把没拉进群的号扯进来；一个人答不了才换一个人答，回答的总数不变。
/// 被平台限制的号不在这里换：那是平台的决定，只标出来。
const QUOTA_OUT_MS: u64 = 30 * 60_000;
const HANDOVER_CHARS: usize = 6_000;
/// 做视频的上限是按周算的，平台没说哪天恢复：一天再试一次，被退回来不耗额度
const VIDEO_OUT_MS: u64 = 24 * 3_600_000;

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

  /// 这个号做视频到上限了没有。用量接口看不出这个，只认它自己说过的
  pub(super) fn video_out_locked(locked: &InnerState, key: &AccountKey) -> bool {
    let base = base_account_key(key);
    locked.store.settings.video_out.iter().any(|v| v.account == base && v.until_ms > now_ms())
  }

  /// 记下（或清掉）做视频到上限，跟设置一起存，重开软件也记得
  pub(super) fn set_video_out_locked(locked: &mut InnerState, key: &AccountKey, out: bool) {
    let (base, now) = (base_account_key(key), now_ms());
    let list = &mut locked.store.settings.video_out;
    list.retain(|v| v.account != base && v.until_ms > now);
    if out {
      list.push(crate::storage::VideoOut { account: base, until_ms: now + VIDEO_OUT_MS });
    }
  }

  pub(super) async fn note_video_out(&self, app: &AppHandle, key: &AccountKey, out: bool) {
    let snap = {
      let mut locked = self.inner.lock().await;
      if !out && !locked.store.settings.video_out.iter().any(|v| v.account == base_account_key(key)) {
        return;
      }
      Self::set_video_out_locked(&mut locked, key, out);
      locked.persist_or_notify(MessageWrites::Unchanged);
      self.mark_store_dirty();
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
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
    let for_video = messages.iter().find(|m| m.id == msg_id).and_then(|m| m.task.as_deref()).is_some_and(|t| {
      t.fail_kind == Some(FailKind::VideoQuota) || asks_for_video(&t.prompt)
    });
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
          && !(for_video && Self::video_out_locked(locked, k))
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
    let only_says_out = reply_says_quota_out(&old.content) || says_video_limit(&old.content);
    let has_half = !old.content.trim().is_empty() && !only_says_out || !old.media.is_empty();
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
      task.retry_at_ms = None;
      task.busy_since_ms = None;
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
      // 前一个号还在后台等的东西不要了，免得写到接手的人头上
      self.cancel_group_muse_watcher(&from.uuid, group_id);
      self.emit_snapshot(app, &snap);
      return Some(next);
    }
    None
  }

  /// 这一次没答成（或只回了一句「额度用完了」），是不是因为额度，是哪一种
  pub(super) async fn failed_for_quota(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    key: &AccountKey,
    msg_id: &str,
  ) -> Option<FailKind> {
    let (status, error, content, no_media, unconfirmed, in_relay, prompt) = {
      let locked = self.inner.lock().await;
      let Some(m) = locked
        .store
        .group_chats
        .iter()
        .find(|g| g.id == group_id)
        .and_then(|g| g.messages.iter().find(|m| m.id == msg_id))
      else {
        return None;
      };
      (
        m.status,
        m.error.clone().unwrap_or_default(),
        m.content.clone(),
        m.media.is_empty(),
        m.task.as_deref().is_some_and(|t| t.submission_unconfirmed),
        m.task.as_deref().is_some_and(|t| t.relay_step.is_some()),
        m.task.as_deref().map(|t| t.prompt.clone()).unwrap_or_default(),
      )
    };
    // 做视频到上限另外记：这个号照样能聊天、做图，用量接口说「还有额度」也不能推翻它
    let video = match status {
      GroupReplyStatus::Error => classify(&error) == Some(FailKind::VideoQuota),
      GroupReplyStatus::Done => no_media && says_video_limit(&content) && (in_relay || !talks_about_limits(&prompt)),
      _ => false,
    };
    if video {
      self.note_video_out(app, key, true).await;
      self.set_fail_kind(group_id, msg_id, FailKind::VideoQuota).await;
      return Some(FailKind::VideoQuota);
    }
    let says_so = match status {
      GroupReplyStatus::Error if error == "已手动停止接力" => return None,
      GroupReplyStatus::Error => match classify(&error) {
        Some(FailKind::Quota) => true,
        Some(_) => return None,
        None => false,
      },
      GroupReplyStatus::Done if no_media && reply_says_quota_out(&content) => true,
      _ => return None,
    };
    let out = self.check_quota_out(app, key).await;
    // 正常答完的一句话里提到「额度用完」，也许只是在聊这个：查得到用量的，以用量为准
    let says_so = says_so
      && (out || status == GroupReplyStatus::Error || {
        let locked = self.inner.lock().await;
        !Self::find_group_member_account_locked(&locked, key)
          .is_some_and(|acc| acc.quota_percent.is_some() || acc.quota_detail.is_some())
      });
    if says_so && !out {
      self.mark_quota_out(key).await;
    }
    // 没明说、又可能已经问出去的，不能只凭用量就让别人再答一遍
    if !(says_so || (out && !unconfirmed)) {
      return None;
    }
    self.set_fail_kind(group_id, msg_id, FailKind::Quota).await;
    Some(FailKind::Quota)
  }

  async fn set_fail_kind(&self, group_id: &str, msg_id: &str, kind: FailKind) {
    let mut locked = self.inner.lock().await;
    if let Some(task) = locked
      .store
      .group_chats
      .iter_mut()
      .find(|g| g.id == group_id)
      .and_then(|g| g.messages.iter_mut().find(|m| m.id == msg_id))
      .and_then(|m| m.task.as_mut())
    {
      task.fail_kind = Some(kind);
    }
    locked.persist_or_notify(MessageWrites::Only(msg_id));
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
    let no_video = asks_for_video(raw_user_content) && {
      let locked = self.inner.lock().await;
      locked.store.settings.quota_stand_in && Self::video_out_locked(&locked, &key)
    };
    if no_video || known_out && self.check_quota_out(app, &key).await {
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
        if !reply_says_quota_out(text) && !says_video_limit(text) {
          if asks_for_video(raw_user_content) && self.made_video(group_id, msg_id).await {
            self.note_video_out(app, &key, false).await;
          }
          return Ok((key, reply.unwrap_or_default()));
        }
      }
      if self.failed_for_quota(app, group_id, &key, msg_id).await.is_none() {
        return reply.map(|text| (key.clone(), text)).ok_or(key);
      }
      match self.try_hand_over(app, group_id, &key, msg_id, user_msg_id).await {
        Some(next) => key = next,
        None => return reply.map(|text| (key.clone(), text)).ok_or(key),
      }
    }
    Err(key)
  }

  async fn made_video(&self, group_id: &str, msg_id: &str) -> bool {
    let locked = self.inner.lock().await;
    let group = locked.store.group_chats.iter().find(|g| g.id == group_id);
    group
      .and_then(|g| g.messages.iter().find(|m| m.id == msg_id))
      .is_some_and(|m| m.media.iter().any(|x| x.kind.eq_ignore_ascii_case("video")))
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

#[cfg(test)]
mod tests {
  use super::super::tests::make_test_account;
  use super::*;

  fn key(provider: ProviderId, n: u8) -> AccountKey {
    AccountKey { provider_id: provider, uuid: format!("00000000-0000-4000-8000-0000000000{n:02}") }
  }

  fn muse(n: u8) -> AccountKey {
    key(ProviderId::muse(), n)
  }

  /// 群里五个号：Muse 1 正在答，2 用完了，3 剩得少，4 剩得多，5 是小豆；6 是没拉进群的 Muse
  async fn table() -> (SessionManager, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("yizhuo-stand-in-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let mgr = SessionManager::new(dir.clone());
    let members = [muse(1), muse(2), muse(3), muse(4), key(ProviderId::xiaodou(), 5)];
    let mut locked = mgr.inner.lock().await;
    for (key, used) in members.iter().cloned().chain([muse(6)]).zip([100u8, 100, 70, 10, 0, 0]) {
      let mut acc = make_test_account(key.provider_id.clone(), &key.uuid, &format!("号{}", &key.uuid[34..]));
      acc.auth_state = AuthState::Authenticated;
      acc.quota_percent = Some(100 - used);
      locked.store.accounts.push(acc);
    }
    let group = serde_json::json!({
      "id": "g", "name": "群", "members": members, "createdAtMs": 1,
      "messages": [
        { "id": "u", "role": "user", "content": "写一段", "status": "done", "targets": [muse(1)] },
        {
          "id": "a", "role": "assistant", "sender": muse(1), "senderName": "号01", "status": "error",
          "error": "额度已用完", "content": "前半段",
          "task": { "userMsgId": "u", "prompt": "写一段", "submissionUnconfirmed": true }
        }
      ]
    });
    locked.store.group_chats.push(serde_json::from_value(group).unwrap());
    drop(locked);
    (mgr, dir)
  }

  #[tokio::test]
  async fn only_the_same_kind_in_the_same_group_with_quota_left_steps_in() {
    let (mgr, dir) = table().await;
    {
      let mut locked = mgr.inner.lock().await;
      let pick = |locked: &InnerState| {
        SessionManager::pick_stand_in_locked(locked, "g", &muse(1), "a", "u").map(|(key, _)| key)
      };
      assert_eq!(pick(&locked), Some(muse(4)), "剩得最多的先来");
      // 4 被平台限制、或者连不上，都不找它
      SessionManager::note_link_locked(&mut locked, &muse(4), Some(FailKind::Blocked));
      assert_eq!(pick(&locked), Some(muse(3)));
      // 3 刚说过额度用完
      locked.quota_out_until_ms.insert(muse(3), now_ms() + 60_000);
      assert_eq!(pick(&locked), None, "不去找小豆，也不找没拉进群的 Muse");
      locked.quota_out_until_ms.clear();
      // 3 这一轮自己也在答
      let mut third = locked.store.group_chats[0].messages[1].clone();
      third.id = "b".to_string();
      third.sender = Some(muse(3));
      locked.store.group_chats[0].messages.push(third);
      assert_eq!(pick(&locked), None);
    }
    let _ = std::fs::remove_dir_all(dir);
  }

  #[tokio::test]
  async fn a_video_limit_only_counts_for_videos_and_survives_a_restart() {
    let (mgr, dir) = table().await;
    {
      let mut locked = mgr.inner.lock().await;
      SessionManager::set_video_out_locked(&mut locked, &muse(4), true);
      SessionManager::set_video_out_locked(&mut locked, &muse(4), true);
      assert_eq!(locked.store.settings.video_out.len(), 1);
      let pick = |locked: &InnerState| {
        SessionManager::pick_stand_in_locked(locked, "g", &muse(1), "a", "u").map(|(key, _)| key)
      };
      assert_eq!(pick(&locked), Some(muse(4)), "写一段文字，照样找它");
      let task = |locked: &mut InnerState, prompt: &str, kind| {
        let task = locked.store.group_chats[0].messages[1].task.as_mut().unwrap();
        task.prompt = prompt.to_string();
        task.fail_kind = kind;
      };
      task(&mut locked, "生成一段海边日落的视频", None);
      assert_eq!(pick(&locked), Some(muse(3)), "做视频就跳过它，额度还有也一样");
      task(&mut locked, "接着来", Some(FailKind::VideoQuota));
      assert_eq!(pick(&locked), Some(muse(3)));
      SessionManager::set_video_out_locked(&mut locked, &muse(3), true);
      assert_eq!(pick(&locked), None, "都到上限就停，不去找没拉进群的");
      assert!(!SessionManager::quota_out_locked(&locked, &muse(3)), "聊天额度不受影响");
      locked.persist_metadata().unwrap();
    }
    drop(mgr);
    let again = SessionManager::new(dir.clone());
    {
      let mut locked = again.inner.lock().await;
      assert!(SessionManager::video_out_locked(&locked, &muse(3)) && SessionManager::video_out_locked(&locked, &muse(4)));
      SessionManager::set_video_out_locked(&mut locked, &muse(3), false);
      assert!(!SessionManager::video_out_locked(&locked, &muse(3)) && SessionManager::video_out_locked(&locked, &muse(4)));
      locked.store.settings.video_out[0].until_ms = now_ms() - 1;
      assert!(!SessionManager::video_out_locked(&locked, &muse(4)), "过了一天就再试一次");
      assert!(SessionManager::hand_over_locked(&mut locked, "g", "a", "u", (&muse(4), "号04")));
    }
    let _ = std::fs::remove_dir_all(dir);
  }

  #[tokio::test]
  async fn the_half_answer_stays_and_goes_along_to_the_next_account() {
    let (mgr, dir) = table().await;
    {
      let mut locked = mgr.inner.lock().await;
      assert!(SessionManager::hand_over_locked(&mut locked, "g", "a", "u", (&muse(4), "号04")));
      let messages = &locked.store.group_chats[0].messages;
      assert_eq!(messages.len(), 3);
      assert_eq!(messages[0].targets, vec![muse(4)]);
      assert_eq!((messages[1].content.as_str(), messages[1].sender.as_ref()), ("前半段", Some(&muse(1))));
      assert_eq!(messages[1].status, GroupReplyStatus::Done);
      let next = &messages[2];
      assert_eq!((next.id.as_str(), next.sender.as_ref()), ("a", Some(&muse(4))));
      assert!(next.content.is_empty() && next.error.is_none() && next.status == GroupReplyStatus::Queued);
      let task = next.task.as_deref().unwrap();
      assert_eq!(task.stand_in_for.as_deref(), Some("号01"));
      assert!(!task.submission_unconfirmed);
      assert!(task.handover.as_deref().is_some_and(|h| h.contains("前半段") && h.contains("号01")));
      // 用户按过停止的，不再交出去
      locked.store.group_chats[0].messages[2].error = Some("已手动停止接力".to_string());
      assert!(!SessionManager::hand_over_locked(&mut locked, "g", "a", "u", (&muse(3), "号03")));
    }
    let _ = std::fs::remove_dir_all(dir);
  }
}
