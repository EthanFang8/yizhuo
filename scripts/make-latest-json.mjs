// 生成 latest.json：一桌靠它知道有没有新版、改了什么、安装包的校验值。
// 用法：node scripts/make-latest-json.mjs <安装包> <版本号> <标签> <输出文件>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [exe, version, tag, out] = process.argv.slice(2);
if (!exe || !version || !tag || !out) throw new Error("缺少参数");

// 自用版可以在 docs/self-use-notes.md 里另写一份；第一行的版本号对不上时不用，免得把旧的带进下一版
const readDoc = (name) => readFileSync(new URL(`../docs/${name}`, import.meta.url), "utf8");
const ownNotes = tag === "self-use-latest" ? readDoc("self-use-notes.md") : "";
const notesText = ownNotes.split(/\r?\n/)[0].trim() === version ? ownNotes : readDoc("release-notes.md");
const section = (title) => {
  const found = notesText.replace(/\r/g, "").match(new RegExp(`\\*\\*${title}\\*\\*\\n+([\\s\\S]*?)(?=\\n\\*\\*|$)`));
  return found?.[1].replace(/\*\*|`/g, "").replace(/^- /gm, "• ").trim();
};
const chinese = section("这一版改了什么");
if (!chinese) throw new Error("版本说明里没有「这一版改了什么」");
const english = section("English");
if (!english) throw new Error("版本说明里没有「English」");
// 软件按「English」这一行分开，只显示用户那种语言；0.1.5 和更早的版本会两段都显示
const notes = `${chinese}\n\nEnglish\n${english}`;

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
