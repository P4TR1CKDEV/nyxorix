// Cloudflare Pages Function: GET /api/lyrics?title=...&artist=...&album=...&durationMs=...
interface PagesContext { request: Request }

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

function cleanTitle(t: string): string {
  return t.replace(/\s*[\(\[](feat\.?|ft\.?|official|video|audio|lyrics|prod\.?).*?[\)\]]/gi, "").trim();
}

function splitArtists(a: string): string[] {
  const list = a.split(/,|&|feat\.?|ft\.?|x\s+/i).map((s) => s.trim()).filter(Boolean);
  return Array.from(new Set([a.trim(), ...list].filter(Boolean)));
}

export async function onRequest(ctx: PagesContext): Promise<Response> {
  if (ctx.request.method === "OPTIONS") return new Response(null, { headers: CORS });
  const u = new URL(ctx.request.url);
  const title = (u.searchParams.get("title") || "").trim();
  const artist = (u.searchParams.get("artist") || "").trim();
  if (!title) return new Response(JSON.stringify(null), { headers: CORS });

  const clean = cleanTitle(title);
  const artists = splitArtists(artist);

  for (const a of artists) {
    try {
      const r = await fetch(
        `https://lrclib.net/api/search?track_name=${encodeURIComponent(clean)}&artist_name=${encodeURIComponent(a)}`,
        { headers: { "User-Agent": "SpotCopyWeb/0.1" } }
      );
      if (!r.ok) continue;
      const items = (await r.json()) as Array<{
        syncedLyrics?: string | null;
        plainLyrics?: string | null;
        instrumental?: boolean;
      }>;
      const synced = items.find((x) => x.syncedLyrics);
      const best = synced || items.find((x) => x.plainLyrics) || items[0];
      if (best) {
        return new Response(JSON.stringify({
          provider: "lrclib",
          syncedLrc: best.syncedLyrics || null,
          plainLyrics: best.plainLyrics || null,
          richsyncJson: null,
          translatedLrc: null,
          language: null,
          isInstrumental: Boolean(best.instrumental),
        }), { headers: CORS });
      }
    } catch { /* try next artist variant */ }
  }

  return new Response(JSON.stringify(null), { headers: CORS });
}
