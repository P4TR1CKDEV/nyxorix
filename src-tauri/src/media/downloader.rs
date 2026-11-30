use crate::db::{now_ms, Track};
use crate::lyrics;
use crate::media::tags;
use crate::state::AppState;
use anyhow::{anyhow, Result};
use futures_util::StreamExt;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;
use tokio::sync::Semaphore;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadEvent {
    pub track_id: String,
    pub stage: String,
    pub progress: f64,
    pub message: Option<String>,
    pub quality: Option<String>,
    pub lyrics: Option<String>,
}

pub fn sanitize(s: &str) -> String {
    let bad = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
    let c: String = s.chars().map(|c| if bad.contains(&c) || c.is_control() { '_' } else { c }).collect();
    c.trim().trim_end_matches('.').chars().take(120).collect()
}

pub fn target_path(dir: &std::path::Path, artist: &str, title: &str, ext: &str) -> PathBuf {
    let name = if artist.is_empty() { sanitize(title) } else { format!("{} - {}", sanitize(artist), sanitize(title)) };
    dir.join(format!("{name}.{ext}"))
}

fn emit(app: &AppHandle, ev: DownloadEvent) {
    let _ = app.emit("download-progress", ev);
}

async fn download_one(app: &AppHandle, st: &Arc<AppState>, track: Track) -> Result<()> {
    let id = track.id.clone();
    let ev = |stage: &str, progress: f64| DownloadEvent { track_id: id.clone(), stage: stage.into(), progress, message: None, quality: None, lyrics: None };
    emit(app, ev("resolving", 0.0));
    let stream = st.resolve_stream(&track, true).await?;
    // refresh track (resolve may have matched a youtube id / metadata)
    let track = st.db.get_track(&id)?.unwrap_or(track);
    let dir = st.download_dir();
    std::fs::create_dir_all(&dir)?;
    let path = target_path(&dir, &track.artist, &track.title, &stream.ext);

    // 512 KB chunked download (avoids YouTube CDN per-request throttling & open-range 403s)
    let dl_res: Result<()> = async {
        let mut file = tokio::fs::File::create(&path).await?;
        let mut done: u64 = 0;
        let total = stream.content_length.map(|t| t as u64);
        const CHUNK: u64 = 512 * 1024;
        let mut last_emit = 0.0;
        loop {
            let range = match total {
                Some(t) => {
                    if done >= t { break; }
                    format!("bytes={}-{}", done, (done + CHUNK - 1).min(t - 1))
                }
                None => format!("bytes={}-{}", done, done + CHUNK - 1),
            };
            let resp = st
                .stream_http
                .get(&stream.url)
                .header("User-Agent", &stream.user_agent)
                .header("Range", range)
                .timeout(std::time::Duration::from_secs(60))
                .send()
                .await?;
            if !resp.status().is_success() { return Err(anyhow!("download failed: HTTP {}", resp.status())); }
            let mut body = resp.bytes_stream();
            let before = done;
            while let Some(chunk) = body.next().await {
                let c = chunk?;
                file.write_all(&c).await?;
                done += c.len() as u64;
                if let Some(t) = total {
                    let p = done as f64 / t as f64;
                    if p - last_emit > 0.02 { last_emit = p; emit(app, ev("downloading", p * 0.9)); }
                }
            }
            if done == before || (total.is_none() && (done - before) < CHUNK) { break; }
        }
        file.flush().await?;
        Ok(())
    }.await;
    if let Err(err) = dl_res {
        let _ = tokio::fs::remove_file(&path).await;
        return Err(err);
    }

    // artwork
    emit(app, ev("tagging", 0.92));
    let mut cover: Option<Vec<u8>> = None;
    if let Some(url) = track.artwork_url.as_ref() {
        if let Ok(r) = st.http.get(url).send().await {
            if let Ok(b) = r.bytes().await { cover = Some(b.to_vec()); }
        }
    }
    let mut art_path = track.artwork_local_path.clone();
    if let Some(data) = cover.as_ref() {
        if let Some(m) = tags::sniff_mime(data) {
            let f = st.artwork_dir().join(format!("{}.{}", track.id, tags::ext_for_mime(&m)));
            if std::fs::write(&f, data).is_ok() { art_path = Some(f.to_string_lossy().to_string()); }
        }
    }
    let _ = tags::write_tags(&path, &track, cover.as_deref());

    // lyrics
    emit(app, ev("lyrics", 0.95));
    let prefer = st.setting_string("lyricsProvider").unwrap_or_else(|| "musixmatch".into());
    let mut lyric_kind = None;
    if let Ok(l) = lyrics::fetch_online(&st.http, &st.mx, &track, &prefer).await {
        if l.synced_lrc.is_some() || l.plain_lyrics.is_some() {
            if lyrics::save_lyrics_for_track(&path, &l).is_ok() {
                lyric_kind = Some(if l.synced_lrc.is_some() { "synced" } else { "plain" }.to_string());
            }
            let key = lyrics::track_key(&track.artist, &track.title);
            let _ = st.db.save_lyrics(&crate::db::LyricsRow {
                track_key: key,
                provider: l.provider.clone(),
                synced_lrc: l.synced_lrc.clone(),
                plain_lyrics: l.plain_lyrics.clone(),
                richsync_json: l.richsync_json.clone(),
                translated_lrc: None,
                language: l.language.clone(),
                is_instrumental: l.is_instrumental,
            });
        }
    }

    let size = std::fs::metadata(&path).map(|m| m.len() as i64).ok();
    let mut t = track.clone();
    t.local_path = Some(path.to_string_lossy().to_string());
    t.artwork_local_path = art_path;
    t.source_type = "download".into();
    t.bitrate_kbps = Some(stream.bitrate_kbps);
    t.codec = Some(if stream.codec.is_empty() { stream.ext.clone() } else { stream.codec.clone() });
    t.file_size_bytes = size;
    t.in_library = true;
    t.updated_at = now_ms();
    st.db.upsert_track(&t)?;
    let mut done_ev = ev("done", 1.0);
    done_ev.quality = Some(format!("{} kbps {}", stream.bitrate_kbps, stream.ext.to_uppercase()));
    done_ev.lyrics = lyric_kind;
    emit(app, done_ev);
    Ok(())
}

/// Download many tracks with bounded concurrency; progress is emitted as `download-progress` events.
pub fn download_tracks(app: AppHandle, st: Arc<AppState>, tracks: Vec<Track>) {
    let sem = Arc::new(Semaphore::new(3));
    for t in tracks {
        if t.local_path.as_ref().map(|p| std::path::Path::new(p).exists()).unwrap_or(false) && t.source_type != "youtube" {
            continue; // already on disk
        }
        let (app, st, sem) = (app.clone(), st.clone(), sem.clone());
        tauri::async_runtime::spawn(async move {
            let _permit = sem.acquire().await;
            let id = t.id.clone();
            emit(&app, DownloadEvent { track_id: id.clone(), stage: "queued".into(), progress: 0.0, message: None, quality: None, lyrics: None });
            if let Err(e) = download_one(&app, &st, t).await {
                emit(&app, DownloadEvent { track_id: id, stage: "error".into(), progress: 0.0, message: Some(e.to_string()), quality: None, lyrics: None });
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names() {
        assert_eq!(sanitize("AC/DC: Back?"), "AC_DC_ Back_");
        let p = target_path(std::path::Path::new("d"), "Adele", "Skyfall", "m4a");
        assert!(p.to_string_lossy().ends_with("Adele - Skyfall.m4a"));
    }
}
