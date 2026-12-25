#!/bin/bash
set -euo pipefail

install_yizhuo() {
  if [[ $(uname -s) != Darwin ]] || (( $(sw_vers -productVersion | cut -d. -f1) < 14 )); then
    echo '一桌需要 macOS 14 或更新版本。' >&2
    return 1
  fi
  local destination=/Applications
  if [[ -e "$destination/一桌.app" || -e "$HOME/Applications/一桌.app" ]]; then
    echo '应用程序里已有一桌。请打开它，点左边窄栏下面的更新按钮看有没有新版。'
    return
  fi
  if [[ ! -w "$destination" ]]; then
    destination="$HOME/Applications"
    mkdir -p "$destination"
    echo '将安装到个人目录下的「应用程序」。'
  fi

  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  releases=https://github.com/EthanFang8/yizhuo/releases
  echo '正在下载一桌…'
  curl -fsSL "$releases/latest/download/latest.json" -o "$work/latest.json"
  version=$(plutil -extract version raw "$work/latest.json")
  hash=$(plutil -extract platforms.macos.sha256 raw "$work/latest.json" 2>/dev/null || true)
  if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || ! $hash =~ ^[0-9a-f]{64}$ ]]; then
    echo '最新版缺少 Mac 安装信息，请到 Releases 页面查看。' >&2
    return 1
  fi
  curl -fsSL "$releases/download/v$version/yizhuo_${version}_mac.app.tar.gz" -o "$work/app.tar.gz"
  if [[ $(shasum -a 256 "$work/app.tar.gz" | cut -d' ' -f1) != "$hash" ]]; then
    echo '安装包校验失败，请重新下载。' >&2
    return 1
  fi
  tar -xzf "$work/app.tar.gz" -C "$work"
  mv -n "$work/一桌.app" "$destination/"
  open "$destination/一桌.app"
}

install_yizhuo
