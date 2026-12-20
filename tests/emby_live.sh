#!/bin/sh
# 用真实 Emby 服务器验证映屿的每一条请求路径（模拟原生侧的实际请求）
#
# 用法：
#   EMBY_BASE=https://<服务器地址>[:端口] EMBY_USER=<用户名> [EMBY_PW=<密码>] sh tests/emby_live.sh
#
#   EMBY_BASE  必填，Emby 服务器地址，例如 https://emby.example.com:443
#   EMBY_USER  必填，登录用户名
#   EMBY_PW    可选，登录密码，默认空
set -e
if [ -z "$EMBY_BASE" ] || [ -z "$EMBY_USER" ]; then
  cat >&2 <<'USAGE'
用法：EMBY_BASE=https://<服务器地址>[:端口] EMBY_USER=<用户名> [EMBY_PW=<密码>] sh tests/emby_live.sh
  EMBY_BASE  必填，Emby 服务器地址（如 https://emby.example.com:443）
  EMBY_USER  必填，登录用户名
  EMBY_PW    可选，登录密码（默认空）
USAGE
  exit 1
fi
BASE="$EMBY_BASE"
USER="$EMBY_USER"
PW="${EMBY_PW:-}"
DEV="lumatestdevice0123456789abcdef01"
AUTH="MediaBrowser Client=\"Luma\", Device=\"iPhone\", DeviceId=\"$DEV\", Version=\"1.0\""

echo "1) 登录"
curl -sS -m 15 -o /tmp/v_login.json -w '   http=%{http_code}\n' -X POST "$BASE/Users/AuthenticateByName" \
  -H 'Accept: application/json' -H 'Content-Type: application/json; charset=utf-8' \
  -H "X-Emby-Authorization: $AUTH" -d "{\"Username\":\"$USER\",\"Pw\":\"$PW\"}"
TOKEN=$(python3 -c "import json;print(json.load(open('/tmp/v_login.json')).get('AccessToken',''))")
UID=$(python3 -c "import json;print(json.load(open('/tmp/v_login.json')).get('User',{}).get('Id',''))")
[ -n "$TOKEN" ] && echo "   token=ok user=$UID" || { echo "   登录失败"; exit 1; }

echo "2) 服务器信息"
curl -sS -m 15 -o /tmp/v_info.json -w '   http=%{http_code}\n' -H "X-Emby-Token: $TOKEN" "$BASE/System/Info/Public"
python3 -c "import json;d=json.load(open('/tmp/v_info.json'));print('   server=',d.get('ServerName'),d.get('Version'))"

echo "3) 媒体库"
curl -sS -m 15 -o /tmp/v_views.json -w '   http=%{http_code}\n' -H "X-Emby-Token: $TOKEN" "$BASE/Users/$UID/Views"
python3 -c "
import json;d=json.load(open('/tmp/v_views.json'))
v=d.get('Items',[]);print('   库数=',len(v))
print('   前3=',[(i.get('Name'),i.get('CollectionType')) for i in v[:3]])
open('/tmp/v_view.txt','w').write(v[0]['Id'] if v else '')
"

VIEW=$(cat /tmp/v_view.txt)
echo "4) 库内条目 ParentId=$VIEW"
curl -sS -m 20 -o /tmp/v_items.json -w '   http=%{http_code}\n' -H "X-Emby-Token: $TOKEN" \
  "$BASE/Users/$UID/Items?ParentId=$VIEW&Recursive=false&SortBy=SortName&Limit=5&Fields=ProductionYear,RunTimeTicks,UserData,ImageTags"
python3 -c "
import json;d=json.load(open('/tmp/v_items.json'))
print('   总数=',d.get('TotalRecordCount'))
it=d.get('Items',[])
for i in it[:3]: print('   -',i.get('Type'),i.get('Name'),i.get('ProductionYear'),'img=',bool(i.get('ImageTags',{}).get('Primary')))
open('/tmp/v_first.txt','w').write((it[0]['Id']+'\t'+it[0]['Type']) if it else '')
"

FIRST=$(cut -f1 /tmp/v_first.txt); FTYPE=$(cut -f2 /tmp/v_first.txt)
echo "5) 首个条目 $FIRST ($FTYPE) 的子项"
curl -sS -m 20 -o /tmp/v_child.json -w '   http=%{http_code}\n' -H "X-Emby-Token: $TOKEN" \
  "$BASE/Users/$UID/Items?ParentId=$FIRST&Recursive=false&Limit=5&Fields=IndexNumber,ParentIndexNumber"
python3 -c "
import json;d=json.load(open('/tmp/v_child.json'))
it=d.get('Items',[]);print('   子项=',[(i.get('Type'),i.get('Name')) for i in it[:3]])
"

# 沿着 Folder 一层层往下钻，直到拿到可播放的条目（Movie/Episode）
echo "6) 深入查找可播放条目"
CUR="$FIRST"; PLAYABLE=""
i=0
while [ $i -lt 4 ]; do
  curl -sS -m 20 -o /tmp/v_deep.json -H "X-Emby-Token: $TOKEN" \
    "$BASE/Users/$UID/Items?ParentId=$CUR&Recursive=false&Limit=8"
  NEXT=$(python3 -c "
import json
d=json.load(open('/tmp/v_deep.json'))
it=d.get('Items',[])
for x in it:
    t=x.get('Type')
    if t in ('Movie','Episode','Video'):
        print(x['Id']+'\t'+t+'\t'+x.get('Name','')[:24]); break
else:
    for x in it:
        if x.get('Type') in ('Folder','Season','Series'):
            print(x['Id']+'\t'+x.get('Type','')+'\t'+x.get('Name','')[:24]); break
")
  [ -z "$NEXT" ] && break
  T=$(printf '%s' "$NEXT" | cut -f2)
  echo "   -> $T $(printf '%s' "$NEXT" | cut -f3)"
  case "$T" in
    Movie|Episode|Video) PLAYABLE=$(printf '%s' "$NEXT" | cut -f1); break;;
    *) CUR=$(printf '%s' "$NEXT" | cut -f1);;
  esac
  i=$((i+1))
done

if [ -z "$PLAYABLE" ]; then echo "   没找到可播放条目（服务器结构较深）"; exit 0; fi
echo "   可播放条目=$PLAYABLE"

echo "7) 播放地址（对可播放条目）"
curl -sS -m 20 -o /tmp/v_pb.json -w '   http=%{http_code}\n' -X POST "$BASE/Items/$PLAYABLE/PlaybackInfo?UserId=$UID" \
  -H "X-Emby-Token: $TOKEN" -H 'Content-Type: application/json' -d '{}'
python3 -c "
import json;d=json.load(open('/tmp/v_pb.json'))
s=d.get('MediaSources',[])
print('   sources=',len(s))
if s:
  u=s[0].get('DirectStreamUrl') or s[0].get('TranscodingUrl') or ''
  print('   url=',u[:90])
  open('/tmp/v_stream.txt','w').write(u)
"

echo "9) 带 DeviceProfile 的 PlaybackInfo（原生实际流程）"
PS=""
curl -sS -m 20 -o /tmp/v_pb2.json -w '   http=%{http_code}\n' -X POST "$BASE/Items/$PLAYABLE/PlaybackInfo?UserId=$UID" \
  -H "X-Emby-Token: $TOKEN" -H 'Content-Type: application/json' \
  -d '{"DeviceProfile":{"MaxStreamingBitrate":120000000,"DirectPlayProfiles":[{"Container":"mkv,mp4","Type":"Video"}],"TranscodingProfiles":[{"Container":"ts","Type":"Video","VideoCodec":"h264","AudioCodec":"aac","Protocol":"hls","Context":"Streaming"}]}}'
PS=$(python3 -c "
import json
d=json.load(open('/tmp/v_pb2.json'))
s=d.get('MediaSources',[])
print(d.get('PlaySessionId',''))
if s: print('   url='+(s[0].get('DirectStreamUrl') or '')[:80], file=__import__('sys').stderr)
" 2>/tmp/v_url.txt)
echo "   PlaySessionId=${PS:-<空>}"
cat /tmp/v_url.txt

echo "10) Sessions/Playing 起播通知"
curl -sS -m 15 -o /dev/null -w '   http=%{http_code}\n' -X POST "$BASE/Sessions/Playing" \
  -H "X-Emby-Token: $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"ItemId\":\"$PLAYABLE\",\"PlaySessionId\":\"$PS\",\"MediaSourceId\":\"mediasource_$PLAYABLE\",\"PositionTicks\":0,\"CanSeek\":true,\"IsPaused\":false,\"IsMuted\":false,\"PlayMethod\":\"DirectStream\"}"

echo "11) 进度回写（带 PlaySessionId）"
curl -sS -m 15 -o /dev/null -w '   http=%{http_code}\n' -X POST "$BASE/Sessions/Playing/Progress" \
  -H "X-Emby-Token: $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"ItemId\":\"$PLAYABLE\",\"PlaySessionId\":\"$PS\",\"MediaSourceId\":\"mediasource_$PLAYABLE\",\"PositionTicks\":600000000,\"CanSeek\":true,\"IsPaused\":false,\"IsMuted\":false,\"PlayMethod\":\"DirectStream\"}"
