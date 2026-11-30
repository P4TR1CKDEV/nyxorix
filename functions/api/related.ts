// Cloudflare Pages Function: GET /api/related?videoId=...&title=...&artist=...&limit=20
// Pure-Music Sonic DJ Engine: builds queues strictly from Music Type (Genre & Scene),
// Beat Tempo (BPM + half/double-time DJ lock), Loudness/Energy contour, and Era — ZERO user-history bias.

interface PagesContext { request: Request }

interface SonicTrack {
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  artworkUrl: string | null;
  source: string;
  sourceId: string;
  youtubeId: string | null;
  isrc: string | null;
  bpm?: number | null;
  genre?: string | null;
  energy?: number | null;
  transition?: string | null;
  // Internal scoring fields (stripped before JSON response)
  _deezerId?: number;
  _albumId?: number;
  _artistId?: number;
  _gain?: number | null;
  _year?: number | null;
  _peerBoost?: number;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36";

const GENRE_FAMILIES: Record<number, string> = {
  132: "Pop",
  116: "Hip-Hop / Rap",
  152: "Rock",
  113: "Dance / Club",
  106: "Electro / House",
  165: "R&B / Soul",
  85: "Alternative",
  464: "Metal",
  129: "Jazz",
  98: "Classical",
  197: "Latin / Reggaeton",
  2: "Afro / World",
  16: "Asian Pop",
  75: "Regional / Folk",
  153: "Blues",
  466: "Folk / Acoustic",
  144: "Reggae / Dancehall",
};

interface StyleFlags {
  slowed: boolean;
  spedUp: boolean;
  acoustic: boolean;
  live: boolean;
  instrumental: boolean;
  subgenre: string | null;
  script: string;
}

function cleanTitle(raw: string): string {
  return (raw || "")
    .replace(/\s*(\([^)]*(official|video|audio|lyric|visualizer|hd|4k|remaster)[^)]*\)|\[[^\]]*(official|video|audio|lyric|visualizer|hd|4k)[^\]]*\])/gi, "")
    .replace(/\s*-\s*(official\s*(music\s*)?(video|audio|lyric.*)|visualizer)$/gi, "")
    .trim();
}

function norm(s: string): string {
  return (s || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff\u0400-\u04ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+/g, "");
}

function primaryArtist(artist: string): string {
  return (artist || "")
    .replace(/\s*-\s*Topic$/i, "")
    .split(/,|&|\/|\bfeat\.?\b|\bft\.?\b|\bx\b/i)[0]
    .trim();
}

function detectScript(text: string): string {
  if (/[\u0600-\u06ff]/.test(text)) return "arabic";
  if (/[\u0400-\u04ff]/.test(text)) return "cyrillic";
  if (/[\uac00-\ud7af]/.test(text)) return "korean";
  if (/[\u3040-\u30ff\u4e00-\u9fff]/.test(text)) return "cjk";
  if (/[áéíóúñ¿¡ãõçàèùâêîôû]/i.test(text)) return "romance";
  return "latin";
}

function detectStyle(title: string, artist: string, album = ""): StyleFlags {
  const hay = `${title} ${artist} ${album}`.toLowerCase();
  let subgenre: string | null = null;
  if (/\b(phonk|drift phonk|brazilian phonk|funk automotivo|montagem|krushfunk)\b/.test(hay)) subgenre = "Phonk";
  else if (/\b(drill|uk drill|ny drill)\b/.test(hay)) subgenre = "Drill";
  else if (/\b(lo-?fi|chillhop|study beats)\b/.test(hay)) subgenre = "Lo-Fi";
  else if (/\b(techno|hardstyle|hardtekk|rave|acid)\b/.test(hay)) subgenre = "Techno / Rave";
  else if (/\b(house|deep house|afro house|tech house|amapiano)\b/.test(hay)) subgenre = "House";
  else if (/\b(dnb|drum\s*(&|and)\s*bass|jungle|breakcore)\b/.test(hay)) subgenre = "Drum & Bass";
  else if (/\b(trap|rage)\b/.test(hay)) subgenre = "Trap";
  else if (/\b(reggaeton|perreo|dembow)\b/.test(hay)) subgenre = "Reggaeton";
  else if (/\b(synthwave|retrowave|vaporwave)\b/.test(hay)) subgenre = "Synthwave";
  else if (/\b(ambient|piano|sleep|meditation)\b/.test(hay)) subgenre = "Ambient";

  return {
    slowed: /\b(slowed|reverb)\b/.test(hay),
    spedUp: /\b(sped\s*up|nightcore)\b/.test(hay),
    acoustic: /\b(acoustic|unplugged|stripped|piano version)\b/.test(hay),
    live: /\b(live at|live from|en vivo|concert|tour live)\b/.test(hay),
    instrumental: /\b(instrumental|beat|type beat|karaoke)\b/.test(hay),
    subgenre,
    script: detectScript(`${title} ${artist}`),
  };
}

function isJunkCandidate(cand: SonicTrack, seedStyle: StyleFlags): boolean {
  const hay = `${cand.title} ${cand.artist}`.toLowerCase();
  if (/\b(karaoke|tribute to|ringtone|8d audio|reaction|interview|podcast|full album|1 hour|10 hours|compilation|mashup pack)\b/.test(hay)) {
    return true;
  }
  if (cand.durationMs > 0 && (cand.durationMs < 65_000 || cand.durationMs > 540_000)) {
    return true;
  }
  const st = detectStyle(cand.title, cand.artist, cand.album);
  if (st.live && !seedStyle.live) return true;
  if (st.slowed !== seedStyle.slowed) return true;
  if (st.spedUp !== seedStyle.spedUp) return true;
  if (st.instrumental && !seedStyle.instrumental && /\b(type beat|backing track)\b/.test(hay)) return true;
  return false;
}

function parseDur(text: string): number {
  const parts = (text || "").trim().split(":").map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 0;
}

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 2200): Promise<T | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function ytmSearchFirstVideoId(query: string): Promise<string | null> {
  const data = await fetchJson<Record<string, unknown>>(
    "https://music.youtube.com/youtubei/v1/search?prettyPrint=false",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": UA, Origin: "https://music.youtube.com", Referer: "https://music.youtube.com/" },
      body: JSON.stringify({
        context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20241106.01.00", hl: "en", gl: "US" } },
        query,
        params: "EgWKAQIIAWoMEAMQBBAJEAoQBRAV",
      }),
    },
    2000
  );
  if (!data) return null;
  let found: string | null = null;
  const walk = (n: unknown) => {
    if (found || !n || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const x of n) walk(x); return; }
    const o = n as Record<string, unknown>;
    const pid = (o.playlistItemData as Record<string, unknown> | undefined)?.videoId;
    if (typeof pid === "string" && pid.length >= 8) { found = pid; return; }
    for (const v of Object.values(o)) walk(v);
  };
  walk(data);
  return found;
}

/** YouTube Music co-acoustic Automix (`RDAMVM<videoId>`) — understands underground, remixes, regional & niche beats. */
async function fetchYtmAutomix(videoId: string): Promise<SonicTrack[]> {
  const data = await fetchJson<Record<string, unknown>>(
    "https://music.youtube.com/youtubei/v1/next?prettyPrint=false",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": UA, Origin: "https://music.youtube.com", Referer: "https://music.youtube.com/" },
      body: JSON.stringify({
        context: { client: { clientName: "WEB_REMIX", clientVersion: "1.20241106.01.00", hl: "en", gl: "US" } },
        videoId,
        playlistId: `RDAMVM${videoId}`,
        isAudioOnly: true,
      }),
    },
    2400
  );
  if (!data) return [];
  const out: SonicTrack[] = [];
  const seen = new Set<string>([videoId]);
  const walk = (n: unknown) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const x of n) walk(x); return; }
    const o = n as Record<string, unknown>;
    const r = o.playlistPanelVideoRenderer as Record<string, unknown> | undefined;
    if (r && typeof r.videoId === "string" && !seen.has(r.videoId)) {
      const vid = r.videoId;
      const runs = (field: unknown) =>
        (((field as Record<string, unknown> | undefined)?.runs as Array<{ text?: string }>) || []).map((x) => x.text || "").join("");
      const title = runs(r.title).trim();
      const byline = runs(r.longBylineText || r.shortBylineText);
      const parts = byline.split("•").map((s) => s.trim()).filter(Boolean);
      const artist = (parts[0] || "Unknown Artist").replace(/\s*-\s*Topic$/i, "").trim();
      const album = parts.length >= 2 && !/^\d+:\d{2}/.test(parts[1]) && !/views|plays/i.test(parts[1]) ? parts[1] : "";
      const durText = runs(r.lengthText);
      const thumbs = (((r.thumbnail as Record<string, unknown> | undefined)?.thumbnails as Array<{ url?: string }>) || []);
      const rawThumb = thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
      if (title) {
        seen.add(vid);
        out.push({
          title,
          artist,
          album,
          durationMs: parseDur(durText),
          artworkUrl: rawThumb.replace(/=w\d+-h\d+.*$/, "=w544-h544"),
          source: "youtube",
          sourceId: vid,
          youtubeId: vid,
          isrc: null,
          _peerBoost: 12,
        });
      }
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(data);
  return out.slice(0, 26);
}

interface DeezerSeedDNA {
  bpm: number | null;
  gain: number | null;
  energy: number | null;
  genreId: number | null;
  genreName: string | null;
  year: number | null;
  artistId: number | null;
  peerArtistKeys: Set<string>;
  candidates: SonicTrack[];
}

function computeEnergy(bpm: number | null, gain: number | null, style: StyleFlags): number {
  let e = 0.55;
  if (bpm && bpm > 30 && gain !== null && gain !== undefined) {
    const bNorm = Math.max(0, Math.min(1, (bpm - 68) / 110));
    const gNorm = Math.max(0, Math.min(1, (gain + 16) / 13.5));
    e = bNorm * 0.6 + gNorm * 0.4;
  } else if (bpm && bpm > 30) {
    e = Math.max(0.1, Math.min(0.95, (bpm - 68) / 110));
  } else if (gain !== null && gain !== undefined) {
    e = Math.max(0.1, Math.min(0.95, (gain + 16) / 13.5));
  }
  if (style.subgenre === "Phonk" || style.subgenre === "Drill" || style.subgenre === "Techno / Rave" || style.subgenre === "Drum & Bass") {
    e = Math.max(e, 0.78);
  } else if (style.acoustic || style.subgenre === "Lo-Fi" || style.subgenre === "Ambient" || style.slowed) {
    e = Math.min(e, 0.42);
  }
  return Math.round(Math.max(0.08, Math.min(0.98, e)) * 100) / 100;
}

/** DJ tempo distance supporting exact tempo AND half-time / double-time pocket (e.g. 70 BPM <-> 140 BPM). */
function djTempoDelta(a: number, b: number): number {
  return Math.min(Math.abs(a - b), Math.abs(a - b * 2) + 2, Math.abs(a * 2 - b) + 2);
}

function estimateFallbackBpm(t: SonicTrack, style: StyleFlags, seedBpm: number | null): number {
  if (t.bpm && t.bpm > 35) return t.bpm;
  if (style.subgenre === "Drum & Bass") return 172;
  if (style.subgenre === "Drill" || style.subgenre === "Trap") return 142;
  if (style.subgenre === "Techno / Rave") return 138;
  if (style.subgenre === "Phonk") return 132;
  if (style.subgenre === "House") return 124;
  if (style.subgenre === "Reggaeton") return 96;
  if (style.subgenre === "Lo-Fi" || style.acoustic) return 82;
  if (seedBpm && seedBpm > 35) return seedBpm;
  const durS = Math.max(95, Math.min(340, (t.durationMs || 195_000) / 1000));
  return Math.round(130 - ((durS - 155) / 8));
}

async function analyzeDeezerSonicGraph(title: string, artist: string, seedStyle: StyleFlags): Promise<DeezerSeedDNA> {
  const empty: DeezerSeedDNA = {
    bpm: null, gain: null, energy: null, genreId: null, genreName: seedStyle.subgenre,
    year: null, artistId: null, peerArtistKeys: new Set(), candidates: [],
  };
  const q = `${primaryArtist(artist)} ${cleanTitle(title)}`.trim();
  if (!q) return empty;

  const searchRes = await fetchJson<{
    data?: Array<{
      id: number;
      title: string;
      duration: number;
      artist?: { id?: number; name?: string };
      album?: { id?: number; title?: string; cover_big?: string };
    }>;
  }>(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=5`, undefined, 1600);

  const hit = searchRes?.data?.[0];
  if (!hit) return empty;

  const artistId = hit.artist?.id ?? null;
  const albumId = hit.album?.id ?? null;

  const [trackDetail, albumDetail, artistRadio, relatedArtists] = await Promise.all([
    fetchJson<{ bpm?: number; gain?: number; release_date?: string }>(`https://api.deezer.com/track/${hit.id}`, undefined, 1500),
    albumId ? fetchJson<{ genre_id?: number; release_date?: string; genres?: { data?: Array<{ id?: number; name?: string }> } }>(`https://api.deezer.com/album/${albumId}`, undefined, 1500) : Promise.resolve(null),
    artistId ? fetchJson<{ data?: Array<{ id: number; title: string; duration: number; artist?: { id?: number; name?: string }; album?: { id?: number; title?: string; cover_big?: string; cover_medium?: string } }> }>(`https://api.deezer.com/artist/${artistId}/radio?limit=25`, undefined, 1800) : Promise.resolve(null),
    artistId ? fetchJson<{ data?: Array<{ id: number; name: string }> }>(`https://api.deezer.com/artist/${artistId}/related?limit=10`, undefined, 1600) : Promise.resolve(null),
  ]);

  const bpm = trackDetail?.bpm && trackDetail.bpm > 35 ? trackDetail.bpm : null;
  const gain = typeof trackDetail?.gain === "number" ? trackDetail.gain : null;
  const genreId = albumDetail?.genre_id && albumDetail.genre_id > 0 ? albumDetail.genre_id : (albumDetail?.genres?.data?.[0]?.id ?? null);
  const genreName = seedStyle.subgenre || albumDetail?.genres?.data?.[0]?.name || (genreId ? GENRE_FAMILIES[genreId] ?? null : null);
  const relDate = trackDetail?.release_date || albumDetail?.release_date || "";
  const year = /^\d{4}/.test(relDate) ? parseInt(relDate.slice(0, 4), 10) : null;

  const peerArtistKeys = new Set<string>();
  for (const rel of relatedArtists?.data || []) {
    if (rel.name) peerArtistKeys.add(norm(primaryArtist(rel.name)));
  }

  const candidates: SonicTrack[] = (artistRadio?.data || []).map((t) => ({
    title: t.title,
    artist: t.artist?.name || "Unknown Artist",
    album: t.album?.title || "",
    durationMs: (t.duration || 0) * 1000,
    artworkUrl: t.album?.cover_big || t.album?.cover_medium || null,
    source: "deezer",
    sourceId: String(t.id),
    youtubeId: null,
    isrc: null,
    _deezerId: t.id,
    _albumId: t.album?.id,
    _artistId: t.artist?.id,
    _peerBoost: 15,
  }));

  return {
    bpm,
    gain,
    energy: computeEnergy(bpm, gain, seedStyle),
    genreId,
    genreName,
    year,
    artistId,
    peerArtistKeys,
    candidates,
  };
}

async function enrichCandidateBpm(cands: SonicTrack[], seedStyle: StyleFlags, seedGenre: string | null): Promise<void> {
  // Prioritize candidates that already carry a _deezerId (1 call instead of 2) and cap at 10 to stay well under Deezer's per-IP burst quota
  const prioritized = [...cands].sort((a, b) => (b._deezerId ? 1 : 0) - (a._deezerId ? 1 : 0)).slice(0, 10);
  await Promise.allSettled(
    prioritized.map(async (c) => {
      let did = c._deezerId;
      if (!did) {
        const q = `${primaryArtist(c.artist)} ${cleanTitle(c.title)}`.trim();
        const sr = await fetchJson<{ data?: Array<{ id: number; album?: { id?: number; cover_big?: string } }> }>(
          `https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=1`,
          undefined,
          1200
        );
        if (sr?.data?.[0]) {
          did = sr.data[0].id;
          if (!c.artworkUrl && sr.data[0].album?.cover_big) c.artworkUrl = sr.data[0].album.cover_big;
        }
      }
      if (did) {
        const td = await fetchJson<{ bpm?: number; gain?: number; release_date?: string }>(
          `https://api.deezer.com/track/${did}`,
          undefined,
          1200
        );
        if (td) {
          if (td.bpm && td.bpm > 35 && td.bpm < 240) c.bpm = Math.round(td.bpm);
          if (typeof td.gain === "number") c._gain = td.gain;
          if (td.release_date && /^\d{4}/.test(td.release_date)) c._year = parseInt(td.release_date.slice(0, 4), 10);
        }
      }
    })
  );
  for (const c of cands) {
    const st = detectStyle(c.title, c.artist, c.album);
    c.genre = st.subgenre || seedGenre || null;
    c.energy = computeEnergy(c.bpm ?? null, c._gain ?? null, st);
  }
}

export async function onRequest(ctx: PagesContext): Promise<Response> {
  if (ctx.request.method === "OPTIONS") return new Response(null, { headers: CORS });

  const u = new URL(ctx.request.url);
  const title = (u.searchParams.get("title") || "").trim();
  const artist = (u.searchParams.get("artist") || "").trim();
  let videoId = (u.searchParams.get("videoId") || "").trim();
  const limit = Math.max(6, Math.min(30, parseInt(u.searchParams.get("limit") || "20", 10) || 20));

  if (!title && !artist && !videoId) {
    return new Response(JSON.stringify([]), { headers: CORS });
  }

  const seedStyle = detectStyle(title, artist);
  const seedArtistNorm = norm(primaryArtist(artist));
  const seedTitleNorm = norm(cleanTitle(title));

  try {
    // 1. Resolve videoId (if absent) + extract Seed Sonic DNA + gather YouTube Automix & Deezer Scene Radio in parallel
    if (!videoId && (title || artist)) {
      videoId = (await ytmSearchFirstVideoId(`${primaryArtist(artist)} ${cleanTitle(title)}`.trim())) || "";
    }

    const [ytmPool, dna] = await Promise.all([
      videoId ? fetchYtmAutomix(videoId) : Promise.resolve([] as SonicTrack[]),
      analyzeDeezerSonicGraph(title, artist, seedStyle),
    ]);

    // 2. Merge & deduplicate candidates, prioritizing playable YouTube IDs while keeping Deezer audio IDs
    const bySignature = new Map<string, SonicTrack>();
    for (const item of [...ytmPool, ...dna.candidates]) {
      const aNorm = norm(primaryArtist(item.artist));
      const tNorm = norm(cleanTitle(item.title));
      if (!tNorm) continue;
      // Never replay the exact seed song (or an immediate cover/edit of it)
      if (seedTitleNorm && tNorm === seedTitleNorm && (!seedArtistNorm || aNorm === seedArtistNorm)) continue;
      if (isJunkCandidate(item, seedStyle)) continue;

      const sig = `${aNorm}::${tNorm}`;
      const existing = bySignature.get(sig);
      if (!existing) {
        bySignature.set(sig, item);
      } else {
        // Merge best fields (keep youtubeId from YTM + _deezerId/high-res cover from Deezer!)
        if (!existing.youtubeId && item.youtubeId) {
          existing.youtubeId = item.youtubeId;
          existing.source = "youtube";
          existing.sourceId = item.youtubeId;
        }
        if (!existing._deezerId && item._deezerId) existing._deezerId = item._deezerId;
        if (item.artworkUrl && (!existing.artworkUrl || existing.artworkUrl.includes("ytimg"))) {
          existing.artworkUrl = item.artworkUrl;
        }
        existing._peerBoost = Math.max(existing._peerBoost ?? 0, item._peerBoost ?? 0) + 5;
      }
    }

    const pool = Array.from(bySignature.values());
    await enrichCandidateBpm(pool, seedStyle, dna.genreName);

    const seedBpm = dna.bpm ?? estimateFallbackBpm(
      { title, artist, album: "", durationMs: 195_000, artworkUrl: null, source: "youtube", sourceId: videoId, youtubeId: videoId || null, isrc: null },
      seedStyle,
      null
    );
    const seedEnergy = dna.energy ?? computeEnergy(seedBpm, dna.gain, seedStyle);

    // 3. Score every candidate strictly on Sonic Fit (Genre/Scene + Beat/BPM + Energy/Loudness + Era + Language)
    const scored = pool.map((c) => {
      const cStyle = detectStyle(c.title, c.artist, c.album);
      const cBpm = estimateFallbackBpm(c, cStyle, seedBpm);
      const cEnergy = c.energy ?? computeEnergy(c.bpm ?? null, c._gain ?? null, cStyle);
      const aNorm = norm(primaryArtist(c.artist));

      // A. Beat / Tempo Lock (0..34 pts)
      const deltaBpm = djTempoDelta(seedBpm, cBpm);
      const bpmPts = c.bpm
        ? Math.max(0, 34 - deltaBpm * 1.45)
        : Math.max(8, 22 - deltaBpm * 0.9);

      // B. Energy & Loudness Contour (0..24 pts)
      const deltaEnergy = Math.abs(seedEnergy - cEnergy);
      const energyPts = Math.max(0, 24 - deltaEnergy * 48);

      // C. Genre, Subgenre, Scene Graph & Script Coherence (0..32 pts)
      let scenePts = c._peerBoost ?? 8;
      if (dna.peerArtistKeys.has(aNorm)) scenePts += 10;
      if (seedStyle.subgenre && cStyle.subgenre === seedStyle.subgenre) scenePts += 12;
      if (cStyle.script === seedStyle.script) scenePts += 6;
      else if (seedStyle.script !== "latin" && cStyle.script !== seedStyle.script) scenePts -= 12;

      // D. Era proximity & instant YouTube playability bonus (0..10 pts)
      let eraPts = c.youtubeId ? 5 : 0;
      if (dna.year && c._year) {
        const yDiff = Math.abs(dna.year - c._year);
        eraPts += Math.max(0, 5 - yDiff * 0.35);
      }

      // Slight penalty on same-as-seed artist so the queue feels like an organic DJ mix rather than 1-artist album play
      const sameSeedArtistPen = seedArtistNorm && aNorm === seedArtistNorm ? 9 : 0;

      return {
        track: { ...c, bpm: c.bpm ?? null, energy: cEnergy, genre: c.genre ?? dna.genreName ?? null },
        effBpm: cBpm,
        effEnergy: cEnergy,
        artistNorm: aNorm,
        sonicScore: bpmPts + energyPts + scenePts + eraPts - sameSeedArtistPen,
      };
    });

    scored.sort((a, b) => b.sonicScore - a.sonicScore);

    // 4. Select diverse top pool (max 1 song by seed artist, max 2 per any other artist)
    const selected: typeof scored = [];
    const artistCounts = new Map<string, number>();
    for (const item of scored) {
      if (selected.length >= limit + 4) break;
      const maxAllowed = seedArtistNorm && item.artistNorm === seedArtistNorm ? 1 : 2;
      const count = artistCounts.get(item.artistNorm) ?? 0;
      if (item.artistNorm && count >= maxAllowed) continue;
      artistCounts.set(item.artistNorm, count + 1);
      selected.push(item);
    }

    // 5. DJ Beat-Flow Sequencer (Greedy Pairwise Transition + 2-Opt Local Search)
    const transitionCost = (
      aBpm: number, aEn: number, aArt: string,
      b: (typeof selected)[number],
      pos: number
    ) => {
      const td = djTempoDelta(aBpm, b.effBpm);
      const ed = Math.abs(aEn - b.effEnergy);
      const sameArt = aArt && aArt === b.artistNorm ? 50 : 0;
      // Keep any repeat of the seed's own artist out of the first 4 slots so discovery feels fresh
      const earlySeedArtistPen = pos < 4 && seedArtistNorm && b.artistNorm === seedArtistNorm ? 18 : 0;
      // Subtle DJ wave breathing (+0.04 energy gentle lift every few tracks, never jarring)
      const qualityBonus = Math.min(12, b.sonicScore * 0.12);
      return td * 0.85 + ed * 28 + sameArt + earlySeedArtistPen - qualityBonus;
    };

    const remaining = [...selected];
    const ordered: typeof selected = [];
    let curBpm = seedBpm;
    let curEn = seedEnergy;
    let curArt = seedArtistNorm;

    while (remaining.length > 0 && ordered.length < limit) {
      let bestIdx = 0;
      let bestCost = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const c = transitionCost(curBpm, curEn, curArt, remaining[i], ordered.length);
        if (c < bestCost) {
          bestCost = c;
          bestIdx = i;
        }
      }
      const picked = remaining.splice(bestIdx, 1)[0];
      ordered.push(picked);
      curBpm = picked.effBpm;
      curEn = picked.effEnergy;
      curArt = picked.artistNorm;
    }

    // 2-Opt pass to eliminate any remaining tempo/artist kinks
    const pairCost = (x: (typeof selected)[number], y: (typeof selected)[number]) =>
      djTempoDelta(x.effBpm, y.effBpm) * 0.85 + Math.abs(x.effEnergy - y.effEnergy) * 28 + (x.artistNorm && x.artistNorm === y.artistNorm ? 50 : 0);

    if (ordered.length >= 5) {
      for (let pass = 0; pass < 4; pass++) {
        let improved = false;
        for (let i = 1; i < ordered.length - 2; i++) {
          for (let j = i + 2; j < ordered.length; j++) {
            const before = pairCost(ordered[i - 1], ordered[i]) + (j + 1 < ordered.length ? pairCost(ordered[j], ordered[j + 1]) : 0);
            const after = pairCost(ordered[i - 1], ordered[j]) + (j + 1 < ordered.length ? pairCost(ordered[i], ordered[j + 1]) : 0);
            if (after + 0.5 < before) {
              const rev = ordered.slice(i, j + 1).reverse();
              ordered.splice(i, j - i + 1, ...rev);
              improved = true;
            }
          }
        }
        if (!improved) break;
      }
    }

    // 6. Attach clean transition labels & strip private scoring keys
    let prevBpm = seedBpm;
    const response: SonicTrack[] = ordered.map((item) => {
      const td = djTempoDelta(prevBpm, item.effBpm);
      prevBpm = item.effBpm;
      const transition = td <= 5 ? "perfect" : td <= 12 ? "smooth" : "groove";
      return {
        title: item.track.title,
        artist: item.track.artist,
        album: item.track.album,
        durationMs: item.track.durationMs,
        artworkUrl: item.track.artworkUrl,
        source: item.track.source,
        sourceId: item.track.sourceId,
        youtubeId: item.track.youtubeId,
        isrc: item.track.isrc,
        bpm: item.track.bpm ?? null,
        genre: item.track.genre ?? dna.genreName ?? null,
        energy: item.effEnergy,
        transition,
      };
    });

    return new Response(JSON.stringify(response), { headers: CORS });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: CORS });
  }
}
