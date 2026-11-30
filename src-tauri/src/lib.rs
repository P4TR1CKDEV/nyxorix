pub mod commands;
pub mod db;
pub mod lyrics;
pub mod media;
pub mod smart_queue;
pub mod sources;
pub mod state;
pub mod sync;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_os::init())
        .setup(|app| {
            let app_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&app_dir)?;
            let db = Arc::new(db::Db::open(&app_dir.join("spotcopy.db"))?);
            let http = state::build_http();
            let stream_http = state::build_stream_http();
            let listener = tauri::async_runtime::block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))?;
            let port = listener.local_addr()?.port();
            let st = Arc::new(state::AppState {
                db,
                mx: Arc::new(lyrics::musicxmatch::MusixMatchClient::new(http.clone())),
                http,
                stream_http,
                app_dir,
                media_port: port,
                stream_cache: Mutex::new(HashMap::new()),
                lan_server: Mutex::new(None),
            });
            let router = media::server::router(st.clone());
            tauri::async_runtime::spawn(async move {
                let _ = axum::serve(listener, router).await;
            });
            let st_bg = st.clone();
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(pls) = st_bg.db.list_playlists() {
                    for p in pls {
                        commands::repair_playlist_covers_inner(&app_handle, &st_bg, &p.id).await;
                    }
                }
            });
            app.manage(st);
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(not(target_os = "android"))]
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { .. } = event {
                    if let Some(mini) = window.app_handle().get_webview_window("miniplayer") {
                        let _ = mini.close();
                    }
                }
            }
            #[cfg(target_os = "android")]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_media_server_url,
            commands::list_tracks,
            commands::favorite_tracks,
            commands::most_played,
            commands::recently_added,
            commands::delete_track,
            commands::set_favorite,
            commands::record_listening_signal,
            commands::list_artist_tiers,
            commands::optimize_smart_queue,
            commands::build_smart_flow,
            commands::record_play,
            commands::stats,
            commands::list_playlists,
            commands::playlist_tracks,
            commands::create_playlist,
            commands::rename_playlist,
            commands::delete_playlist,
            commands::add_to_playlist,
            commands::remove_from_playlist,
            commands::add_to_library,
            commands::get_settings,
            commands::set_setting,
            commands::scan_library,
            commands::search_online,
            commands::inspect_url,
            commands::prepare_stream,
            commands::save_online_track,
            commands::import_playlist,
            commands::download_tracks,
            commands::downloaded_tracks,
            commands::related_tracks,
            commands::sponsor_segments,
            commands::get_lyrics,
            commands::repair_playlist_covers,
            commands::match_playlist_lyrics,
            commands::save_lyrics_file,
            commands::get_lyrics_translation,
            commands::export_playlist,
            commands::import_playlist_file,
            commands::current_account,
            commands::continue_as_guest,
            commands::register,
            commands::login,
            commands::logout,
            commands::sync_now,
            commands::host_lan_server,
            commands::lan_status,
            commands::list_play_history,
            commands::merge_play_history,
            commands::open_mini_player,
            commands::close_mini_player,
            commands::focus_main_window,
            commands::merge_cloud_snapshot,
            commands::download_and_launch_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Nyxorix");
}
