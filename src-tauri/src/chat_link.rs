//! 一桌：电脑和手机之间的那条线。
//!
//! 消息先用两台设备才有的口令加密，再放到中转上，另一台来取。
//! 中转有两种：同一个 WiFi 时就是电脑自己，在外面用时是用户自己的一个小网址。
//! 哪种都只看得到密文和打乱过的编号。口令只在两台设备之间给，不经过网址。

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::{STANDARD as B64, URL_SAFE_NO_PAD as B64URL};
use base64::Engine;
use crate::lan_link::LanDoor;
use crate::lan_room::Room;
use hmac::{Hmac, Mac};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::sync::Arc;
use std::time::Duration;

/// 文件切成小块传，断了不用从头来
pub const CHUNK_BYTES: usize = 1_000_000;
/// 单个文件再大就不同步了，两边都会写明
pub const MAX_FILE_BYTES: u64 = 30 * 1024 * 1024;
/// 等新消息时，中转最多让我们挂多久
const POLL_SECS: u64 = 25;
const CALL_SECS: u64 = POLL_SECS + 35;
const MAX_PLAIN: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkError {
  /// 现在连不上，过会儿再试
  Offline(String),
  /// 中转已经归别人用了，或者口令对不上
  Taken,
  /// 中转是空的：还没人用，或者被清空了
  Empty,
  /// 中转今天的免费额度用完了
  Busy,
  Other(String),
}

impl LinkError {
  pub fn text(&self) -> String {
    match self {
      Self::Offline(_) => "连不上中转，联网后会自动接着同步".to_string(),
      Self::Taken => "这个中转已经有人在用了。每个人要用自己的中转".to_string(),
      Self::Empty => "中转里没有你的聊天，可能已经清空了。请在电脑上重新点「连手机」".to_string(),
      Self::Busy => "中转今天的免费额度用完了，明天会自动接着同步".to_string(),
      Self::Other(text) => text.clone(),
    }
  }
}

impl ChatLink {
  /// 出了什么事，按连的是电脑还是中转来说
  pub fn explain(&self, error: &LinkError) -> String {
    if !self.is_lan() {
      return error.text();
    }
    match error {
      LinkError::Offline(_) => "现在连不上电脑。电脑开着一桌、两边连着同一个 WiFi 时，会自动接着同步".to_string(),
      LinkError::Empty | LinkError::Taken => "电脑那边已经断开了。要接着同步，请在电脑上点「连手机」再扫一次".to_string(),
      LinkError::Busy => "电脑正忙，过会儿会自动接着同步".to_string(),
      LinkError::Other(text) => text.clone(),
    }
  }
}

fn derive(key: &[u8; 32], label: &str) -> [u8; 32] {
  let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC 可以用任意长度的密钥");
  mac.update(label.as_bytes());
  mac.finalize().into_bytes().into()
}

/// 连接信息：中转在哪、口令是什么。二维码里就是它。
#[derive(Clone, PartialEq, Eq)]
pub struct ChatLink {
  pub url: String,
  key: [u8; 32],
  seal_key: [u8; 32],
  id_key: [u8; 32],
}

impl std::fmt::Debug for ChatLink {
  fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    f.debug_struct("ChatLink").field("url", &self.url).finish_non_exhaustive()
  }
}

impl ChatLink {
  fn with_key(url: String, key: [u8; 32]) -> Self {
    Self { url, seal_key: derive(&key, "yizhuo-chat-seal-v1"), id_key: derive(&key, "yizhuo-chat-id-v1"), key }
  }

  pub fn create(raw_url: &str) -> Result<Self, String> {
    let mut key = [0u8; 32];
    OsRng.fill_bytes(&mut key);
    Ok(Self::with_key(clean_url(raw_url)?, key))
  }

  /// 同一个 WiFi 用的：中转就是这台电脑
  pub fn create_lan(addr: std::net::SocketAddr) -> Self {
    Self::with_key(crate::lan_link::url_of(addr), crate::lan_link::fresh_secret())
  }

  pub fn is_lan(&self) -> bool {
    self.url.starts_with("lan://")
  }

  /// 口令不变，只换地址
  pub fn at(&self, url: String) -> Self {
    Self::with_key(url, self.key)
  }

  pub fn same_key(&self, other: &Self) -> bool {
    self.key == other.key
  }

  /// 局域网里握手用的口令
  pub fn lan_psk(&self) -> [u8; 32] {
    derive(&self.key, "yizhuo-lan-link-v1")
  }

  pub fn code(&self) -> String {
    format!("yizhuo://link?u={}&k={}", B64URL.encode(self.url.as_bytes()), B64URL.encode(self.key))
  }

  pub fn parse(raw: &str) -> Result<Self, String> {
    let bad = || "这不是一桌的连接码，请在电脑上点「连手机」，扫那个二维码".to_string();
    let text: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    let query = text.split_once("yizhuo://link?").ok_or_else(bad)?.1;
    let part = |name: &str| query.split('&').find_map(|p| p.strip_prefix(name)).ok_or_else(bad);
    let url = B64URL.decode(part("u=")?).ok().and_then(|b| String::from_utf8(b).ok()).ok_or_else(bad)?;
    let key: [u8; 32] = B64URL.decode(part("k=")?).ok().and_then(|b| b.try_into().ok()).ok_or_else(bad)?;
    Ok(Self::with_key(clean_url(&url)?, key))
  }

  fn token(&self) -> String {
    B64URL.encode(derive(&self.key, "yizhuo-chat-token-v1"))
  }

  /// 编号先打乱再给中转，它看不出哪个群、哪条消息
  pub fn opaque_id(&self, name: &str) -> String {
    B64URL.encode(derive(&self.id_key, name))
  }

  /// 邮箱只拿来比对是不是同一个号，不把原文发出去
  pub fn fingerprint(&self, provider: &str, email: &str) -> String {
    self.opaque_id(&format!("who:{provider}:{}", email.trim().to_lowercase()))[..22].to_string()
  }

  fn seal_bytes(&self, id: &str, plain: &[u8]) -> Result<Vec<u8>, String> {
    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut nonce);
    let cipher = Aes256Gcm::new_from_slice(&self.seal_key).map_err(|_| "加密失败".to_string())?;
    let sealed = cipher
      .encrypt(Nonce::from_slice(&nonce), Payload { msg: plain, aad: id.as_bytes() })
      .map_err(|_| "加密失败".to_string())?;
    let mut out = nonce.to_vec();
    out.extend(sealed);
    Ok(out)
  }

  fn open_bytes(&self, id: &str, sealed: &[u8]) -> Result<Vec<u8>, String> {
    if sealed.len() < 12 + 16 {
      return Err("同步来的内容不完整".to_string());
    }
    let cipher = Aes256Gcm::new_from_slice(&self.seal_key).map_err(|_| "解密失败".to_string())?;
    cipher
      .decrypt(Nonce::from_slice(&sealed[..12]), Payload { msg: &sealed[12..], aad: id.as_bytes() })
      .map_err(|_| "同步来的内容解不开，可能连的不是同一台电脑".to_string())
  }

  pub fn seal<T: Serialize>(&self, id: &str, value: &T) -> Result<String, String> {
    let plain = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    let mut zip = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
    zip.write_all(&plain).map_err(|e| e.to_string())?;
    let packed = zip.finish().map_err(|e| e.to_string())?;
    Ok(B64.encode(self.seal_bytes(id, &packed)?))
  }

  pub fn open<T: DeserializeOwned>(&self, id: &str, body: &str) -> Result<T, String> {
    let sealed = B64.decode(body).map_err(|_| "同步来的内容不完整".to_string())?;
    let packed = self.open_bytes(id, &sealed)?;
    let mut plain = Vec::new();
    flate2::read::DeflateDecoder::new(packed.as_slice())
      .take(MAX_PLAIN)
      .read_to_end(&mut plain)
      .map_err(|_| "同步来的内容不完整".to_string())?;
    serde_json::from_slice(&plain).map_err(|_| "同步来的内容读不懂，请把两边都更新到最新版".to_string())
  }

  /// 同一个文件不管传几次都是同一个编号
  pub fn file_id(&self, bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    self.opaque_id(&format!("file:{}", B64URL.encode(digest)))
  }
}

/// 只收 https；自己家里的地址（局域网、本机）可以用 http
pub fn clean_url(raw: &str) -> Result<String, String> {
  let raw = raw.trim();
  if let Some(addr) = crate::lan_link::parse_url(raw) {
    return Ok(crate::lan_link::url_of(addr));
  }
  if raw.is_empty() {
    return Err("请先填中转地址".to_string());
  }
  let full = if raw.contains("://") { raw.to_string() } else { format!("https://{raw}") };
  crate::self_hosted_sync::normalize_self_hosted_url(&full)
    .map_err(|_| "中转地址不对，应该是 https:// 开头的一个网址".to_string())
}

#[derive(Debug, Clone, Serialize)]
pub struct PushItem {
  pub id: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub body: Option<String>,
  pub base: u64,
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  pub del: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Pushed {
  pub id: String,
  pub seq: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PushResult {
  pub done: Vec<Pushed>,
  #[serde(default)]
  /// 别的设备先改过的，把那边的样子带回来
  pub stale: Vec<PulledItem>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PulledItem {
  pub id: String,
  pub seq: u64,
  pub body: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LiveEntry {
  pub body: String,
  pub at: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullResult {
  pub items: Vec<PulledItem>,
  pub seq: u64,
  #[serde(default)]
  pub more: bool,
  #[serde(default)]
  pub now: u64,
  #[serde(default)]
  pub live_version: u64,
  #[serde(default)]
  pub live: Vec<LiveEntry>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Hello {
  pub now: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct FileParts {
  #[serde(default)]
  pub have: Vec<usize>,
  #[serde(default)]
  pub total: usize,
}

/// 怎么到中转那里
#[derive(Clone)]
pub enum Door {
  /// 用户自己的网址
  Web(reqwest::Client),
  /// 同一个 WiFi 里的电脑
  Lan(Arc<LanDoor>),
  /// 这台电脑自己就是
  Here(Arc<Room>),
}

impl Door {
  pub fn to(link: &ChatLink) -> Result<Self, String> {
    if link.is_lan() {
      let addr = crate::lan_link::parse_url(&link.url).ok_or("电脑的地址不对，请重新扫码")?;
      return Ok(Self::Lan(Arc::new(LanDoor::new(link.lan_psk(), addr))));
    }
    crate::platform::new_reqwest_client_builder()
      .user_agent("Yizhuo")
      .redirect(reqwest::redirect::Policy::none())
      .connect_timeout(Duration::from_secs(12))
      .timeout(Duration::from_secs(CALL_SECS))
      .build()
      .map(Self::Web)
      .map_err(|e| format!("网络组件没准备好：{e}"))
  }
}

#[derive(Clone)]
pub struct RelayClient {
  link: ChatLink,
  door: Door,
  dev: String,
}

impl RelayClient {
  pub fn new(link: ChatLink, dev: &str, door: Door) -> Self {
    Self { link, door, dev: dev.to_string() }
  }

  async fn over_web(&self, http: &reqwest::Client, method: &str, path: &str, body: Vec<u8>) -> Result<(u16, Vec<u8>), LinkError> {
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| LinkError::Other(e.to_string()))?;
    let get = method == reqwest::Method::GET;
    let mut request = http.request(method, format!("{}{path}", self.link.url)).bearer_auth(self.link.token());
    if !get {
      request = request.body(body);
    }
    let response = request.send().await.map_err(|e| LinkError::Offline(e.without_url().to_string()))?;
    let status = response.status().as_u16();
    let bytes = response.bytes().await.map_err(|e| LinkError::Offline(e.without_url().to_string()))?;
    Ok((status, bytes.to_vec()))
  }

  async fn send(&self, method: &str, path: &str, body: Option<Vec<u8>>) -> Result<Vec<u8>, LinkError> {
    let body = body.unwrap_or_default();
    let (status, bytes) = match &self.door {
      Door::Web(http) => self.over_web(http, method, path, body).await?,
      Door::Lan(lan) => lan.call(method, path, &body, Duration::from_secs(CALL_SECS)).await?,
      Door::Here(room) => room.handle(method, path, &body).await,
    };
    if (200..300).contains(&status) {
      return Ok(bytes);
    }
    // 中转自己的回答都带 error；别的多半是地址填错，或者 Cloudflare 自己的提示页
    let reason = serde_json::from_slice::<serde_json::Value>(&bytes)
      .ok()
      .and_then(|v| v.get("error")?.as_str().map(str::to_string));
    Err(match (status, reason.as_deref()) {
      (403, Some("taken")) => LinkError::Taken,
      (404, Some("empty")) => LinkError::Empty,
      (404, Some("gone")) => LinkError::Other("gone".to_string()),
      (429, _) => LinkError::Busy,
      (_, None) if String::from_utf8_lossy(&bytes).contains("1027") => LinkError::Busy,
      (500.., _) => LinkError::Offline(format!("HTTP {status}")),
      (_, None) => LinkError::Other("这个地址不是一桌的中转，请检查有没有填错".to_string()),
      (_, Some(why)) => LinkError::Other(format!("中转没收下（{status} {why}）")),
    })
  }

  async fn json<T: DeserializeOwned>(
    &self,
    method: &str,
    path: &str,
    body: Option<serde_json::Value>,
  ) -> Result<T, LinkError> {
    let bytes = self.send(method, path, body.map(|b| b.to_string().into_bytes())).await?;
    serde_json::from_slice(&bytes).map_err(|_| LinkError::Other("这个地址不是一桌的中转，请检查有没有填错".to_string()))
  }

  pub async fn hello(&self, claim: bool) -> Result<Hello, LinkError> {
    self.json("POST", "/v1/hello", Some(serde_json::json!({ "claim": claim }))).await
  }

  pub async fn push(&self, items: &[PushItem]) -> Result<PushResult, LinkError> {
    self
      .json("POST", "/v1/push", Some(serde_json::json!({ "dev": self.dev, "items": items })))
      .await
  }

  pub async fn pull(&self, since: u64, live: u64, wait: bool) -> Result<PullResult, LinkError> {
    let wait = if wait { POLL_SECS } else { 0 };
    let path = format!("/v1/pull?dev={}&since={since}&live={live}&wait={wait}", self.dev);
    self.json("GET", &path, None).await
  }

  pub async fn live(&self, body: &str) -> Result<(), LinkError> {
    let body = serde_json::json!({ "dev": self.dev, "body": body });
    self.json::<serde_json::Value>("POST", "/v1/live", Some(body)).await.map(|_| ())
  }

  pub async fn reset(&self) -> Result<(), LinkError> {
    self.send("POST", "/v1/reset", Some(Vec::new())).await.map(|_| ())
  }

  /// 已经传过的块不再传
  pub async fn put_file(&self, bytes: &[u8]) -> Result<String, LinkError> {
    let id = self.link.file_id(bytes);
    let total = bytes.len().div_ceil(CHUNK_BYTES).max(1);
    let there: FileParts = self.json("GET", &format!("/v1/blob/{id}"), None).await?;
    for (n, chunk) in bytes.chunks(CHUNK_BYTES).enumerate() {
      if there.have.contains(&n) {
        continue;
      }
      let sealed = self.link.seal_bytes(&format!("{id}:{n}:{total}"), chunk).map_err(LinkError::Other)?;
      self.send("PUT", &format!("/v1/blob/{id}/{n}/{total}"), Some(sealed)).await?;
    }
    Ok(id)
  }

  /// None：中转上没有（还没传完，或者太久被清掉了）
  pub async fn get_file(&self, id: &str) -> Result<Option<Vec<u8>>, LinkError> {
    let parts: FileParts = self.json("GET", &format!("/v1/blob/{id}"), None).await?;
    if parts.total == 0 || parts.have.len() < parts.total {
      return Ok(None);
    }
    let mut out = Vec::new();
    for n in 0..parts.total {
      let sealed = match self.send("GET", &format!("/v1/blob/{id}/{n}"), None).await {
        Err(LinkError::Other(why)) if why == "gone" => return Ok(None),
        other => other?,
      };
      out.extend(self.link.open_bytes(&format!("{id}:{n}:{}", parts.total), &sealed).map_err(LinkError::Other)?);
    }
    if self.link.file_id(&out) != id {
      return Err(LinkError::Other("传来的文件不完整".to_string()));
    }
    Ok(Some(out))
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn code_round_trips_and_only_the_same_code_opens_it() {
    let link = ChatLink::create("relay.example.workers.dev/").unwrap();
    assert_eq!(link.url, "https://relay.example.workers.dev");
    let again = ChatLink::parse(&format!(" {}\n", link.code())).unwrap();
    assert_eq!(again, link);
    let id = link.opaque_id("gm:g:m");
    let body = link.seal(&id, &"明天几点").unwrap();
    assert!(!body.contains("明天"));
    assert_eq!(again.open::<String>(&id, &body).unwrap(), "明天几点");
    assert!(again.open::<String>(&link.opaque_id("gm:g:n"), &body).is_err(), "不能把一条消息冒充成另一条");
    let other = ChatLink::create("https://relay.example.workers.dev").unwrap();
    assert!(other.open::<String>(&id, &body).is_err());
    assert_ne!(other.opaque_id("gm:g:m"), id);
    assert!(!format!("{link:?}").contains(&B64URL.encode(link.key)), "日志里不能带口令");
  }

  #[test]
  fn refuses_odd_addresses_and_codes() {
    assert!(clean_url("http://example.com").is_err());
    assert!(clean_url("http://192.168.1.8:8790/").is_ok());
    assert!(clean_url("").is_err());
    assert!(ChatLink::parse("https://example.com").is_err());
    assert!(ChatLink::parse("yizhuo://link?u=aGk&k=short").is_err());
    let lan = ChatLink::create_lan("192.168.1.8:47813".parse().unwrap());
    assert!(lan.is_lan());
    let moved = ChatLink::parse(&lan.at("lan://192.168.1.9:47813".to_string()).code()).unwrap();
    assert!(moved.same_key(&lan) && moved != lan && moved.lan_psk() == lan.lan_psk());
    assert!(clean_url("lan://8.8.8.8:80").is_err());
  }
}
