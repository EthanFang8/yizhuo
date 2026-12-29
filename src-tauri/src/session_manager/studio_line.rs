//! 一桌：Muse 排的队，创作工作台交活和群里问话共用一条。
//!
//! 几个号同时开工，会一起去连、一起传图，Muse 就说太频繁。这里让走同一个网络出口的一个一个交，
//! 交完一件隔几秒再交下一件；被说太频繁就都等着，等够了还是一个一个来，不一起冲。
//! 只是放慢：不换网络，也不换号。交出去以后各做各的，不占着队伍。
use crate::muse_pace;
use crate::turn_failure::{classify, FailKind};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::OwnedMutexGuard;
use tokio::time::Instant;

/// 一直说太频繁，最多陪它等这么久
pub(super) const BUSY_AT_MOST: Duration = Duration::from_secs(40 * 60);
/// 一件活最多占着门口这么久，别让一个传不动的号挡住大家
pub(super) const DOOR_AT_MOST: Duration = Duration::from_secs(90);
/// 连不上时最多来几次
const OFFLINE_TRIES: usize = 3;
const OFFLINE_WAIT: Duration = Duration::from_secs(8);

/// 里面记着下一件最早什么时候能交
pub(super) type Door = Arc<tokio::sync::Mutex<Option<Instant>>>;

#[derive(Default)]
pub(super) struct Doors(Mutex<HashMap<String, Door>>);

impl Doors {
  pub(super) fn of(&self, proxy: Option<&url::Url>) -> Door {
    let key = proxy.map_or_else(|| "direct".to_string(), |url| url.to_string());
    Arc::clone(self.0.lock().unwrap_or_else(|e| e.into_inner()).entry(key).or_default())
  }
}

/// 给界面看的：这一件还在排队没有，大约什么时候再试
#[derive(Default)]
pub(super) struct Sign(AtomicU64);

const IN_LINE: u64 = 1;

impl Sign {
  /// `None` 是没在排队；`Some(None)` 在排队；`Some(Some(时刻))` 被说太频繁，到时候再试
  pub(super) fn read(&self, proxy: Option<&url::Url>) -> Option<Option<u64>> {
    match self.0.load(Ordering::SeqCst) {
      0 => None,
      IN_LINE => {
        let cooling = muse_pace::cooling(proxy);
        Some((!cooling.is_zero()).then(|| super::now_ms() + cooling.as_millis() as u64))
      }
      until => Some(Some(until)),
    }
  }

  fn set(&self, value: u64) {
    self.0.store(value, Ordering::SeqCst);
  }

  /// 不走 Muse 的号自己等：先写上几点再试
  pub(super) async fn sleep(&self, wait: Duration) {
    self.set(super::now_ms() + wait.as_millis() as u64);
    tokio::time::sleep(wait).await;
    self.set(0);
  }
}

/// 轮到了。交出去（或没交成）就放手，后面的隔 `gap` 再来
pub(super) struct Turn {
  next: Option<OwnedMutexGuard<Option<Instant>>>,
  gap: Duration,
}

impl Turn {
  pub(super) fn done(&mut self) {
    if let Some(mut next) = self.next.take() {
      *next = Some(Instant::now() + self.gap);
    }
  }
}

impl Drop for Turn {
  fn drop(&mut self) {
    self.done();
  }
}

pub(super) type SharedTurn = Arc<Mutex<Turn>>;

pub(super) fn let_next(turn: &SharedTurn) {
  turn.lock().unwrap_or_else(|e| e.into_inner()).done();
}

pub(super) struct Line<'a> {
  pub(super) door: Door,
  pub(super) proxy: Option<&'a url::Url>,
  pub(super) sign: &'a Sign,
  /// 交完一件，隔多久再交下一件。刚被说过太频繁就再加一倍
  pub(super) gap: Duration,
  pub(super) at_most: Duration,
}

/// 等了很久还是太频繁
#[derive(Debug)]
pub(super) struct StillBusy;

impl<'a> Line<'a> {
  pub(super) fn new(door: Door, proxy: Option<&'a url::Url>, sign: &'a Sign, gap: Duration) -> Self {
    Self { door, proxy, sign, gap, at_most: BUSY_AT_MOST }
  }

  /// 排到自己，并且对方说的时间也过了
  pub(super) async fn turn(&self, busy_since: &mut Option<Instant>) -> Result<SharedTurn, StillBusy> {
    self.sign.set(IN_LINE);
    let next = Arc::clone(&self.door).lock_owned().await;
    loop {
      let now = Instant::now();
      let cooling = muse_pace::cooling(self.proxy);
      if !cooling.is_zero() && busy_since.get_or_insert(now).elapsed() + cooling > self.at_most {
        self.sign.set(0);
        return Err(StillBusy);
      }
      let spaced = next.map_or(Duration::ZERO, |at| at.saturating_duration_since(now));
      let wait = cooling.max(spaced);
      if wait.is_zero() {
        break;
      }
      tokio::time::sleep(wait).await;
    }
    self.sign.set(0);
    let gap = if muse_pace::slow(self.proxy) { self.gap * 2 } else { self.gap };
    Ok(Arc::new(Mutex::new(Turn { next: Some(next), gap })))
  }

  /// 交一件。`go` 交出去的那一刻要叫 `let_next`；它没交成的原因由 `refused` 认。
  /// 太频繁不算没做成，等够了再来；连不上来几次还不行就算了
  pub(super) async fn hand_in<T, F>(
    &self,
    refused: impl Fn(&T) -> Option<FailKind>,
    mut go: impl FnMut(SharedTurn) -> F,
  ) -> Result<T, StillBusy>
  where
    F: std::future::Future<Output = T>,
  {
    let mut busy_since = None;
    let mut offline = 0;
    loop {
      let turn = self.turn(&mut busy_since).await?;
      let work = go(Arc::clone(&turn));
      tokio::pin!(work);
      let out = tokio::select! {
        out = &mut work => out,
        _ = tokio::time::sleep(DOOR_AT_MOST) => {
          let_next(&turn);
          work.await
        }
      };
      match refused(&out) {
        Some(FailKind::Throttled) => {
          busy_since.get_or_insert_with(Instant::now);
          if muse_pace::cooling(self.proxy).is_zero() {
            // 连上以后才被说太频繁的，也记下来，大家一起缓一缓
            muse_pace::busy(self.proxy, None);
          }
          let_next(&turn);
        }
        Some(FailKind::Offline) if offline + 1 < OFFLINE_TRIES => {
          offline += 1;
          let_next(&turn);
          tokio::time::sleep(OFFLINE_WAIT).await;
        }
        _ => {
          let_next(&turn);
          return Ok(out);
        }
      }
    }
  }
}

/// 不走 Muse 的号被说太频繁：第几次等多久。等够了返回 `None`
pub(super) fn api_wait(times: u32, since: Instant) -> Option<Duration> {
  let wait = Duration::from_secs(30 * (1 << times.min(3)));
  (since.elapsed() + wait <= BUSY_AT_MOST).then(|| wait.mul_f64(1.0 + 0.2 * rand::random::<f64>()))
}

pub(super) fn is_busy(error: &str) -> bool {
  classify(error) == Some(FailKind::Throttled)
}

#[cfg(test)]
pub(super) mod tests {
  use super::*;

  /// 学着 Muse 的样子：一段时间里只收两次，再多就说太频繁
  pub(crate) struct Gateway {
    pub(crate) proxy: url::Url,
    window: Duration,
    retry_after: Option<Duration>,
    pub(crate) seen: Mutex<Gate>,
  }

  #[derive(Default)]
  pub(crate) struct Gate {
    pub(crate) knocks: usize,
    pub(crate) refused: usize,
    pub(crate) taken: Vec<Instant>,
  }

  impl Gateway {
    pub(crate) fn new(port: u16, window: Duration, retry_after: Option<Duration>) -> Arc<Self> {
      let proxy = url::Url::parse(&format!("http://127.0.0.1:{port}")).unwrap();
      Arc::new(Self { proxy, window, retry_after, seen: Mutex::default() })
    }

    /// 跟真的一样：还在冷却就不去连，直接说太频繁
    pub(crate) async fn send(&self) -> Result<(), String> {
      let proxy = Some(&self.proxy);
      if !muse_pace::cooling(proxy).is_zero() {
        return Err(muse_pace::ERR_BUSY.to_string());
      }
      let _pass = muse_pace::enter(proxy).await;
      if !muse_pace::cooling(proxy).is_zero() {
        return Err(muse_pace::ERR_BUSY.to_string());
      }
      let mut seen = self.seen.lock().unwrap();
      let now = Instant::now();
      seen.knocks += 1;
      if seen.taken.iter().filter(|at| now - **at < self.window).count() >= 2 {
        seen.refused += 1;
        muse_pace::busy(proxy, self.retry_after);
        return Err(muse_pace::ERR_BUSY.to_string());
      }
      seen.taken.push(now);
      muse_pace::fine(proxy);
      Ok(())
    }
  }

  fn why(out: &Result<(), String>) -> Option<FailKind> {
    out.as_ref().err().and_then(|e| classify(e))
  }

  /// 六个号一起做视频，第一批就有人被说太频繁：都排着等，一个一个来，最后都交出去
  #[tokio::test(flavor = "multi_thread")]
  async fn six_at_once_all_get_through_after_a_429() {
    let gateway = Gateway::new(47011, Duration::from_secs(3), Some(Duration::from_secs(1)));
    let door = Doors::default().of(Some(&gateway.proxy));
    // 软件里别的地方刚连过两次，所以排第一的就被说太频繁
    gateway.send().await.unwrap();
    gateway.send().await.unwrap();
    let begun = Instant::now();
    let working = Arc::new(Mutex::new((0usize, 0usize)));
    let waited = Arc::new(AtomicU64::new(0));
    let jobs = (0..6).map(|_| {
      let (gateway, door, working, waited) = (Arc::clone(&gateway), Arc::clone(&door), Arc::clone(&working), Arc::clone(&waited));
      tokio::spawn(async move {
        let sign = Sign::default();
        let line = Line::new(door, Some(&gateway.proxy), &sign, Duration::from_millis(500));
        let work = line.hand_in(why, |turn| {
          let (gateway, working) = (&gateway, &working);
          async move {
            gateway.send().await?;
            let_next(&turn);
            // 交出去以后各做各的，不挡后面的
            {
              let mut now = working.lock().unwrap();
              now.0 += 1;
              now.1 = now.1.max(now.0);
            }
            tokio::time::sleep(Duration::from_secs(6)).await;
            working.lock().unwrap().0 -= 1;
            Ok(())
          }
        });
        tokio::pin!(work);
        loop {
          tokio::select! {
            out = &mut work => return (out, sign.read(Some(&gateway.proxy))),
            _ = tokio::time::sleep(Duration::from_millis(50)) => {
              if matches!(sign.read(Some(&gateway.proxy)), Some(Some(_))) {
                waited.fetch_add(1, Ordering::SeqCst);
              }
            }
          }
        }
      })
    });
    for job in futures_util::future::join_all(jobs).await {
      let (out, sign) = job.unwrap();
      assert!(matches!(out, Ok(Ok(()))), "{out:?}");
      assert!(sign.is_none(), "做完就不再写着排队");
    }
    let seen = gateway.seen.lock().unwrap();
    assert_eq!(seen.taken.len(), 8);
    assert!(seen.refused >= 1, "真的被说过太频繁");
    assert!(seen.knocks <= 8 + 6, "等的时候没有一直敲门：{}", seen.knocks);
    assert!(seen.taken[2..].windows(2).all(|w| w[1] - w[0] >= Duration::from_millis(500)), "一个一个来的");
    assert!(working.lock().unwrap().1 >= 3, "交出去的可以一起做");
    assert!(waited.load(Ordering::SeqCst) > 0, "等的时候写得出几点再试");
    assert!(begun.elapsed() < Duration::from_secs(30), "{:?}", begun.elapsed());
  }

  #[tokio::test]
  async fn gives_up_only_when_the_wait_is_really_long() {
    let gateway = Gateway::new(47012, Duration::ZERO, None);
    let door = Doors::default().of(Some(&gateway.proxy));
    muse_pace::busy(Some(&gateway.proxy), Some(Duration::from_secs(50 * 60)));
    let sign = Sign::default();
    let line = Line::new(door, Some(&gateway.proxy), &sign, Duration::ZERO);
    let out = tokio::time::timeout(Duration::from_secs(2), line.hand_in(why, |_| gateway.send())).await.unwrap();
    assert!(out.is_err(), "要等 50 分钟就先停下来说明白");
    assert_eq!(gateway.seen.lock().unwrap().knocks, 0);
  }

  #[tokio::test]
  async fn a_different_exit_does_not_wait() {
    let (one, two) = (Gateway::new(47013, Duration::ZERO, None), Gateway::new(47014, Duration::ZERO, None));
    let doors = Doors::default();
    muse_pace::busy(Some(&one.proxy), Some(Duration::from_secs(60)));
    let sign = Sign::default();
    let line = Line::new(doors.of(Some(&two.proxy)), Some(&two.proxy), &sign, Duration::ZERO);
    let out = tokio::time::timeout(Duration::from_secs(2), line.hand_in(why, |_| two.send())).await.unwrap();
    assert!(matches!(out, Ok(Ok(()))));
  }

  #[test]
  fn an_api_member_waits_longer_each_time() {
    let now = Instant::now();
    let waits: Vec<u64> = (0..5).map(|n| api_wait(n, now).unwrap().as_secs()).collect();
    for (wait, least) in waits.iter().zip([30, 60, 120, 240, 240]) {
      assert!((least..=least + least / 5).contains(wait), "{waits:?}");
    }
  }
}
