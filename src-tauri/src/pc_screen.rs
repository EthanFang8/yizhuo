//! 一桌：看屏幕、认出鼠标底下是什么、动鼠标键盘。规矩在 `pc_control`，这里只管照做。
//!
//! 都会卡一会儿，要放在 `spawn_blocking` 里跑。

use crate::pc_control::{Click, Open, Target};
use base64::Engine as _;
use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage};
use std::time::Duration;

/// 清单里最多列几样
const MAX_ITEMS: usize = 90;

pub struct Look {
  pub jpeg: Vec<u8>,
  pub text: String,
}

fn screen() -> Result<xcap::Monitor, String> {
  let all = xcap::Monitor::all().map_err(|_| "看不到屏幕".to_string())?;
  let i = all.iter().position(|m| m.is_primary().unwrap_or(false)).unwrap_or(0);
  all.into_iter().nth(i).ok_or_else(|| "看不到屏幕".to_string())
}

fn grab(m: &xcap::Monitor) -> Result<image::RgbaImage, String> {
  m.capture_image().map_err(|_| "截不了图，屏幕可能锁着，或者正弹着系统的权限窗口".to_string())
}

fn jpeg(img: DynamicImage, quality: u8) -> Result<Vec<u8>, String> {
  let mut out = Vec::new();
  JpegEncoder::new_with_quality(&mut out, quality)
    .encode_image(&img.to_rgb8())
    .map_err(|_| "截图没压好".to_string())?;
  Ok(out)
}

/// 0 到 1000 换成屏幕上的点
fn to_pixel((x, y): (f64, f64)) -> Result<(i32, i32), String> {
  let m = screen()?;
  let (w, h) = (m.width().unwrap_or(0) as f64, m.height().unwrap_or(0) as f64);
  if w < 1.0 || h < 1.0 {
    return Err("看不到屏幕".to_string());
  }
  let px = |v: f64, size: f64| ((v / 1000.0) * size).round().clamp(0.0, size - 1.0) as i32;
  Ok((m.x().unwrap_or(0) + px(x, w), m.y().unwrap_or(0) + px(y, h)))
}

pub fn look() -> Result<Look, String> {
  let m = screen()?;
  let shot = DynamicImage::ImageRgba8(grab(&m)?);
  let shot = if shot.width() > 1440 {
    let h = (shot.height() as f64 * 1440.0 / shot.width() as f64).round().max(1.0) as u32;
    shot.resize_exact(1440, h, FilterType::Triangle)
  } else {
    shot
  };
  Ok(Look { jpeg: jpeg(shot, 75)?, text: os::describe(&m) })
}

/// 要点的地方周围一小块，问用户的时候给他看
pub fn around(at: (f64, f64)) -> Option<String> {
  let m = screen().ok()?;
  let img = grab(&m).ok()?;
  let (w, h) = (300.min(img.width()), 110.min(img.height()));
  let cx = (at.0 / 1000.0 * img.width() as f64) as u32;
  let cy = (at.1 / 1000.0 * img.height() as f64) as u32;
  let x = cx.saturating_sub(w / 2).min(img.width() - w);
  let y = cy.saturating_sub(h / 2).min(img.height() - h);
  let mut part = image::imageops::crop_imm(&img, x, y, w, h).to_image();
  // 圈出要点的那一下
  let (dx, dy) = ((cx - x) as i32, (cy - y) as i32);
  for (px, py, p) in part.enumerate_pixels_mut() {
    let d = (((px as i32 - dx).pow(2) + (py as i32 - dy).pow(2)) as f64).sqrt();
    if (11.0..14.0).contains(&d) {
      *p = image::Rgba([255, 59, 48, 255]);
    }
  }
  let bytes = jpeg(DynamicImage::ImageRgba8(part), 85).ok()?;
  Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

pub fn under(at: (f64, f64)) -> Option<Target> {
  let (x, y) = to_pixel(at).ok()?;
  os::under(x, y)
}

pub fn focus() -> Option<Target> {
  os::focus()
}

/// 问之前最前面是谁，问完好还给它
pub fn front() -> isize {
  os::front()
}

/// 用户点「允许」时，最前面可能变成了一桌的小窗
pub fn give_back(front: isize) {
  os::give_back(front);
}

/// 小窗挡着要点的地方没有
pub fn covers(rect: (i32, i32, u32, u32), at: (f64, f64)) -> bool {
  let Ok((x, y)) = to_pixel(at) else { return false };
  let gap = 12;
  x >= rect.0 - gap && y >= rect.1 - gap && x <= rect.0 + rect.2 as i32 + gap && y <= rect.1 + rect.3 as i32 + gap
}

fn hands() -> Result<Enigo, String> {
  Enigo::new(&Settings::default()).map_err(|_| "动不了鼠标键盘".to_string())
}

fn go(e: &mut Enigo, (x, y): (i32, i32)) -> Result<(), String> {
  e.move_mouse(x, y, Coordinate::Abs).map_err(|_| "鼠标没动成".to_string())?;
  std::thread::sleep(Duration::from_millis(40));
  // 差得多说明算错了，宁可不点
  let (gx, gy) = e.location().map_err(|_| "鼠标没动成".to_string())?;
  if (gx - x).abs() > 3 || (gy - y).abs() > 3 {
    return Err("鼠标没到位，没有点".to_string());
  }
  Ok(())
}

const NOT_DONE: &str = "没做成，这个窗口可能要管理员权限，请用户自己来";

pub fn click(at: (f64, f64), how: Click) -> Result<(), String> {
  let at = to_pixel(at)?;
  let mut e = hands()?;
  go(&mut e, at)?;
  let button = if how == Click::Right { Button::Right } else { Button::Left };
  e.button(button, Direction::Click).map_err(|_| NOT_DONE.to_string())?;
  if how == Click::Double {
    std::thread::sleep(Duration::from_millis(60));
    e.button(button, Direction::Click).map_err(|_| NOT_DONE.to_string())?;
  }
  Ok(())
}

pub fn drag(from: (f64, f64), to: (f64, f64)) -> Result<(), String> {
  let (from, to) = (to_pixel(from)?, to_pixel(to)?);
  let mut e = hands()?;
  go(&mut e, from)?;
  e.button(Button::Left, Direction::Press).map_err(|_| NOT_DONE.to_string())?;
  for i in 1..=12 {
    let step = |a: i32, b: i32| a + (b - a) * i / 12;
    let _ = e.move_mouse(step(from.0, to.0), step(from.1, to.1), Coordinate::Abs);
    std::thread::sleep(Duration::from_millis(20));
  }
  // 不管中间成没成，按住的一定要松开
  e.button(Button::Left, Direction::Release).map_err(|_| NOT_DONE.to_string())
}

pub fn scroll(at: (f64, f64), down: i32) -> Result<(), String> {
  let at = to_pixel(at)?;
  let mut e = hands()?;
  go(&mut e, at)?;
  e.scroll(down, Axis::Vertical).map_err(|_| NOT_DONE.to_string())
}

/// 一小段一小段地打，点了停就停在半路
pub fn type_text(text: &str, stopped: &dyn Fn() -> bool) -> Result<(), String> {
  let mut e = hands()?;
  let chars: Vec<char> = text.chars().filter(|c| *c != '\r').collect();
  for part in chars.chunks(20) {
    if stopped() {
      return Err("用户点了停".to_string());
    }
    for (i, line) in part.split(|c| *c == '\n').enumerate() {
      if i > 0 {
        e.key(Key::Return, Direction::Click).map_err(|_| NOT_DONE.to_string())?;
      }
      let line: String = line.iter().collect();
      if !line.is_empty() {
        e.text(&line).map_err(|_| NOT_DONE.to_string())?;
      }
    }
    std::thread::sleep(Duration::from_millis(15));
  }
  Ok(())
}

fn key_of(name: &str) -> Option<Key> {
  Some(match name {
    "ctrl" => Key::Control,
    "alt" => Key::Alt,
    "shift" => Key::Shift,
    "enter" => Key::Return,
    "esc" => Key::Escape,
    "tab" => Key::Tab,
    "backspace" => Key::Backspace,
    "delete" => Key::Delete,
    "space" => Key::Space,
    "up" => Key::UpArrow,
    "down" => Key::DownArrow,
    "left" => Key::LeftArrow,
    "right" => Key::RightArrow,
    "home" => Key::Home,
    "end" => Key::End,
    "pageup" => Key::PageUp,
    "pagedown" => Key::PageDown,
    "f1" => Key::F1,
    "f2" => Key::F2,
    "f3" => Key::F3,
    "f4" => Key::F4,
    "f5" => Key::F5,
    "f6" => Key::F6,
    "f7" => Key::F7,
    "f8" => Key::F8,
    "f9" => Key::F9,
    "f10" => Key::F10,
    "f11" => Key::F11,
    "f12" => Key::F12,
    one => {
      let mut it = one.chars();
      match (it.next(), it.next()) {
        (Some(c), None) => Key::Unicode(c),
        _ => return None,
      }
    }
  })
}

pub fn press(names: &[String]) -> Result<(), String> {
  let keys: Vec<Key> = names
    .iter()
    .map(|n| key_of(n).ok_or_else(|| format!("没有「{n}」这个键")))
    .collect::<Result<_, _>>()?;
  let (last, held) = keys.split_last().ok_or("没写按哪个键")?;
  let mut e = hands()?;
  let mut down = Vec::new();
  let mut done = Ok(());
  for k in held {
    if e.key(*k, Direction::Press).is_err() {
      done = Err(NOT_DONE.to_string());
      break;
    }
    down.push(*k);
  }
  if done.is_ok() {
    std::thread::sleep(Duration::from_millis(25));
    done = e.key(*last, Direction::Click).map_err(|_| NOT_DONE.to_string());
    std::thread::sleep(Duration::from_millis(25));
  }
  // 按住的一定要松开，不然用户的键盘就乱了
  for k in down.iter().rev() {
    let _ = e.key(*k, Direction::Release);
  }
  done
}

pub fn open(what: &Open) -> Result<(), String> {
  match what {
    Open::Web(url) => open::that(url).map_err(|_| "没打开".to_string()),
    Open::Path(p) => open::that(p).map_err(|_| "没打开".to_string()),
    Open::App(name) => os::open_app(name),
  }
}

#[cfg(not(windows))]
mod os {
  use super::*;

  pub fn describe(_: &xcap::Monitor) -> String {
    "（这台电脑上给不了清单，看截图）".to_string()
  }
  pub fn under(_: i32, _: i32) -> Option<Target> {
    None
  }
  pub fn focus() -> Option<Target> {
    None
  }
  pub fn front() -> isize {
    0
  }
  pub fn give_back(_: isize) {}
  pub fn open_app(name: &str) -> Result<(), String> {
    Err(format!("没找到叫「{name}」的软件"))
  }
}

#[cfg(windows)]
mod os {
  use super::*;
  use std::os::windows::process::CommandExt;
  use std::time::Instant;
  use windows::core::PWSTR;
  use windows::Win32::Foundation::{CloseHandle, HWND, POINT};
  use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
  use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
  use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTreeWalker};
  use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, GetAncestor, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId, IsWindow, SetForegroundWindow, WindowFromPoint, GA_ROOT,
  };

  const NO_WINDOW: u32 = 0x0800_0000;

  fn uia() -> Option<IUIAutomation> {
    unsafe {
      let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
      CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()
    }
  }

  fn kind_name(id: i32) -> &'static str {
    const NAMES: [&str; 41] = [
      "Button", "Calendar", "CheckBox", "ComboBox", "Edit", "Hyperlink", "Image", "ListItem", "List", "Menu", "MenuBar", "MenuItem", "ProgressBar", "RadioButton", "ScrollBar", "Slider", "Spinner", "StatusBar", "Tab", "TabItem", "Text", "ToolBar", "ToolTip", "Tree", "TreeItem", "Custom", "Group", "Thumb",
      "DataGrid", "DataItem", "Document", "SplitButton", "Window", "Pane", "Header", "HeaderItem", "Table", "TitleBar", "Separator", "SemanticZoom", "AppBar",
    ];
    usize::try_from(id - 50000).ok().and_then(|i| NAMES.get(i)).copied().unwrap_or("")
  }

  fn kind(el: &IUIAutomationElement) -> &'static str {
    unsafe { el.CurrentControlType() }.map(|k| kind_name(k.0)).unwrap_or("")
  }

  fn name(el: &IUIAutomationElement) -> String {
    let raw = unsafe { el.CurrentName() }.map(|n| n.to_string()).unwrap_or_default();
    raw.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect()
  }

  fn root(hwnd: HWND) -> HWND {
    let top = unsafe { GetAncestor(hwnd, GA_ROOT) };
    if top.is_invalid() { hwnd } else { top }
  }

  fn title(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { GetWindowTextW(hwnd, &mut buf) }.max(0) as usize;
    String::from_utf16_lossy(&buf[..n])
  }

  /// 哪个程序的窗口。拿不到名字（多半是管理员权限的）就给空
  fn program(hwnd: HWND) -> (u32, String) {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    let path = unsafe {
      OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok().and_then(|h| {
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(h);
        ok.ok().map(|_| String::from_utf16_lossy(&buf[..len as usize]))
      })
    };
    let exe = path.unwrap_or_default().rsplit('\\').next().unwrap_or("").to_lowercase();
    (pid, exe.trim_end_matches(".exe").to_string())
  }

  fn of_window(hwnd: HWND) -> Option<Target> {
    if hwnd.is_invalid() {
      return None;
    }
    let top = root(hwnd);
    let (pid, app) = program(top);
    // 新式软件的外框都是同一个程序，看不出里面是谁，靠窗口名字
    Some(Target { app, window: title(top), own: pid == std::process::id(), ..Target::default() })
  }

  fn fill(t: &mut Target, walker: &IUIAutomationTreeWalker, el: IUIAutomationElement) {
    t.password = unsafe { el.CurrentIsPassword() }.map(|b| b.as_bool()).unwrap_or(false);
    t.kind = kind(&el).to_string();
    t.name = name(&el);
    // 指到的常是按钮里的那行字或图标，往外找到真正的按钮，名字都算上
    let mut cur = el;
    for _ in 0..4 {
      if !matches!(t.kind.as_str(), "Text" | "Image" | "Group" | "Custom" | "") {
        break;
      }
      let Ok(up) = (unsafe { walker.GetParentElement(&cur) }) else { break };
      let k = kind(&up);
      if matches!(k, "Window" | "Pane" | "Document" | "List" | "Tree" | "Table" | "DataGrid" | "Menu" | "MenuBar" | "ToolBar" | "Tab" | "TitleBar" | "AppBar" | "StatusBar") {
        break;
      }
      let n = name(&up);
      if !n.is_empty() && !t.name.contains(&n) {
        t.name = if t.name.is_empty() || n.contains(&t.name) { n } else { format!("{} {n}", t.name) };
      }
      if !matches!(k, "Text" | "Image" | "Group" | "Custom" | "") {
        t.kind = k.to_string();
      }
      cur = up;
    }
  }

  pub fn under(x: i32, y: i32) -> Option<Target> {
    let pt = POINT { x, y };
    let mut t = of_window(unsafe { WindowFromPoint(pt) })?;
    if t.own {
      return Some(t);
    }
    let auto = uia()?;
    let el = unsafe { auto.ElementFromPoint(pt) }.ok()?;
    fill(&mut t, &unsafe { auto.ControlViewWalker() }.ok()?, el);
    Some(t)
  }

  pub fn focus() -> Option<Target> {
    let mut t = of_window(unsafe { GetForegroundWindow() })?;
    if t.own {
      return Some(t);
    }
    let auto = uia()?;
    let el = unsafe { auto.GetFocusedElement() }.ok()?;
    t.password = unsafe { el.CurrentIsPassword() }.map(|b| b.as_bool()).unwrap_or(false);
    t.kind = kind(&el).to_string();
    t.name = name(&el);
    Some(t)
  }

  pub fn front() -> isize {
    unsafe { GetForegroundWindow() }.0 as isize
  }

  pub fn give_back(front: isize) {
    let to = HWND(front as *mut core::ffi::c_void);
    unsafe {
      let now = GetForegroundWindow();
      if now == to || !IsWindow(Some(to)).as_bool() || !of_window(now).is_some_and(|t| t.own) {
        return;
      }
      let _ = SetForegroundWindow(to);
    }
    std::thread::sleep(Duration::from_millis(200));
  }

  struct List<'a> {
    walker: &'a IUIAutomationTreeWalker,
    area: (f64, f64, f64, f64),
    until: Instant,
    out: Vec<String>,
  }

  impl List<'_> {
    fn add(&mut self, top: IUIAutomationElement, limit: usize) {
      let mut queue = std::collections::VecDeque::from([(top, 0)]);
      let end = self.out.len() + limit;
      while let Some((el, depth)) = queue.pop_front() {
        if self.out.len() >= end || Instant::now() > self.until {
          self.out.push("（还有一些没列，看截图）".to_string());
          return;
        }
        self.one(&el);
        if depth >= 14 {
          continue;
        }
        let mut child = unsafe { self.walker.GetFirstChildElement(&el) }.ok();
        while let Some(c) = child {
          child = unsafe { self.walker.GetNextSiblingElement(&c) }.ok();
          queue.push_back((c, depth + 1));
          if queue.len() > 1500 {
            break;
          }
        }
      }
    }

    fn one(&mut self, el: &IUIAutomationElement) {
      let kind = kind(el);
      if matches!(kind, "Window" | "Pane" | "Group" | "Custom" | "ScrollBar" | "Thumb" | "Separator" | "TitleBar" | "ToolBar" | "MenuBar" | "List" | "Tab" | "Tree" | "") {
        return;
      }
      let name = name(el);
      if name.is_empty() && !matches!(kind, "Edit" | "Document" | "ComboBox" | "Button") {
        return;
      }
      if unsafe { el.CurrentIsOffscreen() }.is_ok_and(|b| b.as_bool()) {
        return;
      }
      let Ok(r) = (unsafe { el.CurrentBoundingRectangle() }) else { return };
      let (mx, my, mw, mh) = self.area;
      let x = ((r.left + r.right) as f64 / 2.0 - mx) / mw * 1000.0;
      let y = ((r.top + r.bottom) as f64 / 2.0 - my) / mh * 1000.0;
      if r.right - r.left < 3 || r.bottom - r.top < 3 || !(0.0..=1000.0).contains(&x) || !(0.0..=1000.0).contains(&y) {
        return;
      }
      let short: String = name.chars().take(50).collect();
      self.out.push(format!("- {kind}「{short}」 {x:.0},{y:.0}"));
    }
  }

  pub fn describe(m: &xcap::Monitor) -> String {
    let front = unsafe { GetForegroundWindow() };
    let Some(t) = of_window(front) else {
      return "最前面没有窗口".to_string();
    };
    let head = format!("最前面的窗口：「{}」（{}）", t.window, t.app);
    if t.own {
      return "最前面是一桌自己的窗口，你碰不了它。用 open 打开要用的软件。".to_string();
    }
    let walker = uia().and_then(|a| unsafe { a.ControlViewWalker() }.ok().map(|w| (a, w)));
    let Some((auto, walker)) = walker else {
      return head;
    };
    let mut list = List {
      walker: &walker,
      area: (m.x().unwrap_or(0) as f64, m.y().unwrap_or(0) as f64, m.width().unwrap_or(1).max(1) as f64, m.height().unwrap_or(1).max(1) as f64),
      until: Instant::now() + Duration::from_secs(4),
      out: vec![head, "里面能点的（种类、名字、位置 x,y）：".to_string()],
    };
    if let Ok(el) = unsafe { auto.ElementFromHandle(front) } {
      list.add(el, MAX_ITEMS);
    }
    // 任务栏，切换窗口用
    if let Ok(bar) = unsafe { FindWindowW(windows::core::w!("Shell_TrayWnd"), None) } {
      if bar != front {
        if let Ok(el) = unsafe { auto.ElementFromHandle(bar) } {
          list.out.push("任务栏：".to_string());
          list.until = Instant::now() + Duration::from_secs(1);
          list.add(el, 25);
        }
      }
    }
    list.out.join("\n")
  }

  /// 按开始菜单里的名字打开
  pub fn open_app(want: &str) -> Result<(), String> {
    let out = std::process::Command::new("powershell")
      .args(["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; ConvertTo-Json -Compress @(Get-StartApps | Select-Object Name,AppID)"])
      .creation_flags(NO_WINDOW)
      .output()
      .map_err(|_| "读不到开始菜单".to_string())?;
    let apps: Vec<serde_json::Value> = serde_json::from_slice(&out.stdout).map_err(|_| "读不到开始菜单".to_string())?;
    let apps: Vec<(String, String)> = apps
      .iter()
      .filter_map(|a| Some((a.get("Name")?.as_str()?.to_string(), a.get("AppID")?.as_str()?.to_string())))
      .collect();
    let low = want.to_lowercase();
    let mut hits: Vec<&(String, String)> = apps.iter().filter(|(n, _)| n.to_lowercase().contains(&low)).collect();
    hits.sort_by_key(|(n, _)| (n.to_lowercase() != low, n.chars().count()));
    let Some((name, id)) = hits.first() else {
      let some: Vec<&str> = apps.iter().map(|(n, _)| n.as_str()).take(80).collect();
      return Err(format!("开始菜单里没有叫「{want}」的。有这些：{}", some.join("、")));
    };
    if !crate::pc_control::app_allowed(name, id) {
      return Err(format!("「{name}」不让打开，请用户自己来"));
    }
    std::process::Command::new("explorer.exe")
      .arg(format!("shell:AppsFolder\\{id}"))
      .spawn()
      .map(|_| ())
      .map_err(|_| "没打开".to_string())
  }
}
