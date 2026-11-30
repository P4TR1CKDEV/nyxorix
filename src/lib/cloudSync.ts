/**
 * Unified bidirectional Supabase Cloud Sync for Desktop (Auralis.exe), Android, and Web Player.
 * Syncs Tracks, Liked Songs (Favorites), Playlists (+ track order), and Smart Queue Artist Tiers.
 */
import type { PlayHistoryEntry, Playlist, SyncReport, Track } from "../types/music";
import { ensureValidSession, initRuntimeSupabaseConfig, isSupabaseConfigured, sbRest } from "./supabase";
import { api } from "./tauri";

let syncDebounce: ReturnType<typeof setTimeout> | null = null;

function formatSyncError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err).replace(/^Error:\s*/i, "");
  if (msg.includes("(404)") || msg.includes("PGRST205") || msg.includes("Could not find the table")) {
    return "Cloud tables not created yet — run supabase/schema.sql in Supabase SQL Editor.";
  }
  if (msg.includes("PGRST303") || msg.includes("JWT expired") || msg.includes("(401)")) {
    return "Session expired — please sign in again to sync.";
  }
  return msg;
}

export async function syncAllWithSupabase(): Promise<SyncReport> {
  await initRuntimeSupabaseConfig();
  if (!isSupabaseConfigured()) {
    throw new Error("Cloud sync is not configured yet");
  }
  const sess = await ensureValidSession();
  if (!sess) {
    throw new Error("Sign in with your cloud account to sync across devices");
  }

  const uid = sess.user.id;
  const now = Date.now();

  // 1. Gather all local tracks (library + favorites + every track referenced by a playlist), playlists, and artist tiers
  const [libTracks, favTracks, playlists, tiers] = await Promise.all([
    api.listTracks().catch(() => [] as Track[]),
    api.favoriteTracks().catch(() => [] as Track[]),
    api.listPlaylists().catch(() => [] as Playlist[]),
    api.listArtistTiers().catch(() => []),
  ]);

  const trackMap = new Map<string, Track>();
  for (const t of [...libTracks, ...favTracks]) trackMap.set(t.id, t);

  const playlistTrackLists = await Promise.all(
    playlists.map(async (p) => {
      const pts = await api.playlistTracks(p.id).catch(() => [] as Track[]);
      for (const t of pts) if (!trackMap.has(t.id)) trackMap.set(t.id, t);
      return { playlist: p, tracks: pts };
    })
  );

  // Only push online-resolvable tracks (or tracks with metadata) so all devices can stream them
  const localTracks = Array.from(trackMap.values()).filter((t) => t.title.trim().length > 0);
  let pushed = 0;

  try {
    // 2. PUSH Tracks catalog (batch upsert)
    if (localTracks.length > 0) {
      await sbRest("tracks", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates" },
        body: JSON.stringify(
          localTracks.map((t) => ({
            id: t.id,
            title: t.title,
            artist: t.artist,
            album: t.album,
            duration_ms: t.durationMs || 0,
            source_type: t.sourceType || "youtube",
            source_id: t.sourceId ?? null,
            youtube_id: t.youtubeId ?? null,
            isrc: t.isrc ?? null,
            artwork_url: t.artworkUrl ?? null,
          }))
        ),
      });

      // 3. PUSH Per-user library + favorites + play counts
      await sbRest("user_tracks", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates" },
        body: JSON.stringify(
          localTracks.map((t) => ({
            user_id: uid,
            track_id: t.id,
            in_library: t.inLibrary,
            is_favorite: t.isFavorite,
            play_count: t.playCount || 0,
            last_played_at: t.lastPlayedAt ?? null,
            added_at: t.addedAt || now,
            updated_at: t.updatedAt || now,
            deleted: false,
          }))
        ),
      });
      pushed += localTracks.length;
    }

    // 4. PUSH Playlists & ordered playlist tracks
    if (playlistTrackLists.length > 0) {
      await sbRest("playlists", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates" },
        body: JSON.stringify(
          playlistTrackLists.map(({ playlist: p }) => ({
            id: p.id,
            user_id: uid,
            name: p.name,
            description: p.description || "",
            cover_url: p.coverUrl ?? null,
            source_url: p.sourceUrl ?? null,
            is_smart: Boolean(p.isSmart),
            created_at: p.createdAt || now,
            updated_at: p.updatedAt || now,
            deleted: false,
          }))
        ),
      });

      const allPtRows: Array<{ playlist_id: string; track_id: string; position: number; added_at: number }> = [];
      for (const { playlist: p, tracks: pts } of playlistTrackLists) {
        const ids = pts.length ? pts.map((t) => t.id) : p.trackIds;
        ids.forEach((tid, pos) => {
          if (trackMap.has(tid)) {
            allPtRows.push({ playlist_id: p.id, track_id: tid, position: pos, added_at: now });
          }
        });
      }
      if (allPtRows.length > 0) {
        await sbRest("playlist_tracks", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates" },
          body: JSON.stringify(allPtRows),
        });
      }
      pushed += playlistTrackLists.length;
    }

    // 5. PUSH Smart Queue Artist Tiers
    if (tiers.length > 0) {
      await sbRest("artist_tiers", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates" },
        body: JSON.stringify(
          tiers.map((a) => ({
            user_id: uid,
            artist_key: a.artistKey,
            artist_name: a.artistName,
            tier: a.tier,
            plays: a.plays,
            skips: a.skips,
            early_skips: a.earlySkips,
            updated_at: a.updatedAt || now,
          }))
        ),
      });
    }

    // 6. PULL Cloud tracks, favorites, playlists, playlist tracks & play_history
    const [utRows, plRows, ptRows, cloudHistRows, localHist] = await Promise.all([
      sbRest<Array<{
        track_id: string; in_library: boolean; is_favorite: boolean; play_count: number;
        last_played_at: number | null; added_at: number; updated_at: number;
        tracks: {
          id: string; title: string; artist: string; album: string; duration_ms: number;
          source_type: string; source_id: string | null; youtube_id: string | null;
          isrc: string | null; artwork_url: string | null;
        } | null;
      }>>(`user_tracks?select=*,tracks(*)&user_id=eq.${uid}&deleted=eq.false`),
      sbRest<Array<{
        id: string; name: string; description: string; cover_url: string | null;
        source_url: string | null; is_smart: boolean; created_at: number; updated_at: number;
      }>>(`playlists?user_id=eq.${uid}&deleted=eq.false&order=created_at.asc`),
      sbRest<Array<{ playlist_id: string; track_id: string; position: number }>>(
        "playlist_tracks?order=position.asc"
      ),
      sbRest<Array<{ track_id: string; listened_ms: number; played_at: number }>>(
        `play_history?user_id=eq.${uid}&order=played_at.desc&limit=500`
      ).catch(() => []),
      api.listPlayHistory().catch(() => [] as PlayHistoryEntry[]),
    ]);

    // 6b. PUSH new local play_history events to Supabase (deduplicated by track_id + played_at)
    const cloudHistKeys = new Set((cloudHistRows || []).map((h) => `${h.track_id}:${h.played_at}`));
    const missingHist = localHist.filter((h) => trackMap.has(h.trackId) && !cloudHistKeys.has(`${h.trackId}:${h.playedAt}`));
    if (missingHist.length > 0) {
      await sbRest("play_history", {
        method: "POST",
        body: JSON.stringify(
          missingHist.slice(0, 200).map((h) => ({
            user_id: uid,
            track_id: h.trackId,
            listened_ms: h.listenedMs,
            played_at: h.playedAt,
          }))
        ),
      }).catch(() => {});
      pushed += missingHist.length;
    }

    const cloudTracks: Track[] = [];
    for (const r of utRows || []) {
      if (!r.tracks) continue;
      cloudTracks.push({
        id: r.tracks.id,
        title: r.tracks.title,
        artist: r.tracks.artist,
        album: r.tracks.album,
        durationMs: Number(r.tracks.duration_ms || 0),
        sourceType: r.tracks.source_type || "youtube",
        sourceId: r.tracks.source_id,
        youtubeId: r.tracks.youtube_id,
        isrc: r.tracks.isrc,
        localPath: null,
        artworkUrl: r.tracks.artwork_url,
        artworkLocalPath: null,
        bitrateKbps: null,
        codec: null,
        fileSizeBytes: null,
        isFavorite: Boolean(r.is_favorite),
        playCount: Number(r.play_count || 0),
        lastPlayedAt: r.last_played_at ? Number(r.last_played_at) : null,
        addedAt: Number(r.added_at || now),
        updatedAt: Number(r.updated_at || now),
        inLibrary: Boolean(r.in_library),
      });
    }

    const byPl = new Map<string, string[]>();
    for (const pt of ptRows || []) {
      const list = byPl.get(pt.playlist_id) ?? [];
      list.push(pt.track_id);
      byPl.set(pt.playlist_id, list);
    }

    const cloudPlaylists: Playlist[] = (plRows || []).map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description || "",
      coverUrl: p.cover_url,
      sourceUrl: p.source_url,
      isSmart: Boolean(p.is_smart),
      createdAt: Number(p.created_at || now),
      updatedAt: Number(p.updated_at || now),
      trackIds: byPl.get(p.id) ?? [],
    }));

    const pulledSnapshot = await api.mergeCloudSnapshot(cloudTracks, cloudPlaylists);
    const cloudHistEntries: PlayHistoryEntry[] = (cloudHistRows || []).map((h) => ({
      trackId: h.track_id,
      listenedMs: Number(h.listened_ms || 0),
      playedAt: Number(h.played_at || 0),
    }));
    const pulledHist = cloudHistEntries.length ? await api.mergePlayHistory(cloudHistEntries).catch(() => 0) : 0;
    return { pushed, pulled: pulledSnapshot + pulledHist };
  } catch (err) {
    throw new Error(formatSyncError(err));
  }
}

/** Schedules a debounced background sync after favorites or playlist edits. */
export function scheduleCloudSync(onDone?: () => void) {
  if (syncDebounce) clearTimeout(syncDebounce);
  syncDebounce = setTimeout(() => {
    void syncAllWithSupabase().then(() => onDone?.()).catch(() => {});
  }, 1200);
}
