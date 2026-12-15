// 外部 Rex 模块的统一入口。函数名取自模块自己的元数据，宿主只传入口标识。
function lumaRun(request, finish, host = {}) {
  const stringify = JSON.stringify;
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const text = (v, max) => typeof v === 'string' && v.length <= max && v.trim().length > 0;
  let error = 'metadata';
  function check(ok) { if (!ok) throw new Error(error); }
  function response(value) {
    error = 'result';
    const json = stringify(value);
    check(typeof json === 'string' && json.length <= (request?.op === 'detail' ? 256 * 1024 : 65536));
    return json;
  }
  function hasDanmuChain(map) {
    const has = id => map.get(id)?.type === 'danmu';
    return has('searchDanmu') && has('getDetail') && (has('getComments') || has('getCommentsWithSegmentTime'));
  }
  function resolve(name) {
    check(typeof name === 'string' && /^[A-Za-z_$][\w$]{0,127}$/.test(name));
    check(!['lumaRun', 'lumaParameters', 'lumaNormalizeItems', 'lumaNormalizeExternal'].includes(name));
    const slot = Object.getOwnPropertyDescriptor(globalThis, name);
    check(slot && slot.enumerable && typeof slot.value === 'function');
    return slot.value;
  }
  async function invoke() {
    const manifest = WidgetMetadata;
    check(record(manifest));
    const { id, title, version, requiredVersion, modules } = manifest;
    check(text(id, 128) && text(title, 128) && text(version, 32) && text(requiredVersion, 32));
    check(Array.isArray(modules) && modules.length <= 64);
    const meta = { id, title, version, requiredVersion,
      author: text(manifest.author, 128) ? manifest.author : '',
      description: text(manifest.description, 2048) ? manifest.description : '' };
    error = 'version';
    check(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(requiredVersion));
    const parts = requiredVersion.split('-')[0].split('.').map(Number);
    check(parts.every(Number.isSafeInteger));
    // 映屿当前实现的引擎能力等价于 0.0.7 的列表/详情/搜索与播放扩展。
    const limit = [0, 0, 7];
    for (let i = 0; i < limit.length; i++) {
      if (parts[i] !== limit[i]) { check(parts[i] < limit[i]); break; }
    }
    error = 'argument';
    check(record(request));
    const { op, page, keyword, entryId, offset, view } = request;
    check(['list', 'search', 'detail', 'inspect', 'resource', 'subtitle', 'danmuSearch', 'danmuDetail', 'danmuComments'].includes(op));
    check(view === undefined || view === 1);
    if (op === 'inspect') {
      check(page === undefined && offset === undefined && entryId === undefined && keyword === undefined &&
        request.link === undefined && request.params === undefined);
    } else check(Number.isSafeInteger(page) && page >= 1);
    if (offset !== undefined) check(Number.isSafeInteger(offset) && offset >= 0);
    if (entryId !== undefined) check(op === 'list' && text(entryId, 128));
    if (op === 'search') check(typeof keyword === 'string' && keyword.length <= 256);
    else check(keyword === undefined);
    if (op === 'detail') check(text(request.link, 2048));
    if (op === 'resource' || op === 'subtitle') check(record(request.context));

    error = 'entry';
    const entries = [], byId = new Map();
    for (const entry of modules) {
      check(record(entry));
      const type = entry.type ?? 'video';
      if (!['video', 'person', 'stream', 'subtitle', 'danmu'].includes(type)) continue;
      const key = entry.id ?? entry.title;
      check(text(key, 128) && text(entry.title, 128) && !byId.has(key));
      byId.set(key, entry);
      // 只有列表类入口给界面，播放与字幕入口由固定 id 调用。
      if (type === 'video' || type === 'person') entries.push({ id: key, title: entry.title, type });
    }
    const search = manifest.search;
    const searchable = record(search) && text(search.title, 128);

    if (op === 'inspect') {
      for (const entry of byId.values()) resolve(entry.functionName);
      if (search != null) { check(searchable); resolve(search.functionName); }
      const resources = byId.get('loadResource')?.type === 'stream';
      const { filters } = lumaParameters(manifest.globalParams, [], request, host, false);
      return response({ ok: true, meta, items: [], view: { entries, searchable, filters,
        actions: [], hasResource: resources, hasDetail: typeof loadDetail === 'function',
        hasSubtitle: byId.get('loadSubtitle')?.type === 'subtitle',
        hasDanmu: hasDanmuChain(byId) } });
    }

    // 弹幕三段链：searchDanmu -> getDetail -> getComments，外加分段加载。
    if (op === 'danmuSearch' || op === 'danmuDetail' || op === 'danmuComments') {
      const extra = request.extra;
      if (extra !== undefined) check(record(extra));
      const segmented = typeof extra?.segmentTime === 'string' || typeof extra?.segmentTime === 'number';
      const ids = op === 'danmuSearch' ? ['searchDanmu'] : op === 'danmuDetail' ? ['getDetail']
        : (segmented ? ['getCommentsWithSegmentTime', 'getComments'] : ['getComments', 'getCommentsWithSegmentTime']);
      const chain = ids.map(id => byId.get(id)).filter(entry => entry && entry.type === 'danmu');
      check(chain.length > 0);
      const entry = chain.find(item => item.functionName) || chain[0];
      const call = resolve(entry.functionName || entry.id);
      const declared = lumaParameters(manifest.globalParams, entry.params, request, host, false);
      const argument = declared.values;
      const keys = op === 'danmuSearch'
        ? ['title', 'seriesName', 'type', 'tmdbId', 'imdbId', 'season', 'episode', 'runtime']
        : op === 'danmuDetail'
          ? ['animeId', 'bangumiId', 'title', 'seriesName', 'type', 'tmdbId', 'imdbId', 'season', 'episode']
          : ['commentId', 'animeId', 'bangumiId', 'segmentTime', 'title', 'seriesName', 'type', 'tmdbId', 'imdbId', 'season', 'episode'];
      if (extra) {
        for (const key of keys) {
          let value = extra[key];
          if (value == null || value === '') continue;
          check(typeof value === 'string' || typeof value === 'number');
          check(String(value).length <= (key === 'title' ? 256 : 128));
          argument[key] = String(value);
        }
      }
      error = 'execution';
      const raw = await call(argument);
      error = 'result';
      return response({ ok: true, meta, items: lumaNormalizeDanmu(raw, op) });
    }

    // 播放相关入口按固定 id 识别，函数名由模块自己声明。
    if (op === 'resource' || op === 'subtitle') {
      const wanted = op === 'resource' ? 'loadResource' : 'loadSubtitle';
      const entry = byId.get(wanted);
      check(record(entry) && entry.type === (op === 'resource' ? 'stream' : 'subtitle'));
      const call = resolve(entry.functionName || wanted);
      const declared = lumaParameters(manifest.globalParams, entry.params, request, host, false);
      // 媒体上下文仅传 Rex 约定字段，不能传入原始播放地址或请求头。
      const source = request.context;
      const argument = declared.values;
      const keys = ['id','type','seriesName','episodeName','tmdbId','imdbId','season','episode','link','airDate','runtime'];
      if (op === 'subtitle') keys.push('title');
      for (const key of keys) {
        if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
        const value = source[key];
        if (value == null || value === '') continue;
        check(typeof key === 'string' && key.length <= 32);
        check(typeof value === 'string' || typeof value === 'number');
        argument[key] = String(value).slice(0, key === 'link' ? 2048 : 1024);
      }
      error = 'execution';
      const raw = await call(argument);
      error = 'result';
      return response({ ok: true, meta, items: lumaNormalizeExternal(raw, op) });
    }

    let argument = request.link, call, model;
    if (op === 'detail') {
      call = resolve('loadDetail');
    } else {
      const key = entryId ?? entries.find(item => item.type === 'video')?.id;
      const entry = op === 'search' ? search : byId.get(key);
      check(record(entry) && text(entry.title, 128));
      check(['video','person'].includes(entry.type ?? 'video') || op === 'search');
      call = resolve(entry.functionName);
      error = 'metadata';
      let params;
      try { params = lumaParameters(manifest.globalParams, entry.params, request, host, false); }
      catch (e) { if (e?.message === 'argument') error = 'argument'; throw e; }
      argument = params.values;
      if (view === 1) {
        const { filters, pageable, pageSize } = params;
        model = { entries, searchable, entryId: op === 'list' ? key : null, filters, pageable, pageSize };
      }
    }
    error = 'execution';
    const raw = await call(argument);
    error = 'result';
    const items = lumaNormalizeExternal(raw, op, { link: op === 'detail' ? argument : undefined });
    return response({ ok: true, meta, items, view: model });
  }

  function deliver(jsonText) {
    try { finish(jsonText); } catch (_) {}
  }
  invoke().then(deliver, () => deliver(stringify({ ok: false, error })));
}
