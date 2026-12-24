// 一桌的中转：电脑和手机不同时开着时，消息先放在这里，等另一台来取。
// 放在你自己的 Cloudflare 上，只给第一个连上的人用。内容到这里之前就加密了，这里看不到。

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_ITEM = 1_800_000;
const MAX_ITEMS = 200;
const MAX_CHUNK = 1_100_000;
const PAGE_BYTES = 3_000_000;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

async function digest(text) {
  const raw = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...raw].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class RelayRoom {
  /** q(sql, ...params) 返回行数组 */
  constructor(q, { maxBlobBytes = 4_000_000_000, maxWaitMs = 25_000 } = {}) {
    this.q = q;
    this.maxBlobBytes = maxBlobBytes;
    this.maxWaitMs = maxWaitMs;
    this.waiters = new Set();
    // 谁正在答，只放在内存里
    this.live = new Map();
    this.liveVersion = Date.now();
    q("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    q("CREATE TABLE IF NOT EXISTS item (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, dev TEXT NOT NULL, body TEXT NOT NULL)");
    q("CREATE INDEX IF NOT EXISTS item_seq ON item(seq)");
    q("CREATE TABLE IF NOT EXISTS blob (id TEXT NOT NULL, n INTEGER NOT NULL, total INTEGER NOT NULL, at INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(id, n))");
    q("CREATE INDEX IF NOT EXISTS blob_at ON blob(at)");
  }

  get(k) {
    return this.q("SELECT v FROM kv WHERE k = ?", k)[0]?.v ?? null;
  }

  set(k, v) {
    this.q("INSERT INTO kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, String(v));
  }

  get seq() {
    return Number(this.get("seq") ?? 0);
  }

  wake() {
    for (const done of [...this.waiters]) done();
  }

  wait(ms, signal) {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waiters.add(done);
      signal?.addEventListener?.("abort", done);
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/") return json({ yizhuoRelay: 1, taken: Boolean(this.get("token")) });

    const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!TOKEN.test(token)) return json({ error: "no_token" }, 401);
    const mine = await digest(token);
    const owner = this.get("token");
    if (path === "/v1/hello" && request.method === "POST") {
      if (!owner) {
        // 只有「在这里开始同步」才能占；扫码加入的连到一个空的中转，说明那边已经清空了
        const body = await request.json().catch(() => ({}));
        if (!body.claim) return json({ error: "empty" }, 404);
        this.set("token", mine);
        this.set("born", crypto.randomUUID());
      } else if (owner !== mine) {
        return json({ error: "taken" }, 403);
      }
      return json({ seq: this.seq, born: this.get("born"), now: Date.now() });
    }
    if (!owner) return json({ error: "empty" }, 404);
    if (owner !== mine) return json({ error: "taken" }, 403);

    if (path === "/v1/push" && request.method === "POST") return this.push(await request.json());
    if (path === "/v1/pull" && request.method === "GET") return this.pull(url.searchParams, request.signal);
    if (path === "/v1/live" && request.method === "POST") {
      const { dev, body } = await request.json();
      if (!ID.test(dev ?? "") || typeof body !== "string" || body.length > 20_000) return json({ error: "bad" }, 400);
      if (body) this.live.set(dev, { body, at: Date.now() });
      else this.live.delete(dev);
      this.liveVersion += 1;
      this.wake();
      return json({ ok: true });
    }
    if (path === "/v1/reset" && request.method === "POST") {
      for (const table of ["kv", "item", "blob"]) this.q(`DELETE FROM ${table}`);
      this.live.clear();
      this.wake();
      return json({ ok: true });
    }
    const blob = path.match(/^\/v1\/blob\/([A-Za-z0-9_-]{16,64})(?:\/(\d{1,4})(?:\/(\d{1,4}))?)?$/);
    if (blob) return this.blob(request, blob[1], blob[2], blob[3]);
    return json({ error: "not_found" }, 404);
  }

  push({ dev, items }) {
    if (!ID.test(dev ?? "") || !Array.isArray(items) || items.length > MAX_ITEMS) return json({ error: "bad" }, 400);
    for (const it of items) {
      if (!ID.test(it?.id ?? "")) return json({ error: "bad" }, 400);
      if (!it.del && (typeof it.body !== "string" || it.body.length > MAX_ITEM)) return json({ error: "too_big", id: it.id }, 413);
    }
    let seq = this.seq;
    const start = seq;
    const done = [];
    const stale = [];
    for (const it of items) {
      if (it.del) {
        this.q("DELETE FROM item WHERE id = ?", it.id);
        done.push({ id: it.id, seq });
        continue;
      }
      // 别的设备在你上次看过之后改过它：先别盖掉，把那边的给这台，合并好再发
      const old = this.q("SELECT seq, dev, body FROM item WHERE id = ?", it.id)[0];
      if (old && Number(old.seq) > Number(it.base ?? 0) && old.dev !== dev) {
        stale.push({ id: it.id, seq: Number(old.seq), body: old.body });
        continue;
      }
      seq += 1;
      this.q(
        "INSERT INTO item(id, seq, dev, body) VALUES(?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET seq = excluded.seq, dev = excluded.dev, body = excluded.body",
        it.id, seq, dev, it.body,
      );
      done.push({ id: it.id, seq });
    }
    if (seq !== start) {
      this.set("seq", seq);
      this.wake();
    }
    return json({ done, stale, seq });
  }

  async pull(params, signal) {
    const dev = params.get("dev") ?? "";
    if (!ID.test(dev)) return json({ error: "bad" }, 400);
    const since = Math.max(0, Number(params.get("since")) || 0);
    const liveSeen = Number(params.get("live")) || 0;
    const until = Date.now() + Math.min(this.maxWaitMs, Math.max(0, Number(params.get("wait")) || 0) * 1000);
    for (;;) {
      if (!this.get("token")) return json({ error: "empty" }, 404);
      const latest = this.seq;
      const items = [];
      let size = 0;
      let seen = since;
      let more = false;
      while (seen < latest && !more) {
        const rows = this.q("SELECT id, seq, dev, body FROM item WHERE seq > ? ORDER BY seq LIMIT 100", seen);
        if (!rows.length) break;
        for (const row of rows) {
          if (items.length >= MAX_ITEMS || (items.length && size + row.body.length > PAGE_BYTES)) {
            more = true;
            break;
          }
          seen = Number(row.seq);
          if (row.dev === dev && !params.has("all")) continue;
          items.push({ id: row.id, seq: Number(row.seq), body: row.body });
          size += row.body.length;
        }
      }
      const live = liveSeen !== this.liveVersion;
      const left = until - Date.now();
      if (items.length || live || left <= 0 || signal?.aborted) {
        return json({
          items,
          seq: more ? seen : latest,
          more,
          born: this.get("born"),
          now: Date.now(),
          liveVersion: this.liveVersion,
          live: [...this.live].filter(([who]) => who !== dev).map(([, one]) => one),
        });
      }
      await this.wait(left, signal);
    }
  }

  async blob(request, id, n, total) {
    if (request.method === "GET" && n === undefined) {
      const rows = this.q("SELECT n, total FROM blob WHERE id = ?", id);
      return json({ have: rows.map((r) => Number(r.n)), total: Number(rows[0]?.total ?? 0) });
    }
    if (request.method === "GET") {
      const row = this.q("SELECT data FROM blob WHERE id = ? AND n = ?", id, Number(n))[0];
      if (!row) return json({ error: "gone" }, 404);
      return new Response(row.data, { headers: { "content-type": "application/octet-stream" } });
    }
    if (request.method === "PUT" && total !== undefined && Number(n) < Number(total)) {
      const data = await request.arrayBuffer();
      if (!data.byteLength || data.byteLength > MAX_CHUNK) return json({ error: "too_big" }, 413);
      if (!this.q("SELECT 1 AS ok FROM blob WHERE id = ? AND n = ?", id, Number(n)).length) {
        this.q("INSERT INTO blob(id, n, total, at, data) VALUES(?, ?, ?, ?, ?)", id, Number(n), Number(total), Date.now(), new Uint8Array(data));
        this.set("blob_bytes", Number(this.get("blob_bytes") ?? 0) + data.byteLength);
        this.dropOldFiles(id);
      }
      return json({ ok: true });
    }
    return json({ error: "bad" }, 400);
  }

  /** 图片文件放满了，从最早的开始清。消息本身不清，原文件还在发出的那台上 */
  dropOldFiles(keep) {
    let used = Number(this.get("blob_bytes") ?? 0);
    while (used > this.maxBlobBytes) {
      const oldest = this.q("SELECT id FROM blob WHERE id <> ? ORDER BY at LIMIT 1", keep)[0];
      if (!oldest) break;
      used -= Number(this.q("SELECT SUM(LENGTH(data)) AS size FROM blob WHERE id = ?", oldest.id)[0].size);
      this.q("DELETE FROM blob WHERE id = ?", oldest.id);
      this.set("blob_bytes", used);
    }
  }
}

/** Cloudflare 上的那个「房间」，整个中转只有一个 */
export class YizhuoRelay {
  constructor(state) {
    this.room = new RelayRoom((sql, ...params) => state.storage.sql.exec(sql, ...params).toArray());
  }

  fetch(request) {
    return this.room.fetch(request);
  }
}

export default {
  fetch(request, env) {
    return env.ROOM.get(env.ROOM.idFromName("one")).fetch(request);
  },
};
