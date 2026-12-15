const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = name => readFileSync(join(__dirname, '../Luma/Web', name), 'utf8');

// 复用最小 DOM 桩，额外记录起播消息与 overlayExtras。
function harness() {
  const messages = [];
  const sent = [];
  const toasts = [];
  const nodes = new Map();
  const el = key => {
    if (!nodes.has(key)) nodes.set(key, {
      key, innerHTML: '', hidden: false, value: '', scrollTop: 0,
      insertAdjacentHTML(pos, html) { this.innerHTML = html + this.innerHTML; },
      remove() {}
    });
    return nodes.get(key);
  };
  const context = vm.createContext({
    webkit: { messageHandlers: { luma: { postMessage: m => messages.push(JSON.parse(JSON.stringify(m))) } } },
    document: {
      querySelector: sel => el(sel), querySelectorAll: () => [], addEventListener() {},
      body: el('body')
    },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { onLine: true }, performance: { now: () => 0 }, URL,
    addEventListener() {}, scrollY: 0, scrollTo() {},
    clearInterval, clearTimeout, setTimeout, setInterval, console
  });
  context.window = context;
  vm.runInContext(`
    function $(sel){return document.querySelector(sel)}
    var native=webkit.messageHandlers.luma;
    var layers=[], popup=document.querySelector('#overlay'), toasts=[], sent=[];
    function escapeText(t){return String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])}
    function icon(){return '<svg></svg>'}
    function header(t){return '<h1>'+escapeText(t)+'</h1>'}
    function act(a,body,cls){return '<button data-act="'+a+'" class="'+(cls||'')+'">'+body+'</button>'}
    function toast(m){toasts.push(m)}
    function paint(){}
    function showLayer(){}
    function openSource(source){sent.push(JSON.parse(JSON.stringify({kind:source.kind,url:source.url,
      session:source.session,subtitles:source.subtitles,start:source.start})));}
  `, context);
  for (const name of ['catalog', 'icons', 'modules']) {
    new vm.Script(read(name + '.js'), { filename: name + '.js' }).runInContext(context);
  }
  return { context, messages, toasts, sent: context.sent };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('外部线路起播带会话令牌，条目自带字幕随起播下发', () => {
  const { context, sent } = harness();
  const layer = { kind: 'externalDetail', moduleId: 'a.b', hasSubtitle: false, hasDanmu: false, episodes: [] };
  const item = {
    id: 'm1', type: 'url', title: '影片', mediaType: 'movie',
    externalSubtitles: [
      { url: 'https://cdn.example.com/a.srt', title: '简体中文', language: 'zh', isDefault: true },
      { url: 'javascript:alert(1)', title: '危险' }
    ]
  };
  context.startExternalStream({ url: 'https://cdn.example.com/v.m3u8', customHeaders: { Referer: 'x' } }, layer, item, null);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'stream');
  assert.match(sent[0].session, /^p\d+$/);
  // 条目自带字幕原样带出，危险地址在原生侧会被再次拒绝。
  assert.equal(sent[0].subtitles.length, 2);
  assert.equal(sent[0].subtitles[0].title, '简体中文');
  assert.equal(sent[0].subtitles[0].isDefault, true);
});

test('弹幕三段链按片名匹配番剧、按集数匹配分集，并回传 overlayExtras', async () => {
  const { context, messages } = harness();
  const layer = { kind: 'externalDetail', moduleId: 'a.b', hasSubtitle: false, hasDanmu: true };
  const item = { id: 'm1', type: 'url', title: '示例影片', mediaType: 'tv' };
  const episode = { id: 'e2', type: 'url', title: '第 2 集', season: 1, episode: 2 };
  const replies = {
    danmuSearch: { ok: true, items: [{ animeId: 'a9', animeTitle: '别的片' }, { animeId: 'a1', animeTitle: '示例影片' }] },
    danmuDetail: { ok: true, items: [{ episodeId: 'e1', episodeTitle: '第 1 集', episodeNumber: '1' },
      { episodeId: 'e2', episodeTitle: '第 2 集', episodeNumber: '2' }] },
    danmuComments: { ok: true, items: [{ t: 1, mode: 1, color: 16777215, text: '第 2 集弹幕' }] }
  };
  const collect = context.collectExtras('p7', layer, item, episode);
  for (let i = 0; i < 6; i++) await tick();
  // 每次 runExternal 都会发一条 module 消息，按 op 依次回复。
  const order = [];
  let guard = 0;
  while (guard++ < 10) {
    const pending = messages.filter(m => m.kind === 'module' && !m.done);
    if (!pending.length) { await tick(); continue; }
    const message = pending[0];
    message.done = true;
    order.push(message.request.op);
    context.lumaExternalReply(message.token, replies[message.request.op] || { ok: false, error: 'result' });
    await tick();
  }
  await collect;
  assert.deepEqual(order, ['danmuSearch', 'danmuDetail', 'danmuComments']);
  const extras = messages.find(m => m.kind === 'overlayExtras');
  assert.equal(extras.session, 'p7');
  assert.deepEqual(extras.danmu, [{ t: 1, mode: 1, color: 16777215, text: '第 2 集弹幕' }]);
  // 搜索按片名，分集按第 2 集，评论按 e2。
  const comment = messages.filter(m => m.kind === 'module').at(-1);
  assert.equal(comment.request.extra.commentId, 'e2');
  assert.equal(comment.request.extra.animeId, 'a1');
});

test('没有字幕与弹幕时不发 overlayExtras，失败也不影响起播', async () => {
  const { context, messages } = harness();
  const layer = { kind: 'externalDetail', moduleId: 'a.b', hasSubtitle: false, hasDanmu: false };
  await context.collectExtras('p8', layer, { id: 'm1', title: '影片' }, null);
  assert.equal(messages.length, 0);
  // 弹幕链中途失败时安静结束，不抛异常。
  const failing = { kind: 'externalDetail', moduleId: 'a.b', hasSubtitle: false, hasDanmu: true };
  const job = context.collectExtras('p9', failing, { id: 'm1', title: '影片' }, null);
  for (let i = 0; i < 4; i++) await tick();
  const pending = messages.filter(m => m.kind === 'module' && !m.done);
  if (pending.length) context.lumaExternalReply(pending[0].token, { ok: false, error: 'execution' });
  await job;
  assert.equal(messages.some(m => m.kind === 'overlayExtras'), false);
});

test('字幕入口结果最多取 4 条，标题回落到片名', async () => {
  const { context, messages } = harness();
  const layer = { kind: 'externalDetail', moduleId: 'a.b', hasSubtitle: true, hasDanmu: false };
  const job = context.collectExtras('pa', layer, { id: 'm1', title: '影片', mediaType: 'movie' }, null);
  for (let i = 0; i < 4; i++) await tick();
  const request = messages.find(m => m.kind === 'module');
  assert.equal(request.request.op, 'subtitle');
  assert.equal(request.request.context.title, '影片');
  context.lumaExternalReply(request.token, { ok: true, items: Array.from({ length: 6 }, (_, i) =>
    ({ url: 'https://cdn.example.com/' + i + '.srt', title: '字幕' + i })) });
  await job;
  const extras = messages.find(m => m.kind === 'overlayExtras');
  assert.equal(extras.subtitles.length, 4);
  assert.equal(extras.danmu, undefined);
});
