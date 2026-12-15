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
      // 模块可以直接给出字幕正文（内联），省掉一次下载；有 url 时仍按地址加载。
      const inline = read(entry, 'content') ?? read(entry, 'text');
      const out = inline != null
        ? { content: text(inline, 65536), title: text(read(entry, 'title'), 128) }
        : { url: asset(read(entry, 'url')), title: text(read(entry, 'title'), 128) };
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
    // 字幕入口两种形态：给 url 由播放器下载，或直接给正文 content / text。
    const inline = read(row, 'content') ?? read(row, 'text');
    const out = inline != null
      ? { content: text(inline, 65536), title: text(read(row, 'title'), 128) }
      : { url: remote(read(row, 'url')), title: text(read(row, 'title'), 128) };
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

/* 弹幕三段链结果解码。只接受约定的几种结构，字符与数值逐项校验，超限截断。 */
function lumaNormalizeDanmu(raw, op) {
  const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  function check(ok) { if (!ok) throw new Error('result'); }
  const clip = (s, max) => s.length > max ? s.slice(0, max) : s;
  const idOk = v => (Number.isSafeInteger(v) || typeof v === 'string') &&
    String(v).length > 0 && String(v).length <= 256 && !/[\x00-\x1f\x7f]/.test(String(v));

  if (op === 'danmuSearch') {
    check(record(raw) && Array.isArray(raw.animes));
    const seen = new Set(), out = [];
    for (const row of raw.animes) {
      if (out.length >= 20) break;
      if (!record(row)) continue;
      const id = row.animeId ?? row.bangumiId;
      if (!idOk(id)) continue;
      const key = String(id);
      if (seen.has(key)) continue;
      seen.add(key);
      const title = typeof row.animeTitle === 'string' ? row.animeTitle.trim() : '';
      const item = { animeId: key, animeTitle: clip(title || key, 128) };
      if (idOk(row.bangumiId)) item.bangumiId = String(row.bangumiId);
      out.push(item);
    }
    return out;
  }

  if (op === 'danmuDetail') {
    check(Array.isArray(raw));
    const seen = new Set(), out = [];
    for (const row of raw) {
      if (out.length >= 200) break;
      if (!record(row) || !idOk(row.episodeId)) continue;
      const key = String(row.episodeId);
      if (seen.has(key)) continue;
      seen.add(key);
      const title = typeof row.episodeTitle === 'string' ? row.episodeTitle.trim() : '';
      const item = { episodeId: key, episodeTitle: clip(title || `第 ${out.length + 1} 集`, 128) };
      const num = row.episodeNumber;
      if (typeof num === 'string' && num.length <= 32) item.episodeNumber = num;
      else if (Number.isSafeInteger(num) && num >= 0) item.episodeNumber = String(num);
      out.push(item);
    }
    return out;
  }

  check(op === 'danmuComments');
  const list = [], seen = new Set();
  function push(time, mode, color, text) {
    // 上限先放宽到 4000，排序后再按 64KB 回包限制收缩。
    if (list.length >= 4000) return;
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || time > 86400 * 3) return;
    if (typeof text !== 'string') return;
    text = text.replace(/[\r\n\t]+/g, ' ').trim();
    if (!text) return;
    text = clip(text, 160);
    mode = Number.isInteger(mode) && mode >= 1 && mode <= 6 ? mode : 1;
    color = Number.isInteger(color) && color >= 0 && color <= 0xffffff ? color : 16777215;
    const t = Math.round(time * 100) / 100;
    const key = t + ':' + text;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ t, mode, color, text });
  }
  function fromPair(p, m) {
    if (Array.isArray(p)) {
      push(Number(p[0]), p.length > 1 ? Number(p[1]) : 1, p.length > 2 ? Number(p[2]) : 16777215, m);
      return;
    }
    if (typeof p !== 'string') return;
    const parts = p.split(',');
    push(Number(parts[0]), parts.length > 1 ? Number(parts[1]) : 1,
      parts.length > 2 ? Number(parts[2]) : 16777215, m);
  }
  function fromRow(row) {
    if (Array.isArray(row)) {
      // danmuku: [时间, 位置/模式, 颜色, 未知, 文本, ...]
      push(Number(row[0]), row.length > 1 ? Number(row[1]) : 1,
        row.length > 2 ? Number(row[2]) : 16777215, row[4] ?? row[row.length - 1]);
      return;
    }
    if (!record(row)) return;
    if (row.p !== undefined) { fromPair(row.p, row.m); return; }
    if (row.time !== undefined) {
      push(Number(row.time), Number(row.mode ?? 1), Number(row.color ?? 16777215), row.text ?? row.m);
    }
  }
  if (typeof raw === 'string') {
    check(raw.length <= 512 * 1024);
    const xml = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
    const pattern = /<d\s+p="([^"]*)"[^>]*>([\s\S]*?)<\/d>/g;
    let match;
    while ((match = pattern.exec(xml)) && list.length < 4000) {
      const decoded = match[2].replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex) => {
        const code = parseInt(hex, 16); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
      }).replace(/&#(\d{1,7});/g, (_, dec) => {
        const code = Number(dec); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
      }).replace(/&(amp|lt|gt|quot|apos);/g, (_, name) =>
        ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name]);
      fromPair(match[1], decoded);
    }
  } else if (Array.isArray(raw)) {
    for (const row of raw) { if (list.length >= 4000) break; fromRow(row); }
  } else {
    check(record(raw));
    const rows = Array.isArray(raw.comments) ? raw.comments : Array.isArray(raw.danmuku) ? raw.danmuku : null;
    check(rows !== null);
    for (const row of rows) { if (list.length >= 4000) break; fromRow(row); }
  }
  check(list.length > 0 || (typeof raw === 'string' ? true : Array.isArray(raw)));
  list.sort((a, b) => a.t - b.t);
  // 回包整体上限约 64KB，给元数据留出余量；先按数量粗裁，再逐个收缩。
  while (list.length > 700) list.length -= 50;
  while (list.length > 1 && JSON.stringify(list).length > 52000) list.pop();
  return list;
}
