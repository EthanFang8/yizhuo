#!/usr/bin/env bash
# 把打好的自用版放到固定的 self-use-latest 那一页（软件只认这一页），再收掉按发布时多出来的空页面。
# 用法：publish-self-use.sh <self-use-v版本> <文件夹>
set -euo pipefail
tag=$1 files=$2
version=${tag#self-use-v}
exe="yizhuo_${version}_self-use_x64-setup.exe"
page=self-use-latest
[ -f "$files/$exe" ] && [ -f "$files/latest.json" ]

notes="这是作者自己用的版本，现在是 ${version}。一般请下载[最新的公开版](https://github.com/${GH_REPO}/releases/latest)。

和公开版的差别：多了从叠号搬账号的入口和代理引擎 sing-box，也会先试还没公开的功能。里面没有任何人的账号和聊天。

源码在标签 [${tag}](https://github.com/${GH_REPO}/tree/${tag})。sing-box 是另一个开源软件，按 GPL-3.0 许可，[源码在这里](https://github.com/SagerNet/sing-box/tree/v1.12.24)。"

if gh release view "$page" >/dev/null 2>&1; then
  gh release edit "$page" --title "一桌 自用版" --notes "$notes" --prerelease
else
  # 发布列表按标签所指提交的日期排；指向一个旧提交，这一页就排在公开版下面，朋友不会先看到它。
  # 旧提交的打包流程和 main 不同，GitHub 可能不让自动流程指过去，那就指 main
  old=$(gh api "repos/$GH_REPO/commits/v0.1.4" --jq .sha)
  create() { gh release create "$page" --target "$1" --title "一桌 自用版" --notes "$notes" --prerelease --latest=false; }
  create "$old" || create main
fi
# 安装包先放好，再换 latest.json，免得软件查到新版却下载不到
gh release upload "$page" "$files/$exe" "$files/SHA256.txt" --clobber
gh release upload "$page" "$files/latest.json" --clobber

gh release view "$page" --json assets --jq '.assets[].name' | while read -r name; do
  case "$name" in
    "$exe") ;;
    yizhuo_*_self-use_x64-setup.exe) gh release delete-asset "$page" "$name" --yes ;;
  esac
done

# 只收空的；标签留着，源码要用
if [ "$(gh release view "$tag" --json assets --jq '.assets | length' 2>/dev/null || echo none)" = 0 ]; then
  gh release delete "$tag" --yes
fi
