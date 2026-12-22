#!/bin/bash
# 把 Mac 的文件放到已经公开的发布页：先放包，再改 latest.json 和说明，Windows 的部分不动。
# 用法：scripts/publish-mac.sh <标签> <放着 Mac 包的文件夹>；需要 GH_TOKEN 和 GH_REPO
set -euo pipefail
tag="$1"; files="$2"; version="${tag#v}"
here="$(cd "$(dirname "$0")" && pwd)"; work=$(mktemp -d)
for f in "yizhuo_${version}_mac.dmg" "yizhuo_${version}_mac.app.tar.gz" SHA256-mac.txt; do
  [ -f "$files/$f" ] || { echo "没有 $f，不发布" >&2; exit 1; }
done
(cd "$files" && sha256sum -c SHA256-mac.txt)
gh release download "$tag" --pattern latest.json --dir "$work"
node "$here/add-mac-to-latest.mjs" "$work/latest.json" "$files/yizhuo_${version}_mac.app.tar.gz" "$tag"
gh release view "$tag" --json body --jq .body > "$work/body.md"
node "$here/add-mac-notes.mjs" "$work/body.md" "$version"
gh release upload "$tag" "$files/yizhuo_${version}_mac.dmg" "$files/yizhuo_${version}_mac.app.tar.gz" "$files/SHA256-mac.txt" --clobber
gh release upload "$tag" "$work/latest.json" --clobber
gh release edit "$tag" --notes-file "$work/body.md"
