// Cloudflare Pages Function: GET /api/audio?videoId=<11-char-id>  OR  ?coverUrl=<https://...>
// Resolves and streams direct audio bytes with CORS headers so the Nyxorix Web Player can
// convert tracks to tagged .mp3 files and bundle playlists into .zip archives client-side.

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

interface CandidateStream {
  url: string;
  mime: string;
  bitrate: number;
  contentLength?: number;
  userAgent: string;
  source: string;
}

function jsonResp(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_BASE, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function jsonErr(message: string, status = 500, trace?: string[]): Response {
  return jsonResp(trace ? { error: message, trace } : { error: message }, status);
}

async function drainBody(r: Response | null | undefined): Promise<void> {
  try {
    if (r?.body && !r.bodyUsed) await r.body.cancel();
  } catch { /* ignore */ }
}

function rankStream(mime: string, bitrate: number): number {
  const m = mime.toLowerCase();
  // Prefer audio/mp4 (AAC/m4a) for universal decodeAudioData support across Chrome, Edge, Firefox & Safari
  const mp4Bonus = m.includes("mp4") || m.includes("m4a") ? 120_000 : 0;
  const mp3Bonus = m.includes("mpeg") ? 160_000 : 0;
  return bitrate + mp4Bonus + mp3Bonus;
}

function pickBestCandidates(list: CandidateStream[]): CandidateStream[] {
  return [...list].sort((a, b) => rankStream(b.mime, b.bitrate) - rankStream(a.mime, a.bitrate));
}

async function fetchTimed(url: string, init: RequestInit = {}, ms = 5500): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

async function resolveViaInnertube(videoId: string, trace: string[]): Promise<CandidateStream[]> {
  // Ordered by highest edge reliability & speed (IOS_PRODUCER avoids n-param throttling & most bot checks)
  const clients: Array<{
    name: string;
    cid: string;
    ua: string;
    endpoint?: string;
    client: Record<string, unknown>;
    thirdParty?: Record<string, unknown>;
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
      const payload: Record<string, unknown> = {
        context: c.thirdParty ? { client: c.client, thirdParty: c.thirdParty } : { client: c.client },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      };
      res = await fetchTimed(c.endpoint || "https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": c.ua,
          "X-YouTube-Client-Name": c.cid,
        },
        body: JSON.stringify(payload),
      }, 4500);
      if (!res.ok) {
        trace.push(`${c.name}:http_${res.status}`);
        await drainBody(res);
        continue;
      }
      const data = (await res.json()) as {
        playabilityStatus?: { status?: string; reason?: string };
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
        all.push(...pickBestCandidates(found).slice(0, 2));
        // Stop immediately on first working Innertube client to save subrequests & latency
        return all;
      }
      trace.push(`${c.name}:no_url(${data.playabilityStatus?.status || "?"})`);
    } catch (err) {
      await drainBody(res);
      trace.push(`${c.name}:err(${String(err).slice(0, 40)})`);
    }
  }
  return all;
}

async function resolveViaFallbacks(videoId: string, trace: string[]): Promise<CandidateStream[]> {
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
  // Only query verified healthy Invidious host with tight timeout so flagged egress IPs fail fast (<1s)
  const invHosts = ["https://yt.chocolatemoo53.com"];
  for (const host of invHosts) {
    let r: Response | null = null;
    try {
      r = await fetchTimed(`${host}/api/v1/videos/${encodeURIComponent(videoId)}?fields=adaptiveFormats`, {
        headers: { Accept: "application/json", "User-Agent": ua },
      }, 2800);
      if (!r.ok) {
        trace.push(`inv(${new URL(host).hostname}):http_${r.status}`);
        await drainBody(r);
        continue;
      }
      const j = (await r.json()) as {
        adaptiveFormats?: Array<{ url?: string; type?: string; bitrate?: string | number; clen?: string | number }>;
      };
      const out: CandidateStream[] = [];
      for (const f of j.adaptiveFormats || []) {
        if (!f.url || !f.type || !f.type.startsWith("audio/")) continue;
        const cl = Number(f.clen || 0);
        out.push({
          url: f.url,
          mime: f.type.split(";")[0].trim(),
          bitrate: Number(f.bitrate || 0),
          contentLength: cl > 0 ? cl : undefined,
          userAgent: ua,
          source: `invidious:${new URL(host).hostname}`,
        });
      }
      if (out.length) {
        trace.push(`inv(${new URL(host).hostname}):ok(${out.length})`);
        return pickBestCandidates(out).slice(0, 2);
      }
      trace.push(`inv(${new URL(host).hostname}):empty`);
    } catch {
      await drainBody(r);
      trace.push(`inv(${new URL(host).hostname}):err`);
    }
  }
  return [];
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
  let r: Response | null = null;
  try {
    r = await fetchTimed(parsed.toString(), { headers: { "User-Agent": "Mozilla/5.0" } }, 5000);
    if (!r.ok || !r.body) {
      await drainBody(r);
      return jsonErr("Failed to fetch cover art", 502);
    }
    const ct = r.headers.get("content-type") || "image/jpeg";
    return new Response(r.body, {
      status: 200,
      headers: { ...CORS_BASE, "Content-Type": ct, "Cache-Control": "public, max-age=86400" },
    });
  } catch {
    await drainBody(r);
    return jsonErr("Cover fetch failed", 502);
  }
}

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
    const diag = u.searchParams.get("diag") === "1";
    const trace: string[] = [];

    const primary = await resolveViaInnertube(videoId, trace);
    let candidates = [...primary];
    if (!candidates.length) {
      candidates = await resolveViaFallbacks(videoId, trace);
    }

    const CHUNK_BYTES = 950 * 1024;
    const MAX_CHUNKS = 36;

    const tryStream = async (list: CandidateStream[]): Promise<Response | null> => {
      for (const c of list.slice(0, 2)) {
        let firstRes: Response | null = null;
        try {
          // Always use Range chunking (~950 KB) to avoid YouTube CDN single-request throttling on all clients
          const firstEnd = c.contentLength ? Math.min(CHUNK_BYTES - 1, c.contentLength - 1) : CHUNK_BYTES - 1;
          const reqHeaders: Record<string, string> = {
            "User-Agent": c.userAgent,
            Range: `bytes=0-${firstEnd}`,
          };

          firstRes = await fetchTimed(c.url, { headers: reqHeaders }, 10_000);
          const ct = firstRes.headers.get("content-type") || c.mime || "audio/mp4";
          if (!firstRes.ok || !firstRes.body || ct.includes("text/html")) {
            trace.push(`stream(${c.source}):http_${firstRes.status}`);
            await drainBody(firstRes);
            continue;
          }

          if (diag) {
            const info = {
              source: c.source,
              status: firstRes.status,
              contentType: ct,
              contentLength: firstRes.headers.get("content-length"),
              contentRange: firstRes.headers.get("content-range"),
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

          // Full response: pipe upstream body straight to client with zero JS stream overhead
          if (!isPartial) {
            return new Response(firstRes.body, { status: 200, headers });
          }

          // Partial 206 response: pump chunks through native TransformStream (Cloudflare Workers-safe)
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
                const nextRes = await fetchTimed(c.url, {
                  headers: { "User-Agent": c.userAgent, Range: `bytes=${offset}-${end}` },
                }, 12_000);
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
          trace.push(`stream(${c.source}):err(${String(err).slice(0, 40)})`);
        }
      }
      return null;
    };

    let streamed = await tryStream(candidates);
    if (!streamed && primary.length > 0) {
      const fallback = await resolveViaFallbacks(videoId, trace);
      streamed = await tryStream(fallback);
    }

    if (!streamed) {
      if (diag) return jsonResp({ ok: false, trace }, 200);
      return jsonErr("Could not resolve downloadable audio stream for this track right now.", 503, trace);
    }
    return streamed;
  } catch (err) {
    return jsonErr(`Audio proxy error: ${String(err)}`, 500);
  }
}
