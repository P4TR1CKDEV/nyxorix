pub mod deezer;
pub mod sponsorblock;
pub mod spotify;
pub mod youtube;

use anyhow::{anyhow, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OnlineTrack {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: i64,
    pub artwork_url: Option<String>,
    pub source: String,
    pub source_id: String,
    pub youtube_id: Option<String>,
    pub isrc: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistPreview {
    pub title: String,
    pub description: String,
    pub cover_url: Option<String>,
    pub source: String,
    pub source_url: String,
    pub tracks: Vec<OnlineTrack>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Detected {
    YoutubePlaylist(String),
    YoutubeVideo(String),
    Spotify { kind: String, id: String },
    Deezer { kind: String, id: String },
    DeezerShort(String),
    Other(String),
}

pub fn detect(url: &str) -> Detected {
    let u = url.trim();
    // Spotify
    if let Some(c) = Regex::new(r"open\.spotify\.com/(?:intl-[a-z]+/)?(playlist|album|track)/([A-Za-z0-9]+)").unwrap().captures(u) {
        return Detected::Spotify { kind: c[1].into(), id: c[2].into() };
    }
    if let Some(c) = Regex::new(r"^spotify:(playlist|album|track):([A-Za-z0-9]+)").unwrap().captures(u) {
        return Detected::Spotify { kind: c[1].into(), id: c[2].into() };
    }
    // Deezer
    if let Some(c) = Regex::new(r"deezer\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?(playlist|album|track)/(\d+)").unwrap().captures(u) {
        return Detected::Deezer { kind: c[1].into(), id: c[2].into() };
    }
    if u.contains("deezer.page.link") || u.contains("link.deezer.com") {
        return Detected::DeezerShort(u.into());
    }
    // YouTube / YouTube Music
    if u.contains("youtube.com") || u.contains("youtu.be") {
        let list = Regex::new(r"[?&]list=([A-Za-z0-9_-]+)").unwrap().captures(u).map(|c| c[1].to_string());
        let vid = Regex::new(r"(?:[?&]v=|youtu\.be/|/shorts/)([A-Za-z0-9_-]{11})").unwrap().captures(u).map(|c| c[1].to_string());
        if let Some(l) = list {
            if !l.starts_with("RD") { return Detected::YoutubePlaylist(l); }
        }
        if let Some(v) = vid { return Detected::YoutubeVideo(v); }
    }
    Detected::Other(u.into())
}

fn norm(s: &str) -> String {
    let re = Regex::new(r"\(.*?\)|\[.*?\]").unwrap();
    re.replace_all(&s.to_lowercase(), "").chars().filter(|c| c.is_alphanumeric()).collect()
}

/// Higher is better; used to match Spotify/Deezer tracks to a YouTube Music stream.
pub fn match_score(want: &OnlineTrack, cand: &OnlineTrack) -> i64 {
    let mut s = 0;
    let (wt, ct) = (norm(&want.title), norm(&cand.title));
    if !wt.is_empty() && !ct.is_empty() {
        if wt == ct { s += 60 } else if ct.contains(&wt) || wt.contains(&ct) { s += 30 }
    }
    let wa = norm(want.artist.split(',').next().unwrap_or(""));
    if !wa.is_empty() && (norm(&cand.artist).contains(&wa) || ct.contains(&wa)) { s += 30 }
    if want.duration_ms > 0 && cand.duration_ms > 0 {
        let diff = (want.duration_ms - cand.duration_ms).abs();
        if diff <= 5_000 { s += 35 }
        else if diff <= 15_000 { s += 20 }
        else if diff <= 35_000 { s += 5 }
        else if diff > 90_000 || cand.duration_ms > want.duration_ms * 3 { s -= 60 }
    }
    s
}

pub async fn match_track_to_stream(http: &reqwest::Client, t: &OnlineTrack) -> Result<OnlineTrack> {
    let primary_artist = t.artist.split(',').next().unwrap_or("").trim();
    let q = if primary_artist.is_empty() { t.title.clone() } else { format!("{primary_artist} {}", t.title) };
    let mut cands = youtube::search_music(http, &q).await.unwrap_or_default();
    if cands.is_empty() && !primary_artist.is_empty() {
        cands = youtube::search_music(http, &t.title).await.unwrap_or_default();
    }
    if cands.is_empty() {
        return Err(anyhow!("Could not find stream on YouTube for {} - {}", t.artist, t.title));
    }
    // Include rank bonus so cross-script / transliterated titles (e.g. Franco-Arabic <-> Arabic) still match cleanly.
    let best = cands
        .into_iter()
        .enumerate()
        .max_by_key(|(idx, c)| {
            let rank_bonus = match idx { 0 => 30, 1 => 20, 2 => 12, 3..=5 => 5, _ => 0 };
            match_score(t, c) + rank_bonus
        })
        .map(|(_, c)| c)
        .ok_or_else(|| anyhow!("no match"))?;
    Ok(best)
}

pub async fn search_online(http: &reqwest::Client, query: &str, source: &str) -> Result<Vec<OnlineTrack>> {
    match source {
        "deezer" => deezer::search(http, query).await,
        _ => match youtube::search_music(http, query).await {
            Ok(v) if !v.is_empty() => Ok(v),
            _ => deezer::search(http, query).await,
        },
    }
}

#[cfg(not(target_os = "android"))]
async fn inspect_with_ytdlp(url: &str) -> Result<PlaylistPreview> {
    let out = tokio::process::Command::new("yt-dlp")
        .args(["--flat-playlist", "-J", url])
        .output()
        .await
        .map_err(|e| anyhow!("This link needs yt-dlp installed on your PC ({e})"))?;
    if !out.status.success() { return Err(anyhow!("yt-dlp could not read this link")); }
    let v: Value = serde_json::from_slice(&out.stdout)?;
    let src = v["extractor_key"].as_str().unwrap_or("web").to_lowercase();
    let entries: Vec<Value> = v["entries"].as_array().cloned().unwrap_or_else(|| vec![v.clone()]);
    let tracks = entries
        .iter()
        .map(|e| OnlineTrack {
            title: e["title"].as_str().unwrap_or("").into(),
            artist: e["uploader"].as_str().or_else(|| e["artist"].as_str()).unwrap_or("").into(),
            album: String::new(),
            duration_ms: (e["duration"].as_f64().unwrap_or(0.0) * 1000.0) as i64,
            artwork_url: e["thumbnails"].as_array().and_then(|a| a.last()).and_then(|t| t["url"].as_str()).map(String::from),
            source: if src.contains("soundcloud") { "soundcloud".into() } else { "web".into() },
            source_id: e["url"].as_str().or_else(|| e["webpage_url"].as_str()).unwrap_or(url).into(),
            youtube_id: None,
            isrc: None,
        })
        .collect::<Vec<_>>();
    if tracks.is_empty() { return Err(anyhow!("no tracks found")); }
    Ok(PlaylistPreview {
        title: v["title"].as_str().unwrap_or("Imported").into(),
        description: String::new(),
        cover_url: tracks.first().and_then(|t| t.artwork_url.clone()),
        source: tracks[0].source.clone(),
        source_url: url.into(),
        tracks,
    })
}

pub async fn inspect_url(http: &reqwest::Client, url: &str, spotify_creds: Option<(String, String)>) -> Result<PlaylistPreview> {
    match detect(url) {
        Detected::YoutubePlaylist(id) => youtube::fetch_playlist(http, &id).await,
        Detected::YoutubeVideo(id) => {
            let r = youtube::fetch_related_radio(http, &id).await.unwrap_or_default();
            // the video itself: search by id isn't possible, so query oEmbed
            let o: Value = http
                .get(format!("https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={id}&format=json"))
                .send()
                .await?
                .json()
                .await
                .unwrap_or(Value::Null);
            let _ = r;
            let t = OnlineTrack {
                title: o["title"].as_str().unwrap_or("YouTube video").into(),
                artist: o["author_name"].as_str().unwrap_or("").trim_end_matches(" - Topic").into(),
                album: String::new(),
                duration_ms: 0,
                artwork_url: Some(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg")),
                source: "youtube".into(),
                source_id: id.clone(),
                youtube_id: Some(id.clone()),
                isrc: None,
            };
            Ok(PlaylistPreview {
                title: t.title.clone(),
                description: t.artist.clone(),
                cover_url: t.artwork_url.clone(),
                source: "youtube".into(),
                source_url: format!("https://www.youtube.com/watch?v={id}"),
                tracks: vec![t],
            })
        }
        Detected::Spotify { kind, id } => {
            if let Some((cid, sec)) = spotify_creds.filter(|(a, b)| !a.is_empty() && !b.is_empty()) {
                if let Ok(p) = spotify::fetch_api(http, &kind, &id, &cid, &sec).await { return Ok(p); }
            }
            spotify::fetch_embed(http, &kind, &id).await
        }
        Detected::Deezer { kind, id } => deezer::fetch(http, &kind, &id).await,
        Detected::DeezerShort(u) => {
            let r = http.get(&u).send().await?;
            let fin = r.url().to_string();
            match detect(&fin) {
                Detected::Deezer { kind, id } => deezer::fetch(http, &kind, &id).await,
                _ => Err(anyhow!("could not resolve Deezer short link")),
            }
        }
        Detected::Other(u) => {
            #[cfg(not(target_os = "android"))]
            { return inspect_with_ytdlp(&u).await; }
            #[cfg(target_os = "android")]
            { Err(anyhow!("Unsupported link: {u}. SoundCloud/others need the desktop app (yt-dlp).")) }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_urls() {
        assert_eq!(detect("https://www.youtube.com/playlist?list=PLabc123"), Detected::YoutubePlaylist("PLabc123".into()));
        assert_eq!(detect("https://music.youtube.com/playlist?list=OLAK5uy_x"), Detected::YoutubePlaylist("OLAK5uy_x".into()));
        assert_eq!(detect("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), Detected::YoutubeVideo("dQw4w9WgXcQ".into()));
        assert_eq!(detect("https://youtu.be/dQw4w9WgXcQ"), Detected::YoutubeVideo("dQw4w9WgXcQ".into()));
        assert_eq!(detect("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ"), Detected::YoutubeVideo("dQw4w9WgXcQ".into()));
        assert_eq!(detect("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x"), Detected::Spotify { kind: "playlist".into(), id: "37i9dQZF1DXcBWIGoYBM5M".into() });
        assert_eq!(detect("spotify:album:abc123"), Detected::Spotify { kind: "album".into(), id: "abc123".into() });
        assert_eq!(detect("https://www.deezer.com/en/playlist/1234567"), Detected::Deezer { kind: "playlist".into(), id: "1234567".into() });
        assert_eq!(detect("https://deezer.page.link/abc"), Detected::DeezerShort("https://deezer.page.link/abc".into()));
        assert!(matches!(detect("https://soundcloud.com/a/sets/b"), Detected::Other(_)));
    }

    #[test]
    fn matching_prefers_right_track() {
        let want = OnlineTrack { title: "Skyfall".into(), artist: "Adele".into(), duration_ms: 286_000, ..Default::default() };
        let good = OnlineTrack { title: "Skyfall".into(), artist: "Adele".into(), duration_ms: 286_500, ..Default::default() };
        let bad = OnlineTrack { title: "Skyfall (Cover)".into(), artist: "Random".into(), duration_ms: 200_000, ..Default::default() };
        assert!(match_score(&want, &good) > match_score(&want, &bad));
    }
}
