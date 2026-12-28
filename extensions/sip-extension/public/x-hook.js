/**
 * [INPUT]: X 网页自己请求的 GraphQL / REST 响应与帖子 React 属性。
 * [OUTPUT]: 通过 postMessage 提供帖子编号到浏览量的映射，不发起任何额外请求。
 * [POS]: 由 x-tools 内容脚本在 document_start 注入页面上下文。展示与开关留在隔离内容脚本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
(() => {
  if (window.__SIP_X_HOOK_INSTALLED__) return;
  window.__SIP_X_HOOK_INSTALLED__ = true;

  const wantApi = (u) => /\/i\/api\/(?:graphql|2)\//.test(u);
  const MAX_VIEWS = 5000;
  const views = new Map();
  let paused = false;

  const post = (map) => {
    if (Object.keys(map).length) window.postMessage({ source: "sip-x-hook", type: "VIEWS", views: map }, location.origin);
  };

  const remember = (id, n) => {
    if (views.size >= MAX_VIEWS && !views.has(id)) views.delete(views.keys().next().value);
    views.set(id, n);
  };

  function collect(root, out, maxDepth) {
    const seen = new Set();
    const stack = [[root, 0]];
    while (stack.length) {
      const [o, d] = stack.pop();
      if (!o || typeof o !== "object" || seen.has(o)) continue;
      seen.add(o);
      if (Array.isArray(o)) {
        if (d < maxDepth) for (let i = 0; i < o.length; i++) stack.push([o[i], d + 1]);
        continue;
      }
      const tweetLike = o.views != null || o.ext_views != null || o.legacy != null || o.full_text != null || o.conversation_id_str != null;
      const raw = o.views?.count ?? o.ext_views?.count ?? o.ext?.views?.r?.ok?.count ?? (tweetLike ? o.views_count : null);
      const id = o.rest_id ?? o.legacy?.id_str ?? o.id_str;
      if (raw != null && id && /^\d+$/.test(String(id)) && /^\d+$/.test(String(raw))) {
        const key = String(id);
        const n = Number(raw);
        if (views.get(key) !== n) {
          remember(key, n);
          out[key] = n;
        }
      }
      if (d >= maxDepth) continue;
      let keys;
      try {
        keys = Object.keys(o);
      } catch {
        continue;
      }
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k === "return" || k === "child" || k === "sibling" || k === "stateNode" || k === "_owner") continue;
        let v;
        try {
          v = o[k];
        } catch {
          continue;
        }
        if (v && typeof v === "object" && !(v instanceof Node) && v !== window) stack.push([v, d + 1]);
      }
    }
  }

  // -- 首屏数据可能早于本脚本到达。按需从帖子的 React 属性补读。 --
  function probe() {
    const out = {};
    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    for (let i = 0; i < articles.length; i++) {
      for (const el of [articles[i], articles[i].querySelector('[role="group"]')]) {
        if (!el) continue;
        const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
        let fiber = key ? el[key] : null;
        for (let step = 0; fiber && step < 25; step++, fiber = fiber.return) {
          if (fiber.memoizedProps && typeof fiber.memoizedProps === "object") collect(fiber.memoizedProps, out, 3);
        }
      }
    }
    post(out);
  }

  const handle = (body) => {
    if (paused) return;
    try {
      const data = typeof body === "string" ? JSON.parse(body) : body;
      if (!data || typeof data !== "object") return;
      const out = {};
      collect(data, out, 30);
      post(out);
    } catch {
      /* 非 JSON 响应 */
    }
  };

  window.addEventListener("message", (e) => {
    if (e.source !== window || e.data?.source !== "sip-x-tools") return;
    if (e.data.type === "ASK") post(Object.fromEntries(views));
    else if (e.data.type === "PROBE" && !paused) probe();
    else if (e.data.type === "PAUSE") paused = e.data.paused === true;
  });

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (wantApi(String(url))) {
      this.addEventListener("load", () => {
        if (paused || this.status !== 200) return;
        try {
          const body = this.responseType === "json"
            ? this.response
            : !this.responseType || this.responseType === "text" ? this.responseText : null;
          if (body) handle(body);
        } catch {
          /* 读取失败不影响页面 */
        }
      });
    }
    return open.apply(this, arguments);
  };

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === "function") {
    window.fetch = function (input) {
      const p = nativeFetch.apply(this, arguments);
      const url = String(input?.url ?? input);
      if (!paused && wantApi(url)) {
        p.then((r) => r.ok && r.clone().text().then(handle)).catch(() => {});
      }
      return p;
    };
  }
})();
