//! 一桌：没答成是因为什么。断网可以等一等再补，登录失效、额度用完、被平台限制都不该反复重试。
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailKind {
  /// 连不上：断网、代理挂了、对方服务器暂时没回应
  Offline,
  /// 登录失效，要用户自己重新登录
  Login,
  /// 额度用完
  Quota,
  /// 被平台限制：限流、验证、封号。只标出来，不自动重试，也不换号绕过
  Blocked,
}

const QUOTA: &[&str] = &[
  "额度用完",
  "额度已用",
  "额度不足",
  "额度耗尽",
  "额度已耗尽",
  "已用尽",
  "超出额度",
  "已限额",
  "usage limit",
  "weekly limit",
  "insufficient_quota",
  "insufficient credits",
  "quota exceeded",
  "exceeded your current quota",
  "out of credits",
  "http 402",
  "payment required",
];

const BLOCKED: &[&str] = &[
  "风控",
  "安全验证",
  "安全校验",
  "人机",
  "限流",
  "频繁",
  "封禁",
  "被封",
  "已封",
  "captcha",
  "too many requests",
  "rate limit",
  "http 429",
  "http 403",
  "banned",
  "suspended",
];

const OFFLINE: &[&str] = &[
  "连不上",
  "连接超时",
  "网络连接失败",
  "代理隧道",
  "代理拒绝",
  "直连目标主机",
  "发送代理 connect 失败",
  "读取代理 connect",
  "连接代理",
  "ws 连接",
  "连接已关闭",
  "连接中断",
  "流结束",
  "读取超时",
  "error sending request",
  "dns error",
  "connection refused",
  "connection reset",
  "connection closed",
  "connection aborted",
  "network is unreachable",
  "broken pipe",
  "unexpected eof",
  "timed out",
  "timeout",
  "handshake",
  "http 502",
  "http 503",
  "http 504",
];

/// 连都没连上，这句话肯定没问出去，再问一遍不会多耗额度
const NOT_SENT: &[&str] = &[
  "client error (connect)",
  "error trying to connect",
  "connection refused",
  "dns error",
  "network is unreachable",
  "连不上 claude",
  "连不上 grok",
];

pub fn surely_not_sent(text: &str) -> bool {
  hits(&text.to_ascii_lowercase(), NOT_SENT)
}

fn hits(low: &str, words: &[&str]) -> bool {
  words.iter().any(|w| low.contains(w))
}

/// 看不出来就返回 None，照旧等用户自己点重试
pub fn classify(text: &str) -> Option<FailKind> {
  let low = text.to_lowercase();
  if hits(&low, QUOTA) {
    Some(FailKind::Quota)
  } else if hits(&low, BLOCKED) {
    Some(FailKind::Blocked)
  } else if hits(&low, OFFLINE) {
    Some(FailKind::Offline)
  } else {
    None
  }
}

/// 有的平台不报错，直接回一句「额度用完了」。只认很短、又没带文件的回答，免得把正经内容当成报错
pub fn reply_says_quota_out(text: &str) -> bool {
  let text = text.trim();
  !text.is_empty() && text.chars().count() <= 200 && hits(&text.to_lowercase(), QUOTA)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn tells_the_reasons_apart() {
    for (text, kind) in [
      ("网络连接失败，请检查代理或网络 (error sending request for url)", Some(FailKind::Offline)),
      ("连不上 Claude，请检查网络或代理后再点重试", Some(FailKind::Offline)),
      ("Muse Noise 代理隧道建立失败: 直连目标主机超时", Some(FailKind::Offline)),
      ("代理隧道不可用，请检查账号代理或系统代理节点 (503)", Some(FailKind::Offline)),
      ("小豆对话请求异常 (HTTP 503): ", Some(FailKind::Offline)),
      ("Muse 鉴权被风控拦截(403)，请检查代理节点", Some(FailKind::Blocked)),
      ("Hark 接口触发临时限流（HTTP 429，请 30 秒后再试）", Some(FailKind::Blocked)),
      ("HTTP 429: You exceeded your current quota (insufficient_quota)", Some(FailKind::Quota)),
      ("Claude 额度用完了，等恢复后再 @ 它（You've hit your weekly limit）", Some(FailKind::Quota)),
      ("Muse chat.stream 返回 HTTP 402: payment required", Some(FailKind::Quota)),
      ("代理认证失败 (HTTP 407)", None),
      ("Claude 这次没有给出内容，可以点重试", None),
      ("本地 CLI 执行超时（120 秒）", None),
    ] {
      assert_eq!(classify(text), kind, "{text}");
    }
  }

  #[test]
  fn a_long_answer_about_quota_is_not_an_error() {
    assert!(reply_says_quota_out("You've reached your usage limit. Resets at 6 PM."));
    assert!(!reply_says_quota_out(&format!("额度用完以后怎么办：{}", "先看重置时间。".repeat(60))));
    assert!(!reply_says_quota_out("视频做好了"));
  }

  #[test]
  fn only_a_failed_connection_is_safe_to_ask_again() {
    assert!(surely_not_sent("请求模型 API 失败: error sending request: client error (Connect): tcp connect error: Connection refused"));
    assert!(surely_not_sent("连不上 Claude，请检查网络或代理后再点重试"));
    assert!(!surely_not_sent("读取模型响应失败: error decoding response body: connection reset by peer"));
    assert!(!surely_not_sent("HTTP 504: gateway timeout"));
  }
}
