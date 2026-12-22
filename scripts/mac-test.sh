#!/bin/bash
# 在打包机上像用户一样走一遍：装、打开、看界面、关窗再打开、在软件里更新。
set -uo pipefail
shots="$PWD/shots"; mkdir -p "$shots" test-tmp
app="/Applications/一桌.app"
data="$HOME/Library/Application Support/com.ethanfang.yizhuo"
note() { echo "::notice title=mac test ($(sw_vers -productVersion) $(uname -m))::$*"; }
fail() { shot fail; ./test-tmp/ui tree | head -150; echo "::error title=mac test ($(sw_vers -productVersion) $(uname -m))::$*"; exit 1; }
shot() { screencapture -x "$shots/$1.png" || true; }
# 结束时把截图缩小后写进日志，看日志就能看到界面
dump() {
  for f in "$shots"/*.png; do
    sips -Z 1300 -s format jpeg -s formatOptions 60 "$f" --out test-tmp/s.jpg >/dev/null 2>&1 || continue
    base64 -i test-tmp/s.jpg | tr -d '\n' | fold -w 4000 | sed "s/^/IMG:$(basename "$f" .png):/"; echo
  done
}
trap dump EXIT
ui() { ./test-tmp/ui "$@"; }
pid() { pgrep -x yizhuo | head -1; }
# 打包机是英文系统，换成中文，和朋友看到的一样
defaults write -g AppleLanguages -array zh-Hans-CN en-US
killall Dock 2>/dev/null
swiftc -O scripts/mac-ui.swift -o test-tmp/ui || exit 1

# 1. 从 dmg 装
dmg=$(ls out/*_mac.dmg)
hdiutil attach "$dmg" -nobrowse -mountpoint test-tmp/dmg >/dev/null || fail "dmg 打不开"
ls test-tmp/dmg
ditto "test-tmp/dmg/一桌.app" "$app" || fail "装不进应用程序"
hdiutil detach test-tmp/dmg >/dev/null
codesign --verify --deep --strict "$app" || fail "签名不完整，会被系统说成已损坏"

# 2. 从网上下载的文件会带隔离标记，看系统拦的是「无法验证」还是「已损坏」
spctl --status
xattr -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;" "$app"
note "系统拦截的判定：$(spctl -a -vv "$app" 2>&1 | tr '\n' ' ')"
(open "$app" 2>&1 || true) | head -3 &
sleep 12
shot 0-first-open-blocked
killall CoreServicesUIAgent 2>/dev/null
pkill -x yizhuo; sleep 2
xattr -dr com.apple.quarantine "$app"

# 3. 打开，看界面
open "$app" || fail "打不开"
ui text 设置 60 || fail "60 秒内没有看到主界面"
sleep 5
[ -n "$(pid)" ] || fail "打开后自己退了"
ui tree > "$shots/tree-main.txt"
shot 1-main
note "打开正常。对外连接：$(lsof -nP -a -p "$(pid)" -i 2>/dev/null | awk 'NR>1{print $9}' | grep -v 127.0.0.1 | sort -u | xargs)"
grep -q "从叠号搬" "$shots/tree-main.txt" && fail "公开版出现了搬账号入口"

ui press 设置 && ui press 关于与反馈 10 && sleep 1 && shot 1b-about
ui press 关闭 5 || ui press 完成 5 || osascript -e 'tell application "System Events" to key code 53'
sleep 1
ui press 建群 5 && sleep 1 && shot 1c-plus-menu
ui press 添加账号 10 && sleep 2 && shot 1d-add-account
ui tree > "$shots/tree-add.txt"; cat "$shots/tree-add.txt" | tail -60
osascript -e 'tell application "System Events" to key code 53'; sleep 1
# 先把系统那个拦截提示关掉，免得挡住界面；再看 Muse 的登录页能不能在软件里打开
pkill -x CoreServicesUIAgent; pkill -f 'open /Applications/一桌.app'
ui press "新增 Muse" 5 && ui press 创建并打开 10 && sleep 25 && shot 1e-muse-login

# 4. 关窗后留在后台，再点图标能回来
first=$(pid)
osascript -e 'tell application "System Events" to tell process "yizhuo" to keystroke "w" using command down' || true
sleep 3
shot 2-closed
note "按 ⌘W 后：窗口 $(ui window) 个，进程 $([ "$(pid)" = "$first" ] && echo 还在 || echo 没了)"
open "$app"; ui text 设置 30 || fail "关掉窗口后打不回来"

# 5. 加 Claude，建群，发一句，收到回答
if [ -f scripts/claude-e2e.mjs ]; then bash scripts/mac-claude-test.sh || fail "Claude 群聊测试没通过"; fi

# 6. 在软件里更新
bash scripts/mac-update-test.sh || fail "更新测试没通过"
