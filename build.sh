#!/bin/sh
# 映屿 Luma 一键构建：编译 → 链接 → 打包 IPA。任何一轮直接跑本脚本即可。
set -eu
cd "$(dirname "$0")"
SDK="$PWD/iPhoneOS16.5.sdk"
VER=$(python3 -c "import plistlib;print(plistlib.load(open('Luma/Info.plist','rb'))['CFBundleShortVersionString'])")
echo "== 版本 $VER =="
STAGE=$(mktemp -d "$PWD/.build.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT
mkdir -p .objects
compile_flags="-target arm64-apple-ios16.0 -isysroot $SDK -fobjc-arc -fblocks -O0 -fintegrated-cc1 -fno-crash-diagnostics -fno-spell-checking -Wall -Wextra -Wno-unused-parameter"
c_flags="-target arm64-apple-ios16.0 -isysroot $SDK -O0 -fintegrated-cc1 -fno-crash-diagnostics -fno-spell-checking -Wall -Wextra"
echo "-- 1/4 编译"
for unit in ModuleEngine ModuleStore ModuleSandbox TMDB Emby Jellyfin Overlay main; do
  obj=".objects/$unit.o"
  stamp=".objects/$unit.flags"
  stale=0
  # 仅检查当前编译单元使用的本地头，避免无关引擎重复编译。
  case "$unit" in
    main) set -- Luma/*.h ;;
    *) set -- "Luma/$unit.h" ;;
  esac
  for dependency in "Luma/$unit.m" "$@"; do
    if [ ! -f "$obj" ] || [ "$dependency" -nt "$obj" ]; then stale=1; fi
  done
  [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$compile_flags" ] || stale=1
  if [ "$stale" = 1 ]; then
    echo "  $unit.m"
    # Keep SDK parsing and ARM64 code generation in separate clang processes.
    clang $compile_flags -emit-llvm -c "Luma/$unit.m" -o "$STAGE/$unit.bc"
    clang -target arm64-apple-ios16.0 -isysroot "$SDK" -O0 \
      -fintegrated-cc1 -fno-crash-diagnostics -c "$STAGE/$unit.bc" -o "$STAGE/$unit.o"
    mv "$STAGE/$unit.o" "$obj"
    printf '%s' "$compile_flags" > "$stamp"
  fi
done
# 字幕解析是纯 C，与电脑端单测共用同一份源码。
if [ ! -f .objects/Subtitle.o ] || [ Luma/Subtitle.c -nt .objects/Subtitle.o ] || [ Luma/Subtitle.h -nt .objects/Subtitle.o ]; then
  echo "  Subtitle.c"
  clang $c_flags -c Luma/Subtitle.c -o .objects/Subtitle.o
fi
echo "-- 2/4 链接"
ld64.lld -arch arm64 -platform_version ios 16.0 16.5 -syslibroot "$SDK" -o "$STAGE/Luma" \
  .objects/main.o .objects/ModuleEngine.o .objects/ModuleStore.o .objects/ModuleSandbox.o \
  .objects/TMDB.o .objects/Emby.o .objects/Jellyfin.o .objects/Overlay.o .objects/Subtitle.o \
  -framework UIKit -framework WebKit -framework AVKit -framework AVFoundation \
  -framework UniformTypeIdentifiers -framework CoreMedia -framework Foundation \
  -framework JavaScriptCore -framework CoreGraphics -framework QuartzCore -framework Security -lobjc -lSystem
echo "-- 3/4 打包"
APP="$STAGE/Payload/Luma.app"
mkdir -p "$APP"
for asset in index.html catalog.js icons.js app.js look.css playback.js discovery.js modules.js emby.js jellyfin.js engine/shim.js engine/runtime.js engine/parameters.js engine/items.js engine/cheerio.bundle.js modules/runtime.js modules/parameters.js modules/items.js modules/showcase.js modules/preview.html; do
  test -s "Luma/Web/$asset" || { echo "缺少资源 $asset" >&2; exit 1; }
done
cp "$STAGE/Luma" Luma/Info.plist Luma/*.png "$APP/"
cp -R Luma/Web "$APP/"
# 自检演示模块随包分发，模块中心可直接导入，不用另外传文件。
mkdir -p "$APP/Web/samples"
cp samples/luma-demo.js "$APP/Web/samples/"
echo "-- 4/4 生成 IPA"
IPA="Luma-$VER-unsigned.ipa"
(cd "$STAGE" && zip -qry "$IPA" Payload)
cp "$STAGE/Luma" Luma/Luma
mv "$STAGE/$IPA" "$IPA"
ls -lh "$IPA"
echo "构建完成：$(pwd)/$IPA"
