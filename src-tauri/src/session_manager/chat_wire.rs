//! 一桌：能离开这台设备的，只有这个文件里列出来的几样东西。
//!
//! 同步不直接传本机的账号和群的存档，而是把要传的一项项抄到下面这些结构里。
//! 没列在这里的（登录信息、Cookie、代理、设置、自动任务……）抄不进去，也就传不出去。

use super::*;
use crate::chat_link::ChatLink;
use sha2::{Digest, Sha256};

const MAX_TEXT_CHARS: usize = 300_000;
const MAX_PREVIEW_CHARS: usize = 200_000;
const MAX_FACE_CHARS: usize = 500_000;
const BIG_FACE_CHARS: usize = 100_000;

/// 一台设备上有哪些号，用来和别的设备上的号对上
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireDevice {
  pub id: String,
  pub name: String,
  pub platform: String,
  pub accounts: Vec<WireAccount>,
  /// 这台不再同步了
  #[serde(default, skip_serializing_if = "std::ops::Not::not")]
  pub gone: bool,
  /// 这台收得了头像。旧版本没有这一项，不给它发
  #[serde(default, skip_serializing_if = "std::ops::Not::not")]
  pub faces: bool,
  /// 这台听得懂额度
  #[serde(default, skip_serializing_if = "std::ops::Not::not")]
  pub quotas: bool,
}

/// 一个号的头像。各台只发自己抓到的，名字里带着是哪台发的，不会抢
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireFace {
  pub dev: String,
  pub acct: AccountKey,
  pub img: String,
}

/// 一个号的额度，和官网「用量」里写的一样：用了多少、哪天重置
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireQuota {
  pub dev: String,
  pub acct: AccountKey,
  /// 什么时候问到的
  #[serde(default)]
  pub at: u64,
  #[serde(default)]
  pub text: Option<String>,
  #[serde(default)]
  pub pct: Option<u8>,
  #[serde(default)]
  pub detail: Option<QuotaDetail>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireAccount {
  pub p: ProviderId,
  pub u: String,
  pub name: String,
  /// 登录邮箱的指纹，不是邮箱本身
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub who: Option<String>,
  /// 用户在那台设备上说过：它就是别的设备上的这几个
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub same: Vec<String>,
}

fn is_zero(n: &u8) -> bool {
  *n == 0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireGroup {
  pub g: String,
  pub name: String,
  pub created: u64,
  pub members: Vec<AccountKey>,
  pub notice: String,
  pub skills: Vec<GroupSharedSkill>,
  pub roles: Vec<WireRole>,
  pub mode: GroupWorkflowMode,
  pub hops: u8,
  /// 「一人带队」最多几轮。旧版不带这一项，收到 0 就留着自己的
  #[serde(default, skip_serializing_if = "is_zero")]
  pub lead_n: u8,
  pub lead: Option<AccountKey>,
  pub cross: bool,
  pub back: bool,
  pub revisits: u8,
  /// 每个成员在它自己平台上的对话是哪一段，换台设备也接着同一段聊
  pub threads: Vec<WireThread>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireRole {
  pub who: AccountKey,
  pub role: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub cue: Option<String>,
  #[serde(default, skip_serializing_if = "String::is_empty")]
  pub note: String,
  #[serde(default)]
  pub note_at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireThread {
  pub who: AccountKey,
  pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireTopic {
  pub acct: AccountKey,
  pub topic: String,
  pub title: Option<String>,
  pub thread: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireMessage {
  pub id: String,
  pub role: String,
  pub by: Option<AccountKey>,
  pub name: String,
  pub text: String,
  pub at: u64,
  pub ok: bool,
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub to: Vec<AccountKey>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub err: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub stage: Option<String>,
  #[serde(default)]
  pub hop: u8,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub ch: Option<String>,
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub media: Vec<WireMedia>,
  /// 平台自己给这条消息的编号，两边都收到时靠它认出是同一条
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub rid: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub reply: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub task: Option<WireTask>,
}

/// 回答的是哪个问题、替谁答的这类标记，只用来显示
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireTask {
  pub q: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub sum: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub stand: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub step: Option<usize>,
  /// 一人带队：接着哪条用户消息做的
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub from: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WireMedia {
  pub kind: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub url: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub mime: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub name: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub file: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub preview: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub size: Option<u64>,
  /// 文件在中转上的编号。没有就是还没传，或者太大不传
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub blob: Option<String>,
}

/// 一次同步里的一件东西
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t")]
pub(crate) enum Wire {
  #[serde(rename = "dev")]
  Device(WireDevice),
  #[serde(rename = "g")]
  Group(WireGroup),
  #[serde(rename = "gx")]
  GroupGone { g: String, at: u64 },
  #[serde(rename = "gc")]
  GroupCleared { g: String, at: u64 },
  #[serde(rename = "gm")]
  GroupMessage { g: String, m: WireMessage },
  #[serde(rename = "dt")]
  Topic(WireTopic),
  #[serde(rename = "tx")]
  TopicGone { topic: String, at: u64 },
  #[serde(rename = "dm")]
  DirectMessage { acct: AccountKey, topic: String, m: WireMessage },
  #[serde(rename = "fc")]
  Face(WireFace),
  #[serde(rename = "qa")]
  Quota(WireQuota),
}

impl Wire {
  /// 两台设备上同一件东西的名字必须一样
  pub fn name(&self) -> String {
    match self {
      Self::Device(d) => format!("a:{}", d.id),
      Self::Group(WireGroup { g, .. }) | Self::GroupGone { g, .. } => group_name(g),
      Self::GroupCleared { g, .. } => format!("gc:{g}"),
      Self::GroupMessage { g, m } => format!("gm:{g}:{}", m.id),
      Self::Topic(WireTopic { topic, .. }) | Self::TopicGone { topic, .. } => topic_name(topic),
      Self::DirectMessage { topic, m, .. } => format!("dm:{topic}:{}", m.id),
      Self::Face(f) => face_name(&f.dev, &f.acct),
      Self::Quota(q) => quota_name(&q.dev, &q.acct),
    }
  }

  pub fn stamp(&self) -> String {
    let bytes = serde_json::to_vec(self).unwrap_or_default();
    Sha256::digest(&bytes)[..16].iter().map(|b| format!("{b:02x}")).collect()
  }

  /// 把别的设备上的号换成这台设备上对应的号
  pub fn swap_accounts(&mut self, swap: &dyn Fn(&mut AccountKey)) {
    match self {
      Self::Group(group) => {
        group.members.iter_mut().for_each(swap);
        let mut seen = HashSet::new();
        group.members.retain(|m| seen.insert(m.clone()));
        group.roles.iter_mut().for_each(|r| swap(&mut r.who));
        group.threads.iter_mut().for_each(|t| swap(&mut t.who));
        group.lead.iter_mut().for_each(swap);
      }
      Self::GroupMessage { m, .. } => m.swap_accounts(swap),
      Self::DirectMessage { acct, m, .. } => {
        swap(acct);
        m.swap_accounts(swap);
      }
      Self::Topic(topic) => swap(&mut topic.acct),
      _ => {}
    }
  }
}

pub(crate) fn group_name(g: &str) -> String {
  format!("g:{g}")
}

pub(crate) fn topic_name(topic: &str) -> String {
  format!("dt:{topic}")
}

pub(crate) fn face_name(dev: &str, acct: &AccountKey) -> String {
  format!("face:{dev}:{}:{}", acct.provider_id.as_str(), acct.uuid)
}

pub(crate) fn quota_name(dev: &str, acct: &AccountKey) -> String {
  format!("quota:{dev}:{}:{}", acct.provider_id.as_str(), acct.uuid)
}

/// 只认图片，而且只能是 base64 写的
pub(crate) fn is_face(img: &str) -> bool {
  let body = ["png", "jpeg", "webp", "gif"].iter().find_map(|kind| img.strip_prefix(&format!("data:image/{kind};base64,")));
  img.len() <= MAX_FACE_CHARS
    && body.is_some_and(|b| !b.is_empty() && b.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'/' | b'=')))
}

/// 从网上取来的头像，变成能同步的图片。太大的缩成小图；不是图片的不要
pub(crate) fn face_of(raw: &[u8]) -> Option<String> {
  use base64::Engine;
  let kind = match raw {
    [0x89, b'P', b'N', b'G', ..] => "png",
    [0xff, 0xd8, 0xff, ..] => "jpeg",
    [b'G', b'I', b'F', b'8', ..] => "gif",
    [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "webp",
    _ => return None,
  };
  // 缩小之前先放宽，照片常常有一两百 KB
  let whole = format!("data:image/{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(raw));
  Some(small_face(&whole)).filter(|img| is_face(img))
}

/// 会动的头像很大，号多时手机扛不住：太大的换成一张不动的小图
pub(crate) fn small_face(img: &str) -> String {
  use base64::Engine;
  if img.len() <= BIG_FACE_CHARS {
    return img.to_string();
  }
  let code = base64::engine::general_purpose::STANDARD;
  let shrunk = img.split_once(',').and_then(|(_, body)| code.decode(body).ok()).and_then(|raw| {
    let still = image::load_from_memory(&raw).ok()?.thumbnail(160, 160);
    let mut out = std::io::Cursor::new(Vec::new());
    still.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(format!("data:image/png;base64,{}", code.encode(out.into_inner())))
  });
  shrunk.filter(|s| s.len() < img.len()).unwrap_or_else(|| img.to_string())
}

/// 头像换没换。图很大又要常看，只看长短、中间和结尾
pub(crate) fn face_mark(img: &str) -> String {
  let raw = img.as_bytes();
  let (mid, end) = (raw.len() / 2, raw.len().saturating_sub(4096));
  let mut sum = Sha256::new();
  sum.update(raw.len().to_be_bytes());
  sum.update(&raw[mid..(mid + 4096).min(raw.len())]);
  sum.update(&raw[end..]);
  sum.finalize()[..16].iter().map(|b| format!("{b:02x}")).collect()
}

pub(crate) fn is_running(status: GroupReplyStatus) -> bool {
  matches!(
    status,
    GroupReplyStatus::Queued
      | GroupReplyStatus::Sending
      | GroupReplyStatus::Streaming
      | GroupReplyStatus::WaitingApproval
  )
}

fn cut(text: &str, max: usize) -> String {
  if text.len() <= max {
    return text.to_string();
  }
  match text.char_indices().nth(max) {
    None => text.to_string(),
    Some((end, _)) => format!("{}\n\n（太长了，后面的只在原来那台设备上）", &text[..end]),
  }
}

impl WireMessage {
  /// 还没答完的不传：另一台只要显示结果，不能拿去再问一遍
  pub fn of(msg: &GroupChatMessage) -> Option<Self> {
    if is_running(msg.status) {
      return None;
    }
    Some(Self {
      id: msg.id.clone(),
      role: msg.role.clone(),
      by: msg.sender.clone(),
      name: msg.sender_name.clone(),
      text: cut(&msg.content, MAX_TEXT_CHARS),
      at: msg.created_at_ms,
      ok: msg.status == GroupReplyStatus::Done,
      to: msg.targets.clone(),
      err: msg.error.clone(),
      stage: msg.stage_label.clone(),
      hop: msg.hop_depth,
      ch: msg.auto_routed_channel.clone(),
      media: msg.media.iter().map(WireMedia::of).collect(),
      rid: msg.remote_id.clone(),
      reply: msg.reply_to_id.clone(),
      task: msg.task.as_deref().map(|t| WireTask {
        q: t.user_msg_id.clone(),
        sum: t.summary_of.clone(),
        stand: t.stand_in_for.clone(),
        step: t.relay_step,
        from: t.follows.clone(),
      }),
    })
  }

  pub fn into_message(self) -> GroupChatMessage {
    let task = self.task.map(|t| {
      let mut task = GroupReplyTask::new(&t.q, "", GroupTaskKind::Reply);
      task.summary_of = t.sum;
      task.stand_in_for = t.stand;
      task.relay_step = t.step;
      task.follows = t.from;
      Box::new(task)
    });
    GroupChatMessage {
      id: self.id,
      role: self.role,
      sender: self.by,
      sender_name: self.name,
      content: self.text,
      created_at_ms: self.at,
      status: if self.ok { GroupReplyStatus::Done } else { GroupReplyStatus::Error },
      targets: self.to,
      error: self.err,
      stage_label: self.stage,
      hop_depth: self.hop,
      auto_routed_channel: self.ch,
      media: self.media.into_iter().map(WireMedia::into_media).collect(),
      pending_approval: None,
      remote_id: self.rid,
      note_actions: Vec::new(),
      reply_to_id: self.reply,
      task,
    }
  }

  fn swap_accounts(&mut self, swap: &dyn Fn(&mut AccountKey)) {
    self.by.iter_mut().for_each(swap);
    self.to.iter_mut().for_each(swap);
  }
}

impl WireMedia {
  fn of(m: &GroupMediaAttachment) -> Self {
    let web = m.url.starts_with("https://") || m.url.starts_with("http://");
    let file = m.local_path.clone().filter(|p| SessionManager::validate_media_cache_filename(p).is_ok());
    Self {
      kind: m.kind.clone(),
      // 平台给的图片地址常常过几天就失效，有本地文件就以文件为准
      url: (web && file.is_none()).then(|| m.url.clone()),
      mime: m.mime_type.clone(),
      name: m.name.clone(),
      file,
      preview: m.text_preview.as_deref().map(|t| cut(t, MAX_PREVIEW_CHARS)),
      size: m.size_bytes,
      blob: m.sync_blob_sha256.clone(),
    }
  }

  fn into_media(self) -> GroupMediaAttachment {
    let file = self.file.filter(|p| SessionManager::validate_media_cache_filename(p).is_ok());
    GroupMediaAttachment {
      kind: self.kind,
      url: self.url.filter(|u| u.starts_with("https://") || u.starts_with("http://")).unwrap_or_default(),
      mime_type: self.mime,
      name: self.name,
      local_path: file,
      text_preview: self.preview,
      size_bytes: self.size,
      sync_blob_sha256: self.blob,
    }
  }
}

impl WireGroup {
  pub fn of(group: &GroupChatRecord) -> Self {
    Self {
      g: group.id.clone(),
      name: group.name.clone(),
      created: group.created_at_ms,
      members: group.members.clone(),
      notice: group.shared_context.clone(),
      skills: group.shared_skills.clone(),
      roles: group
        .member_roles
        .iter()
        .map(|r| WireRole {
          who: r.member.clone(),
          role: r.role.clone(),
          cue: r.cue_agent_uid.clone(),
          note: r.work_note.clone(),
          note_at: r.work_note_updated_at_ms,
        })
        .collect(),
      mode: group.workflow_mode,
      hops: group.max_relay_hops,
      lead_n: group.lead_rounds,
      lead: group.commander.clone(),
      cross: group.cross_member_context,
      back: group.allow_relay_return,
      revisits: group.max_revisits_per_member,
      threads: group
        .thread_bindings
        .iter()
        .map(|t| WireThread { who: t.member.clone(), url: t.thread_url.clone() })
        .collect(),
    }
  }

  pub fn write_to(self, group: &mut GroupChatRecord) {
    group.name = self.name;
    group.created_at_ms = self.created;
    group.shared_context = self.notice;
    group.shared_skills = self.skills;
    group.member_roles = self
      .roles
      .into_iter()
      .map(|r| GroupMemberRole {
        member: r.who,
        role: r.role,
        cue_agent_uid: r.cue,
        work_note: r.note,
        work_note_updated_at_ms: r.note_at,
      })
      .collect();
    group.workflow_mode = self.mode;
    group.max_relay_hops = self.hops.clamp(1, MAX_GROUP_RELAY_HOPS);
    if self.lead_n > 0 {
      group.lead_rounds = self.lead_n.min(crate::group_orchestrator::COMMANDER_MAX_ROUNDS);
    }
    group.commander = self.lead;
    group.cross_member_context = self.cross;
    group.allow_relay_return = self.back;
    group.max_revisits_per_member = self.revisits.clamp(1, 10);
    group.members = self.members;
    let old = std::mem::take(&mut group.thread_bindings);
    group.thread_bindings = self
      .threads
      .into_iter()
      .map(|t| {
        let updated_at_ms = old
          .iter()
          .find(|b| b.member == t.who && b.thread_url == t.url)
          .map_or_else(now_ms, |b| b.updated_at_ms);
        GroupThreadBinding { member: t.who, thread_url: t.url, updated_at_ms }
      })
      .collect();
  }

  pub fn into_group(self) -> GroupChatRecord {
    let mut group = GroupChatRecord {
      id: self.g.clone(),
      name: String::new(),
      members: Vec::new(),
      created_at_ms: 0,
      messages: Vec::new(),
      shared_context: String::new(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: GroupWorkflowMode::Parallel,
      max_relay_hops: 2,
      lead_rounds: 0,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
      allow_relay_return: true,
      max_revisits_per_member: 3,
      task_cards: Vec::new(),
      relay_templates: Vec::new(),
      automation: Default::default(),
      relay_run: None,
    };
    self.write_to(&mut group);
    group
  }

  /// 两台都改过同一个群：各自改的那几项都留下。base 是上次两边一致时的样子
  pub fn merge(base: &Self, mine: &Self, theirs: Self) -> Self {
    fn pick<T: PartialEq + Clone>(base: &T, mine: &T, theirs: T) -> T {
      if &theirs == base { mine.clone() } else { theirs }
    }
    let mut members = theirs.members.clone();
    members.retain(|m| mine.members.contains(m) || !base.members.contains(m));
    for m in &mine.members {
      if !members.contains(m) && !base.members.contains(m) {
        members.push(m.clone());
      }
    }
    Self {
      g: theirs.g,
      name: pick(&base.name, &mine.name, theirs.name),
      created: theirs.created,
      // 只有一边动过顺序就听那一边的
      members: if theirs.members == base.members { mine.members.clone() } else { members },
      notice: pick(&base.notice, &mine.notice, theirs.notice),
      skills: pick(&base.skills, &mine.skills, theirs.skills),
      roles: pick(&base.roles, &mine.roles, theirs.roles),
      mode: pick(&base.mode, &mine.mode, theirs.mode),
      hops: pick(&base.hops, &mine.hops, theirs.hops),
      lead_n: if theirs.lead_n == 0 { mine.lead_n } else { pick(&base.lead_n, &mine.lead_n, theirs.lead_n) },
      lead: pick(&base.lead, &mine.lead, theirs.lead),
      cross: pick(&base.cross, &mine.cross, theirs.cross),
      back: pick(&base.back, &mine.back, theirs.back),
      revisits: pick(&base.revisits, &mine.revisits, theirs.revisits),
      threads: pick(&base.threads, &mine.threads, theirs.threads),
    }
  }
}

impl WireDevice {
  pub fn of(link: &ChatLink, id: &str, store: &AccountsStoreFile, said: &HashMap<AccountKey, Option<AccountKey>>) -> Self {
    let same = |key: &AccountKey| {
      let mut list: Vec<String> = said
        .iter()
        .filter(|(_, mine)| mine.as_ref() == Some(key))
        .map(|(theirs, _)| theirs.uuid.clone())
        .collect();
      list.sort();
      list
    };
    let mut accounts: Vec<WireAccount> = store
      .accounts
      .iter()
      .map(|a| {
        let key = AccountKey { provider_id: a.provider_id.clone(), uuid: a.uuid.clone() };
        WireAccount {
          who: a.account_email.as_deref().map(|e| link.fingerprint(a.provider_id.as_str(), e)),
          same: same(&key),
          p: key.provider_id,
          u: key.uuid,
          name: a.alias.clone(),
        }
      })
      .collect();
    accounts.extend(store.external_agents.iter().map(|e| {
      let key = e.account_key();
      WireAccount { who: None, same: same(&key), p: key.provider_id, u: key.uuid, name: e.name.clone() }
    }));
    Self {
      id: id.to_string(),
      name: crate::self_hosted_sync::default_device_name(),
      platform: current_platform_name().to_string(),
      accounts,
      gone: false,
      faces: true,
      quotas: true,
    }
  }
}
