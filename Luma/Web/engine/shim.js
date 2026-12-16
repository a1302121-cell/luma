/* 映屿外部模块宿主。只暴露 Widget 接口，网络、存储与 HTML 解析全部经原生沙箱。 */
var module = { exports: {} };
var exports = module.exports;

var Widget = {};

function __lumaArgs(args) {
  var out = [];
  for (var i = 0; i < args.length; i++) {
    var value = args[i];
    try { out.push(typeof value === 'string' ? value : JSON.stringify(value)); }
    catch (e) { out.push(String(value)); }
  }
  return out.join(' ');
}

var console = {
  log: function () { _nativeLog('info', __lumaArgs(arguments)); },
  info: function () { _nativeLog('info', __lumaArgs(arguments)); },
  debug: function () { _nativeLog('debug', __lumaArgs(arguments)); },
  warn: function () { _nativeLog('warn', __lumaArgs(arguments)); },
  error: function () { _nativeLog('error', __lumaArgs(arguments)); }
};

function callSwiftSync(method, params) {
  var text = __lumaCallSync(String(method), JSON.stringify(params || {}));
  if (typeof text !== 'string') throw new Error('宿主没有返回可用数据');
  try { return JSON.parse(text); }
  catch (e) { throw new Error('宿主返回的数据无法解析'); }
}

// 网络请求在沙箱线程内同步完成，再以已结算的 Promise 交给模块。
// 同一个 JSContext 只在一条线程上使用，避免跨线程重入。
function callSwiftAsync(method, params) {
  var reply;
  try { reply = callSwiftSync(method, params); }
  catch (e) { return Promise.reject(e); }
  if (reply && reply.error) return Promise.reject(new Error(String(reply.error)));
  return Promise.resolve(reply);
}

// 与 Rex 一致：能按 JSON 解析就解析，否则保留原始文本。
function __lumaBody(reply, decodable) {
  if (!reply || typeof reply.data !== 'string') return reply;
  if (decodable === false) return reply;
  var text = reply.data.trim();
  if (!text || !/^[\[{]/.test(text)) return reply;
  try { reply.data = JSON.parse(text); } catch (e) { /* 保留文本 */ }
  return reply;
}

function __lumaRequest(method, options) {
  var params = Object.assign({ method: method }, options || {});
  var decodable = params.decodable;
  delete params.decodable;
  return callSwiftAsync('request', params).then(function (reply) {
    return __lumaBody(reply, decodable);
  });
}

// 外层回包由 callSwiftSync 解开。只有 getItem 的 value 是已序列化的 JSON 文本。
function __lumaKV(method, params) {
  var reply = callSwiftSync(method, params);
  if (reply && reply.error) throw new Error(String(reply.error));
  if (!reply || !Object.prototype.hasOwnProperty.call(reply, 'value')) throw new Error('存储回包无效');
  var value = reply.value;
  if (method.endsWith('.getItem')) {
    if (value === null) return null;
    if (typeof value !== 'string') throw new Error('存储回包无效');
    try { return JSON.parse(value); }
    catch (e) { throw new Error('存储内容无法解析'); }
  }
  if (method.endsWith('.keys')) {
    if (!Array.isArray(value) || value.some(function (key) { return typeof key !== 'string'; })) {
      throw new Error('存储键名列表无效');
    }
    return value;
  }
  if (value !== true) throw new Error('存储操作失败');
}

Widget.storage = {
  get: function (key) {
    return __lumaKV('storage.getItem', { key: String(key) });
  },
  set: function (key, value) {
    __lumaKV('storage.setItem', { key: String(key), value: JSON.stringify(value === undefined ? null : value) });
  },
  remove: function (key) {
    __lumaKV('storage.removeItem', { key: String(key) });
  },
  clear: function () {
    __lumaKV('storage.clear', {});
  },
  keys: function () {
    return __lumaKV('storage.keys', {});
  }
};

Widget.sharedCache = {
  get: function (namespace, key) {
    return __lumaKV('sharedCache.getItem', { namespace: String(namespace), key: String(key) });
  },
  set: function (namespace, key, value) {
    __lumaKV('sharedCache.setItem', {
      namespace: String(namespace), key: String(key),
      value: JSON.stringify(value === undefined ? null : value)
    });
  },
  remove: function (namespace, key) {
    __lumaKV('sharedCache.removeItem', { namespace: String(namespace), key: String(key) });
  },
  keys: function (namespace) {
    return __lumaKV('sharedCache.keys', { namespace: String(namespace) });
  }
};

Widget.http = {
  get: function (url, options) {
    return __lumaRequest('GET', Object.assign({ url: url }, options || {}));
  },
  post: function (url, data, options) {
    return __lumaRequest('POST', Object.assign({ url: url, data: data }, options || {}));
  },
  put: function (url, data, options) {
    return __lumaRequest('PUT', Object.assign({ url: url, data: data }, options || {}));
  },
  delete: function (url, options) {
    return __lumaRequest('DELETE', Object.assign({ url: url }, options || {}));
  },
  request: function (options) {
    return __lumaRequest((options && options.method) || 'GET', options || {});
  }
};

// TMDB 由映屿代为请求，密钥只在本机设置里，模块拿不到。
// 路径写 movie/popular 这种形式，返回值就是响应体本身（没有 .data 这一层）。
Widget.tmdb = {
  get: function (path, options) {
    var params = (options && options.params) || {};
    var reply;
    try { reply = callSwiftSync('tmdb', { path: String(path || ''), params: params }); }
    catch (e) { return Promise.reject(e); }
    if (reply && reply.error) return Promise.reject(new Error(String(reply.error)));
    if (!reply || !Object.prototype.hasOwnProperty.call(reply, 'value')) {
      return Promise.reject(new Error('TMDB 回包无效'));
    }
    return Promise.resolve(reply.value);
  }
};

Widget.html = {
  load: function (html) {
    if (typeof __lumaEnsureHtml !== 'function' || !__lumaEnsureHtml()) {
      throw new Error('HTML 解析不可用');
    }
    return cheerio.load(String(html));
  }
};

// 弹窗与网页回调需要原生界面，映屿当前版本未开放，明确失败而不是静默。
Widget.alert = function () {
  return Promise.reject(new Error('映屿暂不支持模块弹窗'));
};

Widget.openWebView = function () {
  return Promise.reject(new Error('映屿暂不支持模块网页回调'));
};

// i18n 词典结构：{ en: { "原文": "译文" }, "zh-Hant": {...} }
// 按完整语言代码 → 文字体系 → 基础语言的顺序查找。
Widget.i18n = function (value) {
  if (typeof value !== 'string' || typeof WidgetMetadata === 'undefined' || !WidgetMetadata) return value;
  var dict = WidgetMetadata.i18n;
  if (!dict || typeof dict !== 'object') return value;
  var current = String(typeof __lumaLanguage === 'string' ? __lumaLanguage : 'zh-CN').replace(/_/g, '-').toLowerCase();
  var languages = [current];
  var base = current.split('-')[0];
  if (languages.indexOf(base) < 0) languages.push(base);
  if (base === 'zh') {
    // 繁体界面可回退到其它繁体变体；简体界面不回退到繁体词典。
    var traditional = /^zh-(hant|tw|hk|mo)$/.test(current);
    (traditional ? ['zh-hant', 'zh-tw', 'zh-hk'] : ['zh-hans', 'zh-cn', 'zh-sg']).forEach(function (code) {
      if (languages.indexOf(code) < 0) languages.push(code);
    });
  }
  for (var i = 0; i < languages.length; i++) {
    for (var key in dict) {
      if (!Object.prototype.hasOwnProperty.call(dict, key) || String(key).toLowerCase() !== languages[i]) continue;
      var table = dict[key];
      if (table && typeof table === 'object' && typeof table[value] === 'string') return table[value];
    }
  }
  return value;
};
