use super::*;

/// 一桌：给外面的程序（Codex、Claude Code）看的那一面。
///
/// 只拿得到：有哪些号、哪些群、它自己问的那句的回答。登录、代理、聊天记录一概不给。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutsideAccount {
  pub key: AccountKey,
  pub name: String,
  pub service: &'static str,
  /// 现在用不了的原因，空的就是能用
  pub why_not: Option<&'static str>,
  /// 还剩百分之几，不知道就空着
  pub quota_left: Option<u8>,
  /// 正在答别的话
  pub busy: bool,
}

#[derive(Debug, Clone)]
pub struct OutsideGroup {
  pub id: String,
  pub name: String,
  pub members: Vec<(AccountKey, String)>,
}

pub fn reply_in_flight(status: GroupReplyStatus) -> bool {
  matches!(status, GroupReplyStatus::Queued | GroupReplyStatus::Sending | GroupReplyStatus::Streaming)
}

fn service_name(id: &str) -> &'static str {
  match id {
    "muse" => "Muse",
    "dot" => "ChatGPT",
    "xiaodou" => "小豆",
    "hark" => "Hark",
    "cue" => "Cue",
    "gemini" => "Gemini",
    _ => "AI",
  }
}

/// 没起名字的号，名字就是登录邮箱。给外面的只露头尾，够认出是哪个就行
pub fn hide_email(name: &str) -> String {
  let Some((user, host)) = name.trim().split_once('@') else {
    return name.trim().to_string();
  };
  if user.is_empty() || !host.contains('.') || host.contains(char::is_whitespace) {
    return name.trim().to_string();
  }
  let chars: Vec<char> = user.chars().collect();
  if chars.len() <= 4 {
    return format!("{}…@{host}", chars[0]);
  }
  let head: String = chars[..2].iter().collect();
  let tail: String = chars[chars.len() - 2..].iter().collect();
  format!("{head}…{tail}@{host}")
}

impl SessionManager {
  fn outside_chat<'a>(locked: &'a InnerState, key: &AccountKey) -> Option<&'a CueDirectChatRecord> {
    locked.store.cue_direct_chats.iter().find(|c| {
      c.provider_id.as_ref().unwrap_or(&ProviderId::cue()) == &key.provider_id && c.account_uuid == key.uuid
    })
  }

  fn outside_busy_locked(locked: &InnerState, key: &AccountKey) -> bool {
    Self::outside_chat(locked, key).is_some_and(|c| c.messages.iter().rev().take(6).any(|m| reply_in_flight(m.status)))
  }

  pub async fn outside_busy(&self, key: &AccountKey) -> bool {
    Self::outside_busy_locked(&*self.inner.lock().await, key)
  }

  pub async fn outside_accounts(&self) -> Vec<OutsideAccount> {
    let locked = self.inner.lock().await;
    let mut out: Vec<OutsideAccount> = locked
      .store
      .accounts
      .iter()
      .filter(|a| matches!(a.provider_id.as_str(), "muse" | "dot" | "xiaodou" | "hark" | "cue"))
      .filter(|a| resolve_provider(&a.provider_id).is_some_and(|s| s.info.enabled))
      .map(|a| {
        let key = AccountKey { provider_id: a.provider_id.clone(), uuid: a.uuid.clone() };
        let quota = evaluate_account_quota(a);
        let known = a.quota_percent.is_some() || a.quota_detail.is_some();
        let why_not = if a.auth_state != AuthState::Authenticated {
          Some("没登录，要主人在一桌里登录")
        } else if Self::quota_out_locked(&locked, &key) {
          Some("额度用完了")
        } else {
          None
        };
        OutsideAccount {
          busy: Self::outside_busy_locked(&locked, &key),
          name: a.alias.clone(),
          service: service_name(a.provider_id.as_str()),
          why_not,
          quota_left: known.then(|| 100u8.saturating_sub(quota.effective_used_pct.min(100))),
          key,
        }
      })
      .collect();
    out.extend(locked.store.external_agents.iter().filter(|e| !e.enable_computer_use && Self::resolve_remote_target_for_external(&locked, e).is_none()).map(|e| {
      let service = if crate::claude_code::is_claude(e) {
        "Claude"
      } else if crate::grok_cli::is_grok(e) {
        "Grok"
      } else {
        "API"
      };
      let key = e.account_key();
      OutsideAccount {
        busy: Self::outside_busy_locked(&locked, &key),
        name: e.name.clone(),
        service,
        why_not: None,
        quota_left: None,
        key,
      }
    }));
    out
  }

  pub async fn outside_groups(&self) -> Vec<OutsideGroup> {
    let locked = self.inner.lock().await;
    locked
      .store
      .group_chats
      .iter()
      .enumerate()
      .map(|(i, g)| OutsideGroup {
        id: g.id.clone(),
        name: g.name.clone(),
        members: Self::collect_group_eligible_members_locked(&locked, i),
      })
      .collect()
  }

  pub async fn outside_answer(&self, key: &AccountKey, msg_id: &str) -> Option<GroupChatMessage> {
    let locked = self.inner.lock().await;
    Self::outside_chat(&locked, key)?.messages.iter().find(|m| m.id == msg_id).cloned()
  }

  /// 群里对这句话的回答。群没了是 `None`
  pub async fn outside_group_answers(&self, group_id: &str, user_msg_id: &str) -> Option<Vec<GroupChatMessage>> {
    let locked = self.inner.lock().await;
    let group = locked.store.group_chats.iter().find(|g| g.id == group_id)?;
    Some(
      group
        .messages
        .iter()
        .filter(|m| m.role != "user" && m.task.as_ref().is_some_and(|t| t.user_msg_id == user_msg_id))
        .cloned()
        .collect(),
    )
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn emails_are_only_half_shown() {
    assert_eq!(hide_email("someone.long@gmail.com"), "so…ng@gmail.com");
    assert_eq!(hide_email("abc@qq.com"), "a…@qq.com");
    assert_eq!(hide_email("写文案的 Muse"), "写文案的 Muse");
    assert_eq!(hide_email("@小号"), "@小号");
  }
}
