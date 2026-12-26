s=open('scripts/mobile-android-e2e.mjs').read()
i=s.index('// 1. 给人装的包'); j=s.index('// 2. 带调试口的包'); s=s[:i]+s[j:]
i=s.index('  await click("#settings-btn"); shot("b03-settings");'); j=s.index('  // 连电脑：中转起在打包机上'); s=s[:i]+s[j:]
open('scripts/mobile-android-e2e.mjs','w').write(s)
