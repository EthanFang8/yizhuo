# 只跑头像那一段：去掉前面和后面的，其余原样
s=open('scripts/mobile-android-e2e.mjs').read()
i=s.index('// 1. 给人装的包'); j=s.index('// 2. 带调试口的包'); s=s[:i]+s[j:]
i=s.index('  await click("#settings-btn"); shot("b03-settings");'); j=s.index('  const fill = (sel, value)'); s=s[:i]+s[j:]
i=s.index('  // 1. 同一个 WiFi：脚本装成电脑'); j=s.index('  // 1b. 头像四处')
keep=[l for l in s[i:j].split('\n') if l.strip().startswith(('const cookie','const pair'))]
s=s[:i]+'\n'.join(keep)+'\n'+s[j:]
i=s.index('  // 2. 走自己的中转'); j=s.index('} catch (e) {'); s=s[:i]+s[j:]
open('scripts/faces.mjs','w').write(s)
