# 只跑头像那一段：去掉前面和后面的，其余原样
s=open('scripts/mobile-android-e2e.mjs').read()
i=s.index('// 1. 给人装的包'); j=s.index('// 2. 带调试口的包'); s=s[:i]+s[j:]
i=s.index('  await click("#settings-btn"); shot("b03-settings");'); j=s.index('  const fill = (sel, value)'); s=s[:i]+s[j:]
i=s.index('  // 1. 同一个 WiFi：脚本装成电脑'); j=s.index('  // 1b. 头像')
keep=[l for l in s[i:j].split('\n') if l.strip().startswith(('const cookie','const pair'))]
s=s[:i]+'\n'.join(keep)+'\n'+s[j:]
i=s.index('  // 2. 走自己的中转'); j=s.index('} catch (e) {'); s=s[:i]+s[j:]
say='  await den.pc.direct("muse", uid(1), "topic-face", { text: "帮我想三个标题", at: Date.now() - 60000 });\n  await den.pc.direct("muse", uid(1), "topic-face", { role: "assistant", by: { providerId: "muse", uuid: uid(1) }, name: "工作号", text: "1. 开会不用记笔记了\\n2. 录音三分钟变成稿\\n3. 新手也会的语音转文字", at: Date.now() - 50000 });\n'
direct='  await click(`[data-chat-entry-id="acc:muse:${uid(1)}"]`);\n  await all("私聊里的回答", ".group-msg.assistant img", 1);\n  await sleep(1000); shot("f4-direct");\n  await back();\n'
s=s.replace('  await click("#mobile-quick-menu-btn"); await click(\'.mobile-quick-menu [data-lite-do="sync-open"]\');\n  await click(".lite-sync-card .lite-more summary");\n  await fill("#lite-sync-code", den', say+'  await click("#mobile-quick-menu-btn"); await click(\'.mobile-quick-menu [data-lite-do="sync-open"]\');\n  await click(".lite-sync-card .lite-more summary");\n  await fill("#lite-sync-code", den')
# 私聊要登录着才看得到：断开 443，在库里把假号改成登录着，再开
fake="""  const adbd = async (mode) => { spawnSync("adb", [mode]); await sleep(4000); spawnSync("adb", ["wait-for-device"]); };
  await adbd("root");
  for (const t of ["iptables", "ip6tables"]) for (const p of ["tcp", "udp"]) sh(`${t} -I OUTPUT -p ${p} --dport 443 -j REJECT`);
  sh(`am force-stop ${PKG}`); await sleep(2000);
  const db = sh(`find /data/data/${PKG} -name accounts.db`); console.log("库", db);
  console.log(sh(`sqlite3 ${db} "UPDATE accounts SET payload=json_set(payload,'$.authState','authenticated','$.lightweightChat',json('true'))"; sqlite3 ${db} "SELECT json_extract(payload,'$.alias'),json_extract(payload,'$.authState') FROM accounts" 2>&1`));
  sh(`chown -R $(stat -c %u /data/data/${PKG}) /data/data/${PKG}; restorecon -R /data/data/${PKG}`);
  start(); await sleep(15000); await connect(isApp); shot("f1b-list");
"""
s=s.replace('  // 收尾\n', fake+direct+'  // 收尾\n')
assert 'topic-face' in s and 'f4-direct' in s
open('scripts/faces.mjs','w').write(s)
