const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = file => readFileSync(join(__dirname, '../Luma/Web', file), 'utf8');
const names = ['modules/showcase.js', 'modules/parameters.js', 'modules/items.js', 'modules/runtime.js'];
const host = { builtin: true, env: { language: 'zh-CN', timezone: 'Asia/Shanghai' } };
const plain = value => JSON.parse(JSON.stringify(value));
const create = () => {
  const ctx = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
  for (const name of names) new vm.Script(read(name)).runInContext(ctx);
  return ctx;
};
async function run(ctx, request, options = host) {
  const replies = [];
  ctx.lumaRun(request, value => replies.push(value), options);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(replies.length, 1);
  return JSON.parse(replies[0]);
}

test('入口声明的默认值生效，时间排序从 0 起页，请求只携带已声明的字符串参数', async () => {
  const ctx = create();
  const calls = [];
  ctx.loadList = arg => { calls.push(['picks', arg]); return []; };
  ctx.loadTimeline = arg => { calls.push(['timeline', arg]); return []; };
  const first = await run(ctx, { op: 'list', entryId: 'timeline', page: 1, view: 1 });
  assert.deepEqual(plain(calls[0]), ['timeline', { genre: 'all', page: '0', count: '3', order: 'new' }]);
  assert.equal(first.view.entryId, 'timeline');
  assert.equal(first.view.pageSize, 3);
  assert.equal(first.view.pageable, true);
  assert.equal(first.view.filters[0].name, 'genre');
  assert.equal(first.view.filters[0].global, true);
  await run(ctx, { op: 'list', entryId: 'timeline', page: 2 });
  assert.equal(calls[1][1].page, '1');
  await run(ctx, { op: 'list', entryId: 'timeline', page: 2, params: { order: 'old' } });
  assert.equal(calls[2][1].order, 'old');
  await run(ctx, { op: 'list', page: 1 });
  assert.deepEqual(plain(calls[3]), ['picks', { genre: 'all', page: '1', count: '4' }]);
});

test('全局筛选覆盖默认值并随搜索传递，隐藏参数不补默认值', async () => {
  const ctx = create();
  const m = ctx.WidgetMetadata;
  m.modules[0].params.push(
    { name: 'sort', title: '排序', type: 'enumeration', enumOptions: [{ title: '热门', value: 'hot' }, { title: '最新', value: 'fresh' }], value: 'hot' },
    { name: 'limit', title: '旧榜数量', type: 'count', value: '7', belongTo: { paramName: 'sort', value: ['fresh'] } });
  const args = [];
  ctx.loadList = arg => { args.push(arg); return []; };
  ctx.search = arg => { args.push(arg); return []; };
  const visible = await run(ctx, { op: 'list', page: 1, view: 1 });
  assert.equal(args[0].sort, 'hot');
  assert.equal('limit' in args[0], false);
  assert.equal(visible.view.filters.some(f => f.name === 'sort' && !f.global), true);
  await run(ctx, { op: 'list', page: 1, params: { sort: 'fresh' } });
  assert.equal(args[1].limit, '7');
  await run(ctx, { op: 'list', page: 1, params: { genre: '科幻' } });
  const reply = await run(ctx, { op: 'search', page: 1, keyword: '动作', params: { genre: '科幻' } });
  assert.deepEqual(plain(args[3]), { genre: '科幻', keyword: '动作', page: '1', count: '4' });
  assert.equal(reply.ok, true);
  // 仅声明了的全局参数受全局值影响，搜索的页码由请求决定。
  await run(ctx, { op: 'search', page: 2, keyword: '动作', params: {} });
  assert.equal(args[4].genre, 'all');
  assert.equal(args[4].page, '2');
});

test('偏移量、语言、时区、配置标识只在声明后传入', async () => {
  const ctx = create();
  const m = ctx.WidgetMetadata;
  m.modules[0].params.push(
    { name: 'offset', title: '偏移', type: 'offset' },
    { name: 'language', title: '语言', type: 'language' },
    { name: 'timezone', title: '时区', type: 'timezone' },
    { name: 'userId', title: '用户', type: 'userId' });
  let argument;
  ctx.loadList = arg => { argument = arg; return []; };
  await run(ctx, { op: 'list', page: 3, offset: 12 });
  assert.equal(argument.offset, '12');
  assert.equal(argument.language, 'zh-CN');
  assert.equal(argument.timezone, 'Asia/Shanghai');
  assert.equal(argument.userId, '');
  assert.equal('configId' in argument, false);
  await run(ctx, { op: 'list', page: 1 }, { builtin: true, env: { language: 'en-US', timezone: 'UTC' } });
  assert.equal(argument.language, 'en-US');
  assert.equal(argument.timezone, 'UTC');
  assert.equal(argument.offset, '0');
});

test('内置模块拒绝未声明的筛选参数和越界请求，未知枚举值不能写入全局项', async () => {
  const ctx = create();
  let count = 0;
  ctx.loadList = () => { count++; return []; };
  for (const req of [
    { op: 'list', page: 0 }, { op: 'list', page: 1, entryId: 'unknown' }, { op: 'list', page: 1, entryId: 'search' },
    { op: 'list', page: 1, params: { unknown: 'x' } }, { op: 'list', page: 1, params: { genre: '不存在' } },
    { op: 'list', page: 1, params: { count: '99' } }, { op: 'list', page: 1, keyword: '越权' },
    { op: 'list', page: 1, offset: -1 }, { op: 'list', page: 1, view: true }, { op: 'inspect', page: 1, link: 'x' },
    { op: 'list', page: 1, params: { genre: 1 } }, { op: 'unknown', page: 1 }, null]) {
    assert.deepEqual((await run(ctx, req)).ok, false, JSON.stringify(req));
  }
  assert.equal(count, 0);
});

test('低于适配层最低版本时返回 version，拒绝更高要求并保留通知式入口', async () => {
  const ctx = create();
  const list = { op: 'list', page: 1 };
  for (const requiredVersion of ['0.0.7', '0.0.6', '0.0.0']) {
    ctx.WidgetMetadata.requiredVersion = requiredVersion;
    assert.equal((await run(ctx, list)).ok, true, requiredVersion);
  }
  for (const requiredVersion of ['0.0.8', '0.1.0', '0.1.0-beta']) {
    ctx.WidgetMetadata.requiredVersion = requiredVersion;
    assert.deepEqual(await run(ctx, list), { ok: false, error: 'version' }, requiredVersion);
  }
  for (const requiredVersion of ['1', '0.0.7.1', 'v0.0.7', '']) {
    ctx.WidgetMetadata.requiredVersion = requiredVersion;
    assert.deepEqual(await run(ctx, list), { ok: false, error: 'metadata' }, requiredVersion);
  }
});

test('检查入口返回可用入口与搜索能力，无效函数名不执行', async () => {
  const ctx = create();
  const report = await run(ctx, { op: 'inspect' });
  assert.equal(report.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(report.view)), {
    entries: [{ id: 'picks', title: '短片精选', type: 'video' }, { id: 'timeline', title: '光影年表', type: 'video' }],
    searchable: true
  });
  for (const patch of [{ functionName: 'constructor' }, { functionName: 'lumaRun' }, { functionName: 'lumaParameters' }, { functionName: 'missing' }]) {
    const testCtx = create();
    Object.assign(testCtx.WidgetMetadata.modules[1], patch);
    assert.deepEqual(await run(testCtx, { op: 'inspect' }), { ok: false, error: 'entry' });
    assert.deepEqual(await run(testCtx, { op: 'list', page: 1, entryId: 'timeline' }), { ok: false, error: 'entry' });
  }
  const withoutSearch = create();
  delete withoutSearch.WidgetMetadata.search;
  assert.equal((await run(withoutSearch, { op: 'inspect' })).view.searchable, false);
  assert.equal((await run(withoutSearch, { op: 'search', page: 1, keyword: '春' })).error, 'entry');
});

test('通用 URL、TMDB、人物和详情由同一个入口分发，解析结果保留展示字段', async () => {
  const ctx = create();
  const external = { builtin: false, env: { language: 'zh-CN', timezone: 'Asia/Shanghai' } };
  ctx.WidgetMetadata = {
    id: 'example.catalog', title: '示例片单', version: '1.0.0', requiredVersion: '0.0.7',
    modules: [
      { id: 'movies', title: '电影', functionName: 'movies', params: [{ name: 'page', title: '页码', type: 'page' }] },
      { id: 'people', title: '影人', type: 'person', functionName: 'people' }
    ],
    search: { id: 'search', title: '搜索', functionName: 'lookup', params: [{ name: 'keyword', title: '词', type: 'input' }] }
  };
  ctx.movies = ({ page }) => [
    { id: 550, type: 'tmdb', mediaType: 'movie', title: '电影 ' + page, subtitle: '测试', posterPath: '/p.jpg' },
    { id: 'm-1', type: 'url', title: '自有片', subtitle: '简介', link: 'example:1', description: '正文', headers: { Authorization: 'x' } }
  ];
  ctx.people = () => [{ id: 7, mediaType: 'person', title: '演员', avatar: '/a.jpg' }];
  ctx.lookup = ({ keyword }) => [{ id: 550, type: 'tmdb', mediaType: 'tv', title: keyword }];
  ctx.loadDetail = link => ({ id: 'm-1', type: 'url', title: '自有片', link, description: '详情原文' });
  const movies = await run(ctx, { op: 'list', page: 2, entryId: 'movies', view: 1 }, external);
  assert.equal(movies.ok, true);
  assert.equal(movies.items[0].title, '电影 2');
  assert.equal(movies.items[1].description, '正文');
  assert.equal('headers' in movies.items[1], false);
  assert.deepEqual(movies.view.filters, []);
  assert.equal(movies.view.entryId, 'movies');
  const people = await run(ctx, { op: 'list', page: 1, entryId: 'people' }, external);
  assert.deepEqual(JSON.parse(JSON.stringify(people.items[0])), { id: 7, type: 'person', mediaType: 'person', title: '演员', avatar: '/a.jpg' });
  const found = await run(ctx, { op: 'search', page: 1, keyword: '剧名' }, external);
  assert.equal(found.items[0].mediaType, 'tv');
  const detail = await run(ctx, { op: 'detail', page: 1, link: 'example:1' }, external);
  assert.equal(detail.items[0].description, '详情原文');
  assert.equal((await run(ctx, { op: 'detail', page: 1, link: 'luma:clip:spring' }, external)).ok, true);
});

test('结果超过传输上限时返回 result，不把半截 JSON 交给宿主', async () => {
  const ctx = create();
  ctx.loadList = () => Array.from({ length: 32 }, (_, i) => ({
    id: 'luma:clip:' + i, type: 'url', title: '标题', subtitle: '副标题', link: 'luma:clip:' + i
  }));
  const reply = await run(ctx, { op: 'list', page: 1 });
  assert.deepEqual(reply, { ok: false, error: 'result' });
});

test('光影年表沿用全局类型筛选，从零起页并按新旧年份切换', async () => {
  const ctx = create();
  const req = { op: 'list', entryId: 'timeline', page: 1 };
  const fresh = await run(ctx, req);
  assert.deepEqual(fresh.items.map(item => item.id), ['sing', 'wing', 'charge']);
  const old = await run(ctx, { ...req, params: { order: 'old' } });
  assert.deepEqual(old.items.map(item => item.id), ['cosmos', 'hero', 'spring']);
  const end = await run(ctx, { ...req, page: 2, params: { order: 'old' }, offset: 3 });
  assert.deepEqual(end.items.map(item => item.id), ['coffee', 'sprite', 'charge']);
  const scifi = await run(ctx, { ...req, params: { genre: '科幻' } });
  assert.deepEqual(scifi.items.map(item => item.id), ['sing', 'charge']);
  assert.equal((await run(ctx, { ...req, params: { order: 'bad' } })).error, 'argument');
  assert.equal((await run(ctx, { ...req, params: { genre: 'bad' } })).error, 'argument');
  assert.equal((await run(ctx, { op: 'search', page: 1, keyword: '动作', params: { genre: '科幻' } })).items[0].id, 'charge');
  assert.deepEqual((await run(ctx, { op: 'search', page: 1, keyword: '动作', params: { genre: '奇幻' } })).items.map(item => item.id), ['hero']);
});
