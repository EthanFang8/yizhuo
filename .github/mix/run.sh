#!/usr/bin/env bash
# 用法：run.sh 旧程序 新程序
set -u
export MIX_PNG MIX_RELAY=http://127.0.0.1:8940
MIX_PNG=$(base64 -w0 src-tauri/icons/32x32.png)
node relay/server.mjs 8940 /tmp/mix-relay.db >/tmp/relay.log 2>&1 & R=$!; sleep 2
bad=0
one() { # 目录 步骤 办法 电脑 手机 有没有头像
  local T=session_manager::chat_pair::tests::mixed_versions
  declare -A B=([old]=$OLD [new]=$NEW)
  MIX_DIR=$1 MIX_STEP=$2 MIX_HOW=$3 MIX_FACES=$6 MIX_ROLE=pc    timeout 240 "${B[$4]}" $T --ignored --exact --nocapture >"$1/$2-pc.log" 2>&1 & a=$!
  MIX_DIR=$1 MIX_STEP=$2 MIX_HOW=$3 MIX_FACES=$6 MIX_ROLE=phone timeout 240 "${B[$5]}" $T --ignored --exact --nocapture >"$1/$2-phone.log" 2>&1 & b=$!
  local ok=过; wait $a || ok=没过; wait $b || ok=没过
  echo "$ok | $(basename "$1") | $2：$3，电脑 $4，手机 $5，头像 $6"
  grep -h '^MIX\|MIX ' "$1/$2-pc.log" "$1/$2-phone.log"
  [ $ok = 过 ] || { bad=1; tail -25 "$1/$2-pc.log"; tail -25 "$1/$2-phone.log"; }
}
OLD=$1 NEW=$2
for how in lan relay; do
  # 每次用一套新的中转，互不相干
  kill $R; sleep 1; rm -f /tmp/mix-relay.db*; node relay/server.mjs 8940 /tmp/mix-relay.db >/tmp/relay.log 2>&1 & R=$!; sleep 2
  D=/tmp/mix-$how-pcfirst; mkdir -p $D
  one $D s1 $how old old no
  one $D s2 again new old no      # 先更新电脑
  one $D s3 again new new yes     # 再更新手机
  kill $R; sleep 1; rm -f /tmp/mix-relay.db*; node relay/server.mjs 8940 /tmp/mix-relay.db >/tmp/relay.log 2>&1 & R=$!; sleep 2
  D=/tmp/mix-$how-phonefirst; mkdir -p $D
  one $D s1 $how old old no
  one $D s2 again old new no      # 先更新手机
  one $D s3 again new new yes
  for v in "new old" "old new"; do
    kill $R; sleep 1; rm -f /tmp/mix-relay.db*; node relay/server.mjs 8940 /tmp/mix-relay.db >/tmp/relay.log 2>&1 & R=$!; sleep 2
    set -- $v; D=/tmp/mix-$how-fresh-$1-$2; mkdir -p $D
    one $D s1 $how $1 $2 no       # 版本不同时新连
  done
done
kill $R; echo "全部：$([ $bad = 0 ] && echo 过 || echo 有没过的)"; exit $bad
