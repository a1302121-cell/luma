#!/usr/bin/env python3
"""Read-only check of the real Emby episode metadata for 《爱的二八定律》.

Prints container, video codec, codec tag (hvc1/hev1/avc1), profile, bit depth,
pix_fmt and audio codec for the requested episodes. Never prints tokens,
full URLs or file paths.
"""
import json
import os
import sys
import urllib.parse
import urllib.request

BASE = os.environ['EMBY_BASE_URL'].rstrip('/')
USER = os.environ['EMBY_USERNAME']
PASSWORD = os.environ.get('EMBY_PASSWORD', '')
CLIENT = 'LumaProbe/1.0'


def call(method, target, body=None, token=None):
    url = urllib.parse.urljoin(BASE + '/', target)
    data = None
    headers = {'X-Emby-Authorization': 'MediaBrowser Client="Luma", Device="probe", DeviceId="probe", Version="1.0"'}
    if body is not None:
        data = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    if token:
        headers['X-Emby-Token'] = token
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, json.loads(r.read().decode() or '{}')
    except urllib.error.HTTPError as e:
        return e.code, {}
    except Exception as e:  # noqa: BLE001
        return 0, {'_error': type(e).__name__}


def main():
    code, login = call('POST', 'Users/AuthenticateByName', {'Username': USER, 'Pw': PASSWORD})
    token = login.get('AccessToken')
    uid = (login.get('User') or {}).get('Id')
    if code != 200 or not token or not uid:
        print(json.dumps({'phase': 'login', 'http': code}, ensure_ascii=False))
        return 2
    print(json.dumps({'phase': 'login', 'http': code}, ensure_ascii=False))

    query = os.environ.get('EMBY_QUERY', '爱的二八定律')
    params = {
        'Recursive': 'true', 'IncludeItemTypes': 'Series,Movie', 'SearchTerm': query,
        'Fields': 'MediaSources', 'Limit': '10', 'EnableUserData': 'false',
    }
    code, data = call('GET', 'Users/' + uid + '/Items?' + urllib.parse.urlencode(params), token=token)
    items = data.get('Items', [])
    print(json.dumps({'phase': 'search', 'http': code, 'count': len(items),
                      'names': [i.get('Name') for i in items]}, ensure_ascii=False))
    series = next((i for i in items if i.get('Type') == 'Series'), None)
    if not series:
        return 1

    params = {'Fields': 'MediaSources,MediaStreams', 'EnableUserData': 'false'}
    code, data = call('GET', 'Shows/' + series['Id'] + '/Episodes?' + urllib.parse.urlencode(params), token=token)
    eps = data.get('Items', [])
    print(json.dumps({'phase': 'episodes', 'http': code, 'count': len(eps)}, ensure_ascii=False))

    wanted = [int(x) for x in os.environ.get('EMBY_EPISODES', '8,34').split(',') if x.strip()]
    for ep in eps:
        if ep.get('IndexNumber') not in wanted:
            continue
        out = {'episode': ep.get('IndexNumber'), 'name': ep.get('Name'), 'type': ep.get('Type')}
        sources = ep.get('MediaSources') or []
        out['sourceCount'] = len(sources)
        rows = []
        for src in sources:
            row = {'container': src.get('Container'), 'protocol': src.get('Protocol'),
                   'bitrate': src.get('Bitrate'), 'size': src.get('Size')}
            video, audio = [], []
            for st in src.get('MediaStreams') or []:
                t = st.get('Type')
                if t == 'Video':
                    video.append({
                        'codec': st.get('Codec'), 'codecTag': st.get('CodecTag'),
                        'profile': st.get('Profile'), 'level': st.get('Level'),
                        'width': st.get('Width'), 'height': st.get('Height'),
                        'bitDepth': st.get('BitDepth'), 'pixFmt': st.get('PixelFormat'),
                        'fps': st.get('RealFrameRate') or st.get('AverageFrameRate'),
                        'colorSpace': st.get('ColorSpace'), 'colorTransfer': st.get('ColorTransfer'),
                        'colorPrimaries': st.get('ColorPrimaries'),
                        'videoRange': st.get('VideoRange'), 'dolbyVision': st.get('DvProfile') or st.get('DvLevel'),
                        'refFrames': st.get('RefFrames'), 'isDefault': st.get('IsDefault'),
                    })
                elif t == 'Audio':
                    audio.append({'codec': st.get('Codec'), 'codecTag': st.get('CodecTag'),
                                  'channels': st.get('Channels'), 'sampleRate': st.get('SampleRate'),
                                  'bitrate': st.get('BitRate'), 'isDefault': st.get('IsDefault')})
            row['video'] = video
            row['audio'] = audio
            rows.append(row)
        out['sources'] = rows
        print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
