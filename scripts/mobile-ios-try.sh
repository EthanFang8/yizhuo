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
node scripts/ios-face-host.mjs /tmp/yizhuo-ios/code.txt >/tmp/faces.log 2>&1 &
FACES=$!; trap 'kill $FACES 2>/dev/null' EXIT; sleep 3; cat /tmp/faces.log
(cd scripts/ios-ui && xcodegen generate --quiet)
walk() { xcodebuild test -project scripts/ios-ui/YizhuoUI.xcodeproj -scheme YizhuoUI -destination "id=$DEV" -derivedDataPath /tmp/ui-dd "$1" >>/tmp/ui.log 2>&1; }
walk -skip-testing:YizhuoUI/Tap/test7Faces; code=$?
# 假号的登录 Muse 不认，会变成「要登录」，看不到额度。这一段先连不上 Muse，就当是登录好的
printf '127.0.0.1 muse.ai www.muse.ai\n::1 muse.ai www.muse.ai\n' | sudo tee -a /etc/hosts >/dev/null
sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder; sleep 2
walk -only-testing:YizhuoUI/Tap/test7Faces || code=1
sudo sed -i '' '/ muse\.ai /d' /etc/hosts; sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder
cat /tmp/faces.log
grep -E "error:|Test Case|没有|退出|Executed" /tmp/ui.log | tail -40
[ $code -eq 0 ] || tail -30 /tmp/ui.log
for f in /tmp/yizhuo-ios/*.png; do sips -s format jpeg -s formatOptions 60 --resampleWidth 590 "$f" --out "shots/$(basename "${f%.png}").jpg" >/dev/null; done
[ $code -eq 0 ] || { echo "::error title=ios::点一遍时有问题"; exit 1; }
# 每 7 天要重签重装一次：盖着装一遍，看加的号还在不在
data() { xcrun simctl get_app_container "$DEV" "$ID" data; }
xcrun simctl terminate "$DEV" "$ID" 2>/dev/null; sleep 2
accounts() { (cd "$(data)" && find . -type f -not -path "*/Caches/*" -not -path "*/tmp/*" -print0 | xargs -0 grep -alE "待登录账号|xiaodou" | sort); }
before=$(accounts)
xcrun simctl install "$DEV" "$APP" || { echo "::error title=ios::盖着装装不上"; exit 1; }
after=$(accounts)
echo "盖着装以后还在的数据：$after"
[ -n "$before" ] && [ "$before" = "$after" ] || { echo "::error title=ios::盖着装以后数据不一样了：$before / $after"; exit 1; }
xcrun simctl launch "$DEV" "$ID" >/dev/null; sleep 15; shot 3-reinstalled
echo "::notice title=ios::模拟器里能装、能打开、能重开"
