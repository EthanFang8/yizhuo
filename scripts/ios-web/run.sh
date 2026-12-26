#!/usr/bin/env bash
# 在模拟器里用真的网页走一遍「给 Muse 连别的软件」的授权
set -uo pipefail
mkdir -p shots
DEV=$(xcrun simctl list devices available -j | python3 -c "
import json,sys
d=json.load(sys.stdin)['devices']
c=[(r,x['udid']) for r,l in d.items() if 'iOS' in r for x in l if x['name'].startswith('iPhone')]
c.sort(key=lambda x:[int(p) for p in x[0].rsplit('iOS-',1)[1].split('-')])
print(c[-1][1])")
xcrun simctl boot "$DEV"; xcrun simctl bootstatus "$DEV" -b >/dev/null
(cd scripts/ios-web && xcodegen generate --quiet) || exit 1
xcodebuild test -project scripts/ios-web/AccountWeb.xcodeproj -scheme AccountWeb -destination "id=$DEV" -derivedDataPath /tmp/web-dd >/tmp/web.log 2>&1
code=$?
grep -E "error:|Test Case|Executed|^SLOW" /tmp/web.log | sort -u | tail -50
[ $code -eq 0 ] || { tail -30 /tmp/web.log; echo "::error title=ios::授权页没走通"; }
for f in /tmp/yizhuo-ios/ios-9-*.png; do [ -f "$f" ] && sips -s format jpeg -s formatOptions 60 --resampleWidth 590 "$f" --out "shots/$(basename "${f%.png}").jpg" >/dev/null; done
exit $code
