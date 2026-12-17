const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,HEAD,POST,PUT,OPTIONS", "access-control-allow-headers": "content-type,authorization,range", "access-control-expose-headers": "content-length,content-range,accept-ranges,etag" };

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...cors, ...extra } });
}
function fail(message, status = 400) { return json({ ok: false, error: message }, status); }
function cleanText(value, max = 500) { return String(value ?? "").trim().slice(0, max); }
function isAdmin(request, env) {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  return !!env.ADMIN_TOKEN && token === env.ADMIN_TOKEN;
}
function safeId(value) { return /^[a-zA-Z0-9_-]{1,100}$/.test(value); }
function safeObjectKey(value) { return /^[a-zA-Z0-9._/-]{1,300}$/.test(value) && !String(value).split("/").includes(".."); }
function appRecord(row) {
  return {
    id: row.id, name: row.name, developer: row.developer, category: row.category,
    description: row.description, icon_url: row.icon_url, package_name: row.package_name,
    version_name: row.version_name, version_code: row.version_code,
    size_bytes: row.size_bytes, downloads: row.downloads, rating: row.rating,
    featured: !!row.featured, game: !!row.game, updated_at: row.updated_at,
    download_url: row.latest_version ? `/download/${encodeURIComponent(row.id)}/${encodeURIComponent(row.latest_version)}` : null
  };
}
async function listApps(url, env) {
  const q = cleanText(url.searchParams.get("q"), 100);
  const category = cleanText(url.searchParams.get("category"), 80);
  const type = url.searchParams.get("type");
  const featured = url.searchParams.get("featured");
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 50)));
  const where = ["a.status = 'published'"];
  const args = [];
  if (q) { where.push("(a.name LIKE ? OR a.developer LIKE ? OR a.description LIKE ?)"); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (category) { where.push("a.category = ?"); args.push(category); }
  if (type === "game") where.push("a.game = 1");
  if (type === "app") where.push("a.game = 0");
  if (featured === "1") where.push("a.featured = 1");
  const sql = `SELECT a.*, v.version_name, v.version_code, v.size_bytes, v.id AS latest_version FROM apps a JOIN app_versions v ON v.id = (SELECT id FROM app_versions WHERE app_id = a.id AND status = 'published' ORDER BY version_code DESC LIMIT 1) WHERE ${where.join(" AND ")} ORDER BY a.featured DESC, a.downloads DESC, a.updated_at DESC LIMIT ?`;
  const result = await env.DB.prepare(sql).bind(...args, limit).all();
  return json({ ok: true, apps: (result.results || []).map(appRecord) }, 200, { "cache-control": "public, max-age=60, stale-while-revalidate=300" });
}
async function getAds(url, env) {
  const slot = cleanText(url.searchParams.get("slot") || "home_top", 60);
  const now = new Date().toISOString();
  const rows = await env.DB.prepare("SELECT id, title, body, image_url, click_url, button_text, slot FROM ads WHERE status='active' AND slot=? AND starts_at<=? AND (ends_at IS NULL OR ends_at>=?) ORDER BY priority DESC, created_at DESC LIMIT 5")
    .bind(slot, now, now).all();
  return json({ ok: true, ads: rows.results || [] }, 200, { "cache-control": "public, max-age=30" });
}
async function event(request, env) {
  const body = await request.json().catch(() => null);
  if (!body || !["impression", "click", "download"].includes(body.type)) return fail("Invalid event");
  const id = cleanText(body.id, 100);
  if (!safeId(id)) return fail("Invalid item id");
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  if (body.type === "impression" || body.type === "click") {
    await env.DB.prepare("INSERT INTO ad_events (ad_id,event_type,event_day,ip_hash) VALUES (?,?,?,?)")
      .bind(id, body.type, day, await shortHash(ip + day + (env.EVENT_SALT || ""))).run();
    await env.DB.prepare("UPDATE ads SET impressions=impressions+?, clicks=clicks+? WHERE id=?")
      .bind(body.type === "impression" ? 1 : 0, body.type === "click" ? 1 : 0, id).run();
  } else {
    await env.DB.prepare("INSERT INTO download_events (app_id,event_day,ip_hash) VALUES (?,?,?)")
      .bind(id, day, await shortHash(ip + day + (env.EVENT_SALT || ""))).run();
    await env.DB.prepare("UPDATE apps SET downloads=downloads+1 WHERE id=? AND status='published'").bind(id).run();
  }
  return json({ ok: true }, 202);
}
async function shortHash(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes).slice(0, 12)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function download(request, env, appId, versionId) {
  const row = await env.DB.prepare("SELECT v.*, a.name, a.package_name FROM app_versions v JOIN apps a ON a.id=v.app_id WHERE a.id=? AND v.id=? AND a.status='published' AND v.status='published'")
    .bind(appId, versionId).first();
  if (!row) return fail("APK not found", 404);
  const rangeHeader = request.headers.get("range");
  const parsedRange = rangeHeader ? parseRange(rangeHeader, row.size_bytes) : null;
  if (rangeHeader && parsedRange === false) return new Response(null, { status: 416, headers: { ...cors, "content-range": `bytes */${row.size_bytes}`, "accept-ranges": "bytes" } });
  const object = await env.APKS.get(row.object_key, parsedRange ? { range: parsedRange } : {});
  if (!object) return fail("APK file missing from storage", 404);
  const headers = new Headers(cors);
  headers.set("content-type", "application/vnd.android.package-archive");
  headers.set("content-disposition", `attachment; filename="${(row.package_name || appId).replace(/[^a-zA-Z0-9._-]/g, "_")}.apk"`);
  headers.set("accept-ranges", "bytes");
  headers.set("etag", object.httpEtag || row.sha256 || "");
  headers.set("cache-control", "public, max-age=31536000, immutable");
  if (object.range) {
    headers.set("content-range", `bytes ${object.range.offset}-${object.range.offset + object.range.length - 1}/${row.size_bytes}`);
    headers.set("content-length", String(object.range.length));
    return new Response(request.method === "HEAD" ? null : object.body, { status: 206, headers });
  }
  headers.set("content-length", String(row.size_bytes || object.size));
  return new Response(request.method === "HEAD" ? null : object.body, { status: 200, headers });
}
function parseRange(value, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(value || "");
  if (!m || !size) return false;
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2] || 0));
  let end = m[2] && m[1] ? Number(m[2]) : size - 1;
  if (start >= size || end < start) return false;
  end = Math.min(end, size - 1);
  return { offset: start, length: end - start + 1 };
}
async function admin(request, env, path) {
  if (!isAdmin(request, env)) return fail("Unauthorized", 401);
  if (path === "/api/v1/admin/analytics" && request.method === "GET") {
    const ads = await env.DB.prepare("SELECT id,title,slot,impressions,clicks,CASE WHEN impressions>0 THEN ROUND(clicks*100.0/impressions,2) ELSE 0 END AS ctr FROM ads ORDER BY created_at DESC LIMIT 100").all();
    const downloads = await env.DB.prepare("SELECT a.id,a.name,a.downloads,COUNT(d.id) AS downloads_30d FROM apps a LEFT JOIN download_events d ON d.app_id=a.id AND d.event_day>=date('now','-30 day') GROUP BY a.id ORDER BY downloads_30d DESC LIMIT 100").all();
    return json({ ok: true, ads: ads.results || [], apps: downloads.results || [] });
  }
  if (path === "/api/v1/admin/ads" && request.method === "GET") {
    const rows = await env.DB.prepare("SELECT * FROM ads ORDER BY created_at DESC LIMIT 100").all();
    return json({ ok: true, ads: rows.results || [] });
  }
  if (path === "/api/v1/admin/apps" && request.method === "POST") {
    const b = await request.json().catch(() => null);
    if (!b || !safeId(b.id) || !cleanText(b.name, 120) || !cleanText(b.category, 80)) return fail("id, name and category are required");
    await env.DB.prepare("INSERT INTO apps (id,name,developer,category,description,icon_url,package_name,game,featured,status) VALUES (?,?,?,?,?,?,?,?,?,'draft') ON CONFLICT(id) DO UPDATE SET name=excluded.name,developer=excluded.developer,category=excluded.category,description=excluded.description,icon_url=excluded.icon_url,package_name=excluded.package_name,game=excluded.game,featured=excluded.featured,updated_at=CURRENT_TIMESTAMP")
      .bind(b.id, cleanText(b.name,120), cleanText(b.developer,120), cleanText(b.category,80), cleanText(b.description,2000), cleanText(b.icon_url,1000), cleanText(b.package_name,200), b.game ? 1 : 0, b.featured ? 1 : 0).run();
    return json({ ok: true, id: b.id }, 201);
  }
  if (path === "/api/v1/admin/ads" && request.method === "POST") {
    const b = await request.json().catch(() => null);
    if (!b || !safeId(b.id) || !cleanText(b.title,120) || !cleanText(b.slot,60) || !cleanText(b.click_url,1000).startsWith("https://")) return fail("Invalid ad fields");
    await env.DB.prepare("INSERT INTO ads (id,title,body,image_url,click_url,button_text,slot,priority,starts_at,ends_at,status) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,body=excluded.body,image_url=excluded.image_url,click_url=excluded.click_url,button_text=excluded.button_text,slot=excluded.slot,priority=excluded.priority,starts_at=excluded.starts_at,ends_at=excluded.ends_at,status=excluded.status")
      .bind(b.id, cleanText(b.title,120), cleanText(b.body,500), cleanText(b.image_url,1000), b.click_url, cleanText(b.button_text,40), cleanText(b.slot,60), Number(b.priority || 0), b.starts_at || new Date().toISOString(), b.ends_at || null, b.status === "paused" ? "paused" : "active").run();
    return json({ ok: true, id: b.id }, 201);
  }
  if (path === "/api/v1/admin/versions" && request.method === "POST") {
    const b = await request.json().catch(() => null);
    if (!b || !safeId(b.id) || !safeId(b.app_id) || !safeObjectKey(b.object_key) || !Number.isInteger(Number(b.version_code))) return fail("Invalid version fields");
    await env.DB.prepare("INSERT INTO app_versions (id,app_id,version_name,version_code,object_key,size_bytes,sha256,min_sdk,status) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version_name=excluded.version_name,version_code=excluded.version_code,object_key=excluded.object_key,size_bytes=excluded.size_bytes,sha256=excluded.sha256,min_sdk=excluded.min_sdk,status=excluded.status")
      .bind(b.id,b.app_id,cleanText(b.version_name,40),Number(b.version_code),b.object_key,Number(b.size_bytes || 0),cleanText(b.sha256,64),Number(b.min_sdk || 23),b.status === "published" ? "published" : "draft").run();
    return json({ ok: true, id: b.id }, 201);
  }
  if (path === "/api/v1/admin/publish" && request.method === "POST") {
    const b = await request.json().catch(() => null);
    if (!b || !safeId(b.app_id) || !safeId(b.version_id)) return fail("app_id and version_id required");
    await env.DB.batch([
      env.DB.prepare("UPDATE apps SET status='published',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(b.app_id),
      env.DB.prepare("UPDATE app_versions SET status='published' WHERE id=? AND app_id=?").bind(b.version_id,b.app_id)
    ]);
    return json({ ok: true });
  }
  return fail("Not found", 404);
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, "") || "/";
    try {
      if (path.startsWith("/api/v1/admin/")) return await admin(request, env, path);
      if (path === "/api/v1/apps" && request.method === "GET") return await listApps(url, env);
      if (path === "/api/v1/ads" && request.method === "GET") return await getAds(url, env);
      if (path === "/api/v1/events" && request.method === "POST") return await event(request, env);
      const m = /^\/download\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)$/.exec(path);
      if (m && ["GET","HEAD"].includes(request.method)) return await download(request, env, m[1], m[2]);
      if (path === "/health") return json({ ok: true, service: "openapp-api", time: new Date().toISOString() });
      return fail("Not found", 404);
    } catch (error) {
      return json({ ok: false, error: "Internal server error" }, 500);
    }
  }
};
