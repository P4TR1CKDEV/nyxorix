// Cloudflare Pages Function: GET /api/audio?videoId=<11-char-id>&title=...&artist=...&durationMs=...
// Also supports GET /api/audio?coverUrl=<https://...> (allow-listed artwork proxy for ID3 cover art).
//
// Tier 1: YouTube Innertube (IOS_PRODUCER / ANDROID_VR / IOS_MUSIC) streamed via &range= chunks.
// Tier 2: SoundCloud full-track fallback (policy=ALLOW, aac_160k / mp3) returning CORS-enabled
//         CDN segment URLs whenever YouTube flags a Cloudflare datacenter egress IP with LOGIN_REQUIRED.

interface PagesContext {
  request: Request;
  waitUntil?: (promise: Promise<unknown>) => void;
}

const CORS_BASE: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range",
  "Access-Control-Expose-Headers": "Content-Length, Content-Type, X-Audio-Source",
};

const ALLOWED_COVER_HOSTS = new Set([
  "i.ytimg.com",
  "i9.ytimg.com",
  "img.youtube.com",
  "lh3.googleusercontent.com",
  "yt3.ggpht.com",
  "e-cdns-images.dzcdn.net",
  "cdn-images.dzcdn.net",
  "api.deezer.com",
  "i.scdn.co",
]);

const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

interface CandidateStream {
  url: string;
  mime: string;
  bitrate: number;
  contentLength?: number;
  userAgent: string;
  source: string;
}

function jsonResp(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_BASE,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function jsonErr(message: string, status = 503, trace?: string[]): Response {
  return jsonResp(trace ? { error: message, trace } : { error: message }, status);
}

async function drainBody(r: Response | null | undefined): Promise<void> {
  try {
    if (r?.body && !r.bodyUsed) await r.body.cancel();
  } catch { /* ignore */ }
}

function rankStream(mime: string, bitrate: number): number {
  const m = mime.toLowerCase();
  const mp4Bonus = m.includes("mp4") || m.includes("m4a") ? 120_000 : 0;
  const mp3Bonus = m.includes("mpeg") ? 160_000 : 0;
  return bitrate + mp4Bonus + mp3Bonus;
}

function pickBestCandidates(list: CandidateStream[]): CandidateStream[] {
  return [...list].sort((a, b) => rankStream(b.mime, b.bitrate) - rankStream(a.mime, a.bitrate));
}

async function fetchTimed(url: string, init: RequestInit = {}, ms = 5000): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

// ---------- Tier 1: YouTube Innertube ----------

async function resolveViaInnertube(videoId: string, trace: string[]): Promise<CandidateStream[]> {
  const clients: Array<{
    name: string;
    cid: string;
    ua: string;
    endpoint?: string;
    client: Record<string, unknown>;
  }> = [
    {
      name: "IOS_PRODUCER",
      cid: "92",
      ua: "com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
      client: {
        clientName: "IOS_PRODUCER",
        clientVersion: "0.147.945",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        userAgent: "com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
        osName: "iPhone",
        osVersion: "18.3.2.22D82",
        hl: "en",
        gl: "US",
      },
    },
    {
      name: "ANDROID_VR",
      cid: "28",
      ua: "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
      client: {
        clientName: "ANDROID_VR",
        clientVersion: "1.60.19",
        deviceMake: "Oculus",
        deviceModel: "Quest 3",
        androidSdkVersion: 32,
        osName: "Android",
        osVersion: "12L",
        hl: "en",
        gl: "US",
      },
    },
    {
      name: "IOS_MUSIC",
      cid: "26",
      endpoint: "https://music.youtube.com/youtubei/v1/player?prettyPrint=false",
      ua: "com.google.ios.youtubemusic/7.21 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
      client: {
        clientName: "IOS_MUSIC",
        clientVersion: "7.21",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        osName: "iPhone",
        osVersion: "18.3.2.22D82",
        hl: "en",
        gl: "US",
      },
    },
  ];

  const all: CandidateStream[] = [];
  for (const c of clients) {
    let res: Response | null = null;
    try {
      res = await fetchTimed(c.endpoint || "https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": c.ua,
          "X-YouTube-Client-Name": c.cid,
        },
        body: JSON.stringify({
          context: { client: c.client },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      }, 3500);
      if (!res.ok) {
        trace.push(`${c.name}:http_${res.status}`);
        await drainBody(res);
        continue;
      }
      const data = (await res.json()) as {
        playabilityStatus?: { status?: string };
        streamingData?: {
          adaptiveFormats?: Array<{
            url?: string;
            mimeType?: string;
            averageBitrate?: number;
            bitrate?: number;
            contentLength?: string | number;
          }>;
        };
      };
      const formats = data.streamingData?.adaptiveFormats || [];
      const found: CandidateStream[] = [];
      for (const f of formats) {
        if (!f.url || !f.mimeType || !f.mimeType.startsWith("audio/")) continue;
        const cl = Number(f.contentLength || 0);
        found.push({
          url: f.url,
          mime: f.mimeType.split(";")[0].trim(),
          bitrate: Number(f.averageBitrate || f.bitrate || 0),
          contentLength: cl > 0 ? cl : undefined,
          userAgent: c.ua,
          source: `innertube:${c.name}`,
        });
      }
      if (found.length) {
        trace.push(`${c.name}:ok(${found.length})`);
        all.push(...pickBestCandidates(found).slice(0, 1));
      } else {
        trace.push(`${c.name}:no_url(${data.playabilityStatus?.status || "?"})`);
      }
    } catch (err) {
      await drainBody(res);
      trace.push(`${c.name}:err(${String(err).slice(0, 32)})`);
    }
  }
  return all;
}

// ---------- Tier 2: SoundCloud Full-Track Fallback (CORS-enabled CDN segments) ----------

let cachedScClientId = "";
let cachedScAt = 0;

async function getSoundCloudClientId(trace: string[]): Promise<string> {
  if (cachedScClientId && Date.now() - cachedScAt < 1000 * 60 * 60 * 4) {
    return cachedScClientId;
  }
  let r: Response | null = null;
  try {
    r = await fetchTimed("https://soundcloud.com/", { headers: { "User-Agent": BROWSER_UA } }, 4500);
    if (!r.ok) {
      await drainBody(r);
      trace.push(`sc_home:http_${r.status}`);
      return "";
    }
    const html = await r.text();
    const scripts = [...html.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
    for (const s of scripts.slice(-5).reverse()) {
      let sr: Response | null = null;
      try {
        sr = await fetchTimed(s, { headers: { "User-Agent": BROWSER_UA } }, 4000);
        if (!sr.ok) { await drainBody(sr); continue; }
        const js = await sr.text();
        const m = js.match(/client_id:"([a-zA-Z0-9]{20,40})"/);
        if (m?.[1]) {
          cachedScClientId = m[1];
          cachedScAt = Date.now();
          return cachedScClientId;
        }
      } catch {
        await drainBody(sr);
      }
    }
    trace.push("sc_cid:not_found");
  } catch {
    await drainBody(r);
    trace.push("sc_home:err");
  }
  return "";
}

async function fetchYoutubeOembedMeta(videoId: string): Promise<{ title: string; artist: string }> {
  let r: Response | null = null;
  try {
    r = await fetchTimed(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`,
      { headers: { "User-Agent": BROWSER_UA } },
      3500
    );
    if (!r.ok) { await drainBody(r); return { title: "", artist: "" }; }
    const j = (await r.json()) as { title?: string; author_name?: string };
    const cleanTitle = (j.title || "")
      .replace(/\s*[\(\[](?:official\s*(?:music\s*)?video|official\s*audio|lyric\s*video|lyrics|hd|4k|mv)[\)\]]/gi, "")
      .trim();
    const cleanArtist = (j.author_name || "").replace(/\s*-\s*Topic$/i, "").replace(/VEVO$/i, "").trim();
    return { title: cleanTitle, artist: cleanArtist };
  } catch {
    await drainBody(r);
    return { title: "", artist: "" };
  }
}

interface SoundCloudSegmentPlan {
  mode: "segments";
  contentType: string;
  urls: string[];
  source: string;
  matchedTitle: string;
}

const BAD_VARIANT_WORDS = [
  "slowed", "reverb", "nightcore", "sped up", "speed up", "8d", "karaoke",
  "instrumental", "instru", "type beat", "cover", "remix", "loop", "1 hour",
  "edit", "frenchcore", "hardstyle", "mashup", "bootleg", "flip", "bass boosted",
  "pitched", "acapella", "live", "tribute", "piano version", "lofi", "lo-fi",
  "freestyle", "grind", "drill", "techno", "house mix", "dj ",
];

async function resolveViaSoundCloud(
  videoId: string,
  title: string,
  artist: string,
  durationMs: number,
  trace: string[]
): Promise<SoundCloudSegmentPlan | null> {
  let qTitle = title.trim();
  let qArtist = artist.trim();
  if (!qTitle) {
    const o = await fetchYoutubeOembedMeta(videoId);
    qTitle = o.title;
    qArtist = qArtist || o.artist;
  }
  const query = `${qArtist} ${qTitle}`.trim();
  if (!query) {
    trace.push("sc:no_query");
    return null;
  }

  const cid = await getSoundCloudClientId(trace);
  if (!cid) return null;

  type ScTranscoding = { url: string; preset?: string; format?: { protocol?: string; mime_type?: string } };
  type ScTrack = {
    title?: string;
    duration?: number;
    policy?: string;
    track_authorization?: string;
    user?: { username?: string };
    media?: { transcodings?: ScTranscoding[] };
  };

  let sr: Response | null = null;
  let items: ScTrack[] = [];
  try {
    sr = await fetchTimed(
      `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&client_id=${cid}&limit=20`,
      { headers: { "User-Agent": BROWSER_UA } },
      4500
    );
    if (!sr.ok) {
      trace.push(`sc_search:http_${sr.status}`);
      await drainBody(sr);
      if (sr.status === 401 || sr.status === 403) { cachedScClientId = ""; }
      return null;
    }
    const sj = (await sr.json()) as { collection?: ScTrack[] };
    items = sj.collection || [];
  } catch {
    await drainBody(sr);
    trace.push("sc_search:err");
    return null;
  }

  const ql = query.toLowerCase();
  const titleTokens = qTitle.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  const artistTokens = qArtist.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);

  const allowTracks = items.filter(
    (t) => t.policy === "ALLOW" && (t.duration || 0) >= 30_000 && (t.media?.transcodings?.length || 0) > 0
  );
  const scored = allowTracks
    .map((t) => {
      const hay = `${t.title || ""} ${t.user?.username || ""}`.toLowerCase();
      let score = 100;
      let badHits = 0;
      for (const bw of BAD_VARIANT_WORDS) {
        if (hay.includes(bw) && !ql.includes(bw)) {
          badHits++;
          score -= 70;
        }
      }
      if (titleTokens.length) {
        const hits = titleTokens.filter((tok) => hay.includes(tok)).length;
        score += (hits / titleTokens.length) * 45;
      }
      if (artistTokens.length) {
        const hits = artistTokens.filter((tok) => hay.includes(tok)).length;
        score += (hits / artistTokens.length) * 35;
      }
      if (durationMs > 30_000 && t.duration) {
        const ratio = t.duration / durationMs;
        const diffSec = Math.abs(t.duration - durationMs) / 1000;
        score -= Math.min(90, diffSec * 1.1);
        if (ratio > 1.55 || ratio < 0.55) score -= 80;
      } else if ((t.duration || 0) > 420_000) {
        score -= 50;
      }
      return { t, score, badHits };
    })
    .sort((a, b) => b.score - a.score);

  if (!scored.length) {
    trace.push("sc:no_allow_tracks");
    return null;
  }

  // Try top 6 scored matches until one yields valid audio segments
  for (const { t } of scored.slice(0, 6)) {
    const trans = t.media?.transcodings || [];
    const pick =
      trans.find((x) => x.format?.protocol === "progressive" && x.format?.mime_type === "audio/mpeg") ||
      trans.find((x) => x.preset === "aac_160k" && x.format?.protocol === "hls") ||
      trans.find((x) => x.format?.protocol === "hls" && x.format?.mime_type === "audio/mpeg") ||
      trans.find((x) => x.preset === "aac_96k" && x.format?.protocol === "hls") ||
      trans.find((x) => x.format?.protocol === "hls" && (x.format?.mime_type || "").startsWith("audio/") && !(x.format?.mime_type || "").includes("mpegurl"));
    if (!pick?.url) continue;

    let trRes: Response | null = null;
    try {
      const sep = pick.url.includes("?") ? "&" : "?";
      trRes = await fetchTimed(
        `${pick.url}${sep}client_id=${cid}&track_authorization=${encodeURIComponent(t.track_authorization || "")}`,
        { headers: { "User-Agent": BROWSER_UA } },
        4000
      );
      if (!trRes.ok) {
        await drainBody(trRes);
        continue;
      }
      const trJson = (await trRes.json()) as { url?: string };
      if (!trJson.url) continue;

      // Progressive MP3: single direct CORS-enabled URL
      if (pick.format?.protocol === "progressive") {
        trace.push(`sc:prog(${pick.preset || "mp3"})`);
        return {
          mode: "segments",
          contentType: "audio/mpeg",
          urls: [trJson.url],
          source: `soundcloud:${pick.preset || "mp3"}`,
          matchedTitle: t.title || query,
        };
      }

      // HLS playlist (aac_160k fMP4 or raw MP3 segments)
      const plRes = await fetchTimed(trJson.url, { headers: { "User-Agent": BROWSER_UA } }, 4500);
      if (!plRes.ok) {
        await drainBody(plRes);
        continue;
      }
      const m3u8 = await plRes.text();
      const mapMatch = m3u8.match(/#EXT-X-MAP:URI="([^"]+)"/);
      const segs = m3u8
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#") && l.startsWith("https://"));
      if (!segs.length) continue;

      const urls = mapMatch?.[1] ? [mapMatch[1], ...segs] : segs;
      const isMp4 = Boolean(mapMatch?.[1]) || (pick.format?.mime_type || "").includes("mp4");
      trace.push(`sc:hls(${pick.preset || "audio"},${urls.length}segs)`);
      return {
        mode: "segments",
        contentType: isMp4 ? "audio/mp4" : "audio/mpeg",
        urls,
        source: `soundcloud:${pick.preset || "hls"}`,
        matchedTitle: t.title || query,
      };
    } catch {
      await drainBody(trRes);
    }
  }

  trace.push("sc:transcode_failed");
  return null;
}

// ---------- Cover Art Proxy ----------

async function handleCoverProxy(rawUrl: string): Promise<Response> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return jsonErr("Invalid cover URL", 400);
  }
  if (parsed.protocol !== "https:" || !ALLOWED_COVER_HOSTS.has(parsed.hostname)) {
    return jsonErr("Cover host not allowed", 403);
  }
  let r: Response | null = null;
  try {
    r = await fetchTimed(parsed.toString(), { headers: { "User-Agent": "Mozilla/5.0" } }, 5000);
    if (!r.ok || !r.body) {
      await drainBody(r);
      return jsonErr("Failed to fetch cover art", 503);
    }
    const ct = r.headers.get("content-type") || "image/jpeg";
    return new Response(r.body, {
      status: 200,
      headers: { ...CORS_BASE, "Content-Type": ct, "Cache-Control": "public, max-age=86400" },
    });
  } catch {
    await drainBody(r);
    return jsonErr("Cover fetch failed", 503);
  }
}

// ---------- Main Handler ----------

export async function onRequest(ctx: PagesContext): Promise<Response> {
  try {
    if (ctx.request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_BASE });

    const u = new URL(ctx.request.url);
    const coverUrl = (u.searchParams.get("coverUrl") || "").trim();
    if (coverUrl) return handleCoverProxy(coverUrl);

    const videoId = (u.searchParams.get("videoId") || "").trim();
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      return jsonErr("Missing or invalid videoId", 400);
    }
    const title = (u.searchParams.get("title") || "").trim();
    const artist = (u.searchParams.get("artist") || "").trim();
    const durationMs = Number(u.searchParams.get("durationMs") || 0) || 0;
    const ytOnly = u.searchParams.get("ytOnly") === "1";
    const diag = u.searchParams.get("diag") === "1";
    const trace: string[] = [];

    // Tier 1: Direct YouTube Innertube stream (fastest & exact audio when POP IP isn't bot-checked)
    const primary = await resolveViaInnertube(videoId, trace);
    const CHUNK_BYTES = 950 * 1024;
    const MAX_CHUNKS = 36;

    for (const c of primary.slice(0, 3)) {
      let firstRes: Response | null = null;
      try {
        const firstEnd = c.contentLength ? Math.min(CHUNK_BYTES - 1, c.contentLength - 1) : CHUNK_BYTES - 1;
        const sep = c.url.includes("?") ? "&" : "?";
        const useQueryRange = c.url.includes("googlevideo.com");
        const fetchUrl = useQueryRange ? `${c.url}${sep}range=0-${firstEnd}` : c.url;
        const reqHeaders: Record<string, string> = { "User-Agent": c.userAgent };
        if (!useQueryRange) reqHeaders.Range = `bytes=0-${firstEnd}`;

        firstRes = await fetchTimed(fetchUrl, { headers: reqHeaders }, 8000);
        const ct = firstRes.headers.get("content-type") || c.mime || "audio/mp4";
        if (!firstRes.ok || !firstRes.body || ct.includes("text/html")) {
          trace.push(`stream(${c.source}):http_${firstRes.status}`);
          await drainBody(firstRes);
          continue;
        }

        if (diag) {
          const info = {
            ok: true,
            mode: "stream",
            source: c.source,
            status: firstRes.status,
            contentType: ct,
            metaLength: c.contentLength ?? null,
            trace,
          };
          await drainBody(firstRes);
          return jsonResp(info, 200);
        }

        let totalSize = c.contentLength || 0;
        const cr = firstRes.headers.get("content-range") || "";
        const crMatch = /\/(\d+)$/.exec(cr);
        if (crMatch) totalSize = Number(crMatch[1]);
        const isPartial = useQueryRange ? totalSize > firstEnd + 1 : firstRes.status === 206 && totalSize > firstEnd + 1;

        const headers: Record<string, string> = {
          ...CORS_BASE,
          "Content-Type": ct,
          "Cache-Control": "private, max-age=300",
          "X-Audio-Source": c.source,
        };
        if (totalSize > 0) headers["Content-Length"] = String(totalSize);
        else {
          const cl = firstRes.headers.get("content-length");
          if (cl) headers["Content-Length"] = cl;
        }

        if (!isPartial) {
          return new Response(firstRes.body, { status: 200, headers });
        }

        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
        const firstBody = firstRes.body;
        const pump = (async () => {
          const writer = writable.getWriter();
          try {
            const copyBody = async (body: ReadableStream<Uint8Array>): Promise<number> => {
              const reader = body.getReader();
              let n = 0;
              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (value && value.length) {
                    n += value.length;
                    await writer.write(value);
                  }
                }
              } finally {
                reader.releaseLock();
              }
              return n;
            };

            let offset = await copyBody(firstBody);
            let chunks = 1;
            while (offset < totalSize && chunks < MAX_CHUNKS) {
              const end = Math.min(offset + CHUNK_BYTES - 1, totalSize - 1);
              const nextUrl = useQueryRange ? `${c.url}${sep}range=${offset}-${end}` : c.url;
              const nextHeaders: Record<string, string> = { "User-Agent": c.userAgent };
              if (!useQueryRange) nextHeaders.Range = `bytes=${offset}-${end}`;
              const nextRes = await fetchTimed(nextUrl, { headers: nextHeaders }, 12_000);
              if (!nextRes.ok || !nextRes.body) {
                await drainBody(nextRes);
                break;
              }
              const got = await copyBody(nextRes.body);
              if (got === 0) break;
              offset += got;
              chunks++;
            }
            await writer.close();
          } catch (err) {
            await writer.abort(err).catch(() => {});
          }
        })();

        ctx.waitUntil?.(pump);
        return new Response(readable, { status: 200, headers });
      } catch (err) {
        await drainBody(firstRes);
        trace.push(`stream(${c.source}):err(${String(err).slice(0, 32)})`);
      }
    }

    // Tier 2: SoundCloud CORS-enabled CDN segments fallback (100% immune to YouTube datacenter IP blocks!)
    if (!ytOnly) {
      const scPlan = await resolveViaSoundCloud(videoId, title, artist, durationMs, trace);
      if (scPlan) {
        if (diag) {
          return jsonResp({
            ok: true,
            mode: scPlan.mode,
            source: scPlan.source,
            contentType: scPlan.contentType,
            segmentCount: scPlan.urls.length,
            matchedTitle: scPlan.matchedTitle,
            trace,
          }, 200);
        }
        return jsonResp(scPlan, 200, { "X-Audio-Source": scPlan.source });
      }
    }

    if (diag) return jsonResp({ ok: false, trace }, 200);
    return jsonErr("Could not resolve downloadable audio stream for this track right now.", 503, trace);
  } catch (err) {
    return jsonErr(`Audio proxy error: ${String(err)}`, 500);
  }
}
