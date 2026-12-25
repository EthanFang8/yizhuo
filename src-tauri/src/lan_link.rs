//! 同一个 WiFi 里，手机直接连电脑。
//!
//! 每次连接都先用双方都有的口令握手（Noise NNpsk0），之后来回的每个字节都是加密的，
//! 口令不对的连第一步都过不去。口令有两种：
//! - 扫码用的：只在二维码里，用一次就作废，几分钟就过期；
//! - 连上以后用的：两台设备各存一份，和走中转时是同一个口令。

use crate::chat_link::LinkError;
use crate::lan_room::Room;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use base64::Engine;
use futures_util::StreamExt;
use rand::rngs::OsRng;
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

const PATTERN: &str = "Noise_NNpsk0_25519_AESGCM_SHA256";
const MAGIC: &[u8; 3] = b"YZ1";
/// Noise 一包最多 65535 字节，其中 16 字节是校验
const PIECE: usize = 65_535 - 16;
const SHAKE_SECS: u64 = 10;
/// 一次来回最多多大：一块文件 1MB，一批消息不到 2MB
const MAX_CALL: usize = 8 * 1024 * 1024;
/// 二维码多久过期
pub const OFFER_SECS: u64 = 180;
/// 扫码以后，给人多久去点系统的弹窗
const ASK_SECS: u64 = 25;
const FAREWELL_SECS: u64 = 20;
/// 尽量固定在这个端口上，换了网络也好找
const PORT: u16 = 47_813;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
  /// 扫码
  Pair,
  /// 已经连好的设备
  Link,
}

impl Kind {
  fn byte(self) -> u8 {
    match self {
      Self::Pair => b'P',
      Self::Link => b'L',
    }
  }
}

pub fn fresh_secret() -> [u8; 32] {
  let mut key = [0u8; 32];
  OsRng.fill_bytes(&mut key);
  key
}

/// 一条加密好的连接
pub struct Channel {
  io: TcpStream,
  noise: snow::TransportState,
  /// 两边各自算出来的四位数，一样才说明中间没有别人
  pub digits: String,
}

fn broken(e: impl std::fmt::Display) -> LinkError {
  LinkError::Offline(e.to_string())
}

fn builder<'a>(kind: Kind, psk: &'a [u8; 32], head: &'a [u8]) -> snow::Builder<'a> {
  debug_assert_eq!(head.last(), Some(&kind.byte()));
  snow::Builder::new(PATTERN.parse().expect("固定的写法")).prologue(head).psk(0, psk)
}

fn digits_of(hash: &[u8]) -> String {
  let sum = Sha256::digest([b"yizhuo-pair-digits".as_slice(), hash].concat());
  format!("{:04}", u32::from_be_bytes([sum[0], sum[1], sum[2], sum[3]]) % 10_000)
}

async fn put_raw(io: &mut TcpStream, data: &[u8]) -> std::io::Result<()> {
  let mut out = (data.len() as u16).to_be_bytes().to_vec();
  out.extend_from_slice(data);
  io.write_all(&out).await
}

async fn get_raw(io: &mut TcpStream) -> std::io::Result<Vec<u8>> {
  let mut len = [0u8; 2];
  io.read_exact(&mut len).await?;
  let mut data = vec![0u8; u16::from_be_bytes(len) as usize];
  io.read_exact(&mut data).await?;
  Ok(data)
}

impl Channel {
  async fn knock(addr: SocketAddr, kind: Kind, psk: &[u8; 32], wait: Duration) -> Result<Self, LinkError> {
    let io = tokio::time::timeout(wait, TcpStream::connect(addr)).await.map_err(broken)?.map_err(broken)?;
    Self::shake(io, kind, psk).await
  }

  async fn shake(io: TcpStream, kind: Kind, psk: &[u8; 32]) -> Result<Self, LinkError> {
    tokio::time::timeout(Duration::from_secs(SHAKE_SECS), Self::greet(io, kind, psk)).await.map_err(broken)?
  }

  async fn greet(mut io: TcpStream, kind: Kind, psk: &[u8; 32]) -> Result<Self, LinkError> {
    let _ = io.set_nodelay(true);
    let head = [MAGIC.as_slice(), &[kind.byte()]].concat();
    io.write_all(&head).await.map_err(broken)?;
    let mut shake = builder(kind, psk, &head).build_initiator().map_err(broken)?;
    let mut buf = vec![0u8; 256];
    let n = shake.write_message(&[], &mut buf).map_err(broken)?;
    put_raw(&mut io, &buf[..n]).await.map_err(broken)?;
    let answer = get_raw(&mut io).await.map_err(broken)?;
    shake.read_message(&answer, &mut buf).map_err(broken)?;
    Self::ready(io, shake)
  }

  fn ready(io: TcpStream, shake: snow::HandshakeState) -> Result<Self, LinkError> {
    let digits = digits_of(shake.get_handshake_hash());
    Ok(Self { io, noise: shake.into_transport_mode().map_err(broken)?, digits })
  }

  pub async fn send(&mut self, data: &[u8]) -> Result<(), LinkError> {
    let mut plain = (data.len() as u32).to_be_bytes().to_vec();
    plain.extend_from_slice(data);
    let mut buf = vec![0u8; 65_535];
    for piece in plain.chunks(PIECE) {
      let n = self.noise.write_message(piece, &mut buf).map_err(broken)?;
      put_raw(&mut self.io, &buf[..n]).await.map_err(broken)?;
    }
    self.io.flush().await.map_err(broken)
  }

  pub async fn recv(&mut self, max: usize) -> Result<Vec<u8>, LinkError> {
    let mut buf = vec![0u8; 65_535];
    let mut out: Vec<u8> = Vec::new();
    let mut total = None;
    loop {
      let sealed = get_raw(&mut self.io).await.map_err(broken)?;
      let n = self.noise.read_message(&sealed, &mut buf).map_err(broken)?;
      out.extend_from_slice(&buf[..n]);
      if total.is_none() {
        if out.len() < 4 {
          return Err(broken("开头不完整"));
        }
        let len = u32::from_be_bytes([out[0], out[1], out[2], out[3]]) as usize;
        if len > max {
          return Err(broken("太大了"));
        }
        out.drain(..4);
        total = Some(len);
      }
      match total {
        Some(len) if out.len() == len => return Ok(out),
        Some(len) if out.len() > len => return Err(broken("长度对不上")),
        _ => {}
      }
    }
  }

  /// 等到对面断开。等的时候对面不该说话
  pub async fn gone(&self) {
    let mut one = [0u8; 1];
    let _ = self.io.peek(&mut one).await;
  }

  /// 说完最后一句，等对面收下再关
  pub async fn finish(mut self) {
    let _ = self.io.shutdown().await;
    let _ = tokio::time::timeout(Duration::from_secs(3), self.gone()).await;
  }
}

// ---- 二维码 ----

/// 扫码用的内容：电脑在哪、这一次的口令
#[derive(Clone, PartialEq, Eq)]
pub struct Ticket {
  pub addr: SocketAddr,
  pub secret: [u8; 32],
}

impl Ticket {
  pub fn is_one(raw: &str) -> bool {
    raw.trim_start().starts_with("yizhuo://wifi?")
  }

  pub fn code(&self) -> String {
    format!("yizhuo://wifi?a={}&s={}", self.addr, B64URL.encode(self.secret))
  }

  pub fn parse(raw: &str) -> Result<Self, String> {
    let bad = || "这不是一桌的连接码，请在电脑上点「连手机」，扫那个二维码".to_string();
    let text: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    let query = text.strip_prefix("yizhuo://wifi?").ok_or_else(bad)?;
    let part = |name: &str| query.split('&').find_map(|p| p.strip_prefix(name)).ok_or_else(bad);
    let addr: SocketAddr = part("a=")?.parse().map_err(|_| bad())?;
    if !is_home(addr.ip()) || addr.port() == 0 {
      return Err(bad());
    }
    let secret = B64URL.decode(part("s=")?).ok().and_then(|b| b.try_into().ok()).ok_or_else(bad)?;
    Ok(Self { addr, secret })
  }

  pub async fn open(&self) -> Result<Channel, LinkError> {
    let io = reach(Duration::from_secs(ASK_SECS), || TcpStream::connect(self.addr)).await?;
    Channel::shake(io, Kind::Pair, &self.secret).await
  }
}

/// 第一次连，手机或电脑会弹窗问让不让一桌用本地网络。人还没点的时候系统先拒掉，
/// 所以隔一会儿再试，等他点完。电脑明说不接（码过期、门关了）就不等了
async fn reach<F, T>(patience: Duration, dial: F) -> Result<TcpStream, LinkError>
where
  F: Fn() -> T,
  T: std::future::Future<Output = std::io::Result<TcpStream>>,
{
  let until = Instant::now() + patience;
  loop {
    let why = match tokio::time::timeout(Duration::from_secs(6), dial()).await {
      Ok(Ok(io)) => return Ok(io),
      Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionRefused => return Err(broken(e)),
      Ok(Err(e)) => broken(e),
      Err(e) => broken(e),
    };
    if Instant::now() >= until {
      return Err(why);
    }
    tokio::time::sleep(Duration::from_secs(1)).await;
  }
}

/// 自己家里的地址才算；外面来的一律不理
pub fn is_home(ip: IpAddr) -> bool {
  match ip {
    IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
    IpAddr::V6(ip) => ip.to_ipv4_mapped().is_some_and(|ip| is_home(IpAddr::V4(ip))),
  }
}

/// lan://192.168.1.8:47813
pub fn parse_url(raw: &str) -> Option<SocketAddr> {
  raw.strip_prefix("lan://")?.trim_end_matches('/').parse().ok().filter(|a: &SocketAddr| is_home(a.ip()) && a.port() > 0)
}

pub fn url_of(addr: SocketAddr) -> String {
  format!("lan://{addr}")
}

// ---- 手机这头 ----

/// 去电脑的门。电脑换了地址也能在同一个 WiFi 里再找到它
pub struct LanDoor {
  psk: [u8; 32],
  port: u16,
  ip: Mutex<IpAddr>,
  looked: Mutex<Option<Instant>>,
}

impl LanDoor {
  pub fn new(psk: [u8; 32], addr: SocketAddr) -> Self {
    Self { psk, port: addr.port(), ip: Mutex::new(addr.ip()), looked: Mutex::new(None) }
  }

  pub fn addr(&self) -> SocketAddr {
    SocketAddr::new(*self.ip.lock().unwrap_or_else(|e| e.into_inner()), self.port)
  }

  async fn try_at(&self, ip: IpAddr, wait: Duration) -> Result<Channel, LinkError> {
    Channel::knock(SocketAddr::new(ip, self.port), Kind::Link, &self.psk, wait).await
  }

  async fn open(&self) -> Result<Channel, LinkError> {
    let last = self.addr().ip();
    let first = match self.try_at(last, Duration::from_secs(4)).await {
      Ok(channel) => return Ok(channel),
      Err(error) => error,
    };
    {
      let mut looked = self.looked.lock().unwrap_or_else(|e| e.into_inner());
      if looked.is_some_and(|at| at.elapsed() < Duration::from_secs(45)) {
        return Err(first);
      }
      *looked = Some(Instant::now());
    }
    let Some(me) = crate::sync_bundle::detect_lan_ipv4() else { return Err(first) };
    let [a, b, c, own] = me.octets();
    let mut tries = futures_util::stream::iter((1..=254u8).filter(|d| *d != own))
      .map(|d| {
        let ip = IpAddr::V4(Ipv4Addr::new(a, b, c, d));
        async move { self.try_at(ip, Duration::from_millis(900)).await.ok().map(|channel| (ip, channel)) }
      })
      .buffer_unordered(48);
    while let Some(found) = tries.next().await {
      if let Some((ip, channel)) = found {
        *self.ip.lock().unwrap_or_else(|e| e.into_inner()) = ip;
        return Ok(channel);
      }
    }
    Err(first)
  }

  /// 问一句，答一句。wait 是对面最多会想多久
  pub async fn call(&self, method: &str, path: &str, body: &[u8], wait: Duration) -> Result<(u16, Vec<u8>), LinkError> {
    let mut channel = self.open().await?;
    let talk = async {
      let head = format!("{method} {path}");
      let mut ask = (head.len() as u16).to_be_bytes().to_vec();
      ask.extend_from_slice(head.as_bytes());
      ask.extend_from_slice(body);
      channel.send(&ask).await?;
      let mut answer = channel.recv(MAX_CALL).await?;
      if answer.len() < 2 {
        return Err(broken("回答不完整"));
      }
      let body = answer.split_off(2);
      Ok((u16::from_be_bytes([answer[0], answer[1]]), body))
    };
    tokio::time::timeout(wait, talk).await.map_err(broken)?
  }
}

// ---- 电脑这头 ----

struct Offer {
  secret: [u8; 32],
  until: Instant,
  taken: oneshot::Sender<Channel>,
}

#[derive(Default)]
struct HostState {
  port: u16,
  task: Option<tauri::async_runtime::JoinHandle<()>>,
  room: Option<([u8; 32], Arc<Room>)>,
  offer: Option<Offer>,
}

/// 只有正在等扫码，或者已经和手机连着时才开门
#[derive(Default)]
pub struct LanHost {
  state: Mutex<HostState>,
}

impl LanHost {
  fn state(&self) -> MutexGuard<'_, HostState> {
    self.state.lock().unwrap_or_else(|e| e.into_inner())
  }

  fn listen(self: &Arc<Self>, state: &mut HostState, want: Option<u16>) -> Result<u16, String> {
    if state.task.is_some() {
      return Ok(state.port);
    }
    let bind = |port: u16| std::net::TcpListener::bind((Ipv4Addr::UNSPECIFIED, port));
    let listener = match want {
      // 手机记着这个端口，换了它就找不到了
      Some(port) => bind(port).map_err(|_| "手机要连的那个端口被别的软件占了，请重开一桌或者重新扫码".to_string())?,
      None => bind(PORT).or_else(|_| bind(0)).map_err(|e| format!("没法在这个网络里等手机连进来：{e}"))?,
    };
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    state.port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let host = Arc::clone(self);
    state.task = Some(tauri::async_runtime::spawn(async move {
      let Ok(listener) = TcpListener::from_std(listener) else { return };
      let seats = Arc::new(tokio::sync::Semaphore::new(64));
      loop {
        let Ok((io, from)) = listener.accept().await else {
          tokio::time::sleep(Duration::from_millis(200)).await;
          continue;
        };
        if !is_home(from.ip()) {
          continue;
        }
        let Ok(seat) = Arc::clone(&seats).try_acquire_owned() else { continue };
        let host = Arc::clone(&host);
        tauri::async_runtime::spawn(async move {
          let _seat = seat;
          host.serve(io).await;
        });
      }
    }));
    Ok(state.port)
  }

  fn close_if_idle(&self, state: &mut HostState) {
    if state.room.is_none() && state.offer.is_none() {
      if let Some(task) = state.task.take() {
        task.abort();
      }
    }
  }

  async fn serve(&self, mut io: TcpStream) {
    let _ = io.set_nodelay(true);
    let shake = async {
      let mut head = [0u8; 4];
      io.read_exact(&mut head).await.ok()?;
      if &head[..3] != MAGIC {
        return None;
      }
      let (kind, psk, room) = {
        let state = self.state();
        match head[3] {
          b'P' => (Kind::Pair, state.offer.as_ref().filter(|o| o.until > Instant::now())?.secret, None),
          b'L' => {
            let (psk, room) = state.room.as_ref()?;
            (Kind::Link, *psk, Some(Arc::clone(room)))
          }
          _ => return None,
        }
      };
      let mut shake = builder(kind, &psk, &head).build_responder().ok()?;
      let mut buf = vec![0u8; 256];
      let hi = get_raw(&mut io).await.ok()?;
      if hi.len() > 200 {
        return None;
      }
      shake.read_message(&hi, &mut buf).ok()?;
      // 口令对了，这张二维码就用掉了
      let taken = match kind {
        Kind::Pair => {
          let mut state = self.state();
          if state.offer.as_ref()?.secret != psk {
            return None;
          }
          Some(state.offer.take()?.taken)
        }
        Kind::Link => None,
      };
      let n = shake.write_message(&[], &mut buf).ok()?;
      put_raw(&mut io, &buf[..n]).await.ok()?;
      Some((Channel::ready(io, shake).ok()?, taken, room))
    };
    let Ok(Some((mut channel, taken, room))) = tokio::time::timeout(Duration::from_secs(SHAKE_SECS), shake).await else {
      return;
    };
    if let Some(taken) = taken {
      let _ = taken.send(channel);
      return;
    }
    let Some(room) = room else { return };
    while let Ok(Ok(ask)) = tokio::time::timeout(Duration::from_secs(60), channel.recv(MAX_CALL)).await {
      let Some((method, path, body)) = split_ask(&ask) else { return };
      let (status, answer) = tokio::select! {
        done = room.handle(method, path, body) => done,
        _ = channel.gone() => return,
      };
      let mut out = status.to_be_bytes().to_vec();
      out.extend_from_slice(&answer);
      if channel.send(&out).await.is_err() {
        return;
      }
    }
  }

  /// 开一张新的二维码。上一张马上作废
  pub fn offer(self: &Arc<Self>, ip: Ipv4Addr) -> Result<(Ticket, oneshot::Receiver<Channel>), String> {
    let mut state = self.state();
    let port = self.listen(&mut state, None)?;
    let (taken, seen) = oneshot::channel();
    let secret = fresh_secret();
    state.offer = Some(Offer { secret, until: Instant::now() + Duration::from_secs(OFFER_SECS), taken });
    Ok((Ticket { addr: SocketAddr::new(IpAddr::V4(ip), port), secret }, seen))
  }

  pub fn drop_offer(&self) {
    let mut state = self.state();
    state.offer = None;
    self.close_if_idle(&mut state);
  }

  /// 开始替手机存消息。port 是以前告诉过手机的
  pub fn open_room(self: &Arc<Self>, psk: [u8; 32], room: Arc<Room>, port: Option<u16>) -> Result<u16, String> {
    let mut state = self.state();
    if port.is_some_and(|p| state.task.is_some() && state.port != p) {
      if let Some(task) = state.task.take() {
        task.abort();
      }
    }
    let port = self.listen(&mut state, port)?;
    state.room = Some((psk, room));
    Ok(port)
  }

  /// 不替手机存了。门再留一会儿，让正好没在听的手机也听到「已经断开」
  pub fn close_room(self: &Arc<Self>) {
    let Some(old) = self.room() else { return };
    let host = Arc::clone(self);
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(Duration::from_secs(FAREWELL_SECS)).await;
      let mut state = host.state();
      if state.room.as_ref().is_some_and(|(_, room)| Arc::ptr_eq(room, &old)) {
        state.room = None;
        host.close_if_idle(&mut state);
      }
    });
  }

  pub fn room(&self) -> Option<Arc<Room>> {
    self.state().room.as_ref().map(|(_, room)| Arc::clone(room))
  }

  pub fn port(&self) -> Option<u16> {
    let state = self.state();
    state.task.as_ref().map(|_| state.port)
  }
}

fn split_ask(ask: &[u8]) -> Option<(&str, &str, &[u8])> {
  let len = u16::from_be_bytes([*ask.first()?, *ask.get(1)?]) as usize;
  let head = std::str::from_utf8(ask.get(2..2 + len)?).ok()?;
  let (method, path) = head.split_once(' ')?;
  Some((method, path, &ask[2 + len..]))
}

#[cfg(test)]
mod tests {
  use super::*;

  fn here(port: u16) -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], port))
  }

  #[tokio::test]
  async fn a_code_works_once_and_only_with_its_own_secret() {
    let host = Arc::new(LanHost::default());
    let (ticket, seen) = host.offer(Ipv4Addr::LOCALHOST).unwrap();
    assert_eq!(Ticket::parse(&ticket.code()).unwrap().code(), ticket.code());
    let wrong = Ticket { secret: fresh_secret(), ..ticket.clone() };
    assert!(wrong.open().await.is_err(), "口令不对连不上");
    // 上面那次乱试不会把二维码用掉
    let mut phone = ticket.open().await.unwrap();
    let mut pc = seen.await.unwrap();
    assert_eq!(phone.digits, pc.digits);
    assert_eq!(phone.digits.len(), 4);
    let big: Vec<u8> = (0..300_000u32).map(|n| n as u8).collect();
    phone.send(&big).await.unwrap();
    assert_eq!(pc.recv(1_000_000).await.unwrap(), big);
    pc.send(b"").await.unwrap();
    assert_eq!(phone.recv(10).await.unwrap(), b"");
    phone.send(&big).await.unwrap();
    assert!(pc.recv(1000).await.is_err(), "太大的不收");
    assert!(ticket.open().await.is_err(), "二维码只能用一次");
    host.drop_offer();
    assert_eq!(host.port(), None, "没人要连就关门");
  }

  #[tokio::test]
  async fn a_new_code_voids_the_old_one_and_time_runs_out() {
    let host = Arc::new(LanHost::default());
    let (old, old_seen) = host.offer(Ipv4Addr::LOCALHOST).unwrap();
    let (new, _seen) = host.offer(Ipv4Addr::LOCALHOST).unwrap();
    assert!(old_seen.await.is_err());
    assert!(old.open().await.is_err());
    host.state().offer.as_mut().unwrap().until = Instant::now();
    assert!(new.open().await.is_err(), "过期了");
  }

  #[tokio::test]
  async fn waits_while_the_system_is_still_asking() {
    use std::io::{Error, ErrorKind};
    use std::sync::atomic::{AtomicUsize, Ordering};
    let door = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = door.local_addr().unwrap();
    let tries = AtomicUsize::new(0);
    // iPhone 弹窗还没点：头两次直接被系统拒掉，点了「允许」才连得上
    let late = reach(Duration::from_secs(20), || async {
      match tries.fetch_add(1, Ordering::SeqCst) {
        0 | 1 => Err(Error::from(ErrorKind::PermissionDenied)),
        _ => TcpStream::connect(addr).await,
      }
    });
    assert!(late.await.is_ok());
    assert_eq!(tries.load(Ordering::SeqCst), 3);
    // 一直不点，到时间就说连不上
    let never = reach(Duration::from_millis(500), || async { Err(Error::from(ErrorKind::PermissionDenied)) });
    assert!(never.await.is_err());
    // 电脑那头明说不接，不用傻等
    let tries = AtomicUsize::new(0);
    let refused = reach(Duration::from_secs(20), || async {
      tries.fetch_add(1, Ordering::SeqCst);
      Err(Error::from(ErrorKind::ConnectionRefused))
    });
    assert!(refused.await.is_err());
    assert_eq!(tries.load(Ordering::SeqCst), 1);
  }

  #[tokio::test]
  async fn nothing_readable_goes_over_the_wire() {
    // 中间放一个只会转发的人，看看他能看到什么
    let host = Arc::new(LanHost::default());
    let (ticket, seen) = host.offer(Ipv4Addr::LOCALHOST).unwrap();
    let spy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = spy.local_addr().unwrap().port();
    let to = ticket.addr;
    let tap = tokio::spawn(async move {
      let (mut a, _) = spy.accept().await.unwrap();
      let mut b = TcpStream::connect(to).await.unwrap();
      let (mut ar, mut aw) = a.split();
      let (mut br, mut bw) = b.split();
      let mut log = Vec::new();
      let (mut x, mut y) = (vec![0u8; 4096], vec![0u8; 4096]);
      loop {
        tokio::select! {
          n = ar.read(&mut x) => { let n = n.unwrap_or(0); if n == 0 { return log } log.extend_from_slice(&x[..n]); bw.write_all(&x[..n]).await.unwrap(); }
          n = br.read(&mut y) => { let n = n.unwrap_or(0); if n == 0 { return log } log.extend_from_slice(&y[..n]); aw.write_all(&y[..n]).await.unwrap(); }
        }
      }
    });
    let mut phone = Ticket { addr: here(port), ..ticket.clone() }.open().await.unwrap();
    let mut pc = seen.await.unwrap();
    pc.send(b"SECRET-COOKIE").await.unwrap();
    assert_eq!(phone.recv(100).await.unwrap(), b"SECRET-COOKIE");
    drop(phone);
    drop(pc);
    let log = tap.await.unwrap();
    assert!(log.len() > 60);
    assert!(!log.windows(6).any(|w| w == b"SECRET"));
    assert!(!log.windows(8).any(|w| w == &ticket.secret[..8]));
  }

  #[test]
  fn only_home_addresses() {
    let secret = B64URL.encode([7u8; 32]);
    assert!(Ticket::parse(&format!("yizhuo://wifi?a=192.168.1.8:47813&s={secret}")).is_ok());
    assert!(Ticket::parse(&format!("yizhuo://wifi?a=8.8.8.8:47813&s={secret}")).is_err());
    assert!(Ticket::parse("yizhuo://wifi?a=192.168.1.8:47813&s=short").is_err());
    assert_eq!(parse_url("lan://192.168.1.8:47813"), Some(SocketAddr::from(([192, 168, 1, 8], 47813))));
    assert_eq!(parse_url("lan://1.1.1.1:80"), None);
    assert_eq!(parse_url("https://a.b"), None);
  }
}
