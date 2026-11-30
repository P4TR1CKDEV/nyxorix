use super::*;
use rusqlite::{params, OptionalExtension, Row};

const TRACK_COLS: &str = "id,title,artist,album,duration_ms,source_type,source_id,youtube_id,isrc,local_path,artwork_url,artwork_local_path,bitrate_kbps,codec,file_size_bytes,is_favorite,play_count,last_played_at,added_at,updated_at,in_library";

fn row_track(r: &Row) -> rusqlite::Result<Track> {
    Ok(Track {
        id: r.get(0)?,
        title: r.get(1)?,
        artist: r.get(2)?,
        album: r.get(3)?,
        duration_ms: r.get(4)?,
        source_type: r.get(5)?,
        source_id: r.get(6)?,
        youtube_id: r.get(7)?,
        isrc: r.get(8)?,
        local_path: r.get(9)?,
        artwork_url: r.get(10)?,
        artwork_local_path: r.get(11)?,
        bitrate_kbps: r.get(12)?,
        codec: r.get(13)?,
        file_size_bytes: r.get(14)?,
        is_favorite: r.get::<_, i64>(15)? != 0,
        play_count: r.get(16)?,
        last_played_at: r.get(17)?,
        added_at: r.get(18)?,
        updated_at: r.get(19)?,
        in_library: r.get::<_, i64>(20)? != 0,
    })
}

fn row_playlist(r: &Row) -> rusqlite::Result<Playlist> {
    Ok(Playlist {
        id: r.get(0)?,
        name: r.get(1)?,
        description: r.get(2)?,
        cover_url: r.get(3)?,
        source_url: r.get(4)?,
        is_smart: r.get::<_, i64>(5)? != 0,
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
        track_ids: vec![],
    })
}

impl Db {
    // ---------- tracks ----------
    pub fn upsert_track(&self, t: &Track) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute(
            &format!("INSERT INTO tracks ({TRACK_COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)
             ON CONFLICT(id) DO UPDATE SET in_library=MAX(tracks.in_library, excluded.in_library), title=excluded.title, artist=excluded.artist, album=excluded.album,
              duration_ms=excluded.duration_ms, source_type=excluded.source_type, source_id=excluded.source_id,
              youtube_id=excluded.youtube_id, isrc=excluded.isrc, local_path=excluded.local_path,
              artwork_url=excluded.artwork_url, artwork_local_path=excluded.artwork_local_path,
              bitrate_kbps=excluded.bitrate_kbps, codec=excluded.codec, file_size_bytes=excluded.file_size_bytes,
              is_favorite=excluded.is_favorite, play_count=excluded.play_count, last_played_at=excluded.last_played_at,
              updated_at=excluded.updated_at"),
            params![
                t.id, t.title, t.artist, t.album, t.duration_ms, t.source_type, t.source_id, t.youtube_id, t.isrc,
                t.local_path, t.artwork_url, t.artwork_local_path, t.bitrate_kbps, t.codec, t.file_size_bytes,
                t.is_favorite as i64, t.play_count, t.last_played_at, t.added_at, t.updated_at, t.in_library as i64
            ],
        )?;
        Ok(())
    }

    pub fn set_in_library(&self, id: &str) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("UPDATE tracks SET in_library=1, updated_at=?1 WHERE id=?2 AND in_library=0", params![now_ms(), id])?;
        Ok(())
    }

    pub fn list_tracks(&self) -> anyhow::Result<Vec<Track>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare(&format!("SELECT {TRACK_COLS} FROM tracks WHERE in_library=1 ORDER BY added_at DESC"))?;
        let v = s.query_map([], row_track)?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    pub fn get_track(&self, id: &str) -> anyhow::Result<Option<Track>> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row(&format!("SELECT {TRACK_COLS} FROM tracks WHERE id=?1"), [id], row_track).optional()?)
    }

    pub fn find_track_by_path(&self, path: &str) -> anyhow::Result<Option<Track>> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row(&format!("SELECT {TRACK_COLS} FROM tracks WHERE local_path=?1"), [path], row_track).optional()?)
    }

    pub fn find_track_by_youtube(&self, yt: &str) -> anyhow::Result<Option<Track>> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row(&format!("SELECT {TRACK_COLS} FROM tracks WHERE youtube_id=?1 LIMIT 1"), [yt], row_track).optional()?)
    }

    pub fn find_track_by_source(&self, source_type: &str, source_id: &str) -> anyhow::Result<Option<Track>> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row(
            &format!("SELECT {TRACK_COLS} FROM tracks WHERE source_type=?1 AND source_id=?2 LIMIT 1"),
            [source_type, source_id],
            row_track,
        ).optional()?)
    }

    pub fn delete_track(&self, id: &str) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("DELETE FROM tracks WHERE id=?1", [id])?;
        c.execute("DELETE FROM playlist_tracks WHERE track_id=?1", [id])?;
        c.execute(
            "INSERT OR REPLACE INTO sync_tombstones (entity_type,entity_id,account_id,deleted_at) VALUES ('track',?1,NULL,?2)",
            params![id, now_ms()],
        )?;
        Ok(())
    }

    pub fn set_favorite(&self, id: &str, fav: bool) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("UPDATE tracks SET is_favorite=?1, in_library=CASE WHEN ?1=1 THEN 1 ELSE in_library END, updated_at=?2 WHERE id=?3", params![fav as i64, now_ms(), id])?;
        Ok(())
    }

    pub fn favorite_tracks(&self) -> anyhow::Result<Vec<Track>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare(&format!("SELECT {TRACK_COLS} FROM tracks WHERE is_favorite=1 ORDER BY updated_at DESC"))?;
        let v = s.query_map([], row_track)?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    pub fn most_played(&self, limit: i64) -> anyhow::Result<Vec<Track>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare(&format!("SELECT {TRACK_COLS} FROM tracks WHERE play_count>0 ORDER BY play_count DESC LIMIT ?1"))?;
        let v = s.query_map([limit], row_track)?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    pub fn recently_added(&self, limit: i64) -> anyhow::Result<Vec<Track>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare(&format!("SELECT {TRACK_COLS} FROM tracks ORDER BY added_at DESC LIMIT ?1"))?;
        let v = s.query_map([limit], row_track)?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    pub fn downloaded_tracks(&self) -> anyhow::Result<Vec<Track>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare(&format!("SELECT {TRACK_COLS} FROM tracks WHERE source_type='download' OR local_path IS NOT NULL ORDER BY added_at DESC"))?;
        let v = s.query_map([], row_track)?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    // ---------- playlists ----------
    pub fn create_playlist(&self, name: &str, desc: &str, cover: Option<String>, source_url: Option<String>) -> anyhow::Result<Playlist> {
        let p = Playlist {
            id: new_id(),
            name: name.into(),
            description: desc.into(),
            cover_url: cover,
            source_url,
            is_smart: false,
            created_at: now_ms(),
            updated_at: now_ms(),
            track_ids: vec![],
        };
        let c = self.conn.lock().unwrap();
        c.execute(
            "INSERT INTO playlists (id,name,description,cover_url,source_url,is_smart,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,0,?6,?7)",
            params![p.id, p.name, p.description, p.cover_url, p.source_url, p.created_at, p.updated_at],
        )?;
        Ok(p)
    }

    pub fn upsert_playlist_meta(&self, p: &Playlist) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute(
            "INSERT INTO playlists (id,name,description,cover_url,source_url,is_smart,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, cover_url=excluded.cover_url,
             source_url=excluded.source_url, updated_at=excluded.updated_at",
            params![p.id, p.name, p.description, p.cover_url, p.source_url, p.is_smart as i64, p.created_at, p.updated_at],
        )?;
        Ok(())
    }

    pub fn rename_playlist(&self, id: &str, name: &str) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("UPDATE playlists SET name=?1, updated_at=?2 WHERE id=?3", params![name, now_ms(), id])?;
        Ok(())
    }

    pub fn delete_playlist(&self, id: &str) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("DELETE FROM playlists WHERE id=?1", [id])?;
        c.execute("DELETE FROM playlist_tracks WHERE playlist_id=?1", [id])?;
        c.execute(
            "INSERT OR REPLACE INTO sync_tombstones (entity_type,entity_id,account_id,deleted_at) VALUES ('playlist',?1,NULL,?2)",
            params![id, now_ms()],
        )?;
        Ok(())
    }

    pub fn add_tracks_to_playlist(&self, pid: &str, track_ids: &[String]) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        let mut pos: i64 = c
            .query_row("SELECT COALESCE(MAX(position),-1) FROM playlist_tracks WHERE playlist_id=?1", [pid], |r| r.get(0))?;
        for tid in track_ids {
            pos += 1;
            c.execute(
                "INSERT OR IGNORE INTO playlist_tracks (playlist_id,track_id,position,added_at) VALUES (?1,?2,?3,?4)",
                params![pid, tid, pos, now_ms()],
            )?;
            c.execute("UPDATE tracks SET in_library=1 WHERE id=?1", [tid])?;
        }
        c.execute("UPDATE playlists SET updated_at=?1 WHERE id=?2", params![now_ms(), pid])?;
        Ok(())
    }

    pub fn remove_track_from_playlist(&self, pid: &str, tid: &str) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("DELETE FROM playlist_tracks WHERE playlist_id=?1 AND track_id=?2", params![pid, tid])?;
        c.execute("UPDATE playlists SET updated_at=?1 WHERE id=?2", params![now_ms(), pid])?;
        Ok(())
    }

    pub fn get_playlist(&self, id: &str) -> anyhow::Result<Option<Playlist>> {
        let c = self.conn.lock().unwrap();
        let p = c
            .query_row(
                "SELECT id,name,description,cover_url,source_url,is_smart,created_at,updated_at FROM playlists WHERE id=?1",
                [id],
                row_playlist,
            )
            .optional()?;
        match p {
            None => Ok(None),
            Some(mut p) => {
                let mut s = c.prepare("SELECT track_id FROM playlist_tracks WHERE playlist_id=?1 ORDER BY position")?;
                p.track_ids = s.query_map([id], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
                Ok(Some(p))
            }
        }
    }

    pub fn list_playlists(&self) -> anyhow::Result<Vec<Playlist>> {
        let ids: Vec<String> = {
            let c = self.conn.lock().unwrap();
            let mut s = c.prepare("SELECT id FROM playlists ORDER BY created_at DESC")?;
            let v = s.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
            v
        };
        let mut out = vec![];
        for id in ids {
            if let Some(p) = self.get_playlist(&id)? {
                out.push(p);
            }
        }
        Ok(out)
    }

    pub fn playlist_tracks(&self, id: &str) -> anyhow::Result<Vec<Track>> {
        let c = self.conn.lock().unwrap();
        let cols = TRACK_COLS.split(',').map(|x| format!("t.{x}")).collect::<Vec<_>>().join(",");
        let mut s = c.prepare(&format!(
            "SELECT {cols} FROM playlist_tracks pt JOIN tracks t ON t.id=pt.track_id WHERE pt.playlist_id=?1 ORDER BY pt.position"
        ))?;
        let v = s.query_map([id], row_track)?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    // ---------- history & stats ----------
    pub fn record_play(&self, track_id: &str, listened_ms: i64) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute(
            "INSERT INTO play_history (id,track_id,played_at,duration_listened_ms) VALUES (?1,?2,?3,?4)",
            params![new_id(), track_id, now_ms(), listened_ms],
        )?;
        c.execute(
            "UPDATE tracks SET play_count=play_count+1, last_played_at=?1 WHERE id=?2",
            params![now_ms(), track_id],
        )?;
        Ok(())
    }

    pub fn list_play_history(&self, limit: i64) -> anyhow::Result<Vec<PlayHistoryEntry>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare(
            "SELECT track_id, duration_listened_ms, played_at FROM play_history ORDER BY played_at DESC LIMIT ?1",
        )?;
        let v = s
            .query_map([limit], |r| {
                Ok(PlayHistoryEntry {
                    track_id: r.get(0)?,
                    listened_ms: r.get(1)?,
                    played_at: r.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    pub fn merge_play_history(&self, entries: &[PlayHistoryEntry]) -> anyhow::Result<usize> {
        let c = self.conn.lock().unwrap();
        let mut inserted = 0usize;
        for h in entries {
            let exists: i64 = c.query_row(
                "SELECT COUNT(*) FROM play_history WHERE track_id=?1 AND played_at=?2",
                params![h.track_id, h.played_at],
                |r| r.get(0),
            )?;
            if exists == 0 {
                c.execute(
                    "INSERT INTO play_history (id,track_id,played_at,duration_listened_ms) VALUES (?1,?2,?3,?4)",
                    params![new_id(), h.track_id, h.played_at, h.listened_ms],
                )?;
                inserted += 1;
            }
        }
        Ok(inserted)
    }

    pub fn stats(&self) -> anyhow::Result<Stats> {
        let (total_ms, total_plays) = {
            let c = self.conn.lock().unwrap();
            c.query_row("SELECT COALESCE(SUM(duration_listened_ms),0), COUNT(*) FROM play_history", [], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
        };
        let top_tracks = self.most_played(10)?;
        let top_artists = {
            let c = self.conn.lock().unwrap();
            let mut s = c.prepare(
                "SELECT t.artist, COUNT(*) n FROM play_history h JOIN tracks t ON t.id=h.track_id GROUP BY t.artist ORDER BY n DESC LIMIT 10",
            )?;
            let v = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?.collect::<Result<Vec<_>, _>>()?;
            v
        };
        let recent = {
            let c = self.conn.lock().unwrap();
            let cols = TRACK_COLS.split(',').map(|x| format!("t.{x}")).collect::<Vec<_>>().join(",");
            let mut s = c.prepare(&format!(
                "SELECT {cols} FROM play_history h JOIN tracks t ON t.id=h.track_id ORDER BY h.played_at DESC LIMIT 20"
            ))?;
            let v = s.query_map([], row_track)?.collect::<Result<Vec<_>, _>>()?;
            v
        };
        Ok(Stats { total_ms, total_plays, top_tracks, top_artists, recent })
    }

    // ---------- lyrics ----------
    pub fn save_lyrics(&self, l: &LyricsRow) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute(
            "INSERT OR REPLACE INTO lyrics_cache (track_key,provider,synced_lrc,plain_lyrics,richsync_json,translated_lrc,language,is_instrumental,fetched_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![l.track_key, l.provider, l.synced_lrc, l.plain_lyrics, l.richsync_json, l.translated_lrc, l.language, l.is_instrumental as i64, now_ms()],
        )?;
        Ok(())
    }

    pub fn get_lyrics(&self, key: &str) -> anyhow::Result<Option<LyricsRow>> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row(
            "SELECT track_key,provider,synced_lrc,plain_lyrics,richsync_json,translated_lrc,language,is_instrumental FROM lyrics_cache WHERE track_key=?1",
            [key],
            |r| {
                Ok(LyricsRow {
                    track_key: r.get(0)?,
                    provider: r.get(1)?,
                    synced_lrc: r.get(2)?,
                    plain_lyrics: r.get(3)?,
                    richsync_json: r.get(4)?,
                    translated_lrc: r.get(5)?,
                    language: r.get(6)?,
                    is_instrumental: r.get::<_, i64>(7)? != 0,
                })
            },
        ).optional()?)
    }

    // ---------- sponsor ----------
    pub fn get_sponsor(&self, yt: &str) -> anyhow::Result<Option<String>> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row("SELECT segments_json FROM sponsor_cache WHERE youtube_id=?1", [yt], |r| r.get(0)).optional()?)
    }

    pub fn save_sponsor(&self, yt: &str, json: &str) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("INSERT OR REPLACE INTO sponsor_cache (youtube_id,segments_json,fetched_at) VALUES (?1,?2,?3)", params![yt, json, now_ms()])?;
        Ok(())
    }

    // ---------- settings ----------
    pub fn set_setting(&self, key: &str, value_json: &str) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("INSERT OR REPLACE INTO settings (key,value_json) VALUES (?1,?2)", params![key, value_json])?;
        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> anyhow::Result<Option<String>> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row("SELECT value_json FROM settings WHERE key=?1", [key], |r| r.get(0)).optional()?)
    }

    pub fn all_settings(&self) -> anyhow::Result<Vec<(String, String)>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare("SELECT key,value_json FROM settings")?;
        let v = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    // ---------- accounts ----------
    pub fn active_account(&self) -> anyhow::Result<Option<Account>> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row(
            "SELECT id,username,email,display_name,is_guest,sync_token,sync_server_url,created_at FROM accounts WHERE active=1 LIMIT 1",
            [],
            |r| {
                Ok(Account {
                    id: r.get(0)?,
                    username: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    email: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    display_name: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    is_guest: r.get::<_, i64>(4)? != 0,
                    sync_token: r.get(5)?,
                    sync_server_url: r.get(6)?,
                    created_at: r.get(7)?,
                })
            },
        ).optional()?)
    }

    pub fn set_active_account(&self, a: &Account, password_hash: Option<&str>) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("UPDATE accounts SET active=0", [])?;
        c.execute(
            "INSERT INTO accounts (id,username,email,display_name,password_hash,is_guest,sync_token,sync_server_url,active,created_at,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1,?9,?9)
             ON CONFLICT(id) DO UPDATE SET username=excluded.username,email=excluded.email,display_name=excluded.display_name,
             password_hash=COALESCE(excluded.password_hash,accounts.password_hash),is_guest=excluded.is_guest,sync_token=excluded.sync_token,
             sync_server_url=excluded.sync_server_url,active=1,updated_at=excluded.updated_at",
            params![a.id, a.username, a.email, a.display_name, password_hash, a.is_guest as i64, a.sync_token, a.sync_server_url, now_ms()],
        )?;
        Ok(())
    }

    pub fn local_account_by_login(&self, login: &str) -> anyhow::Result<Option<(Account, String)>> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row(
            "SELECT id,username,email,display_name,is_guest,sync_token,sync_server_url,created_at,COALESCE(password_hash,'') FROM accounts
             WHERE is_guest=0 AND (username=?1 OR email=?1) LIMIT 1",
            [login],
            |r| {
                Ok((
                    Account {
                        id: r.get(0)?,
                        username: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                        email: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                        display_name: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                        is_guest: false,
                        sync_token: r.get(5)?,
                        sync_server_url: r.get(6)?,
                        created_at: r.get(7)?,
                    },
                    r.get::<_, String>(8)?,
                ))
            },
        ).optional()?)
    }

    pub fn logout_account(&self) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("UPDATE accounts SET active=0", [])?;
        Ok(())
    }

    // ---------- sync helpers ----------
    pub fn tombstones(&self) -> anyhow::Result<Vec<(String, String, i64)>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare("SELECT entity_type,entity_id,deleted_at FROM sync_tombstones")?;
        let v = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    pub fn history_since(&self, since: i64) -> anyhow::Result<Vec<(String, String, i64, i64)>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare("SELECT id,track_id,played_at,duration_listened_ms FROM play_history WHERE played_at>?1")?;
        let v = s.query_map([since], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)))?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    pub fn insert_history_if_missing(&self, id: &str, track_id: &str, played_at: i64, ms: i64) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute(
            "INSERT OR IGNORE INTO play_history (id,track_id,played_at,duration_listened_ms) VALUES (?1,?2,?3,?4)",
            params![id, track_id, played_at, ms],
        )?;
        Ok(())
    }

    pub fn set_playlist_tracks(&self, pid: &str, ids: &[String]) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("DELETE FROM playlist_tracks WHERE playlist_id=?1", [pid])?;
        for (i, t) in ids.iter().enumerate() {
            c.execute(
                "INSERT OR IGNORE INTO playlist_tracks (playlist_id,track_id,position,added_at) VALUES (?1,?2,?3,?4)",
                params![pid, t, i as i64, now_ms()],
            )?;
        }
        Ok(())
    }

    pub fn remove_tombstone(&self, kind: &str, id: &str) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute("DELETE FROM sync_tombstones WHERE entity_type=?1 AND entity_id=?2", params![kind, id])?;
        Ok(())
    }

    // ---------- smart queue tiers & audio meta ----------
    pub fn list_artist_tiers(&self) -> anyhow::Result<Vec<ArtistTier>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare("SELECT artist_key,artist_name,tier,plays,skips,early_skips,updated_at FROM artist_tiers ORDER BY tier DESC, plays DESC")?;
        let v = s.query_map([], |r| {
            Ok(ArtistTier {
                artist_key: r.get(0)?,
                artist_name: r.get(1)?,
                tier: r.get(2)?,
                plays: r.get(3)?,
                skips: r.get(4)?,
                early_skips: r.get(5)?,
                updated_at: r.get(6)?,
            })
        })?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    pub fn update_artist_tier(&self, key: &str, name: &str, delta: f64, is_play: bool, is_skip: bool, is_early_skip: bool) -> anyhow::Result<f64> {
        let c = self.conn.lock().unwrap();
        let cur: f64 = c.query_row("SELECT tier FROM artist_tiers WHERE artist_key=?1", [key], |r| r.get(0)).optional()?.unwrap_or(5.0);
        let next = (cur + delta).clamp(1.0, 10.0);
        c.execute(
            "INSERT INTO artist_tiers (artist_key,artist_name,tier,plays,skips,early_skips,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(artist_key) DO UPDATE SET
               artist_name=excluded.artist_name,
               tier=?3,
               plays=artist_tiers.plays+?4,
               skips=artist_tiers.skips+?5,
               early_skips=artist_tiers.early_skips+?6,
               updated_at=?7",
            params![key, name, next, is_play as i64, is_skip as i64, is_early_skip as i64, now_ms()],
        )?;
        Ok(next)
    }

    pub fn get_track_meta(&self, track_id: &str) -> anyhow::Result<Option<TrackAudioMeta>> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row(
            "SELECT track_id,bpm,camelot_key,energy,gain FROM track_meta WHERE track_id=?1",
            [track_id],
            |r| Ok(TrackAudioMeta { track_id: r.get(0)?, bpm: r.get(1)?, camelot_key: r.get(2)?, energy: r.get(3)?, gain: r.get(4)? }),
        ).optional()?)
    }

    pub fn all_track_meta(&self) -> anyhow::Result<Vec<TrackAudioMeta>> {
        let c = self.conn.lock().unwrap();
        let mut s = c.prepare("SELECT track_id,bpm,camelot_key,energy,gain FROM track_meta")?;
        let v = s.query_map([], |r| {
            Ok(TrackAudioMeta { track_id: r.get(0)?, bpm: r.get(1)?, camelot_key: r.get(2)?, energy: r.get(3)?, gain: r.get(4)? })
        })?.collect::<Result<Vec<_>, _>>()?;
        Ok(v)
    }

    pub fn upsert_track_meta(&self, m: &TrackAudioMeta) -> anyhow::Result<()> {
        let c = self.conn.lock().unwrap();
        c.execute(
            "INSERT OR REPLACE INTO track_meta (track_id,bpm,camelot_key,energy,gain,updated_at) VALUES (?1,?2,?3,?4,?5,?6)",
            params![m.track_id, m.bpm, m.camelot_key, m.energy, m.gain, now_ms()],
        )?;
        Ok(())
    }
}
