pub mod lrclib;
pub mod musicxmatch;

use crate::db::{Db, LyricsRow, Track};
use anyhow::{anyhow, Result};
use lofty::config::WriteOptions;
use lofty::prelude::*;
use lofty::tag::{ItemKey, Tag};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LyricsResult {
    pub provider: String,
    pub synced_lrc: Option<String>,
    pub plain_lyrics: Option<String>,
    pub richsync_json: Option<String>,
    pub translated_lrc: Option<String>,
    pub language: Option<String>,
    pub is_instrumental: bool,
}

impl LyricsResult {
    pub fn has_content(&self) -> bool {
        self.synced_lrc.is_some() || self.plain_lyrics.is_some() || self.richsync_json.is_some() || self.is_instrumental
    }
}

pub fn track_key(artist: &str, title: &str) -> String {
    format!("{}|{}", artist.trim().to_lowercase(), title.trim().to_lowercase())
}

pub fn sidecar_path(audio: &Path) -> PathBuf {
    audio.with_extension("lrc")
}

pub fn looks_synced(s: &str) -> bool {
    regex::Regex::new(r"\[\d{1,2}:\d{2}(\.\d{1,3})?\]").unwrap().is_match(s)
}

fn to_row(key: &str, r: &LyricsResult) -> LyricsRow {
    LyricsRow {
        track_key: key.into(),
        provider: r.provider.clone(),
        synced_lrc: r.synced_lrc.clone(),
        plain_lyrics: r.plain_lyrics.clone(),
        richsync_json: r.richsync_json.clone(),
        translated_lrc: r.translated_lrc.clone(),
        language: r.language.clone(),
        is_instrumental: r.is_instrumental,
    }
}

fn from_row(r: LyricsRow) -> LyricsResult {
    LyricsResult {
        provider: r.provider,
        synced_lrc: r.synced_lrc,
        plain_lyrics: r.plain_lyrics,
        richsync_json: r.richsync_json,
        translated_lrc: r.translated_lrc,
        language: r.language,
        is_instrumental: r.is_instrumental,
    }
}

pub fn read_sidecar(audio: &Path) -> Option<LyricsResult> {
    let txt = std::fs::read_to_string(sidecar_path(audio)).ok()?;
    if txt.trim().is_empty() { return None; }
    let mut r = LyricsResult { provider: "sidecar".into(), ..Default::default() };
    if looks_synced(&txt) { r.synced_lrc = Some(txt) } else { r.plain_lyrics = Some(txt) }
    Some(r)
}

pub fn read_embedded(audio: &Path) -> Option<LyricsResult> {
    let tf = lofty::read_from_path(audio).ok()?;
    let tag = tf.primary_tag().or_else(|| tf.first_tag())?;
    let txt = tag.get_string(&ItemKey::Lyrics)?.to_string();
    if txt.trim().is_empty() { return None; }
    let mut r = LyricsResult { provider: "embedded".into(), ..Default::default() };
    if looks_synced(&txt) { r.synced_lrc = Some(txt) } else { r.plain_lyrics = Some(txt) }
    Some(r)
}

/// Write `<stem>.lrc` and embed lyrics into audio tags.
pub fn save_lyrics_for_track(audio: &Path, l: &LyricsResult) -> Result<()> {
    let text = l.synced_lrc.clone().or_else(|| l.plain_lyrics.clone()).ok_or_else(|| anyhow!("no lyrics"))?;
    std::fs::write(sidecar_path(audio), &text)?;
    // Embedding is best-effort (e.g. some containers like webm are unsupported by lofty).
    if let Ok(mut tf) = lofty::read_from_path(audio) {
        let tag_type = tf.primary_tag_type();
        if tf.primary_tag().is_none() {
            tf.insert_tag(Tag::new(tag_type));
        }
        if let Some(tag) = tf.primary_tag_mut() {
            tag.insert_text(ItemKey::Lyrics, text);
            let _ = tag.save_to_path(audio, WriteOptions::default());
        }
    }
    Ok(())
}

pub async fn fetch_online(
    http: &reqwest::Client,
    mx: &musicxmatch::MusixMatchClient,
    t: &Track,
    prefer: &str,
) -> Result<LyricsResult> {
    let dur = if t.duration_ms > 0 { Some(t.duration_ms / 1000) } else { None };
    let try_mx = async {
        let id = mx.find_track_id(&t.title, &t.artist, t.isrc.as_deref()).await?;
        let mut r = LyricsResult { provider: "musixmatch".into(), ..Default::default() };
        if let Ok(v) = mx.get_track_richsync(&id).await {
            if let Ok(b) = musicxmatch::check_response(&v) {
                if let Some(rs) = b["richsync"]["richsync_body"].as_str() {
                    r.synced_lrc = musicxmatch::richsync_to_lrc(rs);
                    r.richsync_json = Some(rs.to_string());
                }
            }
        }
        if r.synced_lrc.is_none() {
            if let Ok(v) = mx.get_track_subtitle(&id).await {
                if let Ok(b) = musicxmatch::check_response(&v) {
                    if let Some(s) = b["subtitle"]["subtitle_body"].as_str().filter(|s| !s.is_empty()) {
                        r.synced_lrc = Some(s.to_string());
                    }
                }
            }
        }
        if let Ok(v) = mx.get_track_lyrics(&id).await {
            if let Ok(b) = musicxmatch::check_response(&v) {
                if let Some(s) = b["lyrics"]["lyrics_body"].as_str().filter(|s| !s.is_empty()) {
                    // strip trailing Musixmatch disclaimer
                    let s = s.split("\n*******").next().unwrap_or(s).trim().to_string();
                    r.plain_lyrics = Some(s);
                }
                r.is_instrumental = b["lyrics"]["instrumental"].as_i64().unwrap_or(0) == 1;
                r.language = b["lyrics"]["lyrics_language"].as_str().map(String::from);
            }
        }
        if r.has_content() { Ok(r) } else { Err(anyhow!("musixmatch had nothing")) }
    };
    let try_lrclib = async {
        let r = lrclib::get_lyrics(http, &t.title, &t.artist, &t.album, dur).await?;
        let out = LyricsResult {
            provider: "lrclib".into(),
            synced_lrc: r.synced,
            plain_lyrics: r.plain,
            is_instrumental: r.instrumental,
            ..Default::default()
        };
        if out.has_content() { Ok(out) } else { Err(anyhow!("lrclib had nothing")) }
    };
    if prefer == "lrclib" {
        match try_lrclib.await { Ok(r) => Ok(r), Err(_) => try_mx.await }
    } else {
        match try_mx.await { Ok(r) => Ok(r), Err(_) => try_lrclib.await }
    }
}

/// Resolution order: sidecar → embedded → cache → Musixmatch → LRCLIB.
pub async fn resolve(
    db: &Db,
    http: &reqwest::Client,
    mx: &musicxmatch::MusixMatchClient,
    t: &Track,
    prefer: &str,
    force_online: bool,
) -> Result<LyricsResult> {
    let key = track_key(&t.artist, &t.title);
    if !force_online {
        if let Some(p) = t.local_path.as_deref().map(Path::new) {
            if let Some(r) = read_sidecar(p) { return Ok(r); }
            if let Some(r) = read_embedded(p) { return Ok(r); }
        }
        if let Some(row) = db.get_lyrics(&key)? { return Ok(from_row(row)); }
    }
    let r = fetch_online(http, mx, t, prefer).await?;
    db.save_lyrics(&to_row(&key, &r))?;
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sync_detection_and_keys() {
        assert!(looks_synced("[00:12.34] hi"));
        assert!(!looks_synced("just text"));
        assert_eq!(track_key(" Adele ", "Skyfall"), "adele|skyfall");
        assert_eq!(sidecar_path(Path::new("a/b.mp3")), PathBuf::from("a/b.lrc"));
    }

    #[test]
    fn sidecar_roundtrip() {
        let dir = std::env::temp_dir().join(format!("spotcopy_t_{}", crate::db::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let audio = dir.join("x.mp3");
        std::fs::write(&audio, b"not audio").unwrap();
        let l = LyricsResult { synced_lrc: Some("[00:01.00]hey".into()), ..Default::default() };
        save_lyrics_for_track(&audio, &l).unwrap();
        let r = read_sidecar(&audio).unwrap();
        assert_eq!(r.synced_lrc.as_deref(), Some("[00:01.00]hey"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
