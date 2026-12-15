const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ctx = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
vm.runInContext(readFileSync(join(__dirname, '../Luma/Web/modules/items.js'), 'utf8'), ctx);
const decode = ctx.lumaNormalizeItems;
const invalid = (...args) => assert.throws(() => decode(...args));
// 转换跨 VM 的原型，保留 undefined 等 JSON 会忽略的字段。
const items = (...args) => structuredClone(decode(...args));
const local = { showcase: true };
const clip = { id: 'a-1', type: 'url', title: '春', subtitle: '清晨', link: 'luma:clip:a-1' };
const card = { id: 'a', type: 'url', link: 'example:a' };
const movie = { id: 7, type: 'tmdb', mediaType: 'movie' };
const tv = { ...movie, mediaType: 'tv' };

test('仅声明一个全局函数，三种操作均同步返回数组', () => {
  assert.deepEqual(Object.keys(ctx), ['lumaNormalizeItems']);
  for (const op of ['list', 'search', 'detail']) {
    assert.ok(Array.isArray(decode([], op)));
    assert.deepEqual(items([], op), []);
    for (const bad of [null, [null], Array(1), [1], [[]]]) invalid(bad, op);
  }
  invalid(card, 'list');
  invalid(card, 'search');
  invalid([], 'stream');
  invalid([], 'list', { showcase: 'true' });
});

test('内置片单仅保留原始字段，限制 32 项且编号唯一', () => {
  const rows = Array.from({ length: 33 }, (_, i) => ({ ...clip, id: String(i), link: `luma:clip:${i}` }));
  assert.deepEqual(items(rows.slice(0, 32), 'list', local), rows.slice(0, 32));
  assert.deepEqual(items([{ ...clip, rating: 9, extra: 1n }], 'search', local), [clip]);
  invalid(rows, 'list', local);
  invalid([clip, clip], 'search', local);
  for (const patch of [{ id: 1 }, { type: 'tmdb' }, { title: ' ' }, { subtitle: undefined },
    { title: 'a'.repeat(257) }, { description: '' }, { link: 'https://example.org' },
    { link: 'luma:clip:b' }, { id: '../x', link: 'luma:clip:../x' }]) {
    invalid([{ ...clip, ...patch }], 'list', local);
  }
});

test('内置详情可为空，非空时限一条且链接匹配、简介必填', () => {
  const opts = { ...local, link: clip.link };
  const row = { ...clip, description: '简介' };
  for (const raw of [row, [row]]) assert.deepEqual(items(raw, 'detail', opts), [row]);
  assert.deepEqual(items([], 'detail', opts), []);
  invalid([], 'detail', { ...local, link: 'https://example.org' });
  invalid(row, 'detail', { ...local, link: 'luma:clip:b' });
  for (const raw of [clip, [row, row], { ...row, description: 'a'.repeat(2049) }]) invalid(raw, 'detail', opts);
});

test('同号电影、剧集、人物共存，重复身份只在同一组内拒绝', () => {
  const person = { id: 7, mediaType: 'person', title: '演员', avatar: '/a.jpg' };
  const rows = [movie, tv, person, { ...card, id: 7 }];
  assert.deepEqual(items(rows, 'search'), [movie, tv, { ...person, type: 'person' }, rows[3]]);
  invalid([movie, movie], 'list');
  invalid([person, { id: 7, type: 'person' }], 'search');
  invalid({ ...card, relatedItems: [tv, tv] }, 'detail');
  const parent = { ...movie, childItems: [tv], relatedItems: [tv] };
  assert.deepEqual(items(parent, 'detail'), [parent]);
});

test('通用详情可返回对象或多项，保留展示字段并将评分转为数字', () => {
  const opts = { showcase: false, link: card.link };
  const row = { ...card, title: '春', subtitle: '清晨', description: '简介', language: 'zh',
    posterPath: '/p.jpg', coverUrl: 'https://example.org/a.jpg', coverRatio: 0.75,
    releaseDate: '2026-01-01', rating: '8.4', duration: 120, durationText: '2 分钟',
    backdropPaths: ['/a.jpg', '/b.jpg'], genreItems: [{ id: '18', title: '剧情' }],
    peoples: [{ id: 2, title: '甲', avatar: '/x.jpg', role: '导演' }] };
  const expected = { ...row, rating: 8.4 };
  assert.deepEqual(items(row, 'detail', opts), [expected]);
  assert.deepEqual(items([row, movie], 'detail', opts), [expected, movie]);
});

test('分集可省略链接，所有层级均过滤请求头、播放配置和未知字段', () => {
  const hidden = { headers: { Cookie: 'x' }, customHeaders: { Authorization: 'x' }, token: 'x',
    videoUrl: 'https://example.org/v', previewUrl: 'x', actions: [{}], externalSubtitles: [{}] };
  const episode = { id: 1, type: 'url', season: 0, episode: 1 };
  const person = { id: 'actor', title: '演员' };
  const row = { ...card, ...hidden, episodeItems: [{ ...episode, ...hidden }],
    peoples: [{ ...person, ...hidden }], relatedItems: [{ ...movie, ...hidden }] };
  assert.deepEqual(items(row, 'detail'), [{ ...card, episodeItems: [episode], peoples: [person], relatedItems: [movie] }]);
});

test('拒绝缺失身份、错误的 TMDB 类型和畸形展示字段', () => {
  for (const patch of [{ type: undefined }, { type: 'stream' }, { link: undefined }, { id: '' },
    { id: 2 ** 53 }, { id: 1.5 }, { title: {} }, { rating: ' ' }, { rating: '8分' }, { rating: NaN },
    { episode: 1.5 }, { duration: Infinity }, { coverRatio: '1' }, { backdropPaths: ['a', 1] },
    { genreItems: [{}] }, { peoples: [null] }, { relatedItems: movie }, { episodeItems: Array(1) }]) {
    invalid([{ ...card, ...patch }], 'list');
  }
  for (const patch of [{ id: '7' }, { id: 0 }, { mediaType: 'person' }, { mediaType: undefined }]) {
    invalid([{ ...movie, ...patch }], 'search');
  }
});

test('拒绝危险协议、内嵌账号和常见鉴权参数', () => {
  for (const link of ['javascript:alert(1)', 'data:text/html,x', 'https://user:pass@example.org/a',
    'example:a?%74oken=x', 'https://example.org/a?api_key=x', 'a#access_token=x']) {
    invalid([{ ...card, link }], 'list');
    invalid({ ...card, backdropPaths: [link] }, 'detail');
  }
});

test('不读取继承字段，不执行 getter 或 toJSON', () => {
  let calls = 0;
  const row = { ...card, get headers() { calls++; }, toJSON() { calls++; } };
  assert.deepEqual(items([row], 'list'), [card]);
  invalid([Object.create(card)], 'list');
  invalid([{ ...card, get title() { calls++; } }], 'list');
  invalid(Object.defineProperty([], 0, { get() { calls++; } }), 'search');
  assert.equal(calls, 0);
});

test('限制单组 100 项、共享预算 512 项和三层子项，拒绝循环', () => {
  const rows = Array.from({ length: 100 }, (_, id) => ({ ...card, id }));
  assert.equal(decode(rows, 'list').length, 100);
  invalid([...rows, card], 'list');
  const groups = rows.slice(0, 5).map(row => ({ ...row, childItems: rows }));
  groups[0].backdropPaths = Array(7).fill('/a.jpg');
  assert.equal(decode(groups, 'list').length, 5);
  groups[0].backdropPaths.push('/b.jpg');
  invalid(groups, 'list');
  const wrap = row => ({ ...card, relatedItems: [row] });
  const deep = wrap(wrap(wrap(movie)));
  assert.deepEqual(items(deep, 'detail'), [deep]);
  invalid(wrap(deep), 'detail');
  const loop = { ...card };
  loop.childItems = [loop];
  invalid(loop, 'detail');
});
