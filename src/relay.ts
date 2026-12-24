// 一桌：把贴进来的脚本拆成一段一段

const NUM = "[0-9０-９一二三四五六七八九十百两]+";
// 第 3 段、镜头 3、Shot 3
const NAMED = new RegExp(
  `^[\\s#*>\\-•【\\[]*(?:第\\s*${NUM}\\s*(?:[段镜幕条场]|个?镜头)|(?:分镜头?|镜头|片段|段落)\\s*${NUM}|(?:shot|scene|clip|part)\\s*#?[0-9]+)[\\s*】\\]]*(?:[:：.、，,)）\\-—|]+[\\s*]*)?`,
  "i"
);
// 3. 或 3、或 (3)
const NUMBERED = /^[\s*>]*[(（]?[0-9]{1,3}(?:[.、．:：)）](?![0-9]))[\s*]*/;

export interface RelayScript {
  /** 第一段之前写的话，当成每一段都要照着的要求 */
  intro: string;
  steps: string[];
}

export function splitRelayScript(text: string): RelayScript {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (const label of [NAMED, NUMBERED]) {
    if (lines.filter((line) => label.test(line)).length < 2) continue;
    const intro: string[] = [];
    const steps: string[][] = [];
    for (const line of lines) {
      if (label.test(line)) steps.push([line.replace(label, "")]);
      else (steps[steps.length - 1] ?? intro).push(line);
    }
    return { intro: intro.join("\n").trim(), steps: steps.map((s) => s.join("\n").trim()).filter(Boolean) };
  }
  const blocks = text.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n+/).map((s) => s.trim()).filter(Boolean);
  if (blocks.length > 1) return { intro: "", steps: blocks };
  return { intro: "", steps: lines.map((s) => s.trim()).filter(Boolean) };
}
