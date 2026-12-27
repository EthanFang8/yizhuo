//! 一桌：额度跟着号到手机上。
//!
//! 手机上没点开过的号常常问不到额度（官网没有给人用的接口，要在网页里问），所以由电脑说给别的设备听。
//! 只有电脑说；听来的不再往外传，也不盖掉这台自己刚问到的。不为这个多问官网一次。

use super::*;
use super::chat_wire::{Wire, WireQuota};
use sha2::{Digest, Sha256};

const HOUR_MS: u64 = 60 * 60_000;
/// 数字没变，隔这么久也再说一声：手机上好知道这不是旧的
const SAY_AGAIN_MS: u64 = HOUR_MS / 2;

pub(super) fn has_quota(acc: &AccountRecord) -> bool {
  acc.quota_detail.is_some() || acc.quota_percent.is_some() || acc.quota_text.as_deref().is_some_and(|t| !t.trim().is_empty())
}

/// 网页还没问完时先写的占位字不算
pub(super) fn says_something(text: &str) -> bool {
  !matches!(text.trim(), "" | "额度充足" | "正在同步额度…")
}

/// 有没有画得出来的数字。Muse 有时只回一句「额度充足」，那样右边是空的
pub(super) fn has_number(acc: &AccountRecord) -> bool {
  acc.quota_percent.is_some()
    || acc.quota_detail.as_ref().is_some_and(|d| d.plan_used_percent.is_some() || d.extra_used_percent.is_some())
}

/// 这台自己问到的
pub(super) fn own_quota(acc: &mut AccountRecord) {
  acc.quota_at_ms = now_ms();
  acc.quota_borrowed = false;
}

pub(super) fn clear_quota(acc: &mut AccountRecord) {
  acc.quota_detail = None;
  acc.quota_text = None;
  acc.quota_percent = None;
  acc.quota_at_ms = 0;
  acc.quota_borrowed = false;
}

/// 手机网页里存着的可能是上次打开时的数字，电脑刚说过的更准
pub(super) fn trust_page(acc: &AccountRecord) -> bool {
  !(cfg!(any(target_os = "ios", target_os = "android")) && acc.quota_borrowed && now_ms().saturating_sub(acc.quota_at_ms) < HOUR_MS)
}

/// 「用完了」放了一天就不能当真：可能早重置了，手机会一直跳过这个号
fn worn_out(acc: &AccountRecord) -> bool {
  evaluate_account_quota(acc).depleted && now_ms().saturating_sub(acc.quota_at_ms) > 24 * HOUR_MS
}

/// 要说给别的设备听的。`before` 是上次说的记号；没有新的可说就是 None
pub(super) fn quota_to_say(acc: &AccountRecord, dev: &str, able: &[&str], before: Option<&str>) -> Option<(Wire, String)> {
  if cfg!(any(target_os = "ios", target_os = "android")) || acc.quota_borrowed || acc.auth_state != AuthState::Authenticated || !has_quota(acc) {
    return None;
  }
  let body = serde_json::to_vec(&(&acc.quota_text, acc.quota_percent, &acc.quota_detail)).unwrap_or_default();
  let mark: String = Sha256::digest(&body)[..8].iter().map(|b| format!("{b:02x}")).collect();
  let mut old = before.unwrap_or_default().split('|');
  let (was, at, devs) = (old.next(), old.next().and_then(|a| a.parse::<u64>().ok()), old.next().unwrap_or_default());
  let told = was == Some(mark.as_str()) && able.iter().all(|d| devs.split(',').any(|x| x == *d));
  if told && at.is_some_and(|at| acc.quota_at_ms < at.saturating_add(SAY_AGAIN_MS)) {
    return None;
  }
  let wire = Wire::Quota(WireQuota {
    dev: dev.to_string(),
    acct: AccountKey { provider_id: acc.provider_id.clone(), uuid: acc.uuid.clone() },
    at: acc.quota_at_ms,
    text: acc.quota_text.clone(),
    pct: acc.quota_percent,
    detail: acc.quota_detail.clone(),
  });
  Some((wire, format!("{mark}|{}|{}", acc.quota_at_ms, able.join(","))))
}

/// 听来的额度放到号上。这台自己一小时内问到过数字的不动
pub(super) fn take_quota(acc: &mut AccountRecord, said: &WireQuota) -> bool {
  let at = said.at.min(now_ms());
  let newer = if acc.quota_borrowed { at > acc.quota_at_ms } else { at > acc.quota_at_ms.saturating_add(HOUR_MS) };
  if acc.auth_state != AuthState::Authenticated {
    return false;
  }
  let mut next = acc.clone();
  next.quota_text = said.text.clone();
  next.quota_percent = said.pct.map(|p| p.min(100));
  next.quota_detail = said.detail.clone();
  next.quota_at_ms = at;
  next.quota_borrowed = true;
  // 自己手里只有一句没数字的，挡不住带数字的
  let better = !has_number(acc) && has_number(&next);
  if !has_quota(&next) || worn_out(&next) || (has_quota(acc) && !newer && !better) {
    return false;
  }
  *acc = next;
  true
}

/// 听来的「用完了」过了一天，当不知道
pub(super) fn drop_worn_out(acc: &mut AccountRecord) -> bool {
  let old = acc.quota_borrowed && worn_out(acc);
  if old {
    clear_quota(acc);
  }
  old
}
