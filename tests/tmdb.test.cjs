const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = file => readFileSync(join(__dirname, '../Luma/Web', file), 'utf8');

// 沙箱侧：TMDB 走同步宿主调用，回包外层是 {value: 响应体}。
function sandbox(handler) {
  const calls = [];
  const ctx = vm.createContext({
    __lumaCallSync(method, payload) {
      const params = JSON.parse(payload);
      calls.push([method, params]);
      return handler(method, params);
    },
    __lumaLanguage: 'zh-CN',
    __lumaTimezone: 'Asia/Shanghai'
  }, { codeGeneration: { strings: false, wasm: false } });
  ctx._nativeLog = () => {};
  for (const name of ['engine/shim.js', 'engine/runtime.js', 'engine/parameters.js', 'engine/items.js']) {
    new vm.Script(read(name), { filename: name }).runInContext(ctx);
  }
  return { ctx, calls };
}

test('Widget.tmdb.get 直接返回响应体，错误转成异常', async () => {
  const { ctx, calls } = sandbox(() => JSON.stringify({ value: { results: [{ id: 1, title: '片' }] } }));
  const body = await ctx.Widget.tmdb.get('movie/popular', { params: { page: 2, language: 'zh-CN' } });
  assert.deepEqual(JSON.parse(JSON.stringify(body)), { results: [{ id: 1, title: '片' }] });
  assert.equal(calls[0][0], 'tmdb');
  assert.deepEqual(calls[0][1], { path: 'movie/popular', params: { page: 2, language: 'zh-CN' } });

  const failing = sandbox(() => JSON.stringify({ error: 'TMDB 密钥无效' }));
  await assert.rejects(() => failing.ctx.Widget.tmdb.get('movie/1'), /TMDB 密钥无效/);

  const broken = sandbox(() => JSON.stringify({ ok: true }));
  await assert.rejects(() => broken.ctx.Widget.tmdb.get('movie/1'), /TMDB 回包无效/);
});

test('模块可在 loadResource 里按 tmdbId 反向匹配', async () => {
  const { ctx, calls } = sandbox((method, params) => {
    if (method === 'tmdb') return JSON.stringify({ value: { id: 1399, name: '示例剧', first_air_date: '2011-04-17' } });
    return '{"error":"不支持的宿主操作"}';
  });
  const app = `
var WidgetMetadata = { id: 'x.tmdb', title: 'TMDB 匹配', version: '1.0.0', requiredVersion: '0.0.7',
  modules: [{ id: 'loadResource', title: '线路', type: 'stream', functionName: 'loadResource' }] };
async function loadResource(params) {
  const meta = await Widget.tmdb.get('tv/' + params.tmdbId, { params: { language: 'zh-CN' } });
  return [{ name: meta.name + ' S' + params.season + 'E' + params.episode,
    url: 'https://cdn.example.com/v.m3u8', description: String(meta.first_air_date) }];
}`;
  new vm.Script(app, { filename: 'module.js' }).runInContext(ctx);
  const replies = [];
  ctx.lumaRun({ op: 'resource', page: 1, context: { tmdbId: '1399', type: 'tv', season: '1', episode: '3' } },
    value => replies.push(value), { builtin: false, env: { language: 'zh-CN', timezone: 'Asia/Shanghai' } });
  for (let i = 0; i < 50 && !replies.length; i++) await new Promise(resolve => setImmediate(resolve));
  const reply = JSON.parse(replies[0]);
  assert.equal(reply.ok, true);
  assert.equal(reply.items[0].name, '示例剧 S1E3');
  assert.deepEqual(calls.filter(c => c[0] === 'tmdb')[0][1].params, { language: 'zh-CN' });
});

// 网页侧：最小 DOM 桩。
function page(native = true) {
  const nodes = new Map();
  const messages = [];
  const el = key => {
    if (!nodes.has(key)) nodes.set(key, {
      key, innerHTML: '', hidden: false, value: '', scrollTop: 0,
      insertAdjacentHTML(pos, html) { this.innerHTML = html + this.innerHTML; },
      remove() {}
    });
    return nodes.get(key);
  };
  const context = vm.createContext({
    webkit: native ? { messageHandlers: { luma: { postMessage: m => messages.push(JSON.parse(JSON.stringify(m))) } } } : undefined,
    document: { querySelector: sel => el(sel), querySelectorAll: () => [], body: el('body'), addEventListener() {} },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { onLine: true }, performance: { now: () => 0 }, URL,
    addEventListener() {}, scrollY: 0, scrollTo() {},
    clearInterval, clearTimeout, setTimeout, setInterval, console
  });
  context.window = context;
  vm.runInContext(`
    function $(sel){return document.querySelector(sel)}
    var native=webkit?webkit.messageHandlers.luma:null;
    var layers=[], popup=document.querySelector('#overlay'), toasts=[];
    function escapeText(t){return String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])}
    function icon(){return '<svg></svg>'}
    function header(t){return '<h1>'+escapeText(t)+'</h1>'}
    function act(a,body,cls){return '<button data-act="'+a+'" class="'+(cls||'')+'">'+body+'</button>'}
    function toast(m){toasts.push(m)}
    function paint(){}
    function showLayer(){}
    var sent=[];
    function openSource(source){sent.push(JSON.parse(JSON.stringify({kind:source.kind,url:source.url,session:source.session})))}
    function cancelExternal(){}
  `, context);
  for (const name of ['catalog', 'icons', 'modules']) {
    new vm.Script(read(name + '.js'), { filename: name + '.js' }).runInContext(context);
  }
  return { context, messages, el, sent: context.sent };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('TMDB 图片路径补全，绝对地址原样保留', () => {
  const { context } = page();
  assert.equal(context.tmdbImage('/a.jpg', 'w342'), 'https://image.tmdb.org/t/p/w342/a.jpg');
  assert.equal(context.tmdbImage('https://cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg');
  assert.equal(context.tmdbImage('', 'w342'), '');
  // 协议相对地址按 HTTPS 补全，不会拼成 image.tmdb.org 的奇怪路径。
  assert.equal(context.tmdbImage('//image.tmdb.org/a.jpg'), 'https://image.tmdb.org/a.jpg');
  assert.equal(vm.runInContext("externalBase('bad')", context), '');
});

test('发现页请求热门电影并渲染卡片，翻页与搜索使用同一通道', async () => {
  const { context, messages, el } = page();
  const layer = { kind: 'tmdbHome', type: 'movie', page: 1, keyword: '', items: [], loading: false, error: '', scroll: 0 };
  context.layers.push(layer);
  const job = context.loadTmdbHome(layer);
  await flush();
  const message = messages.find(m => m.kind === 'tmdbGet');
  assert.ok(message, '应当发出 tmdbGet');
  assert.equal(message.path, 'movie/popular');
  assert.equal(message.params.page, '1');
  context.lumaExternalReply(message.token, { ok: true, body: { results: [
    { id: 603, title: '黑客帝国', poster_path: '/p.jpg', release_date: '1999-03-30', vote_average: 8.2 },
    { id: 'bad', title: '坏数据' }
  ] } });
  await job;
  const html = el('#overlay').innerHTML;
  assert.match(html, /黑客帝国/);
  assert.match(html, /1999/);
  assert.match(html, /image\.tmdb\.org\/t\/p\/w342\/p\.jpg/);
  // id 不是整数的行被丢弃，避免产生打不开的卡片。
  assert.equal(html.includes('坏数据'), false);

  // 搜索走 search/movie，关键词进 query。
  layer.keyword = '沙丘';
  const search = context.loadTmdbHome(layer);
  await flush();
  const next = messages.filter(m => m.kind === 'tmdbGet').at(-1);
  assert.equal(next.path, 'search/movie');
  assert.equal(next.params.query, '沙丘');
  context.lumaExternalReply(next.token, { ok: true, body: { results: [] } });
  await search;
  assert.match(el('#overlay').innerHTML, /没有找到内容/);
});

test('未配置密钥时给出可读错误，而不是一直转圈', async () => {
  const { context, messages, el } = page();
  const layer = { kind: 'tmdbHome', type: 'tv', page: 1, keyword: '', items: [], loading: false, error: '', scroll: 0 };
  context.layers.push(layer);
  const job = context.loadTmdbHome(layer);
  await flush();
  const message = messages.find(m => m.kind === 'tmdbGet');
  context.lumaExternalReply(message.token, { ok: false, error: 'TMDB 尚未配置' });
  await job;
  assert.match(el('#overlay').innerHTML, /TMDB 尚未配置/);
  assert.equal(layer.loading, false);
});

test('剧集详情加载季列表，选季再按季取分集', async () => {
  const { context, messages, el } = page();
  const layer = { kind: 'tmdbDetail', moduleId: 'a.b', mediaType: 'tv', id: 1399, title: '示例剧',
    data: null, error: '', loading: false, seasons: null, season: null, episodes: null,
    seasonError: '', seasonLoading: false, sources: null, scroll: 0 };
  context.layers.push(layer);
  const job = context.loadTmdb(layer);
  await flush();
  const detail = messages.find(m => m.kind === 'tmdbGet');
  assert.equal(detail.path, 'tv/1399');
  assert.match(detail.params.append_to_response, /credits/);
  context.lumaExternalReply(detail.token, { ok: true, body: {
    id: 1399, name: '示例剧', first_air_date: '2011-04-17', vote_average: 8.4,
    overview: '简介文本', genres: [{ id: 1, name: '剧情' }],
    credits: { cast: [{ id: 1, name: '演员甲', character: '角色乙', profile_path: '/c.jpg' }] },
    seasons: [{ season_number: 0, name: '特别篇', episode_count: 2 },
      { season_number: 1, name: '第 1 季', episode_count: 10 }]
  } });
  await job;
  let html = el('#overlay').innerHTML;
  assert.match(html, /第 1 季/);
  assert.match(html, /演员甲/);
  assert.match(html, /角色乙/);
  assert.match(html, /data-act="tmdbSeason:1"/);

  const seasonJob = context.tmdbSeason('1');
  await flush();
  const seasonMessage = messages.filter(m => m.kind === 'tmdbGet').at(-1);
  assert.equal(seasonMessage.path, 'tv/1399/season/1');
  context.lumaExternalReply(seasonMessage.token, { ok: true, body: { episodes: [
    { episode_number: 1, name: '第一集', air_date: '2011-04-17' },
    { episode_number: 2, name: '第二集' }
  ] } });
  await seasonJob;
  html = el('#overlay').innerHTML;
  assert.match(html, /第一集/);
  assert.match(html, /data-act="tmdbEp:1"/);
});

test('按 TMDB 匹配线路：上下文带 tmdbId/season/episode，单一线路直接起播', async () => {
  const { context, messages } = page();
  vm.runInContext("moduleCaps.set('a.b',{hasResource:true,hasSubtitle:false,hasDanmu:false});", context);
  const layer = { kind: 'tmdbDetail', moduleId: 'a.b', mediaType: 'tv', id: 1399, title: '示例剧',
    data: { name: '示例剧' }, loading: false, error: '', season: 1,
    episodes: [{ episode_number: 2, name: '第二集' }], pendingEpisode: { episode_number: 2, name: '第二集' },
    sources: null, scroll: 0 };
  context.layers.push(layer);
  const job = context.playTmdb(layer);
  await flush();
  const request = messages.find(m => m.kind === 'module');
  assert.equal(request.request.op, 'resource');
  assert.deepEqual(request.request.context, {
    id: '1399', type: 'tv', tmdbId: '1399', seriesName: '示例剧',
    season: '1', episode: '2', episodeName: '第二集'
  });
  context.lumaExternalReply(request.token, { ok: true, items: [
    { name: '线路 1', url: 'https://cdn.example.com/v.m3u8' }
  ] });
  await job;
  // 起播走 stream 消息，会话号用于补齐字幕与弹幕。
  const stream = context.sent.at(-1);
  assert.ok(stream, '应当起播');
  assert.equal(stream.kind, 'stream');
  assert.equal(stream.url, 'https://cdn.example.com/v.m3u8');
  assert.match(stream.session, /^p\d+$/);
});
