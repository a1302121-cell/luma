/* 映屿内置片单调用适配器。宿主先加载模块，负责执行环境隔离及超时。 */
function lumaRun(request, finish) {
  const stringify = JSON.stringify;
  const internalLink = /^luma:clip:[A-Za-z0-9_-]{1,64}$/;
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const text = (value, limit) => typeof value === "string" && value.length <= limit && value.trim() !== "";
  let error = "metadata";

  function check(valid) {
    if (!valid) throw new Error(error);
  }

  async function invoke() {
    const manifest = WidgetMetadata;
    check(record(manifest));
    const { id, title, version, requiredVersion, modules } = manifest;
    check(text(id, 128) && text(title, 128) && text(version, 32) && text(requiredVersion, 32));
    check(Array.isArray(modules) && modules.length <= 64);
    const meta = { id, title, version, requiredVersion };

    error = "argument";
    check(record(request));
    const { op, page } = request;
    check(op === "list" || op === "search" || op === "detail");
    check(Number.isSafeInteger(page) && page >= 1);
    let argument;
    if (op === "detail") {
      argument = request.link;
      check(typeof argument === "string" && internalLink.test(argument));
    } else {
      argument = { page: String(page) };
      if (op === "search") {
        const keyword = request.keyword;
        check(typeof keyword === "string" && keyword.length <= 256);
        argument.keyword = keyword;
      }
    }

    error = "entry";
    let name = "loadDetail";
    if (op !== "detail") {
      const entry = op === "search" ? manifest.search : modules.find(item =>
        record(item) && (item.type === undefined || item.type === "video"));
      check(record(entry) && text(entry.title, 128));
      name = entry.functionName;
    }
    check(typeof name === "string" && /^[A-Za-z_$][\w$]{0,127}$/.test(name) && name !== "lumaRun");
    // 只解析模块声明的全局函数，不沿原型链查找，也不调用引擎内建函数。
    const slot = Object.getOwnPropertyDescriptor(globalThis, name);
    check(slot && slot.enumerable && typeof slot.value === "function");
    const call = slot.value;

    error = "execution";
    const raw = await call(argument);

    error = "result";
    const rows = op === "detail" && !Array.isArray(raw) ? [raw] : raw;
    check(Array.isArray(rows));
    const count = rows.length;
    check(count <= (op === "detail" ? 1 : 32));
    const items = [];
    const ids = new Set();
    for (let i = 0; i < count; i++) {
      const row = rows[i];
      check(record(row));
      const { id, type, title, subtitle, link, description } = row;
      check(text(id, 64) && !ids.has(id) && type === "url");
      check(text(title, 256) && text(subtitle, 256));
      check(link === "luma:clip:" + id && internalLink.test(link));
      if (op === "detail") check(link === argument);
      const item = { id, type, title, subtitle, link };
      if (op === "detail" || description !== undefined) {
        check(text(description, 2048));
        item.description = description;
      }
      ids.add(id);
      items.push(item);
    }
    return stringify({ ok: true, meta, items });
  }

  // Promise 统一处理同步值、异步值和异常。宿主回调抛错时也不重复投递。
  function deliver(jsonText) {
    try { finish(jsonText); } catch (_) {}
  }
  invoke().then(deliver, () => deliver(stringify({ ok: false, error })));
}
