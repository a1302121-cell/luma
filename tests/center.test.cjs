const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = name => readFileSync(join(__dirname, '../Luma/Web', name), 'utf8');

// 最小 DOM 桩：只需能取到节点、写 innerHTML 和绑定事件。
function preview(native = true, reply = {}) {
  const nodes = new Map();
  const messages = [];
  const el = key => {
    if (!nodes.has(key)) nodes.set(key, {
      key, innerHTML: '', hidden: false, value: '', scrollTop: 0,
      insertAdjacentHTML(pos, html) { this.innerHTML = html + this.innerHTML; },
      remove() { this.removed = true; }
    });
    return nodes.get(key);
  };
  const context = vm.createContext({
    webkit: native ? { messageHandlers: { luma: { postMessage: m => messages.push(JSON.parse(JSON.stringify(m))) } } } : undefined,
    document: {
      querySelector: sel => ({ '#moduleList': el('moduleList'), '#overlay': el('overlay') })[sel] || el(sel),
      body: el('body'), hidden: false, addEventListener() {}
    },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { onLine: true }, performance: { now: () => 0 }, URL,
    addEventListener() {}, scrollY: 0, scrollTo() {},
    clearInterval, clearTimeout, setTimeout, setInterval, console
  });
  context.window = context;
  // 与 index.html 一致：$ 和 native 由主页面提供，先于模块脚本存在。
  vm.runInContext(`
    function $(sel){return document.querySelector(sel)}
    var native=webkit?webkit.messageHandlers.luma:null;
    var layers=[];
    var popup=document.querySelector('#overlay');
    function escapeText(t){return String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])}
    function icon(){return '<svg></svg>'}
    function header(t){return '<h1>'+escapeText(t)+'</h1>'}
    function act(a,body,cls){return '<button data-act="'+a+'" class="'+(cls||'')+'">'+body+'</button>'}
    var toasts=[];
    function toast(m){toasts.push(m)}
    function paint(){}
    function showLayer(){}
  `, context);
  for (const name of ['catalog', 'icons', 'modules']) {
    new vm.Script(read(name + '.js'), { filename: name + '.js' }).runInContext(context);
  }
  context.__reply = reply;
  return { context, messages, el, nodes };
}

// 模拟原生回复：把 Promise 挂起后由测试主动触发。
function flush(context) {
  return new Promise(resolve => setImmediate(resolve));
}

test('模块中心列出模块、显示启用状态与能力摘要', async () => {
  const { context, el, messages } = preview();
  const list = [
    { id: 'a.b', title: '示例源', version: '1.2.0', author: '作者', entries: 2, searchable: true, enabled: true },
    { id: 'c.d', title: '停用源', version: '0.9.0', entries: 1, searchable: false, enabled: false }
  ];
  context.__list = list;
  const layer = { kind: 'modules' };
  context.layers.push(layer);
  context.moduleCenter(layer);
  // 原生列表请求立刻返回当前缓存，避免测试依赖真实的文件选择。
  const token = messages.at(-1)?.token;
  assert.equal(messages.at(-1)?.kind, 'moduleList');
  context.lumaExternalReply(token, { ok: true, modules: list });
  await flush(context); await flush(context);
  const html = el('moduleList').innerHTML;
  assert.match(html, /示例源/);
  assert.match(html, /v1\.2\.0 · 作者 · 2 个入口 · 支持搜索/);
  assert.match(html, /已启用/);
  assert.match(html, /已停用/);
  assert.match(html, /data-act="moduleLogs:a\.b"/);
  assert.match(html, /data-act="moduleRemove:a\.b"/);
});

test('网页预览下模块中心给出明确提示，不请求原生列表', () => {
  const { context, el, messages } = preview(false);
  const layer = { kind: 'modules' };
  context.layers.push(layer);
  context.moduleCenter(layer);
  assert.equal(messages.length, 0);
  assert.match(el('moduleList').innerHTML, /网页预览不能运行外部模块/);
});

test('外部请求按 token 匹配回复，过期回复被丢弃', async () => {
  const { context, messages } = preview();
  const first = context.runExternal('a.b', { op: 'list', page: 1 });
  const token = messages.at(-1).token;
  assert.equal(messages.at(-1).scope, 'external');
  // 新请求会取消旧请求并立即结算它，迟到的回复不应覆盖新界面。
  const second = context.runExternal('a.b', { op: 'list', page: 2 });
  const fresh = messages.at(-1).token;
  assert.notEqual(fresh, token);
  context.lumaExternalReply(token, { ok: true, items: [] });
  context.lumaExternalReply(fresh, { ok: true, items: [{ id: 'x' }] });
  const done = await second;
  assert.equal(done.ok, true);
  assert.equal(done.items.length, 1);
  const cancelled = await first;
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.error, 'cancelled');
});

test('取消只在有活动请求时发送，避免影响内置片单', () => {
  const { context, messages } = preview();
  context.cancelExternal();
  assert.equal(messages.length, 0);
  context.runExternal('a.b', { op: 'list', page: 1 });
  messages.length = 0;
  context.cancelExternal();
  assert.deepEqual(messages, [{ kind: 'moduleCancel', scope: 'external' }]);
});

test('模块日志页展示记录并转义内容', async () => {
  const { context, el, messages } = preview();
  vm.runInContext("moduleCache=[{id:'a.b',title:'示例源',enabled:true}]", context);
  const layer = { kind: 'moduleLogs', moduleId: 'a.b', title: '示例源', lines: null };
  context.layers.push(layer);
  context.moduleLogs('a.b');
  await flush(context);
  const token = messages.at(-1).token;
  assert.equal(messages.at(-1).kind, 'moduleLogs');
  assert.equal(messages.at(-1).moduleId, 'a.b');
  context.lumaExternalReply(token, { ok: true, logs: ['[info] 请求 <script>'] });
  await flush(context); await flush(context);
  assert.match(el('overlay').innerHTML, /\[info\] 请求 &lt;script&gt;/);
});
