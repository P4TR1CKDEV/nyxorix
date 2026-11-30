// Cloudflare Pages Function: GET /api/audio?videoId=<11-char-id>  OR  ?coverUrl=<https://...>
// Resolves and streams direct audio bytes with CORS headers so the Nyxorix Web Player can
// convert tracks to tagged .mp3 files and bundle playlists into .zip archives client-side.

interface PagesContext {
  request: Request;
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

interface CandidateStream {
  url: string;
  mime: string;
  bitrate: number;
  contentLength?: number;
  userAgent: string;
  source: string;
}

function jsonErr(message: string, status = 502): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...CORS_BASE, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function rankStream(mime: string, bitrate: number): number {
  const m = mime.toLowerCase();
  // Prefer audio/mp4 (AAC/m4a) for universal decodeAudioData support across Chrome, Edge, Firefox & Safari
  const mp4Bonus = m.includes("mp4") || m.includes("m4a") ? 120_000 : 0;
  const mp3Bonus = m.includes("mpeg") ? 160_000 : 0;
  return bitrate + mp4Bonus + mp3Bonus;
}

function pickBestCandidate(list: CandidateStream[]): CandidateStream[] {
  return [...list].sort((a, b) => rankStream(b.mime, b.bitrate) - rankStream(a.mime, a.bitrate));
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 7000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveViaInnertube(videoId: string): Promise<CandidateStream[]> {
  const clients: Array<{ name: string; cid: string; ua: string; client: Record<string, unknown>; thirdParty?: Record<string, unknown> }> = [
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
      name: "IOS",
      cid: "5",
      ua: "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
      client: {
        clientName: "IOS",
        clientVersion: "21.26.4",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        osName: "iPhone",
        osVersion: "18.3.2.22D82",
        hl: "en",
        gl: "US",
      },
    },
    {
      name: "TVHTML5_EMBED",
      cid: "85",
      ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
      client: {
        clientName: "TVHTML5_SIMPLY_EMBEDDED_PLAYER",
        clientVersion: "2.0",
        hl: "en",
        gl: "US",
      },
      thirdParty: { embedUrl: "https://www.youtube.com/" },
    },
  ];

  for (const c of clients) {
    try {
      const payload: Record<string, unknown> = {
        context: c.thirdParty ? { client: c.client, thirdParty: c.thirdParty } : { client: c.client },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      };
      const res = await fetchWithTimeout("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": c.ua,
          "X-YouTube-Client-Name": c.cid,
        },
        body: JSON.stringify(payload),
      }, 6500);
      if (!res.ok) continue;
      const data = (await res.json()) as {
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
      if (found.length) return pickBestCandidate(found);
    } catch {
      // try next client
    }
  }
  return [];
}

async function resolveViaPipedOrInvidious(videoId: string): Promise<CandidateStream[]> {
  const pipedHosts = [
    "https://api.piped.private.coffee",
    "https://pipedapi.kavin.rocks",
    "https://pipedapi.adminforge.de",
    "https://pipedapi.leptons.xyz",
  ];
  const invidiousHosts = [
    "https://inv.nadeko.net",
    "https://yewtu.be",
    "https://invidious.nerdvpn.de",
    "https://inv.perditum.com",
  ];
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

  // Race Piped hosts first (Piped proxies audio through its own edge, avoiding Google IP locks)
  const pipedTasks = pipedHosts.map(async (host): Promise<CandidateStream[]> => {
    const r = await fetchWithTimeout(`${host}/streams/${encodeURIComponent(videoId)}`, {
      headers: { Accept: "application/json", "User-Agent": ua },
    }, 5500);
    if (!r.ok) throw new Error(`${host} ${r.status}`);
    const j = (await r.json()) as {
      audioStreams?: Array<{ url?: string; mimeType?: string; bitrate?: number }>;
    };
    const out: CandidateStream[] = [];
    for (const s of j.audioStreams || []) {
      if (!s.url || !s.mimeType) continue;
      out.push({
        url: s.url,
        mime: s.mimeType.split(";")[0].trim(),
        bitrate: Number(s.bitrate || 0),
        userAgent: ua,
        source: `piped:${new URL(host).hostname}`,
      });
    }
    if (!out.length) throw new Error("no audioStreams");
    return pickBestCandidate(out);
  });

  try {
    return await Promise.any(pipedTasks);
  } catch {
    // fall through to Invidious
  }

  const invTasks = invidiousHosts.map(async (host): Promise<CandidateStream[]> => {
    const r = await fetchWithTimeout(`${host}/api/v1/videos/${encodeURIComponent(videoId)}?fields=adaptiveFormats`, {
      headers: { Accept: "application/json", "User-Agent": ua },
    }, 5500);
    if (!r.ok) throw new Error(`${host} ${r.status}`);
    const j = (await r.json()) as {
      adaptiveFormats?: Array<{ url?: string; type?: string; bitrate?: string | number }>;
    };
    const out: CandidateStream[] = [];
    for (const f of j.adaptiveFormats || []) {
      if (!f.url || !f.type || !f.type.startsWith("audio/")) continue;
      out.push({
        url: f.url,
        mime: f.type.split(";")[0].trim(),
        bitrate: Number(f.bitrate || 0),
        userAgent: ua,
        source: `invidious:${new URL(host).hostname}`,
      });
    }
    if (!out.length) throw new Error("no adaptiveFormats");
    return pickBestCandidate(out);
  });

  try {
    return await Promise.any(invTasks);
  } catch {
    return [];
  }
}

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
  try {
    const r = await fetchWithTimeout(parsed.toString(), {
      headers: { "User-Agent": "Mozilla/5.0" },
    }, 6000);
    if (!r.ok || !r.body) return jsonErr("Failed to fetch cover art", 502);
    const ct = r.headers.get("content-type") || "image/jpeg";
    return new Response(r.body, {
      status: 200,
      headers: {
        ...CORS_BASE,
        "Content-Type": ct,
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch {
    return jsonErr("Cover fetch failed", 502);
  }
}

export async function onRequest(ctx: PagesContext): Promise<Response> {
  if (ctx.request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_BASE });

  const u = new URL(ctx.request.url);
  const coverUrl = (u.searchParams.get("coverUrl") || "").trim();
  if (coverUrl) return handleCoverProxy(coverUrl);

  const videoId = (u.searchParams.get("videoId") || "").trim();
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return jsonErr("Missing or invalid videoId", 400);
  }

  // Try Innertube first, then Piped / Invidious fallback
  const candidates: CandidateStream[] = [];
  const primary = await resolveViaInnertube(videoId);
  candidates.push(...primary);
  if (!candidates.length) {
    const fallback = await resolveViaPipedOrInvidious(videoId);
    candidates.push(...fallback);
  }

  // Fetch using chunked Range requests (~900 KB) to avoid YouTube CDN single-request throttling
  const CHUNK_BYTES = 900 * 1024;
  const MAX_CHUNKS = 42;

  const tryStream = async (list: CandidateStream[]): Promise<Response | null> => {
    for (const c of list.slice(0, 3)) {
      try {
        const firstEnd = c.contentLength ? Math.min(CHUNK_BYTES - 1, c.contentLength - 1) : CHUNK_BYTES - 1;
        const firstRes = await fetchWithTimeout(c.url, {
          headers: { "User-Agent": c.userAgent, Range: `bytes=0-${firstEnd}` },
        }, 12_000);
        if (!firstRes.ok || !firstRes.body) continue;
        const ct = firstRes.headers.get("content-type") || c.mime || "audio/mp4";
        if (ct.includes("text/html")) continue;

        // Parse total size from Content-Range ("bytes 0-921599/3449447") or known metadata
        let totalSize = c.contentLength || 0;
        const cr = firstRes.headers.get("content-range") || "";
        const crMatch = /\/(\d+)$/.exec(cr);
        if (crMatch) totalSize = Number(crMatch[1]);
        const isPartial = firstRes.status === 206 && totalSize > firstEnd + 1;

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

        // If upstream returned the entire file in one response (200 or small file), pipe directly
        if (!isPartial) {
          return new Response(firstRes.body, { status: 200, headers });
        }

        // Otherwise stream chunk 0 and fetch remaining chunks sequentially at full CDN speed
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            try {
              const pipeBody = async (body: ReadableStream<Uint8Array>) => {
                const reader = body.getReader();
                let bytes = 0;
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (value && value.length) {
                    bytes += value.length;
                    controller.enqueue(value);
                  }
                }
                return bytes;
              };

              let offset = await pipeBody(firstRes.body!);
              let chunks = 1;
              while (offset < totalSize && chunks < MAX_CHUNKS) {
                const end = Math.min(offset + CHUNK_BYTES - 1, totalSize - 1);
                const nextRes = await fetchWithTimeout(c.url, {
                  headers: { "User-Agent": c.userAgent, Range: `bytes=${offset}-${end}` },
                }, 15_000);
                if (!nextRes.ok || !nextRes.body) {
                  throw new Error(`Chunk failed (${nextRes.status})`);
                }
                const got = await pipeBody(nextRes.body);
                if (got === 0) break;
                offset += got;
                chunks++;
              }
              controller.close();
            } catch (err) {
              controller.error(err);
            }
          },
        });

        return new Response(stream, { status: 200, headers });
      } catch {
        // try next stream candidate
      }
    }
    return null;
  };

  let streamed = await tryStream(candidates);
  if (!streamed && primary.length > 0) {
    // Primary Innertube URL might have returned 403 from edge IP; fall back to Piped/Invidious
    const fallback = await resolveViaPipedOrInvidious(videoId);
    streamed = await tryStream(fallback);
  }

  if (!streamed) {
    return jsonErr("Could not resolve downloadable audio stream for this track right now.", 502);
  }
  return streamed;
}
