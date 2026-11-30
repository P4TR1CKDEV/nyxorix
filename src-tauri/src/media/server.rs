use crate::state::AppState;
use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use futures_util::StreamExt;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;
use tower_http::cors::CorsLayer;

pub fn mime_for(path: &str) -> &'static str {
    match path.rsplit('.').next().map(|e| e.to_lowercase()).as_deref() {
        Some("mp3") => "audio/mpeg",
        Some("m4a") | Some("aac") => "audio/mp4",
        Some("flac") => "audio/flac",
        Some("ogg") | Some("opus") => "audio/ogg",
        Some("wav") => "audio/wav",
        Some("webm") => "audio/webm",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("png") => "image/png",
        _ => "application/octet-stream",
    }
}

/// Parse a single `bytes=a-b` range. Returns inclusive (start, end).
pub fn parse_range(h: &str, len: u64) -> Option<(u64, u64)> {
    let r = h.strip_prefix("bytes=")?;
    let (a, b) = r.split_once('-')?;
    if len == 0 { return None; }
    if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        return Some((len.saturating_sub(n), len - 1));
    }
    let start: u64 = a.parse().ok()?;
    let end: u64 = if b.is_empty() { len - 1 } else { b.parse::<u64>().ok()?.min(len - 1) };
    if start > end || start >= len { return None; }
    Some((start, end))
}

async fn serve_file(path: &str, headers: &HeaderMap) -> Response {
    let Ok(mut f) = tokio::fs::File::open(path).await else { return StatusCode::NOT_FOUND.into_response() };
    let Ok(meta) = f.metadata().await else { return StatusCode::NOT_FOUND.into_response() };
    let len = meta.len();
    let ct = mime_for(path);
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(|v| parse_range(v, len));
    match range {
        Some((s, e)) => {
            if f.seek(std::io::SeekFrom::Start(s)).await.is_err() { return StatusCode::INTERNAL_SERVER_ERROR.into_response(); }
            let body = Body::from_stream(ReaderStream::new(f.take(e - s + 1)));
            Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, ct)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, e - s + 1)
                .header(header::CONTENT_RANGE, format!("bytes {s}-{e}/{len}"))
                .body(body)
                .unwrap()
        }
        None => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, ct)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, len)
            .body(Body::from_stream(ReaderStream::new(f)))
            .unwrap(),
    }
}

async fn stream_local(State(st): State<Arc<AppState>>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    match st.db.get_track(&id).ok().flatten().and_then(|t| t.local_path) {
        Some(p) => serve_file(&p, &headers).await,
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Build a closed `bytes=start-end` header for googlevideo CDN (which rejects or throttles open `bytes=0-`).
pub fn build_upstream_range(client_range: Option<&str>, total_len: Option<i64>) -> String {
    const MAX_CHUNK: u64 = 512 * 1024;
    if let Some(total) = total_len.filter(|&t| t > 0).map(|t| t as u64) {
        if let Some((start, req_end)) = client_range.and_then(|r| parse_range(r, total)) {
            let end = req_end.min(start + MAX_CHUNK - 1).min(total - 1);
            return format!("bytes={start}-{end}");
        }
        let end = (MAX_CHUNK - 1).min(total - 1);
        return format!("bytes=0-{end}");
    }
    client_range.unwrap_or("bytes=0-524287").to_string()
}

async fn stream_online(State(st): State<Arc<AppState>>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    let Ok(Some(track)) = st.db.get_track(&id) else { return StatusCode::NOT_FOUND.into_response() };
    if let Some(p) = track.local_path.as_ref().filter(|p| std::path::Path::new(p).exists()) {
        return serve_file(p, &headers).await;
    }
    let stream = match st.resolve_stream(&track, false).await {
        Ok(s) => s,
        Err(e) => return (StatusCode::BAD_GATEWAY, e.to_string()).into_response(),
    };
    let client_range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let range = build_upstream_range(client_range, stream.content_length);
    let send = |url: String, ua: String, range: String| {
        st.stream_http
            .get(url)
            .header("User-Agent", ua)
            .header("Range", range)
            .timeout(std::time::Duration::from_secs(60))
            .send()
    };
    let mut resp = match send(stream.url.clone(), stream.user_agent.clone(), range.clone()).await {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY, e.to_string()).into_response(),
    };
    if resp.status().as_u16() == 403 {
        // stale URL: drop cache entry and retry once
        st.stream_cache.lock().unwrap().remove(&format!("{}:false", track.id));
        if let Ok(s2) = st.resolve_stream(&track, false).await {
            let range2 = build_upstream_range(client_range, s2.content_length);
            if let Ok(r) = send(s2.url, s2.user_agent, range2).await { resp = r; }
        }
    }
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut b = Response::builder().status(status).header(header::ACCEPT_RANGES, "bytes");
    for (k, v) in resp.headers() {
        if k == header::CONTENT_LENGTH || k == header::CONTENT_RANGE {
            b = b.header(k.clone(), v.clone());
        }
    }
    b = b.header(header::CONTENT_TYPE, HeaderValue::from_str(&stream.mime).unwrap_or(HeaderValue::from_static("audio/mp4")));
    b.body(Body::from_stream(resp.bytes_stream().map(|r| r.map_err(std::io::Error::other)))).unwrap()
}

async fn artwork(State(st): State<Arc<AppState>>, Path(name): Path<String>, headers: HeaderMap) -> Response {
    if name.contains("..") || name.contains('/') || name.contains('\\') { return StatusCode::BAD_REQUEST.into_response(); }
    let p = st.artwork_dir().join(&name);
    serve_file(&p.to_string_lossy(), &headers).await
}

pub fn router(st: Arc<AppState>) -> Router {
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/stream/local/:id", get(stream_local))
        .route("/stream/online/:id", get(stream_online))
        .route("/artwork/:name", get(artwork))
        .layer(CorsLayer::permissive())
        .with_state(st)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=0-5000", 1000), Some((0, 999)));
        assert_eq!(parse_range("bytes=2000-", 1000), None);
        assert_eq!(parse_range("garbage", 1000), None);
        assert_eq!(mime_for("a.M4A"), "audio/mp4");
        assert_eq!(build_upstream_range(Some("bytes=0-"), Some(2_964_060)), "bytes=0-524287");
        assert_eq!(build_upstream_range(Some("bytes=2900000-"), Some(2_964_060)), "bytes=2900000-2964059");
        assert_eq!(build_upstream_range(None, Some(100_000)), "bytes=0-99999");
    }

    #[tokio::test]
    #[ignore]
    async fn live_end_to_end_stream_and_download() {
        let db = Arc::new(crate::db::Db::open_memory().unwrap());
        let http = crate::state::build_http();
        let stream_http = crate::state::build_stream_http();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let st = Arc::new(AppState {
            db: db.clone(),
            mx: Arc::new(crate::lyrics::musicxmatch::MusixMatchClient::new(http.clone())),
            http,
            stream_http,
            app_dir: std::env::temp_dir().join("spotcopy_live_test"),
            media_port: port,
            stream_cache: std::sync::Mutex::new(std::collections::HashMap::new()),
            lan_server: std::sync::Mutex::new(None),
        });
        let app = router(st.clone());
        tokio::spawn(async move { let _ = axum::serve(listener, app).await; });

        // Test 1: Deezer/unmatched track ("Hamza Namira - 3alam Kaddaba") -> auto-matched & streamed via /stream/online/:id with open Range: bytes=0-
        let t1 = crate::db::Track {
            id: "test_deezer_1".into(),
            title: "3alam Kaddaba".into(),
            artist: "Hamza Namira".into(),
            source_type: "deezer".into(),
            in_library: true,
            ..Default::default()
        };
        db.upsert_track(&t1).unwrap();
        let client = reqwest::Client::new();
        let resp = client
            .get(format!("http://127.0.0.1:{port}/stream/online/test_deezer_1"))
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status().as_u16(), 206, "expected 206 Partial Content for browser open range");
        let cr = resp.headers().get(header::CONTENT_RANGE).unwrap().to_str().unwrap().to_string();
        let bytes = resp.bytes().await.unwrap();
        println!("Streamed chunk OK: status=206 content-range={cr} len={}", bytes.len());
        assert!(bytes.len() > 100_000);

        // Test 2: Full 512 KB chunked download of Stormy - 3ALAMI (100% of file, zero 403s)
        let t2 = crate::db::Track {
            id: "test_yt_2".into(),
            title: "3ALAMI".into(),
            artist: "Stormy".into(),
            source_type: "youtube".into(),
            in_library: true,
            ..Default::default()
        };
        db.upsert_track(&t2).unwrap();
        let stream = st.resolve_stream(&t2, true).await.unwrap();
        let total = stream.content_length.unwrap() as u64;
        let mut done = 0u64;
        const CHUNK: u64 = 512 * 1024;
        while done < total {
            let end = (done + CHUNK - 1).min(total - 1);
            let r = st
                .stream_http
                .get(&stream.url)
                .header("User-Agent", &stream.user_agent)
                .header("Range", format!("bytes={done}-{end}"))
                .send()
                .await
                .unwrap();
            assert!(r.status().is_success(), "chunk {done}-{end} failed with {}", r.status());
            let b = r.bytes().await.unwrap();
            done += b.len() as u64;
        }
        println!("Full download OK: {done}/{total} bytes downloaded with zero 403s!");
        assert_eq!(done, total);
    }
}
