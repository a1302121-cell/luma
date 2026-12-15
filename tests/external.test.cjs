const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = file => readFileSync(join(__dirname, '../Luma/Web', file), 'utf8');
const itemsScript = new vm.Script(read('engine/items.js'));
const engine = ['engine/shim.js', 'engine/runtime.js', 'engine/parameters.js', 'engine/items.js']
  .map(name => new vm.Script(read(name)));

// 用内存实现替换宿主通道，其余保持与原生 shim 相同的同步语义。
function create(app, state = {}) {
  const kv = new Map(Object.entries(state.kv || {}));
  const requests = [];
  const logs = [];
  const ctx = vm.createContext({
    __lumaCallSync(method, payload) {
      const params = JSON.parse(payload);
      if (method === 'storage.getItem') return JSON.stringify({ value: kv.has(params.key) ? kv.get(params.key) : null });
      if (method === 'storage.setItem') { kv.set(params.key, params.value); return '{"value":true}'; }
      if (method === 'storage.removeItem') { kv.delete(params.key); return '{"value":true}'; }
      if (method === 'storage.clear') { kv.clear(); return '{"value":true}'; }
      if (method === 'storage.keys') return JSON.stringify({ value: [...kv.keys()] });
      if (method === 'request') {
        requests.push(params);
        const reply = state.reply ? state.reply(params, requests.length) : { data: '', statusCode: 200 };
        return JSON.stringify(reply);
      }
      if (method === 'tmdb') return JSON.stringify({ error: '映屿尚未配置 TMDB 访问' });
      return JSON.stringify({ error: '不支持的宿主操作' });
    },
    __lumaLanguage: 'zh-CN',
    __lumaTimezone: 'Asia/Shanghai'
  }, { codeGeneration: { strings: false, wasm: false } });
  ctx._nativeLog = (level, text) => logs.push([level, text]);
  for (const script of engine) script.runInContext(ctx);
  new vm.Script(app, { filename: 'module.js' }).runInContext(ctx);
  return { ctx, kv, requests, logs };
}

async function run(handle, request, host = { builtin: false, env: { language: 'zh-CN', timezone: 'Asia/Shanghai' } }) {
  const replies = [];
  handle.ctx.lumaRun(request, value => replies.push(value), host);
  for (let i = 0; i < 200 && replies.length === 0; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(replies.length, 1, '应当只回调一次');
  return JSON.parse(replies[0]);
}

const catalog = `
var WidgetMetadata = {
  id: 'example.catalog', title: '示例片单', version: '1.0.0', requiredVersion: '0.0.7',
  globalParams: [{ name: 'language', title: '语言', type: 'language' }],
  modules: [
    { id: 'movies', title: '电影', functionName: 'movies',
      params: [{ name: 'page', title: '页码', type: 'page' },
               { name: 'region', title: '地区', type: 'enumeration',
                 enumOptions: [{ title: '全部', value: 'all' }, { title: '华语', value: 'cn' }] }] },
    { id: 'loadResource', title: '播放线路', type: 'stream', functionName: 'play' },
    { id: 'loadSubtitle', title: '字幕', type: 'subtitle', functionName: 'subs' }
  ],
  search: { id: 'search', title: '搜索', functionName: 'find', params: [] }
};
async function movies(params) {
  const body = await Widget.http.get('https://api.example.com/list', { params: { page: params.page, region: params.region } });
  Widget.storage.set('last:' + params.page, body.data);
  return [
    { id: 'm-1', type: 'url', title: body.data, subtitle: '第一页', link: 'example:1',
      posterPath: '/p.jpg', videoUrl: 'https://cdn.example.com/a.m3u8',
      customHeaders: { Referer: 'https://example.com' }, headers: { 'X-Ignored': 'drop' } },
    { id: 550, type: 'tmdb', mediaType: 'movie', title: '电影', rating: '8.4' }
  ];
}
function find({ keyword }) { return [{ id: 'm-2', type: 'url', title: keyword, link: 'example:2' }]; }
function loadDetail(link) {
  if (!/^example:\\d+$/.test(link)) throw new Error('不认识的链接: ' + link);
  return { id: 'm-1', type: 'url', title: '详情', link,
    episodeItems: [{ id: 'e1', type: 'url', title: '第 1 集', videoUrl: 'https://cdn.example.com/1.mp4' }],
    externalSubtitles: [{ url: 'https://cdn.example.com/zh.srt', title: '简体中文', language: 'zh' }] };
}
function play(context) { return [{ name: '线路 1', url: 'https://cdn.example.com/v.m3u8', description: context.seriesName }]; }
function subs() { return [{ url: 'https://cdn.example.com/a.srt', title: '中字', lang: 'zh-CN' }]; }
`;

test('外部模块按元数据调用入口，透传页码与筛选，请求只带声明参数', async () => {
  const handle = create(catalog, { reply: () => ({ data: '第 1 页', statusCode: 200 }) });
  const reply = await run(handle, { op: 'list', page: 1, view: 1 });
  assert.equal(reply.ok, true);
  assert.equal(reply.items[0].title, '第 1 页');
  assert.equal(reply.items[0].videoUrl, 'https://cdn.example.com/a.m3u8');
  assert.deepEqual(reply.items[0].customHeaders, { Referer: 'https://example.com' });
  assert.equal('headers' in reply.items[0], false);
  assert.equal(reply.items[1].rating, 8.4);
  assert.equal(reply.view.entryId, 'movies');
  assert.equal(reply.view.pageSize, 0);
  assert.deepEqual(reply.view.filters.map(f => f.name), ['region']);
  assert.deepEqual(handle.requests[0].params, { page: '1', region: 'all' });
  // 语言只在声明后注入，且不会出现在请求里。
  assert.equal(reply.items[0].language, undefined);
});

test('搜索传入 keyword，详情只收 link 字符串，播放与字幕走固定入口', async () => {
  const handle = create(catalog);
  const found = await run(handle, { op: 'search', page: 1, keyword: '科幻' });
  assert.equal(found.items[0].title, '科幻');
  const detail = await run(handle, { op: 'detail', page: 1, link: 'example:1' });
  assert.equal(detail.items[0].title, '详情');
  assert.equal(detail.items[0].episodeItems[0].videoUrl, 'https://cdn.example.com/1.mp4');
  assert.equal(detail.items[0].externalSubtitles[0].language, 'zh');
  assert.equal((await run(handle, { op: 'detail', page: 1, link: 'oops' })).error, 'execution');
  const streams = await run(handle, { op: 'resource', page: 1, context: { seriesName: '片名', link: 'example:1' } });
  assert.deepEqual(streams.items, [{ name: '线路 1', url: 'https://cdn.example.com/v.m3u8', description: '片名' }]);
  const subs = await run(handle, { op: 'subtitle', page: 1, context: { title: '片名' } });
  assert.deepEqual(subs.items, [{ url: 'https://cdn.example.com/a.srt', title: '中字', lang: 'zh-CN' }]);
});

test('inspect 返回入口与搜索能力，不支持的动作和越界请求被拒绝', async () => {
  const handle = create(catalog);
  const report = await run(handle, { op: 'inspect' });
  // 播放与字幕入口不进入可浏览入口表，只以能力标志体现。
  assert.deepEqual(JSON.parse(JSON.stringify(report.view.entries)),
    [{ id: 'movies', title: '电影', type: 'video' }]);
  assert.equal(report.view.hasResource, true);
  assert.equal(report.view.hasSubtitle, true);
  assert.equal(report.view.searchable, true);
  for (const request of [{ op: 'list', page: 0 }, { op: 'stream', page: 1 }, { op: 'list', page: 1, params: 1 },
    { op: 'list', page: 1, offset: -1 }, { op: 'search', page: 1 }, { op: 'detail', page: 1, link: 5 }]) {
    assert.equal((await run(handle, request)).ok, false, JSON.stringify(request));
  }
});

test('引擎版本检查与元数据校验先于执行，HTTP 失败转换为可读错误', async () => {
  const handle = create(catalog.replace("requiredVersion: '0.0.7'", "requiredVersion: '0.1.0'"));
  assert.equal((await run(handle, { op: 'list', page: 1 })).error, 'version');
  const failing = create(catalog, { reply: () => ({ error: 'HTTP 500: 服务器错误' }) });
  assert.equal((await run(failing, { op: 'list', page: 1 })).error, 'execution');
  const broken = create('var WidgetMetadata = { id: 1 };');
  assert.equal((await run(broken, { op: 'inspect' })).ok, false);
});

test('Widget.http 自动解析 JSON 响应体，保留响应头与状态码，失败抛出可读错误', async () => {
  const handle = create(`
var WidgetMetadata = { id: 'x.http', title: '请求', version: '1.0.0', requiredVersion: '0.0.7',
  modules: [{ id: 'a', title: '列表', functionName: 'go' }] };
async function go() {
  const json = await Widget.http.get('https://api.example.com/a', { headers: { Accept: 'application/json' }, timeout: 8 });
  const text = await Widget.http.request({ url: 'https://api.example.com/b', decodable: false });
  let failed = 'none';
  try { await Widget.http.get('https://api.example.com/c'); } catch (e) { failed = String(e.message); }
  return [{ id: 'a', type: 'url', title: typeof json.data === 'object' ? json.data.name : 'no',
    subtitle: json.statusCode + '|' + typeof json.headers + '|' + text.data + '|' + failed, link: 'x:1' }];
}`, { reply: (params) => params.url.endsWith('/a')
    ? { data: '{"name":"解析成功"}', statusCode: 200, headers: { 'content-type': 'application/json' } }
    : params.url.endsWith('/b') ? { data: '纯文本', statusCode: 200 }
    : { error: 'HTTP 404: 未找到' } });
  const reply = await run(handle, { op: 'list', page: 1 });
  assert.equal(reply.items[0].title, '解析成功');
  assert.equal(reply.items[0].subtitle, '200|object|纯文本|HTTP 404: 未找到');
  assert.equal(handle.requests[0].timeout, 8);
});

test('Widget.storage 按模块持久，i18n 按语言词典翻译', async () => {
  const handle = create(catalog, { reply: () => ({ data: '缓存页', statusCode: 200 }) });
  await run(handle, { op: 'list', page: 1 });
  assert.equal(handle.kv.get('last:1'), JSON.stringify('缓存页'));
  const translated = create(`
var WidgetMetadata = { id: 'x.y', title: '片单', version: '1.0.0', requiredVersion: '0.0.7',
  i18n: { en: { '片单': 'Catalog', '全部': 'All' }, 'zh-Hant': { '片单': '片單' } },
  modules: [{ id: 'a', title: '片单', functionName: 'go' }] };
function go() { return [{ id: 'a', type: 'url', title: Widget.i18n('片单'), link: 'x:1' }]; }`);
  const reply = await run(translated, { op: 'list', page: 1 });
  // 未命中词典时保留原文，命中时按语言表替换。
  assert.equal(reply.items[0].title, '片单');
  assert.equal(translated.ctx.Widget.i18n('不存在的文案'), '不存在的文案');
  translated.ctx.__lumaLanguage = 'zh-Hant';
  assert.equal(translated.ctx.Widget.i18n('片单'), '片單');
  translated.ctx.__lumaLanguage = 'en-US';
  assert.equal(translated.ctx.Widget.i18n('片单'), 'Catalog');
});

test('外部条目解码拒绝危险链接与畸形请求头，保留相对海报路径', () => {
  const ctx = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
  itemsScript.runInContext(ctx);
  const decode = (raw, op = 'list', options) => structuredClone(ctx.lumaNormalizeExternal(raw, op, options));
  const base = { id: 'a', type: 'url', title: '片', link: 'example:a' };
  assert.deepEqual(decode([{ ...base, posterPath: '/p.jpg', coverRatio: 0.7 }]),
    [{ ...base, posterPath: '/p.jpg', coverRatio: 0.7 }]);
  for (const patch of [{ link: 'javascript:alert(1)' }, { link: 'file:///etc/passwd' },
    { link: 'https://user:pass@example.com/a' }, { title: '' }, { id: 1.5 },
    { customHeaders: { 'Bad Name': 'x' } }, { customHeaders: { A: 'x\r\ny' } },
    { videoUrl: 'data:text/html,x' }, { playerType: 'other' }]) {
    assert.throws(() => ctx.lumaNormalizeExternal([{ ...base, ...patch }], 'list'), String(patch));
  }
  // 请求头超量整项拒绝，不做静默截断，避免有线路缺头无法播放。
  assert.throws(() => ctx.lumaNormalizeExternal([{ ...base, customHeaders: Object.fromEntries(
    Array.from({ length: 17 }, (_, i) => ['X-' + i, 'v'])) }], 'list'), /result/);
});
