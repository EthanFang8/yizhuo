// 界面要用的命令都得放行，漏一个，那个按钮点了就没反应（「导出日志」就这么坏过）。
import { readFileSync } from "node:fs";
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
// 一桌没有的功能，界面里留着调用，但走不到
const unused = ["submit_diagnostic_report", "get_desktop_queue_status"];
const allowed = new Set([...read("src-tauri/capabilities/manager.json").matchAll(/"allow-([a-z0-9-]+)"/g)].map((m) => m[1].replaceAll("-", "_")));
const listed = new Set([...read("src-tauri/build.rs").matchAll(/^\s+"(\w+)",$/gm)].map((m) => m[1]));
const used = new Set([...read("src/main.ts").matchAll(/(?:invoke(?:<[^>]*>+)?|callCommand|runLiteSync)\(\s*"(\w+)"/g)].map((m) => m[1]));
const missing = [...used].filter((c) => !unused.includes(c) && !(allowed.has(c) && listed.has(c)));
if (used.size < 100) throw new Error("没读出界面用了哪些命令");
if (missing.length) {
  console.log(`::error title=命令没放行::${missing.join("、")}。要加进 src-tauri/build.rs 和 src-tauri/capabilities/manager.json`);
  process.exit(1);
}
console.log(`界面用到的 ${used.size} 个命令都放行了`);
