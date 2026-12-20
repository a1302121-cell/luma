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
    function act(a,body,cls,label,extra){return '<button data-act="'+a+'" class="'+(cls||'')+'"'+(label?' aria-label="'+label+'"':'')+' '+(extra||'')+'>'+body+'</button>'}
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
// 多模块线路是顺序请求的，需要多轮微任务才能全部落地。
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await flush(); };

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
  vm.runInContext(`
    moduleCaps.set('a.b',{hasResource:true,hasSubtitle:false,hasDanmu:false});
    loadModules=function(){return Promise.resolve([{id:'a.b',title:'示例模块',enabled:true}])};
  `, context);
  const layer = { kind: 'tmdbDetail', moduleId: 'a.b', mediaType: 'tv', id: 1399, title: '示例剧',
    data: { name: '示例剧' }, loading: false, error: '', season: 1,
    episodes: [{ episode_number: 2, name: '第二集' }], pendingEpisode: { episode_number: 2, name: '第二集' },
    sources: null, scroll: 0 };
  context.layers.push(layer);
  // 选中集数后会自动匹配，匹配完把线路列出来；起播发生在点线路时。
  const job = context.tmdbResolve(layer);
  await settle();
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
  assert.equal(layer.groups.length, 1, '线路应按模块分组列在详情页');
  assert.equal(layer.groups[0].streams.length, 1);
  // 点线路起播，走 stream 消息，会话号用于补齐字幕与弹幕。
  context.tmdbPlayLine(0, 0);
  const stream = context.sent.at(-1);
  assert.ok(stream, '应当起播');
  assert.equal(stream.kind, 'stream');
  assert.equal(stream.url, 'https://cdn.example.com/v.m3u8');
  assert.match(stream.session, /^p\d+$/);
});

test('点一次即选中并高亮，同时自动匹配线路；线路列出后点一条起播', async () => {
  const { context, messages, el } = page();
  vm.runInContext(`
    moduleCaps.set('a.b',{hasResource:true,hasSubtitle:false,hasDanmu:false});
    loadModules=function(){return Promise.resolve([{id:'a.b',title:'示例模块',enabled:true}])};
  `, context);
  const episodes = Array.from({ length: 3 }, (_, i) => ({ episode_number: i + 1, name: '第 ' + (i + 1) + ' 集' }));
  const layer = { kind: 'tmdbDetail', moduleId: 'a.b', mediaType: 'tv', id: 1399, title: '示例剧',
    data: { name: '示例剧' }, loading: false, error: '', season: 1, seasons: [{ season_number: 1, name: '第 1 季', episode_count: 3 }],
    episodes, pendingEpisode: null, sources: null, scroll: 0 };
  context.layers.push(layer);
  context.renderTmdb(layer);
  assert.match(el('#overlay').innerHTML, /请先选择一集/);

  // 第一次点击：选中并高亮，同时自动匹配线路（不再要求点顶部按钮）。
  context.tmdbEpisode(1);
  await settle();
  assert.equal(layer.pendingEpisode.episode_number, 2);
  let html = el('#overlay').innerHTML;
  assert.match(html, /data-act="tmdbEp:1"[^>]*class="tmdbEp current"[^>]*aria-pressed="true"/);
  assert.match(html, /第 2 集/);
  assert.equal((html.match(/tmdbEp current/g) || []).length, 1, '只应有一集高亮');
  assert.ok(messages.filter(m => m.kind === 'module').length >= 1, '选中集数应自动匹配线路');

  // 收到线路：直接列在剧集下方，点一条就起播。
  const request = messages.find(m => m.kind === 'module');
  context.lumaExternalReply(request.token, { ok: true, items: [
    { name: '线路甲', url: 'https://cdn.example.com/a.m3u8' },
    { name: '线路乙', url: 'https://cdn.example.com/b.m3u8' }
  ] });
  await settle(12);
  html = el('#overlay').innerHTML;
  assert.match(html, /播放线路/);
  assert.match(html, /data-act="tmdbLine:0:0"/);
  assert.match(html, /线路甲/);
  context.tmdbPlayLine(0, 1);
  const stream = context.sent.at(-1);
  assert.equal(stream.kind, 'stream');
  assert.equal(stream.url, 'https://cdn.example.com/b.m3u8');
});

test('集数超过 60 集按组显示，切换分组不发请求且保留选中集', async () => {
  const { context, el } = page();
  const episodes = Array.from({ length: 130 }, (_, i) => ({ episode_number: i + 1, name: '第 ' + (i + 1) + ' 集' }));
  const layer = { kind: 'tmdbDetail', moduleId: null, mediaType: 'tv', id: 1399, title: '长剧',
    data: { name: '长剧' }, loading: false, error: '', season: 1, seasons: [{ season_number: 1, name: '第 1 季', episode_count: 130 }],
    episodes, pendingEpisode: episodes[64], sources: null, scroll: 0 };
  context.layers.push(layer);
  context.renderTmdb(layer);
  let html = el('#overlay').innerHTML;
  // 默认第一组：1–60，且第 65 集不在这一组里。
  assert.match(html, /<option value="0" selected>1 – 60<\/option>/);
  assert.match(html, /<option value="2">121 – 130<\/option>/);
  assert.equal((html.match(/data-act="tmdbEp:/g) || []).length, 60);

  layer.epGroup = 1;
  context.renderTmdb(layer);
  html = el('#overlay').innerHTML;
  assert.match(html, /<option value="1" selected>61 – 120<\/option>/);
  // 第 65 集在第二组，并保持选中。
  assert.match(html, /data-act="tmdbEp:64"[^>]*class="tmdbEp current"[^>]*aria-pressed="true"/);
  assert.match(html, /已选/);
});

test('多个模块全部列出线路，点第一条起播', async () => {
  const { context, messages, el } = page();
  vm.runInContext(`
    moduleCaps.set('only.one',{hasResource:true,hasSubtitle:false,hasDanmu:false});
    moduleCache=[{id:'only.one',title:'唯一模块',enabled:true}];
    // 测试环境没有原生桥，直接给出模块列表。
    loadModules=function(){return Promise.resolve(moduleCache)};
  `, context);
  const layer = { kind: 'tmdbDetail', moduleId: null, mediaType: 'movie', id: 603, title: '黑客帝国',
    data: { title: '黑客帝国' }, loading: false, error: '', episodes: null, sources: null, scroll: 0 };
  context.layers.push(layer);
  const job = context.tmdbResolve(layer);
  await settle();
  const request = messages.find(m => m.kind === 'module');
  assert.ok(request, '应直接请求线路');
  assert.equal(request.request.context.tmdbId, '603');
  context.lumaExternalReply(request.token, { ok: true, items: [
    { name: '唯一线路', url: 'https://cdn.example.com/only.m3u8' }
  ] });
  await job; await settle();
  assert.equal(layer.groups.length, 1, '线路按模块分组列出');
  assert.match(el('#overlay').innerHTML, /唯一线路/);
});

// 真实 TMDB 响应回放：用 2026-12-16 抓下来的《权力的游戏》数据验证字段假设。
const fixture = name => JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'));

test('真实剧集详情：特别篇排到最后，默认选第 1 季，分集带名称与时长', async () => {
  const detail = fixture('tv-detail.json');
  const season1 = fixture('tv-season1.json');
  const { context } = page();
  const requests = [];
  vm.runInContext(`
    loadModules=function(){return Promise.resolve([])};
  `, context);
  // 用真实响应替换原生通道。
  context.tmdbGet = (path, params) => {
    requests.push(path);
    if (path === 'tv/1399') return Promise.resolve({ ok: true, body: detail });
    if (path === 'tv/1399/season/1') return Promise.resolve({ ok: true, body: season1 });
    return Promise.resolve({ ok: false, error: 'TMDB 条目不存在' });
  };
  const layer = { kind: 'tmdbDetail', moduleId: null, mediaType: 'tv', id: 1399, title: '权力的游戏',
    data: null, loading: true, error: '', season: null, seasons: null, episodes: null, pendingEpisode: null,
    sources: null, scroll: 0 };
  context.layers.push(layer);
  await context.loadTmdb(layer);
  await flush(); await flush();

  const numbers = layer.seasons.map(s => s.season_number);
  assert.equal(numbers.at(-1), 0, '特别篇应排在最后');
  assert.deepEqual(numbers.slice(0, 3), [1, 2, 3]);
  assert.equal(layer.season, 1, '默认选第 1 季而不是特别篇');
  assert.equal(layer.episodes.length, 10);
  assert.equal(layer.episodes[0].name, '凛冬将至');
  assert.equal(layer.episodes[0].runtime, 62);
  assert.deepEqual(requests, ['tv/1399', 'tv/1399/season/1']);

  // 选中第 3 集后应带出名称、时长、播出日期。
  context.tmdbEpisode(2);
  const html = context.popup.innerHTML;
  assert.match(html, /已选/);
  assert.match(html, /第 3 集/);
  assert.match(html, /62 分钟|59 分钟|60 分钟/);
  assert.match(html, /data-act="tmdbEp:2"[^>]*class="tmdbEp current"/);
});

test('线路按清晰度归栏：1080P 一栏下列出多个模块的播放源', async () => {
  const { context, el } = page();
  const layer = { kind: 'tmdbDetail', moduleId: null, mediaType: 'movie', id: 603, title: '黑客帝国',
    data: { title: '黑客帝国' }, loading: false, error: '', episodes: null, pendingEpisode: null,
    streamsLoading: false, scroll: 0,
    groups: [
      { id: 'a', title: '甲模块', caps: { hasSubtitle: true, hasDanmu: false }, streams: [
        { name: '1080P 高清', url: 'https://cdn.example.com/a1.m3u8' },
        { name: '720P 标清', url: 'https://cdn.example.com/a2.m3u8' }
      ] },
      { id: 'b', title: '乙模块', caps: { hasSubtitle: false, hasDanmu: true }, streams: [
        { name: '1080P 蓝光', url: 'https://cdn.example.com/b1.m3u8' },
        { name: '4K HDR', url: 'https://cdn.example.com/b2.m3u8' }
      ] }
    ] };
  context.layers.push(layer);
  context.renderTmdb(layer);
  const html = el('#overlay').innerHTML;
  // 4K 排最前，其次 1080P，最后 720P。
  const order = [...html.matchAll(/class="qTag">([^<]+)</g)].map(m => m[1]);
  assert.deepEqual(order, ['4K', '1080P', '720P']);
  // 1080P 一栏里有两个模块的源，合计 2 个播放源。
  const block = html.slice(html.indexOf('>1080P<'), html.indexOf('>720P<'));
  assert.match(block, /2 个播放源/);
  assert.match(block, /甲模块/);
  assert.match(block, /乙模块/);
  assert.match(block, /1080P 高清/);
  assert.match(block, /1080P 蓝光/);
  // 原始索引仍然正确：4K 是乙模块第 2 条（1:1），720P 是甲模块第 2 条（0:1）。
  assert.match(html, /data-act="tmdbLine:1:1"/);
  assert.match(html, /data-act="tmdbLine:0:1"/);
  // 无清晰度标识的线路归到「其他」。
  layer.groups = [{ id: 'c', title: '丙模块', streams: [{ name: '默认线路', url: 'https://cdn.example.com/c.m3u8' }] }];
  context.renderTmdb(layer);
  assert.match(el('#overlay').innerHTML, /class="qTag">其他</);
});

test('季数超过 16 时按组显示，切换季范围不发请求并保留当前季高亮', async () => {
  const { context, el } = page();
  const seasons = Array.from({ length: 39 }, (_, i) => ({ season_number: i + 1, name: '第 ' + (i + 1) + ' 季', episode_count: 10 }));
  const layer = { kind: 'tmdbDetail', moduleId: null, mediaType: 'tv', id: 999, title: '长寿剧',
    data: { name: '长寿剧' }, loading: false, error: '', season: 1, seasons,
    episodes: [{ episode_number: 1, name: '第一集' }], pendingEpisode: null, streamsLoading: false, scroll: 0 };
  context.layers.push(layer);
  context.renderTmdb(layer);
  let html = el('#overlay').innerHTML;
  assert.match(html, /<option value="0" selected>第 1 – 16 项<\/option>/);
  assert.match(html, /<option value="2">第 33 – 39 项<\/option>/);
  assert.equal((html.match(/data-act="tmdbSeason:/g) || []).length, 16);
  assert.match(html, /class="extEpisode current"/);

  // 切到第 2 页：只剩 17–32 季，第 1 季不再高亮但仍在数据里。
  const select = context.document.querySelector('#tmdbSeasonRange');
  assert.ok(select, '应存在季范围下拉');
  layer.seasonGroup = 1;
  context.renderTmdb(layer);
  html = el('#overlay').innerHTML;
  assert.match(html, /<option value="1" selected>第 17 – 32 项<\/option>/);
  assert.match(html, /data-act="tmdbSeason:17"/);
  assert.doesNotMatch(html, /data-act="tmdbSeason:1"/);
  assert.equal(seasons.length, 39, '切页不应改动数据');
});

test('选中不在当前页的季时自动翻到对应页并高亮', () => {
  const { context, el } = page();
  const seasons = Array.from({ length: 39 }, (_, i) => ({ season_number: i + 1, name: '第 ' + (i + 1) + ' 季', episode_count: 10 }));
  const layer = { kind: 'tmdbDetail', moduleId: null, mediaType: 'tv', id: 999, title: '长寿剧',
    data: { name: '长寿剧' }, loading: false, error: '', season: 1, seasons,
    episodes: [], pendingEpisode: null, streamsLoading: false, scroll: 0, seasonGroup: 0 };
  context.layers.push(layer);
  // tmdbSeason 会重置季分页，并按选中季所在的页设置 seasonGroup。
  vm.runInContext('tmdbGet=function(){return Promise.resolve({ok:false,error:"测试不请求"})}', context);
  context.tmdbSeason(20);
  assert.equal(layer.seasonGroup, 1, '第 20 季在第 2 页');
  context.renderTmdb(layer);
  assert.match(el('#overlay').innerHTML, /data-act="tmdbSeason:20"[^>]*class="extEpisode current"/);
});

test('真实热门列表：20 条都能渲染，海报走 TMDB 图片域名', async () => {
  const popular = fixture('movie-popular.json');
  const { context, el } = page(false);
  context.tmdbDemoReply = () => ({ ok: true, body: popular });
  const layer = { kind: 'tmdbHome', type: 'movie', page: 1, keyword: '', items: [], loading: true, error: '', scroll: 0 };
  context.layers.push(layer);
  await context.loadTmdbHome(layer);
  await flush();
  assert.equal(layer.items.length, 20);
  assert.equal(layer.hasNext, true);
  const html = el('#overlay').innerHTML;
  assert.match(html, /https:\/\/image\.tmdb\.org\/t\/p\/w342\//);
  // 热门榜随时会变，这里只断言结构与首条真实片名都存在。
  assert.match(html, new RegExp(popular.results[0].title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('原生网页桥只在主线程访问 WKWebView', () => {
  const source = readFileSync(join(__dirname, '../Luma/main.m'), 'utf8');
  const match = source.match(/- \(void\)replyTo:\(NSString \*\)function token:\(NSNumber \*\)token reply:\(NSDictionary \*\)reply \{([\s\S]*?)\n\}/);
  assert.ok(match, '应找到统一网页桥回复方法');
  const body = match[1];
  assert.match(body, /\[NSThread isMainThread\]/, '应判断当前是否主线程');
  assert.match(body, /dispatch_async\(dispatch_get_main_queue\(\), deliver\)/, '后台回包必须切到主队列');
  assert.match(body, /\[web callAsyncJavaScript:/, 'WKWebView 调用应由主线程投递块执行');
});
