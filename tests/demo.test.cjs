const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = file => readFileSync(join(__dirname, '../Luma/Web', file), 'utf8');
const engine = ['engine/shim.js', 'engine/runtime.js', 'engine/parameters.js', 'engine/items.js']
  .map(name => new vm.Script(read(name)));
const demo = readFileSync(join(__dirname, '../samples/luma-demo.js'), 'utf8');

function create() {
  const ctx = vm.createContext({
    __lumaCallSync() { return '{"value":null}'; },
    __lumaLanguage: 'zh-CN', __lumaTimezone: 'Asia/Shanghai'
  }, { codeGeneration: { strings: false, wasm: false } });
  for (const script of engine) script.runInContext(ctx);
  new vm.Script(demo, { filename: 'luma-demo.js' }).runInContext(ctx);
  return ctx;
}
async function run(ctx, request) {
  const out = [];
  ctx.lumaRun(request, value => out.push(value), { builtin: false, env: { language: 'zh-CN', timezone: 'Asia/Shanghai' } });
  for (let i = 0; i < 400 && !out.length; i++) await new Promise(r => setImmediate(r));
  assert.equal(out.length, 1);
  return JSON.parse(out[0]);
}

test('演示模块声明了资源、字幕与弹幕能力', async () => {
  const view = (await run(create(), { op: 'inspect' })).view;
  assert.equal(view.hasResource, true);
  assert.equal(view.hasSubtitle, true);
  assert.equal(view.hasDanmu, true);
  assert.deepEqual(view.entries.map(e => e.id), ['check']);
});

test('字幕入口可以只给正文，不用 url', async () => {
  const reply = await run(create(), { op: 'subtitle', page: 1, context: { title: '自检' }, params: {} });
  assert.equal(reply.ok, true);
  assert.equal(reply.items.length, 2);
  assert.equal(reply.items[0].title, '简体中文');
  assert.ok(reply.items[0].content.includes('-->'));
  assert.equal(reply.items[1].title, 'English');
});

test('弹幕三段链返回可渲染的条目', async () => {
  const ctx = create();
  const search = await run(ctx, { op: 'danmuSearch', page: 1, extra: { title: '自检' } });
  assert.equal(search.items[0].animeId, 'demo-anime');
  const detail = await run(ctx, { op: 'danmuDetail', page: 1, extra: { animeId: 'demo-anime' } });
  assert.equal(detail.items.length, 2);
  const comments = await run(ctx, { op: 'danmuComments', page: 1, extra: { animeId: 'demo-anime', commentId: 'demo-ep-1' } });
  assert.equal(comments.items.length, 15);
  for (const row of comments.items) {
    assert.equal(typeof row.t, 'number');
    assert.ok(row.t >= 0);
    assert.ok([1, 4, 5].includes(row.mode));
    assert.ok(row.text.length > 0);
  }
});

test('条目自带字幕支持 content 内联，详情页可据此提示', async () => {
  const src = `var WidgetMetadata={id:'a.b',title:'t',version:'1.0.0',requiredVersion:'0.0.1',
    modules:[{id:'list',title:'列表',functionName:'list'}]};
    function list(){return [{id:'1',type:'url',title:'片',link:'x',
      externalSubtitles:[{title:'中文',content:'1\\n00:00:01,000 --> 00:00:03,000\\n你好\\n'}]}]}`;
  const ctx = vm.createContext({ __lumaCallSync() { return '{"value":null}'; }, __lumaLanguage: 'zh-CN' },
    { codeGeneration: { strings: false, wasm: false } });
  for (const script of engine) script.runInContext(ctx);
  new vm.Script(src).runInContext(ctx);
  const reply = await run(ctx, { op: 'list', page: 1, params: {} });
  assert.equal(reply.ok, true);
  assert.equal(reply.items[0].externalSubtitles[0].content.includes('你好'), true);
});
