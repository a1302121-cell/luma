/* 映屿离线条目解码。只复制展示数据，不解析或调用模块的播放、请求和操作配置。 */
function lumaNormalizeItems(raw, op, options) {
  const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
  const local = /^luma:clip:[A-Za-z0-9_-]{1,64}$/;
  const detail = op === "detail";
  function check(ok) {
    if (!ok) throw new Error("result");
  }

  // 不枚举输入，也不调用条目上的 getter、数组方法或 toJSON。
  function read(row, key) {
    const field = Object.getOwnPropertyDescriptor(row, key);
    check(!field || Object.prototype.hasOwnProperty.call(field, "value"));
    return field && field.value;
  }
  function text(v, limit = 256) {
    check(typeof v === "string" && v.length <= limit && v.trim() !== "");
    return v;
  }

  check(op === "list" || op === "search" || detail);
  if (options === undefined) options = {};
  check(record(options));
  const showcase = read(options, "showcase");
  const link = read(options, "link");
  check(showcase === undefined || typeof showcase === "boolean");
  if (link !== undefined) text(link, 2048);
  if (showcase && detail) check(typeof link === "string" && local.test(link));

  // 所有数组共享预算，避免每层都在限额内却组合出巨量数据。
  let remaining = 512;
  function array(rows, decode, limit = 100) {
    check(Array.isArray(rows));
    const count = rows.length;
    check(count <= limit && count <= remaining);
    remaining -= count;
    const result = [];
    for (let i = 0; i < count; i++) result.push(decode(read(rows, i)));
    return result;
  }

  function localItem(row) {
    const id = text(read(row, "id"), 64);
    const type = read(row, "type");
    const title = text(read(row, "title"));
    const subtitle = text(read(row, "subtitle"));
    const target = read(row, "link");
    check(type === "url" && target === "luma:clip:" + id && local.test(target));
    if (detail) check(target === link);
    const item = { id, type, title, subtitle, link: target };
    const description = read(row, "description");
    if (detail || description !== undefined) item.description = text(description, 2048);
    return item;
  }

  // 详情标识和图片路径仅作字符串传递，拒绝内嵌账号或常见鉴权参数。
  function reference(value, limit = 2048) {
    const s = text(value, limit);
    check(s === s.trim() && !/[\x00-\x1f\x7f]/.test(s));
    const decoded = decodeURIComponent(s);
    check(!/^(?:javascript|vbscript|file|data|blob):/i.test(decoded));
    check(!/\/\/[^/?#]*@/.test(decoded));
    check(!/[?&#;](?:[^?&#;=]*token|api[_-]?key|auth(?:orization)?|cookie|session(?:id)?|pass(?:word|wd)?|secret|sig(?:nature)?|x-amz-[^=]+)=/i.test(decoded));
    return s;
  }
  const identifier = v => Number.isSafeInteger(v) ? v : reference(v, 256);
  function copyText(row, item, keys) {
    for (const key of keys) {
      const v = read(row, key);
      if (v == null) continue;
      check(typeof v === "string" && v.length <= (key === "description" ? 8192 : 512));
      item[key] = v;
    }
  }
  function credit(row, person) {
    check(record(row));
    const item = { id: identifier(read(row, "id")), title: text(read(row, "title")) };
    if (person) {
      copyText(row, item, ["role"]);
      const avatar = read(row, "avatar");
      if (avatar != null) item.avatar = reference(avatar);
    }
    return item;
  }

  function media(row, depth, group) {
    const id = identifier(read(row, "id"));
    const mediaType = read(row, "mediaType");
    let type = read(row, "type");
    if (type == null && mediaType === "person") type = "person";
    check(type === "url" || type === "tmdb" || type === "person");
    const item = { id, type };
    if (mediaType != null) item.mediaType = text(mediaType, 64);
    if (type === "tmdb") {
      check(Number.isSafeInteger(id) && id > 0 && (mediaType === "movie" || mediaType === "tv"));
    }
    if (type === "person") check(mediaType == null || mediaType === "person");

    const target = read(row, "link");
    // 指南中的内嵌分集可以只提供集号及播放字段。这里只取展示信息。
    if (target != null || (type === "url" && group !== "episodeItems")) item.link = reference(target);
    copyText(row, item, ["title", "subtitle", "description", "releaseDate", "genreTitle",
      "language", "durationText", "name", "role"]);
    for (const key of ["posterPath", "backdropPath", "coverUrl", "detailPoster", "avatar"]) {
      const value = read(row, key);
      if (value != null) item[key] = reference(value);
    }
    for (const key of ["rating", "duration", "coverRatio", "season", "episode"]) {
      let value = read(row, key);
      if (value == null) continue;
      if (key === "rating" && typeof value === "string") {
        check(/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text(value, 32).trim()));
        value = Number(value);
      }
      check(Number.isFinite(value));
      if (key === "season" || key === "episode") check(Number.isSafeInteger(value) && value >= 0);
      if (key === "duration") check(value >= 0);
      if (key === "coverRatio") check(value > 0);
      item[key] = value;
    }
    const paths = read(row, "backdropPaths");
    if (paths != null) item.backdropPaths = array(paths, path => reference(path));
    for (const key of ["genreItems", "peoples"]) {
      const entries = read(row, key);
      if (entries != null) item[key] = array(entries, entry => credit(entry, key === "peoples"));
    }
    for (const key of ["episodeItems", "childItems", "relatedItems"]) {
      const children = read(row, key);
      if (children != null) item[key] = items(children, depth + 1, key);
    }
    return item;
  }

  function items(rows, depth, group) {
    check(depth <= 3);
    const ids = new Set();
    return array(rows, row => {
      check(record(row));
      const item = showcase ? localItem(row) : media(row, depth, group);
      // 同组内去重。电影、剧集和人物各有独立编号空间。
      const kind = item.type === "person" ? "person" : item.mediaType || "";
      const key = item.type + ":" + kind.length + ":" + kind + ":" + item.id;
      check(!ids.has(key));
      ids.add(key);
      return item;
    }, showcase ? (detail ? 1 : 32) : 100);
  }

  return items(detail && !Array.isArray(raw) ? [raw] : raw, 0);
}
