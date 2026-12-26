// 测试用：装成「另一台设备」，按一桌的办法加密、收发。给 sync-e2e 和安卓那份用。
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const mac = (key, text) => createHmac("sha256", key).update(text).digest();

export class SyncPeer {
  constructor(url, { name = "另一台", platform = "windows", key = randomBytes(32) } = {}) {
    Object.assign(this, { url, name, platform, key, dev: `dev-${randomUUID().replaceAll("-", "")}`, cursor: 0, seqs: new Map(), things: new Map() });
    this.idKey = mac(key, "yizhuo-chat-id-v1");
    this.sealKey = mac(key, "yizhuo-chat-seal-v1");
    this.token = mac(key, "yizhuo-chat-token-v1").toString("base64url");
  }
  static from(code, opts) {
    const q = new URLSearchParams(code.split("?")[1]);
    return new SyncPeer(Buffer.from(q.get("u"), "base64url").toString(), { ...opts, key: Buffer.from(q.get("k"), "base64url") });
  }
  /** 换个地址写进连接码：模拟器里看这台电脑是 10.0.2.2 */
  code(url = this.url) {
    return `yizhuo://link?u=${Buffer.from(url).toString("base64url")}&k=${this.key.toString("base64url")}`;
  }
  id(name) {
    return mac(this.idKey, name).toString("base64url");
  }
  who(provider, email) {
    return this.id(`who:${provider}:${email.trim().toLowerCase()}`).slice(0, 22);
  }
  seal(id, value) {
    const nonce = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.sealKey, nonce).setAAD(Buffer.from(id));
    return Buffer.concat([nonce, c.update(deflateRawSync(JSON.stringify(value))), c.final(), c.getAuthTag()]).toString("base64");
  }
  open(id, body) {
    const raw = Buffer.from(body, "base64");
    const d = createDecipheriv("aes-256-gcm", this.sealKey, raw.subarray(0, 12)).setAAD(Buffer.from(id)).setAuthTag(raw.subarray(-16));
    return JSON.parse(inflateRawSync(Buffer.concat([d.update(raw.subarray(12, -16)), d.final()])).toString());
  }
  async call(method, path, body) {
    const res = await fetch(this.url + path, { method, headers: { authorization: `Bearer ${this.token}` }, body: body && JSON.stringify(body) });
    if (!res.ok) throw new Error(`${path} ${res.status} ${await res.text()}`);
    return (res.headers.get("content-type") ?? "").includes("json") ? res.json() : Buffer.from(await res.arrayBuffer());
  }
  hello(claim = false) {
    return this.call("POST", "/v1/hello", { claim });
  }
  device(accounts = [], extra = {}) {
    return this.put(`a:${this.dev}`, { t: "dev", id: this.dev, name: this.name, platform: this.platform, accounts, ...extra });
  }
  /** 一个号的头像 */
  face(provider, uuid, img) {
    return this.put(`face:${this.dev}:${provider}:${uuid}`, { t: "fc", dev: this.dev, acct: { providerId: provider, uuid }, img });
  }
  /** 一个号用了多少额度 */
  quota(provider, uuid, used, at = Date.now()) {
    const detail = { planLabel: "Muse Pro", planValue: `已用 ${used}%`, planSubtext: "将在 1月2日重置", planUsedPercent: used };
    return this.put(`quota:${this.dev}:${provider}:${uuid}`, { t: "qa", dev: this.dev, acct: { providerId: provider, uuid }, at, detail });
  }
  async put(name, value) {
    const id = this.id(name);
    const r = await this.call("POST", "/v1/push", { dev: this.dev, items: [{ id, body: this.seal(id, value), base: this.seqs.get(id) ?? 0 }] });
    if (r.done[0]) this.seqs.set(id, r.done[0].seq);
    return r;
  }
  /** 取新的。返回到现在为止见过的全部东西 */
  async pull() {
    const r = await this.call("GET", `/v1/pull?dev=${this.dev}&since=${this.cursor}&wait=0&live=0`);
    for (const it of r.items) {
      this.seqs.set(it.id, it.seq);
      this.things.set(it.id, this.open(it.id, it.body));
    }
    this.cursor = r.seq;
    this.busy = r.live.flatMap((l) => this.open("live", l.body));
    if (r.more) return this.pull();
    return [...this.things.values()];
  }
  async messages(g) {
    return (await this.pull()).filter((x) => x.t === "gm" && x.g === g).map((x) => x.m).sort((a, b) => a.at - b.at);
  }
  group(g, name, members, extra = {}) {
    return this.put(`g:${g}`, {
      t: "g", g, name, created: Date.now(), members, notice: "", skills: [], roles: [], mode: "parallel", hops: 2, lead: null, cross: false, back: true, revisits: 1, threads: [], ...extra,
    });
  }
  say(g, m) {
    const full = { id: randomUUID(), role: "user", by: null, name: "", text: "", at: Date.now(), ok: true, hop: 0, ...m };
    return this.put(`gm:${g}:${full.id}`, { t: "gm", g, m: full }).then(() => full);
  }
  /** 私聊里的一句。第一次会带上话题 */
  async direct(provider, uuid, topic, m) {
    const acct = { providerId: provider, uuid };
    const name = `dt:${topic}`;
    if (!this.seqs.has(this.id(name))) await this.put(name, { t: "dt", acct, topic, title: null, thread: null });
    const full = { id: randomUUID(), role: "user", by: null, name: "", text: "", at: Date.now(), ok: true, hop: 0, ...m };
    await this.put(`dm:${topic}:${full.id}`, { t: "dm", acct, topic, m: full });
    return full;
  }
  live(busy) {
    return this.call("POST", "/v1/live", { dev: this.dev, body: busy.length ? this.seal("live", busy.map((b) => ({ device: this.name, waiting: false, ...b }))) : "" });
  }
}
