// 测试用：同一个 WiFi 直连的另一头。按 lan_link.rs 的写法另外实现了一遍握手和加密，
// 可以装成扫码的手机，也可以装成出二维码的电脑（给安卓模拟器扫）。
import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes } from "node:crypto";
import { connect, createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { RelayRoom } from "../relay/worker.mjs";
import { SyncPeer } from "./sync-peer.mjs";

const NAME = Buffer.from("Noise_NNpsk0_25519_AESGCM_SHA256");
const EMPTY = Buffer.alloc(0);
const PIECE = 65519;
const sha = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
const mac = (key, data) => createHmac("sha256", key).update(data).digest();
const hkdf = (ck, input, n) => {
  const temp = mac(ck, input);
  const out = [];
  for (let i = 1; i <= n; i++) out.push(mac(temp, Buffer.concat([out.at(-1) ?? EMPTY, Buffer.from([i])])));
  return out;
};
const nonce = (n) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(BigInt(n), 4); return b; };
const lock = (key, n, ad, plain) => {
  const c = createCipheriv("aes-256-gcm", key, nonce(n)).setAAD(ad);
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
};
const unlock = (key, n, ad, sealed) => {
  const d = createDecipheriv("aes-256-gcm", key, nonce(n)).setAAD(ad).setAuthTag(sealed.subarray(-16));
  return Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
};
const raw = (key) => Buffer.from(key.export({ format: "jwk" }).x, "base64url");
const dh = (mine, theirs) =>
  diffieHellman({ privateKey: mine, publicKey: createPublicKey({ key: { kty: "OKP", crv: "X25519", x: theirs.toString("base64url") }, format: "jwk" }) });

class Shake {
  constructor(head, psk) {
    this.h = this.ck = NAME;
    this.mix(head);
    this.psk = psk;
    this.pair = generateKeyPairSync("x25519");
  }
  mix(data) { this.h = sha(this.h, data); }
  key(input) { [this.ck, this.k] = hkdf(this.ck, input, 2); this.n = 0; }
  start() { const [ck, h, k] = hkdf(this.ck, this.psk, 3); this.ck = ck; this.mix(h); this.k = k; this.n = 0; }
  token(pub) { this.mix(pub); this.key(pub); }
  seal() { const c = lock(this.k, this.n++, this.h, EMPTY); this.mix(c); return c; }
  open(c) { unlock(this.k, this.n++, this.h, c); this.mix(c); }
  hello() { this.start(); const pub = raw(this.pair.publicKey); this.token(pub); return Buffer.concat([pub, this.seal()]); }
  heard(msg) { this.start(); this.theirs = msg.subarray(0, 32); this.token(this.theirs); this.open(msg.subarray(32)); }
  reply() { const pub = raw(this.pair.publicKey); this.token(pub); this.key(dh(this.pair.privateKey, this.theirs)); return Buffer.concat([pub, this.seal()]); }
  replied(msg) { const pub = msg.subarray(0, 32); this.token(pub); this.key(dh(this.pair.privateKey, pub)); this.open(msg.subarray(32)); }
}

class Channel {
  constructor(sock) {
    this.sock = sock;
    this.buf = EMPTY;
    this.wants = [];
    sock.setNoDelay(true);
    sock.on("data", (d) => { this.buf = Buffer.concat([this.buf, d]); this.feed(); });
    const end = () => { this.over = true; this.feed(); };
    sock.on("close", end).on("end", end).on("error", end);
  }
  feed() {
    while (this.wants.length && this.buf.length >= this.wants[0].n) {
      const { n, ok } = this.wants.shift();
      ok(this.buf.subarray(0, n));
      this.buf = this.buf.subarray(n);
    }
    if (this.over) this.wants.splice(0).forEach((w) => w.no(new Error("对面断开了")));
  }
  read(n) { return new Promise((ok, no) => { this.wants.push({ n, ok, no }); this.feed(); }); }
  async frame() { return this.read((await this.read(2)).readUInt16BE()); }
  put(data) { const len = Buffer.alloc(2); len.writeUInt16BE(data.length); this.sock.write(Buffer.concat([len, data])); }
  ready(shake, first) {
    const [a, b] = hkdf(shake.ck, EMPTY, 2);
    Object.assign(this, { out: first ? a : b, in: first ? b : a, sent: 0, got: 0 });
    this.digits = String(sha(Buffer.from("yizhuo-pair-digits"), shake.h).readUInt32BE() % 10000).padStart(4, "0");
    return this;
  }
  send(data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const all = Buffer.concat([len, data]);
    for (let i = 0; i < all.length; i += PIECE) this.put(lock(this.out, this.sent++, EMPTY, all.subarray(i, i + PIECE)));
  }
  async recv() {
    let all = EMPTY;
    do all = Buffer.concat([all, unlock(this.in, this.got++, EMPTY, await this.frame())]);
    while (all.length < 4 || all.length < 4 + all.readUInt32BE());
    return all.subarray(4);
  }
  say(value) { this.send(Buffer.from(JSON.stringify(value))); }
  async hear() { return JSON.parse(await this.recv()); }
  close() { this.sock.destroy(); }
}

const headOf = (kind) => Buffer.from(`YZ1${kind}`);
const linkPsk = (key) => mac(key, "yizhuo-lan-link-v1");

export async function dial(addr, kind, psk) {
  const at = addr.lastIndexOf(":");
  const sock = connect(Number(addr.slice(at + 1)), addr.slice(0, at));
  const channel = new Channel(sock);
  sock.write(headOf(kind));
  const shake = new Shake(headOf(kind), psk);
  channel.put(shake.hello());
  shake.replied(await channel.frame());
  return channel.ready(shake, true);
}

/** 已经连好的手机：和走中转时一样收发，只是换成直连 */
export class LanPeer extends SyncPeer {
  static from(code, opts) {
    const q = new URLSearchParams(code.split("?")[1]);
    return new LanPeer(Buffer.from(q.get("u"), "base64url").toString(), { ...opts, key: Buffer.from(q.get("k"), "base64url") });
  }
  async call(method, path, body) {
    const channel = await dial(this.url.replace("lan://", ""), "L", linkPsk(this.key));
    try {
      const head = Buffer.from(`${method} ${path}`);
      const len = Buffer.alloc(2);
      len.writeUInt16BE(head.length);
      channel.send(Buffer.concat([len, head, Buffer.from(body ? JSON.stringify(body) : "")]));
      const answer = await channel.recv();
      const status = answer.readUInt16BE();
      if (status >= 300) throw new Error(`${path} ${status} ${answer.subarray(2)}`);
      return path.startsWith("/v1/blob") && answer[2] !== 123 ? answer.subarray(2) : JSON.parse(answer.subarray(2));
    } finally {
      channel.close();
    }
  }
}

/** 扫码：返回四位数，和等电脑点了以后给的东西 */
export async function scan(code, name, platform = "ios") {
  const q = new URLSearchParams(code.split("?")[1]);
  const channel = await dial(q.get("a"), "P", Buffer.from(q.get("s"), "base64url"));
  channel.say({ name, platform });
  return { digits: channel.digits, gift: channel.hear(), thank: (accounts) => channel.say({ accounts }), leave: () => channel.close() };
}

/** 装成电脑：出二维码，有人扫就把 gift 给他；之后替他存消息 */
export function hostLan(port, { gift, onScan }) {
  const db = new DatabaseSync(":memory:");
  const room = new RelayRoom((sql, ...params) => (/^CREATE/.test(sql) ? (db.exec(sql), []) : db.prepare(sql).all(...params)));
  const secret = randomBytes(32);
  const pc = new SyncPeer("lan://127.0.0.1", { name: "书房的电脑", platform: "windows" });
  const ask = (method, path, body) =>
    room.fetch(new Request(`http://x${path}`, { method, headers: { authorization: `Bearer ${pc.token}` }, body: method === "GET" ? undefined : body }));
  pc.call = async (method, path, body) => {
    const res = await ask(method, path, body && JSON.stringify(body));
    if (!res.ok) throw new Error(`${path} ${res.status}`);
    return res.json();
  };
  const seen = { thanks: null, digits: null, wire: [] };
  const server = createServer(async (sock) => {
    sock.on("data", (d) => seen.wire.push(d));
    const channel = new Channel(sock);
    try {
      const head = await channel.read(4);
      const kind = String.fromCharCode(head[3]);
      const shake = new Shake(headOf(kind), kind === "P" ? secret : linkPsk(pc.key));
      shake.heard(await channel.frame());
      channel.put(shake.reply());
      channel.ready(shake, false);
      if (kind === "P") {
        seen.digits = channel.digits;
        const hello = await channel.hear();
        await onScan(hello, channel.digits);
        channel.say({ ok: true, link: pc.code(seen.url), ...gift });
        seen.thanks = await channel.hear();
        return channel.close();
      }
      for (;;) {
        const all = await channel.recv();
        const n = 2 + all.readUInt16BE();
        const [method, path] = all.subarray(2, n).toString().split(" ");
        const res = await ask(method, path, all.subarray(n));
        const status = Buffer.alloc(2);
        status.writeUInt16BE(res.status);
        channel.send(Buffer.concat([status, Buffer.from(await res.arrayBuffer())]));
      }
    } catch {
      channel.close();
    }
  }).listen(port, "0.0.0.0");
  return {
    pc, seen,
    code: (host) => { seen.url = `lan://${host}:${port}`; return `yizhuo://wifi?a=${host}:${port}&s=${secret.toString("base64url")}`; },
    close: () => server.close(),
  };
}
