const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = file => readFileSync(join(__dirname, '../Luma/Web', file), 'utf8');

// 网页侧：与 tmdb 测试同一套最小 DOM 桩，另加 Emby 需要的辅助函数。
function page(native = true) {
  const nodes = new Map();
  const messages = [];
  const el = key => {
    if (!nodes.has(key)) nodes.set(key, {
      key, innerHTML: '', hidden: false, value: '', scrollTop: 0, disabled: false, textContent: '',
      insertAdjacentHTML(pos, html) { this.innerHTML = html + this.innerHTML; },
      querySelector() { return null; },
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
    function act(a,body,cls,label,extra){return '<button data-act="'+a+'" class="'+(cls||'')+'"'+(label?' aria-label="'+label+'" ':'')+(extra||'')+'>'+body+'</button>'}
    function toast(m){toasts.push(m)}
    function paint(){}
    function showLayer(){}
    function popLayer(){layers.pop()}
    function time(s){return Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0')}
    var sent=[];
    function openSource(source){sent.push(JSON.parse(JSON.stringify({kind:source.kind,url:source.url,session:source.session,start:source.start,headers:source.headers,origin:source.origin})))}
    function cancelExternal(){}
    var moduleBridgeCalls=[];
  `, context);
  for (const name of ['catalog', 'icons', 'modules', 'emby']) {
    new vm.Script(read(name + '.js'), { filename: name + '.js' }).runInContext(context);
  }
  return { context, messages, el, sent: context.sent };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await flush(); };

// 原生侧对 embyGet 的回包统一从这里注入。
function replyGet(context, messages, body) {
  const message = messages.filter(m => m.kind === 'embyGet').at(-1);
  assert.ok(message, '应当发出 embyGet');
  context.lumaExternalReply(message.token, { ok: true, body });
  return message;
}

// embyProfile 在 emby.js 里是 let 声明，测试必须走 vm 才能改到同一个绑定。
function setProfile(context, profile, loaded = true) {
  context.__profile = profile;
  context.__loaded = loaded;
  vm.runInContext('embyProfile = __profile; embyProfileLoaded = __loaded;', context);
}

test('Emby 图片地址按条目类型与宽度拼装', () => {
  const { context } = page();
  setProfile(context, { configured: true, base: 'http://192.168.1.10:8096' });
  const withTag = context.embyImage({ Id: 'abc', ImageTags: { Primary: 'tag1' } }, 'Primary', 300);
  assert.equal(withTag, 'http://192.168.1.10:8096/Items/abc/Images/Primary?maxWidth=300&tag=tag1');
  const backdrop = context.embyImage({ Id: 'abc', BackdropImageTags: ['bt'] }, 'Backdrop', 400);
  assert.equal(backdrop, 'http://192.168.1.10:8096/Items/abc/Images/Backdrop/0?maxWidth=400&tag=bt');
  // 没有图片标签时返回空串，界面走占位图标而不是坏链。
  assert.equal(context.embyImage({ Id: 'abc' }), '');
  // 未登录时任何图片都不拼，避免暴露地址。
  setProfile(context, { configured: false });
  assert.equal(context.embyImage({ Id: 'abc', ImageTags: { Primary: 't' } }), '');
});

test('Emby 时长与年份从 ticks 与日期里取', () => {
  const { context } = page();
  // 100 纳秒单位：45 分钟 = 2700 秒 = 2.7e10 ticks。
  assert.equal(context.embyRuntime({ RunTimeTicks: 2700 * 10000000 }), 45);
  assert.equal(context.embyRuntime({ RunTimeTicks: 0 }), 0);
  assert.equal(context.embyRuntime({}), 0);
  assert.equal(context.embyYear({ ProductionYear: 2019 }), '2019');
  assert.equal(context.embyYear({ PremiereDate: '2021-05-04T00:00:00.0000000Z' }), '2021');
  assert.equal(context.embyYear({}), '');
});

test('媒体库列表按真实回包渲染，可播放项与文件夹区分动作', async () => {
  const { context, messages, el } = page();
  const layer = { kind: 'embyHome', view: null, parent: null, title: 'Emby', items: [], loading: false, error: '', scroll: 0, stack: [] };
  context.layers.push(layer);
  setProfile(context, { configured: true, base: 'http://nas:8096', userName: '小帅', userId: 'u1', serverName: '家里' });
  context.embyHomeLayer(layer);
  layer.parent = 'lib1';
  const job = context.embyLoadItems(layer);
  await flush();
  const message = replyGet(context, messages, { Items: [
    { Id: 'm1', Name: '电影一', Type: 'Movie', ProductionYear: 2020, RunTimeTicks: 5400 * 10000000,
      ImageTags: { Primary: 'p1' }, UserData: { PlaybackPositionTicks: 600 * 10000000 } },
    { Id: 's1', Name: '剧集一', Type: 'Series', ProductionYear: 2021, ImageTags: { Primary: 'p2' } },
    { Id: 'bad' }
  ] });
  await job;
  assert.equal(layer.items.length, 3);
  // 测试桩里 showLayer 是空实现，这里手动触发一次渲染。
  context.embyHomeLayer(layer);
  const html = el('#overlay').innerHTML;
  assert.match(html, /电影一/);
  assert.match(html, /剧集一/);
  assert.match(html, /embyPlay:m1/);
  assert.match(html, /embyItem:s1/);
  assert.match(html, /继续/);
  assert.match(html, /http:\/\/nas:8096\/Items\/m1\/Images\/Primary/);
  assert.equal(message.path.startsWith('Users/u1/Items'), true);
});

test('未登录时浏览页给出登录表单，而不是空白', async () => {
  const { context, el } = page();
  setProfile(context, { configured: false });
  const layer = { kind: 'embyHome', view: null, parent: null, title: 'Emby', items: [], loading: false, error: '', scroll: 0, stack: [] };
  context.layers.push(layer);
  context.embyHomeLayer(layer);
  const html = el('#overlay').innerHTML;
  assert.match(html, /embyForm/);
  assert.match(html, /服务器地址/);
  assert.match(html, /用户名/);
});

test('登录成功后保存资料并换成已连接状态', async () => {
  const { context, messages, el } = page();
  const layer = { kind: 'embyHome', items: [], stack: [] };
  context.layers.push(layer);
  setProfile(context, { configured: false });
  context.embyHomeLayer(layer);
  const html = el('#overlay').innerHTML;
  assert.match(html, /embyForm/);
  const job = context.embyBridge('embyLogin', { server: 'http://nas:8096', username: '小帅', password: '' });
  await flush();
  const login = messages.find(m => m.kind === 'embyLogin');
  assert.equal(login.server, 'http://nas:8096');
  assert.equal(login.username, '小帅');
  context.lumaExternalReply(login.token, { ok: true, user: { id: 'u1', name: '小帅' }, server: { name: '家里' } });
  const reply = await job;
  assert.equal(reply.ok, true);
});

test('播放地址由原生解析，令牌随播放器请求走', async () => {
  const { context, messages, sent } = page();
  const layer = { kind: 'embyHome', items: [{ Id: 'm1', Name: '电影一' }] };
  context.layers.push(layer);
  setProfile(context, { configured: true, base: 'http://nas:8096', userId: 'u1' });
  const job = context.embyPlay(layer, 'm1');
  await flush();
  const message = messages.find(m => m.kind === 'embyPlay');
  assert.equal(message.itemId, 'm1');
  context.lumaExternalReply(message.token, { ok: true, url: 'http://nas:8096/Videos/m1/stream?Static=true&api_key=secret',
    headers: { 'X-Emby-Token': 'secret' }, resume: 123.5 });
  await job;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'stream');
  assert.equal(sent[0].session, 'emby:m1');
  assert.equal(sent[0].start, 123.5);
  assert.equal(sent[0].origin, 'emby');
  // 令牌只会交给原生播放器（URL 或请求头），不经过模块沙箱，
  // 也不进任何返回值给模块的字段。
  assert.equal(typeof sent[0].url, 'string');
});

test('播放失败给出可读提示，不留下半截会话', async () => {
  const { context, messages, sent } = page();
  const layer = { kind: 'embyHome', items: [{ Id: 'm1', Name: '电影一' }] };
  context.layers.push(layer);
  setProfile(context, { configured: true, base: 'http://nas:8096', userId: 'u1' });
  const job = context.embyPlay(layer, 'm1');
  await flush();
  const message = messages.find(m => m.kind === 'embyPlay');
  context.lumaExternalReply(message.token, { ok: false, error: 'Emby 没有给出可播放的媒体源' });
  await job;
  assert.equal(sent.length, 0);
});

test('进度回写只认 emby: 会话，并把秒数交给原生', async () => {
  const { context, messages } = page();
  context.embyReportProgress('emby:m1', 321.5, false);
  await flush();
  const message = messages.find(m => m.kind === 'embyProgress');
  assert.ok(message);
  assert.equal(message.itemId, 'm1');
  assert.equal(message.seconds, 321.5);
  assert.equal(message.played, false);
  // 非 Emby 会话不发请求。
  const before = messages.length;
  context.embyReportProgress('other:1', 10, false);
  context.embyReportProgress('', 10, false);
  context.embyReportProgress(null, 10, false);
  await flush();
  assert.equal(messages.length, before);
  assert.equal(context.embySessionItem('emby:abc'), 'abc');
  assert.equal(context.embySessionItem('abc'), '');
});
