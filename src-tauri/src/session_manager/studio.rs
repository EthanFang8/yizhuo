use super::*;
use crate::protocol_client::DirectUploadAttachment;
use crate::protocol_muse::{MuseStudioMediaItem, MuseStudioOutcome, MuseStudioSendParams};
use crate::turn_failure::{classify, reply_says_quota_out, says_video_limit, FailKind};
use base64::Engine as _;
use super::studio_line::{api_wait, is_busy, let_next, Doors, Line, Sign, StillBusy};
use std::sync::{Mutex, MutexGuard};
use tauri::Emitter;

// 一桌：创作工作台。
//
// 一个作品一行一个镜头：文字 → 图片 → 视频。几个 Muse 各领各的做，一个号同一时间只做一件。
// 谁的额度用完，这一件换下一个号；被平台限制的不换号绕过去，停下来告诉用户。
// 每一件都在 Muse 那边单独开一段对话，不跟平时的聊天混在一起。
// 作品存在自己的文件夹里，不占聊天的缓存，也不同步到手机。

const MAX_SHOTS: usize = 60;
const MAX_REFS: usize = 3;
const MAX_TEXT: usize = 4_000;
const MAX_IDEA: usize = 20_000;
const MAX_PICTURE: usize = 20 * 1024 * 1024;
const MAX_MEDIA: usize = 200 * 1024 * 1024;
const IMAGE_SECS: u64 = 6 * 60;
const VIDEO_SECS: u64 = 14 * 60;
const TEXT_SECS: u64 = 3 * 60;
/// 交完一件，隔几秒再交下一件。带图的视频传得多，隔久一点
const GAP_TEXT: u64 = 2;
const GAP_IMAGE: u64 = 4;
const GAP_VIDEO: u64 = 10;
/// 原来的对话还在，话也送到了，只是还没有成品
const STILL_THERE: &str = "远端会话已有";
/// 用户叫去取回来的，那边还在做就再等这么久
const FETCH_SECS: u64 = 6 * 60;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Work {
  pub id: String,
  pub name: String,
  /// 用户一开始写的
  pub idea: String,
  /// 人物和画风，每个镜头都照着
  pub look: String,
  pub ratio: String,
  pub refs: Vec<Take>,
  pub members: Vec<AccountKey>,
  pub shots: Vec<Shot>,
  pub split: Option<Job>,
  pub created_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Shot {
  pub id: String,
  pub text: String,
  pub images: Vec<Take>,
  /// 挑中的那张
  pub image: String,
  pub videos: Vec<Take>,
  pub video: String,
  pub image_job: Option<Job>,
  pub video_job: Option<Job>,
}

/// 一张图或一段视频
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Take {
  pub id: String,
  pub file: String,
  pub mime: String,
  pub by_name: String,
  /// 视频是用哪张图做的
  #[serde(skip_serializing_if = "String::is_empty")]
  pub from: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
  #[default]
  Image,
  Video,
  Split,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobState {
  #[default]
  Waiting,
  Making,
  /// 它要用户点头
  Approval,
  Failed,
}

/// 没做成的原因，字由界面配
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
  /// 它自己说的，原话在 said 里
  #[default]
  Said,
  Quota,
  VideoQuota,
  Login,
  Offline,
  Throttled,
  Blocked,
  /// 等了很久没等到
  Late,
  /// 去取了，那边还没有成品
  NotYet,
  /// 做到一半一桌关了
  Closed,
  /// 没有号可以做
  Nobody,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Sent {
  pub session: String,
  pub node: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Job {
  pub id: String,
  pub state: JobState,
  pub by: Option<AccountKey>,
  pub by_name: String,
  /// 「改一句再做」写的
  pub note: String,
  /// 在哪张图上改，或者用哪张图做视频。空着就是只用文字
  pub from: String,
  pub why: Why,
  pub said: String,
  /// 已经交出去的，先去要，不重新花额度
  pub sent: Option<Sent>,
  #[serde(skip_serializing_if = "Vec::is_empty")]
  pub tried: Vec<AccountKey>,
  pub approval: Option<DirectApprovalRequest>,
  /// 有号接了，还在排队没交出去，这时停掉不耗额度
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  pub in_line: bool,
  /// 只是去原来的对话里取，不重新做，不耗额度
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  pub fetching: bool,
  /// 被说太频繁，大约这个时候自动再试
  #[serde(skip_serializing_if = "Option::is_none")]
  pub again_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
  pub mime_type: String,
  pub data_base64: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "do", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum StudioDo {
  /// `lines` 有东西就是用户自己分好了，不用请人拆
  New { idea: String, look: String, ratio: String, members: Vec<AccountKey>, pictures: Vec<Picture>, lines: Vec<String> },
  Split,
  Rename { name: String },
  Look { look: String },
  Members { members: Vec<AccountKey> },
  AddRefs { pictures: Vec<Picture> },
  /// 把某个镜头的图当成人物参考图
  RefFrom { shot: String, take: String },
  DropRef { take: String },
  AddShot,
  DropShot { shot: String },
  MoveShot { shot: String, up: bool },
  Text { shot: String, text: String },
  Make { shot: String, kind: Kind, note: String, from: String },
  /// 交出去过、没等到的，去原来的对话里取回来
  Fetch { shot: String, kind: Kind },
  /// 没图的都去做图；图都有了，就把没视频的都做成视频
  MakeRest { kind: Kind },
  Stop { shot: String, kind: Kind },
  Pick { shot: String, kind: Kind, take: String },
  Answer { shot: String, kind: Kind, decision: String },
  Delete,
}

#[derive(Default)]
struct Desk {
  works: Vec<Work>,
  /// 正在干活的号
  busy: HashSet<AccountKey>,
  /// 每拿出去一份加一，界面靠它丢掉晚到的旧样子
  rev: u64,
}

/// 给界面看的一份
#[derive(Clone, Serialize)]
pub struct StudioView {
  pub rev: u64,
  pub works: Vec<Work>,
}

pub struct Studio {
  dir: PathBuf,
  desk: Mutex<Desk>,
  doors: Doors,
}

/// 等用户点头的那些对话，别的地方不要替用户点
static ASKING: std::sync::LazyLock<Mutex<HashSet<String>>> = std::sync::LazyLock::new(Default::default);

pub fn is_asking(session: Option<&str>) -> bool {
  session.is_some_and(|s| ASKING.lock().unwrap_or_else(|e| e.into_inner()).contains(s))
}

fn new_id() -> String {
  Uuid::new_v4().simple().to_string()
}

fn clip(text: &str, max: usize) -> String {
  text.trim().chars().take(max).collect()
}

fn ratio_or_default(ratio: &str) -> String {
  if ["16:9", "9:16", "1:1"].contains(&ratio) { ratio } else { "16:9" }.to_string()
}

fn ext_of(mime: &str) -> Option<&'static str> {
  Some(match mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase().as_str() {
    "image/png" => "png",
    "image/jpeg" | "image/jpg" => "jpg",
    "image/webp" => "webp",
    "image/gif" => "gif",
    "video/mp4" => "mp4",
    "video/webm" => "webm",
    "video/quicktime" => "mov",
    _ => return None,
  })
}

/// 文件头说了算，别人报的类型不一定对
fn sniff(bytes: &[u8]) -> Option<&'static str> {
  match bytes {
    [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
    [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
    [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
    [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
    [0x1a, 0x45, 0xdf, 0xa3, ..] => Some("video/webm"),
    [_, _, _, _, b'f', b't', b'y', b'p', b'q', b't', ..] => Some("video/quicktime"),
    [_, _, _, _, b'f', b't', b'y', b'p', ..] => Some("video/mp4"),
    _ => None,
  }
}

/// 拆镜头的回答：片名、人物和画风、一行一个镜头。多余的话不要
pub(super) fn read_split(text: &str) -> (String, String, Vec<String>) {
  let (mut name, mut look, mut shots) = (String::new(), String::new(), Vec::<String>::new());
  // 0 什么都不接，1 接着写画风，2 接着写最后一个镜头
  let mut into = 0;
  for raw in text.lines() {
    let line = raw.trim().trim_start_matches(['#', '*', '-', '>', ' ', '•']).replace("**", "");
    let line = line.trim();
    if line.is_empty() || line.starts_with("```") || line.starts_with("===") {
      continue;
    }
    let after = |label: &str| {
      let rest = line.strip_prefix(label)?.trim_start();
      rest.strip_prefix(['：', ':']).map(|s| s.trim().to_string())
    };
    if let Some(v) = after("片名") {
      name = v.trim_matches(['《', '》', '「', '」', '"', '“', '”']).to_string();
      into = 0;
    } else if let Some(v) = after("人物和画风").or_else(|| after("人物与画风")) {
      look = v;
      into = 1;
    } else if let Some(v) = shot_line(line) {
      shots.push(v);
      into = 2;
    } else if into == 1 {
      look = format!("{look}\n{line}").trim().to_string();
    } else if into == 2 {
      if let Some(last) = shots.last_mut() {
        *last = format!("{last}\n{line}").trim().to_string();
      }
    }
  }
  shots.retain(|s| !s.is_empty());
  shots.truncate(MAX_SHOTS);
  (clip(&name, 40), clip(&look, MAX_TEXT), shots.iter().map(|s| clip(s, MAX_TEXT)).collect())
}

/// 「镜头 3：……」「镜头三（夜）：……」
fn shot_line(line: &str) -> Option<String> {
  let rest = line.strip_prefix("分镜").or_else(|| line.strip_prefix("镜头"))?;
  let (head, body) = rest.split_once(['：', ':'])?;
  let head = head.trim();
  let numbered = head.chars().next().is_some_and(|c| c.is_ascii_digit() || "一二三四五六七八九十第".contains(c));
  (numbered && head.chars().count() <= 16).then(|| body.trim().to_string())
}

impl Work {
  fn job(&mut self, shot: &str, kind: Kind) -> Option<&mut Option<Job>> {
    if kind == Kind::Split {
      return Some(&mut self.split);
    }
    let shot = self.shots.iter_mut().find(|s| s.id == shot)?;
    Some(if kind == Kind::Image { &mut shot.image_job } else { &mut shot.video_job })
  }

  fn waiting(&mut self) -> impl Iterator<Item = &mut Job> {
    let shots = self.shots.iter_mut().flat_map(|s| [&mut s.image_job, &mut s.video_job]);
    std::iter::once(&mut self.split).chain(shots).flatten().filter(|j| j.state == JobState::Waiting)
  }

  fn split_prompt(&self) -> String {
    format!(
      "把下面的内容拆成一个个镜头，后面要照着一个个做图、做视频。\n\
       只按这个格式写，别的话都不要：\n\
       片名：不超过 10 个字\n\
       人物和画风：把每个主要人物的年龄、发型、衣服的样式和颜色写具体，再写一句统一的画风。每个镜头都会照着这一行画\n\
       镜头1：画面里有谁、在哪、在做什么、光线和拍法。写一两句\n\
       镜头2：……\n\
       内容里说了要几个镜头就按它来，没说就 4 到 8 个。每个镜头单独看也要看得懂，用人物的样子称呼，不要写「同上」。\
       这次只写字，不要做图和视频。画幅是 {}。\n\n[内容]\n{}{}",
      self.ratio,
      self.idea.trim(),
      if self.look.trim().is_empty() { String::new() } else { format!("\n\n[人物和画风，照着这个来]\n{}", self.look.trim()) }
    )
  }

  fn make_prompt(&self, shot: &Shot, kind: Kind, job: &Job, refs: usize) -> String {
    let what = if kind == Kind::Video { "做 1 段视频" } else { "做 1 张图片" };
    let mut out = format!("{what}，画幅 {}。直接做，成品发到这个对话里，不用先问我，只要 1 个。", self.ratio);
    let first = !job.from.is_empty();
    match (kind, first) {
      (Kind::Video, true) => out.push_str("\n用附件里的图做开头的画面，人物、衣服、场景和画风都跟它一样，让它动起来。"),
      (Kind::Image, true) => out.push_str("\n在附件第一张图上改，只改下面说的，别的都不动。"),
      _ => {}
    }
    if refs > 0 {
      out.push_str(if first { "\n附件里另外的图是人物参考，长相和衣服照着它。" } else { "\n附件是人物参考图，长相、发型和衣服照着它画。" });
    }
    if !self.look.trim().is_empty() {
      out.push_str(&format!("\n\n[人物和画风]\n{}", self.look.trim()));
    }
    out.push_str(&format!("\n\n[画面]\n{}", shot.text.trim()));
    if !job.note.trim().is_empty() {
      out.push_str(&format!("\n\n[{}]\n{}", if first && kind == Kind::Image { "要改的" } else { "另外" }, job.note.trim()));
    }
    out
  }
}

/// 交给某个号的一件活
struct Task {
  work: String,
  shot: String,
  kind: Kind,
  job: Job,
  title: String,
  prompt: String,
  files: Vec<(PathBuf, String)>,
}

/// 做完一件的结果
#[derive(Debug)]
enum Ended {
  Text(String),
  Made(Vec<(Vec<u8>, String)>),
  /// 这个号做不了，换下一个
  Next(Why),
  Failed(Why, String),
  Asks(Sent, Box<DirectApprovalRequest>),
}

impl Studio {
  pub(super) fn new(app_data_dir: &std::path::Path) -> Self {
    let dir = app_data_dir.join("studio");
    let path = dir.join("works.json");
    let works = match std::fs::read(&path) {
      Ok(raw) => serde_json::from_slice::<Vec<Work>>(&raw).unwrap_or_else(|_| {
        // 读不懂就留一份，不要被新的盖掉
        let _ = std::fs::rename(&path, dir.join(format!("works-{}.json", now_ms())));
        Vec::new()
      }),
      Err(_) => Vec::new(),
    };
    let mut works = works;
    for work in &mut works {
      let jobs = work.shots.iter_mut().flat_map(|s| [&mut s.image_job, &mut s.video_job]).chain([&mut work.split]);
      for slot in jobs {
        match slot.as_mut() {
          // 还没交出去的，关掉再开就不自己花额度了
          Some(j) if j.state == JobState::Waiting || (j.state != JobState::Failed && j.sent.is_none()) => {
            j.state = JobState::Failed;
            j.why = Why::Closed;
          }
          Some(j) if j.state != JobState::Failed => {
            j.state = JobState::Failed;
            j.why = Why::Closed;
            j.approval = None;
          }
          _ => {}
        }
      }
    }
    Self { dir, desk: Mutex::new(Desk { works, ..Default::default() }), doors: Doors::default() }
  }

  fn desk(&self) -> MutexGuard<'_, Desk> {
    self.desk.lock().unwrap_or_else(|e| e.into_inner())
  }

  fn save(&self, desk: &Desk) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("作品没存下来：{e}");
    std::fs::create_dir_all(&self.dir).map_err(fail)?;
    let raw = serde_json::to_vec(&desk.works).map_err(|e| format!("作品没存下来：{e}"))?;
    let tmp = self.dir.join(format!(".works.{}", new_id()));
    std::fs::write(&tmp, raw).map_err(fail)?;
    std::fs::rename(&tmp, self.dir.join("works.json")).map_err(|e| {
      let _ = std::fs::remove_file(&tmp);
      fail(e)
    })
  }

  fn file_path(&self, work: &str, file: &str) -> Result<PathBuf, String> {
    let safe = |s: &str| !s.is_empty() && s.len() <= 80 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '.') && !s.starts_with('.');
    if !safe(work) || !safe(file) {
      return Err("没有这个文件".to_string());
    }
    Ok(self.dir.join(work).join(file))
  }

  fn keep(&self, work: &str, bytes: &[u8], mime: &str, by_name: &str) -> Result<Take, String> {
    let mime = sniff(bytes).unwrap_or(mime);
    let ext = ext_of(mime).ok_or_else(|| "这种文件用不了，换 PNG 或 JPG".to_string())?;
    let id = new_id();
    let file = format!("{id}.{ext}");
    let path = self.file_path(work, &file)?;
    let fail = |e: std::io::Error| format!("文件没存下来：{e}");
    std::fs::create_dir_all(self.dir.join(work)).map_err(fail)?;
    std::fs::write(path, bytes).map_err(fail)?;
    Ok(Take { id, file, mime: mime.to_string(), by_name: by_name.to_string(), from: String::new() })
  }

  fn keep_pictures(&self, work: &str, pictures: &[Picture]) -> Result<Vec<Take>, String> {
    let mut out = Vec::new();
    for p in pictures {
      let bytes = base64::engine::general_purpose::STANDARD.decode(p.data_base64.trim()).map_err(|_| "图片读不出来，换一张".to_string())?;
      if !p.mime_type.starts_with("image/") || !sniff(&bytes).is_some_and(|m| m.starts_with("image/")) {
        return Err("参考图要用 PNG、JPG 或 WebP".to_string());
      }
      if bytes.len() > MAX_PICTURE {
        return Err("参考图太大了，单张最多 20MB".to_string());
      }
      out.push(self.keep(work, &bytes, &p.mime_type, "")?);
    }
    Ok(out)
  }

  /// 给空着的号挑一件：先图后视频，按镜头的顺序
  fn take_task(&self, key: &AccountKey) -> Option<Task> {
    let mut desk = self.desk();
    let mut found = None;
    for work in desk.works.iter().filter(|w| w.members.contains(key)) {
      let free = |j: &Option<Job>| {
        j.as_ref().is_some_and(|j| {
          // 上次交给谁的，就由谁去要回来
          let mine = !j.fetching || j.by.as_ref() == Some(key);
          j.state == JobState::Waiting && !j.tried.contains(key) && mine
        })
      };
      if free(&work.split) {
        found = Some((work.id.clone(), String::new(), Kind::Split));
      } else if let Some(s) = work.shots.iter().find(|s| free(&s.image_job)) {
        found = Some((work.id.clone(), s.id.clone(), Kind::Image));
      } else if let Some(s) = work.shots.iter().find(|s| free(&s.video_job)) {
        found = Some((work.id.clone(), s.id.clone(), Kind::Video));
      }
      if found.is_some() {
        break;
      }
    }
    let Some((work_id, shot_id, kind)) = found else {
      // 跟挑活在同一把锁里，不会漏掉刚加进来的
      desk.busy.remove(key);
      return None;
    };
    let work = desk.works.iter_mut().find(|w| w.id == work_id)?;
    let slot = work.job(&shot_id, kind)?.as_mut()?;
    slot.state = JobState::Making;
    slot.by = Some(key.clone());
    let job = slot.clone();
    let mut files = Vec::new();
    let mut title = format!("一桌创作 · {}", work.name);
    let prompt = if kind == Kind::Split {
      files.extend(work.refs.iter().map(|r| (r.file.clone(), r.mime.clone())));
      work.split_prompt()
    } else {
      let at = work.shots.iter().position(|s| s.id == shot_id)?;
      let shot = &work.shots[at];
      title = format!("{title} · 镜头 {}", at + 1);
      files.extend(shot.images.iter().filter(|t| t.id == job.from).map(|t| (t.file.clone(), t.mime.clone())));
      let mut job = job.clone();
      if files.is_empty() {
        job.from.clear();
      }
      // 图里已经是照着参考图画的人，做视频只带那张图，免得它不知道该用哪张
      let refs = if kind == Kind::Video && !job.from.is_empty() { 0 } else { work.refs.len() };
      files.extend(work.refs.iter().take(refs).map(|r| (r.file.clone(), r.mime.clone())));
      work.make_prompt(shot, kind, &job, refs)
    };
    let files = files.into_iter().filter_map(|(f, m)| Some((self.file_path(&work_id, &f).ok()?, m))).collect();
    Some(Task { work: work_id, shot: shot_id, kind, job, title, prompt, files })
  }

  /// 只动还是同一件活的那一格；用户已经停掉、删掉的就算了
  fn with_job<T>(&self, task: &Task, edit: impl FnOnce(&mut Work, &str, Kind) -> T) -> Option<T> {
    let mut desk = self.desk();
    let work = desk.works.iter_mut().find(|w| w.id == task.work)?;
    if work.job(&task.shot, task.kind)?.as_ref()?.id != task.job.id {
      return None;
    }
    let out = edit(work, &task.shot, task.kind);
    let _ = self.save(&desk);
    Some(out)
  }

  /// 这个号被限制了：排着的活不再交给它，只有它能做的就停下来说明白
  fn skip(&self, key: &AccountKey) {
    let mut desk = self.desk();
    for work in desk.works.iter_mut().filter(|w| w.members.contains(key)) {
      let members = work.members.clone();
      for job in work.waiting() {
        if !job.tried.contains(key) {
          job.tried.push(key.clone());
        }
        // 等着它去取的，别人代不了
        let only_it = job.fetching && job.by.as_ref() == Some(key);
        if only_it || members.iter().all(|m| job.tried.contains(m)) {
          job.state = JobState::Failed;
          job.why = Why::Blocked;
        }
      }
    }
    let _ = self.save(&desk);
  }

  fn alive(&self, task: &Task) -> bool {
    let mut desk = self.desk();
    desk
      .works
      .iter_mut()
      .find(|w| w.id == task.work)
      .and_then(|w| w.job(&task.shot, task.kind)?.as_ref().map(|j| j.id == task.job.id))
      .unwrap_or(false)
  }

  /// 按用户说的改。返回要不要叫人来干活
  fn apply(&self, id: &str, action: StudioDo) -> Result<bool, String> {
    let mut desk = self.desk();
    if let StudioDo::New { idea, look, ratio, members, pictures, lines } = action {
      let (idea, lines): (String, Vec<String>) = (clip(&idea, MAX_IDEA), lines.iter().map(|l| clip(l, MAX_TEXT)).filter(|l| !l.is_empty()).collect());
      if idea.is_empty() && lines.is_empty() {
        return Err("先写一句想做什么".to_string());
      }
      if lines.len() > MAX_SHOTS {
        return Err("一个作品最多 60 个镜头".to_string());
      }
      if members.is_empty() {
        return Err("选一下谁来做".to_string());
      }
      if pictures.len() > MAX_REFS {
        return Err("人物参考图最多 3 张".to_string());
      }
      if desk.works.iter().any(|w| w.id == id) || self.file_path(id, "x").is_err() {
        return Err("这个作品已经有了".to_string());
      }
      let split = lines.is_empty();
      let first = idea.lines().next().unwrap_or("").trim().to_string();
      let work = Work {
        id: id.to_string(),
        name: clip(&first, 16),
        look: clip(&look, MAX_TEXT),
        ratio: ratio_or_default(&ratio),
        refs: self.keep_pictures(id, &pictures)?,
        members,
        shots: lines.into_iter().map(|text| Shot { id: new_id(), text, ..Default::default() }).collect(),
        split: split.then(|| Job { id: new_id(), ..Default::default() }),
        created_at_ms: now_ms(),
        idea,
      };
      desk.works.insert(0, work);
      self.save(&desk)?;
      return Ok(split);
    }
    let at = desk.works.iter().position(|w| w.id == id).ok_or_else(|| "这个作品已经删掉了".to_string())?;
    if matches!(action, StudioDo::Delete) {
      desk.works.remove(at);
      self.save(&desk)?;
      if let Ok(path) = self.file_path(id, "x") {
        if let Some(dir) = path.parent() {
          let _ = std::fs::remove_dir_all(dir);
        }
      }
      return Ok(false);
    }
    let work = &mut desk.works[at];
    let gone = || "这个镜头已经删掉了".to_string();
    let mut go = false;
    match action {
      StudioDo::New { .. } | StudioDo::Delete | StudioDo::Answer { .. } => {}
      StudioDo::Split => {
        if work.shots.is_empty() && work.split.as_ref().is_none_or(|j| j.state == JobState::Failed) {
          work.split = Some(Job { id: new_id(), ..Default::default() });
          go = true;
        }
      }
      StudioDo::Rename { name } => {
        let name = clip(&name, 40);
        if !name.is_empty() {
          work.name = name;
        }
      }
      StudioDo::Look { look } => work.look = clip(&look, MAX_TEXT),
      StudioDo::Members { members } => {
        if members.is_empty() {
          return Err("至少留一个号来做".to_string());
        }
        work.members = members;
        // 剩下的号都试过了的，让它们再试一次，不能一直排着
        let members = work.members.clone();
        for job in work.waiting().filter(|j| members.iter().all(|m| j.tried.contains(m))) {
          job.tried.clear();
        }
        // 做它的那个号不来了，没人能去取
        for job in work.waiting().filter(|j| j.fetching && j.by.as_ref().is_none_or(|by| !members.contains(by))) {
          job.state = JobState::Failed;
          job.why = Why::NotYet;
        }
        go = true;
      }
      StudioDo::AddRefs { pictures } => {
        if work.refs.len() + pictures.len() > MAX_REFS {
          return Err("人物参考图最多 3 张".to_string());
        }
        work.refs.extend(self.keep_pictures(id, &pictures)?);
      }
      StudioDo::RefFrom { shot, take } => {
        if work.refs.len() >= MAX_REFS {
          return Err("人物参考图最多 3 张，先去掉一张".to_string());
        }
        let shot = work.shots.iter().find(|s| s.id == shot).ok_or_else(gone)?;
        let found = shot.images.iter().find(|t| t.id == take).cloned().ok_or_else(|| "这张图已经没有了".to_string())?;
        // 各存一份，镜头删了参考图还在
        let bytes = std::fs::read(self.file_path(id, &found.file)?).map_err(|_| "这张图已经没有了".to_string())?;
        work.refs.push(self.keep(id, &bytes, &found.mime, "")?);
      }
      StudioDo::DropRef { take } => work.refs.retain(|r| r.id != take),
      StudioDo::AddShot => {
        if work.shots.len() >= MAX_SHOTS {
          return Err("一个作品最多 60 个镜头".to_string());
        }
        work.shots.push(Shot { id: new_id(), ..Default::default() });
      }
      StudioDo::DropShot { shot } => work.shots.retain(|s| s.id != shot),
      StudioDo::MoveShot { shot, up } => {
        let i = work.shots.iter().position(|s| s.id == shot).ok_or_else(gone)?;
        let to = if up { i.checked_sub(1) } else { Some(i + 1).filter(|n| *n < work.shots.len()) };
        if let Some(to) = to {
          work.shots.swap(i, to);
        }
      }
      StudioDo::Text { shot, text } => {
        work.shots.iter_mut().find(|s| s.id == shot).ok_or_else(gone)?.text = clip(&text, MAX_TEXT);
      }
      StudioDo::Make { shot, kind, note, from } => {
        let s = work.shots.iter().find(|s| s.id == shot).ok_or_else(gone)?;
        if s.text.trim().is_empty() {
          return Err("先写这个镜头要什么画面".to_string());
        }
        if !from.is_empty() && !s.images.iter().any(|t| t.id == from) {
          return Err("这张图已经没有了".to_string());
        }
        go = ask_for(work, &shot, kind, clip(&note, MAX_TEXT), from);
      }
      StudioDo::Fetch { shot, kind } => {
        let by = work.job(&shot, kind).ok_or_else(gone)?.as_ref().filter(|j| j.can_fetch()).and_then(|j| j.by.clone());
        if by.is_some_and(|by| !work.members.contains(&by)) {
          return Err("做它的那个号不在「谁来做」里了，先把它选回来".to_string());
        }
        go = fetch(work, &shot, kind);
      }
      StudioDo::MakeRest { kind } => {
        let todo: Vec<(String, String)> = work
          .shots
          .iter()
          .filter(|s| !s.text.trim().is_empty())
          .filter(|s| if kind == Kind::Video { s.videos.is_empty() && !s.image.is_empty() } else { s.images.is_empty() })
          .map(|s| (s.id.clone(), if kind == Kind::Video { s.image.clone() } else { String::new() }))
          .collect();
        for (shot, from) in todo {
          // 交出去过的先去取，不花额度
          go |= fetch(work, &shot, kind) || ask_for(work, &shot, kind, String::new(), from);
        }
      }
      StudioDo::Stop { shot, kind } => {
        match work.job(&shot, kind) {
          // 不等了，但下次还能去取
          Some(Some(j)) if j.fetching && j.state != JobState::Failed => {
            *j = Job { id: new_id(), state: JobState::Failed, why: Why::NotYet, fetching: false, in_line: false, again_at_ms: None, ..j.clone() };
          }
          Some(slot) => *slot = None,
          None => {}
        }
      }
      StudioDo::Pick { shot, kind, take } => {
        let s = work.shots.iter_mut().find(|s| s.id == shot).ok_or_else(gone)?;
        let (list, picked) = if kind == Kind::Video { (&s.videos, &mut s.video) } else { (&s.images, &mut s.image) };
        if list.iter().any(|t| t.id == take) {
          *picked = take;
        }
      }
    }
    self.save(&desk)?;
    Ok(go)
  }
}

impl Job {
  /// 交出去过又没等到的，那边可能已经做好了
  fn can_fetch(&self) -> bool {
    self.state == JobState::Failed && self.sent.is_some() && self.by.is_some()
  }
}

/// 排上一件。正在做的不重复排
fn ask_for(work: &mut Work, shot: &str, kind: Kind, note: String, from: String) -> bool {
  let Some(slot) = work.job(shot, kind) else { return false };
  if slot.as_ref().is_some_and(|j| j.state != JobState::Failed) {
    return false;
  }
  *slot = Some(Job { id: new_id(), note, from, ..Default::default() });
  true
}

/// 不重新做，叫原来那个号去取
fn fetch(work: &mut Work, shot: &str, kind: Kind) -> bool {
  let Some(Some(job)) = work.job(shot, kind) else { return false };
  if !job.can_fetch() {
    return false;
  }
  *job = Job {
    id: new_id(),
    note: std::mem::take(&mut job.note),
    from: std::mem::take(&mut job.from),
    by: job.by.take(),
    by_name: std::mem::take(&mut job.by_name),
    sent: job.sent.take(),
    fetching: true,
    ..Default::default()
  };
  true
}

impl SessionManager {
  pub fn studio_works(&self) -> StudioView {
    let mut desk = self.studio.desk();
    desk.rev += 1;
    StudioView { rev: desk.rev, works: desk.works.clone() }
  }

  fn tell_studio(&self, app: &AppHandle) {
    let _ = app.emit_to("manager", "studio", self.studio_works());
  }

  pub async fn studio_do(self: &Arc<Self>, app: &AppHandle, id: String, action: StudioDo) -> Result<StudioView, String> {
    if let StudioDo::Answer { shot, kind, decision } = &action {
      self.studio_answer(app, &id, shot, *kind, decision)?;
      return Ok(self.studio_works());
    }
    if self.studio.apply(&id, action)? {
      self.studio_call(app);
    }
    self.tell_studio(app);
    Ok(self.studio_works())
  }

  pub fn studio_file(&self, id: &str, file: &str) -> Result<Vec<u8>, String> {
    std::fs::read(self.studio.file_path(id, file)?).map_err(|_| "这个文件已经没有了".to_string())
  }

  /// 挑中的图和视频按镜头编号存出去。`shot` 空着就是整个作品
  pub fn studio_export(&self, id: &str, shot: Option<&str>, kind: Option<Kind>, dir: &str) -> Result<String, String> {
    let work = self.studio.desk().works.iter().find(|w| w.id == id).cloned().ok_or_else(|| "这个作品已经删掉了".to_string())?;
    let base = PathBuf::from(dir);
    if !base.is_absolute() || !base.is_dir() {
      return Err("这个文件夹打不开，换一个".to_string());
    }
    let name: String = work.name.chars().map(|c| if c.is_control() || "\\/:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let name = name.trim().trim_end_matches('.').to_string();
    let name = if name.is_empty() { "一桌作品".to_string() } else { name };
    let folder = if shot.is_some() { base } else { base.join(&name) };
    let mut count = 0;
    for (i, s) in work.shots.iter().enumerate().filter(|(_, s)| shot.is_none_or(|id| id == s.id)) {
      let picks = [
        (Kind::Image, s.images.iter().find(|t| t.id == s.image)),
        (Kind::Video, s.videos.iter().find(|t| t.id == s.video)),
      ];
      for (_, take) in picks.into_iter().filter(|(k, _)| kind.is_none_or(|want| want == *k)) {
        let Some(take) = take else { continue };
        let ext = take.file.rsplit('.').next().unwrap_or("bin");
        let stem = if shot.is_some() { format!("{name}-镜头{:02}", i + 1) } else { format!("镜头{:02}", i + 1) };
        std::fs::create_dir_all(&folder).map_err(|e| format!("没存下来：{e}"))?;
        let mut to = folder.join(format!("{stem}.{ext}"));
        let mut n = 2;
        while to.exists() {
          to = folder.join(format!("{stem}-{n}.{ext}"));
          n += 1;
        }
        std::fs::copy(self.studio.file_path(id, &take.file)?, &to).map_err(|e| format!("没存下来：{e}"))?;
        count += 1;
      }
    }
    if count == 0 {
      return Err("还没有做好的图和视频".to_string());
    }
    Ok(folder.to_string_lossy().into_owned())
  }

  /// 叫空着的号来干活
  fn studio_call(self: &Arc<Self>, app: &AppHandle) {
    let ready: Vec<AccountKey> = {
      let mut desk = self.studio.desk();
      let mut all: Vec<AccountKey> = Vec::new();
      for key in desk.works.iter().flat_map(|w| w.members.iter()) {
        if !all.contains(key) {
          all.push(key.clone());
        }
      }
      all.retain(|key| desk.busy.insert(key.clone()));
      all
    };
    for key in ready {
      let (mgr, app) = (Arc::clone(self), app.clone());
      tauri::async_runtime::spawn(async move {
        while let Some(task) = mgr.studio.take_task(&key) {
          mgr.studio_one(&app, &key, task).await;
        }
      });
    }
  }

  async fn studio_one(self: &Arc<Self>, app: &AppHandle, key: &AccountKey, task: Task) {
    let name = Self::resolve_member_alias_locked(&*self.inner.lock().await, key).unwrap_or_default();
    self.studio.with_job(&task, |w, shot, kind| {
      if let Some(Some(j)) = w.job(shot, kind).filter(|_| !name.is_empty()) {
        j.by_name = name.clone();
      }
    });
    self.tell_studio(app);
    // 用户点了停、删了镜头，就不再等
    let sign = Sign::default();
    let ended = tokio::select! {
      ended = self.studio_make(app, key, &task, &sign) => ended,
      _ = self.studio_watch(app, key, &task, &sign) => return,
    };
    self.studio_settle(app, key, &task, &name, ended).await;
  }

  /// 看着这一件：在排队、等着再试就写到格子上；用户点了停就回来
  async fn studio_watch(self: &Arc<Self>, app: &AppHandle, key: &AccountKey, task: &Task, sign: &Sign) {
    let proxy = {
      let locked = self.inner.lock().await;
      Self::find_group_member_account_locked(&locked, key).and_then(|a| Self::resolve_account_effective_proxy(&locked.store, a).ok()).flatten()
    };
    let mut shown = None;
    while self.studio.alive(task) {
      tokio::time::sleep(std::time::Duration::from_millis(500)).await;
      let now = sign.read(proxy.as_ref());
      let same = match (shown, now) {
        (Some(Some(a)), Some(Some(b))) => u64::abs_diff(a, b) < 3_000,
        (a, b) => a == b,
      };
      if !same {
        shown = now;
        self.studio.with_job(task, |w, shot, kind| {
          if let Some(Some(j)) = w.job(shot, kind) {
            j.in_line = now.is_some();
            j.again_at_ms = now.flatten();
          }
        });
        self.tell_studio(app);
      }
    }
  }

  /// 把结果记到那一格上
  async fn studio_settle(self: &Arc<Self>, app: &AppHandle, key: &AccountKey, task: &Task, name: &str, ended: Ended) {
    if task.kind == Kind::Video && matches!(ended, Ended::Made(_)) {
      self.note_video_out(app, key, false).await;
    }
    let mut call = false;
    let blocked = matches!(ended, Ended::Failed(Why::Blocked, _));
    self.studio.with_job(task, |work, shot, kind| {
      let id = work.id.clone();
      let members = work.members.clone();
      if let Some(Some(j)) = work.job(shot, kind) {
        j.in_line = false;
        j.again_at_ms = None;
      }
      let fail = |slot: &mut Option<Job>, why: Why, said: String| {
        if let Some(j) = slot {
          j.state = JobState::Failed;
          j.why = why;
          j.said = clip(&said, 200);
          j.approval = None;
        }
      };
      match ended {
        Ended::Text(text) => {
          let (title, look, shots) = read_split(&text);
          if shots.is_empty() {
            fail(&mut work.split, Why::Said, text);
            return;
          }
          if !title.is_empty() {
            work.name = title;
          }
          if work.look.trim().is_empty() {
            work.look = look;
          }
          work.shots = shots.into_iter().map(|text| Shot { id: new_id(), text, ..Default::default() }).collect();
          work.split = None;
        }
        Ended::Made(files) => {
          let kept: Result<Vec<Take>, String> = files.iter().map(|(bytes, mime)| self.studio.keep(&id, bytes, mime, name)).collect();
          let Some(s) = work.shots.iter_mut().find(|s| s.id == shot) else { return };
          let (slot, list, picked) = if kind == Kind::Video {
            (&mut s.video_job, &mut s.videos, &mut s.video)
          } else {
            (&mut s.image_job, &mut s.images, &mut s.image)
          };
          match kept {
            Ok(mut takes) => {
              for t in &mut takes {
                t.from.clone_from(&task.job.from);
              }
              // 新做的那个直接选上，不满意再换回去
              if let Some(first) = takes.first() {
                *picked = first.id.clone();
              }
              list.extend(takes);
              *slot = None;
            }
            Err(e) => fail(slot, Why::Said, e),
          }
        }
        Ended::Next(why) => {
          let Some(slot) = work.job(shot, kind) else { return };
          // 去取的只能由原来那个号去，不换人，更不重新做
          if slot.as_ref().is_some_and(|j| j.fetching) {
            fail(slot, why, String::new());
          } else if let Some(j) = slot {
            j.tried.push(key.clone());
            j.sent = None;
            j.by = None;
            j.by_name.clear();
            j.state = JobState::Waiting;
            // 所有号都试过了，说最后一个原因
            if members.iter().all(|m| j.tried.contains(m)) {
              fail(slot, why, String::new());
            } else {
              call = true;
            }
          }
        }
        Ended::Failed(why, said) => {
          if let Some(slot) = work.job(shot, kind) {
            fail(slot, why, said);
          }
        }
        Ended::Asks(sent, approval) => {
          if let Some(Some(j)) = work.job(shot, kind) {
            ASKING.lock().unwrap_or_else(|e| e.into_inner()).insert(sent.session.clone());
            j.state = JobState::Approval;
            j.sent = Some(sent);
            j.approval = Some(*approval);
          }
        }
      }
    });
    if blocked {
      self.studio.skip(key);
    }
    self.tell_studio(app);
    if call {
      self.studio_call(app);
    }
  }

  async fn studio_make(self: &Arc<Self>, app: &AppHandle, key: &AccountKey, task: &Task, sign: &Sign) -> Ended {
    let video = task.kind == Kind::Video;
    let (proxy, auto, agent) = {
      let locked = self.inner.lock().await;
      let auto = locked.store.settings.auto_approve;
      if key.provider_id.is_external() {
        let Some(agent) = locked.store.external_agents.iter().find(|e| e.account_key() == *key).cloned() else { return Ended::Next(Why::Nobody) };
        (None, auto, Some(agent))
      } else {
        let Some(acc) = Self::find_group_member_account_locked(&locked, key) else { return Ended::Next(Why::Nobody) };
        if acc.auth_state != AuthState::Authenticated {
          return Ended::Next(Why::Login);
        }
        if video && Self::video_out_locked(&locked, key) {
          return Ended::Next(Why::VideoQuota);
        }
        let Ok(proxy) = Self::resolve_account_effective_proxy(&locked.store, acc) else { return Ended::Failed(Why::Offline, String::new()) };
        (proxy, auto, None)
      }
    };
    if let Some(agent) = agent {
      return self.studio_ask_api(app, key, task, &agent, sign).await;
    }
    let Ok(cookie) = self.read_protocol_cookie_header_for_key(app, key).await else { return Ended::Next(Why::Login) };
    let (secs, gap) = match task.kind {
      Kind::Video => (VIDEO_SECS, GAP_VIDEO),
      Kind::Image => (IMAGE_SECS, GAP_IMAGE),
      Kind::Split => (TEXT_SECS, GAP_TEXT),
    };
    let line = Line::new(self.studio.doors.of(proxy.as_ref()), proxy.as_ref(), sign, std::time::Duration::from_secs(gap));
    if let Some(sent) = task.job.sent.clone().filter(|_| task.job.fetching) {
      let look = |_| crate::protocol_muse::sync_studio_muse_request_result(proxy.as_ref(), &cookie, &sent.session, &sent.node, false, MAX_MEDIA);
      let Ok(found) = line.hand_in(not_there_yet, look).await else { return Ended::Failed(Why::Throttled, String::new()) };
      let started = tokio::time::Instant::now();
      let ended = match found {
        MuseStudioOutcome::NeedsVerify { reason, .. } if classify(&reason) == Some(FailKind::Offline) => Ended::Failed(Why::Offline, String::new()),
        // 那边连这句话都没有，等也没用
        MuseStudioOutcome::NeedsVerify { reason, .. } if !reason.starts_with(STILL_THERE) => Ended::Failed(Why::NotYet, String::new()),
        found => self.studio_read(app, key, task, proxy.as_ref(), &cookie, found, started, FETCH_SECS).await,
      };
      return match ended {
        Ended::Failed(Why::Late, said) => Ended::Failed(Why::NotYet, said),
        ended => ended,
      };
    }
    let mut attachments = Vec::new();
    for (i, (path, mime)) in task.files.iter().enumerate() {
      let Ok(bytes) = std::fs::read(path) else { return Ended::Failed(Why::Said, "用到的图已经没有了".to_string()) };
      attachments.push(DirectUploadAttachment {
        name: format!("picture{}.{}", i + 1, ext_of(mime).unwrap_or("png")),
        mime_type: mime.clone(),
        size: bytes.len(),
        data_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        local_path: Some(path.to_string_lossy().into_owned()),
        extracted_text: None,
      });
    }
    // 从真的交出去那一刻开始算时间，排队等的不算
    let started = Mutex::new(tokio::time::Instant::now());
    let send = |turn| {
      let params = MuseStudioSendParams {
        account_uuid: key.uuid.clone(),
        proxy_url: proxy.clone(),
        cookie_header: cookie.clone(),
        session_id: None,
        session_title: task.title.clone(),
        request_node_id: Uuid::new_v4().hyphenated().to_string(),
        prompt: task.prompt.clone(),
        attachments: attachments.clone(),
        hard_timeout_secs: secs,
        allow_thumbnail_fallback: false,
        max_media_bytes: MAX_MEDIA,
        auto_approve: auto,
        expected_media_kind: match task.kind {
          Kind::Video => Some("video".to_string()),
          Kind::Image => Some("image".to_string()),
          Kind::Split => None,
        },
      };
      let started = &started;
      async move {
        let note = |sent: Option<Sent>| {
          self.studio.with_job(task, |w, shot, kind| {
            if let Some(Some(j)) = w.job(shot, kind) {
              j.sent = sent;
              j.in_line = false;
              j.again_at_ms = None;
            }
          })
        };
        // 上一次的没有收下，不算交过
        note(None);
        if self.check_quota_out(app, key).await {
          return None;
        }
        let outcome = crate::protocol_muse::send_studio_muse_request(params, None, |session, node| async move {
          // 先记下交到哪了再发，软件关了也能去要
          note(Some(Sent { session, node })).ok_or_else(|| "已经停掉了".to_string())?;
          *started.lock().unwrap_or_else(|e| e.into_inner()) = tokio::time::Instant::now();
          let_next(&turn);
          Ok(())
        })
        .await;
        Some(outcome)
      }
    };
    match line.hand_in(|o| o.as_ref().and_then(not_taken), send).await {
      Err(StillBusy) => {
        self.studio.with_job(task, |w, shot, kind| {
          if let Some(Some(j)) = w.job(shot, kind) {
            j.sent = None;
          }
        });
        Ended::Failed(Why::Throttled, String::new())
      }
      Ok(None) => Ended::Next(Why::Quota),
      Ok(Some(outcome)) => {
        let started = *started.lock().unwrap_or_else(|e| e.into_inner());
        // 做视频常要十几分钟。话已经送到了，多等等不多花额度
        self.studio_read(app, key, task, proxy.as_ref(), &cookie, outcome, started, secs * 2).await
      }
    }
  }

  /// Muse 说的话是什么意思
  #[allow(clippy::too_many_arguments)]
  async fn studio_read(
    self: &Arc<Self>,
    app: &AppHandle,
    key: &AccountKey,
    task: &Task,
    proxy: Option<&Url>,
    cookie: &str,
    outcome: MuseStudioOutcome,
    started: tokio::time::Instant,
    secs: u64,
  ) -> Ended {
    match outcome {
      MuseStudioOutcome::NeedsAuth(_) => Ended::Next(Why::Login),
      MuseStudioOutcome::NeedsApproval { session_id, request_node_id, approval } => {
        Ended::Asks(Sent { session: session_id, node: request_node_id }, Box::new(approval))
      }
      MuseStudioOutcome::FailedBeforeSubmit(e) => self.studio_error(app, key, &e).await,
      MuseStudioOutcome::NeedsVerify { session_id, request_node_id, reason } => {
        if matches!(classify(&reason), Some(FailKind::Quota | FailKind::VideoQuota | FailKind::Blocked)) {
          return self.studio_error(app, key, &reason).await;
        }
        let sent = Sent { session: session_id, node: request_node_id };
        self.studio_collect(app, key, task, proxy, cookie, sent, started, secs).await
      }
      MuseStudioOutcome::Completed { session_id, request_node_id, text, media } => {
        if task.kind == Kind::Split {
          return if reply_says_quota_out(&text) && self.studio_quota_out(app, key).await {
            Ended::Next(Why::Quota)
          } else if text.trim().is_empty() {
            Ended::Failed(Why::Late, String::new())
          } else {
            Ended::Text(text)
          };
        }
        let made = pick_media(task.kind, &media);
        if !made.is_empty() {
          return Ended::Made(made);
        }
        if let Some(end) = self.studio_said_out(app, key, task.kind, &text).await {
          return end;
        }
        if gave_up(&text) {
          return Ended::Failed(Why::Said, text);
        }
        // 交出去了，它也没说做不了：不管回的是哪句话，都接着去看成品出来没有
        let sent = Sent { session: session_id, node: request_node_id };
        self.studio_collect(app, key, task, proxy, cookie, sent, started, secs).await
      }
    }
  }

  /// 隔一会儿去原来的对话里看一眼，等成品出来。看不耗额度
  #[allow(clippy::too_many_arguments)]
  async fn studio_collect(
    self: &Arc<Self>,
    app: &AppHandle,
    key: &AccountKey,
    task: &Task,
    proxy: Option<&Url>,
    cookie: &str,
    sent: Sent,
    started: tokio::time::Instant,
    secs: u64,
  ) -> Ended {
    let (mut broken, mut looks) = (0, 0);
    loop {
      if started.elapsed().as_secs() > secs {
        return Ended::Failed(if broken > 2 { Why::Offline } else { Why::Late }, String::new());
      }
      // 每看一次都要重新连，几个号一起等的时候看得太勤也会被说太频繁
      looks += 1;
      tokio::time::sleep(std::time::Duration::from_secs(if looks <= 3 { 20 } else { 45 })).await;
      match crate::protocol_muse::sync_studio_muse_request_result(proxy, cookie, &sent.session, &sent.node, false, MAX_MEDIA).await {
        MuseStudioOutcome::NeedsAuth(_) => return Ended::Failed(Why::Login, String::new()),
        MuseStudioOutcome::NeedsApproval { session_id, request_node_id, approval } => {
          return Ended::Asks(Sent { session: session_id, node: request_node_id }, Box::new(approval));
        }
        MuseStudioOutcome::Completed { text, media, .. } => {
          broken = 0;
          if task.kind == Kind::Split && !text.trim().is_empty() {
            return Ended::Text(text);
          }
          let made = pick_media(task.kind, &media);
          if !made.is_empty() {
            return Ended::Made(made);
          }
          if let Some(end) = self.studio_said_out(app, key, task.kind, &text).await {
            return end;
          }
          if gave_up(&text) {
            return Ended::Failed(Why::Said, text);
          }
        }
        MuseStudioOutcome::NeedsVerify { reason, .. } => {
          broken = if reason.starts_with(STILL_THERE) || is_busy(&reason) { 0 } else { broken + 1 };
        }
        MuseStudioOutcome::FailedBeforeSubmit(_) => broken += 1,
      }
    }
  }

  async fn studio_quota_out(self: &Arc<Self>, app: &AppHandle, key: &AccountKey) -> bool {
    if self.check_quota_out(app, key).await {
      return true;
    }
    // 查得到用量的以用量为准，查不到就信它说的
    let known = {
      let locked = self.inner.lock().await;
      Self::find_group_member_account_locked(&locked, key).is_some_and(|a| a.quota_percent.is_some() || a.quota_detail.is_some())
    };
    if !known {
      self.mark_quota_out(key).await;
    }
    !known
  }

  /// 没给成品，回了一句「额度用完」「视频到上限」
  async fn studio_said_out(self: &Arc<Self>, app: &AppHandle, key: &AccountKey, kind: Kind, text: &str) -> Option<Ended> {
    if kind == Kind::Video && says_video_limit(text) {
      self.note_video_out(app, key, true).await;
      return Some(Ended::Next(Why::VideoQuota));
    }
    (reply_says_quota_out(text) && self.studio_quota_out(app, key).await).then_some(Ended::Next(Why::Quota))
  }

  async fn studio_error(self: &Arc<Self>, app: &AppHandle, key: &AccountKey, error: &str) -> Ended {
    match classify(error) {
      Some(FailKind::Quota) => {
        self.mark_quota_out(key).await;
        Ended::Next(Why::Quota)
      }
      Some(FailKind::VideoQuota) => {
        self.note_video_out(app, key, true).await;
        Ended::Next(Why::VideoQuota)
      }
      Some(FailKind::Login) => Ended::Next(Why::Login),
      // 被限制的不换号绕过去
      Some(FailKind::Blocked) => Ended::Failed(Why::Blocked, String::new()),
      Some(FailKind::Throttled) => Ended::Failed(Why::Throttled, String::new()),
      Some(FailKind::Offline) => Ended::Failed(Why::Offline, String::new()),
      None => Ended::Failed(Why::Said, error.to_string()),
    }
  }

  /// 自己接的 API 成员：回答里带着图或视频就行
  async fn studio_ask_api(self: &Arc<Self>, app: &AppHandle, key: &AccountKey, task: &Task, agent: &ExternalAgentRecord, sign: &Sign) -> Ended {
    if self.check_quota_out(app, key).await {
      return Ended::Next(Why::Quota);
    }
    let mut files = Vec::new();
    for (path, mime) in &task.files {
      let Ok(bytes) = std::fs::read(path) else { return Ended::Failed(Why::Said, "用到的图已经没有了".to_string()) };
      files.push(DirectUploadAttachment {
        name: format!("picture.{}", ext_of(mime).unwrap_or("png")),
        mime_type: mime.clone(),
        size: bytes.len(),
        data_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        local_path: None,
        extracted_text: None,
      });
    }
    let (mut times, since) = (0, tokio::time::Instant::now());
    let answer = loop {
      match crate::group_transport::execute_openai_api_turn_with_attachments(agent, "", &task.prompt, &files, |_| {}).await {
        // 当场被退回来的，没有收下：等一等还是交给它
        Err(e) if is_busy(&e) => match api_wait(times, since) {
          Some(wait) => sign.sleep(wait).await,
          None => break Err(e),
        },
        answer => break answer,
      }
      times += 1;
    };
    match answer {
      Err(e) => self.studio_error(app, key, &e).await,
      Ok(text) if task.kind == Kind::Split => Ended::Text(text),
      Ok(text) => {
        let want = if task.kind == Kind::Video { "video/" } else { "image/" };
        let made: Vec<_> = text
          .split("](")
          .skip(1)
          .filter_map(|s| Self::decode_data_url_bytes(s.split(')').next()?))
          .filter(|(mime, _)| mime.starts_with(want))
          .map(|(mime, bytes)| (bytes, mime))
          .collect();
        if !made.is_empty() {
          return Ended::Made(made);
        }
        match self.studio_said_out(app, key, task.kind, &text).await {
          Some(end) => end,
          None => Ended::Failed(Why::Said, text),
        }
      }
    }
  }

  /// 用户点了允许或不允许
  fn studio_answer(self: &Arc<Self>, app: &AppHandle, id: &str, shot: &str, kind: Kind, decision: &str) -> Result<(), String> {
    let (task, key, sent, approval) = {
      let mut desk = self.studio.desk();
      let work = desk.works.iter_mut().find(|w| w.id == id).ok_or_else(|| "这个作品已经删掉了".to_string())?;
      let done = || "这一步已经处理过了".to_string();
      let job = work.job(shot, kind).and_then(|j| j.as_mut()).filter(|j| j.state == JobState::Approval).ok_or_else(done)?;
      let (key, sent, approval) = (job.by.clone().ok_or_else(done)?, job.sent.clone().ok_or_else(done)?, job.approval.take().ok_or_else(done)?);
      if !approval.options.iter().any(|o| o.decision == decision) {
        job.approval = Some(approval);
        return Err("没有这个选项".to_string());
      }
      job.state = JobState::Making;
      let task = Task { work: id.to_string(), shot: shot.to_string(), kind, job: job.clone(), title: String::new(), prompt: String::new(), files: Vec::new() };
      self.studio.save(&desk)?;
      (task, key, sent, approval)
    };
    ASKING.lock().unwrap_or_else(|e| e.into_inner()).remove(&sent.session);
    self.tell_studio(app);
    let (mgr, app, decision) = (Arc::clone(self), app.clone(), decision.to_string());
    tauri::async_runtime::spawn(async move {
      let name = task.job.by_name.clone();
      let work = async {
        let proxy = {
          let locked = mgr.inner.lock().await;
          let Some(Ok(proxy)) = Self::find_group_member_account_locked(&locked, &key).map(|a| Self::resolve_account_effective_proxy(&locked.store, a)) else {
            return Ended::Failed(Why::Nobody, String::new());
          };
          proxy
        };
        let Ok(cookie) = mgr.read_protocol_cookie_header_for_key(&app, &key).await else { return Ended::Failed(Why::Login, String::new()) };
        let secs = if kind == Kind::Video { VIDEO_SECS } else { IMAGE_SECS };
        let outcome = crate::protocol_muse::resolve_studio_muse_approval_and_resume(
          proxy.as_ref(),
          &cookie,
          &sent.session,
          &sent.node,
          &approval.approval_id,
          &decision,
          approval.message_revision,
          approval.allow_always_scope.as_deref(),
          secs,
          false,
          MAX_MEDIA,
          match kind {
            Kind::Video => Some("video"),
            Kind::Image => Some("image"),
            Kind::Split => None,
          },
          None,
        )
        .await;
        mgr.studio_read(&app, &key, &task, proxy.as_ref(), &cookie, outcome, tokio::time::Instant::now(), secs).await
      };
      let ended = tokio::select! {
        ended = work => ended,
        _ = async { while mgr.studio.alive(&task) { tokio::time::sleep(std::time::Duration::from_millis(500)).await; } } => return,
      };
      mgr.studio_settle(&app, &key, &task, &name, ended).await;
    });
    Ok(())
  }
}

/// 没交出去是因为什么。只认肯定没收下的：交出去以后才断的，去原来的对话里找，不重新交
fn not_taken(outcome: &MuseStudioOutcome) -> Option<FailKind> {
  match outcome {
    MuseStudioOutcome::FailedBeforeSubmit(e) => classify(e),
    MuseStudioOutcome::NeedsVerify { reason, .. } if reason.starts_with("Muse chat.stream 返回 HTTP 429") => Some(FailKind::Throttled),
    _ => None,
  }
}

/// 它明说做不了，或者反过来问你。别的话都不算，先等成品
fn gave_up(text: &str) -> bool {
  use crate::protocol_muse::{muse_text_asks_user_choice, muse_text_looks_like_refusal_or_error, muse_text_promises_async_media};
  (muse_text_looks_like_refusal_or_error(text) || muse_text_asks_user_choice(text)) && !muse_text_promises_async_media(text)
}

/// 去取上次那份的时候，没连上
fn not_there_yet(outcome: &MuseStudioOutcome) -> Option<FailKind> {
  match outcome {
    MuseStudioOutcome::NeedsVerify { reason, .. } => classify(reason),
    _ => None,
  }
}

fn pick_media(kind: Kind, media: &[MuseStudioMediaItem]) -> Vec<(Vec<u8>, String)> {
  let want = if kind == Kind::Video { "video" } else { "image" };
  media
    .iter()
    .filter(|m| m.kind.eq_ignore_ascii_case(want))
    .filter_map(|m| {
      let bytes = m.bytes.clone().filter(|b| !b.is_empty())?;
      let mime = m.mime_type.clone().unwrap_or_else(|| if kind == Kind::Video { "video/mp4" } else { "image/png" }.to_string());
      Some((bytes, mime))
    })
    .collect()
}

#[cfg(test)]
mod tests {
  use super::*;

  fn key(id: &str) -> AccountKey {
    AccountKey { provider_id: ProviderId::muse(), uuid: id.to_string() }
  }

  fn desk() -> (Studio, PathBuf) {
    let dir = std::env::temp_dir().join(format!("yizhuo-studio-{}", new_id()));
    (Studio::new(&dir), dir)
  }

  const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  fn picture() -> Picture {
    Picture { mime_type: "image/png".into(), data_base64: PNG.into() }
  }

  fn new_work(s: &Studio, lines: &[&str]) {
    let go = s
      .apply("w1", StudioDo::New {
        idea: "保洁阿姨\n其实是老板".into(),
        look: String::new(),
        ratio: "9:16".into(),
        members: vec![key("a"), key("b")],
        pictures: vec![picture()],
        lines: lines.iter().map(|l| l.to_string()).collect(),
      })
      .unwrap();
    assert_eq!(go, lines.is_empty());
  }

  #[test]
  fn reads_the_shots_out_of_a_chatty_answer() {
    let (name, look, shots) = read_split("好的！\n\n**片名：**《保洁阿姨》\n人物和画风：阿姨 50 岁，短发\n暖色\n\n**镜头 1：** 走廊拖地\n特写水桶\n- 镜头2（夜）：办公室\n镜头感很重要：别忘了\n### 镜头三：天台\n");
    assert_eq!((name.as_str(), look.as_str()), ("保洁阿姨", "阿姨 50 岁，短发\n暖色"));
    assert_eq!(shots, ["走廊拖地\n特写水桶", "办公室\n镜头感很重要：别忘了", "天台"]);
    assert!(read_split("我没法拆").2.is_empty());
  }

  #[test]
  fn every_shot_carries_the_reference_picture_and_video_starts_from_the_chosen_one() {
    let (s, dir) = desk();
    new_work(&s, &["走廊", "电梯"]);
    assert!(s.apply("w1", StudioDo::MakeRest { kind: Kind::Image }).unwrap());
    let one = s.take_task(&key("a")).unwrap();
    let two = s.take_task(&key("b")).unwrap();
    assert!(s.take_task(&key("a")).is_none(), "一件活不给两个号");
    assert_eq!((one.files.len(), two.files.len()), (1, 1));
    assert!(one.prompt.contains("人物参考图") && one.prompt.contains("9:16") && one.prompt.contains("走廊") && two.prompt.contains("电梯"));
    let bytes = base64::engine::general_purpose::STANDARD.decode(PNG).unwrap();
    s.with_job(&one, |w, _, _| {
      let take = s.keep("w1", &bytes, "image/png", "一号").unwrap();
      w.shots[0].image = take.id.clone();
      w.shots[0].images.push(take);
      w.shots[0].image_job = None;
    })
    .unwrap();
    assert!(s.apply("w1", StudioDo::MakeRest { kind: Kind::Video }).unwrap());
    let film = s.take_task(&key("a")).unwrap();
    assert_eq!(film.kind, Kind::Video);
    assert_eq!(film.files.len(), 1, "只带挑中的那张图");
    assert!(film.prompt.contains("用附件里的图做开头"));
    // 停掉以后，做完也不往里放
    let shot = film.shot.clone();
    s.apply("w1", StudioDo::Stop { shot: shot.clone(), kind: Kind::Video }).unwrap();
    assert!(!s.alive(&film) && s.with_job(&film, |_, _, _| ()).is_none());
    // 退路：不带图，只用文字
    s.apply("w1", StudioDo::Make { shot, kind: Kind::Video, note: String::new(), from: String::new() }).unwrap();
    let text_only = s.take_task(&key("a")).unwrap();
    assert!(!text_only.prompt.contains("做开头") && text_only.files.len() == 1 && text_only.prompt.contains("人物参考图"));
    let _ = std::fs::remove_dir_all(dir);
  }

  #[test]
  fn closing_the_app_never_spends_quota_by_itself_and_asks_for_the_old_one_first() {
    let (s, dir) = desk();
    new_work(&s, &["走廊", "电梯"]);
    s.apply("w1", StudioDo::MakeRest { kind: Kind::Image }).unwrap();
    let one = s.take_task(&key("a")).unwrap();
    s.with_job(&one, |w, shot, kind| w.job(shot, kind).unwrap().as_mut().unwrap().sent = Some(Sent { session: "s".into(), node: "n".into() })).unwrap();
    drop(s);
    let s = Studio::new(&dir);
    let work = s.desk().works[0].clone();
    assert!(work.shots.iter().all(|x| x.image_job.as_ref().is_some_and(|j| j.state == JobState::Failed && j.why == Why::Closed)));
    assert!(s.take_task(&key("a")).is_none(), "重开以后不自己接着花额度");
    let get = |shot: &Shot| StudioDo::Fetch { shot: shot.id.clone(), kind: Kind::Image };
    assert!(!s.apply("w1", get(&work.shots[1])).unwrap(), "没交出去过的没有东西可取");
    assert!(s.apply("w1", get(&work.shots[0])).unwrap());
    assert!(s.take_task(&key("b")).is_none(), "上次是 a 做的，由 a 去要");
    let task = s.take_task(&key("a")).unwrap();
    assert!(task.job.sent.is_some() && task.job.fetching);
    // 不等了，下次还能去取
    s.apply("w1", StudioDo::Stop { shot: work.shots[0].id.clone(), kind: Kind::Image }).unwrap();
    assert!(!s.alive(&task) && s.desk().works[0].shots[0].image_job.as_ref().unwrap().can_fetch());
    // 一起补的时候，交出去过的去取，没交过的才做
    s.apply("w1", StudioDo::MakeRest { kind: Kind::Image }).unwrap();
    let jobs: Vec<bool> = s.desk().works[0].shots.iter().map(|x| x.image_job.as_ref().unwrap().fetching).collect();
    assert_eq!(jobs, [true, false]);
    // 用户说重做，就是重做
    s.apply("w1", StudioDo::Stop { shot: work.shots[0].id.clone(), kind: Kind::Image }).unwrap();
    s.apply("w1", StudioDo::Make { shot: work.shots[0].id.clone(), kind: Kind::Image, note: String::new(), from: String::new() }).unwrap();
    assert!(s.take_task(&key("b")).unwrap().job.sent.is_none());
    let _ = std::fs::remove_dir_all(dir);
  }

  /// 0.1.18 里，它说完「直接拿你这张图动起来做」就被当成没做成
  #[test]
  fn an_opening_line_is_not_a_refusal_and_the_old_one_can_still_be_fetched() {
    for text in ["直接拿你这张图动起来做 9:16，不问了。", "收到，照着这张画。", "好，马上来", "On it.", "", "要不要加字幕？我先直接生成一版。"] {
      assert!(!gave_up(text), "{text}");
    }
    for text in ["这张图我没法做，抱歉。", "Sorry, I can't make this video.", "你想要哪种画风？"] {
      assert!(gave_up(text), "{text}");
    }
    // 旧存档：why 是 said，sent 还在，没有后来加的那几格
    let old = r#"[{"id":"w1","members":[{"providerId":"muse","uuid":"a"}],"shots":[{"id":"s1","text":"走廊","videoJob":{"id":"j","state":"failed","why":"said","said":"直接拿你这张图动起来做 9:16，不问了。","by":{"providerId":"muse","uuid":"a"},"byName":"Nova","sent":{"session":"s","node":"n"}}}]}]"#;
    let dir = std::env::temp_dir().join(format!("yizhuo-studio-{}", new_id()));
    std::fs::create_dir_all(dir.join("studio")).unwrap();
    std::fs::write(dir.join("studio/works.json"), old).unwrap();
    let s = Studio::new(&dir);
    assert!(s.apply("w1", StudioDo::Fetch { shot: "s1".into(), kind: Kind::Video }).unwrap());
    let task = s.take_task(&key("a")).unwrap();
    assert_eq!(task.job.sent, Some(Sent { session: "s".into(), node: "n".into() }));
    let _ = std::fs::remove_dir_all(dir);
  }

  /// 做它的那个号被限制了：等着它去取的停下来说明白，不会一直写着排队，也不会换别的号重做
  #[test]
  fn a_restricted_account_does_not_leave_its_fetches_waiting() {
    let old = r#"[{"id":"w1","members":[{"providerId":"muse","uuid":"a"},{"providerId":"muse","uuid":"b"}],"shots":[{"id":"s1","text":"走廊","videoJob":{"id":"j","state":"failed","why":"late","by":{"providerId":"muse","uuid":"a"},"sent":{"session":"s","node":"n"}}}]}]"#;
    let dir = std::env::temp_dir().join(format!("yizhuo-studio-{}", new_id()));
    std::fs::create_dir_all(dir.join("studio")).unwrap();
    std::fs::write(dir.join("studio/works.json"), old).unwrap();
    let s = Studio::new(&dir);
    assert!(s.apply("w1", StudioDo::Fetch { shot: "s1".into(), kind: Kind::Video }).unwrap());
    s.skip(&key("b"));
    assert_eq!(s.desk().works[0].shots[0].video_job.as_ref().unwrap().state, JobState::Waiting, "别的号被限制，不碍它的事");
    s.skip(&key("a"));
    let job = s.desk().works[0].shots[0].video_job.clone().unwrap();
    assert!(job.state == JobState::Failed && job.why == Why::Blocked && job.can_fetch());
    assert!(s.take_task(&key("b")).is_none());
    let _ = std::fs::remove_dir_all(dir);
  }

  #[test]
  fn only_a_job_that_was_surely_not_taken_goes_back_in_line() {
    let verify = |reason: &str| MuseStudioOutcome::NeedsVerify { session_id: "s".into(), request_node_id: "n".into(), reason: reason.into() };
    let busy = crate::muse_pace::ERR_BUSY;
    assert_eq!(not_taken(&MuseStudioOutcome::FailedBeforeSubmit(busy.into())), Some(FailKind::Throttled));
    assert_eq!(not_taken(&MuseStudioOutcome::FailedBeforeSubmit("创建 Muse 独立工作会话失败 (HTTP 429)".into())), Some(FailKind::Throttled));
    assert_eq!(not_taken(&verify("Muse chat.stream 返回 HTTP 429: slow down")), Some(FailKind::Throttled));
    // 交出去以后断了、再连时才说太频繁的，可能已经在做了，不能再交一遍
    assert_eq!(not_taken(&verify(busy)), None);
    assert_eq!(not_taken(&verify("Muse chat.stream 写入中断（需核实是否已提交）: timeout")), None);
    // 去要上次那份时说太频繁，等一等再去要，不当成「那边没有」
    assert_eq!(not_there_yet(&verify(busy)), Some(FailKind::Throttled));
    assert_eq!(not_there_yet(&verify("远端会话已有该请求记录，暂未返回完成产物")), None);
  }

  #[test]
  fn a_restricted_account_gets_no_more_work_and_nothing_waits_forever() {
    let (s, dir) = desk();
    new_work(&s, &["一", "二", "三"]);
    s.apply("w1", StudioDo::MakeRest { kind: Kind::Image }).unwrap();
    s.take_task(&key("a")).unwrap();
    s.skip(&key("a"));
    assert!(s.take_task(&key("a")).is_none(), "被限制的不再接活");
    assert!(s.take_task(&key("b")).is_some(), "别的号做自己那份");
    // 只剩试过的号：换成员后让它再试一次，不会一直排着
    s.apply("w1", StudioDo::Members { members: vec![key("a")] }).unwrap();
    assert!(s.take_task(&key("a")).is_some());
    let shot = s.desk().works[0].shots[1].id.clone();
    s.apply("w1", StudioDo::Make { shot, kind: Kind::Video, note: String::new(), from: String::new() }).unwrap();
    s.skip(&key("a"));
    let job = s.desk().works[0].shots[1].video_job.clone().unwrap();
    assert_eq!((job.state, job.why), (JobState::Failed, Why::Blocked));
    let _ = std::fs::remove_dir_all(dir);
  }

  #[test]
  fn shots_move_and_go_and_files_stay_inside() {
    let (s, dir) = desk();
    new_work(&s, &["一", "二", "三"]);
    let ids: Vec<String> = s.desk().works[0].shots.iter().map(|x| x.id.clone()).collect();
    s.apply("w1", StudioDo::MoveShot { shot: ids[2].clone(), up: true }).unwrap();
    s.apply("w1", StudioDo::MoveShot { shot: ids[0].clone(), up: true }).unwrap();
    s.apply("w1", StudioDo::DropShot { shot: ids[0].clone() }).unwrap();
    let now: Vec<String> = s.desk().works[0].shots.iter().map(|x| x.text.clone()).collect();
    assert_eq!(now, ["三", "二"]);
    for bad in ["../works.json", "a/b.png", "..", ".works", "", "a\\b"] {
      assert!(s.file_path("w1", bad).is_err() && s.file_path(bad, "a.png").is_err(), "{bad}");
    }
    assert!(s.apply("w1", StudioDo::AddRefs { pictures: vec![picture(), picture(), picture()] }).is_err());
    assert!(s.apply("w1", StudioDo::AddRefs { pictures: vec![Picture { mime_type: "image/png".into(), data_base64: "aGk=".into() }] }).is_err());
    s.apply("w1", StudioDo::Delete).unwrap();
    assert!(!dir.join("studio/w1").exists() && s.desk().works.is_empty());
    let _ = std::fs::remove_dir_all(dir);
  }
}
