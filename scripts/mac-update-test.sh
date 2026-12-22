#!/bin/bash
# 由 mac-test.sh 调用：只把 github.com 临时指到本机，在软件里真点一次更新。
set -uo pipefail
t="$PWD/test-tmp"; app="/Applications/一桌.app"; shots="$PWD/shots"
data="$HOME/Library/Application Support/com.ethanfang.yizhuo"
ui() { "$t/ui" "$@"; }
pid() { pgrep -x yizhuo | head -1; }
bad() { echo "没通过：$*"; cat "$t/server.log"; exit 1; }
restart() { pkill -x yizhuo; sleep 3; open "$app"; ui text 设置 60 || bad "重开后没有主界面"; }

cat > "$t/leaf.ext" <<X
subjectAltName=DNS:github.com,DNS:api.github.com
basicConstraints=critical,CA:FALSE
extendedKeyUsage=serverAuth
X
cat > "$t/ca.cnf" <<X
[req]
distinguished_name=dn
x509_extensions=ca
[dn]
[ca]
basicConstraints=critical,CA:TRUE
X
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=yizhuo update test" -config "$t/ca.cnf" -keyout "$t/ca.key" -out "$t/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=github.com" -keyout "$t/leaf.key" -out "$t/leaf.csr" 2>/dev/null
openssl x509 -req -in "$t/leaf.csr" -CA "$t/ca.pem" -CAkey "$t/ca.key" -CAcreateserial -days 2 -extfile "$t/leaf.ext" -out "$t/leaf.pem" 2>/dev/null
sudo security authorizationdb write com.apple.trust-settings.admin allow
sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "$t/ca.pem" || bad "证书没装上"

echo nomac > "$t/mode"
sudo "$(which node)" scripts/fake-release.mjs next/*.app.tar.gz "$t/leaf.pem" "$t/leaf.key" "$t/mode" > "$t/server.log" 2>&1 &
sudo cp /etc/hosts "$t/hosts.bak"
echo "127.0.0.1 github.com api.github.com" | sudo tee -a /etc/hosts >/dev/null
sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder
trap 'sudo cp "$t/hosts.bak" /etc/hosts; sudo pkill -f fake-release.mjs' EXIT
sleep 2

# 发布页上还没有 Mac 包：只给「打开发布页」
restart
ui press "有新版 99.0.0" 60 || bad "没有新版提示"
ui text 打开发布页 10 || bad "没有打开发布页的按钮"
ui gone 更新并重开 || bad "没有 Mac 包时不该出现更新按钮"
sleep 1; screencapture -x "$shots/3-update-no-mac.png"

# 校验值不对：不装
echo bad > "$t/mode"
restart
ui press "有新版 99.0.0" 60 || bad "没有新版提示"
sleep 1; screencapture -x "$shots/4-update-dialog.png"
ui press 更新并重开 10 || bad "没有更新按钮"
ui text 没有安装 90 || bad "校验不对时没有提示"
sleep 1; screencapture -x "$shots/5-update-bad.png"

# 正常更新
echo good > "$t/mode"
echo keep > "$data/upgrade-check.txt"
old=$(pid); began=$(date +%s)
ui press 再试一次 10 || bad "没有再试一次"
for _ in $(seq 120); do
  v=$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist" 2>/dev/null)
  now=$(pid)
  [ "$v" = 99.0.0 ] && [ -n "$now" ] && [ "$now" != "$old" ] && break
  sleep 1
done
[ "$v" = 99.0.0 ] || { screencapture -x "$shots/6-update-stuck.png"; ls -la /Applications | grep -i 一桌; ui tree | tail -30; bad "没有换成新版，还是 $v"; }
[ -n "$now" ] && [ "$now" != "$old" ] || bad "更新后没有自己重开"
ui text 设置 60 || bad "更新后没有主界面"
[ -f "$data/upgrade-check.txt" ] || bad "更新后数据没了"
codesign --verify --deep --strict "$app" || bad "更新后的签名不完整"
sleep 2; screencapture -x "$shots/6-updated.png"
echo "::notice title=mac update test ($(sw_vers -productVersion) $(uname -m))::更新后自己重开，用了 $(($(date +%s) - began)) 秒，数据还在"
