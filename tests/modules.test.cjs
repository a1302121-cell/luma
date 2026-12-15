const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = file => readFileSync(join(__dirname, '../Luma/Web', file), 'utf8');
const showcase = new vm.Script(read('modules/showcase.js'));
const runtime = new vm.Script(['parameters','items','runtime'].map(name => read(`modules/${name}.js`)).join('\n'));
const films = JSON.parse(vm.runInNewContext(read('catalog.js') + '\nJSON.stringify(films)'));
const meta = { id: 'studio.luma.showcase', title: '光影漫游', version: '1.1.0', requiredVersion: '0.0.1' };
const list = { op: 'list', page: 1 };
const search = (keyword, page = 1) => ({ op: 'search', keyword, page });
const detail = link => ({ op: 'detail', link, page: 1 });
const ids = items => items.map(item => item.id);

function createContext(withExample = true) {
  const ctx = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
  if (withExample) showcase.runInContext(ctx);
  runtime.runInContext(ctx);
  return ctx;
}

// 等到下一轮事件循环再计数，以捕获 Promise 结算后重复触发的回调。
async function run(ctx, request, throwOnFinish = false) {
  const calls = [];
  ctx.lumaRun(request, value => {
    calls.push(value);
    if (throwOnFinish) throw new Error('宿主回调出错');
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(typeof calls[0], 'string');
  return JSON.parse(calls[0]);
}

async function fails(ctx, request, error) {
  assert.deepEqual(await run(ctx, request), { ok: false, error });
}

test('片单每页四条，八部短片与独立片库一致，详情无需先加载列表', async () => {
  const ctx = createContext();
  const first = await run(ctx, list);
  const second = await run(ctx, { ...list, page: 2 });
  const cards = [...first.items, ...second.items];
  assert.deepEqual(first, { ok: true, meta, items: cards.slice(0, 4) });
  assert.deepEqual(second, { ok: true, meta, items: cards.slice(4) });
  assert.deepEqual(await run(ctx, { ...list, page: 3 }), { ok: true, meta, items: [] });
  assert.equal(films.length, 8);
  assert.deepEqual(ids(cards).sort(), ids(films).sort());
  assert.equal(new Set(cards.map(card => card.subtitle)).size, 8);
  for (const card of cards) {
    const { id, title, intro } = films.find(clip => clip.id === card.id);
    const link = 'luma:clip:' + id;
    assert.deepEqual(card, { id, title, link, subtitle: card.subtitle, type: 'url' });
    assert.match(card.subtitle, /[\u4e00-\u9fff]/);
    assert.deepEqual(await run(createContext(), detail(link)), {
      ok: true, meta, items: [{ ...card, description: intro }]
    });
  }
  assert.deepEqual(await run(ctx, detail('luma:clip:unknown')), { ok: true, meta, items: [] });
  assert.throws(() => ctx.loadDetail({ link: cards[0].link }), /链接/);
});

test('中英片名、年份、类型均可检索，先匹配再分页，特殊字符按字面处理', async () => {
  const ctx = createContext();
  for (const film of films) {
    for (const keyword of [film.title, ` ${film.en.toUpperCase()} `, String(film.year)]) {
      assert.deepEqual(ids((await run(ctx, search(keyword))).items), [film.id]);
    }
  }
  assert.deepEqual(ids((await run(ctx, search('动作'))).items), ['hero', 'charge']);
  for (const page of [1, 2, 3]) {
    assert.deepEqual(await run(ctx, search('20', page)), await run(ctx, { ...list, page }));
  }
  assert.deepEqual(await run(ctx, search('";throw new Error()//')), { ok: true, meta, items: [] });
});

test('按元数据选择第一个视频入口、顶层搜索及固定详情，只传约定的字符串参数', async () => {
  const ctx = createContext();
  const calls = [];
  const m = ctx.WidgetMetadata;
  // 单独构造一个只有 page 默认参数的入口，确保不注入片单其他筛选项。
  delete m.globalParams;
  m.modules.unshift({ type: 'stream', functionName: 'ignored', title: '资源' },
    { type: 'video', functionName: 'picks', title: '推荐', params:[{name:'page',title:'页码',type:'page'}] });
  m.search.params = [{name:'page',title:'页码',type:'page'}];
  m.search.functionName = 'lookup';
  m.detailFunctionName = 'ignored';
  const keyword = ' 春天\n"\\ ';
  const link = 'luma:clip:spring';
  for (const name of ['picks', 'lookup', 'loadDetail']) {
    ctx[name] = (...args) => { calls.push([name, ...args]); return []; };
  }
  // 列表请求夹带关键词或链接会被拒绝，入口不会收到未声明字段。
  await fails(ctx, { ...list, keyword, link }, 'argument');
  for (const req of [list, search(keyword, 2), detail(link)]) {
    assert.deepEqual(await run(ctx, req), { ok: true, meta, items: [] });
  }
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['picks', { page: '1' }], ['lookup', { page: '2', keyword }], ['loadDetail', link]
  ]);
  assert.equal((await run(createContext(), list)).items.length, 4);
});

test('元数据和入口缺失、格式错误或属性访问异常时返回对应错误码', async () => {
  await fails(createContext(false), list, 'metadata');
  for (const patch of [{ title: '  ' }, { version: 1 }, { id: '' }, { requiredVersion: null }, { modules: {} }]) {
    const ctx = createContext();
    Object.assign(ctx.WidgetMetadata, patch);
    await fails(ctx, list, 'metadata');
  }
  const ctx = createContext();
  for (const name of ['missing', 'constructor', 'Object', 'lumaRun', 'search()', 'a.b', 42]) {
    ctx.WidgetMetadata.modules[0].functionName = name;
    await fails(ctx, list, 'entry');
  }
  ctx.WidgetMetadata.modules = [];
  await fails(ctx, list, 'entry');
  delete ctx.WidgetMetadata.search;
  await fails(ctx, search('春'), 'entry');
  ctx.loadDetail = null;
  await fails(ctx, detail('luma:clip:hero'), 'entry');
  Object.defineProperty(ctx.WidgetMetadata, 'title', { get() { throw Error('内部细节'); } });
  await fails(ctx, list, 'metadata');
});

test('无效请求、越界页码、关键词和外部链接均在执行前拦截', async () => {
  const ctx = createContext();
  let count = 0;
  ctx.loadList = ctx.search = ctx.loadDetail = () => { count++; return []; };
  for (const req of [null, [], 'list', {}, { op: 'other', page: 1 },
    ...[0, -1, 2.5, '1', NaN, Infinity, 2 ** 53, undefined].map(page => ({ op: 'list', page })),
    search(null), search(123), search('字'.repeat(257)), detail({}), detail('https://example.org'),
    detail('luma:clip:../hero'), detail('luma:clip:hero?x'), detail('luma:clip:')]) {
    await fails(ctx, req, 'argument');
  }
  assert.equal(count, 0);
});

test('同步异常、异步拒绝不泄露细节，重复结算或宿主抛错也只回调一次', async () => {
  const ctx = createContext();
  ctx.loadList = () => { throw Error('内部细节'); };
  await fails(ctx, list, 'execution');
  ctx.loadList = async () => { throw Error('内部细节'); };
  await fails(ctx, list, 'execution');
  ctx.loadList = () => ({ then(resolve, reject) { resolve([]); reject('内部细节'); resolve(null); } });
  assert.deepEqual(await run(ctx, list, true), { ok: true, meta, items: [] });
});

test('结果只保留约定字段，拒绝错误形状、重复编号、外链和不对应的详情', async () => {
  const ctx = createContext();
  const card = (await run(ctx, list)).items[0];
  for (const raw of [null, card, [null], Array(1), [card, card], Array(33).fill(card),
    [{ ...card, type: 'tmdb' }], [{ ...card, id: 1 }], [{ ...card, title: '' }],
    [{ ...card, link: 'https://example.org' }], [{ ...card, subtitle: {} }],
    [{ ...card, get id() { throw Error('内部细节'); } }]]) {
    ctx.loadList = () => raw;
    await fails(ctx, list, 'result');
  }
  ctx.loadList = () => [{ ...card, extra: 1n, toJSON() { throw Error('额外字段'); } }];
  assert.deepEqual(await run(ctx, list), { ok: true, meta, items: [card] });
  ctx.loadDetail = () => card;
  await fails(ctx, detail(card.link), 'result');
  const item = { ...card, description: '简介' };
  ctx.loadDetail = async () => [item];
  await fails(ctx, detail('luma:clip:other'), 'result');
  assert.deepEqual(await run(ctx, detail(card.link)), { ok: true, meta, items: [item] });
});
