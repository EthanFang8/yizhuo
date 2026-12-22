#!/usr/bin/env bash
# 在 iPhone 模拟器里装上打开，看有没有闪退，截几张图。不登录任何账号。
set -uo pipefail
APP=$(find src-tauri/target/iphonesimulator/Build -maxdepth 1 -name '*.app' | head -n 1)
ID=com.ethanfang.yizhuo
mkdir -p shots
DEV=$(xcrun simctl list devices available -j | python3 -c "
import json,sys
d=json.load(sys.stdin)['devices']
c=[(r,x['udid'],x['name']) for r,l in d.items() if 'iOS' in r for x in l if x['name'].startswith('iPhone')]
c.sort(key=lambda x:[int(p) for p in x[0].rsplit('iOS-',1)[1].split('-')])
print(c[-1][1]);print(c[-1],file=sys.stderr)")
xcrun simctl boot "$DEV"; xcrun simctl bootstatus "$DEV" -b >/dev/null
xcrun simctl spawn "$DEV" defaults write -g AppleLanguages -array zh-Hans
shot() { xcrun simctl io "$DEV" screenshot --type=png /tmp/s.png >/dev/null 2>&1; sips -s format jpeg -s formatOptions 60 --resampleWidth 590 /tmp/s.png --out "shots/ios-$1.jpg" >/dev/null; }
xcrun simctl install "$DEV" "$APP" || { echo "::error title=ios::装不上"; exit 1; }
OUT=$(xcrun simctl launch "$DEV" "$ID") || { echo "::error title=ios::打不开"; exit 1; }
PID=${OUT##*: }
sleep 25; shot 1-home
xcrun simctl ui "$DEV" appearance dark; sleep 4; shot 2-dark; xcrun simctl ui "$DEV" appearance light
sleep 15
if ! ps -p "$PID" >/dev/null; then
  echo "::error title=ios::打开后退出了"
  ls -t ~/Library/Logs/DiagnosticReports | head; cat "$(ls -t ~/Library/Logs/DiagnosticReports/*.ips | head -1)" | head -c 6000
  xcrun simctl spawn "$DEV" log show --last 2m --predicate 'process == "Yizhuo"' --style compact | grep -iE "error|panic|fault" | tail -40
  exit 1
fi
xcrun simctl terminate "$DEV" "$ID"
rm -rf /tmp/yizhuo-ios; mkdir -p /tmp/yizhuo-ios
(cd scripts/ios-ui && xcodegen generate --quiet)
xcodebuild test -project scripts/ios-ui/YizhuoUI.xcodeproj -scheme YizhuoUI -destination "id=$DEV" -derivedDataPath /tmp/ui-dd >/tmp/ui.log 2>&1
code=$?
grep -E "error:|Test Case|没有|退出|Executed" /tmp/ui.log | tail -40
[ $code -eq 0 ] || tail -30 /tmp/ui.log
for f in /tmp/yizhuo-ios/*.png; do sips -s format jpeg -s formatOptions 60 --resampleWidth 590 "$f" --out "shots/$(basename "${f%.png}").jpg" >/dev/null; done
[ $code -eq 0 ] || { echo "::error title=ios::点一遍时有问题"; exit 1; }
echo "::notice title=ios::模拟器里能装、能打开、能重开"
