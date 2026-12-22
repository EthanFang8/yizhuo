// Grokbot 成员：官方只能用 webhook 把它叫起来，拿不到回答。
// 所以先在小中转（relay/）开一个一次性信箱，把信箱编号随问题发给 Grokbot，
// 它答完投进信箱，这里取走并删掉。
use std::time::{Duration, Instant};

use rand::RngCore;
use reqwest::StatusCode;
use url::Url;

const MAX_PROMPT_CHARS: usize = 30_000;
const POLL_SECS: u64 = 25;
pub const REPLY_TIMEOUT: Duration = Duration::from_secs(10 * 60);
pub const TEST_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// 中转地址，例如 https://yizhuo-relay.example.workers.dev/#口令
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relay {
  base: String,
  code: String,
}

fn parse_https(raw: &str, what: &str) -> Result<Url, String> {
  let parsed = Url::parse(raw.trim()).map_err(|_| format!("{what}不对，要整段复制，以 https:// 开头"))?;
  let is_local = parsed.scheme() == "http"
    && matches!(parsed.host_str(), Some("localhost" | "127.0.0.1"));
  if parsed.scheme() != "https" && !is_local {
    return Err(format!("{what}不对，要以 https:// 开头"));
  }
  if parsed.host_str().unwrap_or("").is_empty() || !parsed.username().is_empty() {
    return Err(format!("{what}不对，请重新复制"));
  }
  Ok(parsed)
}

impl Relay {
  pub fn parse(raw: &str) -> Result<Self, String> {
    if raw.trim().is_empty() {
      return Err("还没填中转地址".to_string());
    }
    let mut url = parse_https(raw, "中转地址")?;
    let code = url.fragment().unwrap_or("").to_string();
    if !code.is_ascii() || code.len() > 200 {
      return Err("中转地址里的口令只能用英文和数字".to_string());
    }
    url.set_fragment(None);
    url.set_query(None);
    Ok(Self {
      base: url.to_string().trim_end_matches('/').to_string(),
      code,
    })
  }
}

pub fn clean_webhook_url(raw: &str) -> Result<String, String> {
  if raw.trim().is_empty() {
    return Err("还没填 Grokbot 给的网址".to_string());
  }
  parse_https(raw, "Grokbot 给的网址").map(|u| u.to_string())
}

/// 用户可能复制的是整行「Authorization: Bearer xxx」，只留密钥本身
pub fn clean_webhook_key(raw: &str) -> Result<String, String> {
  let mut key = raw.trim();
  for prefix in ["authorization:", "bearer "] {
    if key.get(..prefix.len()).is_some_and(|p| p.eq_ignore_ascii_case(prefix)) {
      key = key[prefix.len()..].trim();
    }
  }
  if key.is_empty() || key.eq_ignore_ascii_case("bearer") {
    return Err("还没填 Grokbot 给的密钥".to_string());
  }
  if key.len() > 512 || !key.bytes().all(|b| b.is_ascii_graphic()) {
    return Err("Grokbot 给的密钥不对，请重新复制".to_string());
  }
  Ok(key.to_string())
}

fn random_hex(bytes: usize) -> String {
  let mut buf = vec![0u8; bytes];
  rand::rngs::OsRng.fill_bytes(&mut buf);
  buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn client() -> Result<reqwest::Client, String> {
  crate::platform::new_reqwest_client_builder_with_alpn(true)
    .http1_only()
    // 不跟着跳转走，免得把密钥带去别的网站
    .redirect(reqwest::redirect::Policy::none())
    .connect_timeout(Duration::from_secs(15))
    .timeout(Duration::from_secs(POLL_SECS + 20))
    .build()
    .map_err(|_| "网络组件启动失败，请重开一桌再试".to_string())
}

struct RelayBox<'a> {
  client: &'a reqwest::Client,
  relay: &'a Relay,
  url: String,
  key: String,
}

impl RelayBox<'_> {
  async fn open(&self) -> Result<(), String> {
    let res = self
      .client
      .put(&self.url)
      .bearer_auth(&self.key)
      .header("x-relay-code", &self.relay.code)
      .send()
      .await
      .map_err(|_| "连不上中转，请检查网络和中转地址".to_string())?;
    match res.status() {
      StatusCode::CREATED => Ok(()),
      StatusCode::FORBIDDEN => Err("中转口令不对，请核对中转地址 # 后面那段".to_string()),
      StatusCode::TOO_MANY_REQUESTS => Err("中转太忙了，过一分钟再试".to_string()),
      s => Err(format!("中转没有正常工作（{}），请核对中转地址", s.as_u16())),
    }
  }

  async fn wait(&self, timeout: Duration, cancelled: &(dyn Fn() -> bool + Send + Sync)) -> Result<String, String> {
    let deadline = Instant::now() + timeout;
    loop {
      if cancelled() {
        return Err("已手动停止接力".to_string());
      }
      let left = deadline.saturating_duration_since(Instant::now()).as_secs();
      if left == 0 {
        return Err(format!(
          "等了 {} 分钟还没收到 Grokbot 的回答。去它的聊天里看看：它可能在等你点同意，或者额度用完了",
          timeout.as_secs().div_ceil(60)
        ));
      }
      let request = self
        .client
        .get(format!("{}?wait={}", self.url, left.min(POLL_SECS)))
        .bearer_auth(&self.key)
        .send();
      tokio::pin!(request);
      // 点了停止就马上放手，不等这一轮
      let res = loop {
        tokio::select! {
          r = &mut request => break r,
          _ = tokio::time::sleep(Duration::from_millis(500)) => {
            if cancelled() {
              return Err("已手动停止接力".to_string());
            }
          }
        }
      };
      match res {
        Ok(r) if r.status() == StatusCode::OK => {
          if let Ok(text) = r.text().await {
            return Ok(text);
          }
        }
        Ok(r) if r.status() == StatusCode::NO_CONTENT => continue,
        Ok(r) if r.status() == StatusCode::NOT_FOUND => {
          return Err("中转上的这次提问已经失效，请再问一次".to_string());
        }
        // 断网、限流或中转临时出错：歇一下再取，回答还留在中转上
        _ => {}
      }
      tokio::time::sleep(Duration::from_secs(3)).await;
    }
  }

  async fn close(&self) {
    let _ = self
      .client
      .delete(&self.url)
      .bearer_auth(&self.key)
      .timeout(Duration::from_secs(10))
      .send()
      .await;
  }
}

async fn call_webhook(client: &reqwest::Client, url: &str, key: &str, id: &str, prompt: &str) -> Result<(), String> {
  let message: String = prompt.chars().take(MAX_PROMPT_CHARS).collect();
  let res = client
    .post(url)
    .bearer_auth(key)
    .json(&serde_json::json!({ "reply_id": id, "message": message }))
    .send()
    .await
    .map_err(|_| "连不上 Grokbot，请检查网络".to_string())?;
  let status = res.status();
  if status.is_success() {
    return Ok(());
  }
  Err(match status.as_u16() {
    401 | 403 => "Grokbot 不认这个密钥。它可能换过密钥，请重新复制一次".to_string(),
    404 | 410 => "找不到 Grokbot 的这个任务，可能已经删了，请重新建一个".to_string(),
    429 => "Grokbot 这个小时被叫得太多了，过一会儿再试".to_string(),
    s => format!("Grokbot 没有接（{s}）。看看任务是不是暂停了，或者额度用完了"),
  })
}

pub async fn ask(
  webhook_url: &str,
  webhook_key: &str,
  relay: &str,
  prompt: &str,
  timeout: Duration,
  cancelled: &(dyn Fn() -> bool + Send + Sync),
) -> Result<String, String> {
  let relay = Relay::parse(relay)?;
  let url = clean_webhook_url(webhook_url)?;
  let key = clean_webhook_key(webhook_key)?;
  let client = client()?;
  let id = random_hex(16);
  let reply_box = RelayBox {
    client: &client,
    relay: &relay,
    url: format!("{}/box/{id}", relay.base),
    key: random_hex(32),
  };
  reply_box.open().await?;
  let result = match call_webhook(&client, &url, &key, &id, prompt).await {
    Ok(()) => reply_box.wait(timeout, cancelled).await,
    Err(err) => Err(err),
  };
  reply_box.close().await;
  let text = result?.trim().to_string();
  if text.is_empty() {
    return Err("Grokbot 交回来的是空的，请再问一次".to_string());
  }
  Ok(text)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn relay_address_carries_its_code() {
    let r = Relay::parse(" https://a.workers.dev/#abc123 ").unwrap();
    assert_eq!((r.base.as_str(), r.code.as_str()), ("https://a.workers.dev", "abc123"));
    assert!(Relay::parse("http://a.workers.dev/#abc").is_err());
    assert!(Relay::parse("").is_err());
    assert!(Relay::parse("http://127.0.0.1:8799/#x").is_ok());
  }

  #[test]
  fn webhook_key_accepts_the_whole_header() {
    for raw in ["k-1", "Bearer k-1", "Authorization: Bearer k-1", " authorization:bearer k-1 "] {
      assert_eq!(clean_webhook_key(raw).unwrap(), "k-1");
    }
    assert!(clean_webhook_key("Bearer ").is_err());
    assert!(clean_webhook_key("a b").is_err());
    assert!(clean_webhook_key("密钥").is_err());
  }

  /// 需要本机开着模拟的中转和 Grokbot，由 relay/test/mock-grokbot.mjs 带起来
  #[tokio::test]
  #[ignore]
  async fn round_trip_with_mock_grokbot() {
    let relay = std::env::var("TEST_RELAY").unwrap();
    let hook = std::env::var("TEST_WEBHOOK").unwrap();
    let go = |path: &'static str, key: &'static str, relay: String, secs: u64| {
      let url = format!("{hook}/{path}");
      async move { ask(&url, key, &relay, "你好", Duration::from_secs(secs), &|| false).await }
    };
    assert_eq!(go("ok", "good-key", relay.clone(), 30).await.unwrap(), "收到：你好\n第二行 👋");
    // 几个问题同时问，各拿各的回答
    let (a, b) = tokio::join!(go("slow", "good-key", relay.clone(), 60), go("ok", "good-key", relay.clone(), 30));
    assert!(a.unwrap().starts_with("慢回答") && b.unwrap().starts_with("收到"));
    assert!(go("ok", "bad-key", relay.clone(), 30).await.unwrap_err().contains("密钥"));
    assert!(go("gone", "good-key", relay.clone(), 30).await.unwrap_err().contains("找不到"));
    assert!(go("busy", "good-key", relay.clone(), 30).await.unwrap_err().contains("太多"));
    assert!(go("silent", "good-key", relay.clone(), 3).await.unwrap_err().contains("还没收到"));
    let wrong = relay.split('#').next().unwrap().to_string() + "#nope";
    assert!(go("ok", "good-key", wrong, 30).await.unwrap_err().contains("口令"));
    // 点停止要马上放手
    let t0 = Instant::now();
    let stop = move || t0.elapsed() > Duration::from_secs(2);
    let url = format!("{hook}/silent");
    let err = ask(&url, "good-key", &relay, "停", Duration::from_secs(60), &stop).await.unwrap_err();
    assert!(err.contains("停止") && t0.elapsed() < Duration::from_secs(8));
  }
}
