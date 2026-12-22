#!/bin/bash
# 把打好的「一桌.app」做成 dmg（给人装）和 app.tar.gz（给软件里的更新用）。
# 用法：scripts/mac-pack.sh <一桌.app 所在文件夹> <版本号> <输出文件夹>
set -euo pipefail
src="$1"; version="$2"; out="$3"
app="$src/一桌.app"
[ -d "$app" ] || { echo "没有找到 $app" >&2; exit 1; }
mkdir -p "$out"
COPYFILE_DISABLE=1 tar -czf "$out/yizhuo_${version}_mac.app.tar.gz" -C "$src" "一桌.app"
stage=$(mktemp -d)
ditto "$app" "$stage/一桌.app"
ln -s /Applications "$stage/Applications"
cp "$(dirname "$0")/../docs/mac-first-open.txt" "$stage/第一次打开看这里.txt"
for n in 1 2 3 4 5; do
  if hdiutil create -volname "一桌" -srcfolder "$stage" -ov -format UDZO "$out/yizhuo_${version}_mac.dmg"; then
    rm -rf "$stage"; exit 0
  fi
  sleep 5
done
echo "dmg 没做成" >&2; exit 1
