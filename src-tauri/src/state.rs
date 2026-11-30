use crate::db::{Db, Track};
use crate::lyrics::musicxmatch::MusixMatchClient;
use crate::sources::{self, youtube, youtube::ResolvedStream, OnlineTrack};
use anyhow::{anyhow, Result};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub struct AppState {
    pub db: Arc<Db>,
    pub http: reqwest::Client,
    pub stream_http: reqwest::Client,
    pub mx: Arc<MusixMatchClient>,
    pub app_dir: PathBuf,
    pub media_port: u16,
    pub stream_cache: Mutex<HashMap<String, (ResolvedStream, Instant)>>,
    pub lan_server: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

pub fn build_http() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .cookie_store(true)
        .gzip(true)
        .build()
        .expect("http client")
}

/// Cookie-free HTTP client for InnerTube mobile player & googlevideo CDN requests
/// so web session cookies never taint stream URLs.
pub fn build_stream_http() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .cookie_store(false)
        .gzip(true)
        .build()
        .expect("stream http client")
}

impl AppState {
    pub fn artwork_dir(&self) -> PathBuf {
        let d = self.app_dir.join("artwork");
        let _ = std::fs::create_dir_all(&d);
        d
    }

    pub fn setting_string(&self, key: &str) -> Option<String> {
        self.db
            .get_setting(key)
            .ok()
            .flatten()
            .and_then(|j| serde_json::from_str::<serde_json::Value>(&j).ok())
            .and_then(|v| v.as_str().map(String::from))
    }

    pub fn download_dir(&self) -> PathBuf {
        if let Some(d) = self.setting_string("downloadDir").filter(|s| !s.is_empty()) {
            return PathBuf::from(d);
        }
        #[cfg(not(target_os = "android"))]
        if let Some(a) = dirs::audio_dir() {
            return a.join("SpotCopy");
        }
        self.app_dir.join("music")
    }

    /// Resolve a playable remote stream for a track (cached, auto-matching Spotify/Deezer tracks to YouTube).
    pub async fn resolve_stream(&self, track: &Track, prefer_taggable: bool) -> Result<ResolvedStream> {
        let cache_key = format!("{}:{}", track.id, prefer_taggable);
        if let Some((s, at)) = self.stream_cache.lock().unwrap().get(&cache_key) {
            if at.elapsed() < Duration::from_secs(3600) {
                return Ok(s.clone());
            }
        }
        let mut t = track.clone();
        let stream = match t.source_type.as_str() {
            "soundcloud" | "web" => {
                #[cfg(not(target_os = "android"))]
                {
                    let url = t.source_id.clone().ok_or_else(|| anyhow!("missing source url"))?;
                    youtube::resolve_with_ytdlp(&url).await?
                }
                #[cfg(target_os = "android")]
                {
                    return Err(anyhow!("this source is only supported on desktop"));
                }
            }
            _ => {
                if t.youtube_id.is_none() {
                    let want = OnlineTrack {
                        title: t.title.clone(),
                        artist: t.artist.clone(),
                        album: t.album.clone(),
                        duration_ms: t.duration_ms,
                        ..Default::default()
                    };
                    let m = sources::match_track_to_stream(&self.http, &want).await?;
                    t.youtube_id = m.youtube_id.clone();
                    if t.duration_ms == 0 { t.duration_ms = m.duration_ms; }
                    if t.artwork_url.is_none() { t.artwork_url = m.artwork_url.clone(); }
                    t.updated_at = crate::db::now_ms();
                    let _ = self.db.upsert_track(&t);
                }
                let vid = t.youtube_id.clone().ok_or_else(|| anyhow!("no youtube id"))?;
                youtube::resolve_audio_stream(&self.stream_http, &vid, prefer_taggable).await?
            }
        };
        self.stream_cache.lock().unwrap().insert(cache_key, (stream.clone(), Instant::now()));
        Ok(stream)
    }
}
