export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  sourceType: string;
  sourceId?: string | null;
  youtubeId?: string | null;
  isrc?: string | null;
  localPath?: string | null;
  artworkUrl?: string | null;
  artworkLocalPath?: string | null;
  bitrateKbps?: number | null;
  codec?: string | null;
  fileSizeBytes?: number | null;
  isFavorite: boolean;
  playCount: number;
  lastPlayedAt?: number | null;
  addedAt: number;
  updatedAt: number;
  inLibrary: boolean;
}

export interface Playlist {
  id: string;
  name: string;
  description: string;
  coverUrl?: string | null;
  sourceUrl?: string | null;
  isSmart: boolean;
  createdAt: number;
  updatedAt: number;
  trackIds: string[];
}

export interface OnlineTrack {
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  artworkUrl?: string | null;
  source: string;
  sourceId: string;
  youtubeId?: string | null;
  isrc?: string | null;
  bpm?: number | null;
  genre?: string | null;
  energy?: number | null;
  transition?: string | null;
}

export interface PlaylistPreview {
  title: string;
  description: string;
  coverUrl?: string | null;
  source: string;
  sourceUrl: string;
  tracks: OnlineTrack[];
}

export interface LyricsResult {
  provider: string;
  syncedLrc?: string | null;
  plainLyrics?: string | null;
  richsyncJson?: string | null;
  translatedLrc?: string | null;
  language?: string | null;
  isInstrumental: boolean;
}

export interface Account {
  id: string;
  username: string;
  email: string;
  displayName: string;
  avatarUrl?: string | null;
  isGuest: boolean;
  syncToken?: string | null;
  syncServerUrl?: string | null;
  createdAt: number;
}

export interface PlayHistoryEntry {
  trackId: string;
  listenedMs: number;
  playedAt: number;
}

export interface Stats {
  totalMs: number;
  totalPlays: number;
  topTracks: Track[];
  topArtists: [string, number][];
  recent: Track[];
}

export interface DownloadEvent {
  trackId: string;
  stage: "queued" | "resolving" | "downloading" | "tagging" | "lyrics" | "done" | "error";
  progress: number;
  message?: string | null;
  quality?: string | null;
  lyrics?: string | null;
}

export interface Segment {
  category: string;
  start: number;
  end: number;
}

export interface SyncReport {
  pushed: number;
  pulled: number;
}

export interface Translated {
  original: string;
  translated: string;
}

export type RepeatMode = "off" | "all" | "one";
export type SmartQueueMode = "off" | "adaptive" | "harmonic" | "ramp_up" | "chill_down" | "wave" | "vibe" | "flow";

export interface ArtistTier {
  artistKey: string;
  artistName: string;
  tier: number;
  plays: number;
  skips: number;
  earlySkips: number;
  updatedAt: number;
}

export interface TrackQueueBadge {
  tier: number;
  bpm?: number | null;
  key?: string | null;
  genre?: string | null;
  energy?: number | null;
  transition?: string | null;
  bucket?: string | null;
}

export interface SmartQueueResult {
  tracks: Track[];
  flowScore: number;
  mode: string;
  lockedCount: number;
  summary: string;
  trackBadges: Record<string, TrackQueueBadge>;
}
