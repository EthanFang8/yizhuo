// 在发布页说明里加上 Mac 的安装步骤，已经有了就不动。用法：node scripts/add-mac-notes.mjs <说明.md> <版本号>
import { readFileSync, writeFileSync } from "node:fs";

const [path, version] = process.argv.slice(2);
let body = readFileSync(path, "utf8").replace(/\r/g, "");
if (!body.includes("**Mac 测试版怎么装**")) {
  const section = readFileSync(new URL("../docs/mac-release-section.md", import.meta.url), "utf8")
    .replaceAll("{版本}", version).trim();
  const before = "**试用前请知道**";
  body = body.replace("**怎么装**", "**Windows 怎么装**");
  body = body.includes(before) ? body.replace(before, () => `${section}\n\n${before}`) : `${body.trimEnd()}\n\n${section}\n`;
  writeFileSync(path, body);
}
