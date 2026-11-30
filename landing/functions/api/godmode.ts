// Hidden Server-Side Admin API for https://nyxorix.online/godmode
// Required Cloudflare Pages Secrets on `nyxorix-home`:
//   - SUPABASE_URL
//   - SUPABASE_SERVICE_ROLE_KEY  (secret key from Supabase Settings -> API; NEVER exposed to browsers)
//   - GODMODE_PASSWORD           (your private admin password)

interface PagesContext {
  request: Request;
  env?: Record<string, string | undefined>;
}

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: HEADERS });
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

async function hmacSign(secret: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function issueAdminToken(secret: string): Promise<string> {
  const exp = Date.now() + 1000 * 60 * 60 * 12; // 12 hours
  const payload = btoa(JSON.stringify({ role: "godmode", exp }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const sig = await hmacSign(secret, payload);
  return `${payload}.${sig}`;
}

async function verifyAdminToken(secret: string, token: string): Promise<boolean> {
  const parts = (token || "").split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = await hmacSign(secret, payload);
  if (!timingSafeEqualStr(sig, expected)) return false;
  try {
    const padded = payload.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((payload.length + 3) % 4);
    const data = JSON.parse(atob(padded)) as { role?: string; exp?: number };
    return data.role === "godmode" && typeof data.exp === "number" && data.exp > Date.now();
  } catch {
    return false;
  }
}

async function sbAdmin(
  url: string,
  serviceKey: string,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("apikey", serviceKey);
  // Modern Supabase secret keys (sb_secret_...) are NOT JWTs and must NOT be sent
  // in `Authorization: Bearer ...` (Supabase rejects them with 401).
  // Legacy JWT `service_role` keys (eyJ...) require both `apikey` and `Authorization`.
  if (!serviceKey.startsWith("sb_secret_")) {
    headers.set("Authorization", `Bearer ${serviceKey}`);
  }
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return fetch(`${url}${path}`, { ...init, headers });
}

export async function onRequest(ctx: PagesContext): Promise<Response> {
  if (ctx.request.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });

  const adminPass = (ctx.env?.GODMODE_PASSWORD || "").trim();
  const sbUrl = (ctx.env?.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const sbServiceKey = (ctx.env?.SUPABASE_SERVICE_ROLE_KEY || "").trim();

  if (!adminPass) {
    return json({ error: "GODMODE_PASSWORD secret is not configured on Cloudflare Pages yet." }, 503);
  }

  let body: Record<string, unknown> = {};
  if (ctx.request.method === "POST") {
    try {
      body = (await ctx.request.json()) as Record<string, unknown>;
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
  }

  const action = String(body.action || new URL(ctx.request.url).searchParams.get("action") || "");

  // 1. Admin Passkey Login
  if (action === "login") {
    const pass = String(body.password || "");
    if (!pass || !timingSafeEqualStr(pass, adminPass)) {
      return json({ error: "Invalid passkey" }, 401);
    }
    const token = await issueAdminToken(adminPass);
    return json({ ok: true, token, configured: Boolean(sbUrl && sbServiceKey) });
  }

  // 2. Verify Admin Bearer Token for every subsequent action
  const authHeader = ctx.request.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!(await verifyAdminToken(adminPass, token))) {
    return json({ error: "Unauthorized" }, 401);
  }

  if (!sbUrl || !sbServiceKey) {
    return json({ error: "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY secret is not configured on Cloudflare Pages yet." }, 503);
  }

  try {
    // 3. Overview Dashboard + Active Devices
    if (action === "overview") {
      const [usersRes, profilesRes, playlistsRes, tracksRes, historyRes, devicesRes, annRes] = await Promise.all([
        sbAdmin(sbUrl, sbServiceKey, "/auth/v1/admin/users?page=1&per_page=200"),
        sbAdmin(sbUrl, sbServiceKey, "/rest/v1/profiles?select=id,username,display_name,email,avatar_url,created_at"),
        sbAdmin(sbUrl, sbServiceKey, "/rest/v1/playlists?select=id,user_id&deleted=eq.false"),
        sbAdmin(sbUrl, sbServiceKey, "/rest/v1/user_tracks?select=user_id,is_favorite&deleted=eq.false"),
        sbAdmin(sbUrl, sbServiceKey, "/rest/v1/play_history?select=user_id,listened_ms&limit=5000"),
        sbAdmin(sbUrl, sbServiceKey, `/rest/v1/device_sessions?select=*&updated_at=gte.${Date.now() - 120_000}&order=updated_at.desc`),
        sbAdmin(sbUrl, sbServiceKey, "/rest/v1/announcements?select=*&order=priority.desc,created_at.desc"),
      ]);

      if (!usersRes.ok) {
        const detail = await usersRes.text().catch(() => "");
        return json(
          { error: `Supabase Admin API error (${usersRes.status}). Verify SUPABASE_SERVICE_ROLE_KEY is your Supabase secret/service_role key. ${detail.slice(0, 180)}` },
          502
        );
      }

      const usersJson = (await usersRes.json().catch(() => ({ users: [] }))) as {
        users?: Array<{
          id: string;
          email?: string;
          created_at?: string;
          last_sign_in_at?: string;
          banned_until?: string | null;
          user_metadata?: { username?: string; display_name?: string; avatar_url?: string | null };
        }>;
      };
      const profiles = (await profilesRes.json().catch(() => [])) as Array<{
        id: string; username: string; display_name: string; email: string; avatar_url?: string | null;
      }>;
      const playlists = (await playlistsRes.json().catch(() => [])) as Array<{ id: string; user_id: string }>;
      const userTracks = (await tracksRes.json().catch(() => [])) as Array<{ user_id: string; is_favorite: boolean }>;
      const history = (await historyRes.json().catch(() => [])) as Array<{ user_id: string; listened_ms: number }>;
      const devices = (await devicesRes.json().catch(() => [])) as Array<{
        user_id: string; device_id: string; device_name: string; device_type: string;
        track_json?: { title?: string; artist?: string } | null; is_playing: boolean; updated_at: number;
      }>;
      const announcements = (await annRes.json().catch(() => [])) as Array<Record<string, unknown>>;

      const profById = new Map((Array.isArray(profiles) ? profiles : []).map((p) => [p.id, p]));
      const plCount = new Map<string, number>();
      for (const p of Array.isArray(playlists) ? playlists : []) plCount.set(p.user_id, (plCount.get(p.user_id) || 0) + 1);
      const trCount = new Map<string, number>();
      const favCount = new Map<string, number>();
      for (const t of Array.isArray(userTracks) ? userTracks : []) {
        trCount.set(t.user_id, (trCount.get(t.user_id) || 0) + 1);
        if (t.is_favorite) favCount.set(t.user_id, (favCount.get(t.user_id) || 0) + 1);
      }
      const playCount = new Map<string, number>();
      for (const h of Array.isArray(history) ? history : []) playCount.set(h.user_id, (playCount.get(h.user_id) || 0) + 1);

      const authUsers = Array.isArray(usersJson.users) ? usersJson.users : [];
      const users = authUsers.map((u) => {
        const pr = profById.get(u.id);
        const username = pr?.username || u.user_metadata?.username || (u.email || "").split("@")[0] || "user";
        const displayName = pr?.display_name || u.user_metadata?.display_name || username;
        const rawEmail = pr?.email || u.email || "";
        const email = rawEmail.endsWith(".nyxorix.app") || rawEmail.endsWith(".auralis.app") || rawEmail.endsWith(".spotcopy.app") ? "" : rawEmail;
        return {
          id: u.id,
          username,
          displayName,
          email,
          avatarUrl: pr?.avatar_url || u.user_metadata?.avatar_url || null,
          createdAt: u.created_at || null,
          lastSignIn: u.last_sign_in_at || null,
          banned: Boolean(u.banned_until && new Date(u.banned_until).getTime() > Date.now()),
          playlists: plCount.get(u.id) || 0,
          tracks: trCount.get(u.id) || 0,
          favorites: favCount.get(u.id) || 0,
          plays: playCount.get(u.id) || 0,
        };
      });

      const userById = new Map(users.map((u) => [u.id, u]));
      const activeDevices = (Array.isArray(devices) ? devices : []).map((d) => ({
        ...d,
        username: userById.get(d.user_id)?.username || "Unknown",
      }));

      return json({
        metrics: {
          totalUsers: users.length,
          onlineDevices: activeDevices.length,
          totalPlaylists: Array.isArray(playlists) ? playlists.length : 0,
          totalTracks: Array.isArray(userTracks) ? userTracks.length : 0,
          totalPlays: Array.isArray(history) ? history.length : 0,
          activeAnnouncements: Array.isArray(announcements) ? announcements.filter((a) => a.active).length : 0,
        },
        users,
        devices: activeDevices,
        announcements: Array.isArray(announcements) ? announcements : [],
      });
    }

    // 4. User Management Actions
    if (action === "delete_user") {
      const userId = String(body.userId || "").trim();
      if (!userId) return json({ error: "Missing userId" }, 400);
      const r = await sbAdmin(sbUrl, sbServiceKey, `/auth/v1/admin/users/${encodeURIComponent(userId)}`, { method: "DELETE" });
      if (!r.ok) return json({ error: await r.text() }, r.status);
      return json({ ok: true });
    }

    if (action === "ban_user") {
      const userId = String(body.userId || "").trim();
      const ban = Boolean(body.ban);
      if (!userId) return json({ error: "Missing userId" }, 400);
      const r = await sbAdmin(sbUrl, sbServiceKey, `/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "PUT",
        body: JSON.stringify({ ban_duration: ban ? "876000h" : "none" }),
      });
      if (!r.ok) return json({ error: await r.text() }, r.status);
      return json({ ok: true });
    }

    if (action === "reset_password") {
      const userId = String(body.userId || "").trim();
      const password = String(body.password || "");
      if (!userId || password.length < 6) return json({ error: "Password must be at least 6 characters" }, 400);
      const r = await sbAdmin(sbUrl, sbServiceKey, `/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "PUT",
        body: JSON.stringify({ password }),
      });
      if (!r.ok) return json({ error: await r.text() }, r.status);
      return json({ ok: true });
    }

    // 5. Announcements & Sponsored Ads Management
    if (action === "create_announcement") {
      const title = String(body.title || "").trim();
      if (!title) return json({ error: "Title is required" }, 400);
      const payload = {
        kind: body.kind === "ad" ? "ad" : "announcement",
        title,
        body: String(body.body || "").trim(),
        image_url: String(body.image_url || "").trim() || null,
        cta_label: String(body.cta_label || "").trim() || null,
        cta_url: String(body.cta_url || "").trim() || null,
        active: body.active !== false,
        priority: Number(body.priority || 0),
      };
      const r = await sbAdmin(sbUrl, sbServiceKey, "/rest/v1/announcements", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(payload),
      });
      if (!r.ok) return json({ error: await r.text() }, r.status);
      return json({ ok: true, item: await r.json() });
    }

    if (action === "update_announcement") {
      const id = Number(body.id);
      if (!id) return json({ error: "Missing announcement id" }, 400);
      const patch: Record<string, unknown> = {};
      if (body.kind !== undefined) patch.kind = body.kind === "ad" ? "ad" : "announcement";
      if (body.title !== undefined) patch.title = String(body.title).trim();
      if (body.body !== undefined) patch.body = String(body.body).trim();
      if (body.image_url !== undefined) patch.image_url = String(body.image_url).trim() || null;
      if (body.cta_label !== undefined) patch.cta_label = String(body.cta_label).trim() || null;
      if (body.cta_url !== undefined) patch.cta_url = String(body.cta_url).trim() || null;
      if (body.active !== undefined) patch.active = Boolean(body.active);
      if (body.priority !== undefined) patch.priority = Number(body.priority) || 0;
      const r = await sbAdmin(sbUrl, sbServiceKey, `/rest/v1/announcements?id=eq.${id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      if (!r.ok) return json({ error: await r.text() }, r.status);
      return json({ ok: true });
    }

    if (action === "delete_announcement") {
      const id = Number(body.id);
      if (!id) return json({ error: "Missing announcement id" }, 400);
      const r = await sbAdmin(sbUrl, sbServiceKey, `/rest/v1/announcements?id=eq.${id}`, { method: "DELETE" });
      if (!r.ok) return json({ error: await r.text() }, r.status);
      return json({ ok: true });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
}
