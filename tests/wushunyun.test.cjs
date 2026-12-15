/*
  真实模块回归：无损云（wsyzy.makka）。
  用 Node 复刻宿主链路（shim + runtime + parameters + items + 沙箱桥），
  但入口、参数、数据解析全部由模块自己的代码决定，宿主只提供 Widget 能力。
  网络只回放本地响应。通过 WSYZY_MODULE 指向用户提供的原版模块，未附带时显式跳过。
*/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'Luma', 'Web');
const MODULE = process.env.WSYZY_MODULE || '/root/Luma_samples/wsyzy-1.0.1.js';
if (!fs.existsSync(MODULE) && !process.env.WSYZY_MODULE) {
  test('无损云原版模块', {skip:'请用 WSYZY_MODULE 指定原版无损云 1.0.1'},()=>{});
  return;
}
const original = fs.readFileSync(MODULE, 'utf8');
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');

const VOD = (id, name, year, extra = {}) => Object.assign({
  vod_id: id, vod_name: name, vod_year: year, vod_type_id: 6, type_name: '动作片',
  type_id_1: 1, vod_pic: '/upload/vod/' + id + '.jpg', vod_remarks: 'HD',
  vod_content: '简介&lt;p&gt;文字&lt;/p&gt;', vod_score: '7.5',
  vod_play_from: 'wsym3u8$$$wwzy',
  vod_play_url: '第01集$https://cdn.example.com/' + id + '/1.m3u8#第02集$https://cdn.example.com/' + id + '/2.m3u8' +
    '$$$第01集$https://backup.example.com/' + id + '/1.m3u8#第02集$https://backup.example.com/' + id + '/2.m3u8'
}, extra);

// 站点响应：与真实 provide API 同形状。
const SITE = {
  list: [VOD(101, '测试动作片', '2024'), VOD(102, '无片源空壳', '2024', { vod_play_url: '' })],
  detail: {
    101: VOD(101, '测试动作片', '2024'),
    102: VOD(102, '无片源空壳', '2024', { vod_play_url: '' }),
    555: VOD(555, '测试剧集 第二季', '2025', {
      type_id_1: 2, type_name: '国产剧', vod_remarks: '更新至12集', vod_score: '',
      vod_play_from: 'wsym3u8',
      vod_play_url: Array.from({ length: 12 }, (_, i) =>
        `第${String(i + 1).padStart(2, '0')}集$https://cdn.example.com/555/${i + 1}.m3u8`).join('#')
    })
  },
  suggest: [{ id: 101, name: '测试动作片', pic: '/upload/vod/101.jpg' },
    { id: 555, name: '测试剧集 第二季', pic: '/upload/vod/555.jpg' }]
};

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhd/1080/index.m3u8\n' +
  '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720\nhd/720/index.m3u8\n';

function create(options = {}) {
  const storage = options.storage || new Map();
  const requests = [];
  const logs = [];
  const ctx = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
  ctx.__lumaLanguage = 'zh-CN';
  ctx.__lumaTimezone = 'Asia/Shanghai';
  ctx.__lumaModuleId = 'wsyzy.makka';

  // 复刻沙箱桥：同步返回 JSON 字符串，与 ModuleSandbox httpCall 的形状一致。
  ctx.__lumaCallSync = (method, payload) => {
    const params = JSON.parse(payload);
    if (method === 'storage.getItem') {
      return JSON.stringify({ value: storage.has(params.key) ? storage.get(params.key) : null });
    }
    if (method === 'storage.setItem') { storage.set(params.key, params.value); return JSON.stringify({ value: true }); }
    if (method === 'storage.removeItem') { storage.delete(params.key); return JSON.stringify({ value: true }); }
    if (method === 'storage.clear') { storage.clear(); return JSON.stringify({ value: true }); }
    if (method === 'storage.keys') return JSON.stringify({ value: [...storage.keys()] });
    if (method !== 'request') return JSON.stringify({ error: '不支持的宿主操作' });
    requests.push(params);
    if (options.network === false) return JSON.stringify({ error: '测试禁止联网' });
    return JSON.stringify(respond(params));
  };

  function respond(params) {
    if (options.respond) return options.respond(params);
    const url = String(params.url || '');
    if (!/^https:\/\//.test(url)) return { error: '只允许 HTTPS 请求' };
    if (/m3u8/.test(url)) return { data: MASTER, statusCode: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } };
    if (url.includes('suggest')) {
      const wd = decodeURIComponent((/wd=([^&]*)/.exec(url) || [])[1] || '');
      const rows = SITE.suggest.filter(r => r.name.includes(wd.replace(/第[一二三四五六七八九十\d]+季/, '').trim()));
      return { data: JSON.stringify({ code: 1, list: rows }), statusCode: 200 };
    }
    if (url.includes('ac=detail')) {
      const ids = decodeURIComponent((/ids=([^&]*)/.exec(url) || [])[1] || '').split(',');
      const list = ids.map(id => SITE.detail[id]).filter(Boolean);
      return { data: JSON.stringify({ code: 1, list }), statusCode: 200 };
    }
    return { data: JSON.stringify({ code: 1, list: SITE.list }), statusCode: 200 };
  }

  for (const name of ['engine/shim.js', 'engine/runtime.js', 'engine/parameters.js', 'engine/items.js']) {
    new vm.Script(read(name), { filename: name }).runInContext(ctx);
  }
  new vm.Script(original, { filename: 'module.js' }).runInContext(ctx);
  // 模块内的 console 走宿主日志。
  ctx._nativeLog = (level, text) => logs.push([level,text]);
  return { ctx, storage, requests, logs };
}

function run(host, request, saved = {}) {
  return new Promise((resolve) => {
    const finish = (text) => resolve(JSON.parse(text));
    host.ctx.lumaRun(request, finish,
      { builtin: false, env: { language: 'zh-CN', timezone: 'Asia/Shanghai' }, saved });
  });
}

test('真实模块：inspect 声明片库与搜索入口，播放入口不占用浏览列表', async () => {
  const host = create();
  const reply = await run(host, { op: 'inspect' });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.meta.id, 'wsyzy.makka');
  assert.equal(reply.meta.title, '无损云');
  assert.equal(reply.meta.version, '1.0.1');
  assert.deepEqual(JSON.parse(JSON.stringify(reply.view.entries)), [{ id: 'catalog', title: '无损云片库', type: 'video' }]);
  assert.equal(reply.view.searchable, true);
  assert.equal(reply.view.hasResource, true);
  // 全局代理参数要出现在筛选里
  assert.deepEqual(reply.view.filters.map(f => [f.name,f.type,f.global,f.configured]), [['proxy','input',true,false]]);
});

test('真实模块：片库取分类与页码，过滤无片源空壳，条目字段完整', async () => {
  const host = create();
  const reply = await run(host, { op: 'list', page: 2, entryId: 'catalog', view: 1, params: {category:'6'} });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const sent = host.requests.at(-1);
  assert.match(sent.url, /ac=videolist/);
  assert.match(sent.url, /pg=2/);
  assert.match(sent.url, /[?&]t=6(&|$)/);
  assert.equal(sent.headers['User-Agent'].includes('Mozilla'), true);
  assert.equal(sent.headers.Referer, 'https://wsyzy.cc/');
  assert.equal(reply.items.length, 1, '空壳条目应被模块自己过滤');
  const item = reply.items[0];
  assert.equal(item.title, '测试动作片');
  assert.equal(item.type, 'url');
  assert.equal(item.link, 'wsyzy:detail:101');
  assert.equal(item.mediaType, 'movie');
  assert.equal(item.rating, 7.5);
  assert.equal(item.releaseDate, '2024');
  assert.equal(item.genreTitle, '动作片');
  assert.equal(item.durationText, 'HD');
  // 原版 image() 丢弃单斜杠相对地址。宿主不应臆造域名或让整页失败。
  assert.equal(item.posterPath, undefined);
  // 图片头必须保留，否则站点防盗链
  assert.equal(item.customHeaders.Referer, 'https://wsyzy.cc/');
});

test('真实模块：搜索走联想接口再批量补详情', async () => {
  const host = create();
  const reply = await run(host, { op: 'search', page: 1, keyword: '测试' });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(host.requests[0].url.includes('suggest'), true);
  assert.equal(host.requests.some(r => r.url.includes('ac=detail') && r.url.includes('ids=')), true);
  assert.equal(reply.items.length >= 1, true);
  assert.equal(reply.items.every(i => i.link.startsWith('wsyzy:detail:')), true);
});

test('真实模块：详情返回剧集列表，选集链接可回调播放', async () => {
  const host = create();
  const reply = await run(host, { op: 'detail', page: 1, link: 'wsyzy:detail:555' });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const item = reply.items[0];
  assert.equal(item.title, '测试剧集 第二季');
  assert.equal(item.mediaType, 'tv');
  assert.equal(item.episodeItems.length, 12);
  assert.equal(item.episodeItems[0].link, 'wsyzy:play:555:1');
  assert.equal(item.episodeItems[11].link, 'wsyzy:play:555:12');
  assert.equal(item.episodeItems[0].title, '第01集');
  assert.equal(item.episodeItems[0].episode, 1);
});

test('真实模块：播放线路读 HLS 主清单识别画质，带播放请求头', async () => {
  const host = create();
  // 选集第 2 集：模块按 wsyzy:play:555:2 解析
  const reply = await run(host, { op: 'resource', page: 1, context: { link: 'wsyzy:play:555:2' } });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.items.length, 1, '第二季只有单线路');
  const stream = reply.items[0];
  assert.equal(stream.name, '1080P · 无损云');
  assert.equal(stream.url, 'https://cdn.example.com/555/2.m3u8');
  assert.equal(stream.playerType, 'app');
  assert.equal(stream.customHeaders['User-Agent'].includes('Mozilla'), true);
});

test('真实模块：电影播放线路按集数取第 1 集，多线路都保留', async () => {
  const host = create();
  const reply = await run(host, { op: 'resource', page: 1, context: { link: 'wsyzy:play:101:1' } });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.items.length, 2, '两条线路都应保留');
  assert.equal(reply.items[0].url, 'https://cdn.example.com/101/1.m3u8');
  assert.equal(reply.items[1].url, 'https://backup.example.com/101/1.m3u8');
  assert.equal(reply.items[0].name, '1080P · 无损云');
  assert.equal(reply.items[1].name, '1080P · wwzy');
});

test('真实模块：前置代理配置写入存储，后续请求全部走代理前缀', async () => {
  const host = create();
  const proxy = 'https://proxy.example.com/fetch';
  const first = await run(host, { op: 'list', page: 1, entryId: 'catalog', params: { proxy } });
  assert.equal(first.ok, true, JSON.stringify(first));
  // 模块把代理根地址写进了自己的存储键
  assert.equal(host.storage.has('wsyzy.proxy'), true);
  assert.equal(JSON.parse(host.storage.get('wsyzy.proxy')), proxy + '/');
  // 该次请求使用「代理根/完整目标地址」
  assert.equal(host.requests.at(-1).url, proxy + '/https://api.wsyzy.net/api.php/provide/vod/?ac=videolist&pg=1');
  // 代理模式不跟随重定向，并校验 HLS 未被改写
  assert.equal(host.requests.at(-1).allow_redirects, false);

  // loadDetail 只接收字符串，由新上下文从 Widget.storage 读回前缀。
  const fresh = create({storage:host.storage});
  const second = await run(fresh, { op:'detail', page:1, link:first.items[0].link });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(fresh.requests[0].url,proxy+'/https://api.wsyzy.net/api.php/provide/vod/?ac=detail&ids=101');
  // 下一次列表按真实应用从宿主的已保存设置取得全局项，缺省值是空字符串。
  const restart = create({storage:host.storage});
  const next = await run(restart,{op:'list',page:1,entryId:'catalog',view:1},{proxy});
  assert.equal(next.ok,true);
  assert.equal(next.view.filters[0].configured,true);
  assert.ok(!JSON.stringify(next.view).includes(proxy));
  assert.equal(restart.requests[0].url, host.requests[0].url);
  await run(restart,{op:'list',page:1});
  assert.equal(JSON.parse(host.storage.get('wsyzy.proxy')),'');
  assert.ok(restart.requests.at(-1).url.startsWith('https://api.wsyzy.net/'));
});

test('真实模块：非法代理地址被模块自己拒绝，不发出请求', async () => {
  const host = create();
  const before = host.requests.length;
  const reply = await run(host, { op: 'list', page: 1, entryId: 'catalog', params: { proxy: 'http://x/../etc' } });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, 'execution');
  assert.equal(host.requests.length, before, '非法配置不应发请求');
});

test('真实模块：接口异常转为可读错误，不把脏数据当结果', async () => {
  const host = create({ network: false });
  const reply = await run(host, { op: 'list', page: 1, entryId: 'catalog' });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, 'execution');
});

test('无损云长剧集按原序保留，海报与请求头仅存一份',async()=>{
  const vod=VOD(601,'长剧集','2025',{type_id_1:2,vod_pic:'https://img.example.com/title.jpg',vod_play_from:'one',
   vod_play_url:Array.from({length:820},(_,i)=>`第${i+1}集$https://cdn.example.com/${i+1}.m3u8`).join('#')});
  const host=create({respond:()=>({statusCode:200,data:JSON.stringify({code:1,list:[vod]})})});
  const r=await run(host,{op:'detail',link:'wsyzy:detail:601',page:1});
  assert.equal(r.ok,true,JSON.stringify(r.error));
  const record=r.items[0],last=record.episodeItems.at(-1);
  assert.equal(record.episodeItems.length,820);
  assert.equal(last.link,'wsyzy:play:601:820');assert.equal(last.episode,820);
  assert.ok(record.customHeaders.Referer);assert.equal(last.customHeaders,undefined);
  assert.equal(record.posterPath,vod.vod_pic);assert.equal(last.posterPath,undefined);
  assert.ok(JSON.stringify(r).length<256*1024);
});

if(process.env.WSYZY_REPLAY){
 test('实测响应回放：两页片库、搜索、详情与末集',async()=>{
  const root=process.env.WSYZY_REPLAY;
  const respond=({url})=>{
   const key=url.includes('suggest?')?'suggest':url.includes('ids=82525')?'long':
    url.includes('ids=103166%2C34432')?'detail':url.endsWith('pg=2')?'catalog2':url.endsWith('pg=1')?'catalog':null;
   if(!key)throw Error('未录制的请求');
   return {statusCode:200,data:fs.readFileSync(path.join(root,key+'-v5.json'),'utf8')};
  };
  const storage=new Map(), invoke=r=>run(create({respond,storage}),r);
  const a=await invoke({op:'list',page:1,view:1}),b=await invoke({op:'list',page:2,view:1});
  const s=await invoke({op:'search',page:1,keyword:'万界独尊',view:1});
  const d=await invoke({op:'detail',page:1,link:'wsyzy:detail:82525'});
  for(const r of [a,b,s,d])assert.equal(r.ok,true,r.error);
  assert.notDeepEqual(a.items.map(x=>x.id),b.items.map(x=>x.id));
  assert.ok(a.items.length&&b.items.length&&s.items.length);
  const last=d.items[0].episodeItems.at(-1);
  assert.equal(last.link,'wsyzy:play:82525:820');
  console.log({page1:a.items.length,page2:b.items.length,search:s.items.length,episodes:d.items[0].episodeItems.length,detailSize:JSON.stringify(d).length});
 });
}
