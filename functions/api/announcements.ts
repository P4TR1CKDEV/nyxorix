// Cloudflare Pages Function: GET /api/announcements
// Serves active announcements and sponsored ads from Supabase `announcements` table.
interface PagesContext {
  request: Request;
  env?: Record<string, string | undefined>;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=30",
};

export async function onRequest(ctx: PagesContext): Promise<Response> {
  if (ctx.request.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = (ctx.env?.SUPABASE_URL || ctx.env?.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const anonKey = (ctx.env?.SUPABASE_ANON_KEY || ctx.env?.VITE_SUPABASE_ANON_KEY || "").trim();
  if (!url || !anonKey) return new Response("[]", { headers: CORS });

  try {
    const headers: Record<string, string> = { apikey: anonKey };
    if (!anonKey.startsWith("sb_publishable_")) {
      headers.Authorization = `Bearer ${anonKey}`;
    }
    const r = await fetch(
      `${url}/rest/v1/announcements?select=id,kind,title,body,image_url,cta_label,cta_url&active=eq.true&order=priority.desc,created_at.desc&limit=5`,
      { headers }
    );
    if (!r.ok) return new Response("[]", { headers: CORS });
    const data = await r.text();
    return new Response(data, { headers: CORS });
  } catch {
    return new Response("[]", { headers: CORS });
  }
}
