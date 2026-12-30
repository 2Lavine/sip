// Official reference sip-plugin/v2 exporter for Notion Databases.
// Runs inside Sip's isolated Boa JS sandbox. Only api.notion.com is allowed.

var NOTION_API = "https://api.notion.com/v1";
var NOTION_VERSION = "2022-06-28";
var MAX_TEXT_CHUNK = 1850;
var MAX_BLOCKS_PER_PAGE = 90;

function normalizeDatabaseId(raw) {
  var s = String(raw || "").trim();
  if (!s) return "";
  // Extract 32-hex ID if the user pasted a full Notion URL
  var match = s.match(/([0-9a-fA-F]{32})/);
  if (match) return match[1].toLowerCase();
  var dashed = s.replace(/-/g, "");
  if (/^[0-9a-fA-F]{32}$/.test(dashed)) return dashed.toLowerCase();
  return s;
}

function notionHeaders(settings) {
  var token = String(settings.notionToken || "").trim();
  if (!token) {
    throw new Error("请先填写 Notion Integration Token");
  }
  return {
    Authorization: "Bearer " + token,
    "Notion-Version": NOTION_VERSION,
    "Content-Type": "application/json",
  };
}

function chunkString(text, limit) {
  var clean = String(text || "");
  if (!clean) return [];
  var out = [];
  var i = 0;
  while (i < clean.length) {
    out.push(clean.slice(i, i + limit));
    i += limit;
  }
  return out;
}

function paragraphBlock(text) {
  return {
    object: "block",
    type: "paragraph",
    paragraph: {
      rich_text: [{ type: "text", text: { content: text } }],
    },
  };
}

function quoteBlock(text) {
  return {
    object: "block",
    type: "quote",
    quote: {
      rich_text: [{ type: "text", text: { content: text } }],
    },
  };
}

function headingBlock(text) {
  return {
    object: "block",
    type: "heading_2",
    heading_2: {
      rich_text: [{ type: "text", text: { content: text.slice(0, 1800) } }],
    },
  };
}

function buildBlocks(item) {
  var blocks = [];
  var pushParagraphs = function (raw, asQuote) {
    var lines = String(raw || "").split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.indexOf("## ") === 0) {
        blocks.push(headingBlock(line.slice(3)));
        continue;
      }
      if (line.indexOf("# ") === 0) {
        blocks.push(headingBlock(line.slice(2)));
        continue;
      }
      var isQuote = asQuote || line.indexOf("> ") === 0;
      var body = line.indexOf("> ") === 0 ? line.slice(2) : line;
      var chunks = chunkString(body, MAX_TEXT_CHUNK);
      for (var c = 0; c < chunks.length; c++) {
        blocks.push(isQuote ? quoteBlock(chunks[c]) : paragraphBlock(chunks[c]));
        if (blocks.length >= MAX_BLOCKS_PER_PAGE) return;
      }
      if (blocks.length >= MAX_BLOCKS_PER_PAGE) return;
    }
  };

  if (item.url) {
    blocks.push(paragraphBlock("来源：" + String(item.url)));
  }
  if (item.author) {
    blocks.push(paragraphBlock("作者：" + String(item.author)));
  }
  if (item.quoteOrig) {
    pushParagraphs(item.quoteOrig, true);
  }
  if (item.quoteZh) {
    pushParagraphs(item.quoteZh, true);
  }
  if (item.note) {
    blocks.push(headingBlock("批注"));
    pushParagraphs(item.note, false);
  }
  if (Array.isArray(item.highlights) && item.highlights.length > 0) {
    blocks.push(headingBlock("划线与笔记"));
    for (var h = 0; h < item.highlights.length && blocks.length < MAX_BLOCKS_PER_PAGE; h++) {
      var hl = item.highlights[h];
      if (hl.quoteOrig) pushParagraphs(hl.quoteOrig, true);
      if (hl.quoteZh) pushParagraphs(hl.quoteZh, true);
      if (hl.note) pushParagraphs("笔记：" + hl.note, false);
    }
  }
  if (item.markdown && blocks.length < MAX_BLOCKS_PER_PAGE) {
    blocks.push(headingBlock("正文"));
    pushParagraphs(item.markdown, false);
  }
  if (blocks.length === 0) {
    blocks.push(paragraphBlock(String(item.title || "Sip 导出条目")));
  }
  return blocks.slice(0, MAX_BLOCKS_PER_PAGE);
}

function buildProperties(settings, item) {
  var titleProp = String(settings.titleProperty || "Name").trim() || "Name";
  var title = String(item.title || "未命名条目").trim().slice(0, 200);
  var props = {};
  props[titleProp] = {
    title: [{ text: { content: title } }],
  };
  var urlProp = String(settings.urlProperty || "").trim();
  if (urlProp && item.url && /^https?:\/\//i.test(String(item.url))) {
    props[urlProp] = { url: String(item.url) };
  }
  var tagsProp = String(settings.tagsProperty || "").trim();
  if (tagsProp && Array.isArray(item.tags) && item.tags.length > 0) {
    props[tagsProp] = {
      multi_select: item.tags
        .map(function (t) { return String(t || "").trim().replace(/,/g, " "); })
        .filter(Boolean)
        .slice(0, 12)
        .map(function (name) { return { name: name }; }),
    };
  }
  return props;
}

function testConnection(ctx) {
  var settings = (ctx && ctx.settings) || {};
  var dbId = normalizeDatabaseId(settings.databaseId);
  if (!dbId) {
    throw new Error("请先填写目标 Notion 数据库 ID");
  }
  var res = sip.http.fetch({
    url: NOTION_API + "/databases/" + encodeURIComponent(dbId),
    method: "GET",
    headers: notionHeaders(settings),
  });
  if (!res.ok) {
    var body = String(res.body || "").slice(0, 240);
    throw new Error("Notion 连接失败 (HTTP " + res.status + ")：" + body);
  }
  var data = JSON.parse(res.body || "{}");
  var dbTitle = "";
  if (Array.isArray(data.title) && data.title.length > 0) {
    dbTitle = data.title.map(function (p) { return p.plain_text || ""; }).join("");
  }
  sip.log.info("Connected to Notion database: " + (dbTitle || dbId));
  return {
    ok: true,
    message: dbTitle ? "已连接数据库「" + dbTitle + "」" : "已连接 Notion 数据库",
    databaseId: dbId,
    title: dbTitle,
  };
}

function exportItem(ctx, item) {
  var settings = (ctx && ctx.settings) || {};
  var dbId = normalizeDatabaseId(settings.databaseId);
  if (!dbId) {
    throw new Error("请先填写目标 Notion 数据库 ID");
  }
  var payload = {
    parent: { database_id: dbId },
    properties: buildProperties(settings, item || {}),
    children: buildBlocks(item || {}),
  };
  var res = sip.http.fetch({
    url: NOTION_API + "/pages",
    method: "POST",
    headers: notionHeaders(settings),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error("写入 Notion 失败 (HTTP " + res.status + ")：" + String(res.body || "").slice(0, 240));
  }
  var created = JSON.parse(res.body || "{}");
  return {
    ok: true,
    message: "已导出到 Notion",
    url: created.url || "",
    externalId: created.id || "",
  };
}

function exportBatch(ctx, payload) {
  var items = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.items) ? payload.items : []);
  if (items.length === 0) {
    return { ok: true, count: 0, message: "没有可导出的条目" };
  }
  var results = [];
  for (var i = 0; i < items.length; i++) {
    results.push(exportItem(ctx, items[i]));
  }
  return {
    ok: true,
    count: results.length,
    message: "已导出 " + results.length + " 条内容到 Notion",
    results: results,
  };
}

globalThis.plugin = {
  testConnection: testConnection,
  exportItem: exportItem,
  exportBatch: exportBatch,
};
