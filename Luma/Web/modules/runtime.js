// 调用方只传入口标识，函数名取自随包脚本。host 由宿主提供，不从网页消息读取。
function lumaRun(request, finish, host = {}) {
  const stringify = JSON.stringify;
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const text = (v, max) => typeof v === 'string' && v.length <= max && v.trim().length > 0;
  let error = 'metadata';
  function check(ok) { if (!ok) throw new Error(error); }
  function response(value) {
    error = 'result';
    const json = stringify(value);
    check(json.length <= 65536);
    return json;
  }
  function resolve(name) {
    check(typeof name === 'string' && /^[A-Za-z_$][\w$]{0,127}$/.test(name));
    check(!['lumaRun','lumaParameters','lumaNormalizeItems'].includes(name));
    const slot = Object.getOwnPropertyDescriptor(globalThis, name);
    check(slot && slot.enumerable && typeof slot.value === 'function');
    return slot.value;
  }
  async function invoke() {
    const manifest = WidgetMetadata;
    check(record(manifest));
    const { id, title, version, requiredVersion, modules } = manifest;
    check(text(id,128) && text(title,128) && text(version,32) && text(requiredVersion,32));
    check(Array.isArray(modules) && modules.length <= 64);
    const meta = { id, title, version, requiredVersion };
    const showcase = host.builtin === true || id === 'studio.luma.showcase';
    if (showcase) check(id === 'studio.luma.showcase');
    // 仅限制当前离线列表适配层的最低版本。通过此检查不代表具备所有 Widget API。
    check(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(requiredVersion));
    const parts = requiredVersion.split('-')[0].split('.').map(Number);
    check(parts.every(Number.isSafeInteger));
    error = 'version';
    const limit = [0, 0, 7];
    for (let i = 0; i < limit.length; i++) {
      if (parts[i] !== limit[i]) { check(parts[i] < limit[i]); break; }
    }
    error = 'argument';
    check(record(request));
    const { op, page, keyword, entryId, offset, view } = request;
    check(['list','search','detail','inspect'].includes(op));
    check(view === undefined || view === 1);
    if (op === 'inspect') {
      check(page === undefined && offset === undefined && entryId === undefined && keyword === undefined && request.link === undefined && request.params === undefined);
    } else check(Number.isSafeInteger(page) && page >= 1);
    if (offset !== undefined) check(Number.isSafeInteger(offset) && offset >= 0);
    if (entryId !== undefined) check(op === 'list' && text(entryId,128));
    if (op === 'search') check(typeof keyword === 'string' && keyword.length <= 256);
    else check(keyword === undefined);
    if (op === 'detail') {
      check(text(request.link, 2048));
      if (showcase) check(/^luma:clip:[A-Za-z0-9_-]{1,64}$/.test(request.link));
    }
    error = 'entry';
    let argument = request.link, call, model;
    if (op === 'detail') {
      call = resolve('loadDetail');
    } else {
      const entries = [], byId = new Map();
      for (const entry of modules) {
        check(record(entry));
        const type = entry.type ?? 'video';
        if (type !== 'video' && type !== 'person') continue;
        // 未写 id 的旧脚本使用本地标题键，仅用于映屿的临时选择。
        const key = entry.id ?? entry.title;
        check(text(key,128) && text(entry.title,128) && !byId.has(key));
        byId.set(key, entry);
        entries.push({id:key, title:entry.title, type});
      }
      const search = manifest.search;
      const searchable = record(search) && text(search.title,128);
      if (op === 'inspect') {
        for (const entry of byId.values()) resolve(entry.functionName);
        if (search != null) { check(searchable); resolve(search.functionName); }
        return response({ok:true, meta, items:[], view:{entries, searchable}});
      }
      const key = entryId ?? entries.find(item => item.type === 'video')?.id;
      const entry = op === 'search' ? search : byId.get(key);
      check(record(entry) && text(entry.title,128));
      call = resolve(entry.functionName);
      error = 'metadata';
      let params;
      try { params = lumaParameters(manifest.globalParams, entry.params, request, host, showcase); }
      catch (e) { if (e?.message === 'argument') error = 'argument'; throw e; }
      argument = params.values;
      if (view === 1) {
        const {filters, pageable, pageSize} = params;
        model = {entries, searchable, entryId:op === 'list' ? key : null, filters, pageable, pageSize};
      }
    }
    error = 'execution';
    const raw = await call(argument);
    error = 'result';
    const items = lumaNormalizeItems(raw, op, {showcase, link:op === 'detail' ? argument : undefined});
    return response({ok:true, meta, items, view:model});
  }

  // Promise 统一处理同步值、异步值和异常。宿主回调抛错时也不重复投递。
  function deliver(jsonText) {
    try { finish(jsonText); } catch (_) {}
  }
  invoke().then(deliver, () => deliver(stringify({ ok: false, error })));
}
