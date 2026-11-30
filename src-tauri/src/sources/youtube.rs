use crate::sources::{OnlineTrack, PlaylistPreview};
use anyhow::{anyhow, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const YTM_KEY: &str = "AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFormat {
    pub url: String,
    pub mime: String,
    pub codec: String,
    pub bitrate: i64,
    pub content_length: Option<i64>,
    pub itag: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedStream {
    pub url: String,
    pub mime: String,
    pub codec: String,
    pub bitrate_kbps: i64,
    pub content_length: Option<i64>,
    pub user_agent: String,
    pub ext: String,
}

// ---------- JSON helpers ----------
pub fn find_all<'a>(v: &'a Value, key: &str, out: &mut Vec<&'a Value>) {
    match v {
        Value::Object(m) => {
            for (k, c) in m {
                if k == key { out.push(c); }
                find_all(c, key, out);
            }
        }
        Value::Array(a) => a.iter().for_each(|c| find_all(c, key, out)),
        _ => {}
    }
}

fn find_first<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    let mut o = vec![];
    find_all(v, key, &mut o);
    o.into_iter().next()
}

fn runs_text(v: &Value) -> String {
    v["runs"].as_array().map(|r| r.iter().filter_map(|x| x["text"].as_str()).collect::<String>()).unwrap_or_default()
}

pub fn parse_duration(s: &str) -> Option<i64> {
    let parts: Vec<&str> = s.trim().split(':').collect();
    if parts.len() < 2 || parts.len() > 3 { return None; }
    let nums: Option<Vec<i64>> = parts.iter().map(|p| p.parse::<i64>().ok()).collect();
    let nums = nums?;
    Some(nums.iter().fold(0, |acc, n| acc * 60 + n) * 1000)
}

fn best_thumb(v: &Value) -> Option<String> {
    let mut o = vec![];
    find_all(v, "thumbnails", &mut o);
    let arr = o.first()?.as_array()?;
    let url = arr.last()?["url"].as_str()?.to_string();
    // upscale googleusercontent thumbs
    let re = Regex::new(r"=w\d+-h\d+.*$").ok()?;
    Some(if url.contains("googleusercontent") || url.contains("ggpht") { re.replace(&url, "=w544-h544-l90-rj").to_string() } else { url })
}

fn flex_text(item: &Value, idx: usize) -> String {
    let col = &item["flexColumns"][idx];
    let text = if col["musicResponsiveListItemFlexColumnRenderer"].is_object() {
        &col["musicResponsiveListItemFlexColumnRenderer"]["text"]
    } else {
        &col["musicResponsiveListItemColumnRenderer"]["text"]
    };
    if text.is_object() { runs_text(text) } else { String::new() }
}

fn is_dur(s: &str) -> bool {
    Regex::new(r"^\d+:\d{2}(:\d{2})?$").unwrap().is_match(s.trim())
}

fn is_stat(s: &str) -> bool {
    let l = s.trim().to_lowercase();
    l.ends_with(" plays") || l.ends_with(" views") || l.ends_with(" play") || l.ends_with(" view") || l.contains("subscribers")
}

pub fn parse_music_items(root: &Value) -> Vec<OnlineTrack> {
    let mut items = vec![];
    find_all(root, "musicResponsiveListItemRenderer", &mut items);
    let mut out = vec![];
    for it in items {
        let vid = it["playlistItemData"]["videoId"]
            .as_str()
            .map(String::from)
            .or_else(|| find_first(&it["overlay"], "videoId").and_then(|v| v.as_str()).map(String::from))
            .or_else(|| find_first(&it["flexColumns"][0], "videoId").and_then(|v| v.as_str()).map(String::from));
        let Some(vid) = vid else { continue };
        let title = flex_text(it, 0);
        if title.is_empty() { continue; }
        let c1 = flex_text(it, 1);
        let c2 = flex_text(it, 2);
        let mut parts: Vec<String> = c1.split(" • ").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        if matches!(parts.first().map(|s| s.as_str()), Some("Song") | Some("Video") | Some("Single") | Some("Episode")) { parts.remove(0); }
        let artist = parts.first().cloned().unwrap_or_default();
        let mut album = if is_stat(&c2) || is_dur(&c2) { String::new() } else { c2 };
        if album.is_empty() {
            if let Some(p) = parts.get(1) { if !is_dur(p) && !is_stat(p) { album = p.clone(); } }
        }
        let mut dur = it["fixedColumns"][0]["musicResponsiveListItemFixedColumnRenderer"]["text"]
            .as_object()
            .and_then(|_| parse_duration(&runs_text(&it["fixedColumns"][0]["musicResponsiveListItemFixedColumnRenderer"]["text"])));
        if dur.is_none() {
            dur = parts.iter().find(|p| is_dur(p)).and_then(|p| parse_duration(p));
        }
        out.push(OnlineTrack {
            title,
            artist,
            album,
            duration_ms: dur.unwrap_or(0),
            artwork_url: best_thumb(it),
            source: "youtube".into(),
            source_id: vid.clone(),
            youtube_id: Some(vid),
            isrc: None,
        });
    }
    out
}

fn find_continuation(root: &Value) -> Option<String> {
    if let Some(c) = find_first(root, "nextContinuationData").and_then(|c| c["continuation"].as_str()) {
        return Some(c.to_string());
    }
    let mut o = vec![];
    find_all(root, "continuationCommand", &mut o);
    o.first().and_then(|c| c["token"].as_str()).map(String::from)
}

fn web_remix_ctx() -> Value {
    json!({"client": {"clientName": "WEB_REMIX", "clientVersion": "1.20250310.01.00", "hl": "en", "gl": "US"}})
}

async fn ytm_post(http: &reqwest::Client, endpoint: &str, body: Value, extra_query: &str) -> Result<Value> {
    let url = format!("https://music.youtube.com/youtubei/v1/{endpoint}?prettyPrint=false&key={YTM_KEY}{extra_query}");
    let v = http
        .post(url)
        .header("User-Agent", BROWSER_UA)
        .header("Cookie", "SOCS=CAI")
        .header("Origin", "https://music.youtube.com")
        .header("Referer", "https://music.youtube.com/")
        .json(&body)
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    Ok(v)
}

pub fn parse_web_videos(root: &Value) -> Vec<OnlineTrack> {
    let mut items = vec![];
    find_all(root, "videoRenderer", &mut items);
    let mut out = vec![];
    for it in items {
        let Some(vid) = it["videoId"].as_str() else { continue };
        let title = runs_text(&it["title"]);
        if title.is_empty() { continue; }
        let artist = runs_text(&it["ownerText"]).trim_end_matches(" - Topic").to_string();
        let dur_txt = it["lengthText"]["simpleText"]
            .as_str()
            .map(String::from)
            .unwrap_or_else(|| runs_text(&it["lengthText"]));
        let dur = parse_duration(&dur_txt).unwrap_or(0);
        out.push(OnlineTrack {
            title,
            artist,
            album: String::new(),
            duration_ms: dur,
            artwork_url: best_thumb(it),
            source: "youtube".into(),
            source_id: vid.into(),
            youtube_id: Some(vid.into()),
            isrc: None,
        });
    }
    out
}

pub async fn search_youtube_web(http: &reqwest::Client, query: &str) -> Result<Vec<OnlineTrack>> {
    let ctx = json!({"client": {"clientName": "WEB", "clientVersion": "2.20250310.01.00", "hl": "en", "gl": "US"}});
    let v: Value = http
        .post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
        .header("User-Agent", BROWSER_UA)
        .header("Cookie", "SOCS=CAI")
        .json(&json!({"context": ctx, "query": query}))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(parse_web_videos(&v))
}

pub async fn search_music(http: &reqwest::Client, query: &str) -> Result<Vec<OnlineTrack>> {
    let body = json!({"context": web_remix_ctx(), "query": query, "params": "EgWKAQIIAWoKEAkQBRAKEAMQBA=="});
    let mut t = match ytm_post(http, "search", body, "").await {
        Ok(v) => parse_music_items(&v),
        Err(_) => vec![],
    };
    if t.is_empty() {
        if let Ok(v) = ytm_post(http, "search", json!({"context": web_remix_ctx(), "query": query}), "").await {
            t = parse_music_items(&v);
        }
    }
    if t.is_empty() {
        t = search_youtube_web(http, query).await.unwrap_or_default();
    }
    Ok(t)
}

pub async fn fetch_playlist(http: &reqwest::Client, playlist_id: &str) -> Result<PlaylistPreview> {
    let browse_id = if playlist_id.starts_with("VL") { playlist_id.to_string() } else { format!("VL{playlist_id}") };
    let first = ytm_post(http, "browse", json!({"context": web_remix_ctx(), "browseId": browse_id}), "").await;
    let mut tracks = vec![];
    let mut title = String::new();
    let mut cover = None;
    if let Ok(first) = first {
        title = find_first(&first, "title").map(|t| runs_text(t)).unwrap_or_default();
        // header title is usually in musicResponsiveHeaderRenderer/musicDetailHeaderRenderer
        for key in ["musicResponsiveHeaderRenderer", "musicDetailHeaderRenderer", "musicEditablePlaylistDetailHeaderRenderer"] {
            if let Some(h) = find_first(&first, key) {
                if let Some(t) = h.get("title") { let s = runs_text(t); if !s.is_empty() { title = s; } }
                cover = best_thumb(h);
                break;
            }
        }
        tracks.extend(parse_music_items(&first));
        let mut cont = find_continuation(&first);
        let mut pages = 0;
        while let Some(token) = cont {
            pages += 1;
            if pages > 40 { break; }
            let q = format!("&ctoken={token}&continuation={token}&type=next");
            let Ok(next) = ytm_post(http, "browse", json!({"context": web_remix_ctx()}), &q).await else { break };
            let more = parse_music_items(&next);
            if more.is_empty() { break; }
            tracks.extend(more);
            cont = find_continuation(&next);
        }
    }
    if tracks.is_empty() {
        return fetch_playlist_web(http, playlist_id.trim_start_matches("VL")).await;
    }
    if title.is_empty() { title = "YouTube Playlist".into(); }
    Ok(PlaylistPreview {
        title,
        description: String::new(),
        cover_url: cover.or_else(|| tracks.first().and_then(|t| t.artwork_url.clone())),
        source: "youtube".into(),
        source_url: format!("https://music.youtube.com/playlist?list={}", playlist_id.trim_start_matches("VL")),
        tracks,
    })
}

/// Fallback for regular YouTube playlists (non-music videos).
async fn fetch_playlist_web(http: &reqwest::Client, playlist_id: &str) -> Result<PlaylistPreview> {
    let ctx = json!({"client": {"clientName": "WEB", "clientVersion": "2.20250310.01.00", "hl": "en", "gl": "US"}});
    let url = "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false";
    let mut v: Value = http
        .post(url)
        .header("User-Agent", BROWSER_UA)
        .json(&json!({"context": ctx, "browseId": format!("VL{playlist_id}")}))
        .send()
        .await?
        .json()
        .await?;
    let title = find_first(&v, "playlistHeaderRenderer")
        .and_then(|h| h["title"]["simpleText"].as_str())
        .unwrap_or("YouTube Playlist")
        .to_string();
    let mut tracks = vec![];
    for _ in 0..40 {
        let mut items = vec![];
        find_all(&v, "playlistVideoRenderer", &mut items);
        if items.is_empty() { break; }
        for it in items {
            let Some(id) = it["videoId"].as_str() else { continue };
            tracks.push(OnlineTrack {
                title: runs_text(&it["title"]),
                artist: runs_text(&it["shortBylineText"]).trim_end_matches(" - Topic").to_string(),
                album: String::new(),
                duration_ms: it["lengthSeconds"].as_str().and_then(|s| s.parse::<i64>().ok()).unwrap_or(0) * 1000,
                artwork_url: best_thumb(it),
                source: "youtube".into(),
                source_id: id.into(),
                youtube_id: Some(id.into()),
                isrc: None,
            });
        }
        let Some(token) = find_continuation(&v) else { break };
        v = http
            .post(url)
            .header("User-Agent", BROWSER_UA)
            .json(&json!({"context": ctx, "continuation": token}))
            .send()
            .await?
            .json()
            .await?;
    }
    if tracks.is_empty() { return Err(anyhow!("playlist is empty or private")); }
    Ok(PlaylistPreview {
        title,
        description: String::new(),
        cover_url: tracks.first().and_then(|t| t.artwork_url.clone()),
        source: "youtube".into(),
        source_url: format!("https://www.youtube.com/playlist?list={playlist_id}"),
        tracks,
    })
}

/// Related tracks ("radio") for Smart Queue auto-play.
pub async fn fetch_related_radio(http: &reqwest::Client, video_id: &str) -> Result<Vec<OnlineTrack>> {
    let body = json!({
        "context": web_remix_ctx(),
        "videoId": video_id,
        "playlistId": format!("RDAMVM{video_id}"),
        "isAudioOnly": true
    });
    let v = ytm_post(http, "next", body, "").await?;
    let mut items = vec![];
    find_all(&v, "playlistPanelVideoRenderer", &mut items);
    let mut out = vec![];
    for it in items {
        let Some(id) = it["videoId"].as_str() else { continue };
        if id == video_id { continue; }
        let by = runs_text(&it["longBylineText"]);
        let parts: Vec<&str> = by.split(" • ").collect();
        out.push(OnlineTrack {
            title: runs_text(&it["title"]),
            artist: parts.first().unwrap_or(&"").to_string(),
            album: parts.get(1).map(|s| s.to_string()).unwrap_or_default(),
            duration_ms: it["lengthText"]["runs"][0]["text"].as_str().and_then(parse_duration).unwrap_or(0),
            artwork_url: best_thumb(it),
            source: "youtube".into(),
            source_id: id.into(),
            youtube_id: Some(id.into()),
            isrc: None,
        });
    }
    Ok(out)
}

// ---------- stream resolution ----------
pub fn parse_codec(mime: &str) -> String {
    let re = Regex::new(r#"codecs="([^"]+)""#).unwrap();
    re.captures(mime).map(|c| c[1].to_string()).unwrap_or_default()
}

/// Auto-best ranking. Lossless first, then highest effective bitrate (Opus gets a small bonus since it is
/// more efficient at equal bitrate). When `prefer_taggable` is set (downloads) m4a/AAC is favoured so that
/// metadata and lyrics can be embedded.
pub fn rank_format(f: &AudioFormat, prefer_taggable: bool) -> i64 {
    let codec = f.codec.to_lowercase();
    let mut s = f.bitrate;
    if codec.contains("flac") || codec.contains("alac") { s += 10_000_000; }
    if codec.contains("opus") { s += (f.bitrate as f64 * 0.25) as i64; }
    if prefer_taggable && f.mime.contains("mp4") { s += 90_000; }
    s
}

pub fn pick_best(formats: &[AudioFormat], prefer_taggable: bool) -> Option<AudioFormat> {
    formats.iter().max_by_key(|f| rank_format(f, prefer_taggable)).cloned()
}

fn parse_formats(player: &Value) -> Vec<AudioFormat> {
    let mut out = vec![];
    if let Some(arr) = player["streamingData"]["adaptiveFormats"].as_array() {
        for f in arr {
            let mime = f["mimeType"].as_str().unwrap_or("");
            if !mime.starts_with("audio/") { continue; }
            let Some(url) = f["url"].as_str() else { continue };
            out.push(AudioFormat {
                url: url.to_string(),
                mime: mime.split(';').next().unwrap_or("").to_string(),
                codec: parse_codec(mime),
                bitrate: f["averageBitrate"].as_i64().or_else(|| f["bitrate"].as_i64()).unwrap_or(0),
                content_length: f["contentLength"].as_str().and_then(|s| s.parse().ok()),
                itag: f["itag"].as_i64().unwrap_or(0),
            });
        }
    }
    out
}

fn to_resolved(f: AudioFormat, ua: &str) -> ResolvedStream {
    let ext = if f.mime.contains("mp4") { "m4a" } else if f.mime.contains("webm") { "webm" } else { "audio" };
    ResolvedStream {
        url: f.url,
        mime: f.mime,
        codec: f.codec,
        bitrate_kbps: f.bitrate / 1000,
        content_length: f.content_length,
        user_agent: ua.to_string(),
        ext: ext.into(),
    }
}

pub async fn resolve_audio_stream(http: &reqwest::Client, video_id: &str, prefer_taggable: bool) -> Result<ResolvedStream> {
    let clients: [(&str, Value, &str, &str); 3] = [
        (
            "IOS_PRODUCER",
            json!({"clientName":"IOS_PRODUCER","clientVersion":"0.147.945","deviceMake":"Apple","deviceModel":"iPhone16,2","userAgent":"com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)","osName":"iPhone","osVersion":"18.3.2.22D82","hl":"en","gl":"US"}),
            "com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
            "92",
        ),
        (
            "IOS",
            json!({"clientName":"IOS","clientVersion":"21.26.4","deviceMake":"Apple","deviceModel":"iPhone16,2","osName":"iPhone","osVersion":"18.3.2.22D82","hl":"en","gl":"US"}),
            "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
            "5",
        ),
        (
            "ANDROID_VR",
            json!({"clientName":"ANDROID_VR","clientVersion":"1.60.19","deviceMake":"Oculus","deviceModel":"Quest 3","androidSdkVersion":32,"osName":"Android","osVersion":"12L","hl":"en","gl":"US"}),
            "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
            "28",
        ),
    ];
    let mut last_err = anyhow!("no stream");
    for (_name, client, ua, cid) in clients {
        let body = json!({"context": {"client": client}, "videoId": video_id, "contentCheckOk": true, "racyCheckOk": true});
        let res = http
            .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
            .header("User-Agent", ua)
            .header("X-YouTube-Client-Name", cid)
            .json(&body)
            .send()
            .await;
        match res {
            Ok(r) => match r.json::<Value>().await {
                Ok(v) => {
                    let formats = parse_formats(&v);
                    if let Some(best) = pick_best(&formats, prefer_taggable) {
                        return Ok(to_resolved(best, ua));
                    }
                    last_err = anyhow!("{}", v["playabilityStatus"]["reason"].as_str().unwrap_or("no audio formats"));
                }
                Err(e) => last_err = e.into(),
            },
            Err(e) => last_err = e.into(),
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        if let Ok(r) = resolve_with_ytdlp(&format!("https://www.youtube.com/watch?v={video_id}")).await {
            return Ok(r);
        }
    }
    Err(last_err)
}

/// Desktop fallback: ask yt-dlp (beside exe or on PATH) for a direct audio URL.
#[cfg(not(target_os = "android"))]
pub async fn resolve_with_ytdlp(page_url: &str) -> Result<ResolvedStream> {
    let bin = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" })))
        .filter(|p| p.exists())
        .unwrap_or_else(|| std::path::PathBuf::from("yt-dlp"));
    let out = tokio::process::Command::new(bin)
        .args(["-f", "bestaudio[ext=m4a]/bestaudio", "--no-playlist", "--js-runtimes", "node", "-J", page_url])
        .output()
        .await
        .map_err(|e| anyhow!("yt-dlp not available: {e}"))?;
    if !out.status.success() { return Err(anyhow!("yt-dlp failed")); }
    let v: Value = serde_json::from_slice(&out.stdout)?;
    let url = v["url"].as_str().ok_or_else(|| anyhow!("yt-dlp: no url"))?.to_string();
    let ext = v["ext"].as_str().unwrap_or("m4a").to_string();
    Ok(ResolvedStream {
        url,
        mime: format!("audio/{ext}"),
        codec: v["acodec"].as_str().unwrap_or("").to_string(),
        bitrate_kbps: v["abr"].as_f64().unwrap_or(0.0) as i64,
        content_length: v["filesize"].as_i64(),
        user_agent: v["http_headers"]["User-Agent"].as_str().unwrap_or(BROWSER_UA).to_string(),
        ext,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(mime: &str, codec: &str, br: i64) -> AudioFormat {
        AudioFormat { url: "u".into(), mime: mime.into(), codec: codec.into(), bitrate: br, content_length: None, itag: 0 }
    }

    #[test]
    fn auto_best_quality_ranking() {
        let opus_high = f("audio/webm", "opus", 160_000);
        let aac_high = f("audio/mp4", "mp4a.40.2", 256_000);
        let aac_low = f("audio/mp4", "mp4a.40.5", 48_000);
        let flac = f("audio/flac", "flac", 900_000);
        let best = pick_best(&[aac_low.clone(), opus_high.clone(), aac_high.clone()], false).unwrap();
        assert_eq!(best.bitrate, 256_000);
        assert_eq!(pick_best(&[opus_high.clone(), aac_low.clone()], false).unwrap().codec, "opus");
        assert_eq!(pick_best(&[aac_high, opus_high.clone(), flac], false).unwrap().codec, "flac");
        // taggable preference chooses m4a at similar bitrate
        let m4a = f("audio/mp4", "mp4a.40.2", 130_000);
        assert_eq!(pick_best(&[opus_high, m4a], true).unwrap().mime, "audio/mp4");
    }

    #[test]
    fn durations_and_codec() {
        assert_eq!(parse_duration("3:45"), Some(225_000));
        assert_eq!(parse_duration("1:02:03"), Some(3_723_000));
        assert_eq!(parse_duration("abc"), None);
        assert_eq!(parse_codec(r#"audio/webm; codecs="opus""#), "opus");
    }

    #[test]
    fn parses_music_item() {
        let j = json!({"x": {"musicResponsiveListItemRenderer": {
            "playlistItemData": {"videoId": "abc123"},
            "flexColumns": [
              {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "3ALAMI"}]}}},
              {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "Song"}, {"text": " • "}, {"text": "Stormy"}, {"text": " • "}, {"text": "3:12"}]}}},
              {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": "8.4M plays"}]}}}
            ]}}});
        let t = parse_music_items(&j);
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].title, "3ALAMI");
        assert_eq!(t[0].artist, "Stormy");
        assert_eq!(t[0].album, "");
        assert_eq!(t[0].duration_ms, 192_000);
        assert_eq!(t[0].youtube_id.as_deref(), Some("abc123"));
    }
}
