// Cloudflare Pages Function: GET /api/sponsorblock?videoId=...
interface PagesContext { request: Request }

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

export async function onRequest(ctx: PagesContext): Promise<Response> {
  if (ctx.request.method === "OPTIONS") return new Response(null, { headers: CORS });
  const videoId = (new URL(ctx.request.url).searchParams.get("videoId") || "").trim();
  if (!videoId) return new Response("[]", { headers: CORS });
  try {
    const r = await fetch(
      `https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=["music_offtopic","intro","outro","sponsor"]`
    );
    if (!r.ok) return new Response("[]", { headers: CORS });
    const rows = (await r.json()) as Array<{ category?: string; segment?: [number, number] }>;
    const segs = rows
      .filter((x) => Array.isArray(x.segment) && x.segment.length === 2)
      .map((x) => ({ category: x.category || "skip", start: x.segment![0], end: x.segment![1] }));
    return new Response(JSON.stringify(segs), { headers: CORS });
  } catch {
    return new Response("[]", { headers: CORS });
  }
}
