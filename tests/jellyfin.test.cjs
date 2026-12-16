const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const read = name => readFileSync(join(__dirname, '../Luma/Web', name + '.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await flush(); };
const profile = (extra = {}) => ({ configured: true, base: 'https://nas/jellyfin', userId: 'ju1', userName: '小映', serverName: '家里的库', ...extra });

// 与 Emby 测试相同的 vm + moduleBridge 原生回包桩，额外模拟容器内表单及 showLayer 的滚动恢复。
function page(native = true) {
  const nodes = new Map(), messages = [], writes = [];
  const el = key => {
    if (!nodes.has(key)) nodes.set(key, {
      key, innerHTML: '', value: '', scrollTop: 0, disabled: false, textContent: '', hidden: false,
      querySelector(selector) {
        const html = this.innerHTML || this.scope?.innerHTML || nodes.get('#overlay')?.innerHTML || '';
        if (selector === 'button[type="submit"]') return /type="submit"/.test(html) ? el('#submit') : null;
        if (selector.startsWith('#') && html.includes('id="' + selector.slice(1) + '"')) {
          const child = el(selector); child.scope = this; return child;
        }
        return null;
      },
      insertAdjacentHTML(_, html) { this.innerHTML += html; }, blur() {}, remove() {}
    });
    return nodes.get(key);
  };
  const context = vm.createContext({
    webkit: native ? { messageHandlers: { luma: { postMessage: msg => messages.push(JSON.parse(JSON.stringify(msg))) } } } : undefined,
    document: {
      querySelector: selector => selector === '#overlay' ? el(selector) : el('#overlay').querySelector(selector),
      querySelectorAll: () => [], body: el('body'), addEventListener() {}
    },
    localStorage: { getItem: () => null, setItem: (...args) => writes.push(args) },
    navigator: { onLine: true }, performance: { now: () => 0 }, URL, console,
    addEventListener() {}, scrollY: 0, scrollTo() {}, setTimeout, clearTimeout, setInterval, clearInterval
  });
  context.window = context;
  vm.runInContext(`
    function $(selector){return document.querySelector(selector)}
    var native=webkit?webkit.messageHandlers.luma:null;
    var layers=[],popup=document.querySelector('#overlay'),toasts=[],sent=[],renders=0,nativeSource=null;
    function escapeText(t){return String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])}
    function icon(){return '<svg></svg>'}
    function header(t){return '<h1>'+escapeText(t)+'</h1>'}
    function act(a,body,cls,label,extra){return '<button data-act="'+a+'" class="'+(cls||'')+'" '+(extra||'')+'>'+body+'</button>'}
    function time(s){return Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0')}
    function toast(message){toasts.push(message)}
    function showLayer(){
      renders++;const layer=layers.at(-1);
      if(layer?.kind==='jellyfinHome')jellyfinHomeLayer(layer);
      else if(!layer)popup.innerHTML='';
      popup.scrollTop=layer?.scroll||0;
    }
    function popLayer(){layers.pop();showLayer()}
    function openSource(source){sent.push(JSON.parse(JSON.stringify(source)));nativeSource=source}
    function paint(){}
    function cancelExternal(){}
  `, context);
  for (const name of ['catalog', 'icons', 'modules', 'emby', 'jellyfin']) {
    new vm.Script(read(name), { filename: name + '.js' }).runInContext(context);
  }
  return { context, messages, el, writes, sent: context.sent };
}
function setProfile(context, value, loaded = true) {
  context.__profile = value; context.__loaded = loaded;
  // 顶层 let 绑定必须在 vm 内赋值，不能写 context.jellyfinProfile。
  vm.runInContext('jellyfinProfile=__profile;jellyfinProfileLoaded=__loaded;', context);
}
function getProfile(context) { return vm.runInContext('jellyfinProfile', context); }
function layerOf(context, extra = {}) {
  const layer = { kind: 'jellyfinHome', view: { kind: 'views' }, parent: null, title: 'Jellyfin 媒体库',
    items: [], loading: false, loadingMore: false, error: '', moreError: '', scroll: 0, stack: [], seq: 0,
    nextStart: 0, total: null, hasMore: false, ...extra };
  context.layers.push(layer); return layer;
}
function pending(messages, kind) {
  const message = messages.filter(row => row.kind === kind).at(-1);
  assert.ok(message, '应发出 ' + kind); return message;
}
function reply(context, message, data) { context.lumaExternalReply(message.token, data); }
function body(context, messages, value) {
  const msg = pending(messages, 'jellyfinGet');
  const url = new URL(msg.path, 'https://nas/jellyfin/');
  assert.ok(['UserViews', 'Items'].includes(url.pathname.split('/').at(-1)), '只使用原生放行的新版路由');
  assert.equal(url.searchParams.get('userId'), getProfile(context).userId, '每次 GET 显式传当前 Jellyfin 用户');
  if (url.pathname.endsWith('/Items')) {
    assert.equal(url.searchParams.get('limit'), '100');
    assert.ok(url.searchParams.has('startIndex'));
    assert.equal(url.searchParams.get('enableUserData'), 'true');
    assert.equal(url.searchParams.get('recursive'), 'false');
    assert.equal(url.searchParams.get('fields'), 'Overview,ParentId');
    assert.ok(url.searchParams.has('parentId'));
  }
  assert.doesNotMatch(msg.path, /Users\//);
  reply(context, msg, { ok: true, body: value }); return msg;
}
const rows = (prefix, count, type = 'Movie') => Array.from({ length: count }, (_, n) => ({ Id: prefix + n, Name: prefix + n, Type: type }));
function fillLogin(state) {
  const { context, el } = state;
  const layer = layerOf(context); setProfile(context, { configured: false }); context.showLayer();
  el('#jellyfinServer').value = ' https://nas/jellyfin/ ';
  el('#jellyfinUser').value = ' 小映 ';
  el('#jellyfinPass').value = '仅用于提交的密码';
  return layer;
}
function submit(state) { return state.el('#jellyfinForm').onsubmit({ preventDefault() {} }); }

test('独立 Jellyfin 状态与桥接不读写 Emby 账号，状态仅保留展示字段', async () => {
  const { context, messages } = page();
  vm.runInContext('embyProfile={configured:true,base:"https://emby",userId:"eu"};embyProfileLoaded=true;', context);
  const job = context.jellyfinStatus(); await flush();
  reply(context, pending(messages, 'jellyfinStatus'), { ok: true, profile: profile({ token: '禁止缓存', accessToken: '私密' }) });
  const value = await job;
  assert.equal(value.base, 'https://nas/jellyfin'); assert.equal(value.userId, 'ju1');
  assert.equal(value.token, undefined); assert.equal(value.accessToken, undefined);
  assert.equal(vm.runInContext('embyProfile.base', context), 'https://emby');
  assert.ok(messages.every(row => row.kind.startsWith('jellyfin')));
  const count = messages.length; await context.jellyfinStatus(); assert.equal(messages.length, count);
  const force = context.jellyfinStatus(true); await flush();
  reply(context, pending(messages, 'jellyfinStatus'), { ok: true, profile: profile({ serverName: '更新后的库' }) });
  assert.equal((await force).serverName, '更新后的库');
});

test('图片保留 BaseUrl 子目录、编码路径和标签，不拼令牌；缺图用占位', () => {
  const { context } = page(); setProfile(context, profile({ base: 'https://nas/jellyfin///' }));
  const image = context.jellyfinImage({ Id: '片/1', ImageTags: { Primary: '图&签' } });
  assert.equal(image, 'https://nas/jellyfin/Items/%E7%89%87%2F1/Images/Primary?maxWidth=300&tag=%E5%9B%BE%26%E7%AD%BE');
  assert.equal(context.jellyfinImage({ Id: 'x', BackdropImageTags: ['b'] }, 'Backdrop', 400), 'https://nas/jellyfin/Items/x/Images/Backdrop/0?maxWidth=400&tag=b');
  assert.doesNotMatch(image, /token|api_key|authorization/i);
  assert.equal(context.jellyfinImage({ Id: 'none' }), '');
  assert.match(context.jellyfinCard({ Id: 'none', Type: 'Movie', Name: '无图' }), /posterFallback/);
  assert.equal(context.jellyfinImage({ Id: 'x', ImageTags: { Primary: 'p' } }, '../bad'), '');
  setProfile(context, { configured: false });
  assert.equal(context.jellyfinImage({ Id: 'x', ImageTags: { Primary: 'p' } }), '');
});

test('图片拒绝带凭据、查询参数或危险协议的 BaseUrl', () => {
  const { context } = page();
  for (const base of ['https://u:pass@nas/jellyfin', 'https://nas/jellyfin?api_key=秘密', 'javascript:alert(1)', 'https://nas/#token']) {
    setProfile(context, profile({ base }));
    assert.equal(context.jellyfinImage({ Id: 'x', ImageTags: { Primary: 'p' } }), '');
  }
});

test('100 纳秒 ticks 转分钟和续播秒数，坏数据不产生 NaN', () => {
  const { context } = page();
  assert.equal(context.jellyfinRuntime({ RunTimeTicks: 2700 * 1e7 }), 45);
  assert.equal(context.jellyfinRuntime({ RunTimeTicks: 1 }), 1);
  for (const ticks of [undefined, 0, -1, 'oops', Infinity]) {
    assert.equal(context.jellyfinRuntime({ RunTimeTicks: ticks }), 0);
    assert.equal(context.jellyfinResumeSeconds({ UserData: { PlaybackPositionTicks: ticks } }), 0);
  }
  assert.equal(context.jellyfinResumeSeconds({ UserData: { PlaybackPositionTicks: 123.5 * 1e7 } }), 123.5);
  assert.equal(context.jellyfinYear({ ProductionYear: 2024 }), '2024');
  assert.equal(context.jellyfinYear({ PremiereDate: '2021-05-04T00:00:00Z' }), '2021');
});

test('入口与未登录浏览页给出独立简体中文表单', async () => {
  const { context, messages, el } = page();
  assert.match(context.jellyfinEntryLink(), /data-act="jellyfin"/);
  assert.match(context.jellyfinEntryLink(), /id="jellyfinEntry"/);
  const job = context.openJellyfinHome(); await flush();
  reply(context, pending(messages, 'jellyfinStatus'), { ok: true, profile: { configured: false } });
  await job;
  assert.match(el('#overlay').innerHTML, /id="jellyfinBox"/);
  assert.match(el('#overlay').innerHTML, /id="jellyfinForm"/);
  assert.match(el('#overlay').innerHTML, /服务器地址/);
  assert.match(el('#overlay').innerHTML, /用户名/);
  assert.equal(messages.filter(row => row.kind === 'jellyfinGet').length, 0);
});

test('网页预览明确不可连接真实服务，即使调用表单或播放也不发桥接', async () => {
  const state = page(false), { context, el, messages, sent } = state;
  await context.openJellyfinHome();
  assert.match(el('#overlay').innerHTML, /网页预览不能连接 Jellyfin/);
  assert.match(el('#overlay').innerHTML, /type="submit" class="pill on" disabled/);
  el('#jellyfinPass').value = '私密'; await submit(state);
  assert.equal(el('#jellyfinPass').value, '');
  await context.jellyfinPlay(context.layers.at(-1), 'm1');
  assert.equal(messages.length, 0); assert.equal(sent.length, 0);
});

test('登录成功立即出媒体库，提交密码后清空且不保存，不改 Emby 状态', async () => {
  const state = page(), { context, messages, el, writes } = state;
  const layer = fillLogin(state);
  vm.runInContext('embyProfile={configured:true,userId:"eu"};', context);
  const job = submit(state); await flush();
  const login = pending(messages, 'jellyfinLogin');
  assert.equal(login.server, 'https://nas/jellyfin/'); assert.equal(login.username, '小映');
  assert.equal(login.password, '仅用于提交的密码'); assert.equal(el('#jellyfinPass').value, '');
  assert.equal(el('#submit').disabled, true);
  reply(context, login, { ok: true, profile: profile() }); await settle();
  const request = body(context, messages, { Items: [{ Id: 'lib', Name: '电影库', Type: 'CollectionFolder' }], TotalRecordCount: 1 });
  await job;
  assert.match(request.path, /^UserViews\?userId=ju1$/);
  assert.match(el('#overlay').innerHTML, /电影库/);
  assert.equal(layer.items.length, 1); assert.equal(el('#submit').disabled, false);
  assert.equal(writes.length, 0); assert.equal(vm.runInContext('embyProfile.userId', context), 'eu');
});

test('登录无 profile 回包时重新取状态再出库', async () => {
  const state = page(), { context, messages } = state; fillLogin(state);
  const job = submit(state); await flush();
  reply(context, pending(messages, 'jellyfinLogin'), { ok: true }); await settle();
  reply(context, pending(messages, 'jellyfinStatus'), { ok: true, profile: profile() }); await settle();
  body(context, messages, { Items: [], TotalRecordCount: 0 }); await job;
  assert.equal(getProfile(context).configured, true);
  assert.match(state.el('#overlay').innerHTML, /这里没有可显示的内容/);
});

test('登录失败提示可读错误并解锁表单，重复提交只发一次，密码不回填', async () => {
  const state = page(), { context, messages, el } = state; fillLogin(state);
  const job = submit(state); const duplicate = submit(state); await duplicate; await flush();
  assert.equal(messages.filter(row => row.kind === 'jellyfinLogin').length, 1);
  reply(context, pending(messages, 'jellyfinLogin'), { ok: false, error: '用户名或密码不正确' }); await job;
  assert.match(context.toasts.at(-1), /用户名或密码不正确/);
  assert.equal(el('#submit').disabled, false); assert.equal(el('#jellyfinPass').value, '');
  assert.equal(getProfile(context).configured, false);
});

test('登录校验拒绝 URL 凭据和空用户名，提交后仍清空密码', async () => {
  const state = page(), { messages, el } = state; fillLogin(state);
  el('#jellyfinServer').value = 'https://user:pass@nas/jellyfin';
  await submit(state);
  assert.equal(el('#jellyfinPass').value, ''); assert.equal(messages.length, 0);
  el('#jellyfinServer').value = 'https://nas/jellyfin'; el('#jellyfinUser').value = ' ';
  await submit(state); assert.equal(messages.length, 0);
});

test('条目目录每页 100 条并依 TotalRecordCount 显示加载更多', async () => {
  const { context, messages, el } = page(); setProfile(context, profile());
  const layer = layerOf(context, {view:{kind:'items'},parent:'lib'});
  const job = context.jellyfinLoadItems(layer); await settle();
  const first = body(context, messages, { Items: rows('库', 100, 'Folder'), TotalRecordCount: 102 }); await job;
  assert.match(first.path, /startIndex=0&limit=100/);
  assert.equal(layer.items.length, 100);
  assert.equal(layer.hasMore, true); assert.match(el('#overlay').innerHTML, /jellyfinMore/);
  el('#overlay').scrollTop = 750;
  const more = context.jellyfinMore(layer); const duplicate = context.jellyfinMore(layer); await duplicate; await flush();
  const next = body(context, messages, { Items: rows('额外库', 2, 'CollectionFolder'), TotalRecordCount: 102 }); await more;
  assert.match(next.path, /startIndex=100&limit=100/);
  assert.equal(messages.filter(row => row.kind === 'jellyfinGet').length, 2);
  assert.equal(layer.items.length, 102); assert.equal(layer.nextStart, 102); assert.equal(layer.hasMore, false);
  assert.equal(el('#overlay').scrollTop, 750);
  assert.doesNotMatch(el('#overlay').innerHTML, /data-act="jellyfinMore"/);
});

test('库、文件夹、剧集、季逐级查询，播放卡片显示续播秒数', async () => {
  const { context, messages, el } = page(); setProfile(context, profile());
  const root = { Id: 'lib', Name: '视频库', Type: 'CollectionFolder' };
  const layer = layerOf(context, { items: [root] }); context.showLayer();
  for (const item of [root, { Id: 'folder', Name: '文件夹', Type: 'Folder' },
    { Id: 'series', Name: '剧集', Type: 'Series' }, { Id: 'season', Name: '第一季', Type: 'Season' }]) {
    const job = context.jellyfinOpenFolder(layer, item); await flush();
    const nextItem = item.Id === 'lib' ? { Id: 'folder', Name: '文件夹', Type: 'Folder' } :
      item.Id === 'folder' ? { Id: 'series', Name: '剧集', Type: 'Series' } :
      item.Id === 'series' ? { Id: 'season', Name: '第一季', Type: 'Season' } :
      { Id: 'ep', Name: '第一集', Type: 'Episode', RunTimeTicks: 2700e7, UserData: { PlaybackPositionTicks: 123.5e7 } };
    const request = body(context, messages, { Items: [nextItem], TotalRecordCount: 1 }); await job;
    assert.match(request.path, new RegExp('^Items\\?userId=ju1&parentId=' + item.Id + '&startIndex=0&limit=100&enableUserData=true&recursive=false'));
    assert.equal(layer.title, item.Name);
  }
  assert.equal(layer.stack.length, 4); assert.match(el('#overlay').innerHTML, /jellyfinPlay:ep/);
  assert.match(el('#overlay').innerHTML, /45 分钟/); assert.match(el('#overlay').innerHTML, /123 秒/);
});

test('嵌套分页返回恢复父页的已加载页数、条目与真实滚动位置', async () => {
  const { context, messages, el } = page(); setProfile(context, profile());
  const folder = { Id: 'sub', Name: '子目录', Type: 'Folder' };
  const layer = layerOf(context, { view: { kind: 'items' }, parent: 'lib', items: [folder, ...rows('a', 99)], nextStart: 100, total: 101, hasMore: true });
  context.showLayer(); el('#overlay').scrollTop = 810;
  let job = context.jellyfinMore(layer); await flush();
  body(context, messages, { Items: rows('b', 1), TotalRecordCount: 101 }); await job;
  assert.equal(layer.items.length, 101); el('#overlay').scrollTop = 930;
  job = context.jellyfinOpenFolder(layer, folder); await flush();
  body(context, messages, { Items: rows('child', 100), TotalRecordCount: 130 }); await job;
  job = context.jellyfinMore(layer); await flush();
  assert.match(pending(messages, 'jellyfinGet').path, /startIndex=100&limit=100/);
  body(context, messages, { Items: rows('tail', 30), TotalRecordCount: 130 }); await job;
  assert.equal(layer.items.length, 130);
  await context.jellyfinBack(layer);
  assert.equal(layer.parent, 'lib'); assert.equal(layer.items.length, 101);
  assert.equal(layer.nextStart, 101); assert.equal(layer.total, 101); assert.equal(layer.hasMore, false);
  assert.equal(layer.scroll, 930); assert.equal(el('#overlay').scrollTop, 930);
});

test('更多失败保留旧卡片与偏移，重试继续原页且去重，坏记录不改变偏移计算', async () => {
  const { context, messages, el } = page(); setProfile(context, profile());
  const layer = layerOf(context, { view: { kind: 'items' }, parent: 'lib', items: rows('m', 100), nextStart: 100, total: 103, hasMore: true });
  let job = context.jellyfinMore(layer); await flush();
  reply(context, pending(messages, 'jellyfinGet'), { ok: false, error: 'network' }); await job;
  assert.equal(layer.items.length, 100); assert.equal(layer.nextStart, 100); assert.match(layer.moreError, /无法连接/);
  assert.match(el('#overlay').innerHTML, /重试加载更多/);
  job = context.jellyfinRetry(layer); await flush();
  assert.match(pending(messages, 'jellyfinGet').path, /startIndex=100&limit=100/);
  body(context, messages, { Items: [{ Id: 'm0', Type: 'Movie' }, null, { Id: 'new', Type: 'Movie' }], TotalRecordCount: 103 }); await job;
  assert.equal(layer.items.length, 101); assert.equal(layer.nextStart, 103); assert.equal(layer.hasMore, false);
});

test('音频、照片与未知类型明确不支持，无错误可进入按钮，ID 和名称安全转义', async () => {
  const { context, messages } = page(); setProfile(context, profile());
  for (const item of [{ Id: 'a', Name: '音频', Type: 'Audio' }, { Id: 'p', Name: '照片', Type: 'Photo' },
    { Id: 'album', Name: '相册', Type: 'PhotoAlbum' }, { Id: 'music', Type: 'CollectionFolder', CollectionType: 'music' },
    { Id: 'other', Type: 'Unknown' }]) {
    const html = context.jellyfinCard(item); assert.match(html, /暂不支持/); assert.doesNotMatch(html, /data-act=/);
    const layer = layerOf(context, { items: [item] });
    await context.jellyfinOpenFolder(layer, item); await context.jellyfinPlay(layer, item.Id); context.layers.pop();
  }
  const html = context.jellyfinCard({ Id: 'x" onclick="evil', Name: '<script>危险</script>', Type: 'Movie' });
  assert.match(html, /x&quot; onclick=&quot;evil/); assert.match(html, /&lt;script&gt;/);
  assert.equal(messages.length, 0);
});

test('旧库回包与旧异常不能覆盖最新目录，快速切换与返回使用 seq 保护', async () => {
  const { context, messages, el } = page(); setProfile(context, profile());
  const folder = { Id: 'f', Name: '目录', Type: 'Folder' }, layer = layerOf(context, { items: [folder] });
  const old = context.jellyfinLoadViews(layer); await flush(); const oldMessage = pending(messages, 'jellyfinGet');
  // 模拟列表尚可见时用户切换到目录，再退回根页。
  layer.items = [folder]; const child = context.jellyfinOpenFolder(layer, folder); await flush();
  const childMessage = pending(messages, 'jellyfinGet');
  reply(context, oldMessage, { ok: true, body: { Items: rows('过期根页', 1) } }); await old;
  assert.equal(layer.parent, 'f'); assert.equal(layer.loading, true);
  await context.jellyfinBack(layer);
  reply(context, childMessage, { ok: false, error: '旧请求报错' }); await child;
  assert.equal(layer.parent, null); assert.equal(layer.items[0].Id, 'f'); assert.equal(layer.error, '');
  assert.doesNotMatch(el('#overlay').innerHTML, /过期根页|旧请求报错/);
});

test('快速返回后打开另一目录，前一目录迟到响应绝不覆盖新列表', async () => {
  const { context, messages } = page(); setProfile(context, profile());
  const a = { Id: 'a', Type: 'Folder' }, b = { Id: 'b', Type: 'Folder' };
  const layer = layerOf(context, { items: [a, b] });
  const first = context.jellyfinOpenFolder(layer, a); await flush(); const aMessage = pending(messages, 'jellyfinGet');
  await context.jellyfinBack(layer);
  const second = context.jellyfinOpenFolder(layer, b); await flush(); const bMessage = pending(messages, 'jellyfinGet');
  reply(context, bMessage, { ok: true, body: { Items: rows('新目录', 1) } }); await second;
  reply(context, aMessage, { ok: true, body: { Items: rows('旧目录', 1) } }); await first;
  assert.equal(layer.parent, 'b'); assert.equal(layer.items[0].Id, '新目录0');
});

test('退出页面时状态与列表异步结果不重新打开页面', async () => {
  const { context, messages, el } = page();
  let job = context.openJellyfinHome(); await flush();
  context.popLayer(); const before = context.renders;
  reply(context, pending(messages, 'jellyfinStatus'), { ok: true, profile: profile() }); await job;
  assert.equal(context.renders, before); assert.equal(messages.filter(row => row.kind === 'jellyfinGet').length, 0);
  job = context.openJellyfinHome(); await settle(); const request = pending(messages, 'jellyfinGet');
  context.layers.push({ kind: 'about' }); el('#overlay').innerHTML = '别的页面'; const count = context.renders;
  reply(context, request, { ok: true, body: { Items: rows('迟到', 1) } }); await job;
  assert.equal(context.renders, count); assert.equal(el('#overlay').innerHTML, '别的页面');
});

test('播放只传不透明句柄，恶意 url、headers、token 和 method 不透传，无网页进度通道', async () => {
  const { context, messages, sent } = page(); setProfile(context, profile());
  const layer = layerOf(context, { items: [{ Id: 'ep', Name: '第一集', Type: 'Episode' }] });
  const job = context.jellyfinPlay(layer, 'ep'); await flush(); const request = pending(messages, 'jellyfinPlay');
  assert.equal(request.itemId, 'ep');
  reply(context, request, { ok: true, playbackId: '私有句柄-1', resume: 123.5, title: '服务器标题', method: 'DirectPlay',
    url: 'https://nas/Videos/ep?api_key=绝密', headers: { Authorization: '绝密' }, token: '绝密' }); await job;
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0])), { kind: 'stream', playbackId: '私有句柄-1', origin: 'jellyfin', session: 'jellyfin:ep', itemId: 'ep', start: 123.5, title: '服务器标题' });
  for (const key of ['url', 'headers', 'token', 'method']) assert.equal(Object.hasOwn(sent[0], key), false);
  assert.equal(typeof context.jellyfinReportProgress, 'undefined');
  assert.equal(messages.filter(row => row.kind === 'jellyfinProgress').length, 0);
});

test('连续点击只准备一次，原生播放活动期间不重复起播，重试重新获取一次性句柄', async () => {
  const { context, messages, sent } = page(); setProfile(context, profile());
  const layer = layerOf(context, { items: [{ Id: 'm', Type: 'Movie' }, { Id: 'n', Type: 'Movie' }] });
  const job = context.jellyfinPlay(layer, 'm'); await context.jellyfinPlay(layer, 'm'); await context.jellyfinPlay(layer, 'n');
  await flush(); assert.equal(messages.filter(row => row.kind === 'jellyfinPlay').length, 1);
  reply(context, pending(messages, 'jellyfinPlay'), { ok: true, playbackId: '一次性-a', resume: 0 }); await job;
  await context.jellyfinPlay(layer, 'm'); assert.equal(sent.length, 1);
  // 原生报告失败/关闭后主播放器清除 nativeSource，再按 itemId 重新准备，不复用五分钟有效的一次性句柄。
  vm.runInContext('nativeSource=null', context);
  const retry = context.jellyfinPlay(layer, 'm'); await flush();
  assert.equal(messages.filter(row => row.kind === 'jellyfinPlay').length, 2);
  reply(context, pending(messages, 'jellyfinPlay'), { ok: true, playbackId: '一次性-b', resume: 30 }); await retry;
  assert.equal(sent.length, 2); assert.equal(sent[1].playbackId, '一次性-b');
});

test('离页后的播放响应不能起播，也不给其他页面弹错误', async () => {
  const { context, messages, sent } = page(); setProfile(context, profile());
  const layer = layerOf(context, { items: [{ Id: 'm', Type: 'Movie' }] });
  const job = context.jellyfinPlay(layer, 'm'); await flush(); const request = pending(messages, 'jellyfinPlay');
  context.popLayer(); const count = context.toasts.length;
  reply(context, request, { ok: true, playbackId: '迟到句柄' }); await job;
  assert.equal(sent.length, 0); assert.equal(context.toasts.length, count);
  const another = layerOf(context, { items: [{ Id: 'n', Type: 'Movie' }] });
  const failed = context.jellyfinPlay(another, 'n'); await flush();
  context.layers.push({ kind: 'about' });
  reply(context, pending(messages, 'jellyfinPlay'), { ok: false, error: '迟到错误' }); await failed;
  assert.doesNotMatch(context.toasts.at(-1), /迟到错误/);
});

test('目录变化会取消旧播放，迟到句柄不打开播放器', async () => {
  const { context, messages, sent } = page(); setProfile(context, profile());
  const folder = { Id: 'f', Type: 'Folder' };
  const layer = layerOf(context, { items: [{ Id: 'm', Type: 'Movie' }, folder] });
  const play = context.jellyfinPlay(layer, 'm'); await flush(); const request = pending(messages, 'jellyfinPlay');
  const browse = context.jellyfinOpenFolder(layer, folder); await flush();
  body(context, messages, { Items: rows('child', 1), TotalRecordCount: 1 }); await browse;
  reply(context, request, { ok: true, playbackId: '旧目录句柄' }); await play;
  assert.equal(sent.length, 0); assert.equal(layer.parent, 'f');
});

test('播放缺失句柄、桥接失败给中文提示并解除防重锁，可再次尝试', async () => {
  const { context, messages, sent } = page(); setProfile(context, profile());
  const layer = layerOf(context, { items: [{ Id: 'm', Type: 'Movie' }] });
  for (const data of [{ ok: true, url: 'https://不能回退直链' }, { ok: false, error: 'network' }]) {
    const job = context.jellyfinPlay(layer, 'm'); await flush();
    reply(context, pending(messages, 'jellyfinPlay'), data); await job;
    assert.equal(sent.length, 0); assert.equal(layer.playingId, '');
  }
  assert.match(context.toasts.at(-1), /无法连接 Jellyfin/);
});

test('状态强制刷新仅最新回包有效；退出成功清账号、缓存与列表，不被旧回包复活', async () => {
  const { context, messages, el } = page();
  const first = context.jellyfinStatus(true); await flush(); const oldStatus = pending(messages, 'jellyfinStatus');
  const latest = context.jellyfinStatus(true); await flush();
  reply(context, pending(messages, 'jellyfinStatus'), { ok: true, profile: profile({ serverName: '新状态' }) }); await latest;
  reply(context, oldStatus, { ok: true, profile: profile({ serverName: '旧状态' }) }); await first;
  assert.equal(getProfile(context).serverName, '新状态');
  const layer = layerOf(context, { items: rows('私有数据', 1), stack: [{ title: '私有目录' }] });
  const refresh = context.jellyfinStatus(true); await flush(); const status = pending(messages, 'jellyfinStatus');
  const logout = context.jellyfinSignOut(layer); await flush();
  reply(context, pending(messages, 'jellyfinLogout'), { ok: true }); await logout;
  reply(context, status, { ok: true, profile: profile() }); await refresh;
  assert.equal(getProfile(context).configured, false); assert.equal(layer.items.length, 0); assert.equal(layer.stack.length, 0);
  assert.match(el('#overlay').innerHTML, /id="jellyfinForm"/); assert.doesNotMatch(el('#overlay').innerHTML, /私有数据|私有目录/);
});

test('退出失败保留账号，可重试；退出中不重复提交也不再准备播放', async () => {
  const { context, messages, sent } = page(); setProfile(context, profile());
  const layer = layerOf(context, { items: [{ Id: 'm', Type: 'Movie' }] });
  const job = context.jellyfinSignOut(layer); await context.jellyfinSignOut(layer); await context.jellyfinPlay(layer, 'm'); await flush();
  assert.equal(messages.filter(row => row.kind === 'jellyfinLogout').length, 1);
  assert.equal(messages.filter(row => row.kind === 'jellyfinPlay').length, 0);
  reply(context, pending(messages, 'jellyfinLogout'), { ok: false, error: 'storage' }); await job;
  assert.equal(getProfile(context).configured, true); assert.equal(layer.signingOut, false);
  assert.match(context.toasts.at(-1), /退出 Jellyfin 失败/); assert.equal(sent.length, 0);
});

test('首屏读取失败有重试按钮，重试仍从第 0 条加载', async () => {
  const { context, messages, el } = page(); setProfile(context, profile());
  const layer = layerOf(context);
  const first = context.jellyfinLoadViews(layer); await flush();
  reply(context, pending(messages, 'jellyfinGet'), { ok: false, error: 'timeout' }); await first;
  assert.match(el('#overlay').innerHTML, /连接 Jellyfin 超时/);
  assert.match(el('#overlay').innerHTML, /data-act="jellyfinRetry"/);
  const retry = context.jellyfinRetry(layer); await flush();
  assert.match(pending(messages, 'jellyfinGet').path, /^UserViews\?userId=ju1$/);
  body(context, messages, { Items: rows('重试成功', 1, 'CollectionFolder'), TotalRecordCount: 1 }); await retry;
  assert.equal(layer.error, ''); assert.equal(layer.items[0].Id, '重试成功0');
});

test('没有 TotalRecordCount 时满页继续，空页或服务器重复整页会停止加载更多', async () => {
  const { context, messages } = page(); setProfile(context, profile());
  const layer = layerOf(context, { view: { kind: 'items' }, parent: 'lib' });
  let job = context.jellyfinLoadItems(layer); await flush(); body(context, messages, { Items: rows('m', 100) }); await job;
  assert.equal(layer.hasMore, true); assert.equal(layer.total, null);
  job = context.jellyfinMore(layer); await flush(); body(context, messages, { Items: rows('m', 100) }); await job;
  assert.equal(layer.hasMore, false); assert.equal(layer.items.length, 100);
  layer.hasMore = true;
  job = context.jellyfinMore(layer); await flush(); body(context, messages, { Items: [], TotalRecordCount: 999 }); await job;
  assert.equal(layer.hasMore, false);
});

test('离开登录页面后成功回包不覆盖其他页面也不自动发出浏览', async () => {
  const state = page(), { context, messages, el } = state; fillLogin(state);
  const job = submit(state); await flush(); const login = pending(messages, 'jellyfinLogin');
  context.popLayer(); el('#overlay').innerHTML = '已离开的页面'; const renders = context.renders;
  reply(context, login, { ok: true, profile: profile() }); await job;
  assert.equal(getProfile(context).configured, true); assert.equal(context.renders, renders);
  assert.equal(el('#overlay').innerHTML, '已离开的页面');
  assert.equal(messages.filter(row => row.kind === 'jellyfinGet').length, 0);
});

test('模块中心内的设置使用容器作用域绑定登录和退出，且不发 Emby 消息', async () => {
  const { context, messages, el } = page(); setProfile(context, { configured: false });
  const layer = { kind: 'modules' }; context.layers.push(layer);
  el('#overlay').innerHTML = '<div id="jellyfinBox"></div>';
  const box = el('#jellyfinBox'); box.innerHTML = context.jellyfinLoginForm(); context.jellyfinBindSettings(box, layer);
  el('#jellyfinServer').value = 'http://nas:8096/jellyfin'; el('#jellyfinUser').value = '小映'; el('#jellyfinPass').value = '密码';
  const job = el('#jellyfinForm').onsubmit({ preventDefault() {} }); await flush();
  reply(context, pending(messages, 'jellyfinLogin'), { ok: true, profile: profile() }); await job;
  assert.match(box.innerHTML, /已连接到/); assert.equal(el('#jellyfinPass').value, '');
  const out = el('#jellyfinSignOut').onclick(); await flush();
  reply(context, pending(messages, 'jellyfinLogout'), { ok: true }); await out;
  assert.equal(getProfile(context).configured, false); assert.match(box.innerHTML, /id="jellyfinForm"/);
  assert.ok(messages.every(row => row.kind.startsWith('jellyfin')));
});

test('退出时尚未返回的浏览和播放均失效，未登录状态不能被回包覆盖', async () => {
  const { context, messages, sent } = page(); setProfile(context, profile());
  const layer = layerOf(context, { items: rows('m', 1), view: { kind: 'items' }, parent: 'lib' });
  const play = context.jellyfinPlay(layer, 'm0'); await flush(); const playMessage = pending(messages, 'jellyfinPlay');
  const browse = context.jellyfinLoadItems(layer); await flush(); const getMessage = pending(messages, 'jellyfinGet');
  const out = context.jellyfinSignOut(layer); await flush();
  reply(context, pending(messages, 'jellyfinLogout'), { ok: true }); await out;
  reply(context, getMessage, { ok: true, body: { Items: rows('旧账号', 1) } }); await browse;
  reply(context, playMessage, { ok: true, playbackId: '旧账号句柄' }); await play;
  assert.equal(getProfile(context).configured, false); assert.equal(layer.items.length, 0); assert.equal(sent.length, 0);
});

test('官方新版 API 路由显式绑定 userId、编码父目录且只请求合法 fields', () => {
  const { context } = page(); setProfile(context, profile({ userId: '用户/一' }));
  const views = context.jellyfinPagePath({ view: { kind: 'views' } }, 100);
  assert.equal(views, 'UserViews?userId=%E7%94%A8%E6%88%B7%2F%E4%B8%80');
  const path = context.jellyfinPagePath({ view: { kind: 'items' }, parent: '目录/一&二' }, 200);
  assert.match(path, /^Items\?userId=%E7%94%A8%E6%88%B7%2F%E4%B8%80&parentId=/);
  const url = new URL(path, 'https://nas/jellyfin/');
  assert.equal(url.searchParams.get('parentId'), '目录/一&二');
  assert.equal(url.searchParams.get('startIndex'), '200');
  assert.equal(url.searchParams.get('limit'), '100');
  assert.equal(url.searchParams.get('enableUserData'), 'true');
  assert.equal(url.searchParams.get('recursive'), 'false');
  assert.equal(url.searchParams.get('fields'), 'Overview,ParentId');
  assert.doesNotMatch(path, /Users\/|ImageTags|RunTimeTicks|SeriesId|[?&]UserData=/);
  setProfile(context, { configured: true, userId: '' });
  assert.throws(() => context.jellyfinPagePath({ view: { kind: 'views' } }, 0), /尚未登录 Jellyfin/);
});

// UserViews 官方接口不提供 startIndex/limit；视图库一次取全，分页只用于 Items。
test('视图库不发送不存在的分页参数，超过百个库也不会重复取同一页', async () => {
  const {context,messages}=page();setProfile(context,profile());
  const layer=layerOf(context);
  const job=context.jellyfinLoadViews(layer);await flush();
  const request=pending(messages,'jellyfinGet');
  assert.equal(request.path,'UserViews?userId=ju1');
  body(context,messages,{Items:rows('lib',130,'CollectionFolder'),TotalRecordCount:130});await job;
  assert.equal(layer.items.length,130);assert.equal(layer.hasMore,false);
  const count=messages.length;await context.jellyfinMore(layer);assert.equal(messages.length,count);
});

test('失败重试重新协商完整转码，但首次请求不强制转码', async () => {
  const {context,messages,sent}=page();setProfile(context,profile());
  const layer=layerOf(context,{items:[{Id:'m',Type:'Movie'}]});
  const job=context.jellyfinPlay(layer,'m',true);await flush();
  const request=pending(messages,'jellyfinPlay');
  assert.equal(request.forceTranscode,true);
  reply(context,request,{ok:true,playbackId:'fresh-transcode',resume:42});await job;
  assert.equal(sent[0].playbackId,'fresh-transcode');assert.equal(sent[0].url,undefined);
});
