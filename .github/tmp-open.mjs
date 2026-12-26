import { execFileSync } from "node:child_process"; import { readdirSync } from "node:fs"; import { setTimeout as sleep } from "node:timers/promises";
const adb = (...a) => execFileSync("adb", a, { maxBuffer: 1 << 28 }); const sh = (c) => { try { return String(adb("shell", c)).trim(); } catch { return ""; } };
const P = "com.ethanfang.yizhuo", apk = "apk/" + readdirSync("apk").find((f) => f.includes("x86_64"));
let bad = 0;
for (let i = 1; i <= 12; i++) {
  sh("logcat -c"); adb("install", "-r", apk); sh(`pm grant ${P} android.permission.POST_NOTIFICATIONS`); sh(`am start -n ${P}/.MainActivity`); await sleep(20000);
  const pid = sh(`pidof ${P}`), why = sh(`dumpsys activity exit-info ${P}`).match(/process=com\.ethanfang\.yizhuo reason=.*/)?.[0] ?? "";
  console.log(i, pid ? "开着" : "退出了", why);
  if (!pid) { bad++; console.log(sh(`logcat -d -v brief | grep -iE "yizhuo|AndroidRuntime|DEBUG|libc |SIG|died|gms" | grep -v "^[VD]/" | cut -c1-240 | tail -50`)); }
  sh(`am force-stop ${P}`); if (i % 3 === 0) adb("uninstall", P);
}
console.log("退出", bad);
