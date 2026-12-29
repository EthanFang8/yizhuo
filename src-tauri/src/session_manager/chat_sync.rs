//! 一桌：电脑和手机的聊天同步。
//!
//! 每件东西（一个群、一条消息）记着上次两边一致时的样子，和现在不一样的才发出去，
//! 所以断网、关机都不要紧，连上后自己补齐。
//!
//! 谁问的谁答：没答完的回答不发，另一台只看得到「电脑上谁正在答」，不会再问一遍。
//! 断线补答、额度用完换人、分段接力也都只在发起的那台上跑，它们的进度不同步。

use super::chat_wire::*;
use super::*;
use super::chat_pair::PairView;
use super::chat_quota::{drop_worn_out, has_number, has_quota, quota_to_say, take_quota};
use crate::chat_link::{ChatLink, Door, LinkError, PullResult, PulledItem, PushItem, PushResult, RelayClient, MAX_FILE_BYTES};
use crate::lan_link::LanHost;
use crate::lan_room::Room;
use rusqlite::{params, Connection};
use std::collections::BTreeMap;
use std::sync::MutexGuard;
use tokio::sync::Notify;

const BATCH_ITEMS: usize = 100;
const BATCH_BYTES: usize = 900_000;
/// 不用点开就先下好的文件，别太大，手机可能在用流量
const AUTO_FETCH_BYTES: u64 = 10 * 1024 * 1024;
const AUTO_FETCH_MS: u64 = 7 * 24 * 3_600_000;
/// 「谁正在答」多久没更新就不算数了
const BUSY_STALE_MS: u64 = 100_000;
const BUSY_AGAIN_MS: u64 = 45_000;
const GONE: &str = "gone";
/// 头像原图最大取多少；取不到的网址隔多久再试
const FACE_BYTES: usize = 4 * 1024 * 1024;
const FACE_AGAIN_MS: u64 = 15 * 60_000;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSyncView {
  pub linked: bool,
  pub url: String,
  /// connecting、ok、offline
  pub state: String,
  pub error: Option<String>,
  pub last_ok_ms: u64,
  pub devices: Vec<SyncDevice>,
  /// 别的设备上有、这台没登录或者还没对上的号
  pub others: Vec<SyncOther>,
  pub busy: Vec<SyncBusy>,
  /// 还没发出去的条数
  pub pending: usize,
  /// 这台的时间和标准时间差多少秒，差太多聊天顺序会乱
  pub clock_off_secs: i64,
  pub max_file_bytes: u64,
  /// 走的是同一个 WiFi，不是中转
  pub lan: bool,
  /// 这台电脑自己替手机存着消息
  pub host: bool,
  /// 正在扫码连接
  pub pair: Option<PairView>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncDevice {
  pub id: String,
  pub name: String,
  pub platform: String,
  pub current: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOther {
  pub key: AccountKey,
  pub name: String,
  pub device: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncBusy {
  #[serde(default)]
  pub device: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub group_id: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub account: Option<AccountKey>,
  pub name: String,
  /// 在等那台设备上的人点同意
  #[serde(default)]
  pub waiting: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
struct Entry {
  /// 上次一致时的样子；空的表示要重新发
  stamp: String,
  seq: u64,
  /// 群设置留一份原文，两边都改过时用来合并
  base: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Config {
  code: String,
  dev: String,
  /// 同一个 WiFi 时，这台就是中转，手机连的是这个端口
  #[serde(default, skip_serializing_if = "Option::is_none")]
  host: Option<u16>,
}

/// 同步用的小账本，单独一个文件，不和账号数据放在一起
struct Book {
  conn: Connection,
  config: Config,
  link: ChatLink,
  door: Door,
  cursor: u64,
  /// 以前的聊天都发过一遍了
  backfilled: bool,
  entries: HashMap<String, Entry>,
  devices: BTreeMap<String, WireDevice>,
  /// 用户自己说的：别的设备上的这个号，就是这台的那个号（None 是「不是同一个」）
  said: HashMap<AccountKey, Option<AccountKey>>,
  cleared: HashMap<String, u64>,
  /// 要告诉别的设备的删除。None 是把中转上的旧内容也清掉
  ops: BTreeMap<String, Option<Wire>>,
}

impl Book {
  fn path(dir: &Path) -> PathBuf {
    dir.join("chat_sync.db")
  }

  fn open(dir: &Path) -> Option<Self> {
    let path = Self::path(dir);
    if !path.exists() {
      return None;
    }
    let conn = Connection::open(path).ok()?;
    let kv = |k: &str| -> Option<String> {
      conn.query_row("SELECT v FROM kv WHERE k=?1", [k], |row| row.get(0)).ok()
    };
    let config: Config = serde_json::from_str(&kv("config")?).ok()?;
    let mut link = ChatLink::parse(&config.code).ok()?;
    // 电脑换过地址，上次是在这里找到它的
    if let Some(url) = kv("found").filter(|_| link.is_lan()) {
      link = link.at(url);
    }
    let door = match config.host {
      Some(_) => Door::Here(Arc::new(Room::open(dir).ok()?)),
      None => Door::to(&link).ok()?,
    };
    let read = |k: &str| kv(k).unwrap_or_default();
    let cursor = read("cursor").parse().unwrap_or(0);
    let backfilled = read("backfilled") == "1";
    let devices = serde_json::from_str(&read("devices")).unwrap_or_default();
    let said: Vec<(AccountKey, Option<AccountKey>)> = serde_json::from_str(&read("said")).unwrap_or_default();
    let cleared = serde_json::from_str(&read("cleared")).unwrap_or_default();
    let mut entries = HashMap::new();
    let mut ops = BTreeMap::new();
    {
      let mut rows = conn.prepare("SELECT name,stamp,seq,base FROM entry").ok()?;
      let list = rows
        .query_map([], |row| {
          Ok((row.get::<_, String>(0)?, Entry { stamp: row.get(1)?, seq: row.get::<_, i64>(2)? as u64, base: row.get(3)? }))
        })
        .ok()?;
      entries.extend(list.flatten());
      let mut rows = conn.prepare("SELECT name,body FROM op").ok()?;
      let list = rows.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))).ok()?;
      for (name, body) in list.flatten() {
        ops.insert(name, body.and_then(|b| serde_json::from_str(&b).ok()));
      }
    }
    Some(Self { conn, config, link, door, cursor, backfilled, entries, devices, said: said.into_iter().collect(), cleared, ops })
  }

  fn create(dir: &Path, link: ChatLink, dev: String, door: Door, host: Option<u16>) -> Result<Self, String> {
    Self::erase(dir);
    let bad = |e: rusqlite::Error| format!("同步记录建不起来：{e}");
    let conn = Connection::open(Self::path(dir)).map_err(bad)?;
    conn
      .execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
         CREATE TABLE kv(k TEXT PRIMARY KEY, v TEXT NOT NULL);
         CREATE TABLE entry(name TEXT PRIMARY KEY, stamp TEXT NOT NULL, seq INTEGER NOT NULL, base TEXT);
         CREATE TABLE op(name TEXT PRIMARY KEY, body TEXT);",
      )
      .map_err(bad)?;
    let config = Config { code: link.code(), dev, host };
    let book = Self {
      conn,
      config,
      link,
      door,
      cursor: 0,
      backfilled: false,
      entries: HashMap::new(),
      devices: BTreeMap::new(),
      said: HashMap::new(),
      cleared: HashMap::new(),
      ops: BTreeMap::new(),
    };
    book.put_kv("config", &serde_json::to_string(&book.config).unwrap_or_default()).map_err(bad)?;
    Ok(book)
  }

  fn erase(dir: &Path) {
    for name in ["chat_sync.db", "chat_sync.db-wal", "chat_sync.db-shm"] {
      let _ = std::fs::remove_file(dir.join(name));
    }
  }

  fn put_kv(&self, k: &str, v: &str) -> rusqlite::Result<()> {
    self
      .conn
      .execute("INSERT INTO kv(k,v) VALUES(?1,?2) ON CONFLICT(k) DO UPDATE SET v=excluded.v", params![k, v])
      .map(|_| ())
  }

  fn save_people(&self) -> rusqlite::Result<()> {
    self.put_kv("devices", &serde_json::to_string(&self.devices).unwrap_or_default())?;
    let said: Vec<_> = self.said.iter().collect();
    self.put_kv("said", &serde_json::to_string(&said).unwrap_or_default())?;
    self.put_kv("cleared", &serde_json::to_string(&self.cleared).unwrap_or_default())
  }

  /// changes 里 None 是删掉这一条
  fn commit(&mut self, changes: Vec<(String, Option<Entry>)>, cursor: Option<u64>) -> Result<(), String> {
    let bad = |e: rusqlite::Error| format!("同步记录存不下来：{e}");
    let tx = self.conn.unchecked_transaction().map_err(bad)?;
    for (name, entry) in &changes {
      match entry {
        Some(e) => tx
          .prepare_cached(
            "INSERT INTO entry(name,stamp,seq,base) VALUES(?1,?2,?3,?4)
             ON CONFLICT(name) DO UPDATE SET stamp=excluded.stamp,seq=excluded.seq,base=excluded.base",
          )
          .and_then(|mut s| s.execute(params![name, e.stamp, e.seq as i64, e.base])),
        None => tx.prepare_cached("DELETE FROM entry WHERE name=?1").and_then(|mut s| s.execute([name])),
      }
      .map_err(bad)?;
    }
    if let Some(cursor) = cursor {
      tx.execute(
        "INSERT INTO kv(k,v) VALUES('cursor',?1) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
        [cursor.to_string()],
      )
      .map_err(bad)?;
    }
    tx.commit().map_err(bad)?;
    for (name, entry) in changes {
      match entry {
        Some(e) => self.entries.insert(name, e),
        None => self.entries.remove(&name),
      };
    }
    if let Some(cursor) = cursor {
      self.cursor = cursor;
    }
    Ok(())
  }

  fn add_op(&mut self, name: String, op: Option<Wire>) {
    let body = op.as_ref().map(|w| serde_json::to_string(w).unwrap_or_default());
    let saved = self.conn.execute(
      "INSERT INTO op(name,body) VALUES(?1,?2) ON CONFLICT(name) DO UPDATE SET body=excluded.body",
      params![name, body],
    );
    if let Err(error) = saved {
      eprintln!("同步：没记下删除 {error}");
    }
    self.ops.insert(name, op);
  }

  fn drop_op(&mut self, name: &str) {
    if self.ops.remove(name).is_some() {
      let _ = self.conn.execute("DELETE FROM op WHERE name=?1", [name]);
    }
  }

  fn names_under(&self, prefix: &str) -> Vec<String> {
    self.entries.keys().filter(|n| n.starts_with(prefix)).cloned().collect()
  }

  /// 群或话题没了：它的消息不用再同步，中转上的也清掉
  fn forget_messages(&mut self, prefix: &str) {
    for name in self.names_under(prefix) {
      self.add_op(name, None);
    }
  }
}

pub(crate) struct ChatSync {
  dir: PathBuf,
  book: std::sync::Mutex<Option<Book>>,
  /// 收和发不同时进行
  turn: tokio::sync::Mutex<()>,
  /// 换了连接或者断开后，旧的循环自己停
  round: AtomicU64,
  /// 本机的聊天有改动
  pub(super) wake: Arc<Notify>,
  /// 回到前台，马上重连
  kick: Notify,
  files: Notify,
  tried: std::sync::Mutex<HashSet<String>>,
  busy_sent: std::sync::Mutex<(String, u64)>,
  /// 哪些头像网址取过了、什么时候取的
  faces_tried: std::sync::Mutex<HashMap<String, u64>>,
  /// 每个号上次取头像的结果，导出日志时看
  faces_said: std::sync::Mutex<HashMap<AccountKey, String>>,
  live_version: AtomicU64,
  pub(super) host: Arc<LanHost>,
  pub(super) pairing: super::chat_pair::Pairing,
}

struct Outgoing {
  name: String,
  wire: Option<Wire>,
  stamp: String,
  seq: u64,
}

#[derive(Default)]
struct Applied {
  changed: bool,
  removed: Vec<GroupChatRecord>,
}

impl ChatSync {
  pub fn new(dir: &Path) -> Self {
    Self {
      dir: dir.to_path_buf(),
      book: std::sync::Mutex::new(Book::open(dir)),
      turn: tokio::sync::Mutex::new(()),
      round: AtomicU64::new(0),
      wake: Arc::new(Notify::new()),
      kick: Notify::new(),
      files: Notify::new(),
      tried: std::sync::Mutex::new(HashSet::new()),
      busy_sent: std::sync::Mutex::new((String::new(), 0)),
      faces_tried: Default::default(),
      faces_said: Default::default(),
      live_version: AtomicU64::new(0),
      host: Arc::new(LanHost::default()),
      pairing: Default::default(),
    }
  }

  fn book(&self) -> MutexGuard<'_, Option<Book>> {
    self.book.lock().unwrap_or_else(|e| e.into_inner())
  }

  fn client(&self) -> Option<(ChatLink, RelayClient)> {
    let guard = self.book();
    let book = guard.as_ref()?;
    Some((book.link.clone(), RelayClient::new(book.link.clone(), &book.config.dev, book.door.clone())))
  }

  pub fn link(&self) -> Option<ChatLink> {
    self.book().as_ref().map(|b| b.link.clone())
  }

  pub fn is_host(&self) -> bool {
    self.book().as_ref().is_some_and(|b| b.config.host.is_some())
  }

  /// 这台是中转的话，把门打开等手机来
  fn open_house(&self) -> Result<(), String> {
    let Some((psk, room, port)) = self.book().as_ref().and_then(|b| match (&b.door, b.config.host) {
      (Door::Here(room), Some(port)) => Some((b.link.lan_psk(), Arc::clone(room), port)),
      _ => None,
    }) else {
      return Ok(());
    };
    self.host.open_room(psk, room, Some(port)).map(|_| ())
  }

  /// 电脑换了地址，又被找到了：记下来，下次直接去
  fn remember_place(&self) {
    let guard = self.book();
    if let Some((book, lan)) = guard.as_ref().and_then(|b| match &b.door {
      Door::Lan(lan) => Some((b, lan)),
      _ => None,
    }) {
      let _ = book.put_kv("found", &crate::lan_link::url_of(lan.addr()));
    }
  }

  pub fn linked(&self) -> bool {
    self.book().is_some()
  }

  pub fn first_view(&self) -> ChatSyncView {
    match self.book().as_ref() {
      Some(book) => ChatSyncView {
        linked: true,
        url: book.link.url.clone(),
        lan: book.link.is_lan(),
        host: book.config.host.is_some(),
        state: "connecting".to_string(),
        max_file_bytes: MAX_FILE_BYTES,
        ..Default::default()
      },
      None => ChatSyncView::default(),
    }
  }

  pub fn kick(&self) {
    self.kick.notify_one();
  }

  /// 用户解散了群
  pub fn group_gone(&self, group_id: &str) {
    if let Some(book) = self.book().as_mut() {
      book.forget_messages(&format!("gm:{group_id}:"));
      if book.entries.contains_key(&group_name(group_id)) {
        book.add_op(group_name(group_id), Some(Wire::GroupGone { g: group_id.to_string(), at: now_ms() }));
      }
    }
    self.wake.notify_one();
  }

  /// 用户清空了群聊记录
  pub fn group_cleared(&self, group_id: &str) {
    if let Some(book) = self.book().as_mut() {
      let at = now_ms();
      book.forget_messages(&format!("gm:{group_id}:"));
      book.cleared.insert(group_id.to_string(), at);
      let _ = book.save_people();
      let wire = Wire::GroupCleared { g: group_id.to_string(), at };
      book.add_op(wire.name(), Some(wire));
    }
    self.wake.notify_one();
  }

  /// 用户删掉了一段私聊
  pub fn topic_gone(&self, topic: &str) {
    if let Some(book) = self.book().as_mut() {
      book.forget_messages(&format!("dm:{topic}:"));
      if book.entries.contains_key(&topic_name(topic)) {
        book.add_op(topic_name(topic), Some(Wire::TopicGone { topic: topic.to_string(), at: now_ms() }));
      }
    }
    self.wake.notify_one();
  }

  /// 这台删了一个号，但别的设备上还有它：群里留着它，换成那台设备上的编号
  pub fn still_elsewhere(&self, store: &AccountsStoreFile, key: &AccountKey) -> Option<AccountKey> {
    let guard = self.book();
    let book = guard.as_ref()?;
    aliases(store, book).into_iter().find(|(_, mine)| mine == key).map(|(theirs, _)| theirs)
  }
}

fn my_keys(store: &AccountsStoreFile) -> HashSet<AccountKey> {
  store
    .accounts
    .iter()
    .map(|a| AccountKey { provider_id: a.provider_id.clone(), uuid: a.uuid.clone() })
    .chain(store.external_agents.iter().map(|e| e.account_key()))
    .collect()
}

/// 别的设备上的号 → 这台的号。只有邮箱一样、而且两边都只有一个，或者用户自己说过，才算同一个
fn aliases(store: &AccountsStoreFile, book: &Book) -> HashMap<AccountKey, AccountKey> {
  let mine = my_keys(store);
  let mut by_mail: HashMap<(ProviderId, String), Vec<AccountKey>> = HashMap::new();
  for acc in &store.accounts {
    if let Some(mail) = acc.account_email.as_deref() {
      by_mail
        .entry((acc.provider_id.clone(), book.link.fingerprint(acc.provider_id.as_str(), mail)))
        .or_default()
        .push(AccountKey { provider_id: acc.provider_id.clone(), uuid: acc.uuid.clone() });
    }
  }
  let mut out = HashMap::new();
  for device in book.devices.values() {
    for acc in &device.accounts {
      let theirs = AccountKey { provider_id: acc.p.clone(), uuid: acc.u.clone() };
      if mine.contains(&theirs) || out.contains_key(&theirs) {
        continue;
      }
      if let Some(said) = book.said.get(&theirs) {
        if let Some(key) = said.as_ref().filter(|k| mine.contains(k)) {
          out.insert(theirs, key.clone());
        }
        continue;
      }
      let named = acc
        .same
        .iter()
        .map(|uuid| AccountKey { provider_id: acc.p.clone(), uuid: uuid.clone() })
        .find(|k| mine.contains(k));
      let by_mail = acc.who.as_ref().and_then(|who| {
        let twins = device.accounts.iter().filter(|o| o.p == acc.p && o.who.as_ref() == Some(who)).count();
        by_mail.get(&(acc.p.clone(), who.clone())).filter(|list| list.len() == 1 && twins == 1).map(|list| list[0].clone())
      });
      if let Some(key) = named.or(by_mail) {
        out.insert(theirs, key);
      }
    }
  }
  out
}

fn account_of<'a>(store: &'a mut AccountsStoreFile, key: &AccountKey) -> Option<&'a mut AccountRecord> {
  store.accounts.iter_mut().find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
}

/// 头像先到、号后来才登录的，这时补上
fn fill_faces(store: &mut AccountsStoreFile, book: &Book, alias: &HashMap<AccountKey, AccountKey>) -> bool {
  let mut filled = false;
  for acc in store.accounts.iter_mut().filter(|a| !a.avatar_url.as_deref().is_some_and(|u| u.starts_with("data:image/"))) {
    let key = AccountKey { provider_id: acc.provider_id.clone(), uuid: acc.uuid.clone() };
    let theirs = alias.iter().filter(|(_, mine)| **mine == key).map(|(theirs, _)| theirs).chain([&key]);
    let found = theirs
      .flat_map(|k| book.devices.keys().map(move |dev| face_name(dev, k)))
      .find_map(|name| book.entries.get(&name)?.base.clone());
    if found.is_some() {
      acc.avatar_url = found;
      filled = true;
    }
  }
  filled
}

/// 额度先到、号后来才登录的，这时补上；听来的太旧了就不留
fn fill_quotas(store: &mut AccountsStoreFile, book: &Book, alias: &HashMap<AccountKey, AccountKey>) -> bool {
  let mut filled = false;
  for acc in &mut store.accounts {
    filled |= drop_worn_out(acc);
    if has_number(acc) || acc.auth_state != AuthState::Authenticated {
      continue;
    }
    let key = AccountKey { provider_id: acc.provider_id.clone(), uuid: acc.uuid.clone() };
    let newest = alias
      .iter()
      .filter(|(_, mine)| **mine == key)
      .map(|(theirs, _)| theirs)
      .chain([&key])
      .flat_map(|k| book.devices.keys().map(move |dev| quota_name(dev, k)))
      .filter_map(|name| serde_json::from_str::<WireQuota>(book.entries.get(&name)?.base.as_deref()?).ok())
      .max_by_key(|said| said.at);
    filled |= newest.is_some_and(|said| take_quota(acc, &said));
  }
  filled
}

/// 这台问到的额度里，有哪些还没告诉别的设备
fn quotas_to_send(store: &AccountsStoreFile, book: &Book) -> Vec<Outgoing> {
  let able: Vec<&str> = book.devices.values().filter(|d| d.quotas).map(|d| d.id.as_str()).collect();
  if able.is_empty() {
    return Vec::new();
  }
  let one = |acc: &AccountRecord| {
    let name = quota_name(&book.config.dev, &AccountKey { provider_id: acc.provider_id.clone(), uuid: acc.uuid.clone() });
    let known = book.entries.get(&name);
    let (wire, stamp) = quota_to_say(acc, &book.config.dev, &able, known.map(|k| k.stamp.as_str()))?;
    Some(Outgoing { seq: known.map_or(0, |k| k.seq), name, wire: Some(wire), stamp })
  };
  store.accounts.iter().filter(|a| !a.provider_id.is_cue()).filter_map(one).collect()
}

/// 这台抓到的头像里，有哪些别的设备还没有
fn faces_to_send(store: &AccountsStoreFile, book: &Book) -> Vec<Outgoing> {
  let able: Vec<&str> = book.devices.values().filter(|d| d.faces).map(|d| d.id.as_str()).collect();
  if able.is_empty() {
    return Vec::new();
  }
  let got: HashSet<&str> =
    book.entries.iter().filter(|(n, _)| n.starts_with("face:")).filter_map(|(_, e)| e.base.as_deref()).collect();
  let mut out = Vec::new();
  for acc in store.accounts.iter().filter(|a| !a.provider_id.is_cue()) {
    let Some(img) = acc.avatar_url.as_deref().filter(|img| !got.contains(img) && is_face(img)) else { continue };
    let acct = AccountKey { provider_id: acc.provider_id.clone(), uuid: acc.uuid.clone() };
    let name = face_name(&book.config.dev, &acct);
    // 新来一台收得了头像的，也要再发一遍：它可能早就翻过那一页了
    let mark = face_mark(img);
    let known = book.entries.get(&name);
    let sent = known.and_then(|k| k.stamp.split_once('|')).filter(|(old, _)| *old == mark);
    if sent.is_some_and(|(_, devs)| able.iter().all(|d| devs.split(',').any(|x| x == *d))) {
      continue;
    }
    let stamp = format!("{mark}|{}", able.join(","));
    let wire = Wire::Face(WireFace { dev: book.config.dev.clone(), acct, img: small_face(img) });
    out.push(Outgoing { seq: known.map_or(0, |k| k.seq), name, wire: Some(wire), stamp });
  }
  out
}

fn chat_key(chat: &CueDirectChatRecord) -> AccountKey {
  AccountKey {
    provider_id: chat.provider_id.clone().unwrap_or_else(ProviderId::cue),
    uuid: chat.account_uuid.clone(),
  }
}

fn topics_of(chat: &CueDirectChatRecord) -> impl Iterator<Item = (&str, &[GroupChatMessage])> {
  chat
    .active_topic_id
    .as_deref()
    .map(|id| (id, chat.messages.as_slice()))
    .into_iter()
    .chain(chat.archived_topics.iter().map(|t| (t.id.as_str(), t.messages.as_slice())))
}

fn wires_of(groups: &[GroupChatRecord], chats: &[CueDirectChatRecord]) -> Vec<Wire> {
  let mut out: Vec<Wire> = groups.iter().map(|g| Wire::Group(WireGroup::of(g))).collect();
  for group in groups {
    out.extend(
      group.messages.iter().filter_map(WireMessage::of).map(|m| Wire::GroupMessage { g: group.id.clone(), m }),
    );
  }
  // Cue 的话题跟着它自己的角色走，不在一桌的五种账号里，不同步
  for chat in chats.iter().filter(|c| c.provider_id.as_ref().is_some_and(|p| !p.is_cue())) {
    let acct = chat_key(chat);
    for (topic, messages) in topics_of(chat).filter(|(_, messages)| !messages.is_empty()) {
      let old = chat.archived_topics.iter().find(|t| t.id == topic);
      out.push(Wire::Topic(WireTopic {
        acct: acct.clone(),
        topic: topic.to_string(),
        title: old.map_or_else(|| chat.active_topic_title.clone(), |t| Some(t.title.clone())),
        thread: old.map_or_else(|| chat.thread_url.clone(), |t| t.thread_url.clone()),
      }));
      out.extend(messages.iter().filter_map(WireMessage::of).map(|m| Wire::DirectMessage {
        acct: acct.clone(),
        topic: topic.to_string(),
        m,
      }));
    }
  }
  out
}

fn busy_of(store: &AccountsStoreFile) -> Vec<SyncBusy> {
  let one = |m: &GroupChatMessage, group_id: Option<String>, account: Option<AccountKey>| SyncBusy {
    device: String::new(),
    group_id,
    account,
    name: m.sender_name.clone(),
    waiting: m.status == GroupReplyStatus::WaitingApproval,
  };
  let mut out = Vec::new();
  for g in &store.group_chats {
    out.extend(g.messages.iter().filter(|m| is_running(m.status)).map(|m| one(m, Some(g.id.clone()), m.sender.clone())));
  }
  for c in &store.cue_direct_chats {
    out.extend(c.messages.iter().filter(|m| is_running(m.status)).map(|m| one(m, None, Some(chat_key(c)))));
  }
  out.truncate(60);
  out
}

fn last_at(messages: &[GroupChatMessage]) -> u64 {
  messages.iter().map(|m| m.created_at_ms).max().unwrap_or(0)
}

/// 找到（没有就建）这个号的这段私聊
fn topic_messages<'a>(store: &'a mut AccountsStoreFile, acct: &AccountKey, topic: &str) -> &'a mut Vec<GroupChatMessage> {
  let pos = store.cue_direct_chats.iter().position(|c| chat_key(c) == *acct).unwrap_or_else(|| {
    store.cue_direct_chats.push(CueDirectChatRecord {
      provider_id: Some(acct.provider_id.clone()),
      account_uuid: acct.uuid.clone(),
      thread_url: None,
      last_remote_event_id: None,
      active_topic_id: Some(topic.to_string()),
      active_topic_title: None,
      archived_topics: Vec::new(),
      messages: Vec::new(),
    });
    store.cue_direct_chats.len() - 1
  });
  let chat = &mut store.cue_direct_chats[pos];
  if chat.active_topic_id.as_deref() == Some(topic) {
    return &mut chat.messages;
  }
  if let Some(at) = chat.archived_topics.iter().position(|t| t.id == topic) {
    return &mut chat.archived_topics[at].messages;
  }
  if chat.messages.is_empty() && chat.active_topic_id.is_none() {
    chat.active_topic_id = Some(topic.to_string());
    return &mut chat.messages;
  }
  chat.archived_topics.insert(
    0,
    DirectChatTopic {
      id: topic.to_string(),
      title: String::new(),
      thread_url: None,
      last_remote_event_id: None,
      updated_at_ms: 0,
      messages: Vec::new(),
    },
  );
  &mut chat.archived_topics[0].messages
}

/// 收到新消息后：历史话题补上标题；别的设备上聊得更晚的那段，换成当前话题
fn settle_topics(chat: &mut CueDirectChatRecord) {
  for topic in &mut chat.archived_topics {
    if topic.title.trim().is_empty() {
      topic.title = SessionManager::build_topic_title_from_messages(&topic.messages);
    }
    topic.updated_at_ms = topic.updated_at_ms.max(last_at(&topic.messages));
  }
  if chat.messages.iter().any(|m| is_running(m.status)) {
    return;
  }
  let newest = chat.archived_topics.iter().enumerate().map(|(i, t)| (last_at(&t.messages), i)).max();
  let Some((_, at)) = newest.filter(|(when, _)| *when > last_at(&chat.messages)) else { return };
  // 用户刚在这台点了「新话题」，先让他聊完
  if chat.messages.is_empty() && chat.active_topic_id.is_some() {
    return;
  }
  let topic = chat.archived_topics.remove(at);
  SessionManager::archive_current_direct_topic(chat);
  chat.active_topic_id = Some(topic.id);
  chat.active_topic_title = Some(topic.title).filter(|t| !t.is_empty());
  chat.thread_url = topic.thread_url;
  chat.last_remote_event_id = topic.last_remote_event_id;
  chat.messages = topic.messages;
}

/// 放进一条别的设备来的消息。返回要记进账本的样子和有没有改动
fn put_message(
  list: &mut Vec<GroupChatMessage>,
  incoming: WireMessage,
  stamp_of: &dyn Fn(WireMessage) -> String,
  known: Option<&Entry>,
) -> (String, bool) {
  let theirs = stamp_of(incoming.clone());
  if let Some(pos) = list.iter().position(|m| m.id == incoming.id) {
    // 这台正在重新答它，等答完再发出去
    let Some(mine) = WireMessage::of(&list[pos]) else { return (String::new(), false) };
    let mine_stamp = stamp_of(mine.clone());
    if mine_stamp == theirs {
      return (theirs, false);
    }
    let untouched = known.is_some_and(|k| k.stamp == mine_stamp);
    let better = (incoming.ok && !mine.ok) || (incoming.ok == mine.ok && incoming.text.len() >= mine.text.len());
    if !untouched && !better {
      return (theirs, false);
    }
    let mut next = incoming.into_message();
    if let Some(mut task) = list[pos].task.take() {
      if next.status == GroupReplyStatus::Done {
        task.submission_unconfirmed = false;
        task.waiting_link_ms = None;
        task.retry_at_ms = None;
        task.fail_kind = None;
      }
      if let Some(shown) = next.task.take() {
        task.stand_in_for = shown.stand_in_for;
      }
      next.task = Some(task);
    }
    next.note_actions = std::mem::take(&mut list[pos].note_actions);
    list[pos] = next;
    let now = WireMessage::of(&list[pos]).map(stamp_of).unwrap_or_default();
    return (now, true);
  }
  // 平台自己发来的同一条，两台各收到一次
  if incoming.rid.is_some() && list.iter().any(|m| m.remote_id == incoming.rid && m.role == incoming.role) {
    return (theirs, false);
  }
  // 以前同步过、早就翻篇存起来了的，不用再放一遍
  if known.is_some_and(|k| !k.stamp.is_empty()) {
    return (theirs, false);
  }
  let mut message = incoming.into_message();
  if let Some(task) = message.task.as_mut() {
    // 「重试」要用到原来的问题
    if let Some(question) = list.iter().find(|m| m.id == task.user_msg_id) {
      task.prompt = question.content.clone();
    }
  }
  let at = list.partition_point(|m| m.created_at_ms <= message.created_at_ms);
  list.insert(at, message);
  let now = WireMessage::of(&list[at]).map(stamp_of).unwrap_or_default();
  (now, true)
}

fn group_entry(group: &WireGroup, seq: u64) -> Entry {
  Entry { stamp: Wire::Group(group.clone()).stamp(), seq, base: serde_json::to_string(group).ok() }
}

/// 新对上了一个号：群里、消息里、私聊里都换成这台的号
fn relink(
  locked: &mut InnerState,
  book: &mut Book,
  alias: &HashMap<AccountKey, AccountKey>,
) -> Result<bool, String> {
  if alias.is_empty() {
    return Ok(false);
  }
  let swap = |key: &mut AccountKey| {
    if let Some(mine) = alias.get(key) {
      *key = mine.clone();
    }
  };
  let mut changed = false;
  let mut entries: Vec<(String, Option<Entry>)> = Vec::new();
  let mut restamp = |book: &Book, before: &Wire, after: &Wire| {
    let name = after.name();
    if let Some(entry) = book.entries.get(&name).filter(|e| e.stamp == before.stamp()) {
      let base = entry.base.as_ref().and(match after {
        Wire::Group(g) => serde_json::to_string(g).ok(),
        _ => None,
      });
      entries.push((name, Some(Entry { stamp: after.stamp(), seq: entry.seq, base })));
    }
  };
  for group in &mut locked.store.group_chats {
    let before = Wire::Group(WireGroup::of(group));
    let mut after = before.clone();
    after.swap_accounts(&swap);
    if after != before {
      restamp(book, &before, &after);
      if let Wire::Group(wire) = after {
        wire.write_to(group);
      }
      changed = true;
    }
    let gid = group.id.clone();
    for message in &mut group.messages {
      let touched = message.sender.iter().chain(&message.targets).any(|k| alias.contains_key(k));
      if !touched {
        continue;
      }
      let wire = |m: &GroupChatMessage| WireMessage::of(m).map(|m| Wire::GroupMessage { g: gid.clone(), m });
      let before = wire(message);
      message.sender.iter_mut().for_each(swap);
      message.targets.iter_mut().for_each(swap);
      if let (Some(before), Some(after)) = (before, wire(message)) {
        restamp(book, &before, &after);
      }
      changed = true;
    }
  }
  while let Some(pos) = locked.store.cue_direct_chats.iter().position(|c| alias.contains_key(&chat_key(c))) {
    let mut moving = [locked.store.cue_direct_chats[pos].clone()];
    // 换了主人，早先存起来的也要一起搬
    locked.storage.include_history(&mut [], &mut moving)?;
    locked.store.cue_direct_chats.remove(pos);
    let [mut from] = moving;
    let mine = alias[&chat_key(&from)].clone();
    let before = wires_of(&[], std::slice::from_ref(&from));
    SessionManager::archive_current_direct_topic(&mut from);
    for topic in from.archived_topics {
      let (thread, title) = (topic.thread_url, topic.title);
      let list = topic_messages(&mut locked.store, &mine, &topic.id);
      for mut message in topic.messages {
        message.sender.iter_mut().for_each(swap);
        if !list.iter().any(|m| m.id == message.id) {
          let at = list.partition_point(|m| m.created_at_ms <= message.created_at_ms);
          list.insert(at, message);
        }
      }
      if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| chat_key(c) == mine) {
        if chat.active_topic_id.as_deref() == Some(topic.id.as_str()) {
          chat.thread_url = chat.thread_url.take().or(thread);
        } else if let Some(kept) = chat.archived_topics.iter_mut().find(|t| t.id == topic.id) {
          kept.thread_url = kept.thread_url.take().or(thread);
          kept.title = title;
        }
      }
    }
    if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| chat_key(c) == mine) {
      settle_topics(chat);
      let after: HashMap<String, Wire> =
        wires_of(&[], std::slice::from_ref(chat)).into_iter().map(|w| (w.name(), w)).collect();
      for old in before {
        if let Some(new) = after.get(&old.name()) {
          restamp(book, &old, new);
        }
      }
    }
    changed = true;
  }
  book.commit(entries, None)?;
  Ok(changed)
}

/// 把取来的一批放进本机。order：先认设备，再群，再消息，最后话题的标题
fn apply(locked: &mut InnerState, book: &mut Book, wires: Vec<(u64, Wire)>, cursor: u64) -> Result<Applied, String> {
  let mut out = Applied::default();
  let mut entries: Vec<(String, Option<Entry>)> = Vec::new();
  let (mut people, mut tell_again) = (false, false);
  for (seq, wire) in &wires {
    if let Wire::Device(device) = wire {
      if device.id == book.config.dev {
        continue;
      }
      people = true;
      if device.gone {
        book.devices.remove(&device.id);
      } else {
        // 那台刚更新：它还是旧版时看不懂这台说的「收得了头像」「听得懂额度」，丢掉了，要再说一遍
        tell_again |= book
          .devices
          .get(&device.id)
          .is_some_and(|before| (device.faces && !before.faces) || (device.quotas && !before.quotas));
        book.devices.insert(device.id.clone(), device.clone());
      }
      entries.push((wire.name(), Some(Entry { stamp: wire.stamp(), seq: *seq, base: None })));
    }
  }
  if tell_again {
    let name = format!("a:{}", book.config.dev);
    if let Some(mine) = book.entries.get(&name) {
      entries.push((name, Some(Entry { stamp: String::new(), seq: mine.seq, base: None })));
    }
  }
  let alias = aliases(&locked.store, book);
  out.changed |= relink(locked, book, &alias)?;
  let swap = |key: &mut AccountKey| {
    if let Some(mine) = alias.get(key) {
      *key = mine.clone();
    }
  };
  let (mut groups, mut messages, mut topics) = (Vec::new(), Vec::new(), Vec::new());
  for (seq, mut wire) in wires {
    wire.swap_accounts(&swap);
    match wire {
      Wire::Device(_) => {}
      Wire::Group(_) | Wire::GroupGone { .. } => groups.push((seq, wire)),
      Wire::GroupCleared { .. } => messages.insert(0, (seq, wire)),
      Wire::GroupMessage { .. } | Wire::DirectMessage { .. } => messages.push((seq, wire)),
      Wire::Topic(_) | Wire::TopicGone { .. } => topics.push((seq, wire)),
      Wire::Face(face) => {
        let name = face_name(&face.dev, &face.acct);
        if face.dev == book.config.dev {
          // 自己发过的，编号对不上了：记下新编号，重新发
          entries.push((name, Some(Entry { stamp: String::new(), seq, base: None })));
          continue;
        }
        let stamp = face_mark(&face.img);
        let img = Some(face.img).filter(|img| is_face(img));
        let before = book.entries.get(&name).and_then(|e| e.base.clone());
        let mine = alias.get(&face.acct).unwrap_or(&face.acct);
        if let (Some(img), Some(acc)) = (&img, account_of(&mut locked.store, mine)) {
          // 这台自己抓到的头像不动，只换上次从那台来的。只有一个网址的不算：官网的图常常打不开
          let old = acc.avatar_url.as_deref().filter(|a| a.starts_with("data:image/"));
          if old != Some(img.as_str()) && (old.is_none() || old == before.as_deref()) {
            acc.avatar_url = Some(img.clone());
            out.changed = true;
          }
        }
        entries.push((name, Some(Entry { stamp, seq, base: img })));
      }
      Wire::Quota(said) => {
        let name = quota_name(&said.dev, &said.acct);
        if said.dev == book.config.dev {
          entries.push((name, Some(Entry { stamp: String::new(), seq, base: None })));
          continue;
        }
        let mine = alias.get(&said.acct).unwrap_or(&said.acct);
        if let Some(acc) = account_of(&mut locked.store, mine) {
          out.changed |= take_quota(acc, &said);
        }
        entries.push((name, Some(Entry { stamp: String::new(), seq, base: serde_json::to_string(&said).ok() })));
      }
    }
  }

  for (seq, wire) in groups {
    let name = wire.name();
    match wire {
      Wire::Group(mut theirs) => {
        theirs.threads.retain(|t| SessionManager::is_valid_group_thread_binding_url(&t.who, &t.url));
        if theirs.members.len() > MAX_GROUP_MEMBERS || theirs.name.trim().is_empty() {
          continue;
        }
        // 这台刚解散、还没告诉别的设备：以解散为准，只记下别人改到第几版
        if book.ops.contains_key(&name) {
          entries.push((name, Some(Entry { stamp: GONE.to_string(), seq, base: None })));
          continue;
        }
        entries.push((name.clone(), Some(group_entry(&theirs, seq))));
        let Some(group) = locked.store.group_chats.iter_mut().find(|g| g.id == theirs.g) else {
          locked.store.group_chats.push(theirs.into_group());
          out.changed = true;
          continue;
        };
        let mine = WireGroup::of(group);
        if mine == theirs {
          continue;
        }
        let known = book.entries.get(&name);
        let untouched = known.is_some_and(|k| k.stamp == Wire::Group(mine.clone()).stamp());
        let base = known.and_then(|k| serde_json::from_str::<WireGroup>(k.base.as_deref()?).ok());
        let next = match base.filter(|_| !untouched) {
          Some(base) => WireGroup::merge(&base, &mine, theirs),
          None => theirs,
        };
        next.write_to(group);
        let gid = group.id.clone();
        let members = group.members.clone();
        locked.group_context_synced.retain(|(id, k), _| id != &gid || members.contains(k));
        locked.group_member_context_ids.retain(|(id, k), _| id != &gid || members.contains(k));
        out.changed = true;
      }
      Wire::GroupGone { g, at } => {
        let Some(pos) = locked.store.group_chats.iter().position(|x| x.id == g) else {
          entries.push((name, Some(Entry { stamp: GONE.to_string(), seq, base: None })));
          continue;
        };
        for old in book.names_under(&format!("gm:{g}:")) {
          entries.push((old, None));
        }
        let still_used = locked.store.group_chats[pos].messages.iter().any(|m| m.created_at_ms > at);
        if still_used {
          // 解散之后这台还聊过：群留着，整个重新发一遍
          entries.push((name, Some(Entry { stamp: String::new(), seq, base: None })));
          continue;
        }
        out.removed.push(locked.store.group_chats.remove(pos));
        entries.push((name, Some(Entry { stamp: GONE.to_string(), seq, base: None })));
        out.changed = true;
      }
      _ => {}
    }
  }
  if !out.removed.is_empty() {
    let gone = |id: &str| out.removed.iter().any(|g| g.id == id);
    locked.group_context_synced.retain(|(id, _), _| !gone(id));
    locked.group_member_context_ids.retain(|(id, _), _| !gone(id));
    if locked.active_group_id.as_deref().is_some_and(gone) {
      locked.active_group_id = locked.store.group_chats.first().map(|g| g.id.clone());
    }
  }

  let mut talked: HashSet<AccountKey> = HashSet::new();
  let mut fresh: HashMap<String, Entry> = HashMap::new();
  for (seq, wire) in messages {
    let name = wire.name();
    match wire {
      Wire::GroupCleared { g, at } => {
        entries.push((name, Some(Entry { stamp: GONE.to_string(), seq, base: None })));
        let last = book.cleared.entry(g.clone()).or_default();
        *last = (*last).max(at);
        people = true;
        for old in book.names_under(&format!("gm:{g}:")) {
          entries.push((old, None));
        }
        let Some(pos) = locked.store.group_chats.iter().position(|x| x.id == g) else { continue };
        let all = std::mem::take(&mut locked.store.group_chats[pos].messages);
        let kept: Vec<_> = all.into_iter().filter(|m| m.created_at_ms > at || is_running(m.status)).collect();
        let _ = locked.store.group_chats[pos].relay_run.take_if(|run| run.created_at_ms <= at);
        // 先存一次空的，把早先翻篇存起来的也清掉；清完再聊的可能就在同一批里
        locked.persist()?;
        locked.store.group_chats[pos].messages = kept;
        out.changed = true;
      }
      Wire::GroupMessage { g, m } => {
        if book.cleared.get(&g).is_some_and(|at| m.at <= *at) {
          continue;
        }
        let Some(group) = locked.store.group_chats.iter_mut().find(|x| x.id == g) else { continue };
        let stamp_of = |m: WireMessage| Wire::GroupMessage { g: g.clone(), m }.stamp();
        let known = fresh.get(&name).or_else(|| book.entries.get(&name));
        let (stamp, changed) = put_message(&mut group.messages, m, &stamp_of, known);
        fresh.insert(name, Entry { stamp, seq, base: None });
        out.changed |= changed;
      }
      Wire::DirectMessage { acct, topic, m } => {
        if acct.provider_id.is_cue() || book.ops.contains_key(&topic_name(&topic)) {
          continue;
        }
        let stamp_of =
          |m: WireMessage| Wire::DirectMessage { acct: acct.clone(), topic: topic.clone(), m }.stamp();
        let known = fresh.get(&name).or_else(|| book.entries.get(&name));
        let list = topic_messages(&mut locked.store, &acct, &topic);
        let (stamp, changed) = put_message(list, m, &stamp_of, known);
        fresh.insert(name, Entry { stamp, seq, base: None });
        out.changed |= changed;
        talked.insert(acct);
      }
      _ => {}
    }
  }
  entries.extend(fresh.into_iter().map(|(name, entry)| (name, Some(entry))));

  for (seq, wire) in topics {
    let name = wire.name();
    match wire {
      Wire::Topic(topic) => {
        let stamp = Wire::Topic(topic.clone()).stamp();
        if let Some(chat) = locked.store.cue_direct_chats.iter_mut().find(|c| chat_key(c) == topic.acct) {
          if chat.active_topic_id.as_deref() == Some(topic.topic.as_str()) {
            chat.thread_url = topic.thread.clone().or(chat.thread_url.take());
            chat.active_topic_title = topic.title.clone().or(chat.active_topic_title.take());
            out.changed = true;
          } else if let Some(old) = chat.archived_topics.iter_mut().find(|t| t.id == topic.topic) {
            old.thread_url = topic.thread.clone().or(old.thread_url.take());
            if let Some(title) = topic.title.clone().filter(|t| !t.trim().is_empty()) {
              old.title = title;
            }
            out.changed = true;
          }
          talked.insert(topic.acct.clone());
        }
        entries.push((name, Some(Entry { stamp, seq, base: None })));
      }
      Wire::TopicGone { topic, .. } => {
        entries.push((name, Some(Entry { stamp: GONE.to_string(), seq, base: None })));
        for old in book.names_under(&format!("dm:{topic}:")) {
          entries.push((old, None));
        }
        for chat in &mut locked.store.cue_direct_chats {
          let before = chat.archived_topics.len();
          chat.archived_topics.retain(|t| t.id != topic);
          out.changed |= chat.archived_topics.len() != before;
          let busy = chat.messages.iter().any(|m| is_running(m.status));
          if chat.active_topic_id.as_deref() == Some(topic.as_str()) && !busy {
            chat.messages.clear();
            chat.thread_url = None;
            chat.last_remote_event_id = None;
            chat.active_topic_id = None;
            chat.active_topic_title = None;
            out.changed = true;
          }
        }
      }
      _ => {}
    }
  }
  for chat in locked.store.cue_direct_chats.iter_mut().filter(|c| talked.contains(&chat_key(c))) {
    settle_topics(chat);
  }
  // 话题的标题和对话地址以放好之后的样子为准，免得来回发
  let now: HashMap<String, String> = locked
    .store
    .cue_direct_chats
    .iter()
    .filter(|c| talked.contains(&chat_key(c)))
    .flat_map(|c| wires_of(&[], std::slice::from_ref(c)))
    .filter(|w| matches!(w, Wire::Topic(_)))
    .map(|w| (w.name(), w.stamp()))
    .collect();
  for (name, entry) in &mut entries {
    if let (Some(entry), Some(stamp)) = (entry.as_mut(), now.get(name)) {
      entry.stamp = stamp.clone();
    }
  }

  if out.changed {
    locked.persist()?;
  }
  if people {
    book.save_people().map_err(|e| format!("同步记录存不下来：{e}"))?;
  }
  book.commit(entries, Some(cursor))?;
  Ok(out)
}

fn open_items(link: &ChatLink, items: Vec<PulledItem>) -> Vec<(u64, Wire)> {
  let mut wires = Vec::with_capacity(items.len());
  for item in items {
    match link.open::<Wire>(&item.id, &item.body) {
      Ok(wire) if link.opaque_id(&wire.name()) == item.id => wires.push((item.seq, wire)),
      Ok(_) => eprintln!("同步：编号对不上，跳过一条"),
      Err(error) => eprintln!("同步：跳过一条，{error}"),
    }
  }
  wires
}

impl SessionManager {
  /// 把同步的情况抄给界面
  fn refresh_sync_view(&self, locked: &mut InnerState) {
    let guard = self.chat_sync.book();
    let Some(book) = guard.as_ref() else { return };
    let alias = aliases(&locked.store, book);
    let mine = my_keys(&locked.store);
    let view = &mut locked.chat_sync;
    view.linked = true;
    view.url = book.link.url.clone();
    view.lan = book.link.is_lan();
    view.host = book.config.host.is_some();
    view.max_file_bytes = MAX_FILE_BYTES;
    view.devices = vec![SyncDevice {
      id: book.config.dev.clone(),
      name: crate::self_hosted_sync::default_device_name(),
      platform: current_platform_name().to_string(),
      current: true,
    }];
    view.others.clear();
    for device in book.devices.values() {
      view.devices.push(SyncDevice {
        id: device.id.clone(),
        name: device.name.clone(),
        platform: device.platform.clone(),
        current: false,
      });
      for acc in &device.accounts {
        let key = AccountKey { provider_id: acc.p.clone(), uuid: acc.u.clone() };
        if !mine.contains(&key) && !alias.contains_key(&key) && !view.others.iter().any(|o| o.key == key) {
          view.others.push(SyncOther { key, name: acc.name.clone(), device: device.name.clone() });
        }
      }
    }
  }

  /// 和上次一致时比，有哪些要发
  async fn sync_collect(&self) -> (Vec<Outgoing>, Vec<SyncBusy>, bool) {
    let mut locked = self.inner.lock().await;
    if locked.storage.error().is_some() || !locked.conflicts.is_empty() {
      return (Vec::new(), Vec::new(), false);
    }
    let mut named = false;
    for chat in &mut locked.store.cue_direct_chats {
      if chat.provider_id.as_ref().is_some_and(|p| !p.is_cue()) && chat.active_topic_id.is_none() && !chat.messages.is_empty() {
        chat.active_topic_id = Some(format!("topic-{}", Uuid::new_v4().simple()));
        named = true;
      }
    }
    if named {
      locked.persist_or_notify(MessageWrites::Unchanged);
    }
    let mut guard = self.chat_sync.book();
    let Some(book) = guard.as_mut() else { return (Vec::new(), Vec::new(), false) };
    // 新登录的号可能正好对得上别的设备上的
    let alias = aliases(&locked.store, book);
    match relink(&mut locked, book, &alias) {
      Ok(true) => locked.persist_or_notify(MessageWrites::All),
      Ok(false) => {}
      Err(error) => eprintln!("同步：{error}"),
    }
    let filled = fill_faces(&mut locked.store, book, &alias) | fill_quotas(&mut locked.store, book, &alias);
    if filled {
      locked.persist_or_notify(MessageWrites::Unchanged);
    }
    let mut wires = vec![Wire::Device(WireDevice::of(&book.link, &book.config.dev, &locked.store, &book.said))];
    if book.backfilled {
      wires.extend(wires_of(&locked.store.group_chats, &locked.store.cue_direct_chats));
    } else {
      // 第一次连上，把以前存起来的也带上
      let mut groups = locked.store.group_chats.clone();
      let mut chats = locked.store.cue_direct_chats.clone();
      if let Err(error) = locked.storage.include_history(&mut groups, &mut chats) {
        eprintln!("同步：以前的聊天没读全 {error}");
      }
      wires.extend(wires_of(&groups, &chats));
    }
    let mut out: Vec<Outgoing> = book
      .ops
      .iter()
      .map(|(name, wire)| Outgoing {
        name: name.clone(),
        wire: wire.clone(),
        stamp: GONE.to_string(),
        seq: book.entries.get(name).map_or(0, |e| e.seq),
      })
      .collect();
    for wire in wires {
      let name = wire.name();
      let stamp = wire.stamp();
      let known = book.entries.get(&name);
      if known.is_some_and(|k| k.stamp == stamp) || book.ops.contains_key(&name) {
        continue;
      }
      out.push(Outgoing { seq: known.map_or(0, |k| k.seq), name, wire: Some(wire), stamp });
    }
    out.extend(faces_to_send(&locked.store, book));
    out.extend(quotas_to_send(&locked.store, book));
    drop(guard);
    let busy = busy_of(&locked.store);
    self.refresh_sync_view(&mut locked);
    locked.chat_sync.pending = out.len();
    (out, busy, filled)
  }

  fn sync_mark_pushed(&self, sent: Vec<Outgoing>, ids: &[String], result: &PushResult) -> Result<(), String> {
    let mut guard = self.chat_sync.book();
    let Some(book) = guard.as_mut() else { return Ok(()) };
    let seqs: HashMap<&str, u64> = result.done.iter().map(|d| (d.id.as_str(), d.seq)).collect();
    let mut entries = Vec::new();
    for (one, id) in sent.into_iter().zip(ids) {
      let Some(seq) = seqs.get(id.as_str()) else { continue };
      book.drop_op(&one.name);
      let base = match &one.wire {
        Some(Wire::Group(g)) => serde_json::to_string(g).ok(),
        _ => None,
      };
      let entry = one.wire.is_some().then(|| Entry { stamp: one.stamp, seq: *seq, base });
      entries.push((one.name, entry));
    }
    book.commit(entries, None)
  }

  /// 官网给的头像常常只是一个网址：这台看得到，别的设备收不到。先取成图片，才能跟着号过去。
  /// 只在电脑上取，手机上的网址常常是打不开的旧地址，等电脑的
  async fn faces_from_web<F, R>(&self, fetch: F) -> bool
  where
    F: Fn(ProviderId, String) -> R,
    R: std::future::Future<Output = Option<Vec<u8>>>,
  {
    let wanted: Vec<(AccountKey, String)> = {
      let locked = self.inner.lock().await;
      let mut tried = self.chat_sync.faces_tried.lock().unwrap_or_else(|e| e.into_inner());
      let now = now_ms();
      tried.retain(|_, at| now.saturating_sub(*at) < FACE_AGAIN_MS);
      locked
        .store
        .accounts
        .iter()
        .filter(|a| !a.provider_id.is_cue())
        .filter_map(|a| {
          let url = a.avatar_url.as_deref().filter(|u| crate::protocol_client::is_safe_public_url(u, false))?;
          Some((AccountKey { provider_id: a.provider_id.clone(), uuid: a.uuid.clone() }, url.to_string()))
        })
        .filter(|(_, url)| tried.insert(url.clone(), now).is_none())
        .collect()
    };
    let mut got = false;
    for (key, url) in wanted {
      let raw = fetch(key.provider_id.clone(), url.clone()).await;
      let img = raw.as_deref().and_then(face_of);
      let said = match (&raw, &img) {
        (None, _) => "no answer".to_string(),
        (Some(raw), None) => format!("not a usable picture ({} bytes)", raw.len()),
        (Some(raw), Some(_)) => format!("ok ({} bytes)", raw.len()),
      };
      self.chat_sync.faces_said.lock().unwrap_or_else(|e| e.into_inner()).insert(key.clone(), said);
      let Some(img) = img else { continue };
      let mut locked = self.inner.lock().await;
      // 取的这一会儿，网页可能已经抓到了更好的
      if let Some(acc) = account_of(&mut locked.store, &key).filter(|a| a.avatar_url.as_deref() == Some(url.as_str())) {
        acc.avatar_url = Some(img);
        locked.persist_or_notify(MessageWrites::Unchanged);
        got = true;
      }
    }
    got
  }

  /// 导出日志用：每个头像走到哪一步了。只写种类、大小和网站名，不写名字、完整网址和图片
  pub(super) fn faces_report(&self, store: &AccountsStoreFile, view: &ChatSyncView) -> serde_json::Value {
    let guard = self.chat_sync.book();
    let Some(book) = guard.as_ref() else { return serde_json::json!({ "linked": false }) };
    let alias = aliases(store, book);
    let said = self.chat_sync.faces_said.lock().unwrap_or_else(|e| e.into_inner());
    let faces: Vec<_> = store
      .accounts
      .iter()
      .filter(|a| !a.provider_id.is_cue())
      .map(|a| {
        let key = AccountKey { provider_id: a.provider_id.clone(), uuid: a.uuid.clone() };
        let img = a.avatar_url.as_deref().unwrap_or_default();
        let stored = match img {
          "" => "nothing".to_string(),
          _ if is_face(img) => format!("picture ({} chars)", img.len()),
          _ if img.starts_with("data:") => format!("picture we can't send ({}, {} chars)", img.split([';', ',']).next().unwrap_or_default().chars().take(24).collect::<String>(), img.len()),
          _ => format!("web address ({})", url::Url::parse(img).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default()),
        };
        let mark = face_mark(img);
        let sent = book.entries.get(&face_name(&book.config.dev, &key)).map_or("no", |e| {
          if e.stamp.split_once('|').is_some_and(|(old, _)| old == mark) { "yes" } else { "an older one" }
        });
        // 对方认不认得这个号：编号一样，或者按邮箱、按他说的对上了
        let known_by = book
          .devices
          .values()
          .filter(|d| d.accounts.iter().any(|o| {
            let theirs = AccountKey { provider_id: o.p.clone(), uuid: o.u.clone() };
            theirs == key || alias.get(&theirs) == Some(&key)
          }))
          .count();
        serde_json::json!({
          "provider": a.provider_id.as_str(), "stored": stored, "fetched": said.get(&key),
          "sent": sent, "onOtherDevices": known_by,
          "quota": match (has_quota(a), a.quota_borrowed) { (false, _) => "nothing", (_, true) => "from another device", _ => "asked here" },
          "quotaHasNumber": has_number(a),
          "quotaMinutesOld": (a.quota_at_ms > 0).then(|| now_ms().saturating_sub(a.quota_at_ms) / 60_000),
          "quotaSent": book.entries.contains_key(&quota_name(&book.config.dev, &key)),
        })
      })
      .collect();
    let devices: Vec<_> = book
      .devices
      .values()
      .map(|d| serde_json::json!({ "platform": d.platform, "takesPictures": d.faces, "takesQuota": d.quotas, "accounts": d.accounts.len() }))
      .collect();
    let got = book.entries.iter().filter(|(n, e)| n.starts_with("face:") && e.base.is_some()).count();
    serde_json::json!({
      "linked": true, "state": view.state, "sameWifi": view.lan, "host": view.host, "waiting": view.pending,
      "hasError": view.error.is_some(), "otherDevices": devices, "receivedPictures": got, "accounts": faces,
    })
  }

  fn fetch_web_faces(self: &Arc<Self>, app: Option<&AppHandle>) {
    if cfg!(any(target_os = "android", target_os = "ios", test)) {
      return;
    }
    let (mgr, app) = (Arc::clone(self), app.cloned());
    tauri::async_runtime::spawn(async move {
      let got = mgr
        .faces_from_web(|provider, url| async move {
          let mut res = crate::protocol_client::fetch_media_response_with_timeout(None, &provider, "", &url, 20).await?;
          crate::protocol_client::read_media_bytes(&mut res, FACE_BYTES).await
        })
        .await;
      if got {
        mgr.chat_sync.wake.notify_one();
        if let Some(app) = &app {
          mgr.emit_current_snapshot(app).await;
        }
      }
    });
  }

  async fn sync_push(self: &Arc<Self>, link: &ChatLink, client: &RelayClient, app: Option<&AppHandle>) -> Result<(), LinkError> {
    self.fetch_web_faces(app);
    for _ in 0..4 {
      let (mut left, busy, filled) = self.sync_collect().await;
      if let Some(app) = app.filter(|_| filled) {
        self.emit_current_snapshot(app).await;
      }
      self.sync_say_busy(link, client, busy).await?;
      let mut stale: Vec<PulledItem> = Vec::new();
      while !left.is_empty() {
        let mut items = Vec::new();
        let mut size = 0;
        let mut taken = 0;
        for one in &left {
          let id = link.opaque_id(&one.name);
          let body = match &one.wire {
            Some(wire) => Some(link.seal(&id, wire).map_err(LinkError::Other)?),
            None => None,
          };
          let bytes = body.as_ref().map_or(0, String::len);
          if taken > 0 && (taken >= BATCH_ITEMS || size + bytes > BATCH_BYTES) {
            break;
          }
          size += bytes;
          taken += 1;
          items.push(PushItem { id, del: body.is_none(), body, base: one.seq });
        }
        let rest = left.split_off(taken);
        let result = client.push(&items).await?;
        let ids: Vec<String> = items.into_iter().map(|i| i.id).collect();
        self.sync_mark_pushed(left, &ids, &result).map_err(LinkError::Other)?;
        stale.extend(result.stale);
        left = rest;
        self.inner.lock().await.chat_sync.pending = left.len();
      }
      if stale.is_empty() {
        if let Some(book) = self.chat_sync.book().as_mut().filter(|b| !b.backfilled) {
          book.put_kv("backfilled", "1").map_err(|e| LinkError::Other(e.to_string()))?;
          book.backfilled = true;
        }
        return Ok(());
      }
      // 别的设备先改过，合并好再发
      let wires = open_items(link, stale);
      let applied = {
        let mut locked = self.inner.lock().await;
        let mut guard = self.chat_sync.book();
        let Some(book) = guard.as_mut() else { return Ok(()) };
        let cursor = book.cursor;
        apply(&mut locked, book, wires, cursor).map_err(LinkError::Other)?
      };
      self.sync_after(applied, false, app).await;
    }
    Ok(())
  }

  async fn sync_say_busy(&self, link: &ChatLink, client: &RelayClient, busy: Vec<SyncBusy>) -> Result<(), LinkError> {
    let plain = serde_json::to_string(&busy).unwrap_or_default();
    let now = now_ms();
    {
      let sent = self.chat_sync.busy_sent.lock().unwrap_or_else(|e| e.into_inner());
      let same = sent.0 == plain || (sent.0.is_empty() && busy.is_empty());
      if same && (busy.is_empty() || now.saturating_sub(sent.1) < BUSY_AGAIN_MS) {
        return Ok(());
      }
    }
    let device = crate::self_hosted_sync::default_device_name();
    let named: Vec<SyncBusy> = busy.iter().cloned().map(|b| SyncBusy { device: device.clone(), ..b }).collect();
    let body = if named.is_empty() { String::new() } else { link.seal("live", &named).map_err(LinkError::Other)? };
    client.live(&body).await?;
    *self.chat_sync.busy_sent.lock().unwrap_or_else(|e| e.into_inner()) = (plain, now);
    Ok(())
  }

  /// 把中转上还没取的都取回来，一次放好
  async fn sync_pull(self: &Arc<Self>, link: &ChatLink, client: &RelayClient, app: Option<&AppHandle>) -> Result<(), LinkError> {
    let Some(since) = self.chat_sync.book().as_ref().map(|b| b.cursor) else { return Ok(()) };
    let page = client.pull(since, 0, false).await?;
    self.sync_take(link, client, page, app).await
  }

  async fn sync_take(
    self: &Arc<Self>,
    link: &ChatLink,
    client: &RelayClient,
    first: PullResult,
    app: Option<&AppHandle>,
  ) -> Result<(), LinkError> {
    let mut items: Vec<PulledItem> = first.items;
    let mut last = PullResult { items: Vec::new(), ..first };
    while last.more {
      last = client.pull(last.seq, 0, false).await?;
      items.append(&mut last.items);
    }
    let mut wires = open_items(link, items);
    let busy: Vec<SyncBusy> = last
      .live
      .iter()
      .filter(|l| last.now.saturating_sub(l.at) < BUSY_STALE_MS)
      .filter_map(|l| link.open::<Vec<SyncBusy>>("live", &l.body).ok())
      .flatten()
      .collect();
    self.chat_sync.live_version.store(last.live_version, Ordering::SeqCst);
    let (applied, view_changed) = {
      let mut locked = self.inner.lock().await;
      let before = locked.chat_sync.clone();
      let applied = {
        let mut guard = self.chat_sync.book();
        let Some(book) = guard.as_mut() else { return Ok(()) };
        // 等着的时候可能已经取过一部分
        let cursor = book.cursor;
        wires.retain(|(seq, _)| *seq > cursor);
        if wires.is_empty() && last.seq <= cursor {
          Applied::default()
        } else {
          apply(&mut locked, book, wires, last.seq.max(cursor)).map_err(LinkError::Other)?
        }
      };
      let alias = {
        let guard = self.chat_sync.book();
        guard.as_ref().map(|b| aliases(&locked.store, b)).unwrap_or_default()
      };
      locked.chat_sync.busy = busy
        .into_iter()
        .map(|mut b| {
          if let Some(key) = b.account.as_mut() {
            if let Some(mine) = alias.get(key) {
              *key = mine.clone();
            }
          }
          b
        })
        .collect();
      self.refresh_sync_view(&mut locked);
      locked.chat_sync.state = "ok".to_string();
      locked.chat_sync.error = None;
      let mut same = locked.chat_sync.clone();
      same.last_ok_ms = before.last_ok_ms;
      let view_changed = same != before;
      locked.chat_sync.last_ok_ms = now_ms();
      (applied, view_changed)
    };
    self.sync_after(applied, view_changed, app).await;
    Ok(())
  }

  async fn sync_after(&self, applied: Applied, view_changed: bool, app: Option<&AppHandle>) {
    for group in applied.removed {
      self.after_group_removed(&group.id, &group.messages);
    }
    if applied.changed {
      self.chat_sync.files.notify_one();
    }
    if let Some(app) = app.filter(|_| applied.changed || view_changed) {
      self.emit_current_snapshot(app).await;
    }
  }

  /// 收一次、发一次。测试也走这里
  pub(crate) async fn sync_once(self: &Arc<Self>, app: Option<&AppHandle>) -> Result<(), LinkError> {
    let Some((link, client)) = self.chat_sync.client() else { return Ok(()) };
    let _turn = self.chat_sync.turn.lock().await;
    self.sync_pull(&link, &client, app).await?;
    self.sync_push(&link, &client, app).await
  }

  async fn sync_say(&self, app: Option<&AppHandle>, state: &str, error: Option<String>) {
    let changed = {
      let mut locked = self.inner.lock().await;
      let changed = locked.chat_sync.state != state || locked.chat_sync.error != error;
      locked.chat_sync.state = state.to_string();
      locked.chat_sync.error = error;
      if state != "ok" {
        locked.chat_sync.busy.clear();
      }
      changed
    };
    if let Some(app) = app.filter(|_| changed) {
      self.emit_current_snapshot(app).await;
    }
  }

  async fn sync_session(self: &Arc<Self>, app: Option<&AppHandle>, round: u64) -> Result<(), LinkError> {
    let Some((link, client)) = self.chat_sync.client() else { return Ok(()) };
    self.chat_sync.open_house().map_err(LinkError::Other)?;
    let hello = client.hello(false).await?;
    self.chat_sync.remember_place();
    {
      let off = (now_ms() as i64 - hello.now as i64) / 1000;
      self.inner.lock().await.chat_sync.clock_off_secs = if off.abs() > 60 { off } else { 0 };
    }
    self.sync_once(app).await?;
    self.sync_say(app, "ok", None).await;
    self.chat_sync.files.notify_one();
    while self.chat_sync.round.load(Ordering::SeqCst) == round {
      let Some(since) = self.chat_sync.book().as_ref().map(|b| b.cursor) else { return Ok(()) };
      let poll = client.pull(since, self.chat_sync.live_version.load(Ordering::SeqCst), true);
      tokio::pin!(poll);
      loop {
        tokio::select! {
          page = &mut poll => {
            let page = page?;
            let _turn = self.chat_sync.turn.lock().await;
            if self.chat_sync.round.load(Ordering::SeqCst) != round {
              return Ok(());
            }
            self.sync_take(&link, &client, page, app).await?;
            // 有人在答时隔一会儿再说一声，不然另一台会以为停了
            self.sync_push(&link, &client, app).await?;
            break;
          }
          _ = self.chat_sync.wake.notified() => {
            // 一次操作常常连着存好几下，攒一起发
            tokio::time::sleep(std::time::Duration::from_millis(700)).await;
            let _turn = self.chat_sync.turn.lock().await;
            if self.chat_sync.round.load(Ordering::SeqCst) != round {
              return Ok(());
            }
            self.sync_push(&link, &client, app).await?;
            self.chat_sync.files.notify_one();
          }
          _ = self.chat_sync.kick.notified() => break,
        }
      }
    }
    Ok(())
  }

  pub(crate) fn start_chat_sync(self: &Arc<Self>, app: Option<AppHandle>) {
    if !self.chat_sync.linked() {
      return;
    }
    let round = self.chat_sync.round.fetch_add(1, Ordering::SeqCst) + 1;
    self.chat_sync.tried.lock().unwrap_or_else(|e| e.into_inner()).clear();
    let mgr = Arc::clone(self);
    let files_app = app.clone();
    tauri::async_runtime::spawn(async move {
      let app = app.as_ref();
      let mut pause = 2;
      while mgr.chat_sync.round.load(Ordering::SeqCst) == round {
        let began = std::time::Instant::now();
        let Some(link) = mgr.chat_sync.link() else { return };
        let Err(error) = mgr.sync_session(app, round).await else { return };
        if mgr.chat_sync.round.load(Ordering::SeqCst) != round {
          return;
        }
        if matches!(error, LinkError::Taken | LinkError::Empty) {
          // 别的设备把中转清空了，或者换了人用：这台停下来，本机的聊天不动
          mgr.forget_chat_link().await;
          mgr.sync_say(app, "", Some(link.explain(&error))).await;
          return;
        }
        if let LinkError::Offline(why) = &error {
          eprintln!("同步：{why}");
        }
        mgr.sync_say(app, "offline", Some(link.explain(&error))).await;
        if began.elapsed().as_secs() > 60 {
          pause = 2;
        }
        let wait = if error == LinkError::Busy { 600 } else { pause };
        tokio::select! {
          _ = tokio::time::sleep(std::time::Duration::from_secs(wait)) => {}
          _ = mgr.chat_sync.kick.notified() => {}
        }
        pause = (pause * 2).min(60);
      }
    });
    let mgr = Arc::clone(self);
    tauri::async_runtime::spawn(async move {
      loop {
        mgr.chat_sync.files.notified().await;
        if mgr.chat_sync.round.load(Ordering::SeqCst) != round {
          // 叫醒的可能是新的那一轮，转告一声
          mgr.chat_sync.files.notify_one();
          return;
        }
        while mgr.sync_next_file(files_app.as_ref()).await {}
      }
    });
  }

  /// 传一个文件：先发本机的，再收别人的。都没有了返回 false
  pub(crate) async fn sync_next_file(self: &Arc<Self>, app: Option<&AppHandle>) -> bool {
    let Some((link, client)) = self.chat_sync.client() else { return false };
    enum Job {
      Send(String, PathBuf),
      TooBig(String, u64),
      Fetch(String, PathBuf),
    }
    let job = {
      let locked = self.inner.lock().await;
      let cache = locked.app_data_dir.join("media_cache");
      let mut tried = self.chat_sync.tried.lock().unwrap_or_else(|e| e.into_inner());
      let mut messages: Vec<&GroupChatMessage> = locked
        .store
        .group_chats
        .iter()
        .flat_map(|g| &g.messages)
        .chain(
          locked
            .store
            .cue_direct_chats
            .iter()
            .filter(|c| c.provider_id.as_ref().is_some_and(|p| !p.is_cue()))
            .flat_map(|c| c.messages.iter().chain(c.archived_topics.iter().flat_map(|t| &t.messages))),
        )
        .filter(|m| !m.media.is_empty() && !is_running(m.status))
        .collect();
      messages.sort_by_key(|m| std::cmp::Reverse(m.created_at_ms));
      let recent = now_ms().saturating_sub(AUTO_FETCH_MS);
      messages.iter().flat_map(|m| m.media.iter().map(move |x| (*m, x))).find_map(|(m, x)| {
        let file = Self::validate_media_cache_filename(x.local_path.as_deref()?).ok()?.to_string();
        let path = cache.join(&file);
        match (&x.sync_blob_sha256, std::fs::metadata(&path).ok()) {
          (None, Some(meta)) => {
            if !tried.insert(format!("up:{file}")) {
              return None;
            }
            if meta.len() > MAX_FILE_BYTES || meta.len() == 0 {
              return x.size_bytes.is_none().then_some(Job::TooBig(file, meta.len()));
            }
            Some(Job::Send(file, path))
          }
          (Some(blob), None) => {
            let small = x.size_bytes.map_or(x.kind == "image", |n| n <= AUTO_FETCH_BYTES);
            if !small || m.created_at_ms < recent || !tried.insert(format!("down:{blob}")) {
              return None;
            }
            Some(Job::Fetch(blob.clone(), path))
          }
          _ => None,
        }
      })
    };
    let (file, size, blob) = match job {
      None => return false,
      Some(Job::Fetch(blob, path)) => {
        match client.get_file(&blob).await {
          Ok(Some(bytes)) => {
            if let Err(error) = Self::write_synced_file(&path, &bytes) {
              eprintln!("同步：{error}");
            } else if let Some(app) = app {
              self.emit_current_snapshot(app).await;
            }
          }
          Ok(None) => {}
          Err(LinkError::Offline(_) | LinkError::Busy) => {
            self.chat_sync.tried.lock().unwrap_or_else(|e| e.into_inner()).remove(&format!("down:{blob}"));
            return false;
          }
          Err(error) => eprintln!("同步：文件没取到，{}", link.explain(&error)),
        }
        return true;
      }
      Some(Job::TooBig(file, size)) => (file, size, None),
      Some(Job::Send(file, path)) => {
        let Ok(bytes) = tokio::fs::read(&path).await else { return true };
        match client.put_file(&bytes).await {
          Ok(id) => (file, bytes.len() as u64, Some(id)),
          Err(error) => {
            // 断了就等下次连上再传
            self.chat_sync.tried.lock().unwrap_or_else(|e| e.into_inner()).remove(&format!("up:{file}"));
            eprintln!("同步：文件没传上去，{}", link.explain(&error));
            return false;
          }
        }
      }
    };
    let mut locked = self.inner.lock().await;
    let mark = |messages: &mut Vec<GroupChatMessage>| {
      for m in messages.iter_mut().flat_map(|m| &mut m.media) {
        if m.local_path.as_deref() == Some(file.as_str()) {
          m.size_bytes.get_or_insert(size);
          if m.sync_blob_sha256.is_none() {
            m.sync_blob_sha256 = blob.clone();
          }
        }
      }
    };
    locked.store.group_chats.iter_mut().for_each(|g| mark(&mut g.messages));
    for chat in &mut locked.store.cue_direct_chats {
      mark(&mut chat.messages);
      chat.archived_topics.iter_mut().for_each(|t| mark(&mut t.messages));
    }
    locked.persist_or_notify(MessageWrites::All);
    true
  }

  fn write_synced_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("存放图片的位置不对")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("创建媒体缓存目录失败: {e}"))?;
    let half = dir.join(format!("sync-{}.part", Uuid::new_v4().simple()));
    std::fs::write(&half, bytes).map_err(|e| format!("写入下载媒体失败: {e}"))?;
    std::fs::rename(&half, path).map_err(|e| {
      let _ = std::fs::remove_file(&half);
      format!("写入下载媒体失败: {e}")
    })
  }

  /// 点开一个本机没有的文件。None：没开同步
  pub(super) async fn fetch_synced_file(&self, blob: Option<&str>, size: Option<u64>, path: &Path) -> Option<Result<(), String>> {
    let (link, client) = self.chat_sync.client()?;
    let Some(blob) = blob else {
      return Some(Err(if size.is_some_and(|n| n > MAX_FILE_BYTES) {
        "这个文件超过 30MB，没有同步，请在原来那台设备上看".to_string()
      } else {
        "这个文件还没传过来。打开原来那台设备上的一桌，等一会儿再试".to_string()
      }));
    };
    Some(match client.get_file(blob).await {
      Ok(Some(bytes)) => {
        let saved = Self::write_synced_file(path, &bytes);
        if let Some(dir) = path.parent() {
          Self::prune_media_cache_dir(dir);
        }
        saved
      }
      Ok(None) => Err("这个文件已经清掉了，请在原来那台设备上看".to_string()),
      Err(error) => Err(link.explain(&error)),
    })
  }

  async fn forget_chat_link(&self) {
    self.chat_sync.round.fetch_add(1, Ordering::SeqCst);
    self.chat_sync.kick.notify_one();
    let _turn = self.chat_sync.turn.lock().await;
    let mut locked = self.inner.lock().await;
    self.chat_sync.host.close_room();
    *self.chat_sync.book() = None;
    Book::erase(&self.chat_sync.dir);
    Room::erase(&self.chat_sync.dir);
    *self.chat_sync.busy_sent.lock().unwrap_or_else(|e| e.into_inner()) = (String::new(), 0);
    self.chat_sync.live_version.store(0, Ordering::SeqCst);
    // 正在扫码连新的，它的进度留着
    let pair = locked.chat_sync.pair.take();
    locked.chat_sync = ChatSyncView { pair, ..Default::default() };
  }

  async fn begin_chat_link(self: &Arc<Self>, link: ChatLink, claim: bool) -> Result<(), String> {
    let door = Door::to(&link)?;
    self.begin_chat_link_at(link, door, None, claim).await
  }

  /// 同一个 WiFi：这台电脑自己当中转
  pub(super) async fn begin_chat_host(self: &Arc<Self>, ip: std::net::Ipv4Addr) -> Result<(), String> {
    if self.chat_sync.linked() {
      return Ok(());
    }
    Room::erase(&self.chat_sync.dir);
    let room = Arc::new(Room::open(&self.chat_sync.dir)?);
    let link = ChatLink::create_lan((ip, self.chat_sync.host.port().unwrap_or(1)).into());
    let port = self.chat_sync.host.open_room(link.lan_psk(), Arc::clone(&room), None)?;
    let link = link.at(crate::lan_link::url_of((ip, port).into()));
    let begun = self.begin_chat_link_at(link, Door::Here(room), Some(port), true).await;
    if begun.is_err() {
      self.chat_sync.host.close_room();
    }
    begun
  }

  /// 手机扫了码，电脑给了连接信息
  pub(super) async fn begin_chat_guest(self: &Arc<Self>, app: Option<AppHandle>, link: ChatLink) -> Result<(), String> {
    if let Some(old) = self.chat_sync.link() {
      if old.same_key(&link) {
        self.chat_sync.kick();
        return Ok(());
      }
      self.chat_sync_leave(false).await?;
    }
    self.begin_chat_link(link, false).await?;
    self.start_chat_sync(app);
    Ok(())
  }

  async fn begin_chat_link_at(self: &Arc<Self>, link: ChatLink, door: Door, host: Option<u16>, claim: bool) -> Result<(), String> {
    if self.chat_sync.linked() {
      return Err("已经连着了，要换一个请先断开".to_string());
    }
    let dev = format!("dev-{}", Uuid::new_v4().simple());
    let client = RelayClient::new(link.clone(), &dev, door.clone());
    client.hello(claim).await.map_err(|e| link.explain(&e))?;
    let mut locked = self.inner.lock().await;
    // 上一次连接留下的文件编号，新的口令认不出来
    let clean = |messages: &mut Vec<GroupChatMessage>| {
      messages.iter_mut().flat_map(|m| &mut m.media).for_each(|m| m.sync_blob_sha256 = None);
    };
    locked.store.group_chats.iter_mut().for_each(|g| clean(&mut g.messages));
    for chat in &mut locked.store.cue_direct_chats {
      clean(&mut chat.messages);
      chat.archived_topics.iter_mut().for_each(|t| clean(&mut t.messages));
    }
    locked.persist()?;
    *self.chat_sync.book() = Some(Book::create(&self.chat_sync.dir, link, dev, door, host)?);
    let pair = locked.chat_sync.pair.take();
    locked.chat_sync = ChatSyncView { pair, ..self.chat_sync.first_view() };
    Ok(())
  }

  /// 第一台：用自己的中转开始同步
  pub async fn chat_sync_start(self: &Arc<Self>, app: Option<AppHandle>, url: &str) -> Result<ManagerSnapshot, String> {
    let link = ChatLink::create(url)?;
    if self.chat_sync.is_host() {
      // 从同一个 WiFi 换成中转：先占好中转，再断开原来的，免得两头落空
      let probe = RelayClient::new(link.clone(), "dev-0000000000000000", Door::to(&link)?);
      probe.hello(true).await.map_err(|e| link.explain(&e))?;
      self.chat_sync_leave(true).await?;
    }
    self.begin_chat_link(link, true).await?;
    self.start_chat_sync(app);
    Ok(self.get_snapshot().await)
  }

  /// 另一台：扫码或者贴连接码加入
  pub async fn chat_sync_join(self: &Arc<Self>, app: Option<AppHandle>, code: &str) -> Result<ManagerSnapshot, String> {
    if crate::lan_link::Ticket::is_one(code) {
      return self.chat_pair_join(app, code).await;
    }
    self.begin_chat_link(ChatLink::parse(code)?, false).await?;
    self.start_chat_sync(app);
    Ok(self.get_snapshot().await)
  }

  pub fn chat_sync_code(&self) -> Result<(String, String), String> {
    let code = self.chat_sync.book().as_ref().map(|b| b.link.code()).ok_or("还没开始同步")?;
    let svg = crate::sync_bundle::render_qr_svg(&code)?;
    Ok((code, svg))
  }

  /// everywhere：中转也清空，所有设备都停
  pub async fn chat_sync_leave(self: &Arc<Self>, everywhere: bool) -> Result<ManagerSnapshot, String> {
    if let Some((link, client)) = self.chat_sync.client() {
      if self.chat_sync.is_host() {
        // 这台就是中转，它断开就是都断开
        self.chat_sync.round.fetch_add(1, Ordering::SeqCst);
        let _ = client.reset().await;
      } else if everywhere {
        client.reset().await.map_err(|e| link.explain(&e))?;
        self.chat_sync.round.fetch_add(1, Ordering::SeqCst);
      } else {
        // 告诉别的设备一声；连不上也照样断开
        let dev = self.chat_sync.book().as_ref().map(|b| b.config.dev.clone()).unwrap_or_default();
        let bye = Wire::Device(WireDevice { id: dev, name: String::new(), platform: String::new(), accounts: Vec::new(), gone: true, faces: false, quotas: false });
        let id = link.opaque_id(&bye.name());
        if let Ok(body) = link.seal(&id, &bye) {
          let _ = client.push(&[PushItem { id, body: Some(body), base: 0, del: false }]).await;
          let _ = client.live("").await;
        }
      }
    }
    self.forget_chat_link().await;
    Ok(self.get_snapshot().await)
  }

  /// 用户说：别的设备上的 theirs，就是这台的 mine
  pub async fn chat_sync_match(self: &Arc<Self>, theirs: AccountKey, mine: AccountKey) -> Result<ManagerSnapshot, String> {
    if theirs.provider_id != mine.provider_id {
      return Err("两个号不是同一个平台的".to_string());
    }
    {
      let _turn = self.chat_sync.turn.lock().await;
      let mut locked = self.inner.lock().await;
      if !my_keys(&locked.store).contains(&mine) {
        return Err("这台设备上没有这个号".to_string());
      }
      let mut guard = self.chat_sync.book();
      let book = guard.as_mut().ok_or("还没开始同步")?;
      let taken = aliases(&locked.store, book).iter().any(|(k, m)| {
        *m == mine
          && book.devices.values().any(|d| {
            let has = |k: &AccountKey| d.accounts.iter().any(|a| a.p == k.provider_id && a.u == k.uuid);
            has(k) && has(&theirs)
          })
      });
      if taken {
        return Err("这个号已经和那台设备上的另一个号对上了".to_string());
      }
      book.said.insert(theirs, Some(mine));
      book.save_people().map_err(|e| format!("同步记录存不下来：{e}"))?;
      let alias = aliases(&locked.store, book);
      if relink(&mut locked, book, &alias)? {
        locked.persist()?;
      }
      drop(guard);
      self.refresh_sync_view(&mut locked);
    }
    self.chat_sync.wake.notify_one();
    Ok(self.get_snapshot().await)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::session_manager::tests::make_test_account;
  use std::process::{Child, Command, Stdio};

  /// 真的起一个中转（relay/server.mjs），两边都通过它收发
  struct Relay {
    child: Child,
    url: String,
    dir: PathBuf,
  }

  impl Drop for Relay {
    fn drop(&mut self) {
      let _ = self.child.kill();
      let _ = self.child.wait();
      let _ = std::fs::remove_dir_all(&self.dir);
    }
  }

  impl Relay {
    async fn start() -> Self {
      let dir = std::env::temp_dir().join(format!("yizhuo-relay-{}", Uuid::new_v4()));
      std::fs::create_dir_all(&dir).unwrap();
      let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
      let server = Path::new(env!("CARGO_MANIFEST_DIR")).join("../relay/server.mjs");
      let child = Command::new("node")
        .arg(server)
        .arg(port.to_string())
        .arg(dir.join("relay.db"))
        .stdout(Stdio::null())
        .spawn()
        .expect("测试要用到 node");
      for _ in 0..100 {
        if tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
          break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
      }
      Self { child, url: format!("http://127.0.0.1:{port}"), dir }
    }

    /// 中转存下来的原样内容
    fn raw(&self) -> Vec<u8> {
      let mut all = Vec::new();
      for name in ["relay.db", "relay.db-wal"] {
        all.extend(std::fs::read(self.dir.join(name)).unwrap_or_default());
      }
      all
    }
  }

  fn uuid(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012}")
  }

  fn key(n: u32) -> AccountKey {
    AccountKey { provider_id: ProviderId::muse(), uuid: uuid(n) }
  }

  fn text(id: &str, by: Option<&AccountKey>, content: &str, at: u64) -> GroupChatMessage {
    WireMessage {
      id: id.to_string(),
      role: if by.is_some() { "assistant" } else { "user" }.to_string(),
      by: by.cloned(),
      name: if by.is_some() { "小缪" } else { "我" }.to_string(),
      text: content.to_string(),
      at,
      ok: true,
      to: Vec::new(),
      err: None,
      stage: None,
      hop: 0,
      ch: None,
      media: Vec::new(),
      rid: None,
      reply: None,
      task: None,
    }
    .into_message()
  }

  async fn device(accounts: &[(u32, &str, Option<&str>)]) -> Arc<SessionManager> {
    let dir = std::env::temp_dir().join(format!("yizhuo-sync-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let mgr = Arc::new(SessionManager::new(dir));
    let mut locked = mgr.inner.lock().await;
    for (n, name, mail) in accounts {
      let mut acc = make_test_account(ProviderId::muse(), &uuid(*n), name);
      acc.account_email = mail.map(str::to_string);
      acc.auth_state = AuthState::Authenticated;
      // 这些绝不能离开本机
      acc.proxy_url = Some("socks5://user:SECRET-PROXY@10.0.0.1:1080".to_string());
      acc.proxy_session_nonce = Some("SECRET-NONCE".to_string());
      locked.store.accounts.push(acc);
    }
    locked.persist().unwrap();
    drop(locked);
    mgr
  }

  fn plain_group(id: &str, members: Vec<AccountKey>) -> GroupChatRecord {
    WireGroup {
      g: id.to_string(),
      name: "周末去哪".to_string(),
      created: 1,
      members,
      notice: String::new(),
      skills: Vec::new(),
      roles: Vec::new(),
      mode: GroupWorkflowMode::Parallel,
      hops: 2,
      lead_n: 0,
      lead: None,
      cross: true,
      back: true,
      revisits: 3,
      threads: Vec::new(),
    }
    .into_group()
  }

  async fn add_group(mgr: &SessionManager, id: &str, members: Vec<AccountKey>, messages: Vec<GroupChatMessage>) {
    let mut group = plain_group(id, members);
    group.messages = messages;
    let mut locked = mgr.inner.lock().await;
    locked.store.group_chats.push(group);
    locked.persist().unwrap();
  }

  async fn say(mgr: &SessionManager, group: &str, message: GroupChatMessage) {
    let mut locked = mgr.inner.lock().await;
    locked.store.group_chats.iter_mut().find(|g| g.id == group).unwrap().messages.push(message);
    locked.persist().unwrap();
  }

  async fn lines(mgr: &SessionManager, group: &str) -> Vec<String> {
    let locked = mgr.inner.lock().await;
    let found = locked.store.group_chats.iter().find(|g| g.id == group);
    found.map(|g| g.messages.iter().map(|m| m.content.clone()).collect()).unwrap_or_default()
  }

  async fn group(mgr: &SessionManager, id: &str) -> Option<GroupChatRecord> {
    mgr.inner.lock().await.store.group_chats.iter().find(|g| g.id == id).cloned()
  }

  async fn link(relay: &Relay, first: &Arc<SessionManager>, second: &Arc<SessionManager>) {
    first.begin_chat_link(ChatLink::create(&relay.url).unwrap(), true).await.unwrap();
    first.sync_once(None).await.unwrap();
    let (code, svg) = first.chat_sync_code().unwrap();
    assert!(svg.contains("<svg"));
    second.begin_chat_link(ChatLink::parse(&code).unwrap(), false).await.unwrap();
    second.sync_once(None).await.unwrap();
    first.sync_once(None).await.unwrap();
  }

  async fn settle(a: &Arc<SessionManager>, b: &Arc<SessionManager>) {
    for _ in 0..2 {
      a.sync_once(None).await.unwrap();
      b.sync_once(None).await.unwrap();
    }
  }

  async fn waiting(mgr: &SessionManager) -> Vec<String> {
    mgr.sync_collect().await.0.into_iter().map(|o| o.name).collect()
  }

  #[tokio::test]
  async fn both_sides_end_up_with_the_same_chat() {
    let relay = Relay::start().await;
    // 同一个 Muse 号，两台设备里的编号不一样，邮箱一样
    let pc = device(&[(1, "小缪", Some("Mia@Example.com")), (2, "阿二", None)]).await;
    let phone = device(&[(11, "手机上的小缪", Some("mia@example.com"))]).await;
    let old: Vec<_> = (0..300u64).map(|n| text(&format!("m{n}"), Some(&key(1)), &format!("第{n}句"), 1000 + n)).collect();
    add_group(&pc, "g1", vec![key(1), key(2)], old).await;
    add_group(&phone, "g2", vec![key(11)], vec![text("p1", None, "手机上先聊的", 50)]).await;
    link(&relay, &pc, &phone).await;

    let there = group(&phone, "g1").await.expect("手机上要有电脑的群");
    assert_eq!(there.members, vec![key(11), key(2)], "小缪换成手机上的号，阿二手机上没登录，照样留着");
    assert_eq!(there.messages.last().unwrap().content, "第299句");
    assert_eq!(there.messages.last().unwrap().sender, Some(key(11)));
    let all = {
      let locked = phone.inner.lock().await;
      let mut one = [there.clone()];
      locked.storage.include_history(&mut one, &mut []).unwrap();
      one[0].messages.len()
    };
    assert_eq!(all, 300, "以前的也都在");
    assert_eq!(lines(&pc, "g2").await, ["手机上先聊的"]);
    assert_eq!(group(&pc, "g2").await.unwrap().members, vec![key(1)]);
    let view = phone.get_snapshot().await.chat_sync;
    assert_eq!(view.others.iter().map(|o| o.name.as_str()).collect::<Vec<_>>(), ["阿二"]);
    assert_eq!(view.devices.len(), 2);

    // 手机上接着聊，电脑收到；没有东西来回弹
    say(&phone, "g1", text("p2", None, "那就去海边", now_ms())).await;
    settle(&phone, &pc).await;
    assert_eq!(lines(&pc, "g1").await.last().unwrap(), "那就去海边");
    assert!(waiting(&pc).await.is_empty() && waiting(&phone).await.is_empty(), "同步完就该安静");

    // 中转上什么都看不懂，登录信息压根没发
    let raw = String::from_utf8_lossy(&relay.raw()).to_string();
    // 密文是一长串字母，三个字母会碰巧撞上，所以邮箱带着 @ 查；大小写都算
    let raw = raw.to_lowercase();
    for secret in ["海边", "周末", "小缪", "example.com", "SECRET", "Mia@", &uuid(1)] {
      assert!(!raw.contains(&secret.to_lowercase()), "中转里不该看到 {secret}");
    }
  }

  fn picture(seed: u32, side: u32) -> String {
    use base64::Engine;
    let mut n = seed;
    let noise = image::RgbaImage::from_fn(side, side, |_, _| {
      n = n.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
      image::Rgba([(n >> 8) as u8, (n >> 16) as u8, (n >> 24) as u8, 255])
    });
    let mut out = std::io::Cursor::new(Vec::new());
    noise.write_to(&mut out, image::ImageFormat::Png).unwrap();
    format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(out.into_inner()))
  }

  async fn wear(mgr: &SessionManager, n: u32, img: Option<&str>) {
    let mut locked = mgr.inner.lock().await;
    account_of(&mut locked.store, &key(n)).unwrap().avatar_url = img.map(str::to_string);
    locked.persist().unwrap();
  }

  async fn face(mgr: &SessionManager, n: u32) -> Option<String> {
    account_of(&mut mgr.inner.lock().await.store, &key(n)).and_then(|a| a.avatar_url.clone())
  }

  #[tokio::test]
  async fn avatars_follow_the_account_to_the_phone() {
    let relay = Relay::start().await;
    let pc = device(&[(1, "小缪", Some("a@b.co")), (2, "阿二", Some("b@b.co")), (3, "老三", None), (4, "小四", Some("d@b.co"))]).await;
    // 第一个号两边编号不一样，第二个手机上自己有头像，第三个编号一样，第四个手机上还没登录
    let phone = device(&[(11, "小缪", Some("a@b.co")), (12, "阿二", Some("b@b.co")), (3, "老三", None)]).await;
    let (one, two, own, three, four) = (picture(1, 24), picture(2, 24), picture(3, 24), picture(4, 300), picture(5, 24));
    assert!(three.len() > 100_000);
    wear(&pc, 1, Some(&one)).await;
    wear(&pc, 2, Some(&two)).await;
    wear(&pc, 3, Some(&three)).await;
    wear(&pc, 4, Some(&four)).await;
    wear(&phone, 12, Some(&own)).await;
    wear(&phone, 11, Some("https://example.com/gone.png")).await;
    link(&relay, &pc, &phone).await;
    settle(&pc, &phone).await;
    assert_eq!(face(&phone, 11).await.as_deref(), Some(one.as_str()));
    assert_eq!(face(&phone, 12).await.as_deref(), Some(own.as_str()), "手机自己有的不动");
    assert_eq!(face(&pc, 2).await.as_deref(), Some(two.as_str()));
    let small = face(&phone, 3).await.expect("太大的换成小图也要到");
    assert!(is_face(&small) && small.len() < three.len());
    assert_eq!(face(&pc, 3).await.as_deref(), Some(three.as_str()), "电脑上的原样不动");
    settle(&pc, &phone).await;
    assert!(waiting(&pc).await.is_empty() && waiting(&phone).await.is_empty(), "同步完就该安静，不能来回发");

    // 手机后来才登录的号，头像早就到了，补上
    {
      let mut locked = phone.inner.lock().await;
      let mut acc = make_test_account(ProviderId::muse(), &uuid(14), "小四");
      acc.account_email = Some("d@b.co".to_string());
      locked.store.accounts.push(acc);
      locked.persist().unwrap();
    }
    settle(&phone, &pc).await;
    assert_eq!(face(&phone, 14).await.as_deref(), Some(four.as_str()));

    // 电脑上换了头像，手机跟着换；换成空的不跟
    let new = picture(6, 24);
    wear(&pc, 1, Some(&new)).await;
    settle(&pc, &phone).await;
    assert_eq!(face(&phone, 11).await.as_deref(), Some(new.as_str()));
    wear(&pc, 1, None).await;
    settle(&pc, &phone).await;
    assert_eq!(face(&phone, 11).await.as_deref(), Some(new.as_str()));
    let raw = String::from_utf8_lossy(&relay.raw()).to_string();
    assert!(!raw.contains("data:image") && !raw.contains(&new[40..90]), "中转看不到头像");
  }

  /// 12-26 真 iPhone 上头像没出来：电脑显示得出来，存的却只是一个网址，一直没发
  #[tokio::test]
  async fn an_avatar_kept_as_a_web_address_reaches_the_phone() {
    use base64::Engine;
    let relay = Relay::start().await;
    let pc = device(&[(1, "小缪", None), (2, "阿二", None), (3, "老三", None)]).await;
    let phone = device(&[(1, "小缪", None), (2, "阿二", None), (3, "老三", None)]).await;
    let (good, gone, own) = ("https://cdn.example.com/a.png?sig=1", "https://cdn.example.com/gone.png", picture(9, 24));
    wear(&pc, 1, Some(good)).await;
    wear(&pc, 2, Some(gone)).await;
    wear(&pc, 3, Some(&own)).await;
    link(&relay, &pc, &phone).await;
    settle(&pc, &phone).await;
    assert_eq!(face(&phone, 1).await, None, "光有网址，手机什么都收不到");
    let photo = picture(7, 300);
    let raw = base64::engine::general_purpose::STANDARD.decode(photo.split_once(',').unwrap().1).unwrap();
    let asked = std::sync::Mutex::new(Vec::new());
    let web = |_: ProviderId, url: String| {
      asked.lock().unwrap().push(url.clone());
      let raw = raw.clone();
      async move { (url == good).then_some(raw) }
    };
    let report = async |mgr: &SessionManager| {
      let locked = mgr.inner.lock().await;
      mgr.faces_report(&locked.store, &locked.chat_sync)
    };
    let before = report(&pc).await;
    assert_eq!(before["accounts"][0]["stored"], "web address (cdn.example.com)");
    assert_eq!(before["accounts"][0]["sent"], "no");
    assert_eq!(before["accounts"][2]["sent"], "yes");
    assert!(pc.faces_from_web(web).await);
    assert!(!pc.faces_from_web(web).await, "取过的不马上再取");
    assert_eq!(*asked.lock().unwrap(), [good, gone]);
    settle(&pc, &phone).await;
    let got = face(&phone, 1).await.expect("取成图片以后，手机上就有了，不用重新扫码");
    assert!(is_face(&got) && got.len() < photo.len());
    assert_eq!(face(&pc, 1).await.as_deref(), Some(got.as_str()));
    assert_eq!(face(&pc, 2).await.as_deref(), Some(gone), "取不到的先留着");
    assert_eq!(face(&phone, 2).await, None);
    assert_eq!(face(&phone, 3).await.as_deref(), Some(own.as_str()));
    let after = report(&pc).await;
    assert_eq!(after["accounts"][0]["sent"], "yes");
    assert_eq!(after["accounts"][0]["onOtherDevices"], 1);
    assert_eq!(after["accounts"][1]["fetched"], "no answer");
    assert_eq!(after["otherDevices"][0]["takesPictures"], true);
    assert_eq!(report(&phone).await["receivedPictures"], 2);
    let text = format!("{before}{after}");
    assert!(!text.contains("sig=1") && !text.contains("a.png") && !text.contains("小缪") && !text.contains("base64"), "日志里不带网址和名字：{text}");
    settle(&pc, &phone).await;
    assert!(waiting(&pc).await.is_empty() && waiting(&phone).await.is_empty());
    assert!(face_of(b"<html>sign in</html>").is_none() && face_of(b"").is_none());
    assert!(face_of(&[&[0xff, 0xd8, 0xff][..], &[0; 900_000]].concat()).is_none(), "坏的大图不要");
  }

  #[tokio::test]
  async fn a_phone_that_updates_later_still_gets_avatars() {
    let relay = Relay::start().await;
    let pc = device(&[(1, "小缪", None)]).await;
    let phone = device(&[(1, "小缪", None)]).await;
    link(&relay, &pc, &phone).await;
    settle(&pc, &phone).await;
    let says = |able: bool| {
      let mut guard = pc.chat_sync.book();
      guard.as_mut().unwrap().devices.values_mut().for_each(|d| d.faces = able);
    };
    // 手机还是旧版：不发给它，免得它翻过去就再也收不到
    says(false);
    let img = picture(1, 24);
    wear(&pc, 1, Some(&img)).await;
    assert!(waiting(&pc).await.is_empty());
    settle(&pc, &phone).await;
    assert_eq!(face(&phone, 1).await, None);
    // 手机更新了，不用重新扫码
    says(true);
    settle(&pc, &phone).await;
    assert_eq!(face(&phone, 1).await.as_deref(), Some(img.as_str()));
    // 旧版本发来的设备信息里没有这一项，读得懂，当它收不了
    let old: Wire = serde_json::from_str(r#"{"t":"dev","id":"x","name":"n","platform":"ios","accounts":[]}"#).unwrap();
    assert!(matches!(old, Wire::Device(d) if !d.faces));
  }

  /// 手机先更新、电脑后更新：电脑还是旧版时没记下手机收得了头像
  #[tokio::test]
  async fn avatars_come_when_the_computer_updates_last() {
    let relay = Relay::start().await;
    let pc = device(&[(1, "小缪", None)]).await;
    let phone = device(&[(1, "小缪", None)]).await;
    link(&relay, &pc, &phone).await;
    settle(&pc, &phone).await;
    let img = picture(1, 24);
    wear(&pc, 1, Some(&img)).await;
    // 两边都当对方是旧版；电脑刚更新，会把自己的情况重新发一次，手机不会
    for mgr in [&pc, &phone] {
      let mut guard = mgr.chat_sync.book();
      guard.as_mut().unwrap().devices.values_mut().for_each(|d| d.faces = false);
    }
    {
      let mut guard = pc.chat_sync.book();
      let book = guard.as_mut().unwrap();
      let mine = format!("a:{}", book.config.dev);
      book.entries.get_mut(&mine).unwrap().stamp.clear();
    }
    settle(&pc, &phone).await;
    settle(&pc, &phone).await;
    assert_eq!(face(&phone, 1).await.as_deref(), Some(img.as_str()));
    // 说过一遍就够，不会两台来回说个没完
    settle(&pc, &phone).await;
    assert!(waiting(&pc).await.is_empty() && waiting(&phone).await.is_empty());
  }

  fn used(percent: u8) -> QuotaDetail {
    QuotaDetail {
      plan_label: "Muse Pro".to_string(),
      plan_value: format!("已用 {percent}%"),
      plan_subtext: Some("将在 1月2日重置".to_string()),
      plan_used_percent: Some(percent),
      ..Default::default()
    }
  }

  /// 就像网页里问到了一样
  async fn ask(mgr: &SessionManager, n: u32, percent: u8, at: u64) {
    let mut locked = mgr.inner.lock().await;
    let acc = account_of(&mut locked.store, &key(n)).unwrap();
    (acc.quota_detail, acc.quota_at_ms, acc.quota_borrowed) = (Some(used(percent)), at, false);
    locked.persist().unwrap();
  }

  async fn quota(mgr: &SessionManager, n: u32) -> Option<(u8, bool)> {
    let mut locked = mgr.inner.lock().await;
    let acc = account_of(&mut locked.store, &key(n))?;
    Some((acc.quota_detail.as_ref()?.plan_used_percent?, acc.quota_borrowed))
  }

  async fn sign_in(mgr: &SessionManager, state: AuthState) {
    let mut locked = mgr.inner.lock().await;
    locked.store.accounts.iter_mut().for_each(|a| a.auth_state = state);
    locked.persist().unwrap();
  }

  /// 手机自己问到的只有一句「额度充足」，没有数字：右边是空的，不能挡住电脑传来的
  #[tokio::test]
  async fn an_answer_without_a_number_does_not_block_the_computers() {
    let relay = Relay::start().await;
    let now = now_ms();
    let pc = device(&[(1, "小缪", None), (2, "阿二", None)]).await;
    let phone = device(&[(1, "小缪", None), (2, "阿二", None)]).await;
    sign_in(&pc, AuthState::Authenticated).await;
    sign_in(&phone, AuthState::Authenticated).await;
    let vague = async |n: u32| {
      let mut locked = phone.inner.lock().await;
      let acc = account_of(&mut locked.store, &key(n)).unwrap();
      acc.quota_detail = Some(QuotaDetail { plan_label: "基础额度".to_string(), plan_value: "额度充足".to_string(), ..Default::default() });
      (acc.quota_text, acc.quota_at_ms, acc.quota_borrowed) = (Some("额度充足".to_string()), now_ms(), false);
      locked.persist().unwrap();
    };
    vague(1).await;
    ask(&pc, 1, 36, now - 60_000).await;
    // 基础用完、额外还有，跟他电脑上那几个一样
    {
      let mut locked = pc.inner.lock().await;
      let acc = account_of(&mut locked.store, &key(2)).unwrap();
      acc.quota_detail = Some(QuotaDetail {
        extra_label: Some("额外的使用额度".to_string()),
        extra_value: Some("已使用 23%".to_string()),
        extra_subtext: Some("从不过期".to_string()),
        extra_used_percent: Some(23),
        ..used(100)
      });
      acc.quota_at_ms = 0;
      locked.persist().unwrap();
    }
    link(&relay, &pc, &phone).await;
    settle(&pc, &phone).await;
    assert_eq!(quota(&phone, 1).await, Some((36, true)));
    assert_eq!(quota(&phone, 2).await, Some((100, true)));
    // 手机开机又问了一次，还是没数字：把听来的补回去，不用等电脑再说
    vague(1).await;
    settle(&phone, &pc).await;
    assert_eq!(quota(&phone, 1).await, Some((36, true)));
    settle(&phone, &pc).await;
    assert!(waiting(&pc).await.is_empty() && waiting(&phone).await.is_empty());
  }

  /// 12-26 真 iPhone 上 14 个 Muse 都没有额度：iPhone 自己问不到，扫码也没带
  #[tokio::test]
  async fn the_computer_tells_the_phone_how_much_is_used() {
    let relay = Relay::start().await;
    let now = now_ms();
    let pc = device(&[(1, "小缪", Some("a@b.co")), (2, "阿二", None), (3, "老三", None), (4, "小四", None), (5, "小五", None)]).await;
    let phone = device(&[(11, "小缪", Some("a@b.co")), (2, "阿二", None), (3, "老三", None), (4, "小四", None), (5, "小五", None)]).await;
    sign_in(&pc, AuthState::Authenticated).await;
    sign_in(&phone, AuthState::Authenticated).await;
    ask(&pc, 1, 36, now).await;
    // 手机刚自己问到的不动；手机上很久以前的换掉；放了两天的「用完了」不当真
    ask(&pc, 2, 50, now).await;
    ask(&phone, 2, 51, now).await;
    ask(&pc, 3, 70, now).await;
    ask(&phone, 3, 10, now - 5 * 3_600_000).await;
    ask(&pc, 4, 100, now - 48 * 3_600_000).await;
    ask(&pc, 5, 20, 0).await;
    link(&relay, &pc, &phone).await;
    settle(&pc, &phone).await;
    assert_eq!(quota(&phone, 11).await, Some((36, true)));
    assert_eq!(quota(&phone, 2).await, Some((51, false)));
    assert_eq!(quota(&phone, 3).await, Some((70, true)));
    assert_eq!(quota(&phone, 4).await, None);
    assert_eq!(quota(&phone, 5).await, Some((20, true)), "不知道什么时候问的也先给看");
    assert_eq!(quota(&pc, 1).await, Some((36, false)), "电脑上的不动");
    settle(&pc, &phone).await;
    assert!(waiting(&pc).await.is_empty() && waiting(&phone).await.is_empty(), "听来的不往回说，同步完就安静");

    // 又用掉一些，手机跟着变；数字没变就不一直发，过半小时说一声
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    ask(&pc, 1, 81, now_ms()).await;
    settle(&pc, &phone).await;
    assert_eq!(quota(&phone, 11).await, Some((81, true)));
    ask(&pc, 1, 81, now_ms() + 60_000).await;
    assert!(waiting(&pc).await.is_empty());
    ask(&pc, 1, 81, now_ms() + 31 * 60_000).await;
    assert_eq!(waiting(&pc).await.len(), 1);
    settle(&pc, &phone).await;

    // 手机上退出登录再登回来，不用等电脑再说一遍
    {
      let mut locked = phone.inner.lock().await;
      let acc = account_of(&mut locked.store, &key(11)).unwrap();
      crate::session_manager::chat_quota::clear_quota(acc);
      acc.auth_state = AuthState::LoggedOut;
    }
    settle(&phone, &pc).await;
    assert_eq!(quota(&phone, 11).await, None);
    sign_in(&phone, AuthState::Authenticated).await;
    settle(&phone, &pc).await;
    assert_eq!(quota(&phone, 11).await, Some((81, true)));
    // 存了再读，还在
    let dir = {
      let mut locked = phone.inner.lock().await;
      locked.persist().unwrap();
      locked.app_data_dir.clone()
    };
    let saved = crate::storage::load_or_migrate_store(&dir.join("accounts.json")).store;
    let acc = saved.accounts.iter().find(|a| a.uuid == uuid(11)).unwrap();
    assert!(acc.quota_borrowed && acc.quota_at_ms > 0 && acc.quota_detail == Some(used(81)));
    let raw = String::from_utf8_lossy(&relay.raw()).to_string();
    assert!(!raw.contains("Muse Pro") && !raw.contains("planValue"), "中转看不到额度");
  }

  /// 手机先更新、电脑后更新，和电脑先更新，都要能补上；旧版听不懂就不说
  #[tokio::test]
  async fn quotas_come_whichever_side_updates_last() {
    for computer_last in [true, false] {
      let relay = Relay::start().await;
      let pc = device(&[(1, "小缪", None)]).await;
      let phone = device(&[(1, "小缪", None)]).await;
      sign_in(&pc, AuthState::Authenticated).await;
      sign_in(&phone, AuthState::Authenticated).await;
      link(&relay, &pc, &phone).await;
      settle(&pc, &phone).await;
      for mgr in [&pc, &phone] {
        let mut guard = mgr.chat_sync.book();
        guard.as_mut().unwrap().devices.values_mut().for_each(|d| d.quotas = false);
      }
      ask(&pc, 1, 36, now_ms()).await;
      assert!(waiting(&pc).await.is_empty(), "对方听不懂就不说");
      {
        let last = if computer_last { &pc } else { &phone };
        let mut guard = last.chat_sync.book();
        let book = guard.as_mut().unwrap();
        let mine = format!("a:{}", book.config.dev);
        book.entries.get_mut(&mine).unwrap().stamp.clear();
      }
      settle(&pc, &phone).await;
      settle(&pc, &phone).await;
      assert_eq!(quota(&phone, 1).await, Some((36, true)), "电脑后更新：{computer_last}");
      settle(&pc, &phone).await;
      assert!(waiting(&pc).await.is_empty() && waiting(&phone).await.is_empty());
    }
  }

  #[test]
  fn only_real_pictures_count_as_avatars() {
    assert!(is_face(&picture(1, 24)));
    for bad in [
      "",
      "https://example.com/a.png",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:text/html;base64,PGI+",
      "data:image/png;base64,",
      "data:image/png;base64,AAAA\" onerror=\"x",
    ] {
      assert!(!is_face(bad), "{bad}");
    }
    assert!(!is_face(&format!("data:image/png;base64,{}", "A".repeat(600_000))));
    assert_ne!(face_mark(&picture(1, 24)), face_mark(&picture(2, 24)));
  }

  #[test]
  fn only_listed_things_can_leave_this_device() {
    let mut acc = make_test_account(ProviderId::muse(), &uuid(1), "小缪");
    acc.account_email = Some("mia@example.com".to_string());
    acc.proxy_url = Some("socks5://u:SECRET@h:1".to_string());
    acc.proxy_session_nonce = Some("SECRET".to_string());
    let mut store = AccountsStoreFile { accounts: vec![acc], ..Default::default() };
    store.settings.webdav.auth_token = "SECRET".to_string();
    store.settings.webdav.sync_passphrase = "SECRET".to_string();
    let mut message = text("m", Some(&key(1)), "你好", 1);
    let mut task = GroupReplyTask::new("u", "SECRET", GroupTaskKind::Reply);
    task.submitted_prompt = Some("SECRET".to_string());
    message.task = Some(Box::new(task));
    message.media.push(GroupMediaAttachment {
      kind: "file".into(),
      url: "file:///C:/SECRET".into(),
      mime_type: None,
      name: None,
      local_path: Some("../SECRET".into()),
      text_preview: None,
      size_bytes: None,
      sync_blob_sha256: None,
    });
    let mut group = plain_group("g", vec![key(1)]);
    group.messages.push(message);
    store.group_chats.push(group);
    let link = ChatLink::create("https://relay.example.com").unwrap();
    let mut wires = wires_of(&store.group_chats, &store.cue_direct_chats);
    wires.push(Wire::Device(WireDevice::of(&link, "dev", &store, &HashMap::new())));
    let sent = serde_json::to_string(&wires).unwrap();
    assert!(!sent.contains("SECRET"), "{sent}");
    assert!(!sent.contains("example.com"), "邮箱只发指纹");
    // 以后有人往这些结构里加东西，这里会拦一下，先想清楚能不能发
    let device = serde_json::to_value(wires.last().unwrap()).unwrap();
    let mut fields: Vec<_> = device["accounts"][0].as_object().unwrap().keys().cloned().collect();
    fields.sort();
    assert_eq!(fields, ["name", "p", "u", "who"]);
  }

  #[tokio::test]
  async fn the_other_side_never_answers_it_again() {
    let relay = Relay::start().await;
    let pc = device(&[(1, "小缪", Some("a@b.co"))]).await;
    let phone = device(&[(11, "小缪", Some("a@b.co"))]).await;
    add_group(&pc, "g", vec![key(1)], Vec::new()).await;
    link(&relay, &pc, &phone).await;

    say(&pc, "g", text("u1", None, "写首诗", now_ms())).await;
    let mut reply = text("a1", Some(&key(1)), "", now_ms() + 1);
    reply.status = GroupReplyStatus::Queued;
    let mut task = GroupReplyTask::new("u1", "写首诗", GroupTaskKind::Reply);
    // 断线在等网络的也一样，只由这台补答
    task.waiting_link_ms = Some(now_ms());
    reply.task = Some(Box::new(task));
    say(&pc, "g", reply).await;
    settle(&pc, &phone).await;
    assert_eq!(lines(&phone, "g").await, ["写首诗"], "没答完的不过去");
    let busy = phone.get_snapshot().await.chat_sync.busy;
    assert_eq!(busy.len(), 1, "手机上看得到谁正在答");
    assert_eq!(busy[0].account, Some(key(11)));

    {
      let mut locked = pc.inner.lock().await;
      let m = locked.store.group_chats[0].messages.last_mut().unwrap();
      m.status = GroupReplyStatus::Done;
      m.content = "床前明月光".to_string();
      locked.persist().unwrap();
    }
    settle(&pc, &phone).await;
    assert_eq!(lines(&phone, "g").await, ["写首诗", "床前明月光"]);
    let got = group(&phone, "g").await.unwrap().messages.pop().unwrap();
    assert_eq!(got.status, GroupReplyStatus::Done);
    let task = got.task.unwrap();
    assert_eq!((task.user_msg_id.as_str(), task.waiting_link_ms, task.submitted_prompt), ("u1", None, None));
    assert!(phone.get_snapshot().await.chat_sync.busy.is_empty());

    // 正在重答的那条，别人发来的旧样子不能盖掉它
    {
      let mut locked = phone.inner.lock().await;
      let m = locked.store.group_chats[0].messages.last_mut().unwrap();
      m.status = GroupReplyStatus::Streaming;
      m.content = "重新".to_string();
      locked.persist().unwrap();
    }
    {
      let mut locked = pc.inner.lock().await;
      locked.store.group_chats[0].messages.last_mut().unwrap().content = "床前明月光，疑是地上霜".to_string();
      locked.persist().unwrap();
    }
    settle(&pc, &phone).await;
    assert_eq!(lines(&phone, "g").await[1], "重新");
  }

  #[tokio::test]
  async fn edits_made_offline_on_both_sides_are_kept() {
    let relay = Relay::start().await;
    let pc = device(&[(1, "一", Some("1@b.co")), (2, "二", Some("2@b.co")), (3, "三", Some("3@b.co"))]).await;
    let phone = device(&[(11, "一", Some("1@b.co")), (12, "二", Some("2@b.co")), (13, "三", Some("3@b.co"))]).await;
    add_group(&pc, "g", vec![key(1), key(2)], Vec::new()).await;
    link(&relay, &pc, &phone).await;
    {
      let mut locked = pc.inner.lock().await;
      locked.store.group_chats[0].name = "电脑改的名".to_string();
      locked.store.group_chats[0].members.push(key(3));
      locked.persist().unwrap();
    }
    {
      let mut locked = phone.inner.lock().await;
      locked.store.group_chats[0].shared_context = "手机写的公告".to_string();
      locked.store.group_chats[0].members.retain(|m| *m != key(12));
      locked.persist().unwrap();
    }
    say(&pc, "g", text("c1", None, "电脑先说", 10_000)).await;
    say(&phone, "g", text("d1", None, "手机后说", 10_500)).await;
    say(&pc, "g", text("c2", None, "电脑又说", 11_000)).await;
    settle(&pc, &phone).await;
    settle(&pc, &phone).await;
    let (a, b) = (group(&pc, "g").await.unwrap(), group(&phone, "g").await.unwrap());
    for g in [&a, &b] {
      assert_eq!((g.name.as_str(), g.shared_context.as_str()), ("电脑改的名", "手机写的公告"));
      assert_eq!(g.messages.iter().map(|m| m.content.as_str()).collect::<Vec<_>>(), ["电脑先说", "手机后说", "电脑又说"]);
    }
    assert_eq!(a.members, vec![key(1), key(3)]);
    assert_eq!(b.members, vec![key(11), key(13)]);
    assert!(waiting(&pc).await.is_empty() && waiting(&phone).await.is_empty());
  }

  #[tokio::test]
  async fn clearing_and_dissolving_reach_the_other_side() {
    let relay = Relay::start().await;
    let pc = device(&[(1, "一", Some("1@b.co"))]).await;
    let phone = device(&[(11, "一", Some("1@b.co"))]).await;
    for id in ["clear", "gone", "keep"] {
      add_group(&pc, id, vec![key(1)], (0..200).map(|n| text(&format!("{id}{n}"), None, "旧的", 1000 + n)).collect()).await;
    }
    link(&relay, &pc, &phone).await;
    pc.clear_group_messages("clear".to_string()).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    say(&pc, "clear", text("n1", None, "清完再聊", now_ms())).await;
    // 解散群的命令要有窗口才能调，这里直接走它后半段
    for id in ["gone", "keep"] {
      let mut locked = pc.inner.lock().await;
      locked.store.group_chats.retain(|g| g.id != id);
      locked.persist().unwrap();
      pc.chat_sync.group_gone(id);
    }
    // 电脑解散之后，手机没联网，还在 keep 里聊
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    say(&phone, "keep", text("late", None, "我还要用", now_ms())).await;
    settle(&pc, &phone).await;
    settle(&pc, &phone).await;
    assert_eq!(lines(&phone, "clear").await, ["清完再聊"]);
    let mut one = [group(&phone, "clear").await.unwrap()];
    phone.inner.lock().await.storage.include_history(&mut one, &mut []).unwrap();
    assert_eq!(one[0].messages.len(), 1, "翻篇存起来的旧消息也清掉");
    assert!(group(&phone, "gone").await.is_none());
    assert_eq!(lines(&phone, "keep").await.last().unwrap(), "我还要用");
    assert_eq!(lines(&pc, "keep").await.last().unwrap(), "我还要用", "解散后又有人聊，群回来");

    // 再来一台新设备，看不到清掉和解散的
    let tablet = device(&[]).await;
    tablet.begin_chat_link(ChatLink::parse(&pc.chat_sync_code().unwrap().0).unwrap(), false).await.unwrap();
    tablet.sync_once(None).await.unwrap();
    assert_eq!(lines(&tablet, "clear").await, ["清完再聊"]);
    assert!(group(&tablet, "gone").await.is_none());
  }

  #[tokio::test]
  async fn private_chats_follow_and_unknown_accounts_can_be_matched_by_hand() {
    let relay = Relay::start().await;
    let pc = device(&[(1, "没邮箱的号", None)]).await;
    let phone = device(&[(11, "手机登的号", None)]).await;
    {
      let mut locked = pc.inner.lock().await;
      let store = &mut locked.store;
      topic_messages(store, &key(1), "t1").push(text("x1", None, "私聊一句", 100));
      let chat = &mut store.cue_direct_chats[0];
      chat.messages.push(text("x2", Some(&key(1)), "收到", 101));
      chat.thread_url = Some("https://muse.ai/c/abc".to_string());
      locked.persist().unwrap();
    }
    add_group(&pc, "g", vec![key(1)], vec![text("m1", Some(&key(1)), "在", 5)]).await;
    link(&relay, &pc, &phone).await;
    let snap = phone.get_snapshot().await;
    assert_eq!(snap.cue_direct_chats.len(), 1, "对不上号也先存着，不丢");
    assert_eq!(snap.cue_direct_chats[0].account_uuid, uuid(1));
    assert_eq!(snap.chat_sync.others[0].name, "没邮箱的号");
    assert_eq!(snap.group_chats[0].messages[0].sender_name, "小缪", "显示原来的名字，不会算到别人头上");

    phone.chat_sync_match(key(1), key(11)).await.unwrap();
    settle(&phone, &pc).await;
    let snap = phone.get_snapshot().await;
    assert!(snap.chat_sync.others.is_empty());
    assert_eq!(snap.group_chats[0].members, vec![key(11)]);
    assert_eq!(snap.group_chats[0].messages[0].sender, Some(key(11)));
    let chat = &snap.cue_direct_chats[0];
    assert_eq!((snap.cue_direct_chats.len(), chat.account_uuid.as_str()), (1, uuid(11).as_str()));
    assert_eq!(chat.messages.len(), 2);
    assert_eq!(chat.thread_url.as_deref(), Some("https://muse.ai/c/abc"), "接着同一段对话聊");
    // 电脑不用再选一次；它自己的编号没变
    let snap = pc.get_snapshot().await;
    assert!(snap.chat_sync.others.is_empty());
    assert_eq!(snap.group_chats[0].members, vec![key(1)]);
    {
      let mut locked = phone.inner.lock().await;
      topic_messages(&mut locked.store, &key(11), "t1").push(text("x3", None, "手机接着聊", 200));
      locked.persist().unwrap();
    }
    settle(&phone, &pc).await;
    let snap = pc.get_snapshot().await;
    assert_eq!(snap.cue_direct_chats[0].messages.last().unwrap().content, "手机接着聊");
    assert!(waiting(&pc).await.is_empty() && waiting(&phone).await.is_empty());

    // 电脑另起一段聊了更新的，手机跟过去，旧的进历史话题
    {
      let mut locked = pc.inner.lock().await;
      SessionManager::archive_current_direct_topic(&mut locked.store.cue_direct_chats[0]);
      topic_messages(&mut locked.store, &key(1), "t2").push(text("y1", None, "新话题", 300));
      locked.persist().unwrap();
    }
    settle(&pc, &phone).await;
    let snap = phone.get_snapshot().await;
    assert_eq!(snap.cue_direct_chats[0].active_topic_id.as_deref(), Some("t2"));
    assert_eq!(snap.cue_direct_chats[0].archived_topics[0].messages.len(), 3);

    // 手机上删掉这个号，群里留着它，电脑上的群不受影响
    let there = phone.chat_sync.still_elsewhere(&phone.inner.lock().await.store, &key(11));
    assert_eq!(there, Some(key(1)));
  }

  #[tokio::test]
  async fn old_topics_are_never_dropped() {
    let topics = 45;
    let relay = Relay::start().await;
    let pc = device(&[(1, "一", Some("1@b.co"))]).await;
    let phone = device(&[(1, "一", Some("1@b.co"))]).await;
    {
      let mut locked = pc.inner.lock().await;
      topic_messages(&mut locked.store, &key(1), "t0");
      let chat = &mut locked.store.cue_direct_chats[0];
      for n in 0..topics {
        SessionManager::archive_current_direct_topic(chat);
        chat.active_topic_id = Some(format!("t{n}"));
        for i in 0..20u32 {
          let by = (i % 2 == 1).then(|| key(1));
          chat.messages.push(text(&format!("m{n}-{i}"), by.as_ref(), &format!("第 {n} 段第 {i} 句"), (n * 100) as u64 + u64::from(i)));
        }
      }
      locked.persist().unwrap();
      let snap = SessionManager::snapshot_from_locked(&locked);
      let old = &snap.cue_direct_chats[0].archived_topics;
      assert_eq!(old.len(), topics - 1);
      assert_eq!(old.iter().filter(|t| !t.messages.is_empty()).count(), TOPICS_WITH_TEXT);
      let last = old.last().unwrap();
      assert_eq!((last.title.starts_with("第 0 段第 0 句"), last.messages.len()), (true, 0));
      assert_eq!(snap.history_starts[&topic_owner(&snap.cue_direct_chats[0], "t0")], 20, "没带正文也说得出有几条");
    }
    // 重开还在
    let again = SessionManager::new(pc.app_data_dir().await);
    assert_eq!(again.inner.lock().await.store.cue_direct_chats, pc.inner.lock().await.store.cue_direct_chats);
    link(&relay, &pc, &phone).await;
    for _ in 0..3 {
      settle(&pc, &phone).await;
    }
    assert!(waiting(&pc).await.is_empty());
    let locked = phone.inner.lock().await;
    let chat = &locked.store.cue_direct_chats[0];
    assert_eq!(chat.archived_topics.len(), topics - 1, "手机上也一段不少");
    assert!(chat.archived_topics.iter().all(|t| t.messages.len() == 20));
  }

  #[tokio::test]
  async fn pictures_go_along_and_big_files_say_so() {
    let relay = Relay::start().await;
    let pc = device(&[(1, "一", Some("1@b.co"))]).await;
    let phone = device(&[(11, "一", Some("1@b.co"))]).await;
    let cache = pc.inner.lock().await.app_data_dir.join("media_cache");
    std::fs::create_dir_all(&cache).unwrap();
    let picture: Vec<u8> = (0..2_300_000u32).map(|n| (n % 253) as u8).collect();
    std::fs::write(cache.join("pic.png"), &picture).unwrap();
    std::fs::File::create(cache.join("big.mp4")).unwrap().set_len(MAX_FILE_BYTES + 1).unwrap();
    let mut message = text("m1", Some(&key(1)), "图好了", now_ms());
    for (kind, file) in [("image", "pic.png"), ("video", "big.mp4")] {
      message.media.push(GroupMediaAttachment {
        kind: kind.into(),
        url: String::new(),
        mime_type: None,
        name: Some(file.into()),
        local_path: Some(file.into()),
        text_preview: None,
        size_bytes: None,
        sync_blob_sha256: None,
      });
    }
    add_group(&pc, "g", vec![key(1)], vec![message]).await;
    link(&relay, &pc, &phone).await;
    let there = phone.inner.lock().await.app_data_dir.join("media_cache");
    let early = phone.fetch_synced_file(None, None, &there.join("pic.png")).await.unwrap().unwrap_err();
    assert!(early.contains("还没传过来"));
    while pc.sync_next_file(None).await {}
    settle(&pc, &phone).await;
    while phone.sync_next_file(None).await {}
    assert_eq!(std::fs::read(there.join("pic.png")).unwrap(), picture);
    let media = group(&phone, "g").await.unwrap().messages[0].media.clone();
    assert_eq!((media[1].size_bytes, media[1].sync_blob_sha256.as_deref()), (Some(MAX_FILE_BYTES + 1), None));
    let why = phone.fetch_synced_file(None, media[1].size_bytes, &there.join("big.mp4")).await.unwrap().unwrap_err();
    assert!(why.contains("超过 30MB"));
    assert!(waiting(&pc).await.is_empty() && waiting(&phone).await.is_empty());
  }

  #[tokio::test]
  async fn the_relay_belongs_to_one_person_and_can_be_emptied() {
    let relay = Relay::start().await;
    let pc = device(&[]).await;
    let phone = device(&[]).await;
    let stranger = device(&[]).await;
    link(&relay, &pc, &phone).await;
    let refused = stranger.begin_chat_link(ChatLink::create(&relay.url).unwrap(), true).await.unwrap_err();
    assert!(refused.contains("已经有人在用"));
    assert!(!stranger.chat_sync.linked());
    // 重开软件，还连着
    let dir = phone.inner.lock().await.app_data_dir.clone();
    assert!(ChatSync::new(&dir).linked());
    add_group(&pc, "g", Vec::new(), vec![text("m", None, "留在本机", 1)]).await;
    settle(&pc, &phone).await;
    pc.chat_sync_leave(true).await.unwrap();
    assert!(!pc.get_snapshot().await.chat_sync.linked);
    assert_eq!(phone.sync_once(None).await, Err(LinkError::Empty));
    assert_eq!(lines(&pc, "g").await, ["留在本机"]);
    assert_eq!(lines(&phone, "g").await, ["留在本机"]);
    // 清空后可以重新开始
    phone.chat_sync_leave(false).await.unwrap();
    link(&relay, &pc, &phone).await;
    assert_eq!(lines(&phone, "g").await, ["留在本机"]);
  }
}
