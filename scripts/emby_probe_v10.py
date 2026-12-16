#!/usr/bin/env python3
"""Read-only Emby compatibility probe. No progress/played/session writes.
Set EMBY_BASE_URL, EMBY_USERNAME, EMBY_PASSWORD (empty allowed).
Optional: EMBY_PROBE_OUT=/root/Luma_emby_probe, EMBY_PROBE_ITEMS=4,
EMBY_PROBE_MODE=metadata|full, EMBY_PROBE_STREAMS=1, EMBY_PROBE_FORCED_CONTAINER=ts.
Never emits tokens, complete URLs, media paths, passwords or raw responses.
Only server-side write: authenticated login, PlaybackInfo negotiation, bounded
stream reads, and DELETE Videos/ActiveEncodings for this probe's play sessions.
"""
import os, sys, json, ssl, urllib.request, urllib.parse, urllib.error, time, copy
from pathlib import Path
BASE = os.environ['EMBY_BASE_URL'].rstrip('/')
USER = os.environ['EMBY_USERNAME']
PASSWORD = os.environ.get('EMBY_PASSWORD', '')
OUT = Path(os.environ.get('EMBY_PROBE_OUT','/root/Luma_emby_probe'))
OUT.mkdir(parents=True, exist_ok=True)
DEVICE = 'luma-compat-probe-v10'
AUTH = 'MediaBrowser Client="Luma", Device="iPhone", DeviceId="luma-compat-probe-v10", Version="0.9.1"'
TOKEN = None
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args): return None
HTTP = urllib.request.build_opener(NoRedirect())
ORIGIN = urllib.parse.urlsplit(BASE).netloc.lower()

def request(method, target, body=None, headers=None, limit=2000000, timeout=15):
    url = urllib.parse.urljoin(BASE+'/', target)
    hdr = {'User-Agent':'LumaCompatProbe/0.9.1'}
    if urllib.parse.urlsplit(url).netloc.lower() == ORIGIN:
        hdr.update({'Authorization':AUTH, 'X-Emby-Authorization':AUTH})
        if TOKEN: hdr['X-Emby-Token'] = TOKEN
    hdr.update(headers or {})
    if body is not None:
        body=json.dumps(body).encode(); hdr['Content-Type']='application/json'
    req=urllib.request.Request(url, data=body, headers=hdr, method=method)
    try:
        try: res=HTTP.open(req,timeout=timeout)
        except urllib.error.HTTPError as exc: res=exc
        with res:
            return res.code, dict(res.headers), res.read(limit)
    except Exception as exc:
        return 0, {'ProbeError':type(exc).__name__}, b''

def jreq(method,path,body=None):
    code,h,data=request(method,path,body)
    try: obj=json.loads(data)
    except Exception: obj={}
    return code,obj

def emit(value):
    print(json.dumps(value,ensure_ascii=False),flush=True)

def store(name,obj):
    path=OUT/name
    path.write_text(json.dumps(obj,ensure_ascii=False,indent=2))
    path.chmod(0o600)

def summarize_source(s):
    keep=['Id','Container','Protocol','IsRemote','SupportsDirectPlay','SupportsDirectStream',
          'SupportsTranscoding','TranscodingContainer','TranscodingSubProtocol','MimeType',
          'TranscodingMimeType','DefaultAudioStreamIndex','DefaultSubtitleStreamIndex','Bitrate',
          'RequiresOpening','RequiresClosing','AddApiKeyToDirectStreamUrl']
    d={k:s[k] for k in keep if k in s}
    d['fields']=sorted(s)
    for k in ['DirectStreamUrl','TranscodingUrl','Path']:
        if k in s:
            raw=str(s[k] or ''); u=urllib.parse.urlsplit(raw)
            d[k+'Present']=bool(raw)
            if k!='Path' and raw:
                d[k+'Shape']={'absolute':bool(u.scheme),'externalOrigin':bool(u.netloc and u.netloc.lower()!=ORIGIN),
                    'extension':Path(u.path).suffix, 'queryKeys':sorted(urllib.parse.parse_qs(u.query,keep_blank_values=True)),
                    'safeQuery':{key:vals for key,vals in urllib.parse.parse_qs(u.query).items() if key.lower() in ('static','container','videocodec','audiocodec','protocol','segmentcontainer','transcodereasons','allowvideostreamcopy','allowaudiostreamcopy')}}
    d['requiredHttpHeaderNames']=sorted((s.get('RequiredHttpHeaders') or {}).keys())
    d['streams']=[{k:m[k] for k in ['Index','Type','Codec','CodecTag','Profile','Level','BitDepth','Width','Height','Channels','SampleRate','VideoRange','IsInterlaced'] if k in m}
                  for m in s.get('MediaStreams',[]) if m.get('Type') in ('Video','Audio','Subtitle')]
    return d

OLD={
 'MaxStreamingBitrate':120000000,'MaxStaticBitrate':120000000,'MusicStreamingTranscodingBitrate':192000,
 'DirectPlayProfiles':[
 {'Container':'mkv,mp4,m4v,mov,avi,ts,m2ts,webm,wmv,flv,3gp,mpg,mpeg,ogv','Type':'Video','VideoCodec':'h264,hevc,vp8,vp9,av1,mpeg2video,mpeg4,vc1,wmv3','AudioCodec':'aac,mp3,ac3,eac3,dts,truehd,flac,opus,vorbis,pcm'},
 {'Container':'mp3,aac,m4a,flac,opus,ogg,wav','Type':'Audio'},
 {'Container':'srt,ass,ssa,vtt,sub','Type':'Subtitle'}],
 'TranscodingProfiles':[
 {'Container':'ts','Type':'Video','VideoCodec':'h264','AudioCodec':'aac','Protocol':'hls','Context':'Streaming','MaxAudioChannels':'2'},
 {'Container':'mp4','Type':'Video','VideoCodec':'h264','AudioCodec':'aac','Protocol':'http','Context':'Streaming','MaxAudioChannels':'2'}],
 'ContainerProfiles':[],'CodecProfiles':[],
 'SubtitleProfiles':[{'Format':f,'Method':'External'} for f in ('srt','ass','vtt')]+[{'Format':f,'Method':'Embed'} for f in ('pgssub','dvdsub')]}

def condition(prop,value):
    return {'Condition':'LessThanEqual','Property':prop,'Value':str(value),'IsRequired':False}
STRICT={
 'Name':'Luma conservative iOS AVPlayer','MaxStreamingBitrate':120000000,
 'DirectPlayProfiles':[{'Container':'mp4,m4v,mov','Type':'Video','VideoCodec':'h264,hevc','AudioCodec':'aac,ac3,eac3'}],
 'TranscodingProfiles':[{'Container':'ts','Type':'Video','VideoCodec':'h264','AudioCodec':'aac','Protocol':'hls','Context':'Streaming','MaxAudioChannels':'2','SegmentLength':3,'MinSegments':1,'BreakOnNonKeyFrames':False}],
 'ContainerProfiles':[],
 'CodecProfiles':[
 {'Type':'Video','Codec':'h264','Conditions':[condition('VideoBitDepth',8),condition('VideoLevel',51),condition('Width',1920),condition('Height',1080)]},
 {'Type':'Video','Codec':'hevc','Conditions':[condition('VideoBitDepth',10),condition('Width',3840),condition('Height',2160)]},
 {'Type':'VideoAudio','Codec':'aac','Conditions':[condition('AudioChannels',2)]},
 {'Type':'VideoAudio','Codec':'ac3,eac3','Conditions':[condition('AudioChannels',6)]}],
 'SubtitleProfiles':[{'Format':'vtt','Method':'External'}]}

def authenticated_stream_url(raw):
    url=urllib.parse.urljoin(BASE+'/',raw)
    u=urllib.parse.urlsplit(url)
    if u.netloc.lower()==ORIGIN:
        query=urllib.parse.parse_qsl(u.query,keep_blank_values=True)
        if not any(k.lower()=='api_key' for k,v in query): query.append(('api_key',TOKEN))
        url=urllib.parse.urlunsplit(u._replace(query=urllib.parse.urlencode(query)))
    return url

def magic(data):
    if data.startswith(b'#EXTM3U'): return 'HLS #EXTM3U'
    if data.startswith(b'\x1aE\xdf\xa3'): return 'EBML Matroska/WebM'
    if len(data)>8 and data[4:8]==b'ftyp': return 'ISO-BMFF ftyp'
    if data[:1]==b'G' and (len(data)<189 or data[188:189]==b'G'): return 'MPEG-TS sync 0x47/188'
    if data[:4]==b'RIFF': return 'RIFF'
    if data.lstrip()[:14].lower().startswith((b'<!doctype html',b'<html')): return 'HTML'
    return 'unrecognized'

def fetch_stream(raw, limit=4096, segment=False):
    url=authenticated_stream_url(raw); hops=[]; original=urllib.parse.urlsplit(url).netloc.lower()
    for n in range(6):
        status,h,data=request('GET',url,headers={'Range':'bytes=0-'+str(limit-1)},limit=limit,timeout=20)
        hop={'status':status,'contentType':h.get('Content-Type',h.get('content-type')),
             'contentRange':h.get('Content-Range',h.get('content-range')),
             'contentLength':h.get('Content-Length',h.get('content-length')),
             'bytesRead':len(data),'magic':magic(data),'error':h.get('ProbeError')}
        if status >= 400:
            for known in (b'User does not have access to this stream',b'User does not have access to transcoding'):
                if known in data: hop['serverError']=known.decode()
        if status in (301,302,303,307,308):
            loc=h.get('Location',h.get('location'))
            if not loc: hops.append(hop); break
            nexturl=urllib.parse.urljoin(url,loc)
            hop['redirectExternalOrigin']=urllib.parse.urlsplit(nexturl).netloc.lower()!=ORIGIN
            hops.append(hop); url=nexturl; continue
        hops.append(hop); break
    return hops,data,url

def check_hls(raw):
    result=[]; next_raw=raw
    for depth in range(3):
        hops,data,resolved=fetch_stream(next_raw,65536)
        record={'kind':'playlist','hops':hops}
        result.append(record)
        if not data.startswith(b'#EXTM3U'): break
        lines=data.decode('utf-8','replace').splitlines()
        record['tags']=sorted(set(x.split(':',1)[0] for x in lines if x.startswith('#')))
        uris=[x.strip() for x in lines if x.strip() and not x.startswith('#')]
        record['uriCount']=len(uris)
        if not uris: break
        child=urllib.parse.urljoin(resolved,uris[0])
        if any(x.startswith('#EXT-X-STREAM-INF') for x in lines): next_raw=child; continue
        seg_hops,seg_data,_=fetch_stream(child,65536,True)
        result.append({'kind':'one_segment_prefix','hops':seg_hops})
        break
    return result

def main():
    global TOKEN
    code,login=jreq('POST','Users/AuthenticateByName',{'Username':USER,'Pw':PASSWORD})
    TOKEN=login.get('AccessToken')
    uid=(login.get('User') or {}).get('Id')
    if code!=200 or not TOKEN or not uid:
        emit({'phase':'login','http':code,'success':False,'responseFieldNames':sorted(login) if isinstance(login,dict) else []}); return 2
    policy=(login.get('User') or {}).get('Policy') or {}
    emit({'phase':'login','http':code,'success':True,'policy':{k:policy[k] for k in ('EnableMediaPlayback','EnableVideoPlaybackTranscoding','EnableAudioPlaybackTranscoding','EnablePlaybackRemuxing','RemoteClientBitrateLimit') if k in policy}})
    store('account_policy.json',{k:policy[k] for k in ('EnableMediaPlayback','EnableVideoPlaybackTranscoding','EnableAudioPlaybackTranscoding','EnablePlaybackRemuxing','RemoteClientBitrateLimit') if k in policy})
    candidates=[]
    for typ in ('Movie','Episode'):
        params={'Recursive':'true','IncludeItemTypes':typ,'Fields':'MediaSources,MediaStreams','Limit':'40','SortBy':'DateCreated','SortOrder':'Descending','EnableUserData':'false'}
        code,data=jreq('GET','Users/'+uid+'/Items?'+urllib.parse.urlencode(params))
        items=data.get('Items',[])
        emit({'phase':'catalog','type':typ,'http':code,'total':data.get('TotalRecordCount'),'returned':len(items)})
        for item in items:
            sources=item.get('MediaSources') or []
            if sources: candidates.append(item)
    summary=[{'id':i['Id'],'name':i.get('Name'),'type':i.get('Type'),'mediaSources':[summarize_source(s) for s in i.get('MediaSources',[])]} for i in candidates]
    store('metadata.json',summary)
    if os.environ.get('EMBY_PROBE_MODE')=='metadata':
        for i in summary[:12]: emit({'phase':'metadata',**i})
        return 0
    count=int(os.environ.get('EMBY_PROBE_ITEMS','4'))
    # Keep both Movie/Episode and diverse container/codec combinations.
    selected=[]; seen=set()
    for i in candidates:
        s=i['MediaSources'][0]; ms=s.get('MediaStreams',[])
        key=(i.get('Type'),s.get('Container'),tuple(m.get('Codec') for m in ms if m.get('Type') in ('Video','Audio')))
        if key not in seen: selected.append(i); seen.add(key)
        if len(selected)>=count: break
    if selected and not any(i.get('Type')=='Episode' for i in selected):
        ep=next((i for i in candidates if i.get('Type')=='Episode'),None)
        if ep: selected[-1]=ep
    selected_ids=os.environ.get('EMBY_PROBE_ITEM_IDS','').split(',')
    if any(selected_ids):
        selected=[]
        for item_id in selected_ids:
            if not item_id: continue
            code,detail=jreq('GET','Users/'+uid+'/Items/'+item_id+'?Fields=MediaSources,MediaStreams&EnableUserData=false')
            if code==200 and detail.get('MediaSources'): selected.append(detail)
    results=[]
    streams=os.environ.get('EMBY_PROBE_STREAMS','1')=='1'
    for item in selected:
        for mode in os.environ.get('EMBY_PROBE_MODES','old,strict,forced_hls,remux_mp4,remux_hls').split(','):
            profile=copy.deepcopy(OLD if mode=='old' else STRICT)
            payload={'UserId':uid,'DeviceProfile':profile,'IsPlayback':True,'AutoOpenLiveStream':False,'EnableDirectPlay':True,'EnableDirectStream':True,'EnableTranscoding':True,'SubtitleStreamIndex':-1}
            if mode=='forced_hls':
                profile['DirectPlayProfiles']=[]
                profile['MaxStreamingBitrate']=8000000
                profile['TranscodingProfiles'][0]['Container']=os.environ.get('EMBY_PROBE_FORCED_CONTAINER','ts')
                payload.update({'EnableDirectPlay':False,'EnableDirectStream':False,'EnableTranscoding':True,'AllowVideoStreamCopy':False,'AllowAudioStreamCopy':False,'AllowInterlacedVideoStreamCopy':False,'MaxStreamingBitrate':8000000,'MaxAudioChannels':2})
            if mode in ('remux_mp4','remux_hls'):
                profile['DirectPlayProfiles']=[]
                profile['TranscodingProfiles']=[{'Container':'mp4' if mode=='remux_mp4' else 'ts','Protocol':'http' if mode=='remux_mp4' else 'hls','Type':'Video','VideoCodec':'hevc,h264','AudioCodec':'aac,ac3,eac3','Context':'Streaming','MaxAudioChannels':'6'}]
                payload.update({'EnableDirectPlay':False,'EnableDirectStream':True,'EnableTranscoding':True,'AllowVideoStreamCopy':True,'AllowAudioStreamCopy':True,'MaxStreamingBitrate':120000000})
            code,info=jreq('POST','Items/'+item['Id']+'/PlaybackInfo',payload)
            record={'phase':'playback','id':item['Id'],'name':item.get('Name'),'type':item.get('Type'),'mode':mode,'http':code,
                    'fields':sorted(info),'playSessionPresent':bool(info.get('PlaySessionId')),'errorCode':info.get('ErrorCode'),
                    'sources':[summarize_source(s) for s in info.get('MediaSources',[])]}
            session=info.get('PlaySessionId')
            try:
                source=next(iter(info.get('MediaSources',[])),{})
                if streams and source:
                    if mode in ('old','remux_mp4','remux_hls') and source.get('DirectStreamUrl'):
                        record['streamCheck']={'kind':mode+'_direct_prefix','hops':fetch_stream(source['DirectStreamUrl'])[0]}
                    if mode in ('forced_hls','remux_hls') and source.get('TranscodingUrl'):
                        record['hlsCheck']=check_hls(source['TranscodingUrl'])
                    if mode=='remux_mp4' and source.get('TranscodingUrl'):
                        record['streamCheck']={'kind':'remux_mp4_prefix','hops':fetch_stream(source['TranscodingUrl'])[0]}
                    if mode in ('manual_copy_http','manual_copy_hls'):
                        video=next((m for m in source.get('MediaStreams',[]) if m.get('Type')=='Video'),{})
                        audio=next((m for m in source.get('MediaStreams',[]) if m.get('Type')=='Audio'),{})
                        q={'MediaSourceId':source.get('Id',''),'DeviceId':DEVICE,'PlaySessionId':session or '',
                           'Static':'false','VideoCodec':video.get('Codec','hevc'),'AudioCodec':audio.get('Codec','ac3'),
                           'EnableAutoStreamCopy':'true','AllowVideoStreamCopy':'true','AllowAudioStreamCopy':'true','SubtitleStreamIndex':-1}
                        endpoint='Videos/'+item['Id']+('/stream.mp4' if mode=='manual_copy_http' else '/master.m3u8')
                        record['manualCopyRequest']={'output':'mp4/http' if mode=='manual_copy_http' else 'hls',
                            'videoCodec':q['VideoCodec'],'audioCodec':q['AudioCodec'],'autoStreamCopy':True,'static':False}
                        target=endpoint+'?'+urllib.parse.urlencode(q)
                        if mode=='manual_copy_http': record['streamCheck']={'kind':'manual_http_copy','hops':fetch_stream(target)[0]}
                        else: record['hlsCheck']=check_hls(target)
            except Exception as exc: record['probeError']=type(exc).__name__
            finally:
                if mode in ('forced_hls','remux_mp4','remux_hls','manual_copy_http','manual_copy_hls') and session:
                    query=urllib.parse.urlencode({'DeviceId':DEVICE,'PlaySessionId':session})
                    c,h,b=request('DELETE','Videos/ActiveEncodings?'+query,limit=1024)
                    record['activeEncodingCleanup']={'http':c}
            results.append(record); store('results.json',results); emit(record)
    store('profiles.json',{'old':OLD,'strict':STRICT,'forcedRequestOverrides':{'EnableDirectPlay':False,'EnableDirectStream':False,'EnableTranscoding':True,'DirectPlayProfiles':[],'AllowVideoStreamCopy':False,'AllowAudioStreamCopy':False}})
    return 0
if __name__=='__main__':
    try: sys.exit(main())
    except Exception as exc:
        emit({'fatal':type(exc).__name__}); sys.exit(1)
