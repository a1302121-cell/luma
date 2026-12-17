#!/bin/sh
# 逐文件跑前端回归，避免一次起太多 node 进程把执行器压停。
cd "$(dirname "$0")/.." || exit 1
fail=0
for t in protocol modules center items tmdb jellyfin external demo danmu extras storage wushunyun journey bridge; do
  [ -f "tests/$t.test.cjs" ] || continue
  out=$(node "tests/$t.test.cjs" 2>&1)
  pass=$(printf '%s\n' "$out" | sed -n 's/^# pass \([0-9]*\)$/\1/p')
  bad=$(printf '%s\n' "$out" | sed -n 's/^# fail \([0-9]*\)$/\1/p')
  [ -n "$pass" ] || pass=0
  [ -n "$bad" ] || bad='?'
  echo "$t: pass=$pass fail=$bad"
  [ "$bad" = "0" ] || fail=1
done
echo "overall_fail=$fail"
