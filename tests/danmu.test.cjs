const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = file => readFileSync(join(__dirname, '../Luma/Web', file), 'utf8');
const engine = ['engine/shim.js', 'engine/runtime.js', 'engine/parameters.js', 'engine/items.js']
  .map(name => new vm.Script(read(name)));

function create(app) {
  const requests = [];
  const ctx = vm.createContext({
    __lumaCallSync(method, payload) {
      const params = JSON.parse(payload);
      if (method === 'storage.getItem') return JSON.stringify({ value: null });
      if (method === 'storage.setItem' || method === 'storage.removeItem' || method === 'storage.clear') return '{"value":true}';
      if (method === 'storage.keys') return '{"value":[]}';
      if (method === 'request') {
        requests.push(params);
        return JSON.stringify({ data: '', statusCode: 200, headers: {} });
      }
      return JSON.stringify({ error: '不支持的宿主操作' });
    },
    __lumaLanguage: 'zh-CN',
    __lumaTimezone: 'Asia/Shanghai'
  }, { codeGeneration: { strings: false, wasm: false } });
  for (const script of engine) script.runInContext(ctx);
  new vm.Script(app, { filename: 'module.js' }).runInContext(ctx);
  return { ctx, requests };
}

async function run(handle, request) {
  const replies = [];
  handle.ctx.lumaRun(request, value => replies.push(value), { builtin: false, env: { language: 'zh-CN', timezone: 'Asia/Shanghai' } });
  for (let i = 0; i < 300 && replies.length === 0; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(replies.length, 1, '应当只回调一次');
  return JSON.parse(replies[0]);
}

const moduleSource = `
var WidgetMetadata = {
  id: 'example.danmu', title: '弹幕示例', version: '1.0.0', requiredVersion: '0.0.7',
  modules: [
    { id: 'list', title: '片库', functionName: 'catalog' },
    { id: 'searchDanmu', title: '搜索番剧', type: 'danmu', functionName: 'findAnime' },
    { id: 'getDetail', title: '加载分集', type: 'danmu', functionName: 'findEpisodes' },
    { id: 'getComments', title: '加载弹幕', type: 'danmu', functionName: 'findComments' },
    { id: 'getCommentsWithSegmentTime', title: '分段弹幕', type: 'danmu', functionName: 'findSegments' }
  ]
};
function catalog() { return [{ id: 'm1', type: 'url', title: '影片', link: 'a:1' }]; }
function findAnime(params) {
  return { animes: [{ animeId: 'a1', animeTitle: params.title || '未知' }, { bangumiId: 9, animeTitle: '另一部' }] };
}
function findEpisodes(params) {
  if (!params.animeId) throw new Error('缺少 animeId');
  return [{ episodeId: 'e1', episodeTitle: '第 1 集', episodeNumber: 1 },
          { episodeId: 'e2', episodeTitle: '第 2 集', episodeNumber: 2 }];
}
function findComments(params) {
  if (!params.commentId) throw new Error('缺少 commentId');
  if (params.commentId === 'e1') return { comments: [{ p: '1.5,1,16777215', m: '第一集弹幕' }] };
  return { comments: [{ p: '2,5,16711680', m: '第二集弹幕' }] };
}
function findSegments(params) {
  return [[0.5, 1, 16777215, '', '分段一'], [1.5, 4, 255, '', '分段二']];
}
`;

test('弹幕入口按固定 id 调用，上下文只传声明字段', async () => {
  const handle = create(moduleSource);
  const search = await run(handle, { op: 'danmuSearch', page: 1,
    extra: { title: '片名', seriesName: '剧名', episode: 3, contentType: 'video' } });
  assert.equal(search.ok, true);
  assert.deepEqual(search.items, [{ animeId: 'a1', animeTitle: '片名' }, { animeId: '9', animeTitle: '另一部', bangumiId: '9' }]);

  const detail = await run(handle, { op: 'danmuDetail', page: 1, extra: { animeId: 'a1', episode: '3' } });
  assert.equal(detail.ok, true);
  assert.equal(detail.items.length, 2);
  assert.equal(detail.items[0].episodeId, 'e1');
  assert.equal(detail.items[1].episodeNumber, '2');

  const comments = await run(handle, { op: 'danmuComments', page: 1, extra: { animeId: 'a1', commentId: 'e2' } });
  assert.equal(comments.ok, true);
  assert.deepEqual(comments.items, [{ t: 2, mode: 5, color: 16711680, text: '第二集弹幕' }]);
});

test('带 segmentTime 时优先使用分段入口', async () => {
  const handle = create(moduleSource);
  const reply = await run(handle, { op: 'danmuComments', page: 1,
    extra: { animeId: 'a1', commentId: 'e1', segmentTime: '30' } });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.items.map(item => item.text), ['分段一', '分段二']);
  assert.deepEqual(reply.items.map(item => item.mode), [1, 4]);
});

test('缺少入口时报 entry，未声明的上下文字段不会传给模块', async () => {
  const broken = create(moduleSource.replace(/,\s*\{\s*id: 'searchDanmu'[\s\S]*?\},/, ','));
  const reply = await run(broken, { op: 'danmuSearch', page: 1, extra: { title: '片名' } });
  assert.equal(reply.ok, false);
  assert.equal(reply.error, 'entry');

  const handle = create(`
var WidgetMetadata = { id: 'x.log', title: '记录', version: '1.0.0', requiredVersion: '0.0.7',
  modules: [
    { id: 'searchDanmu', title: '搜索', type: 'danmu', functionName: 'find' },
    { id: 'getDetail', title: '分集', type: 'danmu', functionName: 'detail' },
    { id: 'getComments', title: '弹幕', type: 'danmu', functionName: 'comments' }
  ] };
function find(p) { return { animes: [{ animeId: 'a1', animeTitle: '片名' }], keys: Object.keys(p).sort().join(',') }; }
function detail() { return [{ episodeId: 'e1', episodeTitle: '第 1 集' }]; }
function comments() { return { comments: [[1, 1, 16777215, '', '第一集']] }; }`);
  const search = await run(handle, { op: 'danmuSearch', page: 1, extra: { title: '片名', link: 'secret:1', url: 'https://x' } });
  // 解码只保留约定字段，其它字段即使模块回传也不会进入结果。
  assert.equal(search.items[0].keys, undefined);
});
