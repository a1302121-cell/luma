/* 外部模块条目解码。与内置片单不同：保留播放地址、请求头和字幕轨道，但逐项校验。 */
function lumaNormalizeExternal(raw, op, options) {
  const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const detail = op === 'detail';
  function check(ok) { if (!ok) throw new Error('result'); }

  function read(row, key) {
    const field = Object.getOwnPropertyDescriptor(row, key);
    check(!field || Object.prototype.hasOwnProperty.call(field, 'value'));
    return field && field.value;
  }
  function text(v, limit = 256) {
    check(typeof v === 'string' && v.length <= limit && v.trim() !== '');
    return v;
  }
  function optional(v, limit) {
    if (v == null) return undefined;
    check(typeof v === 'string' && v.length <= limit);
    return v;
  }

  check(op === 'list' || op === 'search' || detail || op === 'resource' || op === 'subtitle');
  if (options === undefined) options = {};
  check(record(options));
  const link = read(options, 'link');
  if (link !== undefined) text(link, 2048);
  if (detail) check(typeof link === 'string');

  let remaining = detail ? 1200 : 512;
  function array(rows, decode, limit = 100) {
    check(Array.isArray(rows));
    const count = rows.length;
    check(count <= limit && count <= remaining);
    remaining -= count;
    const result = [];
    for (let i = 0; i < count; i++) result.push(decode(read(rows, i)));
    return result;
  }

  // 只接受 http(s) 与 rex 回调这类可解释的地址，拒绝脚本与内嵌账号。
  function remote(value, limit = 4096, allowLuma) {
    const s = text(value, limit);
    check(s === s.trim() && !/[\x00-\x1f\x7f]/.test(s));
    let decoded = s;
    try { decoded = decodeURIComponent(s); } catch (_) { check(false); }
    check(!/^(?:javascript|vbscript|file|data|blob):/i.test(decoded));
    check(!/\/\/[^/?#]*@/.test(decoded));
    if (allowLuma && /^luma:clip:[A-Za-z0-9_-]{1,64}$/.test(s)) return s;
    check(/^https?:\/\//i.test(s));
    return s;
  }
  // 播放与图片地址可能是相对路径，保持相对但不能是危险协议。
  function asset(value, limit = 4096) {
    const s = text(value, limit);
    check(s === s.trim() && !/[\x00-\x1f\x7f]/.test(s));
    check(!/^[a-z][a-z0-9+.-]*:/i.test(s) || /^https?:\/\//i.test(s));
    check(!/\/\/[^/?#]*@/.test(s));
    return s.startsWith('//') ? 'https:' + s : s;
  }
  // 模块常把「没有值」写成空字符串，视同未提供，不能让整页数据失败。
  const blank = v => typeof v === 'string' && v.trim() === '';

  // link 是模块自己的标识（如 example:1），只拒绝脚本协议与内嵌账号。
  function linkRef(value) {
    const s = text(value, 2048);
    check(s === s.trim() && !/[\x00-\x1f\x7f]/.test(s));
    let decoded = s;
    try { decoded = decodeURIComponent(s); } catch (_) { check(false); }
    check(!/^(?:javascript|vbscript|file|data|blob):/i.test(decoded));
    check(!/\/\/[^/?#]*@/.test(decoded));
    return s;
  }

  const identifier = v => Number.isSafeInteger(v) ? v : text(v, 256);
  function copyText(row, item, keys) {
    for (const key of keys) {
      const v = read(row, key);
      if (v == null) continue;
      check(typeof v === 'string' && v.length <= (key === 'description' ? 8192 : 512));
      // 标题类字段不能是空串；简介、类型等允许留空。
      if ((key === 'title' || key === 'name') && !v.trim()) continue;
      item[key] = v;
    }
  }
  function headers(row, item) {
    const value = read(row, 'customHeaders') ?? read(row, 'headers');
    if (value == null) return;
    check(record(value));
    const out = {};
    let count = 0;
    for (const name in value) {
      if (!Object.prototype.hasOwnProperty.call(value, name)) continue;
      check(++count <= 16 && /^[A-Za-z0-9-]{1,64}$/.test(name));
      const v = value[name];
      check(typeof v === 'string' && v.length <= 1024 && !/[\r\n]/.test(v));
      out[name] = v;
    }
    if (count) item.customHeaders = out;
  }
  function credit(row, person) {
    check(record(row));
    const item = { id: identifier(read(row, 'id')), title: text(read(row, 'title')) };
    if (person) {
      copyText(row, item, ['role']);
      const avatar = read(row, 'avatar');
      if (avatar != null) item.avatar = asset(avatar);
    }
    return item;
  }
  function subtitles(row, item) {
    const rows = read(row, 'externalSubtitles');
    if (rows == null) return;
    item.externalSubtitles = array(rows, entry => {
      check(record(entry));
      const out = { url: asset(read(entry, 'url')), title: text(read(entry, 'title'), 128) };
      const lang = read(entry, 'language') ?? read(entry, 'lang');
      if (lang != null) out.language = text(lang, 32);
      const isDefault = read(entry, 'isDefault');
      if (isDefault != null) { check(typeof isDefault === 'boolean'); out.isDefault = isDefault; }
      headers(entry, out);
      return out;
    }, 32);
  }

  function media(row, depth, group) {
    const id = identifier(read(row, 'id'));
    const mediaType = read(row, 'mediaType');
    let type = read(row, 'type');
    if (type == null && mediaType === 'person') type = 'person';
    check(type === 'url' || type === 'tmdb' || type === 'person');
    const item = { id, type };
    if (mediaType != null) item.mediaType = text(mediaType, 64);
    if (type === 'tmdb') {
      check(Number.isSafeInteger(id) && id > 0 && (mediaType === 'movie' || mediaType === 'tv'));
    }
    if (type === 'person') check(mediaType == null || mediaType === 'person');

    const target = read(row, 'link');
    if (target != null) item.link = linkRef(target);
    else check(type !== 'url' || group === 'episodeItems');
    copyText(row, item, ['title', 'subtitle', 'description', 'releaseDate', 'genreTitle',
      'language', 'durationText', 'name', 'role']);
    // url 条目必须带可展示的标题或名称。
    check(item.title != null || item.name != null || type !== 'url' || group === 'episodeItems');
    for (const key of ['posterPath', 'backdropPath', 'coverUrl', 'detailPoster', 'avatar']) {
      const value = read(row, key);
      if (value != null && !blank(value)) item[key] = asset(value);
    }
    for (const key of ['rating', 'duration', 'coverRatio', 'season', 'episode']) {
      let value = read(row, key);
      if (value == null) continue;
      if (key === 'rating' && typeof value === 'string') {
        check(/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim()));
        value = Number(value);
      }
      check(typeof value === 'number' && Number.isFinite(value));
      if (key === 'season' || key === 'episode') check(Number.isSafeInteger(value) && value >= 0);
      if (key === 'duration') check(value >= 0);
      if (key === 'coverRatio') check(value > 0);
      item[key] = value;
    }
    for (const key of ['tmdbId', 'imdbId']) {
      const rawId = read(row,key);
      if (rawId != null && !blank(rawId)) item[key] = identifier(rawId);
    }
    const video = read(row, 'videoUrl');
    if (video != null) item.videoUrl = remote(video);
    const player = read(row, 'playerType');
    if (player != null) { check(player === 'system' || player === 'app'); item.playerType = player; }
    headers(row, item);
    subtitles(row, item);
    const paths = read(row, 'backdropPaths');
    if (paths != null) item.backdropPaths = array(paths, path => asset(path));
    for (const key of ['genreItems', 'peoples']) {
      const entries = read(row, key);
      if (entries != null) item[key] = array(entries, entry => credit(entry, key === 'peoples'));
    }
    for (const key of ['episodeItems', 'childItems', 'relatedItems']) {
      const children = read(row, key);
      if (children != null) {
        item[key] = items(children, depth + 1, key);
        // 大片单中复用父条目相同的海报与头。直链播放仍可回退至父级请求头。
        if (key === 'episodeItems' && item[key].length > 100) {
          const shared = JSON.stringify(item.customHeaders);
          for (const episode of item[key]) {
            if (episode.posterPath === item.posterPath) delete episode.posterPath;
            if (shared && JSON.stringify(episode.customHeaders) === shared) delete episode.customHeaders;
          }
        }
      }
    }
    return item;
  }

  // 资源线路与字幕轨道是播放才用到的结构，单独解码，字段名不同。
  function streamRow(row) {
    check(record(row));
    const out = { name: text(read(row, 'name'), 128), url: remote(read(row, 'url')) };
    const description = read(row, 'description');
    if (description != null) out.description = text(description, 512);
    const player = read(row, 'playerType');
    if (player != null) { check(player === 'system' || player === 'app'); out.playerType = player; }
    headers(row, out);
    return out;
  }
  function subtitleRow(row) {
    check(record(row));
    const out = { url: remote(read(row, 'url')), title: text(read(row, 'title'), 128) };
    const lang = read(row, 'lang') ?? read(row, 'language');
    if (lang != null) out.lang = text(lang, 32);
    const isDefault = read(row, 'isDefault');
    if (isDefault != null) { check(typeof isDefault === 'boolean'); out.isDefault = isDefault; }
    headers(row, out);
    return out;
  }

  if (op === 'resource') return array(raw, streamRow, 32);
  if (op === 'subtitle') return array(raw, subtitleRow, 64);

  function items(rows, depth, group) {
    check(depth <= 3);
    const ids = new Set();
    return array(rows, row => {
      check(record(row));
      const item = media(row, depth, group);
      const kind = item.type === 'person' ? 'person' : item.mediaType || '';
      const key = item.type + ':' + kind.length + ':' + kind + ':' + item.id;
      check(!ids.has(key));
      ids.add(key);
      return item;
    }, detail && group === 'episodeItems' ? 1000 : 100);
  }

  return items(detail && !Array.isArray(raw) ? [raw] : raw, 0);
}
