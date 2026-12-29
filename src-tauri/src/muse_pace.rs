//! 一桌：Muse 连接的节奏。
//!
//! 一群 Muse 一起答，十来个号会在同一瞬间从同一个网络去连，Muse 就回 429（太频繁）。
//! 这里让它们错开着连；真被说太频繁，就照对方给的时间等，没给就一次比一次等得久，
//! 等的时候走同一个网络出口的 Muse 都先不连。只是放慢，不换网络，也不换号。
//!
//! 私聊和用户点审批不排队，只在对方刚说过太频繁时才等。
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// 写着「频繁」和 429，`turn_failure` 才认得出来
pub const ERR_BUSY: &str = "Muse 说连得太频繁了（HTTP 429），过一两分钟再试";

/// 同时最多几个在连。只管连接这一下，连上以后各答各的
const LANES: u32 = 3;
/// 前面有人卡住时，最多排这么久，别让一个坏掉的代理拖住大家
const QUEUE_AT_MOST: Duration = Duration::from_secs(20);
/// 刚被说过太频繁，这段时间里一个一个慢慢连
const SLOW_FOR: Duration = Duration::from_secs(180);
/// 这么久没再被说，就从头算
const FORGET_AFTER: Duration = Duration::from_secs(600);
const COOLDOWNS: [u64; 5] = [15, 30, 60, 120, 240];
const LONGEST_COOLDOWN: Duration = Duration::from_secs(3600);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Rank {
  Urgent,
  Background,
}

tokio::task_local! {
  static RANK: Rank;
}

/// 用户正盯着等的，不跟群里的一起排队
pub async fn urgent<F: std::future::Future>(work: F) -> F::Output {
  RANK.scope(Rank::Urgent, work).await
}

/// 后台顺便看一眼的：不占名额，不让别人往后排，没连上就算了
pub async fn background<F: std::future::Future>(work: F) -> F::Output {
  RANK.scope(Rank::Background, work).await
}

pub fn is_urgent() -> bool {
  RANK.try_with(|rank| *rank == Rank::Urgent).unwrap_or(false)
}

pub fn is_background() -> bool {
  RANK.try_with(|rank| *rank == Rank::Background).unwrap_or(false)
}

#[derive(Default)]
struct Pace {
  next_start: Option<Instant>,
  cool_until: Option<Instant>,
  last_busy: Option<Instant>,
  strikes: usize,
}

impl Pace {
  fn cooling(&self, now: Instant) -> Duration {
    self.cool_until.map_or(Duration::ZERO, |until| until.saturating_duration_since(now))
  }

  fn slow(&self, now: Instant) -> bool {
    self.last_busy.is_some_and(|at| now.saturating_duration_since(at) < SLOW_FOR)
  }

  /// 占下一个出发的时刻，返回还要等多久。`luck` 是 0 到 1 的随机数
  fn reserve(&mut self, now: Instant, urgent: bool, luck: f64) -> Duration {
    let (least, extra) = if self.slow(now) { (1500.0, 1000.0) } else { (250.0, 200.0) };
    let gap = Duration::from_millis((least + extra * luck) as u64);
    let free_at = self.next_start.filter(|at| *at > now).unwrap_or(now);
    // 不排队的自己先走，后面的往后挪一格
    self.next_start = Some(free_at + gap);
    if urgent { Duration::ZERO } else { free_at.saturating_duration_since(now) }
  }

  fn fine(&mut self) {
    self.strikes = self.strikes.saturating_sub(1);
  }

  fn busy(&mut self, now: Instant, retry_after: Option<Duration>, luck: f64) {
    // 一起出发的几个会接连被拒，只算一次
    let again = self.cooling(now).is_zero();
    if again {
      if self.last_busy.is_none_or(|at| now.saturating_duration_since(at) >= FORGET_AFTER) {
        self.strikes = 0;
      }
      self.strikes += 1;
    }
    let wait = match retry_after {
      Some(wait) => wait.max(Duration::from_secs(1)),
      None if again => Duration::from_secs(COOLDOWNS[(self.strikes - 1).min(COOLDOWNS.len() - 1)]),
      None => Duration::ZERO,
    };
    self.last_busy = Some(now);
    self.strikes = self.strikes.min(COOLDOWNS.len());
    if !wait.is_zero() {
      let until = now + wait.min(LONGEST_COOLDOWN).mul_f64(1.0 + 0.2 * luck);
      self.cool_until = Some(self.cool_until.map_or(until, |old| old.max(until)));
    }
  }
}

/// 连上了：对方又肯收了，下次再被说就少等一点，别越等越久
pub fn fine(proxy_url: Option<&url::Url>) {
  exit(proxy_url).pace().fine();
}

struct Exit {
  gate: Arc<Semaphore>,
  pace: Mutex<Pace>,
}

impl Exit {
  fn pace(&self) -> MutexGuard<'_, Pace> {
    self.pace.lock().unwrap_or_else(|e| e.into_inner())
  }
}

/// 走同一个代理的算同一个出口，不走代理的算一个
fn exit(proxy_url: Option<&url::Url>) -> Arc<Exit> {
  static EXITS: OnceLock<Mutex<HashMap<String, Arc<Exit>>>> = OnceLock::new();
  let mut exits = EXITS.get_or_init(Mutex::default).lock().unwrap_or_else(|e| e.into_inner());
  let key = proxy_url.map_or_else(|| "direct".to_string(), |url| url.to_string());
  Arc::clone(exits.entry(key).or_insert_with(|| {
    Arc::new(Exit { gate: Arc::new(Semaphore::new(LANES as usize)), pace: Mutex::default() })
  }))
}

/// 还要等多久才能再连，零就是现在可以
pub fn cooling(proxy_url: Option<&url::Url>) -> Duration {
  exit(proxy_url).pace().cooling(Instant::now())
}

/// 刚被说过太频繁不久，要慢慢来
pub fn slow(proxy_url: Option<&url::Url>) -> bool {
  exit(proxy_url).pace().slow(Instant::now())
}

/// 没有人在连、在排队，也没被说过太频繁，后台才好去看一眼
pub fn quiet(proxy_url: Option<&url::Url>) -> bool {
  let exit = exit(proxy_url);
  let pace = exit.pace();
  let now = Instant::now();
  exit.gate.available_permits() == LANES as usize
    && pace.cooling(now).is_zero()
    && pace.next_start.is_none_or(|at| at <= now)
}

/// 对方说太频繁了。`retry_after` 是它给的等待时间
pub fn busy(proxy_url: Option<&url::Url>, retry_after: Option<Duration>) {
  exit(proxy_url).pace().busy(Instant::now(), retry_after, rand::random());
}

/// 跟别的 Muse 错开一点再出发
pub async fn stagger(proxy_url: Option<&url::Url>) {
  if is_background() {
    return;
  }
  let wait = exit(proxy_url).pace().reserve(Instant::now(), is_urgent(), rand::random());
  if !wait.is_zero() {
    tokio::time::sleep(wait).await;
  }
}

/// 轮到自己再连。返回的凭证拿到连上（或没连上）为止。
/// 排队时别人可能刚被说过太频繁，回来以后要再看一眼 `cooling`
pub async fn enter(proxy_url: Option<&url::Url>) -> Option<OwnedSemaphorePermit> {
  let exit = exit(proxy_url);
  let lanes = if exit.pace().slow(Instant::now()) { LANES } else { 1 };
  let pass = if is_urgent() || is_background() {
    None
  } else {
    let queue = Arc::clone(&exit.gate).acquire_many_owned(lanes);
    tokio::time::timeout(QUEUE_AT_MOST, queue).await.ok().and_then(Result::ok)
  };
  if exit.pace().cooling(Instant::now()).is_zero() {
    stagger(proxy_url).await;
  }
  pass
}

/// `Retry-After` 可以是秒数，也可以是一个时间点
pub fn parse_retry_after(value: &str) -> Option<Duration> {
  let value = value.trim();
  if let Ok(secs) = value.parse::<u64>() {
    return Some(Duration::from_secs(secs));
  }
  let at = crate::platform::parse_http_cookie_expires_utc_secs(value)?;
  let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs() as i64;
  Some(Duration::from_secs(at.saturating_sub(now).max(0) as u64))
}

#[cfg(test)]
mod tests {
  use super::*;

  const fn secs(n: u64) -> Duration {
    Duration::from_secs(n)
  }

  #[test]
  fn a_dozen_spread_out_but_one_alone_goes_right_away() {
    let now = Instant::now();
    let mut pace = Pace::default();
    let waits: Vec<Duration> = (0..12).map(|i| pace.reserve(now, false, (i % 3) as f64 / 2.0)).collect();
    assert_eq!(waits[0], Duration::ZERO, "一个人时不用等");
    assert!(waits.windows(2).all(|w| w[1] - w[0] >= Duration::from_millis(250)), "{waits:?}");
    assert!(waits[11] < secs(6), "十二个也只错开几秒：{waits:?}");
    assert_eq!(pace.reserve(now, true, 0.0), Duration::ZERO, "私聊不排队");
    assert!(pace.reserve(now, false, 0.0) > waits[11], "私聊插进来，群里的还是错开");
    assert_eq!(pace.reserve(now + secs(30), false, 0.0), Duration::ZERO, "过了就不用等");
  }

  #[test]
  fn waits_longer_each_time_and_listens_to_the_server() {
    let mut now = Instant::now();
    let mut pace = Pace::default();
    for expected in [15, 30, 60, 120, 240, 240] {
      pace.busy(now, None, 0.0);
      assert_eq!(pace.cooling(now), secs(expected));
      // 一起出发的另外几个也被拒，不加倍
      pace.busy(now + secs(1), None, 0.0);
      assert_eq!(pace.cooling(now), secs(expected));
      now += secs(expected);
      assert!(pace.cooling(now).is_zero() && pace.slow(now) == (expected < 180));
    }
    pace.busy(now, Some(secs(90)), 0.0);
    assert_eq!(pace.cooling(now), secs(90), "对方说等多久就等多久");
    pace.busy(now + secs(1), Some(secs(5)), 0.0);
    assert_eq!(pace.cooling(now), secs(90), "不会越改越短");
    now += FORGET_AFTER + secs(100);
    pace.busy(now, None, 0.0);
    assert_eq!(pace.cooling(now), secs(15), "好了很久，从头算");
    now += secs(15);
    pace.busy(now, None, 0.0);
    assert_eq!(pace.cooling(now), secs(30));
    now += secs(30);
    pace.fine();
    pace.busy(now, None, 0.0);
    assert_eq!(pace.cooling(now), secs(30), "中间连上过，就不接着加倍");
  }

  #[test]
  fn reads_both_kinds_of_retry_after() {
    assert_eq!(parse_retry_after(" 30 "), Some(secs(30)));
    assert_eq!(parse_retry_after("Wed, 21 Oct 2015 07:28:00 GMT"), Some(Duration::ZERO));
    assert!(parse_retry_after("Fri, 31 Dec 2100 23:59:59 GMT").is_some_and(|d| d > secs(86_400)));
    assert_eq!(parse_retry_after("soon"), None);
  }

  #[tokio::test]
  async fn other_networks_do_not_have_to_wait() {
    let slow = url::Url::parse("http://127.0.0.1:41001").unwrap();
    let fine = url::Url::parse("http://127.0.0.1:41002").unwrap();
    busy(Some(&slow), Some(secs(60)));
    assert!(cooling(Some(&slow)) > secs(50));
    assert!(cooling(Some(&fine)).is_zero());
    assert!(!is_urgent());
    assert!(urgent(async { is_urgent() }).await);
    assert!(!background(async { is_urgent() }).await);
  }

  #[tokio::test]
  async fn a_background_look_never_holds_anyone_up() {
    let proxy = url::Url::parse("http://127.0.0.1:41004").unwrap();
    assert!(quiet(Some(&proxy)));
    assert!(background(enter(Some(&proxy))).await.is_none());
    assert!(quiet(Some(&proxy)), "看过一眼，后面的人照样马上能连");
    busy(Some(&proxy), Some(secs(30)));
    assert!(!quiet(Some(&proxy)), "刚被说过太频繁就不去看");
  }

  #[tokio::test]
  async fn only_a_few_connect_at_once() {
    let proxy = url::Url::parse("http://127.0.0.1:41003").unwrap();
    let mut passes = Vec::new();
    for _ in 0..LANES {
      passes.push(enter(Some(&proxy)).await.expect("前几个直接进"));
    }
    let next = enter(Some(&proxy));
    tokio::pin!(next);
    assert!(tokio::time::timeout(secs(1), &mut next).await.is_err(), "满了就等");
    let alone = tokio::time::timeout(secs(1), urgent(enter(Some(&proxy)))).await;
    assert!(alone.is_ok(), "私聊照样连");
    assert!(!quiet(Some(&proxy)), "有人在连，后台就让一让");
    passes.pop();
    assert!(tokio::time::timeout(secs(3), &mut next).await.is_ok_and(|pass| pass.is_some()), "空出来就轮到它");
  }
}
