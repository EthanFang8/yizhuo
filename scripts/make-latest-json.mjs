// 生成 latest.json：一桌靠它知道有没有新版、改了什么、安装包的校验值。
// 用法：node scripts/make-latest-json.mjs <安装包> <版本号> <标签> <输出文件>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [exe, version, tag, out] = process.argv.slice(2);
if (!exe || !version || !tag || !out) throw new Error("缺少参数");

const releaseNotes = readFileSync(new URL("../docs/release-notes.md", import.meta.url), "utf8");
const section = releaseNotes.replace(/\r/g, "").match(/\*\*这一版改了什么\*\*\n+([\s\S]*?)(?=\n\*\*|$)/);
if (!section) throw new Error("docs/release-notes.md 里没有「这一版改了什么」");
const notes = section[1].replace(/\*\*|`/g, "").replace(/^- /gm, "• ").trim();

const file = readFileSync(exe);
const filename = basename(exe);
const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    windows: {
      url: `https://github.com/EthanFang8/yizhuo/releases/download/${tag}/${filename}`,
      sha256: createHash("sha256").update(file).digest("hex"),
      filename,
      size: file.length,
    },
  },
};
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
