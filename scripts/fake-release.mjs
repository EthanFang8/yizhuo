// 打包机上冒充 github.com 的发布页。模式写在文件里：nomac（没有 Mac 包）、bad（校验值不对）、good。
// 用法：node scripts/fake-release.mjs <更新包> <证书> <私钥> <模式文件>
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { basename } from "node:path";

const [archive, cert, key, modeFile] = process.argv.slice(2);
const bytes = readFileSync(archive);
const filename = basename(archive);
createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
  const mode = readFileSync(modeFile, "utf8").trim();
  console.log(mode, req.url);
  if (req.url.endsWith("/latest.json")) {
    const sha256 = mode === "bad" ? "0".repeat(64) : createHash("sha256").update(bytes).digest("hex");
    const url = `https://github.com/EthanFang8/yizhuo/releases/download/v99.0.0/${filename}`;
    const platforms = mode === "nomac" ? {} : { macos: { url, sha256, filename, size: bytes.length } };
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ version: "99.0.0", notes: "• 这是更新测试", platforms }));
  }
  if (req.url.endsWith(filename)) {
    res.setHeader("content-length", bytes.length);
    return res.end(bytes);
  }
  res.statusCode = 503;
  res.end();
}).listen(443, "127.0.0.1", () => console.log("ready"));
