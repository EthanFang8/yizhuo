//! 一桌：把一桌接到 Codex 和 Claude Code 上，也能摘下来。
//!
//! 只在用户点了「接上」「断开」时动它们的设置，只动名叫 `yizhuo` 的那一条，别的一个字不改。
//! Codex 改 `config.toml`（桌面版、命令行、编辑器插件共用这一份），改之前先留一份原样的；
//! Claude Code 请它自己的命令来加，免得跟正开着的它抢着写。
use crate::claude_code;
use serde_json::Value;
use std::path::{Path, PathBuf};
use toml_edit::{DocumentMut, InlineTable, Item, Table};

const NAME: &str = "yizhuo";
pub const IDS: [&str; 2] = ["codex", "claude"];

const ERR_CODEX_BROKEN: &str = "Codex 自己的设置文件读不懂，没有动它。先打开 Codex 看看有没有报错，再来接";

pub struct Link<'a> {
  pub endpoint: &'a str,
  pub token: &'a str,
}

impl Link<'_> {
  fn header(&self) -> String {
    format!("Bearer {}", self.token)
  }
}

fn home() -> Option<PathBuf> {
  std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).filter(|h| !h.is_empty()).map(PathBuf::from)
}

fn dir_from_env(var: &str) -> Option<PathBuf> {
  std::env::var_os(var).filter(|d| !d.is_empty()).map(PathBuf::from)
}

fn codex_dir() -> Option<PathBuf> {
  dir_from_env("CODEX_HOME").or_else(|| Some(home()?.join(".codex")))
}

fn claude_settings() -> Option<PathBuf> {
  Some(dir_from_env("CLAUDE_CONFIG_DIR").or_else(home)?.join(".claude.json"))
}

/// 没单独装命令行、只装了 Claude 桌面版的，用它自带的那个
fn find_claude() -> Option<PathBuf> {
  if let Some(found) = claude_code::find_claude() {
    return Some(found);
  }
  let root = if cfg!(windows) {
    dir_from_env("APPDATA")?.join("Claude")
  } else {
    home()?.join("Library/Application Support/Claude")
  };
  let mut versions: Vec<PathBuf> = std::fs::read_dir(root.join("claude-code")).ok()?.flatten().map(|e| e.path()).collect();
  versions.sort_by_key(|p| p.metadata().and_then(|m| m.modified()).ok());
  versions.iter().rev().find_map(|dir| {
    ["claude.exe", "claude.app/Contents/MacOS/claude", "claude"].iter().map(|f| dir.join(f)).find(|p| p.is_file())
  })
}

/// 这台电脑上有没有它
pub fn found(id: &str) -> bool {
  match id {
    "codex" => codex_dir().is_some_and(|d| d.is_dir()),
    _ => claude_settings().is_some_and(|f| f.is_file()) || find_claude().is_some(),
  }
}

pub fn connected(id: &str, link: &Link) -> bool {
  match id {
    "codex" => codex_dir()
      .and_then(|d| std::fs::read_to_string(d.join("config.toml")).ok())
      .is_some_and(|text| codex_has(&text, link)),
    _ => claude_settings().and_then(|f| std::fs::read_to_string(f).ok()).is_some_and(|text| claude_has(&text, link)),
  }
}

pub fn set(id: &str, link: &Link, on: bool) -> Result<(), String> {
  if !found(id) {
    return if on { Err(format!("这台电脑上没找到 {}，先装好、打开过一次再来接", title(id))) } else { Ok(()) };
  }
  match id {
    "codex" => {
      let file = codex_dir().ok_or("没找到 Codex 的设置文件夹")?.join("config.toml");
      write_codex(&file, on.then_some(link))
    }
    _ => set_claude(link, on),
  }
}

pub fn title(id: &str) -> &'static str {
  if id == "codex" { "Codex" } else { "Claude Code" }
}

// ---------- Codex ----------

fn codex_has(text: &str, link: &Link) -> bool {
  let Ok(doc) = text.parse::<DocumentMut>() else {
    return false;
  };
  let entry = doc.get("mcp_servers").and_then(|s| s.get(NAME));
  let url = entry.and_then(|e| e.get("url")).and_then(Item::as_str);
  let key = entry.and_then(|e| e.get("http_headers")).and_then(|h| h.get("Authorization")).and_then(Item::as_str);
  let off = entry.and_then(|e| e.get("enabled")).and_then(Item::as_bool) == Some(false);
  !off && url == Some(link.endpoint) && key == Some(link.header().as_str())
}

/// 换掉（或拿走）`yizhuo` 那一条，别处连空行和注释都不动
fn edit_codex(text: &str, link: Option<&Link>) -> Result<String, String> {
  let mut doc = text.parse::<DocumentMut>().map_err(|_| ERR_CODEX_BROKEN.to_string())?;
  let Some(link) = link else {
    if let Some(servers) = doc.get_mut("mcp_servers").and_then(Item::as_table_like_mut) {
      servers.remove(NAME);
    }
    return Ok(doc.to_string());
  };
  let servers = doc.entry("mcp_servers").or_insert_with(|| {
    let mut table = Table::new();
    table.set_implicit(true);
    Item::Table(table)
  });
  let servers = servers.as_table_like_mut().ok_or(ERR_CODEX_BROKEN)?;
  if !servers.get(NAME).is_some_and(Item::is_table_like) {
    servers.insert(NAME, Item::Table(Table::new()));
  }
  // 用户给这一条另外设过的（哪些工具不用问），留着
  let entry = servers.get_mut(NAME).and_then(Item::as_table_like_mut).ok_or(ERR_CODEX_BROKEN)?;
  entry.insert("url", toml_edit::value(link.endpoint));
  let mut headers = InlineTable::new();
  headers.insert("Authorization", link.header().into());
  entry.insert("http_headers", toml_edit::value(headers));
  entry.remove("enabled");
  Ok(doc.to_string())
}

fn write_codex(file: &Path, link: Option<&Link>) -> Result<(), String> {
  // 有人把它链到别处，要改的是真的那一份
  let file = std::fs::canonicalize(file).unwrap_or_else(|_| file.to_path_buf());
  let old = match std::fs::read_to_string(&file) {
    Ok(text) => text,
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
    Err(e) => return Err(format!("读不了 Codex 的设置: {e}")),
  };
  let new = edit_codex(&old, link)?;
  if new == old {
    return Ok(());
  }
  let failed = |e: std::io::Error| format!("改不了 Codex 的设置: {e}");
  let beside = |tail: &str| file.with_file_name(format!("config.toml.{tail}"));
  let backup = beside("yizhuo-backup");
  if !old.is_empty() && !backup.exists() {
    std::fs::copy(&file, &backup).map_err(failed)?;
  }
  let temp = beside("yizhuo-new");
  std::fs::write(&temp, new).map_err(failed)?;
  if let Ok(meta) = file.metadata() {
    let _ = std::fs::set_permissions(&temp, meta.permissions());
  }
  std::fs::rename(&temp, &file).map_err(|e| {
    let _ = std::fs::remove_file(&temp);
    failed(e)
  })
}

// ---------- Claude Code ----------

fn claude_has(text: &str, link: &Link) -> bool {
  let Ok(all) = serde_json::from_str::<Value>(text) else {
    return false;
  };
  let entry = &all["mcpServers"][NAME];
  entry["url"].as_str() == Some(link.endpoint) && entry["headers"]["Authorization"].as_str() == Some(link.header().as_str())
}

fn set_claude(link: &Link, on: bool) -> Result<(), String> {
  let program = find_claude().ok_or("找到了 Claude Code 的设置，但没找到它的程序。用下面「更多」里的「复制接法」，贴给 Claude Code 让它自己接")?;
  // 原来有就先拿掉，没有也不算错
  let _ = claude_code::run_once(&program, &["mcp", "remove", "--scope", "user", NAME]);
  if !on {
    let left = claude_settings()
      .and_then(|f| std::fs::read_to_string(f).ok())
      .and_then(|t| serde_json::from_str::<Value>(&t).ok())
      .is_some_and(|all| all["mcpServers"][NAME].is_object());
    return if left { Err("Claude Code 没让断开，过一会儿再点一次".to_string()) } else { Ok(()) };
  }
  let header = format!("Authorization: {}", link.header());
  let args = ["mcp", "add", "--transport", "http", "--scope", "user", NAME, link.endpoint, "--header", &header];
  let (ok, _) = claude_code::run_once(&program, &args)?;
  if ok && connected("claude", link) {
    Ok(())
  } else {
    Err("Claude Code 没接上，多半是版本太旧。更新 Claude Code 后再点一次「接上」".to_string())
  }
}

/// 给别的程序用的：一段说明，贴给它，它自己会接
pub fn how_to(link: &Link) -> String {
  let json = serde_json::json!({
    "mcpServers": { NAME: { "type": "http", "url": link.endpoint, "headers": { "Authorization": link.header() } } }
  });
  format!(
    "请把「一桌」接成你的 MCP 服务器，名字叫 {NAME}，放在对所有项目都生效的那份设置里。它是本机上的 HTTP 服务，设置如下，密钥不要发到别处：\n\n{}",
    serde_json::to_string_pretty(&json).unwrap_or_default()
  )
}

#[cfg(test)]
mod tests {
  use super::*;

  const LINK: Link = Link { endpoint: "http://127.0.0.1:19742/mcp", token: "k1" };

  #[test]
  fn codex_settings_keep_everything_else() {
    let mine = "# 我的设置\nmodel = \"gpt-5\"  # 常用\n\n[mcp_servers.docs]\ncommand = \"npx\"\nargs = [\"-y\", \"docs\"]\n\n[projects.\"C:\\\\work\"]\ntrust_level = \"trusted\"\n";
    let on = edit_codex(mine, Some(&LINK)).unwrap();
    assert!(codex_has(&on, &LINK), "{on}");
    for line in mine.lines() {
      assert!(on.contains(line), "少了：{line}\n{on}");
    }
    assert_eq!(edit_codex(&on, None).unwrap(), mine, "断开后跟原来一模一样");

    let newer = Link { endpoint: "http://127.0.0.1:19743/mcp", token: "k2" };
    let again = edit_codex(&on, Some(&newer)).unwrap();
    assert!(codex_has(&again, &newer) && !codex_has(&again, &LINK));
    assert_eq!(again.matches("yizhuo").count(), 1);
  }

  #[test]
  fn codex_settings_in_other_shapes() {
    for old in ["", "mcp_servers = { a = { command = \"x\" } }\n", "[mcp_servers]\na = { command = \"x\" }\n"] {
      let on = edit_codex(old, Some(&LINK)).unwrap();
      assert!(codex_has(&on, &LINK), "{on}");
      assert_eq!(on.contains("command"), old.contains("command"));
    }
    assert!(edit_codex("model = ", Some(&LINK)).is_err(), "读不懂就不动");
    let custom = "[mcp_servers.yizhuo]\nurl = \"old\"\nenabled = false\ndefault_tools_approval_mode = \"approve\"\n";
    let on = edit_codex(custom, Some(&LINK)).unwrap();
    assert!(codex_has(&on, &LINK) && on.contains("approve"));
  }

  #[test]
  fn codex_file_is_backed_up_once() {
    let dir = std::env::temp_dir().join(format!("yizhuo-codex-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("config.toml");
    std::fs::write(&file, "model = \"a\"\n").unwrap();
    write_codex(&file, Some(&LINK)).unwrap();
    write_codex(&file, Some(&Link { endpoint: "http://127.0.0.1:1/mcp", token: "k" })).unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("config.toml.yizhuo-backup")).unwrap(), "model = \"a\"\n");
    write_codex(&file, None).unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "model = \"a\"\n");
    assert!(!dir.join("config.toml.yizhuo-new").exists());
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn claude_settings_are_read() {
    let text = r#"{"mcpServers":{"yizhuo":{"type":"http","url":"http://127.0.0.1:19742/mcp","headers":{"Authorization":"Bearer k1"}}}}"#;
    assert!(claude_has(text, &LINK));
    assert!(!claude_has(text, &Link { endpoint: LINK.endpoint, token: "k2" }));
    assert!(!claude_has("{}", &LINK));
  }
}
