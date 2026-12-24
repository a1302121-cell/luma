#!/bin/sh
# A selector reference in the binary does not guarantee an implementation.
if ! rg -q '^[[:space:]]*-[[:space:]]*\(void\)[[:space:]]*setBuffering:[[:space:]]*\(BOOL\)[[:space:]]*[[:alnum:]_]+[[:space:]]*\{' "$(dirname "$0")/../Luma/Overlay.m"; then
  echo 'FAIL: LumaOverlay missing setBuffering: implementation' >&2
  exit 1
fi
# 原生样式 token 与 design-tokens.css 的镜像一致性 + 播放器源码可编译性。
set -u
cd "$(dirname "$0")/.."

echo "== native tokens =="
node tests/native_tokens.test.cjs 2>&1 | rg '^# (pass|fail)'

SDK="./iPhoneOS16.5.sdk"
CLANG="-target arm64-apple-ios16.0 -isysroot $SDK -fobjc-arc -fblocks -O0 -fintegrated-cc1 -fno-crash-diagnostics -fno-spell-checking -Wno-nullability-completeness -fsyntax-only"

if [ ! -d "$SDK" ]; then
  echo "== syntax =="
  echo "skip: 未找到 $SDK（scripts/install_sdk.py 安装后再跑）"
  exit 0
fi

echo "== syntax =="
fail=0
for f in Luma/Overlay.m Luma/main.m; do
  out=$(clang $CLANG -I/tmp/swiftstub "$f" 2>&1 | rg 'error:')
  if [ -n "$out" ]; then
    fail=1
    echo "$f: FAIL"
    echo "$out"
  else
    echo "$f: OK"
  fi
done
# main.m 依赖 Swift 生成的头文件；没有桩时上面会报缺 Luma-Swift.h，属预期。
echo "overall_fail=$fail"
exit $fail
