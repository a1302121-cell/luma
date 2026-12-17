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
for unit in ModuleEngine ModuleStore ModuleSandbox TMDB Emby Jellyfin Overlay MediaSelection main; do
  obj=".objects/$unit.o"
  stamp=".objects/$unit.flags"
  stale=0
  # 仅检查当前编译单元使用的本地头，避免无关引擎重复编译。
  case "$unit" in
    main) set -- Luma/*.h ;;
    Emby) set -- Luma/Emby.h Luma/EmbyPlayback.h Luma/EmbyPlayback.inc ;;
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
# 纯 C 内核：字幕、MKV 重封装与 MP4 采样条目扫描，与电脑端单测共用同一份源码。
for unit in Subtitle MkvRemux Mp4Patch; do
  if [ ! -f ".objects/$unit.o" ] || [ "Luma/$unit.c" -nt ".objects/$unit.o" ] || [ "Luma/$unit.h" -nt ".objects/$unit.o" ]; then
    echo "  $unit.c"
    clang $c_flags -c "Luma/$unit.c" -o ".objects/$unit.o"
  fi
done
# 本地重封装服务是 C + ObjC 混合，单独作为一个编译单元。
if [ ! -f .objects/Remux.o ] || [ Luma/Remux.m -nt .objects/Remux.o ] || [ Luma/MkvRemux.h -nt .objects/Remux.o ]; then
  echo "  Remux.m"
  clang $compile_flags -c Luma/Remux.m -o .objects/Remux.o
fi
# MP4 hev1 → hvc1 本地代理。
if [ ! -f .objects/Mp4Proxy.o ] || [ Luma/Mp4Proxy.m -nt .objects/Mp4Proxy.o ] || [ Luma/Mp4Patch.h -nt .objects/Mp4Proxy.o ]; then
  echo "  Mp4Proxy.m"
  clang $compile_flags -emit-llvm -c Luma/Mp4Proxy.m -o "$STAGE/Mp4Proxy.bc"
  clang -target arm64-apple-ios16.0 -isysroot "$SDK" -O0 \
    -fintegrated-cc1 -fno-crash-diagnostics -c "$STAGE/Mp4Proxy.bc" -o .objects/Mp4Proxy.o
fi
echo "-- 2/4 链接"
ld64.lld -arch arm64 -platform_version ios 16.0 16.5 -syslibroot "$SDK" -o "$STAGE/Luma" \
  .objects/main.o .objects/ModuleEngine.o .objects/ModuleStore.o .objects/ModuleSandbox.o \
  .objects/TMDB.o .objects/Emby.o .objects/Jellyfin.o .objects/Overlay.o .objects/Subtitle.o \
  .objects/MkvRemux.o .objects/Remux.o .objects/Mp4Patch.o .objects/Mp4Proxy.o .objects/MediaSelection.o \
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
