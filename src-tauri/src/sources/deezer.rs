use crate::sources::{OnlineTrack, PlaylistPreview};
use anyhow::{anyhow, Result};
use serde_json::Value;

fn art(v: &Value) -> Option<String> {
    v["cover_xl"].as_str().or_else(|| v["cover_big"].as_str()).or_else(|| v["cover_medium"].as_str()).map(String::from)
}

fn map_track(t: &Value, fallback_album: Option<(&str, Option<String>)>) -> OnlineTrack {
    let (album, cover) = match (t["album"]["title"].as_str(), &fallback_album) {
        (Some(a), _) => (a.to_string(), art(&t["album"])),
        (None, Some((a, c))) => (a.to_string(), c.clone()),
        _ => (String::new(), None),
    };
    OnlineTrack {
        title: t["title"].as_str().unwrap_or("").to_string(),
        artist: t["artist"]["name"].as_str().unwrap_or("").to_string(),
        album,
        duration_ms: t["duration"].as_i64().unwrap_or(0) * 1000,
        artwork_url: cover,
        source: "deezer".into(),
        source_id: t["id"].as_i64().map(|i| i.to_string()).unwrap_or_default(),
        youtube_id: None,
        isrc: t["isrc"].as_str().map(String::from),
    }
}

async fn get(http: &reqwest::Client, url: &str) -> Result<Value> {
    let v: Value = http.get(url).send().await?.json().await?;
    if v.get("error").is_some() { return Err(anyhow!("deezer: {}", v["error"]["message"].as_str().unwrap_or("error"))); }
    Ok(v)
}

async fn paged_tracks(http: &reqwest::Client, base: &str, album: Option<(&str, Option<String>)>) -> Result<Vec<OnlineTrack>> {
    let mut out = vec![];
    let mut index = 0;
    loop {
        let v = get(http, &format!("{base}/tracks?index={index}&limit=100")).await?;
        let data = v["data"].as_array().cloned().unwrap_or_default();
        if data.is_empty() { break; }
        out.extend(data.iter().map(|t| map_track(t, album.clone())));
        if v["next"].is_null() { break; }
        index += 100;
        if index > 5000 { break; }
    }
    Ok(out)
}

pub async fn fetch(http: &reqwest::Client, kind: &str, id: &str) -> Result<PlaylistPreview> {
    match kind {
        "playlist" => {
            let meta = get(http, &format!("https://api.deezer.com/playlist/{id}")).await?;
            let tracks = paged_tracks(http, &format!("https://api.deezer.com/playlist/{id}"), None).await?;
            Ok(PlaylistPreview {
                title: meta["title"].as_str().unwrap_or("Deezer Playlist").into(),
                description: meta["description"].as_str().unwrap_or("").into(),
                cover_url: meta["picture_xl"].as_str().map(String::from),
                source: "deezer".into(),
                source_url: format!("https://www.deezer.com/playlist/{id}"),
                tracks,
            })
        }
        "album" => {
            let meta = get(http, &format!("https://api.deezer.com/album/{id}")).await?;
            let title = meta["title"].as_str().unwrap_or("Album").to_string();
            let cover = art(&meta);
            let tracks = paged_tracks(http, &format!("https://api.deezer.com/album/{id}"), Some((&title, cover.clone()))).await?;
            Ok(PlaylistPreview {
                title,
                description: meta["artist"]["name"].as_str().unwrap_or("").into(),
                cover_url: cover,
                source: "deezer".into(),
                source_url: format!("https://www.deezer.com/album/{id}"),
                tracks,
            })
        }
        "track" => {
            let t = get(http, &format!("https://api.deezer.com/track/{id}")).await?;
            let tr = map_track(&t, None);
            Ok(PlaylistPreview {
                title: tr.title.clone(),
                description: tr.artist.clone(),
                cover_url: tr.artwork_url.clone(),
                source: "deezer".into(),
                source_url: format!("https://www.deezer.com/track/{id}"),
                tracks: vec![tr],
            })
        }
        _ => Err(anyhow!("unsupported deezer link")),
    }
}

pub async fn search(http: &reqwest::Client, q: &str) -> Result<Vec<OnlineTrack>> {
    let v = get(http, &format!("https://api.deezer.com/search?q={}&limit=30", urlencoding::encode(q))).await?;
    Ok(v["data"].as_array().cloned().unwrap_or_default().iter().map(|t| map_track(t, None)).collect())
}
