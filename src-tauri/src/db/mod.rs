use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;

mod queries;

pub struct Db {
    pub conn: Mutex<Connection>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: i64,
    pub source_type: String,
    pub source_id: Option<String>,
    pub youtube_id: Option<String>,
    pub isrc: Option<String>,
    pub local_path: Option<String>,
    pub artwork_url: Option<String>,
    pub artwork_local_path: Option<String>,
    pub bitrate_kbps: Option<i64>,
    pub codec: Option<String>,
    pub file_size_bytes: Option<i64>,
    pub is_favorite: bool,
    pub play_count: i64,
    pub last_played_at: Option<i64>,
    pub added_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub in_library: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: String,
    pub name: String,
    pub description: String,
    pub cover_url: Option<String>,
    pub source_url: Option<String>,
    pub is_smart: bool,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub track_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub username: String,
    pub email: String,
    pub display_name: String,
    pub is_guest: bool,
    pub sync_token: Option<String>,
    pub sync_server_url: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LyricsRow {
    pub track_key: String,
    pub provider: String,
    pub synced_lrc: Option<String>,
    pub plain_lyrics: Option<String>,
    pub richsync_json: Option<String>,
    pub translated_lrc: Option<String>,
    pub language: Option<String>,
    pub is_instrumental: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlayHistoryEntry {
    pub track_id: String,
    pub listened_ms: i64,
    pub played_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub total_ms: i64,
    pub total_plays: i64,
    pub top_tracks: Vec<Track>,
    pub top_artists: Vec<(String, i64)>,
    pub recent: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ArtistTier {
    pub artist_key: String,
    pub artist_name: String,
    pub tier: f64,
    pub plays: i64,
    pub skips: i64,
    pub early_skips: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrackAudioMeta {
    pub track_id: String,
    pub bpm: Option<f64>,
    pub camelot_key: Option<String>,
    pub energy: Option<f64>,
    pub gain: Option<f64>,
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

const SCHEMA: &str = r#"
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, username TEXT, email TEXT, display_name TEXT,
  password_hash TEXT, avatar_url TEXT, is_guest INTEGER NOT NULL DEFAULT 1,
  sync_token TEXT, sync_server_url TEXT, active INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tracks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL DEFAULT '', album TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0, source_type TEXT NOT NULL DEFAULT 'local',
  source_id TEXT, youtube_id TEXT, isrc TEXT, local_path TEXT, artwork_url TEXT, artwork_local_path TEXT,
  bitrate_kbps INTEGER, codec TEXT, file_size_bytes INTEGER,
  is_favorite INTEGER NOT NULL DEFAULT 0, play_count INTEGER NOT NULL DEFAULT 0, last_played_at INTEGER,
  added_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, account_id TEXT,
  in_library INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_tracks_path ON tracks(local_path);
CREATE INDEX IF NOT EXISTS idx_tracks_yt ON tracks(youtube_id);
CREATE TABLE IF NOT EXISTS playlists (
  id TEXT PRIMARY KEY, account_id TEXT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  cover_url TEXT, source_url TEXT, is_smart INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id TEXT NOT NULL, track_id TEXT NOT NULL, position INTEGER NOT NULL, added_at INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
);
CREATE TABLE IF NOT EXISTS play_history (
  id TEXT PRIMARY KEY, account_id TEXT, track_id TEXT NOT NULL, played_at INTEGER NOT NULL, duration_listened_ms INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS lyrics_cache (
  track_key TEXT PRIMARY KEY, track_id TEXT, provider TEXT NOT NULL, synced_lrc TEXT, plain_lyrics TEXT,
  richsync_json TEXT, translated_lrc TEXT, language TEXT, is_instrumental INTEGER NOT NULL DEFAULT 0, fetched_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sponsor_cache (youtube_id TEXT PRIMARY KEY, segments_json TEXT NOT NULL, fetched_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sync_tombstones (
  entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, account_id TEXT, deleted_at INTEGER NOT NULL,
  PRIMARY KEY (entity_type, entity_id)
);
CREATE TABLE IF NOT EXISTS artist_tiers (
  artist_key TEXT PRIMARY KEY, artist_name TEXT NOT NULL, tier REAL NOT NULL DEFAULT 5.0,
  plays INTEGER NOT NULL DEFAULT 0, skips INTEGER NOT NULL DEFAULT 0, early_skips INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS track_meta (
  track_id TEXT PRIMARY KEY, bpm REAL, camelot_key TEXT, energy REAL, gain REAL, updated_at INTEGER NOT NULL
);
"#;

impl Db {
    pub fn open(path: &Path) -> anyhow::Result<Db> {
        let conn = Connection::open(path)?;
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        conn.execute_batch(SCHEMA)?;
        Ok(Db { conn: Mutex::new(conn) })
    }

    pub fn open_memory() -> anyhow::Result<Db> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(SCHEMA)?;
        Ok(Db { conn: Mutex::new(conn) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(title: &str, artist: &str) -> Track {
        Track {
            id: new_id(),
            title: title.into(),
            artist: artist.into(),
            source_type: "local".into(),
            in_library: true,
            added_at: now_ms(),
            updated_at: now_ms(),
            ..Default::default()
        }
    }

    #[test]
    fn tracks_playlists_favorites_stats() {
        let db = Db::open_memory().unwrap();
        let t1 = track("A", "X");
        let t2 = track("B", "X");
        db.upsert_track(&t1).unwrap();
        db.upsert_track(&t2).unwrap();
        assert_eq!(db.list_tracks().unwrap().len(), 2);

        db.set_favorite(&t1.id, true).unwrap();
        assert_eq!(db.favorite_tracks().unwrap().len(), 1);

        let p = db.create_playlist("Mix", "", None, None).unwrap();
        db.add_tracks_to_playlist(&p.id, &[t1.id.clone(), t2.id.clone()]).unwrap();
        let p2 = db.get_playlist(&p.id).unwrap().unwrap();
        assert_eq!(p2.track_ids.len(), 2);
        db.remove_track_from_playlist(&p.id, &t1.id).unwrap();
        assert_eq!(db.get_playlist(&p.id).unwrap().unwrap().track_ids.len(), 1);

        db.record_play(&t1.id, 180_000).unwrap();
        db.record_play(&t1.id, 100_000).unwrap();
        let s = db.stats().unwrap();
        assert_eq!(s.total_plays, 2);
        assert_eq!(s.total_ms, 280_000);
        assert_eq!(s.top_tracks[0].id, t1.id);
        assert_eq!(s.top_artists[0].0, "X");
        assert_eq!(db.most_played(10).unwrap().len(), 1);
    }

    #[test]
    fn settings_and_lyrics() {
        let db = Db::open_memory().unwrap();
        db.set_setting("k", "\"v\"").unwrap();
        assert_eq!(db.get_setting("k").unwrap().as_deref(), Some("\"v\""));
        let l = LyricsRow { track_key: "a|b".into(), provider: "lrclib".into(), plain_lyrics: Some("hi".into()), ..Default::default() };
        db.save_lyrics(&l).unwrap();
        assert_eq!(db.get_lyrics("a|b").unwrap().unwrap().plain_lyrics.as_deref(), Some("hi"));
    }
}
