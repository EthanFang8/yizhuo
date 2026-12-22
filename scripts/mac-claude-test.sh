#!/bin/bash
# 由 mac-test.sh 调用：没装 → 装了没登录 → 可以用了 → 建群 → 发一句 → 收到回答。服务器是冒充的，不耗额度。
set -uo pipefail
t="$PWD/test-tmp"; app="/Applications/一桌.app"; shots="$PWD/shots"
ui() { "$t/ui" "$@"; }
shot() { sleep 1; screencapture -x "$shots/$1.png"; }
bad() { echo "没通过：$*"; cat "$t/claude.log" 2>/dev/null; shot claude-failed; exit 1; }
restart() { pkill -x yizhuo; sleep 3; open "$app"; ui text 设置 60 || bad "重开后没有主界面"; }

if [ ! -e "$HOME/.local/bin/claude" ]; then
  ui press 加账号或建群 10 && ui press "加 Claude" 10 || bad "菜单里没有加 Claude"
  ui text 先装一下 60 || bad "没装时没有提示"
  ui text claude.ai/install.sh 5 || bad "没装时没写 Mac 的安装命令"
  shot 7-claude-not-installed
  # 就用窗口里写给用户的那条官方命令装
  curl -fsSL https://claude.ai/install.sh | bash || bad "Claude Code 没装上"
  ls -la "$HOME/.local/bin/claude"; "$HOME/.local/bin/claude" auth status
  ui press 再检查一次 10; ui text 还没登录 90 || bad "装好没登录时没有提示"
  ui text 终端 5 || bad "没写在终端里登录"
  ui press 关闭 5
fi
node scripts/fake-claude.mjs 8931 > "$t/claude.log" 2>&1 &
trap 'kill %1 2>/dev/null; launchctl unsetenv ANTHROPIC_BASE_URL; launchctl unsetenv ANTHROPIC_API_KEY' EXIT
launchctl setenv ANTHROPIC_BASE_URL http://127.0.0.1:8931
launchctl setenv ANTHROPIC_API_KEY sk-ant-test
restart
ui press 加账号或建群 10 && ui press "加 Claude" 10 || bad "菜单里没有加 Claude"
ui text 可以用了 90 || bad "登录后没有变成可以用"
ui press 添加 10 || bad "加不进成员"
sleep 2; ui press 加账号或建群 10 && ui press 建一个群 10 || bad "打不开建群窗口"
sleep 2; ui press 用你自己的额度 5 || bad "建群窗口里选不到 Claude"
shot 8-create-group
ui tree | tail -40
ui press 创建 10 || bad "建不了群"
ui text 选谁来回答 20 || bad "没有进到群里"
ui focus 选谁来回答 || true
printf '@Claude 你好' | pbcopy
osascript -e 'tell application "System Events" to keystroke "v" using command down'; sleep 1
osascript -e 'tell application "System Events" to key code 36'; sleep 1
osascript -e 'tell application "System Events" to key code 36'
ui text 测试回答 120 || bad "没有收到回答"
shot 9-group-answer
echo "::notice title=mac claude test ($(sw_vers -productVersion) $(uname -m))::Mac 上建群、@Claude、收到回答"
