// 群发：同一句话发给好几个号，排着队一个一个来。这里只管先后和快慢，画面在 main.ts
import type { ProviderId } from "./types";

export type BlastTarget = {
  providerId: ProviderId;
  uuid: string;
  state: "wait" | "sending" | "sent" | "failed";
  /** 在它私聊里的那条回答，补发时接着用，不会多出一句一样的问话 */
  msgId?: string;
  error?: string;
};

export type BlastJob = {
  text: string;
  targets: BlastTarget[];
  running: boolean;
  stop: boolean;
  /** 对方说太频繁，等到这个时候再发下一个 */
  waitUntil: number;
};

export type BlastDeps = {
  /** 现在还能不能发，不能就说为什么 */
  blocked(target: BlastTarget): string;
  /** 发出去，拿回那条回答的 id */
  send(target: BlastTarget, text: string): Promise<string>;
  /** 那条回答走到哪了 */
  look(target: BlastTarget): { state: "pending" | "going" | "failed"; error?: string };
  busy(error: string): boolean;
  changed(): void;
  sleep(ms: number): Promise<void>;
  now(): number;
};

/** 连上最多等这么久，还没动静就先发下一个，它自己接着连 */
const CONNECT_AT_MOST = 25_000;
const GAP = 3_500;
const GAP_OTHER = 900;
const COOL = [30_000, 60_000, 120_000];

export function newBlast(text: string, keys: Array<{ providerId: ProviderId; uuid: string }>): BlastJob {
  return { text, targets: keys.map((k) => ({ providerId: k.providerId, uuid: k.uuid, state: "wait" })), running: false, stop: false, waitUntil: 0 };
}

/** 没发成的和没轮到的，重新排队。已经发出去的不动 */
export function requeue(job: BlastJob, again: (target: BlastTarget) => boolean): number {
  let count = 0;
  for (const target of job.targets) {
    if (target.state !== "wait" && !again(target)) continue;
    target.state = "wait";
    target.error = undefined;
    count += 1;
  }
  return count;
}

export async function runBlast(job: BlastJob, deps: BlastDeps): Promise<void> {
  if (job.running) return;
  job.running = true;
  job.stop = false;
  let strikes = 0;
  // 等的时候也能停下
  const pause = async (ms: number) => {
    const until = deps.now() + ms;
    while (!job.stop && deps.now() < until) await deps.sleep(Math.min(250, Math.max(1, until - deps.now())));
  };
  try {
    for (;;) {
      const target = job.targets.find((x) => x.state === "wait");
      if (!target || job.stop) break;
      const why = deps.blocked(target);
      if (why) {
        target.state = "failed";
        target.error = why;
        deps.changed();
        continue;
      }
      target.state = "sending";
      deps.changed();
      try {
        target.msgId = await deps.send(target, job.text);
        const until = deps.now() + CONNECT_AT_MOST;
        let seen = deps.look(target);
        // 停下只管后面的，这一个已经发了就看完它
        while (seen.state === "pending" && deps.now() < until) {
          await deps.sleep(400);
          seen = deps.look(target);
        }
        target.state = seen.state === "failed" ? "failed" : "sent";
        target.error = seen.error;
      } catch (err) {
        target.state = "failed";
        target.error = String(err);
      }
      deps.changed();
      const next = job.targets.find((x) => x.state === "wait");
      if (!next || job.stop) continue;
      const same = next.providerId === target.providerId;
      if (target.state === "failed" && target.error && deps.busy(target.error) && same) {
        const ms = COOL[Math.min(strikes, COOL.length - 1)];
        strikes += 1;
        job.waitUntil = deps.now() + ms;
        deps.changed();
        await pause(ms);
        job.waitUntil = 0;
      } else {
        await pause(same ? GAP : GAP_OTHER);
      }
    }
  } finally {
    job.running = false;
    job.waitUntil = 0;
    deps.changed();
  }
}
