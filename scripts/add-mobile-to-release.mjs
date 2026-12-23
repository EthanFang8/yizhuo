// 往已有的 latest.json 和发布页说明里加上手机的部分，电脑的部分原样保留；重复跑也没关系。
// 用法：node scripts/add-mobile-to-release.mjs <latest.json> <说明.md> <安卓包> <iPhone 包> <标签>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [manifestPath, notesPath, apk, ipa, tag] = process.argv.slice(2);
if (!tag) throw new Error("缺少参数");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
if (`v${manifest.version}` !== tag) throw new Error(`latest.json 是 ${manifest.version}，标签是 ${tag}`);
for (const [platform, path] of [["android", apk], ["ios", ipa]]) {
  const file = readFileSync(path);
  const filename = basename(path);
  manifest.platforms[platform] = {
    url: `https://github.com/EthanFang8/yizhuo/releases/download/${tag}/${filename}`,
    sha256: createHash("sha256").update(file).digest("hex"),
    filename,
    size: file.length,
  };
}
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

const body = readFileSync(notesPath, "utf8").replace(/\r/g, "");
if (!body.includes("**安卓测试版怎么装**")) {
  const section = readFileSync(new URL("../docs/mobile-release-section.md", import.meta.url), "utf8")
    .replaceAll("{版本}", manifest.version).trim();
  const before = "**试用前请知道**";
  writeFileSync(notesPath, body.includes(before)
    ? body.replace(before, () => `${section}\n\n${before}`)
    : `${body.trimEnd()}\n\n${section}\n`);
}
