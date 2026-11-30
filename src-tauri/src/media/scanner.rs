use crate::db::{new_id, now_ms, Db, Track};
use lofty::file::AudioFile;
use lofty::prelude::*;
use sha1::{Digest, Sha1};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

pub const EXTS: [&str; 8] = ["mp3", "m4a", "flac", "ogg", "opus", "wav", "aac", "webm"];

pub fn is_audio(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).map(|e| EXTS.contains(&e.to_lowercase().as_str())).unwrap_or(false)
}

fn path_id(path: &str) -> String {
    let mut h = Sha1::new();
    h.update(path.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Read tags + properties of one file and upsert it into the DB.
pub fn index_file(db: &Db, artwork_dir: &Path, path: &Path) -> anyhow::Result<Track> {
    let ps = path.to_string_lossy().to_string();
    let existing = db.find_track_by_path(&ps)?;
    let id = existing.as_ref().map(|t| t.id.clone()).unwrap_or_else(|| path_id(&ps));
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Unknown").to_string();
    let meta = std::fs::metadata(path)?;

    let mut title = stem.clone();
    let mut artist = String::new();
    let mut album = String::new();
    let mut duration_ms = 0;
    let mut bitrate = None;
    let mut art_path: Option<String> = None;

    if let Ok(tf) = lofty::read_from_path(path) {
        duration_ms = tf.properties().duration().as_millis() as i64;
        bitrate = tf.properties().audio_bitrate().map(|b| b as i64);
        if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
            if let Some(t) = tag.title() { if !t.is_empty() { title = t.to_string(); } }
            artist = tag.artist().map(|s| s.to_string()).unwrap_or_default();
            album = tag.album().map(|s| s.to_string()).unwrap_or_default();
            if let Some(pic) = tag.pictures().first() {
                let ext = super::tags::ext_for_mime(pic.mime_type().unwrap_or(&lofty::picture::MimeType::Jpeg));
                let f = artwork_dir.join(format!("{id}.{ext}"));
                if std::fs::write(&f, pic.data()).is_ok() { art_path = Some(f.to_string_lossy().to_string()); }
            }
        }
    }
    if artist.is_empty() {
        // "Artist - Title" filenames
        if let Some((a, t)) = stem.split_once(" - ") { artist = a.trim().into(); if title == stem { title = t.trim().into(); } }
    }
    if art_path.is_none() {
        for n in ["cover.jpg", "folder.jpg", "cover.png", "folder.png"] {
            if let Some(p) = path.parent().map(|d| d.join(n)).filter(|p| p.exists()) {
                // copy into the artwork dir so the media server can serve it
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("jpg");
                let dest = artwork_dir.join(format!("{id}.{ext}"));
                if std::fs::copy(&p, &dest).is_ok() { art_path = Some(dest.to_string_lossy().to_string()); }
                break;
            }
        }
    }
    let codec = path.extension().and_then(|e| e.to_str()).map(|e| e.to_lowercase());
    let t = Track {
        id: id.clone(),
        title,
        artist: if artist.is_empty() { "Unknown Artist".into() } else { artist },
        album,
        duration_ms,
        source_type: existing.as_ref().map(|t| t.source_type.clone()).unwrap_or_else(|| "local".into()),
        source_id: existing.as_ref().and_then(|t| t.source_id.clone()),
        youtube_id: existing.as_ref().and_then(|t| t.youtube_id.clone()),
        isrc: existing.as_ref().and_then(|t| t.isrc.clone()),
        local_path: Some(ps),
        artwork_url: existing.as_ref().and_then(|t| t.artwork_url.clone()),
        artwork_local_path: art_path,
        bitrate_kbps: bitrate,
        codec,
        file_size_bytes: Some(meta.len() as i64),
        is_favorite: existing.as_ref().map(|t| t.is_favorite).unwrap_or(false),
        play_count: existing.as_ref().map(|t| t.play_count).unwrap_or(0),
        last_played_at: existing.as_ref().and_then(|t| t.last_played_at),
        added_at: existing.as_ref().map(|t| t.added_at).unwrap_or_else(now_ms),
        updated_at: now_ms(),
        in_library: true,
    };
    db.upsert_track(&t)?;
    Ok(t)
}

/// Scan folders recursively; returns the number of indexed files.
pub fn scan_folders(db: &Db, artwork_dir: &Path, folders: &[String]) -> usize {
    let mut n = 0;
    for f in folders {
        for e in WalkDir::new(f).follow_links(true).into_iter().filter_map(|e| e.ok()) {
            if e.file_type().is_file() && is_audio(e.path()) {
                if index_file(db, artwork_dir, e.path()).is_ok() { n += 1; }
            }
        }
    }
    n
}

pub fn unique_id() -> String { new_id() }

pub fn _unused(_: PathBuf) {}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_audio_and_ids() {
        assert!(is_audio(Path::new("a/b.MP3")));
        assert!(!is_audio(Path::new("a/b.txt")));
        assert_eq!(path_id("x"), path_id("x"));
        assert_ne!(path_id("x"), path_id("y"));
    }

    #[test]
    fn indexes_untagged_file_by_name() {
        let dir = std::env::temp_dir().join(format!("spotcopy_scan_{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Adele - Skyfall.mp3"), b"junk").unwrap();
        let db = Db::open_memory().unwrap();
        let n = scan_folders(&db, &dir, &[dir.to_string_lossy().to_string()]);
        assert_eq!(n, 1);
        let t = &db.list_tracks().unwrap()[0];
        assert_eq!(t.artist, "Adele");
        assert_eq!(t.title, "Skyfall");
        let _ = std::fs::remove_dir_all(dir);
    }
}
