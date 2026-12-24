use super::*;

/// 一桌：消息免打扰。免打扰的聊天不弹提醒、不响，只在列表上留个红点。
///
/// 编号和界面上的一样：群是 group:编号，账号是 acc:平台:编号。
impl SessionManager {
  pub(super) fn is_muted_locked(
    locked: &InnerState,
    kind: &str,
    provider_id: Option<&str>,
    account_uuid: Option<&str>,
    group_id: Option<&str>,
  ) -> bool {
    let id = match (kind, provider_id, account_uuid, group_id) {
      ("group", _, _, Some(group)) => format!("group:{group}"),
      ("direct", Some(provider), Some(uuid), _) => format!("acc:{provider}:{uuid}"),
      _ => return false,
    };
    locked.store.settings.muted_chats.iter().any(|x| *x == id)
  }

  pub async fn set_chat_muted(&self, app: &AppHandle, chat_id: String, muted: bool) -> Result<ManagerSnapshot, String> {
    let snap = {
      let mut locked = self.inner.lock().await;
      if Self::change_muted_locked(&mut locked, &chat_id, muted)? {
        locked.persist_metadata()?;
        self.mark_store_dirty();
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  /// 顺手把已经解散、移除的清掉。返回有没有变
  fn change_muted_locked(locked: &mut InnerState, chat_id: &str, muted: bool) -> Result<bool, String> {
    let known: HashSet<String> = locked
      .store
      .group_chats
      .iter()
      .map(|g| format!("group:{}", g.id))
      .chain(locked.store.accounts.iter().map(|a| format!("acc:{}:{}", a.provider_id.as_str(), a.uuid)))
      .collect();
    if !known.contains(chat_id) {
      return Err("找不到这个聊天".to_string());
    }
    let before = locked.store.settings.muted_chats.clone();
    let mut next: Vec<String> = before.iter().filter(|x| known.contains(*x) && x.as_str() != chat_id).cloned().collect();
    if muted {
      next.push(chat_id.to_string());
    }
    let changed = next != before;
    locked.store.settings.muted_chats = next;
    Ok(changed)
  }
}

#[cfg(test)]
mod tests {
  use super::super::tests::make_test_account;
  use super::*;

  #[tokio::test]
  async fn muting_one_chat_leaves_the_others_alone() {
    let dir = std::env::temp_dir().join(format!("yizhuo-mute-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let mgr = SessionManager::new(dir.clone());
    let key = |n: u8| AccountKey { provider_id: ProviderId::muse(), uuid: format!("00000000-0000-4000-8000-0000000000{n:02}") };
    let mut locked = mgr.inner.lock().await;
    for n in [1, 2] {
      locked.store.accounts.push(make_test_account(ProviderId::muse(), &key(n).uuid, "号"));
    }
    let id = format!("acc:muse:{}", key(1).uuid);
    let muted = |l: &InnerState, n: u8| SessionManager::is_muted_locked(l, "direct", Some("muse"), Some(&key(n).uuid), None);

    assert_eq!(SessionManager::change_muted_locked(&mut locked, &id, true), Ok(true));
    assert_eq!(SessionManager::change_muted_locked(&mut locked, &id, true), Ok(false));
    assert!(muted(&locked, 1) && !muted(&locked, 2));

    // 号移除以后，下次改的时候把它的记录一起清掉
    locked.store.accounts.remove(0);
    let other = format!("acc:muse:{}", key(2).uuid);
    assert_eq!(SessionManager::change_muted_locked(&mut locked, &other, true), Ok(true));
    assert_eq!(locked.store.settings.muted_chats, vec![other.clone()]);
    assert_eq!(SessionManager::change_muted_locked(&mut locked, &other, false), Ok(true));
    assert!(locked.store.settings.muted_chats.is_empty());
    assert!(SessionManager::change_muted_locked(&mut locked, "group:没有这个群", true).is_err());
    drop(locked);
    let _ = std::fs::remove_dir_all(dir);
  }
}
