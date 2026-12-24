use super::*;

/// 一桌：自动同意什么时候才去 Muse 那边看一眼。
///
/// 每看一次都要新开一条连接。没人说话时谁都不用看；刚答完的号可能还有后续的活要权限，
/// 隔一会儿看一次，越隔越久；网页里正在干活的号也看，页面自己会点同意，这里只是补漏。
/// 正在答的号不归这里管，它自己那条连接上就能同意。
const AFTER_TURN_MS: &[u64] = &[5_000, 15_000, 40_000, 100_000, 240_000];
/// 干活干很久的，后面隔这么久看一次
const STILL_WORKING_MS: u64 = 120_000;
/// 答完多久以内算「刚答完」
pub(super) const TURN_FRESH_MS: u64 = 300_000;

/// 问一下这个网页是不是在干活，或者停在要权限的地方。只在本机问页面，不联网
#[cfg(desktop)]
const PAGE_WORKING_JS: &str = r#"(() => {
  try {
    const tracker = window.__maamWebReplyTracker;
    if (tracker && tracker.pending) return 'true';
    return typeof window.__maamFindAuthPrompt === 'function' && window.__maamFindAuthPrompt() ? 'true' : 'false';
  } catch (_) {
    return 'false';
  }
})()"#;

/// 一个号这一刻有什么动静
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Sign {
  /// 上一次答完（或刚同意过一次）是什么时候
  pub turned_ms: Option<u64>,
  /// 网页里正在干活，或者在等同意
  pub working: bool,
}

struct Check {
  since_ms: u64,
  last_ms: u64,
  done: usize,
}

#[derive(Default)]
pub(super) struct ApprovalChecks(HashMap<AccountKey, Check>);

impl ApprovalChecks {
  /// 这一刻该去看的号，最久没看的排前面。没有动静的号不在里面，也不再记着
  pub(super) fn due(&mut self, now: u64, signs: &HashMap<AccountKey, Sign>) -> Vec<AccountKey> {
    self.0.retain(|key, _| signs.contains_key(key));
    let mut out = Vec::new();
    for (key, sign) in signs {
      let fresh = Check { since_ms: sign.turned_ms.unwrap_or(now), last_ms: 0, done: 0 };
      let check = self.0.entry(key.clone()).or_insert(fresh);
      if let Some(turned) = sign.turned_ms.filter(|&at| at > check.since_ms) {
        *check = Check { since_ms: turned, last_ms: 0, done: 0 };
      }
      let due = match AFTER_TURN_MS.get(check.done) {
        Some(&after) => now >= check.since_ms + after,
        None => sign.working && now >= check.last_ms + STILL_WORKING_MS,
      };
      if due {
        out.push((check.last_ms, check.since_ms, key.clone()));
      }
    }
    out.sort_by_key(|(last_ms, since_ms, _)| (*last_ms, *since_ms));
    out.into_iter().map(|(_, _, key)| key).collect()
  }

  /// 去看过了。错过的几次不补
  pub(super) fn looked(&mut self, key: &AccountKey, now: u64) {
    if let Some(check) = self.0.get_mut(key) {
      check.last_ms = now;
      let passed = AFTER_TURN_MS.iter().filter(|&&after| now >= check.since_ms + after).count();
      check.done = passed.max(check.done + 1);
    }
  }

  /// 刚同意过、还有没处理完的，过几秒再看
  pub(super) fn turned_ms_for_next(now: u64, has_more: bool) -> u64 {
    if has_more { now.saturating_sub(AFTER_TURN_MS[0]) } else { now }
  }
}

impl SessionManager {
  /// 刚用过、又没有别的连接在盯着的 Muse
  pub(super) fn fresh_muse_turns_locked(&self, locked: &InnerState, now: u64) -> HashMap<AccountKey, Sign> {
    let followed: HashSet<String> =
      self.group_muse_watchers.lock().map(|map| map.keys().map(|(uuid, _)| uuid.clone()).collect()).unwrap_or_default();
    locked
      .recent_muse_activity_ms
      .iter()
      .filter(|(key, at)| now.saturating_sub(**at) <= TURN_FRESH_MS && !followed.contains(&key.uuid))
      .map(|(key, at)| (key.clone(), Sign { turned_ms: Some(*at), working: false }))
      .collect()
  }

  /// 开着的 Muse 网页里，哪些正在干活
  #[cfg(desktop)]
  pub(super) async fn working_muse_pages(&self, app: &AppHandle) -> Vec<AccountKey> {
    let pages: Vec<(AccountKey, String)> = {
      let locked = self.inner.lock().await;
      locked
        .warm_pool
        .iter()
        .filter(|(key, entry)| {
          key.provider_id.is_muse()
            && entry.alive_flag.load(Ordering::SeqCst)
            && !entry.suspended.load(Ordering::SeqCst)
        })
        .map(|(key, entry)| (key.clone(), entry.webview_label.clone()))
        .collect()
    };
    let asked = pages.into_iter().filter_map(|(key, label)| Some((key, app.get_webview(&label)?))).map(
      |(key, page)| async move {
        let working = Self::eval_json_callback(&page, PAGE_WORKING_JS).await.and_then(|v| v.as_bool());
        working.unwrap_or(false).then_some(key)
      },
    );
    futures_util::future::join_all(asked).await.into_iter().flatten().collect()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn muse(n: usize) -> AccountKey {
    AccountKey { provider_id: ProviderId::muse(), uuid: format!("m{n}") }
  }

  /// 每三秒走一轮，走 `secs` 秒，数一共去看了几次
  fn count(checks: &mut ApprovalChecks, from: u64, secs: u64, signs: impl Fn(u64) -> HashMap<AccountKey, Sign>) -> usize {
    let mut looks = 0;
    for now in (from..from + secs * 1000).step_by(3000) {
      for key in checks.due(now, &signs(now)) {
        checks.looked(&key, now);
        looks += 1;
      }
    }
    looks
  }

  #[test]
  fn nobody_talking_means_no_connections() {
    assert_eq!(count(&mut ApprovalChecks::default(), 1_000_000, 3600, |_| HashMap::new()), 0);
  }

  #[test]
  fn a_finished_turn_is_checked_a_few_times_then_left_alone() {
    let start = 1_000_000;
    let mut checks = ApprovalChecks::default();
    let signs = |now: u64| {
      let fresh = now - start <= TURN_FRESH_MS;
      (0..12).filter(|_| fresh).map(|n| (muse(n), Sign { turned_ms: Some(start), working: false })).collect()
    };
    assert_eq!(count(&mut checks, start, 9, signs), 12, "答完几秒就看第一次");
    assert_eq!(count(&mut checks, start + 9_000, 3600, signs), 12 * 4, "之后一小时只再看四次");
  }

  #[test]
  fn working_pages_are_watched_and_a_new_approval_starts_over() {
    let start = 1_000_000;
    let mut checks = ApprovalChecks::default();
    let working = |_| HashMap::from([(muse(1), Sign { turned_ms: None, working: true })]);
    let hour = count(&mut checks, start, 3600, working);
    assert!((30..=36).contains(&hour), "一直在干活的，两分钟看一次：{hour}");
    // 刚同意过一次，后面多半还有
    let now = start + 3_600_000;
    let turned = |at| HashMap::from([(muse(1), Sign { turned_ms: Some(at), working: false })]);
    assert!(checks.due(now, &turned(ApprovalChecks::turned_ms_for_next(now, false))).is_empty());
    assert_eq!(checks.due(now + 5_000, &turned(now)), [muse(1)]);
    let again = ApprovalChecks::turned_ms_for_next(now + 6_000, true);
    checks.looked(&muse(1), now + 5_500);
    assert_eq!(checks.due(now + 6_000, &turned(again)), [muse(1)], "还有没处理完的马上再看");
    assert!(checks.due(now + 7_000, &HashMap::new()).is_empty());
  }

  #[tokio::test]
  async fn a_member_already_followed_is_not_checked_twice() {
    let dir = std::env::temp_dir().join(format!("yizhuo-approval-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let mgr = SessionManager::new(dir.clone());
    {
      let mut locked = mgr.inner.lock().await;
      let now = now_ms();
      locked.recent_muse_activity_ms = HashMap::from([(muse(1), now), (muse(2), now), (muse(3), now - TURN_FRESH_MS - 1)]);
      let (tx, _rx) = tokio::sync::watch::channel(false);
      mgr.group_muse_watchers.lock().unwrap().insert(("m1".to_string(), "g".to_string()), tx);
      let signs = mgr.fresh_muse_turns_locked(&locked, now);
      assert_eq!(signs.keys().collect::<Vec<_>>(), [&muse(2)]);
    }
    let _ = std::fs::remove_dir_all(dir);
  }
}
