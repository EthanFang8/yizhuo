#!/bin/bash
# 把手机的安装包放到已经公开的发布页：先放包，再改 latest.json 和说明，电脑的部分不动。
# 用法：scripts/publish-mobile.sh <标签> <放着手机包的文件夹>；需要 GH_TOKEN 和 GH_REPO
set -euo pipefail
tag="$1"; files="$2"; version="${tag#v}"
here="$(cd "$(dirname "$0")" && pwd)"; work=$(mktemp -d)
apk="yizhuo_${version}_android.apk"; ipa="yizhuo_${version}_ios_unsigned.ipa"
for f in "$apk" "$ipa"; do
  [ -f "$files/$f" ] || { echo "没有 $f，不发布" >&2; exit 1; }
done
(cd "$files" && sha256sum "$apk" "$ipa" | tee SHA256-mobile.txt)
gh release download "$tag" --pattern latest.json --dir "$work"
gh release view "$tag" --json body --jq .body > "$work/body.md"
node "$here/add-mobile-to-release.mjs" "$work/latest.json" "$work/body.md" "$files/$apk" "$files/$ipa" "$tag"
gh release upload "$tag" "$files/$apk" "$files/$ipa" "$files/SHA256-mobile.txt" --clobber
gh release upload "$tag" "$work/latest.json" --clobber
gh release edit "$tag" --notes-file "$work/body.md"
