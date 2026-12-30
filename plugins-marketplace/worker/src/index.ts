import fallbackRegistry from "../../registry/registry.json";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  REGISTRY_UPSTREAM_URL: string;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function jsonResponse(data: unknown, status = 200, cacheSeconds = 0): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    ...CORS_HEADERS,
  };
  if (cacheSeconds > 0) {
    headers["Cache-Control"] = `public, max-age=${cacheSeconds}`;
  }
  return new Response(JSON.stringify(data), { status, headers });
}

async function handleMetric(request: Request, env: Env, kind: "view" | "install"): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { pluginId?: string; clientId?: string };
  const pluginId = String(body.pluginId || "").trim();
  if (!ID_RE.test(pluginId)) {
    return jsonResponse({ error: "Invalid pluginId" }, 400);
  }
  const now = Math.floor(Date.now() / 1000);
  const day = new Date().toISOString().slice(0, 10);
  const ip = request.headers.get("CF-Connecting-IP") || "anon";
  const clientHint = String(body.clientId || ip).slice(0, 64);
  const dedupeKey = await sha256Hex(`${kind}:${pluginId}:${day}:${clientHint}`);

  const inserted = await env.DB.prepare(
    "INSERT OR IGNORE INTO plugin_metric_dedupe (dedupe_key, created_at) VALUES (?, ?)"
  )
    .bind(dedupeKey, now)
    .run();

  if ((inserted.meta?.changes ?? 0) > 0) {
    const col = kind === "view" ? "views" : "installs";
    await env.DB.prepare(
      `INSERT INTO plugin_metrics (plugin_id, views, installs, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(plugin_id) DO UPDATE SET ${col} = ${col} + 1, updated_at = excluded.updated_at`
    )
      .bind(pluginId, kind === "view" ? 1 : 0, kind === "install" ? 1 : 0, now)
      .run();
  }

  const row = await env.DB.prepare(
    "SELECT plugin_id as pluginId, views, installs, updated_at as updatedAt FROM plugin_metrics WHERE plugin_id = ?"
  )
    .bind(pluginId)
    .first();

  return jsonResponse({ ok: true, metric: row ?? { pluginId, views: 0, installs: 0, updatedAt: now } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/registry.json") {
      try {
        const upstream = await fetch(env.REGISTRY_UPSTREAM_URL, {
          cf: { cacheTtl: 300, cacheEverything: true },
        });
        if (upstream.ok) {
          const text = await upstream.text();
          return new Response(text, {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "public, max-age=300",
              "X-Registry-Source": "upstream",
              ...CORS_HEADERS,
            },
          });
        }
      } catch {
        // Fall through to bundled official starter registry
      }
      return new Response(JSON.stringify(fallbackRegistry), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=60",
          "X-Registry-Source": "fallback",
          ...CORS_HEADERS,
        },
      });
    }

    if (request.method === "GET" && url.pathname === "/stats.json") {
      const res = await env.DB.prepare(
        "SELECT plugin_id as pluginId, views, installs, updated_at as updatedAt FROM plugin_metrics ORDER BY installs DESC, views DESC"
      ).all();
      const map: Record<string, { views: number; installs: number; updatedAt: number }> = {};
      for (const row of res.results as Array<{ pluginId: string; views: number; installs: number; updatedAt: number }>) {
        map[row.pluginId] = { views: row.views, installs: row.installs, updatedAt: row.updatedAt };
      }
      return jsonResponse({ updatedAt: Math.floor(Date.now() / 1000), stats: map }, 200, 60);
    }

    if (request.method === "POST" && url.pathname === "/api/metrics/view") {
      return handleMetric(request, env, "view");
    }

    if (request.method === "POST" && url.pathname === "/api/metrics/install") {
      return handleMetric(request, env, "install");
    }

    if (request.method === "POST" && url.pathname === "/api/report") {
      const body = (await request.json().catch(() => ({}))) as {
        pluginId?: string;
        reason?: string;
        contact?: string;
      };
      const pluginId = String(body.pluginId || "").trim();
      const reason = String(body.reason || "").trim().slice(0, 1000);
      if (!ID_RE.test(pluginId) || !reason) {
        return jsonResponse({ error: "pluginId and reason are required" }, 400);
      }
      await env.DB.prepare(
        "INSERT INTO plugin_reports (plugin_id, reason, contact, created_at) VALUES (?, ?, ?, ?)"
      )
        .bind(pluginId, reason, String(body.contact || "").trim().slice(0, 200), Math.floor(Date.now() / 1000))
        .run();
      return jsonResponse({ ok: true });
    }

    if (request.method === "GET" || request.method === "HEAD") {
      return env.ASSETS.fetch(request);
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
};
