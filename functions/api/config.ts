// Cloudflare Pages Function: GET /api/config
// Supplies public runtime bootstrap configuration from Cloudflare Environment Variables
// so compiled desktop executables contain ZERO embedded backend URLs or keys.
interface PagesContext {
  request: Request;
  env?: Record<string, string | undefined>;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=300",
};

export async function onRequest(ctx: PagesContext): Promise<Response> {
  if (ctx.request.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = (ctx.env?.SUPABASE_URL || ctx.env?.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const anonKey = (ctx.env?.SUPABASE_ANON_KEY || ctx.env?.VITE_SUPABASE_ANON_KEY || "").trim();
  return new Response(JSON.stringify({ url, anonKey }), { headers: CORS });
}
