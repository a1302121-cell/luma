#!/bin/sh
# Host-side regression test for the pure-C MKV -> fMP4/HLS remuxer.
# Needs ffmpeg + ffprobe to generate samples and verify the output.
# Run from the repository root:  sh scripts/test_mkv_remux.sh
set -eu
cd "$(dirname "$0")/.."
ROOT="$PWD"
WORK="${TMPDIR:-/tmp}/luma_mkv_test"
mkdir -p "$WORK"

echo "== build host driver"
# -O0 on purpose: -O1 needs more memory than the small build box has.
clang -std=c99 -O0 -c -I Luma Luma/MkvRemux.c -o "$WORK/MkvRemux.o"
clang -std=c99 -O0 -c -I Luma tests/mkv_remux.c -o "$WORK/mkv_remux.o"
clang "$WORK/MkvRemux.o" "$WORK/mkv_remux.o" -o "$WORK/mkv_remux"

echo "== generate samples"
if [ ! -f "$WORK/h264_aac.mkv" ]; then
  ffmpeg -hide_banner -loglevel error -y \
    -f lavfi -i testsrc=size=320x240:rate=25:duration=12 \
    -f lavfi -i sine=frequency=440:sample_rate=48000:duration=12 \
    -c:v libx264 -preset ultrafast -g 50 -pix_fmt yuv420p \
    -c:a aac -b:a 96k -ac 2 "$WORK/h264_aac.mkv"
fi
if [ ! -f "$WORK/hevc_ac3.mkv" ]; then
  ffmpeg -hide_banner -loglevel error -y \
    -f lavfi -i testsrc=size=256x144:rate=25:duration=10 \
    -f lavfi -i sine=frequency=440:sample_rate=48000:duration=10 \
    -c:v libx265 -x265-params log-level=none -g 50 -pix_fmt yuv420p \
    -c:a ac3 "$WORK/hevc_ac3.mkv"
fi
if [ ! -f "$WORK/h264_blockgroup.mkv" ]; then
  python3 scripts/mkv_simple_to_blockgroup.py "$WORK/h264_aac.mkv" "$WORK/h264_blockgroup.mkv"
fi
if [ ! -f "$WORK/audio_only.mkv" ]; then
  ffmpeg -hide_banner -loglevel error -y -f lavfi -i sine=frequency=440:sample_rate=48000:duration=3 \
    -c:a aac "$WORK/audio_only.mkv"
fi
# 超过 32.768 秒：覆盖 Matroska Cluster Timecode 最高位为 1（无符号解析）的情况。
if [ ! -f "$WORK/long40.mkv" ]; then
  ffmpeg -hide_banner -loglevel error -y \
    -f lavfi -i testsrc=size=160x90:rate=10:duration=40 \
    -f lavfi -i sine=frequency=440:sample_rate=48000:duration=40 \
    -c:v libx264 -preset ultrafast -g 20 -pix_fmt yuv420p \
    -c:a aac -b:a 64k -ac 2 "$WORK/long40.mkv"
fi

fail=0
check() { # name, expected frames
  name="$1"; expect="$2"
  rm -rf "$WORK/out_$name"; mkdir -p "$WORK/out_$name"
  line=$("$WORK/mkv_remux" "$WORK/$name.mkv" "$WORK/out_$name")
  frames=$(ffprobe -v error -count_frames -select_streams v:0 \
    -show_entries stream=nb_read_frames -of csv=p=0 "$WORK/out_$name/index.m3u8" 2>/dev/null | head -n1)
  errs=$(ffmpeg -hide_banner -v error -i "$WORK/out_$name/index.m3u8" -f null - 2>&1 | head -n1)
  if [ "$frames" = "$expect" ] && [ -z "$errs" ]; then
    echo "PASS $name ($frames frames) $line"
  else
    echo "FAIL $name frames=$frames expect=$expect errors=$errs $line"
    fail=1
  fi
}
check h264_aac 300
check h264_blockgroup 300
check hevc_ac3 250
check long40 400
pl="$WORK/out_long40/index.m3u8"
target=$(sed -n 's/^#EXT-X-TARGETDURATION:\([0-9]*\).*/\1/p' "$pl" | head -n1)
bad=$(awk -F'[:,]' '/^#EXTINF:/{if($2+0>5.0) print $0}' "$pl" | head -n1)
if [ -n "$target" ] && [ "$target" -le 5 ] && [ -z "$bad" ]; then
  echo "PASS long40 timeline target=$target"
else
  echo "FAIL long40 timeline target=$target bad=$bad"; fail=1
fi

echo "== audio-only guard"
rm -rf "$WORK/out_audio_only"; mkdir -p "$WORK/out_audio_only"
line=$("$WORK/mkv_remux" "$WORK/audio_only.mkv" "$WORK/out_audio_only" || true)
case "$line" in *"没有识别到可播放的视频轨"*) case "$line" in *"files=0"*) echo "PASS audio-only rejected ($line)";; *) echo "FAIL audio-only produced files ($line)"; fail=1;; esac;; *) echo "FAIL audio-only accepted ($line)"; fail=1;; esac

echo "== resume"
rm -rf "$WORK/out_r"; mkdir -p "$WORK/out_r"
line=$("$WORK/mkv_remux" "$WORK/hevc_ac3.mkv" "$WORK/out_r" 6.0)
frames=$(ffprobe -v error -count_frames -select_streams v:0 \
  -show_entries stream=nb_read_frames -of csv=p=0 "$WORK/out_r/index.m3u8" 2>/dev/null | head -n1)
if [ "$frames" = "50" ]; then echo "PASS resume@6s ($frames frames) $line"
else echo "FAIL resume@6s frames=$frames $line"; fail=1; fi

echo "== cancel"
rm -rf "$WORK/out_c"; mkdir -p "$WORK/out_c"
line=$("$WORK/mkv_remux" "$WORK/h264_aac.mkv" "$WORK/out_c" 0 60000 || true)
case "$line" in rc=1*) echo "PASS cancel ($line)";; *) echo "FAIL cancel ($line)"; fail=1;; esac

[ "$fail" = 0 ] && echo "ALL PASS" || echo "SOME FAILED"
exit $fail
