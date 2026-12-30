// Official reference sip-plugin/v2 exporter for Obsidian / local Markdown vaults.
// Zero network access. File writes are strictly jailed to the user-picked directory.

function sanitizeFileName(raw) {
  var s = String(raw || "sip-note")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) s = "sip-note";
  if (s.length > 80) s = s.slice(0, 80).trim();
  return s;
}

function sanitizeSubfolder(raw) {
  var parts = String(raw || "")
    .replace(/\\/g, "/")
    .split("/")
    .map(function (p) { return p.trim(); })
    .filter(function (p) { return p && p !== "." && p !== ".."; });
  return parts.join("/");
}

function yamlEscape(val) {
  var s = String(val || "").replace(/\r?\n/g, " ").replace(/"/g, '\\"');
  return '"' + s + '"';
}

function buildMarkdown(item, includeFrontmatter) {
  var lines = [];
  if (includeFrontmatter) {
    lines.push("---");
    lines.push("title: " + yamlEscape(item.title || "未命名笔记"));
    if (item.url) lines.push("source: " + yamlEscape(item.url));
    if (item.author) lines.push("author: " + yamlEscape(item.author));
    if (item.kind) lines.push("type: " + yamlEscape(item.kind));
    if (Array.isArray(item.tags) && item.tags.length > 0) {
      lines.push("tags:");
      for (var t = 0; t < item.tags.length; t++) {
        var tag = String(item.tags[t] || "").trim();
        if (tag) lines.push("  - " + yamlEscape(tag));
      }
    }
    lines.push("exported_at: " + yamlEscape(new Date().toISOString()));
    lines.push("---");
    lines.push("");
  }

  lines.push("# " + String(item.title || "未命名笔记"));
  lines.push("");

  if (item.url || item.author) {
    var meta = [];
    if (item.author) meta.push("作者：" + String(item.author));
    if (item.url) meta.push("[原文链接](" + String(item.url) + ")");
    lines.push(meta.join(" · "));
    lines.push("");
  }

  if (item.quoteOrig) {
    lines.push("> " + String(item.quoteOrig).replace(/\r?\n/g, "\n> "));
    lines.push("");
  }
  if (item.quoteZh) {
    lines.push("> " + String(item.quoteZh).replace(/\r?\n/g, "\n> "));
    lines.push("");
  }
  if (item.note) {
    lines.push("## 批注");
    lines.push("");
    lines.push(String(item.note));
    lines.push("");
  }

  if (Array.isArray(item.highlights) && item.highlights.length > 0) {
    lines.push("## 划线与批注");
    lines.push("");
    for (var i = 0; i < item.highlights.length; i++) {
      var hl = item.highlights[i];
      if (hl.quoteOrig) {
        lines.push("> " + String(hl.quoteOrig).replace(/\r?\n/g, "\n> "));
      }
      if (hl.quoteZh) {
        lines.push("> " + String(hl.quoteZh).replace(/\r?\n/g, "\n> "));
      }
      if (hl.note) {
        lines.push("");
        lines.push(String(hl.note));
      }
      lines.push("");
    }
  }

  if (item.markdown) {
    lines.push("## 正文");
    lines.push("");
    lines.push(String(item.markdown));
    lines.push("");
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function resolveTargetPath(baseDir, baseName, conflictMode) {
  var rel = baseDir ? baseDir + "/" + baseName + ".md" : baseName + ".md";
  if (conflictMode === "overwrite" || conflictMode === "append") {
    return rel;
  }
  if (!sip.fs.exists(rel)) {
    return rel;
  }
  for (var n = 2; n <= 99; n++) {
    var candidate = baseDir
      ? baseDir + "/" + baseName + " (" + n + ").md"
      : baseName + " (" + n + ").md";
    if (!sip.fs.exists(candidate)) {
      return candidate;
    }
  }
  return baseDir
    ? baseDir + "/" + baseName + "-" + Date.now() + ".md"
    : baseName + "-" + Date.now() + ".md";
}

function testConnection(ctx) {
  var settings = (ctx && ctx.settings) || {};
  if (!ctx || !ctx.userDir) {
    throw new Error("请先通过系统选择器选择 Obsidian Vault 目录");
  }
  var sub = sanitizeSubfolder(settings.subfolder || "Sip Clips");
  if (sub) {
    sip.fs.mkdir(sub);
  }
  sip.log.info("Verified writable vault subfolder: " + (sub || "/"));
  return {
    ok: true,
    message: sub ? "目录可写（子文件夹：" + sub + "）" : "目录可写",
    subfolder: sub,
  };
}

function exportItem(ctx, item) {
  var settings = (ctx && ctx.settings) || {};
  if (!ctx || !ctx.userDir) {
    throw new Error("请先在插件设置中选择 Obsidian Vault 目录");
  }
  var sub = sanitizeSubfolder(settings.subfolder || "Sip Clips");
  if (sub) {
    sip.fs.mkdir(sub);
  }
  var mode = String(settings.conflictMode || "unique");
  var includeFm = settings.includeFrontmatter !== false;
  var name = sanitizeFileName((item && item.title) || "sip-note");
  var relPath = resolveTargetPath(sub, name, mode);
  var md = buildMarkdown(item || {}, includeFm);

  if (mode === "append" && sip.fs.exists(relPath)) {
    var existing = sip.fs.readText(relPath) || "";
    md = existing.trimEnd() + "\n\n---\n\n" + md;
  }

  sip.fs.writeText(relPath, md);
  sip.log.info("Wrote Markdown note: " + relPath);
  return {
    ok: true,
    message: "已写入 " + relPath,
    path: relPath,
  };
}

function exportBatch(ctx, payload) {
  var items = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.items) ? payload.items : []);
  if (items.length === 0) {
    return { ok: true, count: 0, message: "没有可导出的条目" };
  }
  var combined = {
    title: "Sip 划线合集 " + new Date().toISOString().slice(0, 10),
    kind: "highlights_batch",
    highlights: items.map(function (it) {
      return {
        quoteOrig: it.quoteOrig || it.markdown || "",
        quoteZh: it.quoteZh || "",
        note: it.note || (it.title ? "来源：" + it.title : ""),
      };
    }),
  };
  var res = exportItem(ctx, combined);
  return {
    ok: true,
    count: items.length,
    path: res.path,
    message: "已合并导出 " + items.length + " 条到 " + res.path,
  };
}

globalThis.plugin = {
  testConnection: testConnection,
  exportItem: exportItem,
  exportBatch: exportBatch,
};
