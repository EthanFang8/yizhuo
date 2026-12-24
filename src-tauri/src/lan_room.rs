//! 同一个 WiFi 时，电脑自己当中转：手机来取、来放。
//! 说的话和 relay/worker.mjs 一模一样，所以同步那一套两边都能用；存下来的也同样是密文。

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Notify;

const FILE: &str = "chat_room.db";
const MAX_ITEM: usize = 1_800_000;
const MAX_ITEMS: usize = 200;
const MAX_CHUNK: usize = 1_100_000;
const PAGE_BYTES: usize = 3_000_000;
/// 图片文件原件本来就在电脑上，这里只是等手机来取，不用留太多
const MAX_BLOB_BYTES: i64 = 1_000_000_000;
const MAX_WAIT_MS: u64 = 25_000;

type Answer = (u16, Vec<u8>);

pub struct Room {
  conn: Mutex<Connection>,
  /// 谁正在答，只放在内存里
  live: Mutex<(u64, BTreeMap<String, (String, u64)>)>,
  bell: Notify,
}

fn now_ms() -> u64 {
  SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn answer(status: u16, body: Value) -> Answer {
  (status, body.to_string().into_bytes())
}

fn no(status: u16, why: &str) -> Answer {
  answer(status, json!({ "error": why }))
}

fn is_id(id: &str) -> bool {
  (16..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

impl Room {
  pub fn path(dir: &Path) -> PathBuf {
    dir.join(FILE)
  }

  pub fn erase(dir: &Path) {
    for tail in ["", "-wal", "-shm"] {
      let _ = std::fs::remove_file(dir.join(format!("{FILE}{tail}")));
    }
  }

  pub fn open(dir: &Path) -> Result<Self, String> {
    let bad = |e: rusqlite::Error| format!("同步记录建不起来：{e}");
    let conn = Connection::open(Self::path(dir)).map_err(bad)?;
    conn
      .execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
         CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS item(id TEXT PRIMARY KEY, seq INTEGER NOT NULL, dev TEXT NOT NULL, body TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS item_seq ON item(seq);
         CREATE TABLE IF NOT EXISTS blob(id TEXT NOT NULL, n INTEGER NOT NULL, total INTEGER NOT NULL, at INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(id, n));
         CREATE INDEX IF NOT EXISTS blob_at ON blob(at);",
      )
      .map_err(bad)?;
    Ok(Self { conn: Mutex::new(conn), live: Mutex::new((now_ms(), BTreeMap::new())), bell: Notify::new() })
  }

  fn conn(&self) -> MutexGuard<'_, Connection> {
    self.conn.lock().unwrap_or_else(|e| e.into_inner())
  }

  pub async fn handle(&self, method: &str, full: &str, body: &[u8]) -> Answer {
    let (path, query) = full.split_once('?').unwrap_or((full, ""));
    let done = match (method, path) {
      ("POST", "/v1/hello") => self.hello(body),
      ("POST", "/v1/push") => self.push(body),
      ("GET", "/v1/pull") => return self.pull(query).await.unwrap_or_else(|e| no(500, &e.to_string())),
      ("POST", "/v1/live") => self.say_live(body),
      ("POST", "/v1/reset") => self.reset(),
      _ => match path.strip_prefix("/v1/blob/") {
        Some(rest) => self.blob(method, &rest.split('/').collect::<Vec<_>>(), body),
        None => Ok(no(404, "not_found")),
      },
    };
    done.unwrap_or_else(|e| no(500, &e.to_string()))
  }

  fn get(conn: &Connection, k: &str) -> rusqlite::Result<Option<i64>> {
    conn
      .prepare_cached("SELECT v FROM kv WHERE k=?1")?
      .query_row([k], |row| row.get::<_, String>(0))
      .optional()
      .map(|v| v.and_then(|v| v.parse().ok()))
  }

  fn set(conn: &Connection, k: &str, v: i64) -> rusqlite::Result<()> {
    conn
      .prepare_cached("INSERT INTO kv(k,v) VALUES(?1,?2) ON CONFLICT(k) DO UPDATE SET v=excluded.v")?
      .execute(params![k, v.to_string()])
      .map(|_| ())
  }

  fn opened(&self) -> rusqlite::Result<bool> {
    Ok(Self::get(&self.conn(), "open")?.is_some())
  }

  fn hello(&self, body: &[u8]) -> rusqlite::Result<Answer> {
    let claim = serde_json::from_slice::<Value>(body).is_ok_and(|v| v["claim"] == true);
    let conn = self.conn();
    if Self::get(&conn, "open")?.is_none() {
      if !claim {
        return Ok(no(404, "empty"));
      }
      Self::set(&conn, "open", 1)?;
    }
    Ok(answer(200, json!({ "seq": Self::get(&conn, "seq")?.unwrap_or(0), "now": now_ms() })))
  }

  fn push(&self, body: &[u8]) -> rusqlite::Result<Answer> {
    let Ok(ask) = serde_json::from_slice::<Value>(body) else { return Ok(no(400, "bad")) };
    let (Some(dev), Some(items)) = (ask["dev"].as_str().filter(|d| is_id(d)), ask["items"].as_array()) else {
      return Ok(no(400, "bad"));
    };
    if items.len() > MAX_ITEMS || items.iter().any(|it| !it["id"].as_str().is_some_and(is_id)) {
      return Ok(no(400, "bad"));
    }
    if items.iter().any(|it| it["del"] != true && !it["body"].as_str().is_some_and(|b| b.len() <= MAX_ITEM)) {
      return Ok(no(413, "too_big"));
    }
    let conn = self.conn();
    let tx = conn.unchecked_transaction()?;
    if Self::get(&tx, "open")?.is_none() {
      return Ok(no(404, "empty"));
    }
    let start = Self::get(&tx, "seq")?.unwrap_or(0);
    let mut seq = start;
    let (mut done, mut stale) = (Vec::new(), Vec::new());
    for it in items {
      let id = it["id"].as_str().unwrap_or_default();
      if it["del"] == true {
        tx.prepare_cached("DELETE FROM item WHERE id=?1")?.execute([id])?;
        done.push(json!({ "id": id, "seq": seq }));
        continue;
      }
      // 别的设备在你上次看过之后改过它：先别盖掉，把那边的给这台，合并好再发
      let old: Option<(i64, String, String)> = tx
        .prepare_cached("SELECT seq,dev,body FROM item WHERE id=?1")?
        .query_row([id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .optional()?;
      if let Some((old_seq, old_dev, old_body)) = old {
        if old_seq > it["base"].as_i64().unwrap_or(0) && old_dev != dev {
          stale.push(json!({ "id": id, "seq": old_seq, "body": old_body }));
          continue;
        }
      }
      seq += 1;
      tx.prepare_cached(
        "INSERT INTO item(id,seq,dev,body) VALUES(?1,?2,?3,?4)
         ON CONFLICT(id) DO UPDATE SET seq=excluded.seq,dev=excluded.dev,body=excluded.body",
      )?
      .execute(params![id, seq, dev, it["body"].as_str()])?;
      done.push(json!({ "id": id, "seq": seq }));
    }
    if seq != start {
      Self::set(&tx, "seq", seq)?;
    }
    tx.commit()?;
    if seq != start {
      self.bell.notify_waiters();
    }
    Ok(answer(200, json!({ "done": done, "stale": stale, "seq": seq })))
  }

  fn page(&self, dev: &str, since: i64) -> rusqlite::Result<Option<(Vec<Value>, i64, bool)>> {
    let conn = self.conn();
    if Self::get(&conn, "open")?.is_none() {
      return Ok(None);
    }
    let latest = Self::get(&conn, "seq")?.unwrap_or(0);
    let mut find = conn.prepare_cached("SELECT id,seq,body FROM item WHERE seq>?1 AND dev<>?2 ORDER BY seq")?;
    let mut rows = find.query(params![since, dev])?;
    let (mut items, mut size, mut seen) = (Vec::new(), 0, since);
    while let Some(row) = rows.next()? {
      let body: String = row.get(2)?;
      if items.len() >= MAX_ITEMS || (!items.is_empty() && size + body.len() > PAGE_BYTES) {
        return Ok(Some((items, seen, true)));
      }
      size += body.len();
      seen = row.get(1)?;
      items.push(json!({ "id": row.get::<_, String>(0)?, "seq": seen, "body": body }));
    }
    Ok(Some((items, latest.max(since), false)))
  }

  async fn pull(&self, query: &str) -> rusqlite::Result<Answer> {
    let ask = |name: &str| query.split('&').find_map(|p| p.strip_prefix(name)?.strip_prefix('=')).unwrap_or_default();
    let dev = ask("dev");
    if !is_id(dev) {
      return Ok(no(400, "bad"));
    }
    let since = ask("since").parse::<i64>().unwrap_or(0).max(0);
    let seen_live = ask("live").parse::<u64>().unwrap_or(0);
    let wait = ask("wait").parse::<u64>().unwrap_or(0).saturating_mul(1000).min(MAX_WAIT_MS);
    let until = Instant::now() + Duration::from_millis(wait);
    loop {
      // 先占好位置再看，不然刚好在中间来的那条会漏听
      let ring = self.bell.notified();
      tokio::pin!(ring);
      ring.as_mut().enable();
      let Some((items, seq, more)) = self.page(dev, since)? else { return Ok(no(404, "empty")) };
      let (version, live) = {
        let live = self.live.lock().unwrap_or_else(|e| e.into_inner());
        let others: Vec<Value> =
          live.1.iter().filter(|(who, _)| *who != dev).map(|(_, (body, at))| json!({ "body": body, "at": at })).collect();
        (live.0, others)
      };
      if !items.is_empty() || version != seen_live || Instant::now() >= until {
        return Ok(answer(
          200,
          json!({ "items": items, "seq": seq, "more": more, "now": now_ms(), "liveVersion": version, "live": live }),
        ));
      }
      let _ = tokio::time::timeout_at(until.into(), ring).await;
    }
  }

  fn say_live(&self, body: &[u8]) -> rusqlite::Result<Answer> {
    let ask: Value = serde_json::from_slice(body).unwrap_or_default();
    let (Some(dev), Some(body)) = (ask["dev"].as_str().filter(|d| is_id(d)), ask["body"].as_str().filter(|b| b.len() <= 20_000))
    else {
      return Ok(no(400, "bad"));
    };
    if !self.opened()? {
      return Ok(no(404, "empty"));
    }
    {
      let mut live = self.live.lock().unwrap_or_else(|e| e.into_inner());
      if body.is_empty() {
        live.1.remove(dev);
      } else {
        live.1.insert(dev.to_string(), (body.to_string(), now_ms()));
      }
      live.0 += 1;
    }
    self.bell.notify_waiters();
    Ok(answer(200, json!({ "ok": true })))
  }

  fn reset(&self) -> rusqlite::Result<Answer> {
    self.conn().execute_batch("DELETE FROM kv; DELETE FROM item; DELETE FROM blob;")?;
    self.live.lock().unwrap_or_else(|e| e.into_inner()).1.clear();
    self.bell.notify_waiters();
    Ok(answer(200, json!({ "ok": true })))
  }

  fn blob(&self, method: &str, parts: &[&str], body: &[u8]) -> rusqlite::Result<Answer> {
    let id = parts[0];
    let numbers: Option<Vec<i64>> = parts[1..].iter().map(|p| p.parse::<u16>().ok().map(i64::from)).collect();
    let (true, Some(numbers)) = (is_id(id), numbers) else { return Ok(no(400, "bad")) };
    let conn = self.conn();
    if Self::get(&conn, "open")?.is_none() {
      return Ok(no(404, "empty"));
    }
    match (method, numbers.as_slice()) {
      ("GET", []) => {
        let mut find = conn.prepare_cached("SELECT n,total FROM blob WHERE id=?1")?;
        let rows: Vec<(i64, i64)> = find.query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<Result<_, _>>()?;
        let have: Vec<i64> = rows.iter().map(|r| r.0).collect();
        Ok(answer(200, json!({ "have": have, "total": rows.first().map_or(0, |r| r.1) })))
      }
      ("GET", [n]) => {
        let data: Option<Vec<u8>> = conn
          .prepare_cached("SELECT data FROM blob WHERE id=?1 AND n=?2")?
          .query_row(params![id, n], |row| row.get(0))
          .optional()?;
        Ok(data.map_or_else(|| no(404, "gone"), |data| (200, data)))
      }
      ("PUT", [n, total]) if n < total => {
        if body.is_empty() || body.len() > MAX_CHUNK {
          return Ok(no(413, "too_big"));
        }
        let tx = conn.unchecked_transaction()?;
        let new = tx
          .prepare_cached("INSERT OR IGNORE INTO blob(id,n,total,at,data) VALUES(?1,?2,?3,?4,?5)")?
          .execute(params![id, n, total, now_ms() as i64, body])?;
        if new > 0 {
          let mut used = Self::get(&tx, "blob_bytes")?.unwrap_or(0) + body.len() as i64;
          // 放满了从最早的开始清，原文件还在发出的那台上
          while used > MAX_BLOB_BYTES {
            let oldest: Option<(String, i64)> = tx
              .query_row(
                "SELECT id,SUM(LENGTH(data)) FROM blob WHERE id=(SELECT id FROM blob WHERE id<>?1 ORDER BY at LIMIT 1) GROUP BY id",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
              )
              .optional()?;
            let Some((old, size)) = oldest else { break };
            tx.execute("DELETE FROM blob WHERE id=?1", [&old])?;
            used -= size;
          }
          Self::set(&tx, "blob_bytes", used)?;
        }
        tx.commit()?;
        Ok(answer(200, json!({ "ok": true })))
      }
      _ => Ok(no(400, "bad")),
    }
  }
}
