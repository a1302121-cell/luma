#!/usr/bin/env python3
"""用真实 TMDB 响应检查映屿前端的字段假设（不写入任何密钥文件）。"""
import json, os, sys, urllib.parse, urllib.request

KEY = os.environ.get('TMDB_TEST_KEY', '').strip()
if not KEY:
    sys.exit('缺少 TMDB_TEST_KEY')

BASE = 'https://api.themoviedb.org/3/'

def get(path, **params):
    params.setdefault('language', 'zh-CN')
    params['api_key'] = KEY
    url = BASE + path + '?' + urllib.parse.urlencode(params)
    with urllib.request.urlopen(url, timeout=20) as r:
        return json.load(r)

def main():
    problems = []
    # 1) 电影热门：id 必须是安全整数，title/release_date/poster_path 都在
    pop = get('movie/popular', page=1)
    rows = [r for r in pop.get('results', []) if isinstance(r.get('id'), int) and r['id'] > 0]
    print('movie/popular:', len(pop.get('results', [])), '条，可用', len(rows), '条；总数页', pop.get('total_pages'))
    if len(rows) < 20:
        problems.append('热门电影可用条目少于 20，hasNext 判断会失效')

    # 2) 剧集热门
    tv = get('tv/popular', page=1)
    tvrows = [r for r in tv.get('results', []) if isinstance(r.get('id'), int)]
    print('tv/popular:', len(tvrows), '条；首条', tvrows[0]['name'], tvrows[0].get('first_air_date'))

    # 3) 详情：append_to_response=credits,images
    detail = get('tv/1399', append_to_response='credits,images')
    seasons = detail.get('seasons') or []
    print('tv/1399 seasons:', [(s.get('season_number'), s.get('name'), s.get('episode_count')) for s in seasons])
    if not all(isinstance(s.get('season_number'), int) for s in seasons):
        problems.append('seasons 里有非整数 season_number')
    special = [s for s in seasons if s.get('season_number') == 0]
    first = next((s for s in seasons if isinstance(s.get('season_number'), int) and s['season_number'] > 0), None)
    print('默认正片季:', first and (first['season_number'], first['name'], first['episode_count']))
    if not first:
        problems.append('没有正片季，前端默认选季逻辑会退到特别篇')
    cast = (detail.get('credits') or {}).get('cast') or []
    print('cast:', len(cast), '首条', cast[0].get('name'), '=>', cast[0].get('character'))
    if not cast:
        problems.append('credits.cast 为空')
    print('genres:', [g.get('name') for g in detail.get('genres') or []])
    print('episode_run_time:', detail.get('episode_run_time'))
    print('tagline:', repr(detail.get('tagline')), 'overview 长度', len(detail.get('overview') or ''))
    print('backdrop_path:', detail.get('backdrop_path'))

    # 4) 分季分集：name / air_date 可能为空
    season = get('tv/1399/season/1')
    eps = season.get('episodes') or []
    print('season/1:', len(eps), '集；样例', [(e.get('episode_number'), e.get('name'), e.get('air_date')) for e in eps[:2]])
    missing_name = [e.get('episode_number') for e in eps if not (e.get('name') or '').strip()]
    missing_date = [e.get('episode_number') for e in eps if not e.get('air_date')]
    print('缺名称:', missing_name, '缺播出日期:', missing_date)
    if missing_name:
        print('  前端会回退为「第 N 集」，可接受')

    # 5) 长剧分页：某部集数多的剧
    for probe in (1399, 1416, 456, 1396):
        d = get(f'tv/{probe}')
        total = sum(s.get('episode_count') or 0 for s in (d.get('seasons') or []) if (s.get('season_number') or 0) > 0)
        print(f'tv/{probe} {d.get("name")}: 正片 {total} 集，季数', len(d.get('seasons') or []))
        if total > 60:
            print('  → 会触发 60 集分页')
            break

    # 6) 搜索：电影 + 剧集
    for kind in ('movie', 'tv'):
        s = get(f'search/{kind}', query='权力的游戏' if kind == 'tv' else '黑客帝国', include_adult='false', page=1)
        print(f'search/{kind}:', len(s.get('results') or []), '条；首条',
              (s['results'][0].get('title') or s['results'][0].get('name')) if s.get('results') else None)
        if not s.get('results'):
            problems.append(f'search/{kind} 无结果')

    # 7) 错误分支：错误密钥、不存在的条目
    for path, params in (('movie/999999999', {}),):
        try:
            get(path, **params)
            problems.append(f'{path} 竟然成功，404 处理未验证')
        except urllib.error.HTTPError as e:
            print(f'{path} →', e.code)

    print('\n问题：', problems or '无')

if __name__ == '__main__':
    try:
        main()
    except urllib.error.HTTPError as e:
        print('HTTP', e.code, e.read()[:200].decode(errors='replace'))
        raise
