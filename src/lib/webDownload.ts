/**
 * Client-side MP3 conversion (WASM LAME), ID3v2.3 tagging (with cover art),
 * and Playlist-to-ZIP (.mp3) packaging for the Nyxorix Web Player.
 */
import type { Track } from "../types/music";
import { apiBaseUrl, FALLBACK_PORTAL } from "./runtime";

export type ConvertPhase = "resolving" | "downloading" | "converting" | "zipping";

export interface TrackMp3Progress {
  phase: ConvertPhase;
  /** 0..1 progress for the current track */
  progress: number;
}

export function sanitizeFilename(name: string, fallback = "track"): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 115);
  return cleaned || fallback;
}

export function trackMp3Filename(track: Track, indexPrefix?: string): string {
  const artist = (track.artist || "").trim();
  const title = (track.title || "Unknown Title").trim();
  const base = artist && artist.toLowerCase() !== "unknown artist"
    ? `${artist} - ${title}`
    : title;
  const full = indexPrefix ? `${indexPrefix} - ${base}` : base;
  return `${sanitizeFilename(full, "track")}.mp3`;
}

// ---------- ID3v2.3 Tag Builder (TIT2, TPE1, TALB, TRCK, APIC) ----------

function encodeUtf16LeWithBom(text: string): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2);
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[2 + i * 2] = code & 0xff;
    out[2 + i * 2 + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function buildId3Frame(id: string, body: Uint8Array): Uint8Array {
  const frame = new Uint8Array(10 + body.length);
  for (let i = 0; i < 4; i++) frame[i] = id.charCodeAt(i);
  const len = body.length;
  frame[4] = (len >>> 24) & 0xff;
  frame[5] = (len >>> 16) & 0xff;
  frame[6] = (len >>> 8) & 0xff;
  frame[7] = len & 0xff;
  frame[8] = 0;
  frame[9] = 0;
  frame.set(body, 10);
  return frame;
}

function buildTextFrame(id: string, value: string): Uint8Array | null {
  const v = value.trim();
  if (!v) return null;
  const utf16 = encodeUtf16LeWithBom(v);
  const body = new Uint8Array(1 + utf16.length);
  body[0] = 0x01; // UTF-16 with BOM
  body.set(utf16, 1);
  return buildId3Frame(id, body);
}

function buildApicFrame(mime: string, imgBytes: Uint8Array): Uint8Array {
  const cleanMime = mime.toLowerCase().includes("png") ? "image/png" : "image/jpeg";
  const mimeBytes = new TextEncoder().encode(cleanMime);
  // [encoding=0x00] [mime\0] [picType=0x03 Front Cover] [desc\0] [imageData]
  const body = new Uint8Array(1 + mimeBytes.length + 1 + 1 + 1 + imgBytes.length);
  let p = 0;
  body[p++] = 0x00;
  body.set(mimeBytes, p);
  p += mimeBytes.length;
  body[p++] = 0x00;
  body[p++] = 0x03;
  body[p++] = 0x00;
  body.set(imgBytes, p);
  return buildId3Frame("APIC", body);
}

function stripExistingId3v2(mp3: Uint8Array): Uint8Array {
  if (mp3.length > 10 && mp3[0] === 0x49 && mp3[1] === 0x44 && mp3[2] === 0x33) {
    const size = ((mp3[6] & 0x7f) << 21) | ((mp3[7] & 0x7f) << 14) | ((mp3[8] & 0x7f) << 7) | (mp3[9] & 0x7f);
    const offset = 10 + size;
    if (offset < mp3.length) return mp3.subarray(offset);
  }
  return mp3;
}

function wrapWithId3v23(
  mp3Data: Uint8Array,
  meta: { title: string; artist: string; album?: string; trackNumber?: number; cover?: { mime: string; bytes: Uint8Array } | null }
): Uint8Array {
  const frames: Uint8Array[] = [];
  const fTitle = buildTextFrame("TIT2", meta.title);
  const fArtist = buildTextFrame("TPE1", meta.artist);
  const fAlbum = meta.album ? buildTextFrame("TALB", meta.album) : null;
  const fTrack = meta.trackNumber ? buildTextFrame("TRCK", String(meta.trackNumber)) : null;
  if (fTitle) frames.push(fTitle);
  if (fArtist) frames.push(fArtist);
  if (fAlbum) frames.push(fAlbum);
  if (fTrack) frames.push(fTrack);
  if (meta.cover && meta.cover.bytes.length > 0 && meta.cover.bytes.length <= 2_500_000) {
    frames.push(buildApicFrame(meta.cover.mime, meta.cover.bytes));
  }

  const rawAudio = stripExistingId3v2(mp3Data);
  const tagBodyLen = frames.reduce((acc, f) => acc + f.length, 0);
  const out = new Uint8Array(10 + tagBodyLen + rawAudio.length);

  // ID3v2.3 header with synchsafe size
  out[0] = 0x49; // 'I'
  out[1] = 0x44; // 'D'
  out[2] = 0x33; // '3'
  out[3] = 0x03; // v2.3
  out[4] = 0x00;
  out[5] = 0x00;
  out[6] = (tagBodyLen >>> 21) & 0x7f;
  out[7] = (tagBodyLen >>> 14) & 0x7f;
  out[8] = (tagBodyLen >>> 7) & 0x7f;
  out[9] = tagBodyLen & 0x7f;

  let offset = 10;
  for (const f of frames) {
    out.set(f, offset);
    offset += f.length;
  }
  out.set(rawAudio, offset);
  return out;
}

// ---------- WASM LAME MP3 Encoder Singleton ----------

let encoderPromise: Promise<import("wasm-media-encoders").WasmMediaEncoder<"audio/mpeg">> | null = null;

async function getMp3Encoder() {
  if (!encoderPromise) {
    encoderPromise = import("wasm-media-encoders").then((m) => m.createMp3Encoder());
  }
  return encoderPromise;
}

function yieldToMain(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

async function fetchCoverArt(coverUrl: string | null | undefined, signal?: AbortSignal): Promise<{ mime: string; bytes: Uint8Array } | null> {
  if (!coverUrl || !coverUrl.startsWith("https://")) return null;
  try {
    const base = apiBaseUrl();
    const r = await fetch(`${base}/api/audio?coverUrl=${encodeURIComponent(coverUrl)}`, { signal });
    if (!r.ok) return null;
    const mime = r.headers.get("content-type") || "image/jpeg";
    const buf = await r.arrayBuffer();
    if (buf.byteLength < 64) return null;
    return { mime, bytes: new Uint8Array(buf) };
  } catch {
    return null;
  }
}

async function fetchSegmentsDirect(
  urls: string[],
  onProgress: (ratio: number) => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const results: Uint8Array[] = new Array(urls.length);
  let completed = 0;
  let nextIdx = 0;
  const concurrency = Math.min(4, urls.length);

  const worker = async () => {
    while (true) {
      if (signal?.aborted) throw new DOMException("Download cancelled", "AbortError");
      const i = nextIdx++;
      if (i >= urls.length) return;
      const r = await fetch(urls[i], { signal });
      if (!r.ok) throw new Error(`Audio segment failed (${r.status})`);
      const buf = new Uint8Array(await r.arrayBuffer());
      results[i] = buf;
      completed++;
      onProgress(completed / urls.length);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return concatChunks(results);
}

async function fetchStreamBytes(
  videoId: string,
  meta: { title: string; artist: string; durationMs: number },
  onProgress: (ratio: number) => void,
  signal?: AbortSignal
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const primary = apiBaseUrl();
  const fallback = FALLBACK_PORTAL.replace(/\/+$/, "");
  const useFallback = Boolean(fallback && !fallback.includes("your-app.pages.dev") && fallback !== window.location.origin);
  const endpoints = useFallback
    ? [
        { base: `${primary}/api/audio`, ytOnly: true },
        { base: `${fallback}/api/audio`, ytOnly: false },
        { base: `${primary}/api/audio`, ytOnly: false },
      ]
    : [
        { base: `${primary}/api/audio`, ytOnly: true },
        { base: `${primary}/api/audio`, ytOnly: false },
      ];

  const qs = new URLSearchParams({ videoId });
  if (meta.title) qs.set("title", meta.title);
  if (meta.artist) qs.set("artist", meta.artist);
  if (meta.durationMs > 0) qs.set("durationMs", String(Math.round(meta.durationMs)));

  let lastErr = "Audio stream unavailable right now — please try again.";
  for (let attempt = 0; attempt < endpoints.length; attempt++) {
    if (signal?.aborted) throw new DOMException("Download cancelled", "AbortError");
    const ep = endpoints[attempt];
    const url = `${ep.base}?${qs.toString()}${ep.ytOnly ? "&ytOnly=1" : ""}&try=${attempt}&t=${Date.now()}`;
    let r: Response;
    try {
      r = await fetch(url, { signal, cache: "no-store" });
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") throw err;
      lastErr = String(err);
      continue;
    }

    const contentType = r.headers.get("content-type") || "audio/mp4";

    if (!r.ok) {
      if (contentType.includes("application/json")) {
        const j = await r.json().catch(() => null) as { error?: string } | null;
        if (j?.error) lastErr = j.error;
      } else {
        lastErr = `Audio stream temporarily busy (${r.status})`;
      }
      if (r.status >= 500 || r.status === 429) {
        await new Promise((res) => setTimeout(res, 250));
        continue;
      }
      throw new Error(lastErr);
    }

    // Tier 2 JSON segment plan (SoundCloud CORS-enabled CDN segments)
    if (contentType.includes("application/json")) {
      const plan = await r.json().catch(() => null) as {
        mode?: string;
        contentType?: string;
        urls?: string[];
        error?: string;
      } | null;
      if (plan?.mode === "segments" && Array.isArray(plan.urls) && plan.urls.length > 0) {
        try {
          const bytes = await fetchSegmentsDirect(plan.urls, onProgress, signal);
          if (bytes.byteLength >= 1024) {
            onProgress(1);
            return { bytes, contentType: plan.contentType || "audio/mp4" };
          }
          lastErr = "Empty segmented audio stream";
        } catch (err) {
          if ((err as { name?: string })?.name === "AbortError") throw err;
          lastErr = err instanceof Error ? err.message : String(err);
        }
        continue;
      }
      lastErr = plan?.error || "Upstream returned invalid audio plan";
      continue;
    }

    if (contentType.includes("text/html")) {
      lastErr = "Upstream returned non-audio response";
      continue;
    }

    // Tier 1 direct audio stream
    const total = Number(r.headers.get("content-length") || 0);
    if (!r.body) {
      const buf = new Uint8Array(await r.arrayBuffer());
      if (buf.byteLength < 1024) { lastErr = "Incomplete audio response"; continue; }
      onProgress(1);
      return { bytes: buf, contentType };
    }
    const reader = r.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    try {
      while (true) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => {});
          throw new DOMException("Download cancelled", "AbortError");
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length) {
          chunks.push(value);
          loaded += value.length;
          if (total > 0) onProgress(Math.min(1, loaded / total));
          else onProgress(Math.min(0.95, loaded / 4_500_000));
        }
      }
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") throw err;
      lastErr = "Audio stream interrupted";
      continue;
    }
    const out = concatChunks(chunks);
    if (out.byteLength < 1024) {
      lastErr = "Empty audio stream";
      continue;
    }
    onProgress(1);
    return { bytes: out, contentType };
  }

  throw new Error(lastErr);
}

/**
 * Fetches audio for `track`, decodes & encodes to a real 192 kbps stereo MP3 with embedded
 * ID3v2.3 metadata (Title, Artist, Album, Track #, Cover Art).
 */
export async function convertTrackToMp3(
  track: Track,
  opts: {
    videoId: string;
    trackNumber?: number;
    audioCtx?: AudioContext;
    signal?: AbortSignal;
    onProgress?: (p: TrackMp3Progress) => void;
  }
): Promise<Uint8Array> {
  const { videoId, trackNumber, signal, onProgress } = opts;
  onProgress?.({ phase: "downloading", progress: 0.02 });

  // Fetch audio bytes + cover artwork in parallel
  const [stream, cover] = await Promise.all([
    fetchStreamBytes(
      videoId,
      { title: track.title, artist: track.artist, durationMs: track.durationMs || 0 },
      (ratio) => onProgress?.({ phase: "downloading", progress: 0.02 + ratio * 0.43 }),
      signal
    ),
    fetchCoverArt(track.artworkUrl, signal),
  ]);

  if (signal?.aborted) throw new DOMException("Download cancelled", "AbortError");

  let rawMp3: Uint8Array;
  if (stream.contentType.toLowerCase().includes("audio/mpeg")) {
    onProgress?.({ phase: "converting", progress: 0.92 });
    rawMp3 = stream.bytes;
  } else {
    onProgress?.({ phase: "converting", progress: 0.48 });
    const ownCtx = !opts.audioCtx;
    const AudioCtxCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = opts.audioCtx ?? new AudioCtxCtor();
    let audioBuf: AudioBuffer;
    try {
      const copy = stream.bytes.slice().buffer;
      audioBuf = await ctx.decodeAudioData(copy);
    } finally {
      if (ownCtx) await ctx.close().catch(() => {});
    }

    if (signal?.aborted) throw new DOMException("Download cancelled", "AbortError");

    const encoder = await getMp3Encoder();
    const channels: 1 | 2 = audioBuf.numberOfChannels >= 2 ? 2 : 1;
    const sampleRate = audioBuf.sampleRate;
    const validOutRates = new Set([32000, 44100, 48000]);
    encoder.configure({
      channels,
      sampleRate,
      bitrate: 192,
      outputSampleRate: validOutRates.has(sampleRate) ? (sampleRate as 32000 | 44100 | 48000) : 44100,
    });

    const left = audioBuf.getChannelData(0);
    const right = channels === 2 ? audioBuf.getChannelData(1) : null;
    const totalSamples = audioBuf.length;
    const blockSize = 1152 * 48; // ~1.25s per chunk for responsive UI
    const mp3Chunks: Uint8Array[] = [];

    for (let pos = 0; pos < totalSamples; pos += blockSize) {
      if (signal?.aborted) throw new DOMException("Download cancelled", "AbortError");
      const end = Math.min(totalSamples, pos + blockSize);
      const pcm = right
        ? [left.subarray(pos, end), right.subarray(pos, end)]
        : [left.subarray(pos, end)];
      const encoded = encoder.encode(pcm);
      if (encoded.length) mp3Chunks.push(new Uint8Array(encoded));
      onProgress?.({ phase: "converting", progress: 0.5 + (end / totalSamples) * 0.46 });
      await yieldToMain();
    }
    const tail = encoder.finalize();
    if (tail.length) mp3Chunks.push(new Uint8Array(tail));
    rawMp3 = concatChunks(mp3Chunks);
  }

  onProgress?.({ phase: "converting", progress: 0.98 });
  const tagged = wrapWithId3v23(rawMp3, {
    title: track.title,
    artist: track.artist,
    album: track.album,
    trackNumber,
    cover,
  });
  onProgress?.({ phase: "converting", progress: 1 });
  return tagged;
}

/**
 * Bundles multiple `.mp3` files into a standard uncompressed (STORE) UTF-8 `.zip` archive.
 */
export async function buildMp3Zip(entries: Array<{ filename: string; data: Uint8Array }>): Promise<Uint8Array> {
  const { zipSync } = await import("fflate");
  const fileMap: Record<string, Uint8Array> = {};
  const used = new Set<string>();
  for (const e of entries) {
    let name = e.filename;
    if (used.has(name.toLowerCase())) {
      const stem = name.replace(/\.mp3$/i, "");
      let n = 2;
      while (used.has(`${stem} (${n}).mp3`.toLowerCase())) n++;
      name = `${stem} (${n}).mp3`;
    }
    used.add(name.toLowerCase());
    fileMap[name] = e.data;
  }
  return zipSync(fileMap, { level: 0 });
}

export function triggerBrowserDownload(data: Uint8Array, filename: string, mime: string): void {
  const blob = new Blob([data.slice().buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
