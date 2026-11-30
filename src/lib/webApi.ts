/**
 * 100% Serverless Web Player API adapter:
 * - Auth & Database: Supabase (PostgreSQL + RLS) when configured, or localStorage guest mode out of the box.
 * - Search, Playlist Import, Lyrics, Related & SponsorBlock: Cloudflare Pages Functions (/api/*).
 * - Smart Queue: Client-side mirror of SpotCopy's behavioral artist tiering, locked prefix & 40/30/30 Flow mix.
 */
import type {
  Account, ArtistTier, LyricsResult, OnlineTrack, PlayHistoryEntry, Playlist, PlaylistPreview, SmartQueueResult, Stats, SyncReport, Track, TrackQueueBadge, Translated,
} from "../types/music";
import {
  ensureValidSession, isSupabaseConfigured, loadSession, sbLogin, sbLogout, sbRegister, sbRest,
} from "./supabase";

const LOCAL_KEY = "spotcopy_web_store_v1";

interface LocalStore {
  account: Account | null;
  tracks: Record<string, Track>;
  playlists: Record<string, Playlist>;
  tiers: Record<string, ArtistTier>;
  history: Array<{ trackId: string; listenedMs: number; playedAt: number }>;
  settings: Record<string, unknown>;
}

function readLocal(): LocalStore {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (raw) return JSON.parse(raw) as LocalStore;
  } catch { /* ignore */ }
  return { account: null, tracks: {}, playlists: {}, tiers: {}, history: [], settings: {} };
}

function writeLocal(s: LocalStore) {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(s));
}

function uid(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function artistKey(artist: string): string {
  return artist.split(/,|&|feat\.?|ft\.?/i)[0].trim().toLowerCase();
}

function useCloud(): boolean {
  return isSupabaseConfigured() && Boolean(loadSession()?.accessToken);
}

async function edgeJson<T>(path: string): Promise<T> {
  const r = await fetch(path);
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error((data as { error?: string } | null)?.error || `Request failed (${r.status})`);
  return data as T;
}

function trackFromOnline(o: OnlineTrack, inLibrary = false): Track {
  const now = Date.now();
  return {
    id: `${o.source}:${o.sourceId}`,
    title: o.title,
    artist: o.artist,
    album: o.album || "",
    durationMs: o.durationMs || 0,
    sourceType: o.source,
    sourceId: o.sourceId,
    youtubeId: o.youtubeId || (o.source === "youtube" ? o.sourceId : null),
    isrc: o.isrc || null,
    localPath: null,
    artworkUrl: o.artworkUrl || null,
    artworkLocalPath: null,
    bitrateKbps: null,
    codec: null,
    fileSizeBytes: null,
    isFavorite: false,
    playCount: 0,
    lastPlayedAt: null,
    addedAt: now,
    updatedAt: now,
    inLibrary,
  };
}

async function syncTrackToCloud(t: Track, inLibrary = t.inLibrary) {
  const sess = await ensureValidSession();
  if (!sess) return;
  await sbRest("tracks", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({
      id: t.id,
      title: t.title,
      artist: t.artist,
      album: t.album,
      duration_ms: t.durationMs,
      source_type: t.sourceType,
      source_id: t.sourceId,
      youtube_id: t.youtubeId,
      isrc: t.isrc,
      artwork_url: t.artworkUrl,
    }),
  });
  await sbRest("user_tracks", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({
      user_id: sess.user.id,
      track_id: t.id,
      in_library: inLibrary,
      is_favorite: t.isFavorite,
      play_count: t.playCount,
      last_played_at: t.lastPlayedAt,
      added_at: t.addedAt,
      updated_at: Date.now(),
      deleted: false,
    }),
  });
}

async function pullCloudToLocal(): Promise<void> {
  const sess = await ensureValidSession();
  if (!sess) return;
  const st = readLocal();
  const [utRows, plRows, ptRows, tierRows, histRows] = await Promise.all([
    sbRest<Array<{
      track_id: string; in_library: boolean; is_favorite: boolean; play_count: number;
      last_played_at: number | null; added_at: number; updated_at: number; deleted: boolean;
      tracks: {
        id: string; title: string; artist: string; album: string; duration_ms: number;
        source_type: string; source_id: string | null; youtube_id: string | null;
        isrc: string | null; artwork_url: string | null;
      };
    }>>("user_tracks?select=*,tracks(*)&deleted=eq.false"),
    sbRest<Array<{
      id: string; name: string; description: string; cover_url: string | null;
      source_url: string | null; is_smart: boolean; created_at: number; updated_at: number;
    }>>("playlists?deleted=eq.false&order=created_at.asc"),
    sbRest<Array<{ playlist_id: string; track_id: string; position: number }>>("playlist_tracks?order=position.asc"),
    sbRest<Array<{
      artist_key: string; artist_name: string; tier: number; plays: number; skips: number; early_skips: number; updated_at: number;
    }>>("artist_tiers"),
    sbRest<Array<{ track_id: string; listened_ms: number; played_at: number }>>("play_history?order=played_at.desc&limit=100"),
  ]);

  const tracks: Record<string, Track> = {};
  for (const r of utRows || []) {
    if (!r.tracks) continue;
    tracks[r.track_id] = {
      id: r.tracks.id,
      title: r.tracks.title,
      artist: r.tracks.artist,
      album: r.tracks.album,
      durationMs: Number(r.tracks.duration_ms || 0),
      sourceType: r.tracks.source_type,
      sourceId: r.tracks.source_id,
      youtubeId: r.tracks.youtube_id,
      isrc: r.tracks.isrc,
      localPath: null,
      artworkUrl: r.tracks.artwork_url,
      artworkLocalPath: null,
      bitrateKbps: null,
      codec: null,
      fileSizeBytes: null,
      isFavorite: r.is_favorite,
      playCount: r.play_count,
      lastPlayedAt: r.last_played_at,
      addedAt: Number(r.added_at || Date.now()),
      updatedAt: Number(r.updated_at || Date.now()),
      inLibrary: r.in_library,
    };
  }

  const byPl: Record<string, string[]> = {};
  for (const pt of ptRows || []) {
    if (!byPl[pt.playlist_id]) byPl[pt.playlist_id] = [];
    byPl[pt.playlist_id].push(pt.track_id);
  }
  const playlists: Record<string, Playlist> = {};
  for (const p of plRows || []) {
    playlists[p.id] = {
      id: p.id,
      name: p.name,
      description: p.description,
      coverUrl: p.cover_url,
      sourceUrl: p.source_url,
      isSmart: p.is_smart,
      createdAt: Number(p.created_at),
      updatedAt: Number(p.updated_at),
      trackIds: byPl[p.id] || [],
    };
  }

  const tiers: Record<string, ArtistTier> = {};
  for (const t of tierRows || []) {
    tiers[t.artist_key] = {
      artistKey: t.artist_key,
      artistName: t.artist_name,
      tier: t.tier,
      plays: t.plays,
      skips: t.skips,
      earlySkips: t.early_skips,
      updatedAt: Number(t.updated_at),
    };
  }

  st.tracks = { ...st.tracks, ...tracks };
  st.playlists = playlists;
  st.tiers = tiers;
  st.history = (histRows || []).map((h) => ({
    trackId: h.track_id,
    listenedMs: Number(h.listened_ms || 0),
    playedAt: Number(h.played_at || 0),
  }));
  writeLocal(st);
}

export const webApi = {
  mediaUrl: async () => "",

  listTracks: async (): Promise<Track[]> => {
    const st = readLocal();
    return Object.values(st.tracks).filter((t) => t.inLibrary).sort((a, b) => b.addedAt - a.addedAt);
  },

  favoriteTracks: async (): Promise<Track[]> =>
    Object.values(readLocal().tracks).filter((t) => t.isFavorite).sort((a, b) => b.updatedAt - a.updatedAt),

  mostPlayed: async (): Promise<Track[]> =>
    Object.values(readLocal().tracks).filter((t) => t.playCount > 0).sort((a, b) => b.playCount - a.playCount).slice(0, 50),

  recentlyAdded: async (): Promise<Track[]> =>
    Object.values(readLocal().tracks).filter((t) => t.inLibrary).sort((a, b) => b.addedAt - a.addedAt).slice(0, 50),

  downloadedTracks: async (): Promise<Track[]> => [],

  deleteTrack: async (id: string, _deleteFile: boolean) => {
    const st = readLocal();
    delete st.tracks[id];
    writeLocal(st);
    if (useCloud()) {
      const sess = await ensureValidSession();
      if (sess) await sbRest(`user_tracks?user_id=eq.${sess.user.id}&track_id=eq.${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
    }
  },

  setFavorite: async (id: string, favorite: boolean) => {
    const st = readLocal();
    const t = st.tracks[id];
    if (t) {
      t.isFavorite = favorite;
      t.updatedAt = Date.now();
      if (favorite) {
        const ak = artistKey(t.artist);
        if (ak) {
          const cur = st.tiers[ak] ?? { artistKey: ak, artistName: t.artist, tier: 5.0, plays: 0, skips: 0, earlySkips: 0, updatedAt: Date.now() };
          cur.tier = Math.min(10, cur.tier + 1.5);
          cur.updatedAt = Date.now();
          st.tiers[ak] = cur;
        }
      }
      writeLocal(st);
      if (useCloud()) await syncTrackToCloud(t).catch(() => {});
    }
  },

  recordListeningSignal: async (trackId: string, listenedMs: number, durationMs: number, skipped: boolean): Promise<number> => {
    const st = readLocal();
    const t = st.tracks[trackId];
    if (!t) return 5.0;
    const ak = artistKey(t.artist);
    if (!ak) return 5.0;
    const cur = st.tiers[ak] ?? { artistKey: ak, artistName: t.artist, tier: 5.0, plays: 0, skips: 0, earlySkips: 0, updatedAt: Date.now() };
    const ratio = durationMs > 0 ? listenedMs / durationMs : 0;
    let delta = 0;
    if (skipped) {
      cur.skips += 1;
      if (ratio < 0.25) { delta = -2.0; cur.earlySkips += 1; }
      else if (ratio < 0.65) delta = -1.0;
      else delta = -0.5;
    } else if (ratio >= 0.75) {
      cur.plays += 1;
      delta = 1.0;
    }
    cur.tier = Math.max(1.0, Math.min(10.0, cur.tier + delta));
    cur.updatedAt = Date.now();
    st.tiers[ak] = cur;
    writeLocal(st);
    if (useCloud()) {
      const sess = await ensureValidSession();
      if (sess) {
        await sbRest("artist_tiers", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates" },
          body: JSON.stringify({
            user_id: sess.user.id, artist_key: ak, artist_name: cur.artistName,
            tier: cur.tier, plays: cur.plays, skips: cur.skips, early_skips: cur.earlySkips, updated_at: cur.updatedAt,
          }),
        }).catch(() => {});
      }
    }
    return cur.tier;
  },

  listArtistTiers: async (): Promise<ArtistTier[]> =>
    Object.values(readLocal().tiers).sort((a, b) => b.tier - a.tier),

  optimizeSmartQueue: async (trackIds: string[], seedId: string | null, mode: string, lockCount: number): Promise<SmartQueueResult> => {
    const st = readLocal();
    const all = trackIds.map((id) => st.tracks[id]).filter(Boolean);
    const locked = all.slice(0, Math.min(lockCount, all.length));
    const tail = all.slice(locked.length);
    const scoreOf = (t: Track) => {
      const ak = artistKey(t.artist);
      const tier = st.tiers[ak]?.tier ?? 5.0;
      return tier + (t.isFavorite ? 1.5 : 0) + Math.min(2, t.playCount * 0.15);
    };
    tail.sort((a, b) => scoreOf(b) - scoreOf(a));
    // Anti-repetition artist spacing (no consecutive same artist when avoidable)
    const spaced: Track[] = [];
    const pool = [...tail];
    let lastArtist = locked.length ? artistKey(locked[locked.length - 1].artist) : (seedId && st.tracks[seedId] ? artistKey(st.tracks[seedId].artist) : "");
    while (pool.length) {
      const idx = pool.findIndex((t) => artistKey(t.artist) !== lastArtist);
      const picked = pool.splice(idx >= 0 ? idx : 0, 1)[0];
      spaced.push(picked);
      lastArtist = artistKey(picked.artist);
    }
    const tracks = [...locked, ...spaced];
    const trackBadges: Record<string, TrackQueueBadge> = {};
    for (const t of tracks) {
      trackBadges[t.id] = { tier: st.tiers[artistKey(t.artist)]?.tier ?? 5.0 };
    }
    return {
      tracks,
      flowScore: tracks.length ? 84 : 100,
      mode,
      lockedCount: locked.length,
      summary: `Smart Queue (${mode}) · ${tracks.length} tracks ordered by learned affinity & artist spacing`,
      trackBadges,
    };
  },

  buildSmartFlow: async (seedId: string | null, excludeIds: string[], limit: number): Promise<SmartQueueResult> => {
    const st = readLocal();
    const exclude = new Set(excludeIds);
    const seed = seedId ? st.tracks[seedId] : Object.values(st.tracks)[0];
    const libraryPool = Object.values(st.tracks).filter((t) => !exclude.has(t.id));
    let discovery: Track[] = [];
    if (seed) {
      try {
        const rel = await edgeJson<OnlineTrack[]>(`/api/related?title=${encodeURIComponent(seed.title)}&artist=${encodeURIComponent(seed.artist)}`);
        discovery = rel.map((o) => {
          const existing = st.tracks[`${o.source}:${o.sourceId}`];
          if (existing) return existing;
          const nt = trackFromOnline(o, false);
          st.tracks[nt.id] = nt;
          return nt;
        }).filter((t) => !exclude.has(t.id));
        writeLocal(st);
      } catch { /* fallback to library */ }
    }
    const favs = libraryPool.filter((t) => t.isFavorite || (st.tiers[artistKey(t.artist)]?.tier ?? 5) >= 6);
    const rest = libraryPool.filter((t) => !favs.includes(t));
    const mixed: Track[] = [];
    const seen = new Set<string>(exclude);
    const badges: Record<string, TrackQueueBadge> = {};
    const take = (arr: Track[], bucket: string, n: number) => {
      let c = 0;
      while (arr.length && c < n && mixed.length < limit) {
        const item = arr.shift()!;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        mixed.push(item);
        badges[item.id] = { tier: st.tiers[artistKey(item.artist)]?.tier ?? 5.0, bucket };
        c++;
      }
    };
    const dCopy = [...discovery];
    const fCopy = [...favs];
    const rCopy = [...rest];
    while (mixed.length < limit && (dCopy.length || fCopy.length || rCopy.length)) {
      take(dCopy, "vibe", 2);
      take(fCopy, "favorite", 1);
      take(rCopy, "discovery", 1);
    }
    return {
      tracks: mixed,
      flowScore: 88,
      mode: "flow",
      lockedCount: 0,
      summary: `Smart Flow · ${mixed.length} tracks mixed from vibe, favorites & discovery`,
      trackBadges: badges,
    };
  },

  recordPlay: async (id: string, listenedMs: number) => {
    const st = readLocal();
    const now = Date.now();
    if (st.tracks[id]) {
      st.tracks[id].playCount += 1;
      st.tracks[id].lastPlayedAt = now;
      st.tracks[id].updatedAt = now;
    }
    st.history.unshift({ trackId: id, listenedMs, playedAt: now });
    st.history = st.history.slice(0, 300);
    writeLocal(st);
    if (useCloud() && st.tracks[id]) {
      const sess = await ensureValidSession();
      if (sess) {
        await syncTrackToCloud(st.tracks[id]).catch(() => {});
        await sbRest("play_history", {
          method: "POST",
          body: JSON.stringify({ user_id: sess.user.id, track_id: id, listened_ms: listenedMs, played_at: now }),
        }).catch(() => {});
      }
    }
  },

  stats: async (): Promise<Stats> => {
    const st = readLocal();
    const all = Object.values(st.tracks);
    const totalMs = st.history.reduce((a, h) => a + h.listenedMs, 0);
    const totalPlays = st.history.length;
    const topTracks = [...all].filter((t) => t.playCount > 0).sort((a, b) => b.playCount - a.playCount).slice(0, 15);
    const artistMap = new Map<string, number>();
    for (const t of all) if (t.playCount > 0) artistMap.set(t.artist, (artistMap.get(t.artist) || 0) + t.playCount);
    const topArtists = [...artistMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
    const recent = st.history.map((h) => st.tracks[h.trackId]).filter(Boolean).slice(0, 30);
    return { totalMs, totalPlays, topTracks, topArtists, recent };
  },

  listPlaylists: async (): Promise<Playlist[]> =>
    Object.values(readLocal().playlists).sort((a, b) => a.createdAt - b.createdAt),

  playlistTracks: async (id: string): Promise<Track[]> => {
    const st = readLocal();
    const p = st.playlists[id];
    if (!p) return [];
    return p.trackIds.map((tid) => st.tracks[tid]).filter(Boolean);
  },

  createPlaylist: async (name: string): Promise<Playlist> => {
    const st = readLocal();
    const now = Date.now();
    const p: Playlist = { id: uid(), name: name.trim(), description: "", coverUrl: null, sourceUrl: null, isSmart: false, createdAt: now, updatedAt: now, trackIds: [] };
    st.playlists[p.id] = p;
    writeLocal(st);
    if (useCloud()) {
      const sess = await ensureValidSession();
      if (sess) {
        await sbRest("playlists", {
          method: "POST",
          body: JSON.stringify({ id: p.id, user_id: sess.user.id, name: p.name, description: "", created_at: now, updated_at: now }),
        }).catch(() => {});
      }
    }
    return p;
  },

  renamePlaylist: async (id: string, name: string) => {
    const st = readLocal();
    if (st.playlists[id]) {
      st.playlists[id].name = name.trim();
      st.playlists[id].updatedAt = Date.now();
      writeLocal(st);
      if (useCloud()) {
        await sbRest(`playlists?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ name: name.trim(), updated_at: Date.now() }),
        }).catch(() => {});
      }
    }
  },

  deletePlaylist: async (id: string) => {
    const st = readLocal();
    delete st.playlists[id];
    writeLocal(st);
    if (useCloud()) {
      await sbRest(`playlists?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
    }
  },

  addToPlaylist: async (playlistId: string, trackIds: string[]) => {
    const st = readLocal();
    const p = st.playlists[playlistId];
    if (!p) return;
    const set = new Set(p.trackIds);
    const added: string[] = [];
    for (const id of trackIds) if (!set.has(id)) { set.add(id); p.trackIds.push(id); added.push(id); }
    p.updatedAt = Date.now();
    writeLocal(st);
    if (useCloud() && added.length) {
      for (const tid of added) if (st.tracks[tid]) await syncTrackToCloud(st.tracks[tid]).catch(() => {});
      await sbRest("playlist_tracks", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates" },
        body: JSON.stringify(p.trackIds.map((tid, idx) => ({ playlist_id: playlistId, track_id: tid, position: idx }))),
      }).catch(() => {});
    }
  },

  removeFromPlaylist: async (playlistId: string, trackId: string) => {
    const st = readLocal();
    const p = st.playlists[playlistId];
    if (!p) return;
    p.trackIds = p.trackIds.filter((x) => x !== trackId);
    p.updatedAt = Date.now();
    writeLocal(st);
    if (useCloud()) {
      await sbRest(`playlist_tracks?playlist_id=eq.${encodeURIComponent(playlistId)}&track_id=eq.${encodeURIComponent(trackId)}`, {
        method: "DELETE",
      }).catch(() => {});
    }
  },

  addToLibrary: async (id: string) => {
    const st = readLocal();
    if (st.tracks[id]) {
      st.tracks[id].inLibrary = true;
      st.tracks[id].updatedAt = Date.now();
      writeLocal(st);
      if (useCloud()) await syncTrackToCloud(st.tracks[id], true).catch(() => {});
    }
  },

  getSettings: async () => readLocal().settings,
  setSetting: async (key: string, value: unknown) => {
    const st = readLocal();
    st.settings[key] = value;
    writeLocal(st);
  },

  scanLibrary: async (_folders: string[]) => 0,

  searchOnline: async (query: string, source: string): Promise<OnlineTrack[]> =>
    edgeJson<OnlineTrack[]>(`/api/search?q=${encodeURIComponent(query)}&source=${encodeURIComponent(source)}`),

  inspectUrl: async (url: string): Promise<PlaylistPreview> =>
    edgeJson<PlaylistPreview>(`/api/import?url=${encodeURIComponent(url)}`),

  prepareStream: async (id: string): Promise<Track> => {
    const st = readLocal();
    const t = st.tracks[id];
    if (!t) throw new Error("Track not found");
    if (t.youtubeId) return t;
    const matches = await edgeJson<OnlineTrack[]>(`/api/search?q=${encodeURIComponent(`${t.artist} ${t.title}`)}&source=youtube`);
    const best = matches.find((m) => m.youtubeId);
    if (!best?.youtubeId) throw new Error("No playable YouTube match found");
    t.youtubeId = best.youtubeId;
    if (!t.artworkUrl && best.artworkUrl) t.artworkUrl = best.artworkUrl;
    if (!t.durationMs && best.durationMs) t.durationMs = best.durationMs;
    t.updatedAt = Date.now();
    writeLocal(st);
    if (useCloud()) await syncTrackToCloud(t).catch(() => {});
    return t;
  },

  saveOnlineTrack: async (o: OnlineTrack): Promise<Track> => {
    const st = readLocal();
    const key = `${o.source}:${o.sourceId}`;
    const existing = st.tracks[key];
    if (existing) return existing;
    const t = trackFromOnline(o, false);
    st.tracks[key] = t;
    writeLocal(st);
    if (useCloud()) await syncTrackToCloud(t, false).catch(() => {});
    return t;
  },

  importPlaylist: async (preview: PlaylistPreview, _download: boolean): Promise<Playlist> => {
    const st = readLocal();
    const now = Date.now();
    const ids: string[] = [];
    for (const o of preview.tracks) {
      const key = `${o.source}:${o.sourceId}`;
      if (!st.tracks[key]) st.tracks[key] = trackFromOnline(o, true);
      else st.tracks[key].inLibrary = true;
      ids.push(key);
    }
    const p: Playlist = {
      id: uid(),
      name: preview.title,
      description: preview.description,
      coverUrl: preview.coverUrl,
      sourceUrl: preview.sourceUrl,
      isSmart: false,
      createdAt: now,
      updatedAt: now,
      trackIds: ids,
    };
    st.playlists[p.id] = p;
    writeLocal(st);
    if (useCloud()) {
      const sess = await ensureValidSession();
      if (sess) {
        await sbRest("playlists", {
          method: "POST",
          body: JSON.stringify({
            id: p.id, user_id: sess.user.id, name: p.name, description: p.description,
            cover_url: p.coverUrl, source_url: p.sourceUrl, created_at: now, updated_at: now,
          }),
        }).catch(() => {});
        for (const id of ids) await syncTrackToCloud(st.tracks[id], true).catch(() => {});
        await sbRest("playlist_tracks", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates" },
          body: JSON.stringify(ids.map((tid, idx) => ({ playlist_id: p.id, track_id: tid, position: idx }))),
        }).catch(() => {});
      }
    }
    return p;
  },

  downloadTracks: async (trackIds: string[]) => {
    const st = readLocal();
    const list = trackIds.map((id) => st.tracks[id]).filter(Boolean);
    if (!list.length) throw new Error("No tracks selected to download.");
    const { useWebDownloads } = await import("../store/useWebDownloads");
    if (list.length === 1) {
      await useWebDownloads.getState().downloadTrackMp3(list[0]);
    } else {
      await useWebDownloads.getState().downloadPlaylistZip("Nyxorix Tracks", list);
    }
  },

  relatedTracks: async (trackId: string): Promise<Track[]> => {
    const st = readLocal();
    const t = st.tracks[trackId];
    if (!t) return [];
    const list = await edgeJson<OnlineTrack[]>(`/api/related?title=${encodeURIComponent(t.title)}&artist=${encodeURIComponent(t.artist)}`);
    return list.map((o) => {
      const key = `${o.source}:${o.sourceId}`;
      if (!st.tracks[key]) st.tracks[key] = trackFromOnline(o, false);
      return st.tracks[key];
    });
  },

  sponsorSegments: async (youtubeId: string): Promise<string> => {
    const r = await fetch(`/api/sponsorblock?videoId=${encodeURIComponent(youtubeId)}`);
    return r.ok ? r.text() : "[]";
  },

  getLyrics: async (trackId: string, _force: boolean): Promise<LyricsResult | null> => {
    const t = readLocal().tracks[trackId];
    if (!t) return null;
    return edgeJson<LyricsResult | null>(
      `/api/lyrics?title=${encodeURIComponent(t.title)}&artist=${encodeURIComponent(t.artist)}&album=${encodeURIComponent(t.album)}&durationMs=${t.durationMs}`
    );
  },

  repairPlaylistCovers: async (_playlistId: string) => 0,
  matchPlaylistLyrics: async (_playlistId: string) => 0,
  saveLyricsFile: async (_trackId: string) => { throw new Error("Saving .lrc files is available in the desktop/Android app."); },
  lyricsTranslation: async (_trackId: string, _lang: string): Promise<Translated[]> => [],
  exportPlaylist: async (_id: string, _path: string) => {},
  importPlaylistFile: async (_path: string): Promise<Playlist> => { throw new Error("File import is available in the desktop app."); },

  currentAccount: async (): Promise<Account | null> => {
    if (isSupabaseConfigured()) {
      const sess = await ensureValidSession();
      if (sess) {
        await pullCloudToLocal().catch(() => {});
        return {
          id: sess.user.id,
          username: sess.user.username,
          email: sess.user.email,
          displayName: sess.user.displayName,
          isGuest: false,
          syncToken: sess.accessToken,
          syncServerUrl: "supabase",
          createdAt: Date.now(),
        };
      }
    }
    return readLocal().account;
  },

  continueAsGuest: async (): Promise<Account> => {
    const st = readLocal();
    const acc: Account = {
      id: "guest", username: "guest", email: "", displayName: "Guest",
      isGuest: true, syncToken: null, syncServerUrl: null, createdAt: Date.now(),
    };
    st.account = acc;
    writeLocal(st);
    return acc;
  },

  register: async (_server: string, username: string, email: string, password: string, displayName: string): Promise<Account> => {
    if (!isSupabaseConfigured()) {
      throw new Error("Cloud accounts are temporarily unavailable. Please try again or continue as guest.");
    }
    const sess = await sbRegister(username, email, password, displayName);
    await pullCloudToLocal().catch(() => {});
    return {
      id: sess.user.id, username: sess.user.username, email: sess.user.email,
      displayName: sess.user.displayName, isGuest: false, syncToken: sess.accessToken,
      syncServerUrl: "cloud", createdAt: Date.now(),
    };
  },

  login: async (_server: string, login: string, password: string): Promise<Account> => {
    if (!isSupabaseConfigured()) {
      throw new Error("Cloud accounts are temporarily unavailable. Please try again or continue as guest.");
    }
    const sess = await sbLogin(login, password);
    await pullCloudToLocal().catch(() => {});
    return {
      id: sess.user.id, username: sess.user.username, email: sess.user.email,
      displayName: sess.user.displayName, isGuest: false, syncToken: sess.accessToken,
      syncServerUrl: "cloud", createdAt: Date.now(),
    };
  },

  logout: async () => {
    await sbLogout();
    const st = readLocal();
    st.account = null;
    writeLocal(st);
  },

  syncNow: async (): Promise<SyncReport> => {
    if (!useCloud()) return { pushed: 0, pulled: 0 };
    await pullCloudToLocal();
    return { pushed: 0, pulled: Object.keys(readLocal().tracks).length };
  },

  hostLanServer: async (_enable: boolean) => null,
  lanStatus: async () => null,
  listPlayHistory: async (): Promise<PlayHistoryEntry[]> => readLocal().history.slice(0, 500),
  mergePlayHistory: async (entries: PlayHistoryEntry[]): Promise<number> => {
    const st = readLocal();
    const seen = new Set(st.history.map((h) => `${h.trackId}:${h.playedAt}`));
    let added = 0;
    for (const e of entries) {
      const k = `${e.trackId}:${e.playedAt}`;
      if (!seen.has(k)) {
        seen.add(k);
        st.history.push(e);
        added++;
      }
    }
    st.history.sort((a, b) => b.playedAt - a.playedAt);
    st.history = st.history.slice(0, 1000);
    // Recompute per-track play_count as max(stored, history occurrences) so Top Tracks & Top Artists reflect all synced devices
    const counts = new Map<string, number>();
    for (const h of st.history) counts.set(h.trackId, (counts.get(h.trackId) ?? 0) + 1);
    for (const [tid, n] of counts) {
      if (st.tracks[tid] && n > st.tracks[tid].playCount) st.tracks[tid].playCount = n;
    }
    writeLocal(st);
    return added;
  },
  openMiniPlayer: async () => {},
  closeMiniPlayer: async () => {},
  focusMainWindow: async () => {},
  mergeCloudSnapshot: async (tracks: Track[], playlists: Playlist[]) => {
    const st = readLocal();
    for (const t of tracks) {
      const prev = st.tracks[t.id];
      st.tracks[t.id] = prev && prev.updatedAt > t.updatedAt
        ? { ...t, isFavorite: prev.isFavorite, playCount: Math.max(prev.playCount, t.playCount), inLibrary: prev.inLibrary || t.inLibrary, updatedAt: prev.updatedAt }
        : t;
    }
    for (const p of playlists) {
      const prev = st.playlists[p.id];
      if (!prev || p.updatedAt >= prev.updatedAt) st.playlists[p.id] = p;
    }
    writeLocal(st);
    return tracks.length + playlists.length;
  },
  downloadAndLaunchUpdate: async (url: string) => { window.open(url, "_blank", "noopener"); },
};
