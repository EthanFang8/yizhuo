// iPhone 网页里问 Muse 额度那一段，拿假的官网页面跑一遍。不联网，不用真号：node scripts/ios-quota.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const swift = readFileSync(new URL("../src-tauri/plugins/account-session/ios/Sources/AccountWebViewController.swift", import.meta.url), "utf8");
const script = (name) => swift.split(`static let ${name} = #"""\n`)[1].split('\n"""#')[0];
const [hook, probe] = [script("hookInitScript"), script("identityProbeJs")];
const ACTION = "ab".repeat(21);

function page({ answer, lazy = false }) {
  const asked = [];
  const store = () => {
    const kept = new Map();
    return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
  };
  const composer = { getBoundingClientRect: () => ({ width: 300 }) };
  const src = `(0,x.createServerReference)("${ACTION}",a.callServer,void 0,a.find,"fetchSubscriptionAction")`;
  const callServer = async (id, args) => (asked.push(id), assert.equal(args[0].includeAgreement, true), answer(asked.length));
  const ctx = { c: new Map([[1, { exports: {} }], [2, { exports: { callServer } }]]), A: async (id) => (assert.equal(id, 77), win.TURBOPACK.push(["chunk", 5, vm.runInContext(`(function(x,a){ ${src} })`, win)])) };
  const mods = new Map();
  const win = {
    console, URL, Date, JSON, Math, Promise, setTimeout, WebSocket: undefined, XMLHttpRequest: undefined,
    location: { protocol: "https:", hostname: "muse.ai", origin: "https://muse.ai", pathname: "/" },
    localStorage: store(), sessionStorage: store(),
    document: {
      readyState: "complete", cookie: "", activeElement: null, body: { innerText: "" }, title: "", addEventListener() {},
      querySelectorAll: (q) => (q.startsWith("script") ? [{ src: "https://muse.ai/_next/static/a.js" }] : q.startsWith("textarea") ? [composer] : []),
      querySelector: () => null,
    },
    fetch: async () => ({ ok: true, status: 200, headers: new Map(), clone: () => ({ text: async () => "" }), text: async () => (lazy ? "n.A(77).then(({preloadHatchSettingsData:e})=>e())" : src) }),
    TURBOPACK: {
      push: ([, a, b]) => {
        if (typeof b === "function" && a === 999999991) mods.set(a, b);
        for (const id of a?.runtimeModuleIds ?? []) mods.get(id)(ctx);
      },
    },
  };
  win.window = win.top = win.globalThis = win;
  vm.createContext(win);
  vm.runInContext(hook, win);
  const look = async () => {
    const seen = JSON.parse(vm.runInContext(probe, win));
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r));
    return seen;
  };
  return { win, look, asked };
}

const real = {
  subscription: {
    subscriptionType: "FREE", topupBalance: 77, topupTotal: 100,
    usage: { state: "LIMITED", percentUsed: 36.2, resetsAt: Date.UTC(2027, 0, 2, 12) / 1000 },
  },
};

for (const lazy of [false, true]) {
  const { look, asked } = page({ answer: () => real, lazy });
  await look();
  const seen = await look();
  assert.equal(seen.auth, true);
  assert.deepEqual([seen.quotaPct, seen.quotaDetail.planUsedPercent, seen.quotaDetail.extraUsedPercent], [64, 36, 23]);
  assert.match(seen.quotaDetail.planSubtext, /1月[123]日重置/);
  await look();
  assert.deepEqual(asked, [ACTION], "问到了就不接着问");
}

// 官网说太频繁：越等越久，不一直敲门；好了以后照样问得到
const { win, look, asked } = page({ answer: (n) => { if (n < 3) throw new Error("429"); return real; } });
await look();
await look();
assert.equal(asked.length, 1);
let now = Date.now();
win.Date = class extends Date { static now() { return now; } };
now += 31_000;
await look();
now += 31_000;
await look();
assert.equal(asked.length, 2, "第二次没问成，要等一分钟");
now += 31_000;
await look();
assert.equal((await look()).quotaDetail.planUsedPercent, 36);
console.log("iPhone 网页里问额度：都对");
