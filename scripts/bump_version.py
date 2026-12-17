#!/bin/sh
# 版本号同步：Info.plist、icons.py、前端页脚。
set -eu
cd "$(dirname "$0")/.." || exit 1
VER="$1"
BUILD="$2"
python3 - "$VER" "$BUILD" <<'PY'
import plistlib, re, sys
ver, build = sys.argv[1], sys.argv[2]
p = 'Luma/Info.plist'
d = plistlib.load(open(p, 'rb'))
d['CFBundleShortVersionString'] = ver
d['CFBundleVersion'] = str(build)
plistlib.dump(d, open(p, 'wb'))
icons = open('icons.py').read()
icons = re.sub(r"CFBundleShortVersionString='[^']*'", "CFBundleShortVersionString='%s'" % ver, icons)
icons = re.sub(r"CFBundleVersion='[^']*'", "CFBundleVersion='%s'" % build, icons)
open('icons.py', 'w').write(icons)
app = open('Luma/Web/app.js').read()
app = re.sub(r"映屿 [0-9.]+ · 测试版", "映屿 %s · 测试版" % ver, app)
app = re.sub(r"v[0-9.]+ · 个人试用版", "v%s · 个人试用版" % ver, app)
app = re.sub(r"关于映屿','[0-9.]+ · 试播说明与片源版权'", "关于映屿','%s · 试播说明与片源版权'" % ver, app)
open('Luma/Web/app.js', 'w').write(app)
print('version', ver, build)
PY
