/* 外部模块参数。只公开枚举选项和全局文本项的配置状态，不回显用户填写的内容。 */
function lumaParameters(globals, locals, request, host, builtin) {
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const string = (v, max) => typeof v === 'string' && v.length <= max;
  const nonempty = (v, max) => string(v, max) && v.trim().length;
  const env = host.env || {};
  const types = ['input','count','page','offset','constant','enumeration','language','timezone','folder','userId','configId'];
  const declarations = [];
  function requireValid(ok, code = 'metadata') {
    if (!ok) throw new Error(code);
  }
  function collect(params, global) {
    if (params == null) return;
    requireValid(Array.isArray(params) && params.length <= 32);
    const names = new Set();
    for (const p of params) {
      requireValid(record(p) && nonempty(p.name, 64) && nonempty(p.title, 128) && types.includes(p.type));
      requireValid(!names.has(p.name));
      names.add(p.name);
      if (p.value != null || p.type === 'constant') requireValid(string(p.value, 1024));
      if (p.startPage != null) requireValid(Number.isSafeInteger(p.startPage));
      for (const opts of [p.enumOptions, p.placeholders]) {
        if (opts == null) continue;
        requireValid(Array.isArray(opts) && opts.length <= 128);
        for (const o of opts) requireValid(record(o) && string(o.title, 128) && string(o.value, 256));
      }
      const conditions = p.belongTo == null ? [] : Array.isArray(p.belongTo) ? p.belongTo : [p.belongTo];
      requireValid(conditions.length <= 32);
      const rules = conditions.filter(b => record(b) && string(b.paramName, 64) && Array.isArray(b.value) &&
        b.value.length <= 128 && b.value.every(v => string(v, 256)));
      declarations.push({p, global, rules});
    }
  }
  collect(globals, true);
  collect(locals, false);
  const values = Object.create(null), saved = host.saved || {};
  if (request.params !== undefined) {
    const source = request.params;
    requireValid(record(source) && Object.keys(source).length <= 32, 'argument');
    for (const name of Object.keys(source)) {
      const value = source[name];
      requireValid(nonempty(name, 64) && string(value, 256), 'argument');
      if (builtin) {
        // 新版界面只能传入当前入口实际声明的筛选项。页码由宿主管理。
        const choice = declarations.find(({p}) => p.name === name)?.p;
        requireValid(choice?.type === 'enumeration' && choice.enumOptions?.some(o => o.value === value), 'argument');
      }
      values[name] = value;
    }
  }
  if (request.op === 'search') values.keyword = request.keyword;
  for (const {p, global} of declarations) {
    if (global && own(saved, p.name)) {
      requireValid(string(saved[p.name], 1024), 'argument');
      values[p.name] = saved[p.name];
    }
  }
  const supplied = new Set(Object.keys(values));
  const visible = rules => rules.every(b => b.value.includes(values[b.paramName]));
  function fallback(p) {
    if (p.type === 'page') return String(request.page - (p.startPage === 0 ? 1 : 0));
    if (p.type === 'offset') return String(request.offset ?? 0);
    if (p.type === 'userId' || p.type === 'configId') return env[p.type] || '';
    if (p.value != null) return p.value;
    switch (p.type) {
      case 'count': return '0';
      case 'folder': return '-1';
      case 'language': return env.language || 'zh-CN';
      case 'timezone': return env.timezone || 'UTC';
      case 'input': return p.placeholders?.[0]?.value;
      case 'enumeration': return p.enumOptions?.[0]?.value;
    }
  }
  // 允许参数依赖后声明的选项。隐藏参数不补默认值，保留显式提供的空字符串。
  for (let round = 0; round <= declarations.length; round++) {
    let changed = false;
    for (const {p, rules} of declarations) {
      if (supplied.has(p.name)) continue;
      if (!visible(rules)) {
        if (own(values, p.name)) { delete values[p.name]; changed = true; }
      } else if (!own(values, p.name)) {
        const value = fallback(p);
        if (value === undefined) continue;
        requireValid(string(value, 1024));
        values[p.name] = value;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const filters = [], unique = new Set();
  let pageSize = 0, pageable = false;
  for (const {p, global, rules} of declarations) {
    if (!visible(rules)) continue;
    const value = values[p.name];
    if (p.type === 'page' || p.type === 'offset') pageable = true;
    if (p.type === 'count' && /^[1-9]\d{0,2}$/.test(value)) pageSize = Number(value);
    if (!builtin && global && p.type === 'input' && !unique.has(p.name)) {
      unique.add(p.name);
      filters.push({name:p.name, title:p.title, global:true, type:'input', configured:own(saved,p.name)});
      continue;
    }
    if (p.type !== 'enumeration' || !p.enumOptions?.length || unique.has(p.name)) continue;
    unique.add(p.name);
    filters.push({name:p.name, title:p.title, global, value,
      options:p.enumOptions.map(({title,value}) => ({title,value}))});
  }
  return {values:Object.assign({}, values), filters, pageSize, pageable};
}
