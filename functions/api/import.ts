// Cloudflare Pages Function: GET /api/import?url=...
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

async function spotifyOembedThumb(trackUriOrId: string): Promise<string | null> {
  const id = trackUriOrId.split(":").pop()?.trim();
  if (!id) return null;
  try {
    const r = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/track/${id}`)}`);
    if (!r.ok) return null;
    const j = (await r.json()) as { thumbnail_url?: string };
    return j.thumbnail_url ? j.thumbnail_url.replace("00001e02", "0000b273") : null;
  } catch {
    return null;
  }
}

async function importSpotify(url: string) {
  const m = url.match(/open\.spotify\.com\/(playlist|album|track)\/([A-Za-z0-9]+)/);
  if (!m) throw new Error("Unsupported Spotify link");
  const [, kind, id] = m;
  const html = await (await fetch(`https://open.spotify.com/embed/${kind}/${id}`, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36" },
  })).text();
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) throw new Error("Could not parse Spotify embed data");
  const nextData = JSON.parse(match[1]) as {
    props?: { pageProps?: { state?: { data?: { entity?: Record<string, unknown> } } } };
  };
  const entity = nextData.props?.pageProps?.state?.data?.entity;
  if (!entity) throw new Error("Spotify playlist data unavailable");

  const title = (entity.name as string) || (entity.title as string) || "Spotify Playlist";
  const coverUrl =
    ((entity.visualIdentity as { image?: Array<{ url?: string }> })?.image?.[0]?.url) ||
    ((entity.coverArt as { sources?: Array<{ url?: string }> })?.sources?.[0]?.url) ||
    null;

  const list = (entity.trackList as Array<{ uri?: string; title?: string; subtitle?: string; duration?: number }>) || [];
  const tracks: OnlineTrack[] = [];

  if (kind === "track") {
    const art = (await spotifyOembedThumb(id)) || coverUrl;
    tracks.push({
      title,
      artist: ((entity.artists as Array<{ name?: string }>) || []).map((a) => a.name).filter(Boolean).join(", ") || "Unknown Artist",
      album: "",
      durationMs: Number(entity.duration || 0),
      artworkUrl: art,
      source: "spotify",
      sourceId: id,
      youtubeId: null,
      isrc: null,
    });
  } else {
    // Fetch HD per-track covers in parallel batches (cap to keep edge latency fast)
    const slice = list.slice(0, 100);
    const thumbs = await Promise.all(slice.slice(0, 35).map((t) => spotifyOembedThumb(t.uri || "")));
    slice.forEach((t, i) => {
      const tid = (t.uri || "").split(":").pop() || `${id}-${i}`;
      tracks.push({
        title: t.title || "Untitled",
        artist: (t.subtitle || "").replace(/\u00a0/g, " ") || "Unknown Artist",
        album: "",
        durationMs: Number(t.duration || 0),
        artworkUrl: thumbs[i] || coverUrl,
        source: "spotify",
        sourceId: tid,
        youtubeId: null,
        isrc: null,
      });
    });
  }

  return { title, description: "Imported from Spotify", coverUrl, source: "spotify", sourceUrl: url, tracks };
}

async function importDeezer(url: string) {
  const m = url.match(/deezer\.com\/(?:[a-z]{2}\/)?(playlist|album|track)\/(\d+)/);
  if (!m) throw new Error("Unsupported Deezer link");
  const [, kind, id] = m;
  const r = await fetch(`https://api.deezer.com/${kind}/${id}`);
  if (!r.ok) throw new Error("Deezer API returned an error");
  const j = (await r.json()) as Record<string, unknown>;
  const mapTrack = (t: Record<string, unknown>): OnlineTrack => ({
    title: String(t.title || "Untitled"),
    artist: String((t.artist as Record<string, unknown>)?.name || "Unknown Artist"),
    album: String((t.album as Record<string, unknown>)?.title || j.title || ""),
    durationMs: Number(t.duration || 0) * 1000,
    artworkUrl: String((t.album as Record<string, unknown>)?.cover_big || j.picture_big || j.cover_big || "") || null,
    source: "deezer",
    sourceId: String(t.id || ""),
    youtubeId: null,
    isrc: (t.isrc as string) || null,
  });
  const tracks = kind === "track"
    ? [mapTrack(j)]
    : (((j.tracks as { data?: Array<Record<string, unknown>> })?.data) || []).map(mapTrack);
  return {
    title: String(j.title || "Deezer Playlist"),
    description: "Imported from Deezer",
    coverUrl: String(j.picture_big || j.cover_big || "") || null,
    source: "deezer",
    sourceUrl: url,
    tracks,
  };
}

async function importYoutube(url: string) {
  const u = new URL(url);
  const listId = u.searchParams.get("list");
  const vid = u.searchParams.get("v") || (u.hostname.includes("youtu.be") ? u.pathname.slice(1) : null);
  if (listId) {
    const res = await fetch("https://music.youtube.com/youtubei/v1/browse?prettyPrint=false", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://music.youtube.com" },
      body: JSON.stringify({
        context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20241106.01.00", hl: "en", gl: "US" } },
        browseId: listId.startsWith("VL") ? listId : `VL${listId}`,
      }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    const tracks: OnlineTrack[] = [];
    const seen = new Set<string>();
    const walk = (n: unknown) => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) { for (const x of n) walk(x); return; }
      const o = n as Record<string, unknown>;
      const item = o.musicResponsiveListItemRenderer as Record<string, unknown> | undefined;
      if (item) {
        const id = (item.playlistItemData as { videoId?: string })?.videoId;
        if (id && !seen.has(id)) {
          const cols = (item.flexColumns as Array<Record<string, unknown>>) || [];
          const text = (i: number) => ((((cols[i]?.musicResponsiveListItemFlexColumnRenderer as Record<string, unknown>)?.text as Record<string, unknown>)?.runs as Array<{ text?: string }>) || []).map((r) => r.text || "").join("").trim();
          const title = text(0);
          const artist = text(1) || "Unknown Artist";
          if (title) {
            seen.add(id);
            tracks.push({
              title,
              artist,
              album: "",
              durationMs: 0,
              artworkUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
              source: "youtube",
              sourceId: id,
              youtubeId: id,
              isrc: null,
            });
          }
        }
      }
      for (const v of Object.values(o)) walk(v);
    };
    walk(data);
    return {
      title: "YouTube Playlist",
      description: "Imported from YouTube",
      coverUrl: tracks[0]?.artworkUrl || null,
      source: "youtube",
      sourceUrl: url,
      tracks,
    };
  }
  if (vid) {
    const oembed = await (await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`)).json() as {
      title?: string; author_name?: string; thumbnail_url?: string;
    };
    return {
      title: oembed.title || "YouTube Track",
      description: "",
      coverUrl: oembed.thumbnail_url || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
      source: "youtube",
      sourceUrl: url,
      tracks: [{
        title: oembed.title || "YouTube Track",
        artist: oembed.author_name || "YouTube",
        album: "",
        durationMs: 0,
        artworkUrl: oembed.thumbnail_url || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
        source: "youtube",
        sourceId: vid,
        youtubeId: vid,
        isrc: null,
      }],
    };
  }
  throw new Error("Unsupported YouTube URL");
}

export async function onRequest(ctx: PagesContext): Promise<Response> {
  if (ctx.request.method === "OPTIONS") return new Response(null, { headers: CORS });
  const target = (new URL(ctx.request.url).searchParams.get("url") || "").trim();
  if (!target) return new Response(JSON.stringify({ error: "Missing url" }), { status: 400, headers: CORS });
  try {
    let preview;
    if (target.includes("spotify.com")) preview = await importSpotify(target);
    else if (target.includes("deezer.com")) preview = await importDeezer(target);
    else if (target.includes("youtube.com") || target.includes("youtu.be")) preview = await importYoutube(target);
    else throw new Error("Paste a YouTube, Spotify, or Deezer link");
    return new Response(JSON.stringify(preview), { headers: CORS });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 400, headers: CORS });
  }
}
