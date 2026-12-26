//! 一桌：手机扫电脑上的码，在同一个 WiFi 里直接连上，聊天和登录一起带过去。
//!
//! 二维码只能用一次，三分钟过期。扫了以后电脑上会显示是哪台设备，点了「连接」才开始给。
//! 登录只在这条加密的直连里给一次，绝不放进中转，也不写日志。
//! 电脑自己的登录原样不动：ChatGPT 能自动续期的那把钥匙一用就换新，两台都拿着会互相挤掉，所以不给手机。

use super::*;
use crate::chat_link::ChatLink;
use crate::lan_link::{Channel, Ticket, OFFER_SECS};
use crate::protocol_dot::DotOAuthCredentials;
use std::sync::Mutex as StdMutex;
use std::time::Duration;
use tokio::sync::oneshot;

/// 登录是从扫码来的，导入时不用弹「同步完成」那一长串
pub(super) const PAIR_SOURCE: &str = "yizhuo-pair";
const ANSWER_SECS: u64 = 120;
const MAX_GIFT: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairView {
  /// 这台是出二维码的（电脑），还是去扫的（手机）
  pub host: bool,
  /// waiting 等扫码、asking 等电脑上点连接、moving 正在搬、done、failed、expired
  pub state: String,
  pub device: String,
  pub platform: String,
  pub digits: String,
  pub accounts: Vec<PairAccount>,
  pub left: Vec<PairLeft>,
  pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairAccount {
  /// 手机上的编号
  pub key: AccountKey,
  pub name: String,
  /// 手机上本来就登录着，没动它
  pub had: bool,
}

/// 没带过去的
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairLeft {
  pub name: String,
  /// 只能在电脑上用（Claude、Grok）；不然就是电脑上也没登录
  pub computer_only: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairOffer {
  pub code: String,
  pub svg: String,
  pub secs: u64,
}

// 下面这些是两台之间说的话。带登录的故意不能打印
#[derive(Serialize, Deserialize)]
struct PairHello {
  name: String,
  platform: String,
}

#[derive(Default, Serialize, Deserialize)]
struct PairGift {
  ok: bool,
  #[serde(default)]
  why: String,
  #[serde(default)]
  link: String,
  #[serde(default)]
  logins: Vec<PairLogin>,
  #[serde(default)]
  left: Vec<PairLeft>,
}

#[derive(Serialize, Deserialize)]
struct PairThanks {
  accounts: Vec<PairAccount>,
  #[serde(default)]
  error: Option<String>,
}

/// 一个号要带走的，只有这些。代理、设置、额度都不带
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct PairLogin {
  p: ProviderId,
  u: String,
  name: String,
  #[serde(default)]
  auto: bool,
  #[serde(default)]
  mail: Option<String>,
  #[serde(default)]
  born: u64,
  #[serde(default)]
  at: u64,
  #[serde(default)]
  light: bool,
  #[serde(default)]
  cookies: Vec<platform::ImportedCookieSpec>,
  #[serde(default)]
  dot: Option<DotOAuthCredentials>,
}

#[derive(Default)]
pub(super) struct Pairing {
  stop: StdMutex<Option<oneshot::Sender<()>>>,
  decide: StdMutex<Option<oneshot::Sender<bool>>>,
  /// 测试里没有真的浏览器，登录从这里拿、放到这里
  #[cfg(test)]
  pub(super) fake: StdMutex<Vec<PairLogin>>,
}

fn put<T>(slot: &StdMutex<Option<T>>, value: Option<T>) -> Option<T> {
  std::mem::replace(&mut *slot.lock().unwrap_or_else(|e| e.into_inner()), value)
}

/// 对面报的名字只拿来看，别让它带奇怪的字符
fn plain_name(raw: &str) -> String {
  raw.chars().filter(|c| !c.is_control()).take(40).collect::<String>().trim().to_string()
}

fn can_carry(provider: &ProviderId) -> bool {
  !provider.is_external()
    && !provider.is_custom()
    && !provider.is_cue()
    && resolve_provider(provider).is_some_and(|spec| spec.info.enabled)
}

/// 续期用的钥匙留在电脑上：它用一次就换新的，手机先用掉，电脑就会掉线
fn without_renewal(creds: DotOAuthCredentials) -> DotOAuthCredentials {
  DotOAuthCredentials { refresh_token: None, id_token: None, ..creds }
}

/// 只收这个平台自己的 cookie
fn belongs(domain: &str, hosts: &[String]) -> bool {
  let domain = domain.trim().trim_start_matches('.').to_ascii_lowercase();
  !domain.is_empty()
    && hosts.iter().any(|h| {
      let host = h.trim().trim_start_matches('.').to_ascii_lowercase();
      !host.is_empty() && (domain == host || domain.ends_with(&format!(".{host}")))
    })
}

impl PairView {
  fn failed(host: bool, why: impl Into<String>) -> Self {
    Self { host, state: "failed".to_string(), error: Some(why.into()), ..Default::default() }
  }
}

impl SessionManager {
  async fn say_pair(&self, app: Option<&AppHandle>, view: Option<PairView>) {
    self.inner.lock().await.chat_sync.pair = view;
    if let Some(app) = app {
      self.emit_current_snapshot(app).await;
    }
  }

  async fn not_moving(&self) -> Result<(), String> {
    let moving = self.inner.lock().await.chat_sync.pair.as_ref().is_some_and(|p| p.state == "moving");
    if moving { Err("正在搬聊天和登录，等它完成再连别的设备".to_string()) } else { Ok(()) }
  }

  fn arm_pair(&self) -> oneshot::Receiver<()> {
    let (stop, stopped) = oneshot::channel();
    // 换掉旧的，旧的那次自己就停了
    put(&self.chat_sync.pairing.stop, Some(stop));
    put(&self.chat_sync.pairing.decide, None);
    stopped
  }

  /// 电脑：出一张新的二维码
  pub async fn chat_pair_open(self: &Arc<Self>, app: Option<AppHandle>, with_logins: bool) -> Result<PairOffer, String> {
    if cfg!(mobile) {
      return Err("请在电脑上点「连手机」，再用这台手机扫".to_string());
    }
    self.not_moving().await?;
    let ip = self.pair_ip().ok_or("这台电脑还没连上网络。先连 WiFi 或插网线，再点「连手机」")?;
    let stopped = self.arm_pair();
    let (ticket, seen) = self.chat_sync.host.offer(ip)?;
    let code = ticket.code();
    let svg = crate::sync_bundle::render_qr_svg(&code)?;
    self.say_pair(app.as_ref(), Some(PairView { host: true, state: "waiting".to_string(), ..Default::default() })).await;
    let mgr = Arc::clone(self);
    tauri::async_runtime::spawn(async move {
      let work = async {
        let Ok(Ok(channel)) = tokio::time::timeout(Duration::from_secs(OFFER_SECS), seen).await else {
          return PairView { host: true, state: "expired".to_string(), ..Default::default() };
        };
        mgr.pair_as_host(app.as_ref(), channel, ip, with_logins).await.unwrap_or_else(|why| PairView::failed(true, why))
      };
      tokio::select! {
        // 换了新的二维码时两边会同时到，先认「停」，不然会把新的那张也撤掉
        biased;
        _ = stopped => {}
        view = work => {
          mgr.chat_sync.host.drop_offer();
          mgr.say_pair(app.as_ref(), Some(view)).await;
        }
      }
    });
    Ok(PairOffer { code, svg, secs: OFFER_SECS })
  }

  fn pair_ip(&self) -> Option<std::net::Ipv4Addr> {
    #[cfg(test)]
    return Some(std::net::Ipv4Addr::LOCALHOST);
    #[cfg(not(test))]
    crate::sync_bundle::detect_lan_ipv4()
  }

  async fn pair_as_host(
    self: &Arc<Self>,
    app: Option<&AppHandle>,
    mut channel: Channel,
    ip: std::net::Ipv4Addr,
    with_logins: bool,
  ) -> Result<PairView, String> {
    let lost = "手机那边断开了，再扫一次就行";
    let hello = tokio::time::timeout(Duration::from_secs(10), channel.recv(4096)).await.ok().and_then(Result::ok);
    let hello: PairHello = hello.and_then(|raw| serde_json::from_slice(&raw).ok()).ok_or(lost)?;
    let mut view = PairView {
      host: true,
      state: "asking".to_string(),
      device: plain_name(&hello.name),
      platform: plain_name(&hello.platform),
      digits: channel.digits.clone(),
      ..Default::default()
    };
    let (decide, decided) = oneshot::channel();
    put(&self.chat_sync.pairing.decide, Some(decide));
    self.say_pair(app, Some(view.clone())).await;
    let yes = tokio::select! {
      answer = tokio::time::timeout(Duration::from_secs(ANSWER_SECS), decided) => matches!(answer, Ok(Ok(true))),
      _ = channel.gone() => return Err(lost.to_string()),
    };
    if !yes {
      let no = PairGift { why: "电脑上没有同意这次连接".to_string(), ..Default::default() };
      let _ = channel.send(&serde_json::to_vec(&no).unwrap_or_default()).await;
      channel.finish().await;
      return Err("没有连接。要连的话，重新扫一次".to_string());
    }
    // 从这里开始不能半路停
    put(&self.chat_sync.pairing.stop, None).map(std::mem::forget);
    view.state = "moving".to_string();
    self.say_pair(app, Some(view.clone())).await;
    let gift = match self.pack_gift(app, ip, with_logins).await {
      Ok(gift) => gift,
      Err(why) => {
        let no = PairGift { why: format!("电脑那边没准备好：{why}"), ..Default::default() };
        let _ = channel.send(&serde_json::to_vec(&no).unwrap_or_default()).await;
        channel.finish().await;
        return Err(why);
      }
    };
    let raw = serde_json::to_vec(&gift).map_err(|e| e.to_string())?;
    channel.send(&raw).await.map_err(|_| lost)?;
    let thanks = tokio::time::timeout(Duration::from_secs(90), channel.recv(1_000_000)).await.ok().and_then(Result::ok);
    let thanks: PairThanks = thanks.and_then(|raw| serde_json::from_slice(&raw).ok()).ok_or(lost)?;
    if let Some(why) = thanks.error {
      return Err(format!("手机那边没连好：{}", why.chars().take(200).collect::<String>()));
    }
    view.state = "done".to_string();
    view.accounts = thanks.accounts;
    view.left = gift.left;
    Ok(view)
  }

  async fn pack_gift(self: &Arc<Self>, app: Option<&AppHandle>, ip: std::net::Ipv4Addr, with_logins: bool) -> Result<PairGift, String> {
    if !self.chat_sync.linked() {
      self.begin_chat_host(ip).await?;
      self.start_chat_sync(app.cloned());
    }
    let mut link = self.chat_sync.link().ok_or("还没开始同步")?;
    if let Some(port) = self.chat_sync.host.port().filter(|_| self.chat_sync.is_host()) {
      // 电脑的地址可能变过，给手机现在这个
      link = link.at(crate::lan_link::url_of((ip, port).into()));
    }
    let (logins, left) = if with_logins { self.pack_logins(app).await? } else { Default::default() };
    Ok(PairGift { ok: true, why: String::new(), link: link.code(), logins, left })
  }

  async fn pack_logins(&self, app: Option<&AppHandle>) -> Result<(Vec<PairLogin>, Vec<PairLeft>), String> {
    let (keys, mut left) = {
      let locked = self.inner.lock().await;
      let keys: Vec<String> = locked
        .store
        .accounts
        .iter()
        .filter(|a| can_carry(&a.provider_id))
        .map(|a| format!("{}:{}", a.provider_id.as_str(), a.uuid))
        .collect();
      let left: Vec<PairLeft> = locked
        .store
        .external_agents
        .iter()
        .map(|e| PairLeft { name: e.name.clone(), computer_only: true })
        .collect();
      (keys, left)
    };
    if keys.is_empty() {
      return Ok((Vec::new(), left));
    }
    let Some(app) = app else {
      #[cfg(test)]
      return Ok((self.chat_sync.pairing.fake.lock().unwrap().clone(), left));
      #[cfg(not(test))]
      return Err("窗口还没准备好".to_string());
    };
    let (payload, _) = self.build_sync_bundle_payload(app, false, Some(&keys), false, false, true).await?;
    let mut cookies = payload.account_cookies;
    let mut dots = payload.dot_oauth_credentials;
    let mut logins = Vec::new();
    for acc in payload.accounts {
      let key = format!("{}:{}", acc.provider_id.as_str(), acc.uuid);
      let cookies = cookies.remove(&key).unwrap_or_default();
      let dot = dots.remove(&key).map(without_renewal);
      if acc.auth_state == AuthState::LoggedOut || (cookies.is_empty() && dot.is_none()) {
        left.push(PairLeft { name: acc.alias, computer_only: false });
        continue;
      }
      logins.push(PairLogin {
        p: acc.provider_id,
        u: acc.uuid,
        name: acc.alias,
        auto: acc.auto_alias,
        mail: acc.account_email,
        born: acc.created_at_ms,
        at: acc.auth_updated_at_ms,
        light: acc.lightweight_chat,
        cookies,
        dot,
      });
    }
    Ok((logins, left))
  }

  /// 电脑上点了「连接」或者「不是我的」
  pub fn chat_pair_answer(&self, yes: bool) -> Result<(), String> {
    let decide = put(&self.chat_sync.pairing.decide, None).ok_or("手机那边已经断开了，再扫一次就行")?;
    decide.send(yes).map_err(|_| "手机那边已经断开了，再扫一次就行".to_string())
  }

  /// 关掉窗口、取消。已经在搬的不会半路停
  pub async fn chat_pair_close(&self, app: Option<&AppHandle>) {
    if self.inner.lock().await.chat_sync.pair.as_ref().is_some_and(|p| p.state == "moving") {
      return;
    }
    put(&self.chat_sync.pairing.stop, None);
    put(&self.chat_sync.pairing.decide, None);
    self.chat_sync.host.drop_offer();
    self.say_pair(app, None).await;
  }

  /// 手机：扫到了电脑上的码
  pub(super) async fn chat_pair_join(self: &Arc<Self>, app: Option<AppHandle>, code: &str) -> Result<ManagerSnapshot, String> {
    let ticket = Ticket::parse(code)?;
    self.not_moving().await?;
    #[cfg(mobile)]
    if let Some(app) = app.as_ref() {
      if !platform::mobile::ensure_local_network_permission(app).await? {
        return Err("要允许一桌访问本地网络，才能连上电脑".to_string());
      }
    }
    let stopped = self.arm_pair();
    self.say_pair(app.as_ref(), Some(PairView { state: "waiting".to_string(), ..Default::default() })).await;
    let mgr = Arc::clone(self);
    tauri::async_runtime::spawn(async move {
      tokio::select! {
        biased;
        _ = stopped => {}
        done = mgr.pair_as_guest(&app, ticket) => {
          let view = done.unwrap_or_else(|why| PairView::failed(false, why));
          mgr.say_pair(app.as_ref(), Some(view)).await;
        }
      }
    });
    Ok(self.get_snapshot().await)
  }

  async fn pair_as_guest(self: &Arc<Self>, app: &Option<AppHandle>, ticket: Ticket) -> Result<PairView, String> {
    let lost = "和电脑的连接断了，请在电脑上换一张新的二维码再扫";
    let mut channel = ticket.open().await.map_err(|_| {
      if cfg!(target_os = "ios") {
        return "连不上电脑。看看手机和电脑是不是同一个 WiFi、二维码有没有过期；再到 iPhone 的「设置」里找到一桌，打开「本地网络」".to_string();
      }
      "连不上电脑。看看手机和电脑是不是同一个 WiFi、二维码有没有过期；电脑弹窗问要不要允许一桌联网时，点「允许」".to_string()
    })?;
    let hello = PairHello {
      name: crate::self_hosted_sync::default_device_name(),
      platform: platform::current_platform_name().to_string(),
    };
    channel.send(&serde_json::to_vec(&hello).unwrap_or_default()).await.map_err(|_| lost)?;
    let mut view = PairView { state: "asking".to_string(), digits: channel.digits.clone(), ..Default::default() };
    self.say_pair(app.as_ref(), Some(view.clone())).await;
    // 电脑点了以后，十几个号的登录要一个个取出来，多等一会儿
    let raw = tokio::time::timeout(Duration::from_secs(ANSWER_SECS + 180), channel.recv(MAX_GIFT)).await;
    let raw = raw.map_err(|_| lost)?.map_err(|_| lost)?;
    let gift: PairGift = serde_json::from_slice(&raw).map_err(|_| "电脑给的内容读不懂，请把两边都更新到最新版")?;
    if !gift.ok {
      return Err(gift.why.chars().take(200).collect());
    }
    put(&self.chat_sync.pairing.stop, None).map(std::mem::forget);
    view.state = "moving".to_string();
    self.say_pair(app.as_ref(), Some(view.clone())).await;
    // 先放登录再接聊天，群里的号才对得上
    let done = async {
      let link = ChatLink::parse(&gift.link)?;
      let accounts = self.take_logins(app.as_ref(), gift.logins).await?;
      self.begin_chat_guest(app.clone(), link).await?;
      Ok::<_, String>(accounts)
    }
    .await;
    let thanks = match &done {
      Ok(accounts) => PairThanks { accounts: accounts.clone(), error: None },
      Err(why) => PairThanks { accounts: Vec::new(), error: Some(why.clone()) },
    };
    if channel.send(&serde_json::to_vec(&thanks).unwrap_or_default()).await.is_ok() {
      channel.finish().await;
    }
    view.accounts = done?;
    view.left = gift.left;
    view.state = "done".to_string();
    Ok(view)
  }

  /// 手机上已经登录着的号不动；邮箱一样的算同一个号
  async fn take_logins(self: &Arc<Self>, app: Option<&AppHandle>, logins: Vec<PairLogin>) -> Result<Vec<PairAccount>, String> {
    let mut payload = crate::sync_bundle::SyncBundlePayload {
      schema_version: 1,
      exported_at_ms: now_ms(),
      source_platform: PAIR_SOURCE.to_string(),
      accounts: Vec::new(),
      account_cookies: Default::default(),
      dot_oauth_credentials: Default::default(),
      group_chats: Vec::new(),
      external_agents: Vec::new(),
      cue_direct_chats: Vec::new(),
      custom_providers: Vec::new(),
      prompt_templates: Vec::new(),
      notes: Vec::new(),
      proxy_pools: Vec::new(),
      provider_order: Vec::new(),
      app_config: None,
    };
    let mut out: Vec<PairAccount> = Vec::new();
    {
      let locked = self.inner.lock().await;
      for one in logins {
        let (true, Some(uuid), Some(spec)) = (can_carry(&one.p), normalize_uuid(&one.u), resolve_provider(&one.p)) else {
          continue;
        };
        let same_mail = |a: &&AccountRecord| {
          let mails = a.account_email.as_deref().zip(one.mail.as_deref());
          a.provider_id == one.p && mails.is_some_and(|(x, y)| !x.trim().is_empty() && x.trim().eq_ignore_ascii_case(y.trim()))
        };
        let mine = locked
          .store
          .accounts
          .iter()
          .find(|a| a.provider_id == one.p && a.uuid == uuid)
          .or_else(|| locked.store.accounts.iter().find(same_mail));
        let key = AccountKey { provider_id: one.p.clone(), uuid: mine.map_or(uuid, |a| a.uuid.clone()) };
        if out.iter().any(|a| a.key == key) {
          continue;
        }
        let had = mine.is_some_and(|a| a.auth_state == AuthState::Authenticated);
        out.push(PairAccount { key: key.clone(), name: plain_name(&one.name), had });
        if had {
          continue;
        }
        let record = serde_json::json!({
          "providerId": one.p, "uuid": key.uuid, "alias": plain_name(&one.name), "autoAlias": one.auto,
          "accountEmail": one.mail, "createdAtMs": one.born, "authUpdatedAtMs": one.at, "lightweightChat": one.light,
        });
        let mut record: AccountRecord = serde_json::from_value(record).map_err(|e| format!("这个号的资料读不懂：{e}"))?;
        record.auth_state = AuthState::Authenticated;
        let id = format!("{}:{}", key.provider_id.as_str(), key.uuid);
        let hosts = spec.cookie_hosts();
        let cookies: Vec<_> = one.cookies.into_iter().filter(|c| belongs(&c.domain, &hosts)).collect();
        if !cookies.is_empty() {
          payload.account_cookies.insert(id.clone(), cookies);
        }
        if let Some(dot) = one.dot.filter(|_| key.provider_id.is_dot()) {
          payload.dot_oauth_credentials.insert(id, dot);
        }
        payload.accounts.push(record);
      }
    }
    if payload.accounts.is_empty() {
      return Ok(out);
    }
    match app {
      Some(app) => {
        self.apply_sync_bundle(app, payload, false, false, true).await?;
      }
      None => {
        let mut locked = self.inner.lock().await;
        locked.store.accounts.extend(payload.accounts);
        locked.persist()?;
      }
    }
    Ok(out)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::session_manager::tests::make_test_account;

  fn uuid(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
  }

  async fn device(accounts: &[(u32, &str, Option<&str>, AuthState)]) -> Arc<SessionManager> {
    let dir = std::env::temp_dir().join(format!("yizhuo-pair-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let mgr = Arc::new(SessionManager::new(dir));
    let mut locked = mgr.inner.lock().await;
    for (n, name, mail, state) in accounts {
      let mut acc = make_test_account(ProviderId::muse(), &uuid(*n), name);
      acc.account_email = mail.map(str::to_string);
      acc.auth_state = *state;
      acc.proxy_url = Some("socks5://user:SECRET-PROXY@10.0.0.1:1080".to_string());
      locked.store.accounts.push(acc);
    }
    locked.persist().unwrap();
    drop(locked);
    mgr
  }

  fn login(n: u32, name: &str, mail: Option<&str>) -> PairLogin {
    let cookie = |domain: &str| platform::ImportedCookieSpec {
      name: "sess".to_string(),
      value: "SECRET-COOKIE".to_string(),
      domain: domain.to_string(),
      path: "/".to_string(),
      secure: true,
      http_only: true,
      same_site: None,
      max_age_secs: None,
    };
    PairLogin {
      p: ProviderId::muse(),
      u: uuid(n),
      name: name.to_string(),
      auto: false,
      mail: mail.map(str::to_string),
      born: 5,
      at: 9,
      light: true,
      cookies: vec![cookie(".meta.ai"), cookie("evil.example")],
      dot: None,
    }
  }

  async fn pair(mgr: &SessionManager) -> PairView {
    mgr.inner.lock().await.chat_sync.pair.clone().unwrap_or_default()
  }

  async fn until(mgr: &SessionManager, state: &str) -> PairView {
    for _ in 0..200 {
      let view = pair(mgr).await;
      if view.state == state {
        return view;
      }
      tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("等不到 {state}，现在是 {:?}", pair(mgr).await);
  }

  async fn add_group(mgr: &SessionManager, text: &str) {
    let mut group: GroupChatRecord = serde_json::from_value(serde_json::json!({
      "id": "group-aaaaaaaaaaaaaaaa", "name": "周末去哪", "createdAtMs": 1, "updatedAtMs": 1,
      "members": [{ "providerId": "muse", "uuid": uuid(1) }], "messages": [],
    }))
    .unwrap();
    group.messages.push(
      serde_json::from_value(serde_json::json!({
        "id": "msg-1", "role": "user", "senderName": "我", "content": text, "createdAtMs": 2, "status": "done",
      }))
      .unwrap(),
    );
    let mut locked = mgr.inner.lock().await;
    locked.store.group_chats.push(group);
    locked.persist().unwrap();
  }

  async fn say(mgr: &SessionManager) -> Vec<String> {
    let locked = mgr.inner.lock().await;
    locked.store.group_chats.iter().flat_map(|g| &g.messages).map(|m| m.content.clone()).collect()
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn scan_confirm_then_chats_and_logins_arrive() {
    let pc = device(&[
      (1, "小缪", Some("a@example.com"), AuthState::Authenticated),
      (2, "阿二", Some("b@example.com"), AuthState::Authenticated),
      (3, "老三", None, AuthState::Authenticated),
    ])
    .await;
    // 手机上：第二个号换了编号但登录着，第三个没有
    let phone = device(&[(12, "手机上的阿二", Some("B@example.com"), AuthState::Authenticated)]).await;
    add_group(&pc, "电脑上问的").await;
    let img = |n: usize| Some(format!("data:image/png;base64,iVBORw0KGgo{n}"));
    for (n, acc) in pc.inner.lock().await.store.accounts.iter_mut().enumerate() {
      acc.avatar_url = img(n);
    }
    *pc.chat_sync.pairing.fake.lock().unwrap() =
      vec![login(1, "小缪", Some("a@example.com")), login(2, "阿二", Some("b@example.com")), login(3, "老三", None)];

    // 连着换几张，只有最后一张有用，而且一直等着
    for _ in 0..20 {
      pc.chat_pair_open(None, true).await.unwrap();
    }
    let offer = pc.chat_pair_open(None, true).await.unwrap();
    assert!(offer.svg.contains("<svg"));
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(pair(&pc).await.state, "waiting");
    phone.chat_sync_join(None, &offer.code).await.unwrap();
    let asking = until(&pc, "asking").await;
    assert_eq!(asking.digits, until(&phone, "asking").await.digits);
    assert!(!asking.device.is_empty());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(phone.inner.lock().await.store.accounts.len(), 1, "电脑没点之前什么都不给");
    assert!(!pc.chat_sync.linked() && !phone.chat_sync.linked());

    pc.chat_pair_answer(true).unwrap();
    let done = until(&phone, "done").await;
    assert_eq!(done.accounts.iter().map(|a| a.had).collect::<Vec<_>>(), [false, true, false]);
    assert_eq!(until(&pc, "done").await.accounts.len(), 3);
    {
      let locked = phone.inner.lock().await;
      let names: Vec<_> = locked.store.accounts.iter().map(|a| a.alias.as_str()).collect();
      assert_eq!(names, ["手机上的阿二", "小缪", "老三"], "手机上登录着的不动");
      assert!(locked.store.accounts[1].proxy_url.is_none(), "代理不带");
      assert!(locked.chat_sync.lan && !locked.chat_sync.host);
    }
    assert!(pc.inner.lock().await.chat_sync.host);

    // 聊天自己过去，之后两边都能接着聊
    for _ in 0..100 {
      if !say(&phone).await.is_empty() {
        break;
      }
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(say(&phone).await, ["电脑上问的"]);
    // 头像跟着过去：手机上本来就登录着的那个也补上
    let faces = async || phone.inner.lock().await.store.accounts.iter().map(|a| a.avatar_url.clone()).collect::<Vec<_>>();
    for _ in 0..100 {
      if faces().await.iter().all(Option::is_some) {
        break;
      }
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(faces().await, [img(1), img(0), img(2)]);
    {
      let mut locked = phone.inner.lock().await;
      let mut m = locked.store.group_chats[0].messages[0].clone();
      m.id = "msg-2".to_string();
      m.content = "手机上接着问".to_string();
      m.created_at_ms = 3;
      locked.store.group_chats[0].messages.push(m);
      locked.persist().unwrap();
    }
    for _ in 0..100 {
      if say(&pc).await.len() > 1 {
        break;
      }
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(say(&pc).await, ["电脑上问的", "手机上接着问"]);

    // 电脑上替手机存的东西里，看不到聊天，更没有登录
    let dir = pc.inner.lock().await.app_data_dir.clone();
    let mut raw = Vec::new();
    for name in ["chat_room.db", "chat_room.db-wal", "chat_sync.db", "chat_sync.db-wal"] {
      raw.extend(std::fs::read(dir.join(name)).unwrap_or_default());
    }
    assert!(!raw.is_empty());
    let has = |what: &str| raw.windows(what.len()).any(|w| w == what.as_bytes());
    assert!(!has("SECRET-") && !has("电脑上问的") && !has("@example.com"));

    // 电脑断开，手机也知道；聊天都还在
    pc.chat_sync_leave(true).await.unwrap();
    for _ in 0..100 {
      if !phone.chat_sync.linked() {
        break;
      }
      tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(!phone.chat_sync.linked() && !pc.chat_sync.linked());
    assert!(pc.inner.lock().await.chat_sync.error.is_none());
    assert_eq!(say(&phone).await.len(), 2);
  }

  #[tokio::test(flavor = "multi_thread")]
  async fn saying_no_gives_nothing() {
    let pc = device(&[(1, "小缪", None, AuthState::Authenticated)]).await;
    let phone = device(&[]).await;
    *pc.chat_sync.pairing.fake.lock().unwrap() = vec![login(1, "小缪", None)];
    let offer = pc.chat_pair_open(None, true).await.unwrap();
    phone.chat_sync_join(None, &offer.code).await.unwrap();
    until(&pc, "asking").await;
    pc.chat_pair_answer(false).unwrap();
    assert!(until(&phone, "failed").await.error.unwrap().contains("没有同意"));
    until(&pc, "failed").await;
    assert!(phone.inner.lock().await.store.accounts.is_empty());
    assert!(!pc.chat_sync.linked() && !phone.chat_sync.linked());
    assert_eq!(pc.chat_sync.host.port(), None);
    assert!(pc.chat_pair_answer(true).is_err());

    // 关掉窗口，码马上作废
    let offer = pc.chat_pair_open(None, true).await.unwrap();
    pc.chat_pair_close(None).await;
    phone.chat_sync_join(None, &offer.code).await.unwrap();
    until(&phone, "failed").await;
  }

  #[test]
  fn only_that_sites_own_cookies() {
    let hosts = vec!["meta.ai".to_string(), ".facebook.com".to_string()];
    assert!(belongs(".meta.ai", &hosts) && belongs("www.facebook.com", &hosts));
    assert!(!belongs("notmeta.ai", &hosts) && !belongs("", &hosts));
  }

  #[test]
  fn chatgpt_renewal_key_stays_on_the_computer() {
    let creds: DotOAuthCredentials =
      serde_json::from_value(serde_json::json!({ "accessToken": "AT", "refreshToken": "RT", "idToken": "ID" })).unwrap();
    let sent = serde_json::to_string(&without_renewal(creds)).unwrap();
    assert!(sent.contains("AT") && !sent.contains("RT") && !sent.contains("ID"));
  }
}
