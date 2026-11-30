// Cloudflare Pages Function: GET /api/search?q=...&source=youtube|deezer
interface PagesContext { request: Request }

interface OnlineTrack {
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  artworkUrl: string | null;
  source: string;
  sourceId: string;
  youtubeId: string | null;
  isrc: string | null;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

function parseDur(text: string): number {
  const parts = (text || "").trim().split(":").map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 0;
}

async function searchYoutubeMusic(query: string): Promise<OnlineTrack[]> {
  const res = await fetch("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
      Origin: "https://music.youtube.com",
      Referer: "https://music.youtube.com/",
    },
    body: JSON.stringify({
      context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20241106.01.00", hl: "en", gl: "US" } },
      query,
      params: "EgWKAQIIAWoMEAMQBBAJEAoQBRAV",
    }),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as Record<string, unknown>;
  const out: OnlineTrack[] = [];
  const seen = new Set<string>();

  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const x of node) walk(x); return; }
    const obj = node as Record<string, unknown>;
    const item = obj.musicResponsiveListItemRenderer as Record<string, unknown> | undefined;
    if (item) {
      const videoId =
        ((item.playlistItemData as Record<string, unknown>)?.videoId as string | undefined) ||
        ((((item.overlay as Record<string, unknown>)?.musicItemThumbnailOverlayRenderer as Record<string, unknown>)?.content as Record<string, unknown>)?.musicPlayButtonRenderer as Record<string, unknown> | undefined)
          ? (((((item.overlay as Record<string, unknown>)?.musicItemThumbnailOverlayRenderer as Record<string, unknown>)?.content as Record<string, unknown>)?.musicPlayButtonRenderer as Record<string, unknown>)?.playNavigationEndpoint as Record<string, unknown> | undefined)?.watchEndpoint
            ? (((((((item.overlay as Record<string, unknown>)?.musicItemThumbnailOverlayRenderer as Record<string, unknown>)?.content as Record<string, unknown>)?.musicPlayButtonRenderer as Record<string, unknown>)?.playNavigationEndpoint as Record<string, unknown>)?.watchEndpoint as Record<string, unknown>)?.videoId as string | undefined)
            : undefined
          : undefined;
      if (videoId && !seen.has(videoId)) {
        const cols = (item.flexColumns as Array<Record<string, unknown>>) || [];
        const colRuns = (i: number) =>
          ((((cols[i]?.musicResponsiveListItemFlexColumnRenderer as Record<string, unknown>)?.text as Record<string, unknown>)?.runs as Array<{ text?: string }>) || [])
            .map((r) => r.text || "");
        const title = colRuns(0).join("").trim();
        const meta = colRuns(1).join("").split("•").map((s) => s.trim()).filter(Boolean);
        let artist = meta[0] || "";
        let album = "";
        let durMs = 0;
        for (const m of meta) {
          if (/^\d+:\d{2}(:\d{2})?$/.test(m)) durMs = parseDur(m);
        }
        if (meta.length >= 3 && !/^\d+:\d{2}/.test(meta[1])) album = meta[1];
        if (!artist && meta.length) artist = meta[0];
        const thumbs = ((((item.thumbnail as Record<string, unknown>)?.musicThumbnailRenderer as Record<string, unknown>)?.thumbnail as Record<string, unknown>)?.thumbnails as Array<{ url?: string }>) || [];
        const rawThumb = thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        if (title) {
          seen.add(videoId);
          out.push({
            title,
            artist: artist || "Unknown Artist",
            album,
            durationMs: durMs,
            artworkUrl: rawThumb.replace(/=w\d+-h\d+/, "=w544-h544"),
            source: "youtube",
            sourceId: videoId,
            youtubeId: videoId,
            isrc: null,
          });
        }
      }
    }
    for (const v of Object.values(obj)) walk(v);
  };
  walk(data);
  return out.slice(0, 25);
}

async function searchDeezer(query: string): Promise<OnlineTrack[]> {
  const res = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=25`);
  if (!res.ok) return [];
  const j = (await res.json()) as {
    data?: Array<{
      id: number;
      title: string;
      duration: number;
      artist?: { name?: string };
      album?: { title?: string; cover_big?: string; cover_medium?: string };
    }>;
  };
  return (j.data || []).map((t) => ({
    title: t.title,
    artist: t.artist?.name || "Unknown Artist",
    album: t.album?.title || "",
    durationMs: (t.duration || 0) * 1000,
    artworkUrl: t.album?.cover_big || t.album?.cover_medium || null,
    source: "deezer",
    sourceId: String(t.id),
    youtubeId: null,
    isrc: null,
  }));
}

export async function onRequest(ctx: PagesContext): Promise<Response> {
  if (ctx.request.method === "OPTIONS") return new Response(null, { headers: CORS });
  const u = new URL(ctx.request.url);
  const q = (u.searchParams.get("q") || "").trim();
  const source = (u.searchParams.get("source") || "youtube").toLowerCase();
  if (!q) return new Response(JSON.stringify([]), { headers: CORS });
  try {
    const results = source === "deezer" ? await searchDeezer(q) : await searchYoutubeMusic(q);
    return new Response(JSON.stringify(results), { headers: CORS });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: CORS });
  }
}
