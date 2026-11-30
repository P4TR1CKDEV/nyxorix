import { invoke } from "@tauri-apps/api/core";
import type {
  Account, ArtistTier, DownloadEvent, LyricsResult, OnlineTrack, PlayHistoryEntry, Playlist, PlaylistPreview, SmartQueueResult, Stats, SyncReport, Track, Translated,
} from "../types/music";
import { isTauri } from "./platform";
import { webApi } from "./webApi";

const tauriApi = {
  mediaUrl: () => invoke<string>("get_media_server_url"),
  listTracks: () => invoke<Track[]>("list_tracks"),
  favoriteTracks: () => invoke<Track[]>("favorite_tracks"),
  mostPlayed: () => invoke<Track[]>("most_played"),
  recentlyAdded: () => invoke<Track[]>("recently_added"),
  downloadedTracks: () => invoke<Track[]>("downloaded_tracks"),
  deleteTrack: (id: string, deleteFile: boolean) => invoke<void>("delete_track", { id, deleteFile }),
  setFavorite: (id: string, favorite: boolean) => invoke<void>("set_favorite", { id, favorite }),
  recordListeningSignal: (trackId: string, listenedMs: number, durationMs: number, skipped: boolean) =>
    invoke<number>("record_listening_signal", { trackId, listenedMs, durationMs, skipped }),
  listArtistTiers: () => invoke<ArtistTier[]>("list_artist_tiers"),
  optimizeSmartQueue: (trackIds: string[], seedId: string | null, mode: string, lockCount: number) =>
    invoke<SmartQueueResult>("optimize_smart_queue", { trackIds, seedId, mode, lockCount }),
  buildSmartFlow: (seedId: string | null, excludeIds: string[], limit: number) =>
    invoke<SmartQueueResult>("build_smart_flow", { seedId, excludeIds, limit }),
  recordPlay: (id: string, listenedMs: number) => invoke<void>("record_play", { id, listenedMs }),
  stats: () => invoke<Stats>("stats"),
  listPlaylists: () => invoke<Playlist[]>("list_playlists"),
  playlistTracks: (id: string) => invoke<Track[]>("playlist_tracks", { id }),
  createPlaylist: (name: string) => invoke<Playlist>("create_playlist", { name }),
  renamePlaylist: (id: string, name: string) => invoke<void>("rename_playlist", { id, name }),
  deletePlaylist: (id: string) => invoke<void>("delete_playlist", { id }),
  addToPlaylist: (playlistId: string, trackIds: string[]) => invoke<void>("add_to_playlist", { playlistId, trackIds }),
  removeFromPlaylist: (playlistId: string, trackId: string) => invoke<void>("remove_from_playlist", { playlistId, trackId }),
  addToLibrary: (id: string) => invoke<void>("add_to_library", { id }),
  getSettings: () => invoke<Record<string, unknown>>("get_settings"),
  setSetting: (key: string, value: unknown) => invoke<void>("set_setting", { key, value }),
  scanLibrary: (folders: string[]) => invoke<number>("scan_library", { folders }),
  searchOnline: (query: string, source: string) => invoke<OnlineTrack[]>("search_online", { query, source }),
  inspectUrl: (url: string) => invoke<PlaylistPreview>("inspect_url", { url }),
  prepareStream: (id: string) => invoke<Track>("prepare_stream", { id }),
  saveOnlineTrack: (track: OnlineTrack) => invoke<Track>("save_online_track", { track }),
  importPlaylist: (preview: PlaylistPreview, download: boolean) => invoke<Playlist>("import_playlist", { preview, download }),
  downloadTracks: (trackIds: string[]) => invoke<void>("download_tracks", { trackIds }),
  relatedTracks: (trackId: string) => invoke<Track[]>("related_tracks", { trackId }),
  sponsorSegments: (youtubeId: string) => invoke<string>("sponsor_segments", { youtubeId }),
  getLyrics: (trackId: string, force: boolean) => invoke<LyricsResult | null>("get_lyrics", { trackId, force }),
  repairPlaylistCovers: (playlistId: string) => invoke<number>("repair_playlist_covers", { playlistId }),
  matchPlaylistLyrics: (playlistId: string) => invoke<number>("match_playlist_lyrics", { playlistId }),
  saveLyricsFile: (trackId: string) => invoke<string>("save_lyrics_file", { trackId }),
  lyricsTranslation: (trackId: string, lang: string) => invoke<Translated[]>("get_lyrics_translation", { trackId, lang }),
  exportPlaylist: (id: string, path: string) => invoke<void>("export_playlist", { id, path }),
  importPlaylistFile: (path: string) => invoke<Playlist>("import_playlist_file", { path }),
  currentAccount: () => invoke<Account | null>("current_account"),
  continueAsGuest: () => invoke<Account>("continue_as_guest"),
  register: (server: string, username: string, email: string, password: string, displayName: string) =>
    invoke<Account>("register", { server, username, email, password, displayName }),
  login: (server: string, login: string, password: string) => invoke<Account>("login", { server, login, password }),
  logout: () => invoke<void>("logout"),
  syncNow: () => invoke<SyncReport>("sync_now"),
  hostLanServer: (enable: boolean) => invoke<string | null>("host_lan_server", { enable }),
  lanStatus: () => invoke<string | null>("lan_status"),
  listPlayHistory: () => invoke<PlayHistoryEntry[]>("list_play_history"),
  mergePlayHistory: (entries: PlayHistoryEntry[]) => invoke<number>("merge_play_history", { entries }),
  openMiniPlayer: () => invoke<void>("open_mini_player"),
  closeMiniPlayer: () => invoke<void>("close_mini_player"),
  focusMainWindow: () => invoke<void>("focus_main_window"),
  mergeCloudSnapshot: (tracks: Track[], playlists: Playlist[]) => invoke<number>("merge_cloud_snapshot", { tracks, playlists }),
  downloadAndLaunchUpdate: (url: string) => invoke<void>("download_and_launch_update", { url }),
};

/**
 * Automatically uses the native Rust Tauri engine on Windows & Android,
 * and seamlessly switches to the serverless Web Player API in a browser.
 */
export const api: typeof tauriApi = isTauri() ? tauriApi : webApi;

export type { DownloadEvent };
