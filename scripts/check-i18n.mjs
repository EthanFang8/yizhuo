// 查漏翻：新加的中文有没有英文，系统通知有没有繁体，有没有忘了包 t() 的字。
// 用法：node scripts/check-i18n.mjs（要先 npm ci）。有漏的会列出来并以 1 退出。
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const CJK = /[\u3400-\u9fff]/;
const read = (file) => readFileSync(file, "utf8");
const files = (dir, ext) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(ext)).map((f) => join(dir, f));
const parse = (file) => ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
const problems = [];
const report = (file, line, what, text) => problems.push(`${file}:${line}  ${what}：${text.replace(/\s+/g, " ").slice(0, 80)}`);

// irm | iex 会把 UTF-8 BOM 当作 PowerShell 命令的一部分。
if (read("scripts/install.ps1").startsWith("\uFEFF")) {
  console.error("scripts/install.ps1:1  发现 UTF-8 BOM，请另存为 UTF-8 无 BOM");
  process.exit(1);
}

// 从语言文件里取出「原文: 译文」
function table(file) {
  const out = new Map();
  const visit = (node) => {
    if (ts.isPropertyAssignment(node) && ts.isStringLiteralLike(node.initializer)) out.set(node.name.text, node.initializer.text);
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  return out;
}
const english = table("src/locales/en.ts");
const slots = (text) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort().join();
for (const file of ["src/locales/en.ts", "src/locales/en-backend.ts"]) {
  for (const [source, message] of table(file)) {
    if (slots(source) !== slots(message)) report(file, 0, "{0} 对不上", source);
  }
}

// 不给人看，或叠号留下、一桌里打不开的中文
const NOT_SHOWN = [
  "简体中文", "繁體中文", "一桌", "全体", "全體成員", "全體", "所有人", "耗尽", // 语言名、名字、比对用
  "方案初稿", "交叉评审", "综合定稿", "指挥拆解", "指挥派单", "指挥汇总", // 后端给的步骤名，比对用
  "--- 第", "页 ---", "...（PDF 共", "页，已提取前", "页）", "本地大文件路径：", "你好，请简短自我介绍", // 发给 AI 的
  "一二三四五六七八九十百两", "(?:第", "段镜幕条场", // 拆脚本时认的字
  "统一使用简体中文回复", "分析技术方案时", "若共享上下文或前序", "请帮我设计一个一桌", "{\"name\":\"工作流", "我的需求是：",
  "感谢每一位赞赏", "排名不分先后", "福利", "福利推荐", "合作推荐", "合作伙伴", "（点击复制路径/链接）", "AI 生成工作流",
];
const hidden = (text) => NOT_SHOWN.some((known) => (known.length > 3 ? text.includes(known) : text.trim() === known));

for (const file of files("src", ".ts").filter((f) => !/locales|i18n\.ts/.test(f))) {
  const source = parse(file);
  const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const literals = (node, found) => {
    if (ts.isStringLiteralLike(node)) found(node);
    else ts.forEachChild(node, (child) => literals(child, found));
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^(t|tHtml|tBackend)$/.test(node.expression.text)) {
      const [first, ...rest] = node.arguments;
      if (first && node.expression.text !== "tBackend") {
        literals(first, (lit) => {
          if (CJK.test(lit.text) && !english.has(lit.text)) report(file, lineOf(lit), "没有英文", lit.text);
        });
      }
      return rest.forEach(visit);
    }
    const text = ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? node.text : "";
    if (CJK.test(text) && !english.has(text) && !hidden(text)) report(file, lineOf(node), "没有包 t()", text);
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const nativeTraditional = read("src-tauri/src/ui_text.rs");
for (const file of files("src-tauri/src", ".rs")) {
  const source = read(file);
  for (const match of source.matchAll(/notification_text\(\s*"([^"]+)"/g)) {
    if (!nativeTraditional.includes(`"${match[1]}" =>`)) {
      report(file, source.slice(0, match.index).split("\n").length, "通知没有繁体，补进 ui_text.rs", match[1]);
    }
  }
}

if (problems.length > 0) {
  console.log(problems.join("\n"));
  console.log(`::error title=漏翻::${problems.length} 处。英文补在 src/locales/en.ts，繁体由 zh-TW.ts 的词表自动转`);
  process.exit(1);
}
console.log(`没有漏翻：${english.size} 条界面文字都有英文，通知都有繁体`);
