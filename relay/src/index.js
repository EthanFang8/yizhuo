// 一桌的小中转：Grokbot 只能被叫起来，不能直接把回答还给一桌，所以借这里放一下。
// 每次提问开一个一次性信箱：一桌先开，Grokbot 投一次，一桌取走就删，最多留 15 分钟。
// 不写日志，也不保存提问的内容。
import { DurableObject } from "cloudflare:workers";

const KEEP_MS = 15 * 60 * 1000;
const MAX_BYTES = 64 * 1024;
const MAX_WAIT_MS = 25 * 1000;

const reply = (status, body = "") =>
  new Response(status === 204 ? null : body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

const sha256 = (text) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
const sameHash = (a, b) => a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);

async function readLimited(request) {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return new Blob(chunks).text();
}

export class Box extends DurableObject {
  waiting = new Set();

  async current() {
    const box = await this.ctx.storage.get("box");
    return box && box.until > Date.now() ? box : null;
  }

  async open(keyHash) {
    if (await this.current()) return 409;
    const until = Date.now() + KEEP_MS;
    await this.ctx.storage.put("box", { keyHash, until, text: null });
    await this.ctx.storage.setAlarm(until);
    return 201;
  }

  async drop(text) {
    const box = await this.current();
    if (!box) return 404;
    if (box.text !== null) return 409;
    await this.ctx.storage.put("box", { ...box, text });
    for (const wake of this.waiting) wake();
    return 200;
  }

  async take(keyHash, waitMs) {
    let box = await this.current();
    if (!box || !sameHash(box.keyHash, keyHash)) return { status: 404 };
    if (box.text === null && waitMs > 0) {
      await new Promise((done) => {
        const wake = () => {
          clearTimeout(timer);
          this.waiting.delete(wake);
          done();
        };
        const timer = setTimeout(wake, waitMs);
        this.waiting.add(wake);
      });
      box = await this.current();
      if (!box) return { status: 404 };
    }
    return box.text === null ? { status: 204 } : { status: 200, text: box.text };
  }

  async close(keyHash) {
    const box = await this.current();
    if (!box || !sameHash(box.keyHash, keyHash)) return 404;
    await this.wipe();
    return 200;
  }

  async wipe() {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    for (const wake of this.waiting) wake();
  }

  async alarm() {
    await this.wipe();
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const [, kind, id, extra] = url.pathname.split("/");
    if (!kind) return reply(200, "一桌中转在运行");
    if (!/^[0-9a-f]{32}$/.test(id ?? "") || extra !== undefined) return reply(404);
    const box = env.BOXES.get(env.BOXES.idFromName(id));

    // Grokbot 投回答：只有一桌刚开好的信箱才收，而且只收第一份
    if (kind === "r" && request.method === "POST") {
      const text = await readLimited(request);
      if (text === null) return reply(413, "太长了，最多 64 KB");
      if (!text.trim()) return reply(400, "没有内容");
      const status = await box.drop(text);
      return reply(status, { 200: "收到", 404: "这次提问已经结束", 409: "已经交过了" }[status]);
    }

    if (kind !== "box") return reply(404);
    const key = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!key) return reply(401);
    const keyHash = await sha256(key);

    if (request.method === "PUT") {
      const ip = request.headers.get("cf-connecting-ip") ?? "local";
      const { success } = await env.OPEN_LIMIT.limit({ key: ip });
      if (!success) return reply(429, "太频繁了，过一分钟再试");
      // 没设口令就不放行，免得忘了设，变成谁都能用
      const code = request.headers.get("x-relay-code") ?? "";
      const open = env.RELAY_OPEN === "yes";
      if (!open && !(env.RELAY_CODE && sameHash(await sha256(code), await sha256(env.RELAY_CODE)))) {
        return reply(403, "口令不对");
      }
      return reply(await box.open(keyHash));
    }
    if (request.method === "GET") {
      const wait = Math.min(Math.max(Number(url.searchParams.get("wait")) || 0, 0) * 1000, MAX_WAIT_MS);
      const { status, text } = await box.take(keyHash, wait);
      return reply(status, text);
    }
    if (request.method === "DELETE") return reply(await box.close(keyHash));
    return reply(405);
  },
};
