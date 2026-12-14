#!/bin/sh
# 映屿 Luma 一键构建：编译 → 链接 → 打包 IPA。任何一轮直接跑本脚本即可。
set -e
cd /root/Luma_build
SDK="$PWD/iPhoneOS16.5.sdk"
VER=$(python3 -c "import plistlib;print(plistlib.load(open('Luma/Info.plist','rb'))['CFBundleShortVersionString'])")
echo "== 版本 $VER =="
echo "-- 1/4 编译"
clang -target arm64-apple-ios16.0 -isysroot "$SDK" -fobjc-arc -fblocks -O0 \
  -Wall -Wextra -Wno-unused-parameter -c Luma/main.m -o Luma.o
echo "-- 2/4 链接"
ld64.lld -arch arm64 -platform_version ios 16.0 16.5 -syslibroot "$SDK" -o Luma/Luma Luma.o \
  -framework UIKit -framework WebKit -framework AVKit -framework AVFoundation \
  -framework UniformTypeIdentifiers -framework CoreMedia -framework Foundation \
  -framework CoreGraphics -lobjc -lSystem
echo "-- 3/4 打包"
rm -rf Payload; mkdir -p Payload/Luma.app
cp -R Luma/. Payload/Luma.app/
find Payload/Luma.app -name '*.py' -delete
find Payload/Luma.app -name 'main.m' -delete
echo "-- 4/4 生成 IPA"
rm -f "Luma-$VER-unsigned.ipa"
zip -qry "Luma-$VER-unsigned.ipa" Payload
rm -rf Payload
ls -lh "Luma-$VER-unsigned.ipa"
echo "构建完成：$(pwd)/Luma-$VER-unsigned.ipa"
