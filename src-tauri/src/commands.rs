use crate::db::{new_id, now_ms, Account, PlayHistoryEntry, Playlist, Stats, Track};
use crate::lyrics::{self, LyricsResult};
use crate::media::{downloader, playlist_io, scanner, server as media_server};
use crate::sources::{self, OnlineTrack, PlaylistPreview};
use crate::state::AppState;
use crate::sync::{self, SyncReport};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

type St<'a> = State<'a, Arc<AppState>>;
type R<T> = Result<T, String>;

fn e<E: ToString>(x: E) -> String {
    x.to_string()
}

// ---------- library ----------
#[tauri::command]
pub fn get_media_server_url(st: St) -> String {
    format!("http://127.0.0.1:{}", st.media_port)
}

#[tauri::command]
pub fn list_tracks(st: St) -> R<Vec<Track>> { st.db.list_tracks().map_err(e) }

#[tauri::command]
pub fn favorite_tracks(st: St) -> R<Vec<Track>> { st.db.favorite_tracks().map_err(e) }

#[tauri::command]
pub fn most_played(st: St) -> R<Vec<Track>> { st.db.most_played(50).map_err(e) }

#[tauri::command]
pub fn recently_added(st: St) -> R<Vec<Track>> { st.db.recently_added(50).map_err(e) }

#[tauri::command]
pub fn delete_track(st: St, id: String, delete_file: bool) -> R<()> {
    if delete_file {
        if let Some(Track { local_path: Some(p), source_type, .. }) = st.db.get_track(&id).map_err(e)? {
            if source_type == "download" { let _ = std::fs::remove_file(&p); let _ = std::fs::remove_file(lyrics::sidecar_path(std::path::Path::new(&p))); }
        }
    }
    st.db.delete_track(&id).map_err(e)
}

#[tauri::command]
pub fn set_favorite(st: St, id: String, favorite: bool) -> R<()> {
    st.db.set_favorite(&id, favorite).map_err(e)?;
    if let Ok(Some(t)) = st.db.get_track(&id) {
        crate::smart_queue::record_favorite_signal(&st.db, &t, favorite);
    }
    Ok(())
}

// ---------- smart queue ----------
#[tauri::command]
pub fn record_listening_signal(st: St, track_id: String, listened_ms: i64, duration_ms: i64, skipped: bool) -> R<f64> {
    let t = st.db.get_track(&track_id).map_err(e)?.ok_or_else(|| "track not found".to_string())?;
    crate::smart_queue::record_listening_signal(&st.db, &t, listened_ms, duration_ms, skipped).map_err(e)
}

#[tauri::command]
pub fn list_artist_tiers(st: St) -> R<Vec<crate::db::ArtistTier>> {
    st.db.list_artist_tiers().map_err(e)
}

#[tauri::command]
pub async fn optimize_smart_queue(
    st: St<'_>,
    track_ids: Vec<String>,
    seed_id: Option<String>,
    mode: String,
    lock_count: usize,
) -> R<crate::smart_queue::SmartQueueResult> {
    let mut tracks = vec![];
    for id in &track_ids {
        if let Some(t) = st.db.get_track(id).map_err(e)? {
            tracks.push(t);
        }
    }
    let seed = match seed_id.as_deref() {
        Some(id) => st.db.get_track(id).map_err(e)?,
        None => None,
    };
    // Background BPM/key/energy enrichment for uncached tracks (8 concurrent for instant sonic beat-matching)
    if mode != "off" {
        use futures_util::StreamExt;
        if let Some(ref s_track) = seed {
            let _ = crate::smart_queue::enrich_track_meta(&st.http, &st.db, s_track).await;
        }
        let to_enrich: Vec<Track> = tracks
            .iter()
            .take(20)
            .filter(|t| st.db.get_track_meta(&t.id).ok().flatten().map(|m| m.bpm.is_none()).unwrap_or(true))
            .cloned()
            .collect();
        futures_util::stream::iter(to_enrich)
            .for_each_concurrent(8, |t| {
                let st = st.inner().clone();
                async move { let _ = crate::smart_queue::enrich_track_meta(&st.http, &st.db, &t).await; }
            })
            .await;
    }
    Ok(crate::smart_queue::optimize_queue(&st.db, &tracks, seed.as_ref(), &mode, lock_count))
}

#[tauri::command]
pub async fn build_smart_flow(
    st: St<'_>,
    seed_id: Option<String>,
    exclude_ids: Vec<String>,
    limit: usize,
) -> R<crate::smart_queue::SmartQueueResult> {
    let seed = match seed_id.as_deref() {
        Some(id) => st.db.get_track(id).map_err(e)?,
        None => None,
    };
    crate::smart_queue::build_smart_flow(st.inner(), seed.as_ref(), &exclude_ids, limit).await.map_err(e)
}

#[tauri::command]
pub fn record_play(st: St, id: String, listened_ms: i64) -> R<()> { st.db.record_play(&id, listened_ms).map_err(e) }

#[tauri::command]
pub fn stats(st: St) -> R<Stats> { st.db.stats().map_err(e) }

#[tauri::command]
pub fn list_playlists(st: St) -> R<Vec<Playlist>> { st.db.list_playlists().map_err(e) }

#[tauri::command]
pub fn playlist_tracks(st: St, id: String) -> R<Vec<Track>> { st.db.playlist_tracks(&id).map_err(e) }

#[tauri::command]
pub fn create_playlist(st: St, name: String) -> R<Playlist> { st.db.create_playlist(&name, "", None, None).map_err(e) }

#[tauri::command]
pub fn rename_playlist(st: St, id: String, name: String) -> R<()> { st.db.rename_playlist(&id, &name).map_err(e) }

#[tauri::command]
pub fn delete_playlist(st: St, id: String) -> R<()> { st.db.delete_playlist(&id).map_err(e) }

#[tauri::command]
pub fn add_to_playlist(st: St, playlist_id: String, track_ids: Vec<String>) -> R<()> { st.db.add_tracks_to_playlist(&playlist_id, &track_ids).map_err(e) }

#[tauri::command]
pub fn remove_from_playlist(st: St, playlist_id: String, track_id: String) -> R<()> { st.db.remove_track_from_playlist(&playlist_id, &track_id).map_err(e) }

#[tauri::command]
pub fn add_to_library(st: St, id: String) -> R<()> { st.db.set_in_library(&id).map_err(e) }

// ---------- settings ----------
#[tauri::command]
pub fn get_settings(st: St) -> R<HashMap<String, serde_json::Value>> {
    Ok(st.db.all_settings().map_err(e)?.into_iter().filter_map(|(k, v)| serde_json::from_str(&v).ok().map(|j| (k, j))).collect())
}

#[tauri::command]
pub fn set_setting(st: St, key: String, value: serde_json::Value) -> R<()> { st.db.set_setting(&key, &value.to_string()).map_err(e) }

#[tauri::command]
pub async fn scan_library(st: St<'_>, folders: Vec<String>) -> R<usize> {
    let db = st.db.clone();
    let art = st.artwork_dir();
    tauri::async_runtime::spawn_blocking(move || scanner::scan_folders(&db, &art, &folders)).await.map_err(e)
}

// ---------- online ----------
fn to_track(o: &OnlineTrack, in_library: bool) -> Track {
    Track {
        id: new_id(),
        title: o.title.clone(),
        artist: o.artist.clone(),
        album: o.album.clone(),
        duration_ms: o.duration_ms,
        source_type: o.source.clone(),
        source_id: Some(o.source_id.clone()),
        youtube_id: o.youtube_id.clone(),
        isrc: o.isrc.clone(),
        artwork_url: o.artwork_url.clone(),
        added_at: now_ms(),
        updated_at: now_ms(),
        in_library,
        ..Default::default()
    }
}

/// Find an existing track for an online item (so repeated imports don't duplicate) or create one.
fn upsert_online(st: &AppState, o: &OnlineTrack, in_library: bool) -> anyhow::Result<Track> {
    let existing = if let Some(y) = &o.youtube_id { st.db.find_track_by_youtube(y)? } else { st.db.find_track_by_source(&o.source, &o.source_id)? };
    if let Some(mut t) = existing {
        if in_library && !t.in_library { st.db.set_in_library(&t.id)?; t.in_library = true; }
        return Ok(t);
    }
    let t = to_track(o, in_library);
    st.db.upsert_track(&t)?;
    Ok(t)
}

#[tauri::command]
pub async fn search_online(st: St<'_>, query: String, source: String) -> R<Vec<OnlineTrack>> {
    sources::search_online(&st.http, &query, &source).await.map_err(e)
}

#[tauri::command]
pub async fn inspect_url(st: St<'_>, url: String) -> R<PlaylistPreview> {
    let creds = match (st.setting_string("spotifyClientId"), st.setting_string("spotifyClientSecret")) { (Some(a), Some(b)) => Some((a, b)), _ => None };
    sources::inspect_url(&st.http, &url, creds).await.map_err(e)
}

/// Pre-resolve and warm the audio stream cache for a track before `<audio>` loads it.
#[tauri::command]
pub async fn prepare_stream(st: St<'_>, id: String) -> R<Track> {
    let t = st.db.get_track(&id).map_err(e)?.ok_or_else(|| "track not found".to_string())?;
    if t.local_path.as_ref().map(|p| std::path::Path::new(p).exists()).unwrap_or(false) {
        return Ok(t);
    }
    st.resolve_stream(&t, false).await.map_err(e)?;
    st.db.get_track(&id).map_err(e)?.ok_or_else(|| "track not found".to_string())
}

/// Turn a search result into a (transient) track so it can be streamed.
#[tauri::command]
pub fn save_online_track(st: St, track: OnlineTrack) -> R<Track> { upsert_online(&st, &track, false).map_err(e) }

#[tauri::command]
pub fn import_playlist(app: AppHandle, st: St, preview: PlaylistPreview, download: bool) -> R<Playlist> {
    let p = st.db.create_playlist(&preview.title, &preview.description, preview.cover_url.clone(), Some(preview.source_url.clone())).map_err(e)?;
    let mut tracks = vec![];
    for o in &preview.tracks { tracks.push(upsert_online(&st, o, true).map_err(e)?); }
    let ids: Vec<String> = tracks.iter().map(|t| t.id.clone()).collect();
    st.db.add_tracks_to_playlist(&p.id, &ids).map_err(e)?;
    if download { downloader::download_tracks(app, st.inner().clone(), tracks); }
    st.db.get_playlist(&p.id).map_err(e)?.ok_or_else(|| "playlist missing".into())
}

#[tauri::command]
pub fn download_tracks(app: AppHandle, st: St, track_ids: Vec<String>) -> R<()> {
    let mut tracks = vec![];
    for id in track_ids {
        if let Some(t) = st.db.get_track(&id).map_err(e)? { st.db.set_in_library(&t.id).map_err(e)?; tracks.push(t); }
    }
    downloader::download_tracks(app, st.inner().clone(), tracks);
    Ok(())
}

#[tauri::command]
pub fn downloaded_tracks(st: St) -> R<Vec<Track>> { st.db.downloaded_tracks().map_err(e) }

#[tauri::command]
pub async fn related_tracks(st: St<'_>, track_id: String) -> R<Vec<Track>> {
    let t = st.db.get_track(&track_id).map_err(e)?.ok_or("track not found")?;
    let vid = match t.youtube_id.clone() {
        Some(v) => v,
        None => {
            let want = OnlineTrack { title: t.title.clone(), artist: t.artist.clone(), duration_ms: t.duration_ms, ..Default::default() };
            sources::match_track_to_stream(&st.http, &want).await.map_err(e)?.youtube_id.ok_or("no match")?
        }
    };
    let rel = sources::youtube::fetch_related_radio(&st.http, &vid).await.map_err(e)?;
    let mut out = vec![];
    for o in rel.iter().take(25) { out.push(upsert_online(&st, o, false).map_err(e)?); }
    Ok(out)
}

#[tauri::command]
pub async fn sponsor_segments(st: St<'_>, youtube_id: String) -> R<String> {
    if let Some(c) = st.db.get_sponsor(&youtube_id).map_err(e)? { return Ok(c); }
    let j = sources::sponsorblock::fetch(&st.http, &youtube_id).await.map_err(e)?;
    st.db.save_sponsor(&youtube_id, &j).map_err(e)?;
    Ok(j)
}

// ---------- lyrics ----------
#[tauri::command]
pub async fn get_lyrics(st: St<'_>, track_id: String, force: bool) -> R<Option<LyricsResult>> {
    let t = st.db.get_track(&track_id).map_err(e)?.ok_or("track not found")?;
    let prefer = st.setting_string("lyricsProvider").unwrap_or_else(|| "musixmatch".into());
    match lyrics::resolve(&st.db, &st.http, &st.mx, &t, &prefer, force).await {
        Ok(l) => Ok(Some(l)),
        Err(_) => Ok(None),
    }
}

/// Repair tracks whose artwork was mistakenly set to the playlist cover, and optionally refresh local cover files.
pub async fn repair_playlist_covers_inner(app: &AppHandle, st: &Arc<AppState>, playlist_id: &str) -> usize {
    let Ok(Some(pl)) = st.db.get_playlist(playlist_id) else { return 0 };
    let Ok(tracks) = st.db.playlist_tracks(playlist_id) else { return 0 };
    let pl_cover = pl.cover_url.clone();
    let mut targets = vec![];
    for t in tracks {
        let same_as_pl = pl_cover.is_some() && t.artwork_url == pl_cover;
        let missing = t.artwork_url.is_none() && t.artwork_local_path.is_none();
        if same_as_pl || missing {
            targets.push(t);
        }
    }
    if targets.is_empty() { return 0; }

    use futures_util::StreamExt;
    let fixed = std::sync::atomic::AtomicUsize::new(0);
    futures_util::stream::iter(targets)
        .for_each_concurrent(8, |mut t| {
            let st = st.clone();
            let app = app.clone();
            let fixed = &fixed;
            async move {
                let mut new_cover = None;
                if let Some(sid) = t.source_id.as_deref().filter(|s| s.len() == 22) {
                    new_cover = sources::spotify::fetch_track_cover(&st.http, sid).await;
                }
                if new_cover.is_none() {
                    let q = format!("{} {}", t.artist.split(',').next().unwrap_or(""), t.title);
                    if let Ok(cands) = sources::deezer::search(&st.http, &q).await {
                        new_cover = cands.first().and_then(|c| c.artwork_url.clone());
                    }
                }
                let Some(url) = new_cover else { return };
                t.artwork_url = Some(url.clone());
                // If track already had a cached local cover or audio file, replace with the real track cover!
                if t.artwork_local_path.is_some() || t.local_path.is_some() {
                    if let Ok(r) = st.http.get(&url).send().await {
                        if let Ok(bytes) = r.bytes().await {
                            if let Some(m) = crate::media::tags::sniff_mime(&bytes) {
                                let f = st.artwork_dir().join(format!("{}_track.{}", t.id, crate::media::tags::ext_for_mime(&m)));
                                if std::fs::write(&f, &bytes).is_ok() {
                                    t.artwork_local_path = Some(f.to_string_lossy().to_string());
                                }
                                if let Some(lp) = t.local_path.as_deref() {
                                    let p = std::path::Path::new(lp);
                                    if p.exists() {
                                        let _ = crate::media::tags::write_tags(p, &t, Some(&bytes));
                                    }
                                }
                            }
                        }
                    }
                }
                t.updated_at = now_ms();
                if st.db.upsert_track(&t).is_ok() {
                    let n = fixed.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                    if n % 5 == 0 {
                        let _ = app.emit("library-updated", ());
                    }
                }
            }
        })
        .await;
    let total = fixed.load(std::sync::atomic::Ordering::Relaxed);
    if total > 0 {
        let _ = app.emit("library-updated", ());
    }
    total
}

#[tauri::command]
pub async fn repair_playlist_covers(app: AppHandle, st: St<'_>, playlist_id: String) -> R<usize> {
    Ok(repair_playlist_covers_inner(&app, st.inner(), &playlist_id).await)
}

/// Match and cache (and embed if downloaded) lyrics for all tracks in a playlist.
#[tauri::command]
pub async fn match_playlist_lyrics(st: St<'_>, playlist_id: String) -> R<usize> {
    let tracks = st.db.playlist_tracks(&playlist_id).map_err(e)?;
    let prefer = st.setting_string("lyricsProvider").unwrap_or_else(|| "musixmatch".into());
    use futures_util::StreamExt;
    let matched = std::sync::atomic::AtomicUsize::new(0);
    futures_util::stream::iter(tracks)
        .for_each_concurrent(4, |t| {
            let st = st.inner().clone();
            let prefer = prefer.clone();
            let matched = &matched;
            async move {
                if let Ok(l) = lyrics::resolve(&st.db, &st.http, &st.mx, &t, &prefer, false).await {
                    if l.has_content() {
                        if let Some(lp) = t.local_path.as_deref() {
                            let p = std::path::Path::new(lp);
                            if p.exists() && !lyrics::sidecar_path(p).exists() {
                                let _ = lyrics::save_lyrics_for_track(p, &l);
                            }
                        }
                        matched.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    }
                }
            }
        })
        .await;
    Ok(matched.load(std::sync::atomic::Ordering::Relaxed))
}

/// Write lyrics (sidecar .lrc + embedded tag) for a track that is on disk.
#[tauri::command]
pub async fn save_lyrics_file(st: St<'_>, track_id: String) -> R<String> {
    let t = st.db.get_track(&track_id).map_err(e)?.ok_or("track not found")?;
    let path = t.local_path.clone().ok_or("track is not downloaded")?;
    let prefer = st.setting_string("lyricsProvider").unwrap_or_else(|| "musixmatch".into());
    let l = lyrics::resolve(&st.db, &st.http, &st.mx, &t, &prefer, false).await.map_err(e)?;
    lyrics::save_lyrics_for_track(std::path::Path::new(&path), &l).map_err(e)?;
    Ok(lyrics::sidecar_path(std::path::Path::new(&path)).to_string_lossy().to_string())
}

#[derive(serde::Serialize)]
pub struct Translated { original: String, translated: String }

#[tauri::command]
pub async fn get_lyrics_translation(st: St<'_>, track_id: String, lang: String) -> R<Vec<Translated>> {
    let t = st.db.get_track(&track_id).map_err(e)?.ok_or("track not found")?;
    let id = st.mx.find_track_id(&t.title, &t.artist, t.isrc.as_deref()).await.map_err(e)?;
    let v = st.mx.get_translation(&id, &lang).await.map_err(e)?;
    let body = lyrics::musicxmatch::check_response(&v).map_err(e)?;
    Ok(body["translations_list"]
        .as_array()
        .map(|a| a.iter().filter_map(|x| {
            let tr = &x["translation"];
            Some(Translated { original: tr["subtitle_matched_line"].as_str()?.to_string(), translated: tr["description"].as_str()?.to_string() })
        }).collect())
        .unwrap_or_default())
}

// ---------- playlist files ----------
#[tauri::command]
pub fn export_playlist(st: St, id: String, path: String) -> R<()> {
    let p = st.db.get_playlist(&id).map_err(e)?.ok_or("playlist not found")?;
    let tracks = st.db.playlist_tracks(&id).map_err(e)?;
    let text = if path.to_lowercase().ends_with(".json") { playlist_io::export_json(&p, &tracks).map_err(e)? } else { playlist_io::export_m3u8(&p.name, &tracks) };
    std::fs::write(path, text).map_err(e)
}

#[tauri::command]
pub fn import_playlist_file(st: St, path: String) -> R<Playlist> {
    let text = std::fs::read_to_string(&path).map_err(e)?;
    let stem = std::path::Path::new(&path).file_stem().and_then(|s| s.to_str()).unwrap_or("Imported").to_string();
    if path.to_lowercase().ends_with(".json") {
        let f = playlist_io::parse_json(&text).map_err(e)?;
        let p = st.db.create_playlist(&f.playlist.name, &f.playlist.description, f.playlist.cover_url.clone(), f.playlist.source_url.clone()).map_err(e)?;
        let mut ids = vec![];
        for mut t in f.tracks {
            t.in_library = true;
            if let Some(ex) = st.db.get_track(&t.id).map_err(e)? { ids.push(ex.id); continue; }
            ids.push(t.id.clone());
            st.db.upsert_track(&t).map_err(e)?;
        }
        st.db.add_tracks_to_playlist(&p.id, &ids).map_err(e)?;
        return st.db.get_playlist(&p.id).map_err(e)?.ok_or_else(|| "playlist missing".into());
    }
    let p = st.db.create_playlist(&stem, "", None, None).map_err(e)?;
    let mut ids = vec![];
    for en in playlist_io::parse_m3u8(&text) {
        let fp = std::path::Path::new(&en.path);
        if fp.exists() {
            if let Ok(t) = scanner::index_file(&st.db, &st.artwork_dir(), fp) { ids.push(t.id); }
        } else if let sources::Detected::YoutubeVideo(v) = sources::detect(&en.path) {
            let o = OnlineTrack { title: en.title.clone(), artist: en.artist.clone(), duration_ms: en.duration_s * 1000, source: "youtube".into(), source_id: v.clone(), youtube_id: Some(v), ..Default::default() };
            ids.push(upsert_online(&st, &o, true).map_err(e)?.id);
        }
    }
    st.db.add_tracks_to_playlist(&p.id, &ids).map_err(e)?;
    st.db.get_playlist(&p.id).map_err(e)?.ok_or_else(|| "playlist missing".into())
}

// ---------- accounts & sync ----------
#[tauri::command]
pub fn current_account(st: St) -> R<Option<Account>> { st.db.active_account().map_err(e) }

#[tauri::command]
pub fn continue_as_guest(st: St) -> R<Account> { sync::continue_as_guest(&st.db).map_err(e) }

#[tauri::command]
pub async fn register(st: St<'_>, server: String, username: String, email: String, password: String, display_name: String) -> R<Account> {
    sync::register(&st.db, &st.http, &server, &username, &email, &password, &display_name).await.map_err(e)
}

#[tauri::command]
pub async fn login(st: St<'_>, server: String, login: String, password: String) -> R<Account> {
    sync::login(&st.db, &st.http, &server, &login, &password).await.map_err(e)
}

#[tauri::command]
pub fn logout(st: St) -> R<()> { st.db.logout_account().map_err(e) }

#[tauri::command]
pub async fn sync_now(st: St<'_>) -> R<SyncReport> { sync::sync_now(&st.db, &st.http).await.map_err(e) }

fn lan_ip() -> String {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| { s.connect("8.8.8.8:80")?; s.local_addr() })
        .map(|a| a.ip().to_string())
        .unwrap_or_else(|_| "127.0.0.1".into())
}

#[tauri::command]
pub async fn host_lan_server(st: St<'_>, enable: bool) -> R<Option<String>> {
    if let Some(h) = st.lan_server.lock().unwrap().take() { h.abort(); }
    if !enable { return Ok(None); }
    let sdb = sync::server::ServerDb::open(Some(&st.app_dir.join("sync_server.db"))).map_err(e)?;
    let listener = tokio::net::TcpListener::bind("0.0.0.0:8787").await.map_err(|x| format!("cannot bind port 8787: {x}"))?;
    let app = sync::server::router(sdb);
    let h = tauri::async_runtime::spawn(async move { let _ = axum::serve(listener, app).await; });
    *st.lan_server.lock().unwrap() = Some(h);
    Ok(Some(format!("http://{}:8787", lan_ip())))
}

#[tauri::command]
pub fn lan_status(st: St) -> Option<String> {
    st.lan_server.lock().unwrap().as_ref().map(|_| format!("http://{}:8787", lan_ip()))
}

#[tauri::command]
pub fn list_play_history(st: St) -> R<Vec<PlayHistoryEntry>> {
    st.db.list_play_history(500).map_err(e)
}

#[tauri::command]
pub fn merge_play_history(st: St, entries: Vec<PlayHistoryEntry>) -> R<usize> {
    st.db.merge_play_history(&entries).map_err(e)
}

#[tauri::command]
pub async fn open_mini_player(app: AppHandle) -> R<()> {
    #[cfg(not(target_os = "android"))]
    {
        if let Some(w) = app.get_webview_window("miniplayer") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_always_on_top(true);
            let _ = w.set_focus();
            return Ok(());
        }
        let w = tauri::WebviewWindowBuilder::new(
            &app,
            "miniplayer",
            tauri::WebviewUrl::App("index.html".into()),
        )
        .title("Nyxorix Mini-Player")
        .inner_size(300.0, 300.0)
        .min_inner_size(200.0, 115.0)
        .decorations(false)
        .resizable(true)
        .always_on_top(true)
        .shadow(true)
        .background_color(tauri::window::Color(7, 9, 23, 255))
        .build()
        .map_err(e)?;
        let _ = w.set_decorations(false);
        let _ = w.set_always_on_top(true);
        let _ = w.set_focus();
    }
    #[cfg(target_os = "android")]
    let _ = app;
    Ok(())
}

#[tauri::command]
pub fn close_mini_player(app: AppHandle) -> R<()> {
    #[cfg(not(target_os = "android"))]
    if let Some(w) = app.get_webview_window("miniplayer") {
        let _ = w.close();
    }
    #[cfg(target_os = "android")]
    let _ = app;
    Ok(())
}

#[tauri::command]
pub fn focus_main_window(app: AppHandle) -> R<()> {
    #[cfg(not(target_os = "android"))]
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    #[cfg(target_os = "android")]
    let _ = app;
    Ok(())
}

#[tauri::command]
pub fn merge_cloud_snapshot(st: St, tracks: Vec<Track>, playlists: Vec<Playlist>) -> R<usize> {
    let mut merged = 0usize;
    for mut ct in tracks {
        if let Ok(Some(local)) = st.db.get_track(&ct.id) {
            // Preserve local offline file paths and metadata
            ct.local_path = local.local_path;
            ct.artwork_local_path = local.artwork_local_path;
            ct.bitrate_kbps = local.bitrate_kbps.or(ct.bitrate_kbps);
            ct.codec = local.codec.or(ct.codec);
            ct.file_size_bytes = local.file_size_bytes.or(ct.file_size_bytes);
            ct.play_count = local.play_count.max(ct.play_count);
            ct.in_library = local.in_library || ct.in_library;
            if local.updated_at > ct.updated_at {
                ct.is_favorite = local.is_favorite;
                ct.updated_at = local.updated_at;
            }
        }
        if st.db.upsert_track(&ct).is_ok() {
            merged += 1;
        }
    }
    for pl in playlists {
        let _ = st.db.upsert_playlist_meta(&pl);
        let _ = st.db.set_playlist_tracks(&pl.id, &pl.track_ids);
        merged += 1;
    }
    Ok(merged)
}

#[tauri::command]
pub async fn download_and_launch_update(st: St<'_>, url: String) -> R<()> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") {
        return Err("Update URL must use HTTPS".into());
    }
    #[cfg(target_os = "windows")]
    {
        let resp = st.http.get(trimmed).send().await.map_err(e)?;
        if !resp.status().is_success() {
            return Err(format!("Download failed (HTTP {})", resp.status()));
        }
        let bytes = resp.bytes().await.map_err(e)?;
        if bytes.len() < 1024 || &bytes[0..2] != b"MZ" {
            return Err("Downloaded file is not a valid Windows installer".into());
        }
        let dest = std::env::temp_dir().join("Nyxorix_Update_Setup.exe");
        std::fs::write(&dest, &bytes).map_err(e)?;
        std::process::Command::new(&dest).spawn().map_err(e)?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = st;
        Err("In-app installer launch is only supported on Windows desktop".into())
    }
}

pub fn media_router(st: Arc<AppState>) -> axum::Router { media_server::router(st) }
