// 往已有的 latest.json 里加上 Mac 的更新包，Windows 那一段原样保留。
// 用法：node scripts/add-mac-to-latest.mjs <latest.json> <更新包 .app.tar.gz> <标签>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [manifestPath, archive, tag] = process.argv.slice(2);
if (!manifestPath || !archive || !tag) throw new Error("缺少参数");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
if (`v${manifest.version}` !== tag) throw new Error(`latest.json 是 ${manifest.version}，标签是 ${tag}`);
const file = readFileSync(archive);
const filename = basename(archive);
manifest.platforms.macos = {
  url: `https://github.com/EthanFang8/yizhuo/releases/download/${tag}/${filename}`,
  sha256: createHash("sha256").update(file).digest("hex"),
  filename,
  size: file.length,
};
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
