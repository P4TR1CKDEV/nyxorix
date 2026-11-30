/**
 * Zero-dependency Supabase Auth (GoTrue) + PostgreSQL (PostgREST) client for SpotCopy Web Player.
 * Configure via VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY (Cloudflare Pages env vars)
 * or save them in Settings -> Cloud Account.
 */

import { apiBaseUrl, FALLBACK_PORTAL } from "./runtime";

const SESSION_KEY = "spotcopy_sb_session_v1";
const CFG_KEY = "spotcopy_sb_cfg_v1";

let runtimeCfg: { url: string; anonKey: string } = { url: "", anonKey: "" };
let runtimeCfgLoaded = false;

/**
 * Fetches public runtime bootstrap config from the hosted Cloudflare Pages Function
 * into memory so compiled desktop binaries never embed Supabase URLs or keys.
 */
export async function initRuntimeSupabaseConfig(): Promise<void> {
  if (runtimeCfgLoaded) return;
  runtimeCfgLoaded = true;
  if (getSupabaseConfig().url) return;
  const bases = Array.from(new Set([apiBaseUrl(), FALLBACK_PORTAL]));
  for (const base of bases) {
    try {
      const r = await fetch(`${base}/api/config`);
      if (!r.ok) continue;
      const j = (await r.json()) as { url?: string; anonKey?: string };
      if (j.url && j.anonKey) {
        runtimeCfg = { url: j.url.trim().replace(/\/+$/, ""), anonKey: j.anonKey.trim() };
        return;
      }
    } catch { /* try fallback portal */ }
  }
}

export interface SbSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  user: {
    id: string;
    email: string;
    username: string;
    displayName: string;
    avatarUrl?: string | null;
  };
}

export function getSupabaseConfig(): { url: string; anonKey: string } {
  if (runtimeCfg.url && runtimeCfg.anonKey) return runtimeCfg;
  const envUrl = ((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? "").trim().replace(/\/+$/, "");
  const envKey = ((import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? "").trim();
  if (envUrl && envKey) return { url: envUrl, anonKey: envKey };
  try {
    const raw = localStorage.getItem(CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { url?: string; anonKey?: string };
      return {
        url: (parsed.url ?? "").trim().replace(/\/+$/, ""),
        anonKey: (parsed.anonKey ?? "").trim(),
      };
    }
  } catch { /* ignore */ }
  return { url: "", anonKey: "" };
}

export function setSupabaseConfig(url: string, anonKey: string) {
  localStorage.setItem(CFG_KEY, JSON.stringify({ url: url.trim().replace(/\/+$/, ""), anonKey: anonKey.trim() }));
}

export function isSupabaseConfigured(): boolean {
  const c = getSupabaseConfig();
  return Boolean(c.url && c.anonKey);
}

export function loadSession(): SbSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SbSession;
  } catch {
    return null;
  }
}

export function saveSession(s: SbSession | null) {
  if (!s) localStorage.removeItem(SESSION_KEY);
  else localStorage.setItem(SESSION_KEY, JSON.stringify(s));
}

let refreshInFlight: Promise<SbSession | null> | null = null;

function jwtExpiredOrSoon(token: string, bufferSec = 60): boolean {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: number };
    if (typeof payload.exp === "number") {
      return Date.now() >= (payload.exp - bufferSec) * 1000;
    }
  } catch { /* ignore */ }
  return false;
}

async function sbFetch(path: string, init: RequestInit = {}, useAuth = true): Promise<Response> {
  const { url, anonKey } = getSupabaseConfig();
  if (!url || !anonKey) throw new Error("Supabase is not configured");
  const buildHeaders = (token?: string) => {
    const h = new Headers(init.headers);
    h.set("apikey", anonKey);
    if (!h.has("Content-Type") && init.body) h.set("Content-Type", "application/json");
    if (useAuth && token) h.set("Authorization", `Bearer ${token}`);
    return h;
  };
  let s = useAuth ? await ensureValidSession() : null;
  let res = await fetch(`${url}${path}`, { ...init, headers: buildHeaders(s?.accessToken) });
  // Auto-refresh & retry once if PostgREST/GoTrue rejects an expired or rotated JWT
  if (useAuth && res.status === 401) {
    s = await ensureValidSession(true);
    if (s?.accessToken) {
      res = await fetch(`${url}${path}`, { ...init, headers: buildHeaders(s.accessToken) });
    }
  }
  return res;
}

export async function ensureValidSession(force = false): Promise<SbSession | null> {
  const s = loadSession();
  if (!s) return null;
  const needsRefresh = force || Date.now() >= s.expiresAt - 60_000 || jwtExpiredOrSoon(s.accessToken, 60);
  if (!needsRefresh) return s;

  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async (): Promise<SbSession | null> => {
    const latest = loadSession() ?? s;
    const { url, anonKey } = getSupabaseConfig();
    if (!url || !anonKey || !latest.refreshToken) {
      return force ? null : latest;
    }
    try {
      const r = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { apikey: anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: latest.refreshToken }),
      });
      if (!r.ok) {
        // Another tab/request might have already rotated and saved a fresh token
        const current = loadSession();
        if (current && current.accessToken !== latest.accessToken && !jwtExpiredOrSoon(current.accessToken, 30)) {
          return current;
        }
        // Refresh token is permanently expired/revoked -> clear dead session cleanly
        if (r.status === 400 || r.status === 401 || r.status === 403) {
          saveSession(null);
          return null;
        }
        return force ? null : latest;
      }
      const j = (await r.json()) as {
        access_token: string;
        refresh_token: string;
        expires_in?: number;
        user?: { id: string; email?: string; user_metadata?: { username?: string; display_name?: string; avatar_url?: string | null } };
      };
      const next: SbSession = {
        accessToken: j.access_token,
        refreshToken: j.refresh_token || latest.refreshToken,
        expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000,
        user: {
          id: j.user?.id ?? latest.user.id,
          email: j.user?.email ?? latest.user.email,
          username: j.user?.user_metadata?.username ?? latest.user.username,
          displayName: j.user?.user_metadata?.display_name ?? latest.user.displayName,
          avatarUrl: j.user?.user_metadata?.avatar_url ?? latest.user.avatarUrl ?? null,
        },
      };
      saveSession(next);
      return next;
    } catch {
      return force ? null : latest;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

const SYNTHETIC_DOMAIN = "users.nyxorix.app";
const LEGACY_DOMAINS = ["users.auralis.app", "users.spotcopy.app"];

function toAuthEmail(usernameOrEmail: string, explicitEmail?: string, domain = SYNTHETIC_DOMAIN): string {
  const em = (explicitEmail ?? "").trim();
  if (em) return em;
  const u = usernameOrEmail.trim();
  if (u.includes("@")) return u;
  const slug = u.toLowerCase().replace(/[^a-z0-9._-]/g, "") || "user";
  return `${slug}@${domain}`;
}

export async function sbRegister(username: string, email: string, password: string, displayName: string): Promise<SbSession> {
  const { url, anonKey } = getSupabaseConfig();
  const cleanUser = username.trim();
  if (cleanUser.length < 3) throw new Error("Username must be at least 3 characters");
  if (password.length < 6) throw new Error("Password must be at least 6 characters");
  const cleanEmail = toAuthEmail(cleanUser, email);
  const cleanDisplay = (displayName.trim() || cleanUser);
  const r = await fetch(`${url}/auth/v1/signup`, {
    method: "POST",
    headers: { apikey: anonKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: cleanEmail,
      password,
      data: { username: cleanUser, display_name: cleanDisplay },
    }),
  });
  const j = (await r.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    user?: { id: string; email?: string };
    msg?: string;
    error_description?: string;
  };
  if (!r.ok || !j.user) {
    const rawErr = j.msg || j.error_description || "Registration failed";
    if (rawErr.toLowerCase().includes("rate limit")) {
      throw new Error("Too many signup attempts right now. Please try again in a moment.");
    }
    throw new Error(rawErr);
  }
  if (!j.access_token) {
    throw new Error("Account created! Please check your email to confirm your account.");
  }
  const session: SbSession = {
    accessToken: j.access_token,
    refreshToken: j.refresh_token ?? "",
    expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000,
    user: { id: j.user.id, email: email.trim(), username: cleanUser, displayName: cleanDisplay },
  };
  saveSession(session);
  // Upsert profile row
  await sbRest("profiles", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({ id: session.user.id, username: cleanUser, display_name: cleanDisplay, email: email.trim() }),
  }).catch(() => {});
  return session;
}

export async function sbLogin(login: string, password: string): Promise<SbSession> {
  const { url, anonKey } = getSupabaseConfig();
  const q = login.trim();
  const tryLogin = async (email: string) => {
    const r = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const j = (await r.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      user?: { id: string; email?: string; user_metadata?: { username?: string; display_name?: string; avatar_url?: string | null } };
      error_description?: string;
      msg?: string;
    };
    return { ok: r.ok && Boolean(j.access_token && j.user), j, email };
  };

  let attempt = await tryLogin(toAuthEmail(q));
  if (!attempt.ok && !q.includes("@")) {
    for (const legacy of LEGACY_DOMAINS) {
      attempt = await tryLogin(toAuthEmail(q, undefined, legacy));
      if (attempt.ok) break;
    }
  }
  const j = attempt.j;
  const accessToken = j.access_token;
  const user = j.user;
  if (!attempt.ok || !accessToken || !user) {
    throw new Error(j.error_description || j.msg || "Invalid username or password");
  }
  const username = user.user_metadata?.username || (user.email ?? q).split("@")[0];
  const displayName = user.user_metadata?.display_name || username;
  const avatarUrl = user.user_metadata?.avatar_url ?? null;
  const session: SbSession = {
    accessToken,
    refreshToken: j.refresh_token ?? "",
    expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000,
    user: { id: user.id, email: user.email ?? attempt.email, username, displayName, avatarUrl },
  };
  saveSession(session);
  return session;
}

export async function sbUpdatePassword(newPassword: string): Promise<void> {
  if (newPassword.length < 6) throw new Error("New password must be at least 6 characters");
  const r = await sbFetch("/auth/v1/user", {
    method: "PUT",
    body: JSON.stringify({ password: newPassword }),
  });
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { msg?: string; error_description?: string };
    throw new Error(j.msg || j.error_description || "Failed to update password");
  }
}

export async function sbUpdateProfile(patch: { displayName?: string; avatarUrl?: string | null }): Promise<SbSession | null> {
  const s = await ensureValidSession();
  if (!s) return null;
  const data: Record<string, unknown> = {
    username: s.user.username,
    display_name: patch.displayName ?? s.user.displayName,
    avatar_url: patch.avatarUrl !== undefined ? patch.avatarUrl : (s.user.avatarUrl ?? null),
  };
  const r = await sbFetch("/auth/v1/user", {
    method: "PUT",
    body: JSON.stringify({ data }),
  });
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { msg?: string; error_description?: string };
    throw new Error(j.msg || j.error_description || "Failed to update profile");
  }
  const next: SbSession = {
    ...s,
    user: {
      ...s.user,
      displayName: String(data.display_name || s.user.username),
      avatarUrl: (data.avatar_url as string | null) ?? null,
    },
  };
  saveSession(next);
  await sbRest("profiles", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({
      id: next.user.id,
      username: next.user.username,
      display_name: next.user.displayName,
      email: next.user.email,
      avatar_url: next.user.avatarUrl,
    }),
  }).catch(() => {});
  return next;
}

export async function sbDeleteAccount(): Promise<void> {
  const s = await ensureValidSession();
  if (s) {
    const uid = encodeURIComponent(s.user.id);
    // Cleanly purge all user-scoped tables first
    await Promise.all([
      sbRest(`play_history?user_id=eq.${uid}`, { method: "DELETE" }).catch(() => {}),
      sbRest(`artist_tiers?user_id=eq.${uid}`, { method: "DELETE" }).catch(() => {}),
      sbRest(`device_sessions?user_id=eq.${uid}`, { method: "DELETE" }).catch(() => {}),
      sbRest(`playlists?user_id=eq.${uid}`, { method: "DELETE" }).catch(() => {}),
      sbRest(`user_tracks?user_id=eq.${uid}`, { method: "DELETE" }).catch(() => {}),
      sbRest(`profiles?id=eq.${uid}`, { method: "DELETE" }).catch(() => {}),
    ]);
    // Permanently delete auth.users record via security-definer RPC (from supabase/schema.sql)
    await sbFetch("/rest/v1/rpc/delete_my_account", { method: "POST", body: "{}" }).catch(() => {});
    await sbFetch("/auth/v1/logout", { method: "POST" }).catch(() => {});
  }
  saveSession(null);
}

export async function sbLogout(): Promise<void> {
  try { await sbFetch("/auth/v1/logout", { method: "POST" }); } catch { /* ignore */ }
  saveSession(null);
}

export async function sbRest<T = unknown>(tableAndQuery: string, init: RequestInit = {}): Promise<T> {
  const r = await sbFetch(`/rest/v1/${tableAndQuery}`, init, true);
  if (!r.ok) {
    const txt = await r.text().catch(() => r.statusText);
    throw new Error(`Supabase error (${r.status}): ${txt}`);
  }
  const text = await r.text();
  return (text ? JSON.parse(text) : null) as T;
}
